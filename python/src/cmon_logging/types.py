"""Canonical types and level utilities for the cmon-logging family."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from types import MappingProxyType
from typing import Any, Callable, Literal, Mapping, Protocol, runtime_checkable

LogLevel = Literal["TRACE", "DEBUG", "INFO", "SUCCESS", "WARN", "ERROR"]
"""Canonical log levels shared across Bash, Python, and TypeScript variations."""

LogThreshold = Literal["TRACE", "DEBUG", "INFO", "SUCCESS", "WARN", "ERROR", "SILENT"]
"""Minimum level filter for a logger or sink; 'SILENT' suppresses all output."""

LOG_LEVEL_WEIGHT: Mapping[LogThreshold, int] = MappingProxyType(
    {
        "TRACE": 10,
        "DEBUG": 20,
        "INFO": 30,
        "SUCCESS": 35,
        "WARN": 40,
        "ERROR": 50,
        "SILENT": 100,
    }
)
"""Numeric ordering used for level filtering and severity escalation."""

KNOWN_LOG_LEVELS: tuple[LogThreshold, ...] = tuple(LOG_LEVEL_WEIGHT.keys())
"""The levels and thresholds the library knows, in the order of their weight."""

RunSeverity = Literal["NONE", "WARN", "ERROR"]
"""Severity rank tracked across a run for archive naming on finalize/close."""

ColorMode = Literal["auto", "always", "never"]
"""ANSI color behavior for console sinks."""

FileFormat = Literal["text", "jsonl"]
"""Archive/file serialization format."""

LogFields = Mapping[str, Any]
"""Optional structured context attached to a log event."""


@dataclass(frozen=True, slots=True)
class CallerInfo:
    """Source location captured from the call stack."""

    module: str
    func: str
    line: int


@dataclass(frozen=True, slots=True)
class LoggedError:
    """Details of a logged exception; stack is kept apart for archive-only output (SRQ-CLG-013)."""

    name: str
    message: str
    code: str | None = None
    cause: str | None = None
    stack: str | None = None


@dataclass(frozen=True, slots=True)
class LogEvent:
    """Immutable canonical event flowing through the logging pipeline."""

    timestamp: datetime
    level: LogLevel
    message: str
    caller: CallerInfo
    user: str
    program: str
    pid: int
    trace_id: str
    fields: LogFields | None = None
    correlation: Mapping[str, str] | None = None
    event: str | None = None
    error: LoggedError | None = None


@runtime_checkable
class WritableLike(Protocol):
    """Minimal writable stream interface (satisfied by sys.stderr / sys.stdout)."""

    def write(self, chunk: str) -> Any: ...


@runtime_checkable
class LogSink(Protocol):
    """Pluggable output target for log events."""

    @property
    def name(self) -> str: ...

    @property
    def min_level(self) -> LogThreshold | None: ...

    def write(self, event: LogEvent) -> None: ...


Redactor = Callable[[LogEvent], LogEvent]
"""Transform applied to every event before dispatch to sinks (e.g. secret redaction)."""

SinkErrorHandler = Callable[[BaseException, str], None]
"""Callback invoked when a sink raises, preventing logging errors from crashing callers."""


def parse_log_level(raw: str | None) -> LogThreshold | None:
    """Parse a level or threshold string (case-insensitive), returning None if invalid."""
    if not raw:
        return None
    upper = raw.strip().upper()
    if upper in LOG_LEVEL_WEIGHT:
        return upper  # type: ignore[return-value]
    return None


def rejected_log_level(raw: str | None, parsed: LogThreshold | None) -> str | None:
    """The value of the environment that names no level, or None when it names one or says nothing.

    The parser answers None for a value it does not know; the caller needs the value itself,
    to name it in the line that reports the rejection.
    """
    if not raw:
        return None
    value = raw.strip()
    if not value or parsed is not None:
        return None
    return value


def meets_level(level: LogLevel, min_level: LogThreshold) -> bool:
    """Return True when `level` meets or exceeds `min_level`."""
    return LOG_LEVEL_WEIGHT[level] >= LOG_LEVEL_WEIGHT[min_level]
