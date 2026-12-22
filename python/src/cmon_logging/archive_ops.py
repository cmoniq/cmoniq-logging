"""Low-level archive scanning, atomic reservation, retention cleanup, and summary rotation."""

from __future__ import annotations

import codecs
import json
import os
import re
import time
from collections.abc import Mapping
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
# The archive of a run that warned: the cap evicts it after the plain ones.
_WARN_ARCHIVE = re.compile(r"_WARN\.(log|jsonl)$")
# The archive of a run that failed: the cap evicts it last.
_ERROR_ARCHIVE = re.compile(r"_(ERROR|ERR)\.(log|jsonl)$")

# The environment variable that caps the size of the archive directory of one program.
_MAX_ARCHIVE_BYTES_ENV = "CMON_MAX_ARCHIVE_BYTES"
# The environment variable that caps the number of archive files in one program's log directory.
_MAX_ARCHIVE_FILES_ENV = "CMON_MAX_ARCHIVE_FILES"
# A cap is a plain non-negative integer: anything else in the environment is a typo, not a cap.
_MAX_ARCHIVE_CAP_PATTERN = re.compile(r"^[0-9]+$")
#: The largest count of bytes or files that every language of the family holds exactly. A count
#: beyond it is a typo, not a cap: the TypeScript and the bash family fall back to the default
#: for it, and the Python family does the same.
_MAX_ARCHIVE_CAP_VALUE = 9007199254740991

# The tier of the archives the cap evicts first: the plain ones.
_TIER_PLAIN = 0
# The tier of the archives of the runs that warned: they go after the plain ones.
_TIER_WARN = 1
# The tier of the archives of the runs that failed: they go last.
_TIER_ERROR = 2
# The tiers of the eviction, in the order the cap empties them.
_EVICTION_TIERS = (_TIER_PLAIN, _TIER_WARN, _TIER_ERROR)

# Anchored patterns matching ONLY the level column of family text lines, never message text.
_TEXT_ERROR_LINE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} \| ERROR    \| ")
_TEXT_WARN_LINE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} \| WARN     \| ")

DEFAULT_KEEP_DAYS = 30
DEFAULT_KEEP_FAILED_DAYS = 150
DEFAULT_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000
DEFAULT_MAX_SUMMARY_BYTES = 10 * 1024 * 1024
#: The cap of the archive directory of one program: 100 MiB of archives, 0 disables the cap.
DEFAULT_MAX_ARCHIVE_BYTES = 100 * 1024 * 1024
#: The cap on archive files in one program's log directory: 2000 files, 0 disables the cap.
DEFAULT_MAX_ARCHIVE_FILES = 2000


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


def resolve_max_archive_bytes(
    env: Mapping[str, str], explicit: int | None = None
) -> int:
    """Resolve the cap of the archive directory of one program.

    The explicit option wins, then `CMON_MAX_ARCHIVE_BYTES`, then the default. A value that is
    not a count of bytes falls back to the default, so a typo in the environment never empties
    the archive directory; so does a count beyond the largest the family holds exactly.
    """
    if explicit is not None:
        return explicit
    raw = (env.get(_MAX_ARCHIVE_BYTES_ENV) or "").strip()
    if not raw or not _MAX_ARCHIVE_CAP_PATTERN.match(raw):
        return DEFAULT_MAX_ARCHIVE_BYTES
    value = int(raw)
    if value > _MAX_ARCHIVE_CAP_VALUE:
        return DEFAULT_MAX_ARCHIVE_BYTES
    return value


def resolve_max_archive_files(
    env: Mapping[str, str], explicit: int | None = None
) -> int:
    """Resolve the file-count cap of one program's archive directory.

    The explicit option wins, then `CMON_MAX_ARCHIVE_FILES`, then the default. A value that is
    not a count of files falls back to the default, and so does a count beyond the largest the
    family holds exactly.
    """
    if explicit is not None:
        return explicit
    raw = (env.get(_MAX_ARCHIVE_FILES_ENV) or "").strip()
    if not raw or not _MAX_ARCHIVE_CAP_PATTERN.match(raw):
        return DEFAULT_MAX_ARCHIVE_FILES
    value = int(raw)
    if value > _MAX_ARCHIVE_CAP_VALUE:
        return DEFAULT_MAX_ARCHIVE_FILES
    return value


def _eviction_tier(name: str) -> int:
    """Return the tier an archive is evicted in: the plain ones go first, the failed ones last."""
    if _ERROR_ARCHIVE.search(name):
        return _TIER_ERROR
    if _WARN_ARCHIVE.search(name):
        return _TIER_WARN
    return _TIER_PLAIN


def _is_evictable_archive(name: str) -> bool:
    """Return True for the files the cap may touch: the archives of the runs, never the summary."""
    if _is_summary(name):
        return False
    return name.endswith(".log") or name.endswith(".jsonl")


def _evict_to_archive_cap(
    log_dir: str,
    max_bytes: int,
    exclude_name: str | None = None,
    max_files: int = DEFAULT_MAX_ARCHIVE_FILES,
) -> None:
    """Evict the archives of the oldest runs until the directory satisfies `max_bytes` and `max_files`.

    The plain archives go first, then the `_WARN` ones, then the `_ERROR` ones; inside a tier the
    oldest file goes first. The summary is never evicted (it rotates by its size), and the archive
    of the running session is spared: it is written to right now.
    """
    try:
        entries = os.listdir(log_dir)
    except OSError:
        return
    candidates: list[tuple[str, int, float]] = []
    total = 0
    file_count = 0
    for name in entries:
        if not _is_evictable_archive(name):
            continue
        target = os.path.join(log_dir, name)
        try:
            stat = os.stat(target)
        except FileNotFoundError:
            continue
        total += stat.st_size
        file_count += 1
        if name == exclude_name:
            continue
        candidates.append((name, stat.st_size, stat.st_mtime))

    def over_cap() -> bool:
        return (max_bytes > 0 and total > max_bytes) or (max_files > 0 and file_count > max_files)

    if not over_cap():
        return
    for tier in _EVICTION_TIERS:
        in_tier = [c for c in candidates if _eviction_tier(c[0]) == tier]
        in_tier.sort(key=lambda c: (c[2], c[0]))
        for name, size, _mtime in in_tier:
            if not over_cap():
                return
            try:
                os.unlink(os.path.join(log_dir, name))
            except FileNotFoundError:
                pass
            total -= size
            file_count -= 1


def cleanup_old_archives(
    log_dir: str,
    now: datetime,
    keep_days: int = DEFAULT_KEEP_DAYS,
    cleanup_interval_ms: int = 0,
    keep_failed_days: int = DEFAULT_KEEP_FAILED_DAYS,
    max_archive_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
    exclude_name: str | None = None,
    max_archive_files: int = DEFAULT_MAX_ARCHIVE_FILES,
) -> None:
    """Delete plain archives older than `keep_days` and the archives of runs that warned or failed
    older than `keep_failed_days`, throttled by `cleanup_interval_ms`.

    The same scan keeps the directory below `max_archive_bytes` and `max_archive_files` (0 disables
    either cap): it evicts the oldest archives until the directory fits, the plain ones first.
    `exclude_name` names the archive of the running session, which is never evicted.
    """
    if (keep_days <= 0 and max_archive_bytes <= 0 and max_archive_files <= 0) or not os.path.exists(log_dir):
        return
    now_ms = int(now.timestamp() * 1000)
    if not _should_run_cleanup(log_dir, now_ms, cleanup_interval_ms):
        return

    day_ms = 24 * 60 * 60 * 1000
    if keep_days > 0:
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
                if os.stat(target).st_mtime * 1000 < (
                    failed_limit_ms if _FAILED_ARCHIVE.search(name) else limit_ms
                ):
                    os.unlink(target)
            except FileNotFoundError:
                continue
    if max_archive_bytes > 0 or max_archive_files > 0:
        _evict_to_archive_cap(log_dir, max_archive_bytes, exclude_name, max_archive_files)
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
