"""Public Logger handle and create_logger() factory."""

from __future__ import annotations

import os
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

from .caller import resolve_caller_skip_paths
from .archive import (
    DEFAULT_CLEANUP_INTERVAL_MS,
    DEFAULT_KEEP_DAYS,
    DEFAULT_MAX_SUMMARY_BYTES,
    DEFAULT_SUMMARY_LEVELS,
    ClogFileSink,
    create_clog_file_sink,
)
from .archive_ops import resolve_max_archive_bytes, resolve_max_archive_files
from .correlation import (
    InvalidCorrelationValueError,
    correlation_keys_from_env,
    current_context,
    merge_correlation_keys,
    rejected_correlation_message,
)
from .error import event_prefix_of, rejected_level_message
from .format import format_console_line, should_use_color
from .logger_core import LoggerCore, merge_fields, normalize_level
from .redact import default_redact
from .outcome_line import OutcomeLine
from .sinks import create_console_sink
from .trace import new_trace_id, sanitize_trace_id
from .types import (
    ColorMode,
    FileFormat,
    KNOWN_LOG_LEVELS,
    LogFields,
    LogLevel,
    LogSink,
    LogThreshold,
    Redactor,
    RunSeverity,
    SinkErrorHandler,
    WritableLike,
    parse_log_level,
    rejected_log_level,
)


def _detect_program_name() -> str:
    entry = sys.argv[0] if sys.argv else ""
    if not entry or entry in ("-c", "-m"):
        return "unknown"
    return Path(entry).stem or "unknown"


def _resolve_redactor(option: bool | Redactor) -> Redactor | None:
    if option is False:
        return None
    if callable(option):
        return option
    return default_redact


class Logger:
    """Public logger handle returned by `create_logger()` and `child()`.

    Supports use as a context manager (`with create_logger(...) as log:`) which
    finalizes the root run archive cleanly on scope exit.
    """

    def __init__(
        self,
        core: LoggerCore,
        bound_fields: LogFields | None,
        is_root: bool,
    ) -> None:
        self._core = core
        self._bound_fields = dict(bound_fields) if bound_fields is not None else None
        self._is_root = is_root

    @property
    def trace_id(self) -> str:
        return self._core.trace_id

    @property
    def program(self) -> str:
        return self._core.program

    @property
    def log_dir(self) -> str:
        return self._core.file_sink.log_dir if self._core.file_sink is not None else ""

    @property
    def archive_path(self) -> str:
        return self._core.file_sink.archive_path if self._core.file_sink is not None else ""

    @property
    def summary_path(self) -> str:
        return self._core.file_sink.summary_path if self._core.file_sink is not None else ""

    @property
    def highest_severity(self) -> RunSeverity:
        return self._core.run_severity()

    def clog(
        self,
        level: LogLevel,
        message: str | BaseException,
        fields: LogFields | None = None,
    ) -> None:
        self._core.emit(normalize_level(level), message, self._bound_fields, fields)

    def cprint(self, level: LogLevel, message: str) -> None:
        normalized = normalize_level(level)
        self._core.print_stream.write(
            f"{format_console_line(normalized, message, self._core.print_use_color)}\n"
        )

    def child(self, bound_fields: LogFields) -> Logger:
        """Return an in-process scoped logger inheriting sinks/trace_id and merging bound fields."""
        return Logger(self._core, merge_fields(self._bound_fields, bound_fields), is_root=False)

    def child_env(self) -> dict[str, str]:
        """Return an environment copy with all set correlation keys, CLOG_ARCHIVE, and CLOG_SUMMARY."""
        keys = merge_correlation_keys(self._core.base_keys, current_context())
        out = dict(self._core.env)
        out["cmon_trace"] = keys.get("cmon_trace", self._core.trace_id)
        if keys.get("cmon_session"):
            out["cmon_session"] = keys["cmon_session"]
        if keys.get("cmon_task"):
            out["cmon_task"] = keys["cmon_task"]
        if keys.get("cmon_request"):
            out["cmon_request"] = keys["cmon_request"]
        if self._core.file_sink is not None:
            out["CLOG_ARCHIVE"] = self._core.file_sink.archive_path
            out["CLOG_SUMMARY"] = self._core.file_sink.summary_path
        return out

    def close(self, exit_code: int | None = None) -> None:
        """Idempotently flush sinks and (for the root owner) finalize the run archive.

        The exit code goes on the end line of the run. The close at the exit of the interpreter
        cannot know it, so a program passes it, or closes the logger with `with`.
        """
        if self._is_root:
            self._core.close(exit_code)

    def outcome_line(self, subject: str, fields: Sequence[str]) -> OutcomeLine:
        """Open the outcome line of a piece of work: one line at its end, with every field of `fields`."""
        return OutcomeLine(self, subject, fields, self._core.now)

    def __enter__(self) -> Logger:
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close(exit_code_of(exc_type, exc_val))

    def trace(self, message: str | BaseException, fields: LogFields | None = None) -> None:
        self.clog("TRACE", message, fields)

    def debug(self, message: str | BaseException, fields: LogFields | None = None) -> None:
        self.clog("DEBUG", message, fields)

    def info(self, message: str | BaseException, fields: LogFields | None = None) -> None:
        self.clog("INFO", message, fields)

    def success(self, message: str | BaseException, fields: LogFields | None = None) -> None:
        self.clog("SUCCESS", message, fields)

    def warn(self, message: str | BaseException, fields: LogFields | None = None) -> None:
        self.clog("WARN", message, fields)

    def error(self, message: str | BaseException, fields: LogFields | None = None) -> None:
        self.clog("ERROR", message, fields)


def create_logger(
    *,
    name: str | None = None,
    dir: str | None = None,
    log_dir: str | None = None,
    file: bool = True,
    format: FileFormat = "text",
    console: bool = True,
    console_stream: WritableLike | None = None,
    console_prefix: bool = True,
    print_stream: WritableLike | None = None,
    color: ColorMode = "auto",
    level: LogThreshold | None = None,
    console_level: LogThreshold | None = None,
    file_level: LogThreshold | None = None,
    summary_levels: Sequence[LogLevel] = DEFAULT_SUMMARY_LEVELS,
    keep_days: int = DEFAULT_KEEP_DAYS,
    cleanup_interval_ms: int = DEFAULT_CLEANUP_INTERVAL_MS,
    max_summary_bytes: int = DEFAULT_MAX_SUMMARY_BYTES,
    max_archive_bytes: int | None = None,
    max_archive_files: int | None = None,
    track_problems_in_git: bool = False,
    redact: bool | Redactor = True,
    sinks: Sequence[LogSink] | None = None,
    on_sink_error: SinkErrorHandler | None = None,
    fields: LogFields | None = None,
    user: str | None = None,
    now: Callable[[], datetime] | None = None,
    env: Mapping[str, str] | None = None,
    pid: int | None = None,
    auto_finalize: bool = True,
    caller_skip_paths: Sequence[str] | None = None,
) -> Logger:
    """Create a structured, zero-dependency cmon-logging logger.

    Pipeline: LogEvent -> Level check -> Redactor -> Sinks[] (isolated via on_sink_error).

    `caller_skip_paths` names files or folders whose frames are never the caller of a line:
    a program that logs through a helper of its own names the helper, so the caller column
    shows the place that called the helper, not the helper itself.
    """
    program = name if name is not None else _detect_program_name()
    effective_env: Mapping[str, str] = env if env is not None else os.environ
    clock = now if now is not None else datetime.now
    effective_pid = pid if pid is not None else os.getpid()
    effective_user = (
        user
        if user is not None
        else (effective_env.get("USER") or effective_env.get("USERNAME") or "unknown")
    )
    trace_id = sanitize_trace_id(effective_env.get("cmon_trace")) or new_trace_id(clock())
    # A correlation value of the environment that does not validate is named once, in the line
    # that reports the rejection, and the keys that do validate stay in the correlation.
    try:
        env_keys = correlation_keys_from_env(effective_env)
    except InvalidCorrelationValueError as err:
        env_keys = err.accepted
        rejected_correlations = err.rejected
    else:
        rejected_correlations = ()
    base_keys = {**env_keys, "cmon_trace": trace_id}

    env_level = parse_log_level(effective_env.get("CMON_LOG_LEVEL"))
    eff_console_level: LogThreshold = console_level or level or env_level or "INFO"
    eff_file_level: LogThreshold = file_level or level or env_level or "DEBUG"
    redactor = _resolve_redactor(redact)

    session_key = current_context().get("cmon_session") or base_keys.get("cmon_session")

    sink_list: list[LogSink] = []
    file_sink: ClogFileSink | None = None

    if file:
        try:
            file_sink = create_clog_file_sink(
                program=program,
                log_dir=log_dir,
                dir=dir,
                env=effective_env,
                now=clock,
                pid=effective_pid,
                format=format,
                session_key=session_key,
                min_level=eff_file_level,
                summary_levels=summary_levels,
                keep_days=keep_days,
                cleanup_interval_ms=cleanup_interval_ms,
                max_summary_bytes=max_summary_bytes,
                max_archive_bytes=resolve_max_archive_bytes(
                    effective_env, max_archive_bytes
                ),
                max_archive_files=resolve_max_archive_files(
                    effective_env, max_archive_files
                ),
                track_problems_in_git=track_problems_in_git,
            )
            sink_list.append(file_sink)
        except BaseException as err:
            if on_sink_error is not None:
                on_sink_error(err, "clog-file")

    if console:
        sink_list.append(
            create_console_sink(
                stream=console_stream if console_stream is not None else sys.stderr,
                min_level=eff_console_level,
                color=color,
                env=effective_env,
                prefix=console_prefix,
            )
        )

    if sinks:
        sink_list.extend(sinks)

    eff_print_stream: WritableLike = print_stream if print_stream is not None else sys.stdout
    print_use_color = should_use_color(color, eff_print_stream, effective_env)

    core = LoggerCore(
        program=program,
        env=effective_env,
        now=clock,
        pid=effective_pid,
        user=effective_user,
        trace_id=trace_id,
        base_keys=base_keys,
        sinks=sink_list,
        file_sink=file_sink,
        redactor=redactor,
        on_sink_error=on_sink_error,
        print_stream=eff_print_stream,
        print_use_color=print_use_color,
        auto_finalize=auto_finalize,
        caller_skip_paths=resolve_caller_skip_paths(caller_skip_paths),
    )

    for rejected in rejected_correlations:
        core.emit(
            "WARN",
            rejected_correlation_message([rejected]),
            None,
            {
                "event": f"{event_prefix_of(program)}.log.correlation.rejected",
                "key": rejected.key,
                "value": rejected.value,
            },
        )

    # A level the library does not know is named once: an input is never dropped silently, and a
    # typo in the environment must not stop the program (SRQ-CLG-008).
    rejected_level = rejected_log_level(effective_env.get("CMON_LOG_LEVEL"), env_level)
    if rejected_level is not None:
        core.emit(
            "WARN",
            rejected_level_message(rejected_level),
            None,
            {
                "event": f"{event_prefix_of(program)}.log.level.rejected",
                "value": rejected_level,
                "known": ",".join(KNOWN_LOG_LEVELS),
                "console_level": eff_console_level,
                "file_level": eff_file_level,
            },
        )
    return Logger(core, fields, is_root=True)


def exit_code_of(exc_type: Any, exc_val: Any) -> int | None:
    """The exit code a `with` block ends the program with, as far as it can be known.

    `SystemExit` carries it (None is 0, a message is 1, as the interpreter treats them), and
    any other exception ends the program with 1. A block that ends normally does not decide it.
    """
    if exc_type is None:
        return None
    if issubclass(exc_type, SystemExit):
        code = exc_val.code
        return 0 if code is None else code if isinstance(code, int) else 1
    return 1
