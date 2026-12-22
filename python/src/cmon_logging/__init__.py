"""cmon-logging — The Python variation of the cmon-logging family (zero dependencies)."""

from __future__ import annotations

from typing import Any

from .archive import (
    CLOG_DIR_NAME,
    DEFAULT_CLEANUP_INTERVAL_MS,
    DEFAULT_KEEP_DAYS,
    DEFAULT_KEEP_FAILED_DAYS,
    DEFAULT_MAX_ARCHIVE_BYTES,
    DEFAULT_MAX_ARCHIVE_FILES,
    DEFAULT_MAX_SUMMARY_BYTES,
    DEFAULT_SUMMARY_LEVELS,
    ClogFileSink,
    ResolvedLogDir,
    cleanup_old_archives,
    create_clog_file_sink,
    ensure_log_dir,
    resolve_log_dir,
    sanitize_program_name,
    sanitize_session_filename,
)
from .archive_ops import resolve_max_archive_bytes, resolve_max_archive_files
from .detect_test_run import find_test_file, is_test_file_name
from .correlation import (
    CONTEXT_KEYS,
    CORRELATION_KEYS,
    CorrelationKey,
    CorrelationKeys,
    InvalidCorrelationValueError,
    RejectedCorrelationValue,
    correlation_keys_from_env,
    current_context,
    defined_keys,
    merge_correlation_keys,
    sanitize_correlation_value,
    sanitize_session_key,
    with_context,
)
from .outcome_line import MISSING_FIELD, OutcomeLine
from .error import (
    EVENT_NAME_PATTERN,
    MAX_CAUSE_LEVELS,
    cause_chain,
    describe_error,
    event_prefix_of,
    error_fields,
    is_valid_event_name,
    split_event_name,
    split_logged_error,
    wrong_event_name_message,
)
from .format import (
    escape_column,
    escape_single_line,
    format_archive_stamp,
    format_console_line,
    format_fields,
    format_file_line,
    format_json_line,
    format_time,
    should_use_color,
)
from .logger import Logger, create_logger
from .reader import ParsedLogLine, TraceStatus, check_trace_status, parse_log_line
from .redact import REDACTED, REDACTION_FAILED, default_redact, is_sensitive_key, redact_text, split_key_words
from .sinks import ConsoleSink, JsonlSink, create_console_sink, create_jsonl_sink
from .stdlib_handler import CmonLoggingHandler
from .trace import hex_to_trace, new_trace_id, sanitize_trace_id, trace_to_hex
from .types import (
    LOG_LEVEL_WEIGHT,
    CallerInfo,
    ColorMode,
    FileFormat,
    LogEvent,
    LogFields,
    LoggedError,
    LogLevel,
    LogSink,
    LogThreshold,
    Redactor,
    RunSeverity,
    SinkErrorHandler,
    WritableLike,
    meets_level,
    parse_log_level,
)
from .w3c import (
    BAGGAGE_HEADER,
    TRACEPARENT_HEADER,
    HeaderLookup,
    context_from_headers,
    outgoing_headers,
    with_request_context,
)

_shared: Logger | None = None


def get_logger(**options: Any) -> Logger:
    """Return the lazily-initialized process-wide default logger."""
    global _shared
    if _shared is None:
        _shared = create_logger(**options)
    return _shared


def configure_logger(**options: Any) -> Logger:
    """Replace the process-wide default logger (closing any previous instance cleanly)."""
    global _shared
    reset_default_logger()
    _shared = create_logger(**options)
    return _shared


def reset_default_logger() -> None:
    """Close and clear the process-wide default logger (useful in tests and graceful shutdown)."""
    global _shared
    if _shared is not None:
        _shared.close()
        _shared = None


def clog(
    level: LogLevel, message: str | BaseException, fields: LogFields | None = None
) -> None:
    """Write a log line through the default logger (file + stderr console)."""
    get_logger().clog(level, message, fields)


def cprint(level: LogLevel, message: str) -> None:
    """Write explicit UI output to stdout without writing a log line."""
    get_logger().cprint(level, message)


__all__ = [
    "BAGGAGE_HEADER",
    "CLOG_DIR_NAME",
    "CONTEXT_KEYS",
    "CORRELATION_KEYS",
    "CallerInfo",
    "ClogFileSink",
    "CmonLoggingHandler",
    "ColorMode",
    "ConsoleSink",
    "CorrelationKey",
    "CorrelationKeys",
    "DEFAULT_CLEANUP_INTERVAL_MS",
    "DEFAULT_KEEP_DAYS",
    "DEFAULT_KEEP_FAILED_DAYS",
    "DEFAULT_MAX_ARCHIVE_BYTES",
    "DEFAULT_MAX_ARCHIVE_FILES",
    "DEFAULT_MAX_SUMMARY_BYTES",
    "DEFAULT_SUMMARY_LEVELS",
    "EVENT_NAME_PATTERN",
    "FileFormat",
    "HeaderLookup",
    "InvalidCorrelationValueError",
    "JsonlSink",
    "LOG_LEVEL_WEIGHT",
    "LogEvent",
    "LogFields",
    "LogLevel",
    "LogSink",
    "LogThreshold",
    "LoggedError",
    "Logger",
    "MAX_CAUSE_LEVELS",
    "MISSING_FIELD",
    "OutcomeLine",
    "ParsedLogLine",
    "REDACTED",
    "REDACTION_FAILED",
    "Redactor",
    "RejectedCorrelationValue",
    "ResolvedLogDir",
    "RunSeverity",
    "SinkErrorHandler",
    "TRACEPARENT_HEADER",
    "TraceStatus",
    "WritableLike",
    "cause_chain",
    "check_trace_status",
    "cleanup_old_archives",
    "clog",
    "configure_logger",
    "context_from_headers",
    "correlation_keys_from_env",
    "cprint",
    "create_clog_file_sink",
    "create_console_sink",
    "create_jsonl_sink",
    "create_logger",
    "current_context",
    "default_redact",
    "defined_keys",
    "describe_error",
    "ensure_log_dir",
    "event_prefix_of",
    "error_fields",
    "escape_column",
    "escape_single_line",
    "format_archive_stamp",
    "format_console_line",
    "format_fields",
    "format_file_line",
    "format_json_line",
    "format_time",
    "get_logger",
    "hex_to_trace",
    "is_sensitive_key",
    "is_valid_event_name",
    "meets_level",
    "merge_correlation_keys",
    "new_trace_id",
    "outgoing_headers",
    "parse_log_line",
    "parse_log_level",
    "redact_text",
    "reset_default_logger",
    "resolve_log_dir",
    "resolve_max_archive_bytes",
    "resolve_max_archive_files",
    "find_test_file",
    "is_test_file_name",
    "sanitize_correlation_value",
    "sanitize_program_name",
    "sanitize_session_filename",
    "sanitize_session_key",
    "sanitize_trace_id",
    "should_use_color",
    "split_event_name",
    "split_key_words",
    "split_logged_error",
    "trace_to_hex",
    "with_context",
    "with_request_context",
    "wrong_event_name_message",
]
