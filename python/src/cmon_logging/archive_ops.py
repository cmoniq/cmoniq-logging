"""Low-level archive scanning, atomic reservation, retention cleanup, and summary rotation."""

from __future__ import annotations

import codecs
import json
import os
import re
import time
from datetime import datetime

from .types import FileFormat, RunSeverity

_CLEANUP_MARKER = ".last_cleanup"

# The modes of what the log creates: the archives can hold prompts, paths and data of the user,
# so only the user may read them (OWASP: protect the logs). An existing folder or file keeps its mode.
LOG_DIR_MODE = 0o700
LOG_FILE_MODE = 0o600
_SCAN_CHUNK_BYTES = 64 * 1024
# The summary is never deleted by the age of its file: it rotates by its size instead.
_SUMMARY_SUFFIXES = ("_csummary.log", "_csummary.1.log")
# The archive of a run that warned or failed is read more often, so it is kept longer (SRQ-CLG-005).
_FAILED_ARCHIVE = re.compile(r"_(WARN|ERROR|ERR)\.(log|jsonl)$")

# Anchored patterns matching ONLY the level column of family text lines, never message text.
_TEXT_ERROR_LINE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} \| ERROR    \| ")
_TEXT_WARN_LINE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} \| WARN     \| ")

DEFAULT_KEEP_DAYS = 30
DEFAULT_KEEP_FAILED_DAYS = 150
DEFAULT_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000
DEFAULT_MAX_SUMMARY_BYTES = 10 * 1024 * 1024


def escalate_severity(current: RunSeverity, nxt: RunSeverity) -> RunSeverity:
    """Return the higher of two run severities (ERROR > WARN > NONE)."""
    if current == "ERROR" or nxt == "ERROR":
        return "ERROR"
    if current == "WARN" or nxt == "WARN":
        return "WARN"
    return "NONE"


def _line_severity(line: str, fmt: FileFormat) -> RunSeverity:
    if fmt == "jsonl":
        if not line.startswith("{"):
            return "NONE"
        try:
            parsed = json.loads(line)
        except (ValueError, TypeError):
            return "NONE"
        if isinstance(parsed, dict):
            lvl = parsed.get("level")
            if lvl == "ERROR":
                return "ERROR"
            if lvl == "WARN":
                return "WARN"
        return "NONE"
    if _TEXT_ERROR_LINE.match(line):
        return "ERROR"
    if _TEXT_WARN_LINE.match(line):
        return "WARN"
    return "NONE"


def scan_archive_severity(path: str, fmt: FileFormat) -> RunSeverity:
    """Constant-memory streaming severity scanner for shared parent/child archives.

    Matches only the actual level field of each line (never message payloads) and
    short-circuits immediately upon finding the first ERROR line.
    """
    if not os.path.exists(path):
        return "NONE"
    try:
        fd = os.open(path, os.O_RDONLY)
    except OSError:
        return "NONE"

    decoder = codecs.getincrementaldecoder("utf-8")("replace")
    severity: RunSeverity = "NONE"
    carry = ""
    try:
        while True:
            raw = os.read(fd, _SCAN_CHUNK_BYTES)
            if not raw:
                break
            chunk = carry + decoder.decode(raw, final=False)
            lines = chunk.split("\n")
            carry = lines.pop()
            for line in lines:
                severity = escalate_severity(severity, _line_severity(line, fmt))
                if severity == "ERROR":
                    return "ERROR"
        carry += decoder.decode(b"", final=True)
        if carry:
            severity = escalate_severity(severity, _line_severity(carry, fmt))
    except OSError:
        return severity
    finally:
        os.close(fd)
    return severity


def _is_summary(name: str) -> bool:
    return name.endswith(_SUMMARY_SUFFIXES)


def _should_run_cleanup(log_dir: str, now_ms: int, interval_ms: int) -> bool:
    if interval_ms <= 0:
        return True
    marker = os.path.join(log_dir, _CLEANUP_MARKER)
    if not os.path.exists(marker):
        return True
    try:
        raw_mtime_ms = int(os.stat(marker).st_mtime * 1000)
        with open(marker, "r", encoding="utf-8") as fh:
            text = fh.read(32).strip()
        try:
            last_ms = int(text, 10)
        except ValueError:
            last_ms = raw_mtime_ms
        return (now_ms - last_ms) >= interval_ms
    except OSError:
        return True


def _record_cleanup_time(log_dir: str, now_ms: int) -> None:
    try:
        with open(os.path.join(log_dir, _CLEANUP_MARKER), "w", encoding="utf-8") as fh:
            fh.write(f"{now_ms}\n")
    except OSError:
        # Non-fatal: cleanup throttling is best-effort.
        pass


def cleanup_old_archives(
    log_dir: str,
    now: datetime,
    keep_days: int = DEFAULT_KEEP_DAYS,
    cleanup_interval_ms: int = 0,
    keep_failed_days: int = DEFAULT_KEEP_FAILED_DAYS,
) -> None:
    """Delete plain archives older than `keep_days` and the archives of runs that warned or failed
    older than `keep_failed_days`, throttled by `cleanup_interval_ms`."""
    if keep_days <= 0 or not os.path.exists(log_dir):
        return
    now_ms = int(now.timestamp() * 1000)
    if not _should_run_cleanup(log_dir, now_ms, cleanup_interval_ms):
        return

    day_ms = 24 * 60 * 60 * 1000
    limit_ms = now_ms - keep_days * day_ms
    failed_limit_ms = now_ms - keep_failed_days * day_ms
    try:
        entries = os.listdir(log_dir)
    except OSError:
        return

    for name in entries:
        if (not name.endswith(".log") and not name.endswith(".jsonl")) or _is_summary(name):
            continue
        target = os.path.join(log_dir, name)
        try:
            if os.stat(target).st_mtime * 1000 < (failed_limit_ms if _FAILED_ARCHIVE.search(name) else limit_ms):
                os.unlink(target)
        except FileNotFoundError:
            continue
    _record_cleanup_time(log_dir, now_ms)


def maybe_rotate_summary(summary_path: str, max_bytes: int) -> None:
    """Rotate `<name>_csummary.log` -> `<name>_csummary.1.log` when exceeding `max_bytes`."""
    if max_bytes <= 0 or not os.path.exists(summary_path):
        return
    try:
        if os.stat(summary_path).st_size >= max_bytes:
            rotated = re.sub(r"\.log$", ".1.log", summary_path)
            os.replace(summary_path, rotated)
    except OSError:
        # Non-fatal on concurrent stat/rename race.
        pass


def reserve_archive_path(
    log_dir: str,
    stamp: str,
    program: str,
    pid: int,
    ext: str,
) -> str:
    """Atomically reserve a unique archive filename using O_CREAT | O_EXCL.

    Ensures two processes starting in the same millisecond never collide on one file.
    """
    candidates = (
        os.path.join(log_dir, f"{stamp}_{program}{ext}"),
        os.path.join(log_dir, f"{stamp}_{program}_{pid}{ext}"),
    )
    for candidate in candidates:
        try:
            fd = os.open(candidate, os.O_CREAT | os.O_EXCL | os.O_WRONLY, LOG_FILE_MODE)
            os.close(fd)
            return candidate
        except FileExistsError:
            continue

    for seq in range(1, 1000):
        candidate = os.path.join(log_dir, f"{stamp}_{program}_{pid}_{seq}{ext}")
        try:
            fd = os.open(candidate, os.O_CREAT | os.O_EXCL | os.O_WRONLY, LOG_FILE_MODE)
            os.close(fd)
            return candidate
        except FileExistsError:
            continue

    return os.path.join(log_dir, f"{stamp}_{program}_{pid}_{int(time.time() * 1000)}{ext}")


def append_line(path: str, line: str) -> None:
    """Atomically append a single UTF-8 line using O_APPEND."""
    payload = f"{line}\n".encode("utf-8")
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, LOG_FILE_MODE)
    try:
        view = memoryview(payload)
        written = 0
        while written < len(view):
            written += os.write(fd, view[written:])
    finally:
        os.close(fd)
