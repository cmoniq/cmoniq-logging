"""Race-free file sink implementing the cmon-logging archive + summary convention."""

from __future__ import annotations

import os
import re
import tempfile
from dataclasses import dataclass
from datetime import datetime
from typing import Callable, Mapping, Sequence

from .archive_ops import (
    LOG_DIR_MODE,
    DEFAULT_CLEANUP_INTERVAL_MS,
    DEFAULT_KEEP_DAYS,
    DEFAULT_KEEP_FAILED_DAYS,
    DEFAULT_MAX_ARCHIVE_BYTES,
    DEFAULT_MAX_ARCHIVE_FILES,
    DEFAULT_MAX_SUMMARY_BYTES,
    append_line,
    cleanup_old_archives,
    escalate_severity,
    maybe_rotate_summary,
    reserve_archive_path,
    scan_archive_severity,
)
from .detect_test_run import find_test_file
from .format import format_archive_stamp, format_file_line, format_json_line
from .types import FileFormat, LogEvent, LogLevel, LogThreshold, RunSeverity, meets_level

CLOG_DIR_NAME = "_clog"
#: The folder below the temp folder that takes the logs of test runs (SRQ-CLG-019).
TEST_LOG_DIR_NAME = "cmon-logging-tests"
"""Classic directory name used when a caller explicitly passes `dir`."""

_SUMMARY_SUFFIX = "_csummary.log"

DEFAULT_SUMMARY_LEVELS: tuple[LogLevel, ...] = ("INFO", "SUCCESS", "WARN", "ERROR")
"""Default summary levels matching the Bash/TypeScript family."""

_SAFE_GITIGNORE = "\n".join(
    [
        "# Ignore all cmon-logging files inside _clog by default so logs never dirty git repos.",
        "*",
        "",
    ]
)

_LEGACY_TRACKED_GITIGNORE = "\n".join(
    [
        "# Ignore clog archive logs (they start with 20XX for the year)",
        "*.log",
        "",
        "# Ignore clog summary logs",
        f"*{_SUMMARY_SUFFIX}",
        "",
        "# Explicitly track WARN and ERROR logs (legacy opt-in)",
        "!*_WARN.log",
        "!*_ERROR.log",
        "",
    ]
)

_UNSAFE_PROGRAM_RE = re.compile(r"[^A-Za-z0-9._-]+")


def sanitize_program_name(name: str) -> str:
    """Safe filename sanitization for program names."""
    cleaned = _UNSAFE_PROGRAM_RE.sub("_", name.strip())
    return cleaned or "unknown"


def sanitize_session_filename(session: str) -> str:
    """Safe filename sanitization for `cmon_session` keys (`<host>:<id>` -> `<host>__<id>`)."""
    cleaned = _UNSAFE_PROGRAM_RE.sub("_", session.strip().replace(":", "__"))
    return cleaned or "unknown"


@dataclass(frozen=True, slots=True)
class ResolvedLogDir:
    log_dir: str
    is_clog_dir: bool


def resolve_log_dir(
    *,
    program: str,
    env: Mapping[str, str],
    log_dir: str | None = None,
    dir: str | None = None,
    test_file: str | None = None,
) -> ResolvedLogDir:
    """Resolve where log files are stored.

    Precedence:
      1. `log_dir` (used directly)
      2. `dir` (uses `<dir>/_clog` for explicit opt-in to the classic convention)
      3. `env["CMON_LOG_DIR"]` (used directly)
      4. in a test run (`test_file` names its test file): `<TMPDIR>/cmon-logging-tests/<program>` (SRQ-CLG-019)
      5. XDG state dir: `<XDG_STATE_HOME || ~/.local/state>/cmon-logging/<program>`
    """
    if log_dir:
        return ResolvedLogDir(log_dir=log_dir, is_clog_dir=False)
    if dir:
        return ResolvedLogDir(log_dir=os.path.join(dir, CLOG_DIR_NAME), is_clog_dir=True)
    env_dir = env.get("CMON_LOG_DIR", "").strip()
    if env_dir:
        return ResolvedLogDir(log_dir=env_dir, is_clog_dir=False)
    if test_file:
        temp_dir = env.get("TMPDIR", "").strip() or tempfile.gettempdir()
        return ResolvedLogDir(
            log_dir=os.path.join(temp_dir, TEST_LOG_DIR_NAME, sanitize_program_name(program)),
            is_clog_dir=False,
        )
    xdg_state = env.get("XDG_STATE_HOME", "").strip()
    if xdg_state:
        state_home = xdg_state
    else:
        home = env.get("HOME") or os.path.expanduser("~")
        state_home = os.path.join(home, ".local", "state")
    return ResolvedLogDir(
        log_dir=os.path.join(state_home, "cmon-logging", sanitize_program_name(program)),
        is_clog_dir=False,
    )


def ensure_log_dir(
    log_dir: str,
    *,
    is_clog_dir: bool,
    track_problems_in_git: bool,
) -> None:
    """Ensure the log directory exists and write `_clog/.gitignore` when appropriate."""
    os.makedirs(log_dir, mode=LOG_DIR_MODE, exist_ok=True)
    if is_clog_dir:
        gitignore = os.path.join(log_dir, ".gitignore")
        if not os.path.exists(gitignore):
            content = _LEGACY_TRACKED_GITIGNORE if track_problems_in_git else _SAFE_GITIGNORE
            with open(gitignore, "w", encoding="utf-8") as fh:
                fh.write(content)


class ClogFileSink:
    """Race-free file sink implementing the cmon-logging archive + summary convention.

    - Atomically reserves a unique archive filename (`O_CREAT | O_EXCL`) so concurrent
      starts in the same millisecond never collide.
    - Keeps `archive_path` immutable during the run so parent + child processes share one
      file safely via `O_APPEND`.
    - On root `finalize()`/`close()`, removes empty unused archives and otherwise runs a
      constant-memory streaming scan to rename once with full WARN -> ERROR escalation.
    """

    def __init__(
        self,
        *,
        program: str,
        env: Mapping[str, str],
        now: Callable[[], datetime],
        pid: int,
        format: FileFormat,
        min_level: LogThreshold,
        summary_levels: Sequence[LogLevel],
        keep_days: int,
        cleanup_interval_ms: int,
        max_summary_bytes: int,
        max_archive_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
        max_archive_files: int = DEFAULT_MAX_ARCHIVE_FILES,
        track_problems_in_git: bool,
        session_key: str | None = None,
        log_dir: str | None = None,
        dir: str | None = None,
    ) -> None:
        self._name = "clog-file"
        self._min_level: LogThreshold = min_level
        self._format: FileFormat = format
        self._summary_set: frozenset[LogLevel] = frozenset(summary_levels)
        self._max_summary_bytes = max_summary_bytes
        self._severity: RunSeverity = "NONE"
        self._finalized = False

        safe_name = sanitize_program_name(program)
        parent_archive = env.get("CLOG_ARCHIVE", "").strip()
        self._is_child = bool(parent_archive)
        if parent_archive.endswith(".jsonl"):
            self._format = "jsonl"
        elif parent_archive.endswith(".log"):
            self._format = "text"
        self._ext = ".jsonl" if self._format == "jsonl" else ".log"
        self._is_session_archive = not self._is_child and bool(session_key)
        # The archive of the running session is written to right now: the cap never evicts it.
        session_archive_name = (
            f"session_{sanitize_session_filename(session_key)}{self._ext}"
            if self._is_session_archive and session_key
            else None
        )

        if parent_archive:
            self._archive_path = parent_archive
            self._log_dir = os.path.dirname(parent_archive)
            parent_summary = env.get("CLOG_SUMMARY", "").strip()
            self._summary_path = parent_summary or os.path.join(
                self._log_dir, f"{safe_name}{_SUMMARY_SUFFIX}"
            )
        else:
            resolved = resolve_log_dir(
                program=safe_name, env=env, log_dir=log_dir, dir=dir, test_file=find_test_file()
            )
            self._log_dir = resolved.log_dir
            ensure_log_dir(
                self._log_dir,
                is_clog_dir=resolved.is_clog_dir,
                track_problems_in_git=track_problems_in_git,
            )
            cleanup_old_archives(
                self._log_dir,
                now(),
                keep_days,
                cleanup_interval_ms,
                DEFAULT_KEEP_FAILED_DAYS,
                max_archive_bytes,
                session_archive_name,
                max_archive_files,
            )
            if session_archive_name:
                self._archive_path = os.path.join(self._log_dir, session_archive_name)
            else:
                self._archive_path = reserve_archive_path(
                    self._log_dir, format_archive_stamp(now()), safe_name, pid, self._ext
                )
            self._summary_path = os.path.join(self._log_dir, f"{safe_name}{_SUMMARY_SUFFIX}")

    @property
    def name(self) -> str:
        return self._name

    @property
    def min_level(self) -> LogThreshold:
        return self._min_level

    @property
    def log_dir(self) -> str:
        return self._log_dir

    @property
    def archive_path(self) -> str:
        return self._archive_path

    @property
    def summary_path(self) -> str:
        return self._summary_path

    @property
    def is_child(self) -> bool:
        return self._is_child

    @property
    def is_session_archive(self) -> bool:
        """Many runs share a session archive, so none of them owns it (SRQ-CLG-015)."""
        return self._is_session_archive

    @property
    def highest_severity(self) -> RunSeverity:
        return self._severity

    def write(self, event: LogEvent) -> None:
        if not meets_level(event.level, self._min_level):
            return
        serialized = (
            format_json_line(event) if self._format == "jsonl" else format_file_line(event)
        )
        append_line(self._archive_path, serialized)

        if event.level == "ERROR":
            self._severity = escalate_severity(self._severity, "ERROR")
        elif event.level == "WARN":
            self._severity = escalate_severity(self._severity, "WARN")

        if event.level in self._summary_set:
            maybe_rotate_summary(self._summary_path, self._max_summary_bytes)
            append_line(self._summary_path, serialized)

    def finalize(self) -> None:
        if self._finalized:
            return
        self._finalized = True
        if self._is_child or self._is_session_archive or not os.path.exists(self._archive_path):
            return

        # Clean up an empty reserved archive if neither parent nor any child wrote a line.
        try:
            if os.stat(self._archive_path).st_size == 0:
                os.unlink(self._archive_path)
                return
        except OSError:
            return

        final_severity = escalate_severity(
            self._severity, scan_archive_severity(self._archive_path, self._format)
        )
        self._severity = final_severity
        if final_severity == "NONE":
            return

        suffix = f"_{final_severity}{self._ext}"
        if self._archive_path.endswith(suffix):
            return
        renamed = self._archive_path[: -len(self._ext)] + suffix
        try:
            os.replace(self._archive_path, renamed)
            self._archive_path = renamed
        except FileNotFoundError:
            pass

    def close(self) -> None:
        self.finalize()


def create_clog_file_sink(
    *,
    program: str,
    env: Mapping[str, str],
    now: Callable[[], datetime],
    pid: int,
    format: FileFormat = "text",
    min_level: LogThreshold = "DEBUG",
    summary_levels: Sequence[LogLevel] = DEFAULT_SUMMARY_LEVELS,
    keep_days: int = DEFAULT_KEEP_DAYS,
    cleanup_interval_ms: int = DEFAULT_CLEANUP_INTERVAL_MS,
    max_summary_bytes: int = DEFAULT_MAX_SUMMARY_BYTES,
    max_archive_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
    max_archive_files: int = DEFAULT_MAX_ARCHIVE_FILES,
    track_problems_in_git: bool = False,
    session_key: str | None = None,
    log_dir: str | None = None,
    dir: str | None = None,
) -> ClogFileSink:
    """Create a race-free ClogFileSink implementing the cmon-logging archive convention."""
    return ClogFileSink(
        program=program,
        env=env,
        now=now,
        pid=pid,
        format=format,
        min_level=min_level,
        summary_levels=summary_levels,
        keep_days=keep_days,
        cleanup_interval_ms=cleanup_interval_ms,
        max_summary_bytes=max_summary_bytes,
        max_archive_bytes=max_archive_bytes,
        max_archive_files=max_archive_files,
        track_problems_in_git=track_problems_in_git,
        session_key=session_key,
        log_dir=log_dir,
        dir=dir,
    )


__all__ = [
    "CLOG_DIR_NAME",
    "ClogFileSink",
    "DEFAULT_CLEANUP_INTERVAL_MS",
    "DEFAULT_KEEP_DAYS",
    "DEFAULT_KEEP_FAILED_DAYS",
    "DEFAULT_MAX_ARCHIVE_BYTES",
    "DEFAULT_MAX_ARCHIVE_FILES",
    "DEFAULT_MAX_SUMMARY_BYTES",
    "DEFAULT_SUMMARY_LEVELS",
    "ResolvedLogDir",
    "cleanup_old_archives",
    "create_clog_file_sink",
    "ensure_log_dir",
    "resolve_log_dir",
    "sanitize_program_name",
    "sanitize_session_filename",
]
