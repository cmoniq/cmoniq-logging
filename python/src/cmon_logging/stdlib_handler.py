"""Python stdlib `logging.Handler` bridge routing standard logs into cmon-logging."""

from __future__ import annotations

import logging
from typing import Any

from .logger import Logger
from .types import LogLevel


def _map_stdlib_level(levelno: int) -> LogLevel:
    if levelno >= logging.ERROR:
        return "ERROR"
    if levelno >= logging.WARNING:
        return "WARN"
    if levelno >= logging.INFO:
        return "INFO"
    if levelno >= logging.DEBUG:
        return "DEBUG"
    return "TRACE"


class CmonLoggingHandler(logging.Handler):
    """Bridge Python's standard `logging` module into a `cmon_logging.Logger`.

    Maps stdlib log levels, preserves `record.name` as `logger` field, extracts
    `exc_info` exceptions so `SRQ-CLG-013` cause chains and archive-only stacks
    are emitted automatically, and forwards an optional `event` extra attribute.
    """

    def __init__(self, logger: Logger, *, include_logger_name: bool = True) -> None:
        super().__init__()
        self._cmon_logger = logger
        self._include_logger_name = include_logger_name

    def emit(self, record: logging.LogRecord) -> None:
        try:
            level = _map_stdlib_level(record.levelno)
            msg = record.getMessage()
            fields: dict[str, Any] = {}
            if self._include_logger_name and record.name and record.name != "root":
                fields["logger"] = record.name
            event_name = getattr(record, "event", None)
            if isinstance(event_name, str) and event_name:
                fields["event"] = event_name

            exc: BaseException | None = None
            if record.exc_info and isinstance(record.exc_info, tuple):
                candidate = record.exc_info[1]
                if isinstance(candidate, BaseException):
                    exc = candidate

            if exc is not None:
                fields["err"] = exc

            self._cmon_logger.clog(level, msg, fields if fields else None)
        except Exception:
            self.handleError(record)
