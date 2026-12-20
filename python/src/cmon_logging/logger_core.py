"""Internal logger core pipeline shared by a root Logger and its scoped children."""

from __future__ import annotations

import atexit
from dataclasses import replace
from datetime import datetime
from typing import Any, Callable, Mapping

from .archive import ClogFileSink
from .build_identity import loaded_build_identity
from .outcome_line import MISSING_FIELD
from .caller import capture_caller
from .correlation import current_context, defined_keys, merge_correlation_keys
from .redact import REDACTION_FAILED
from .error import (
    event_prefix_of,
    is_valid_event_name,
    split_event_name,
    split_logged_error,
    wrong_event_name_message,
)
from .types import (
    CallerInfo,
    LOG_LEVEL_WEIGHT,
    LogEvent,
    LogFields,
    LogLevel,
    LogSink,
    Redactor,
    RunSeverity,
    SinkErrorHandler,
    WritableLike,
    meets_level,
)


def merge_fields(
    base: LogFields | None, extra: LogFields | None
) -> dict[str, Any] | None:
    if not base and not extra:
        return None
    if not base:
        return dict(extra) if extra is not None else None
    if not extra:
        return dict(base)
    return {**base, **extra}


def normalize_level(level: str) -> LogLevel:
    upper = level.strip().upper()
    if upper in LOG_LEVEL_WEIGHT and upper != "SILENT":
        return upper  # type: ignore[return-value]
    raise ValueError(f"Unknown log level: {level!r}")


class LoggerCore:
    """Shared state and dispatch pipeline owned by the root logger and its scoped children."""

    def __init__(
        self,
        *,
        program: str,
        env: Mapping[str, str],
        now: Callable[[], datetime],
        pid: int,
        user: str,
        trace_id: str,
        base_keys: dict[str, str],
        sinks: list[LogSink],
        file_sink: ClogFileSink | None,
        redactor: Redactor | None,
        on_sink_error: SinkErrorHandler | None,
        print_stream: WritableLike,
        print_use_color: bool,
        auto_finalize: bool,
        caller_skip_paths: tuple[str, ...],
    ) -> None:
        self.program = program
        self.caller_skip_paths = caller_skip_paths
        self.env = env
        self.now = now
        self.pid = pid
        self.user = user
        self.trace_id = trace_id
        self.base_keys = base_keys
        self.sinks = sinks
        self.file_sink = file_sink
        self.redactor = redactor
        self.on_sink_error = on_sink_error
        self.print_stream = print_stream
        self.print_use_color = print_use_color
        self.local_severity: RunSeverity = "NONE"
        self.closed = False
        # What the end line of the run reports (SRQ-CLG-016).
        self._started_at = now()
        self._warnings = 0
        self._errors = 0
        self._file_lines = 0
        # The build this run was made of, read once: the run reports the build it loaded, not
        # the build that happens to stand on the disk when the run ends.
        self._build_id = loaded_build_identity()
        self._exit_listener: Callable[[], None] | None = None

        if file_sink is not None and not file_sink.is_child and auto_finalize:
            self._exit_listener = self.close
            atexit.register(self._exit_listener)

    def _update_severity(self, level: LogLevel) -> None:
        if level == "ERROR":
            self.local_severity = "ERROR"
            self._errors += 1
        elif level == "WARN":
            if self.local_severity != "ERROR":
                self.local_severity = "WARN"
            self._warnings += 1

    def run_severity(self) -> RunSeverity:
        """The highest level of the run: its own lines and those child processes wrote into its archive."""
        sink_sev = self.file_sink.highest_severity if self.file_sink is not None else "NONE"
        if "ERROR" in (self.local_severity, sink_sev):
            return "ERROR"
        if "WARN" in (self.local_severity, sink_sev):
            return "WARN"
        return "NONE"

    def _any_sink_accepts(self, level: LogLevel) -> bool:
        for sink in self.sinks:
            min_level = getattr(sink, "min_level", None)
            if min_level is None or meets_level(level, min_level):
                return True
        return False

    def _write(self, event: LogEvent, files_only: bool = False) -> None:
        """Write an event to every sink that accepts its level; `files_only` leaves out the console."""
        for sink in self.sinks:
            min_level = getattr(sink, "min_level", None)
            if min_level is not None and not meets_level(event.level, min_level):
                continue
            if files_only and getattr(sink, "name", None) == "console":
                continue
            if sink is self.file_sink:
                self._file_lines += 1
            try:
                sink.write(event)
            except BaseException as err:
                if self.on_sink_error is not None:
                    self.on_sink_error(err, getattr(sink, "name", None) or "custom-sink")

    def _report_caller_recovery(self, err: BaseException) -> None:
        """The caller of a line could not be read: a WARN names the event, and the line still goes out."""
        self.emit(
            "WARN",
            err,
            None,
            {"event": f"{event_prefix_of(self.program)}.log.caller.recovery"},
            caller=CallerInfo(module=self.program, func="capture_caller", line=0),
        )

    def emit(
        self,
        level: LogLevel,
        message: str | BaseException,
        bound: LogFields | None,
        call_fields: LogFields | None = None,
        files_only: bool = False,
        caller: CallerInfo | None = None,
    ) -> None:
        self._update_severity(level)
        if not self._any_sink_accepts(level):
            return

        merged = merge_fields(bound, call_fields)
        event_name, without_event = split_event_name(merged)
        text, err_fields, logged_error = split_logged_error(message, without_event)
        fields = err_fields if err_fields is not None else without_event

        keys = merge_correlation_keys(self.base_keys, current_context())
        correlation = defined_keys(
            {
                "cmon_session": keys.get("cmon_session"),
                "cmon_task": keys.get("cmon_task"),
                "cmon_request": keys.get("cmon_request"),
            }
        )

        caller_info = (
            caller
            if caller is not None
            else capture_caller(self.caller_skip_paths, on_recovery=self._report_caller_recovery)
        )

        event = LogEvent(
            timestamp=self.now(),
            level=level,
            message=text,
            fields=fields,
            caller=caller_info,
            user=self.user,
            program=self.program,
            pid=self.pid,
            trace_id=keys.get("cmon_trace", self.trace_id),
            correlation=correlation if correlation else None,
            event=event_name,
            error=logged_error,
        )
        if self.redactor is not None:
            try:
                event = self.redactor(event)
            except BaseException as err:
                # The safety net fails closed: an event that could not be scrubbed keeps none of its text.
                event = replace(event, message=REDACTION_FAILED, fields=None, error=None)
                if self.on_sink_error is not None:
                    self.on_sink_error(err, "redactor")

        self._write(event, files_only)

        if event_name is not None and not is_valid_event_name(event_name):
            self._update_severity("WARN")
            self._write(
                replace(
                    event,
                    level="WARN",
                    message=wrong_event_name_message(event_name),
                    fields=None,
                    event=None,
                    error=None,
                )
            )

    def _write_end_line(self, exit_code: int | None) -> None:
        """The last line of a run that owns its archive (SRQ-CLG-016): one line to find a run by its
        outcome without reading it. A run that wrote nothing keeps its empty archive deleted.
        The library writes it, often from atexit where no frame of the program is on the stack, so
        its caller is fixed: `<program>:finalize:0`, as in TypeScript and bash."""
        sink = self.file_sink
        if sink is None or sink.is_child or sink.is_session_archive or self._file_lines == 0:
            return
        severity = self.run_severity()
        duration_ms = int((self.now() - self._started_at).total_seconds() * 1000)
        # An error that ends with the exit code 0 is a failure the caller of the program cannot see.
        self.emit(
            "WARN" if (self._errors > 0 or severity == "ERROR") and exit_code == 0 else "INFO",
            "the run finished",
            None,
            {
                "event": f"{event_prefix_of(self.program)}.run.finished",
                "outcome": "ok" if severity == "NONE" else severity.lower(),
                "exit_code": MISSING_FIELD if exit_code is None else exit_code,
                "duration_ms": duration_ms,
                "warnings": self._warnings,
                "errors": self._errors,
                "build_id": self._build_id,
            },
            files_only=True,
            caller=CallerInfo(module=self.program, func="finalize", line=0),
        )

    def close(self, exit_code: int | None = None) -> None:
        """Finish the run; the exit code goes on its end line (`missing` when it is not known)."""
        if self.closed:
            return
        self._write_end_line(exit_code)
        self.closed = True
        if self._exit_listener is not None:
            atexit.unregister(self._exit_listener)
            self._exit_listener = None
        for sink in self.sinks:
            try:
                flush_fn = getattr(sink, "flush", None)
                if callable(flush_fn):
                    flush_fn()
                close_fn = getattr(sink, "close", None)
                if callable(close_fn):
                    close_fn()
            except BaseException as err:
                if self.on_sink_error is not None:
                    self.on_sink_error(err, getattr(sink, "name", None) or "custom-sink")
