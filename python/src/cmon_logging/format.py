"""Formatting helpers for text archives, JSONL output, and minimal stderr console output.

A failure of the formatting is reported with a warning: the formatter has no logger of its own, and
a logger of its own would recurse into the call that formats the line.
"""

from __future__ import annotations

import json
import re
import warnings
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Any

from .correlation import CONTEXT_KEYS
from .types import ColorMode, LogEvent, LogFields, LogLevel

_LEVEL_WIDTH = 8
_YELLOW = "\u001b[33m"
_RED = "\u001b[31m"
_GREEN = "\u001b[32m"
_DIM = "\u001b[2m"
_RESET = "\u001b[0m"

_NEEDS_QUOTING_RE = re.compile(r'[\s|"=]')

#: The factors of the time of a line: the seconds of a minute, the minutes of an hour, the
#: microseconds of a millisecond.
_SECONDS_PER_MINUTE = 60
_MINUTES_PER_HOUR = 60
_MICROSECONDS_PER_MILLISECOND = 1000

#: The widths of the digits of the time of a line: the milliseconds of a second, the hours and the
#: minutes of the offset of the zone, the digits of the hex code of a control character.
_MILLISECOND_DIGITS = 3
_OFFSET_DIGITS = 2
_ESCAPE_HEX_DIGITS = 4

#: The verdict of a level on the console: the console carries one verdict per line.
_CONSOLE_VERDICT: dict[str, str] = {"WARN": "WARN:", "ERROR": "ERR:"}

#: The placeholder of a value that JSON cannot write; the failure is reported beside it.
_UNSERIALIZABLE = "[Unserializable]"

#: The separators of a JSON value without a space, so that the lines of the family match.
_JSON_SEPARATORS = (",", ":")


def format_time(now: datetime) -> str:
    """Local machine time with milliseconds and the offset of the zone, `YYYY-MM-DD HH:MM:SS.mmm±HH:MM`.

    Lines of the same second keep their order, and an hour repeated by a change of the daylight
    saving time stays unambiguous (SRQ-CLG-006). A naive time is taken as local time.
    """
    local = now.astimezone()
    offset_minutes = int(local.utcoffset().total_seconds() // _SECONDS_PER_MINUTE)  # type: ignore[union-attr]
    sign = "-" if offset_minutes < 0 else "+"
    hours, minutes = divmod(abs(offset_minutes), _MINUTES_PER_HOUR)
    return (
        f"{local.strftime('%Y-%m-%d %H:%M:%S')}."
        f"{local.microsecond // _MICROSECONDS_PER_MILLISECOND:0{_MILLISECOND_DIGITS}d}"
        f"{sign}{hours:0{_OFFSET_DIGITS}d}:{minutes:0{_OFFSET_DIGITS}d}"
    )


def format_archive_stamp(now: datetime) -> str:
    """Archive filename timestamp matching Bash `%Y%m%d_%H%M%S_%3N`."""
    ms = now.microsecond // _MICROSECONDS_PER_MILLISECOND
    return f"{now.strftime('%Y%m%d_%H%M%S')}_{ms:0{_MILLISECOND_DIGITS}d}"


_CONTROL_CHARACTERS = re.compile(r"[\x01-\x1f\x7f]")


def escape_single_line(text: str) -> str:
    """Guarantee single-line, inert text: line breaks become `\\n`, NULs are dropped, and every
    other control character becomes `\\u00XX`, so that a value can neither add a line nor send an
    escape sequence to the terminal that shows the archive (OWASP: encode event data)."""
    text = text.replace("\x00", "").replace("\r\n", "\\n").replace("\r", "\\n").replace("\n", "\\n")
    return _CONTROL_CHARACTERS.sub(lambda m: f"\\u{ord(m.group(0)):0{_ESCAPE_HEX_DIGITS}x}", text)


def escape_column(text: str) -> str:
    """Escape the column separator of the text line so a value can never add a column."""
    return text.replace("|", "\\|")


def _serialize_field_value(value: Any) -> str:
    """Write one field value as the text of a `k=v` token: a string as it is, every other value through JSON.

    A value that JSON cannot write is reported with its cause and takes the placeholder that names
    the loss.
    """
    if isinstance(value, str):
        clean = escape_single_line(value)
        return json.dumps(clean, ensure_ascii=False) if _NEEDS_QUOTING_RE.search(clean) else clean
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if value is None:
        return "null"
    if isinstance(value, BaseException):
        return json.dumps(escape_single_line(str(value)), ensure_ascii=False)
    try:
        return escape_single_line(json.dumps(value, ensure_ascii=False, separators=_JSON_SEPARATORS))
    except (TypeError, ValueError) as err:
        # The logger of the program cannot be used here: a logger of its own would recurse into the
        # call that formats the line. The warning is the channel that names the failure without a
        # line of its own.
        warnings.warn(
            f"a field value of the type {type(value).__name__} cannot be written as JSON: "
            f"{type(err).__name__}: {err} - the way out: log a value of a type JSON writes "
            "(str, int, float, bool, None, list, dict)",
            RuntimeWarning,
            stacklevel=2,
        )
        return json.dumps(_UNSERIALIZABLE, ensure_ascii=False)


def _format_error_details(value: Any) -> str:
    """Write the details of an error as tokens of their own: `err.<name>=<value>` for each of them."""
    if not isinstance(value, Mapping):
        return _serialize_field_value(value)
    return " ".join(
        f"err.{escape_single_line(str(k))}={_serialize_field_value(v)}" for k, v in value.items()
    )


def format_fields(fields: LogFields | None) -> str:
    """Render optional structured fields as compact `k=v` tokens for text log lines."""
    if not fields:
        return ""
    return " ".join(
        _format_error_details(v)
        if k == "err"
        else f"{escape_single_line(str(k))}={_serialize_field_value(v)}"
        for k, v in fields.items()
    )


def _correlation_tail(event: LogEvent) -> str:
    """The correlation keys of the event as the tail of the text line: the trace first, then the keys that are set."""
    parts = [f"cmon_trace={escape_column(escape_single_line(event.trace_id))}"]
    keys = event.correlation or {}
    for key in CONTEXT_KEYS:
        value = keys.get(key)
        if value is not None:
            parts.append(f"{key}={escape_column(escape_single_line(value))}")
    return " | ".join(parts)


def format_file_line(event: LogEvent) -> str:
    """Format a LogEvent in the canonical single-line pipe-delimited family format.

    `YYYY-MM-DD HH:MM:SS | LEVEL    | module:func:line | USER | message [| event=<name> <fields> err.stack=…] | cmon_trace=<id> [| cmon_session=…]`
    """
    level = event.level.ljust(_LEVEL_WIDTH)
    caller = escape_column(
        escape_single_line(f"{event.caller.module}:{event.caller.func}:{event.caller.line}")
    )
    user = escape_column(escape_single_line(event.user))
    # A message framed by blank lines for the console (a hook's refusal) starts no line of the
    # archive with an escaped line break: the frame is the console's, not the message's.
    msg = escape_column(escape_single_line(event.message.strip("\r\n")))
    tokens: list[str] = []
    if event.event is not None:
        tokens.append(f"event={_serialize_field_value(event.event)}")
    fields_text = format_fields(event.fields)
    if fields_text:
        tokens.append(fields_text)
    # The stack belongs to the archive of the run, never to the console (SRQ-CLG-013).
    if event.error is not None and event.error.stack:
        tokens.append(f"err.stack={_serialize_field_value(event.error.stack)}")
    fields_part = f" | {escape_column(' '.join(tokens))}" if tokens else ""
    return f"{format_time(event.timestamp)} | {level} | {caller} | {user} | {msg}{fields_part} | {_correlation_tail(event)}"


def _format_iso_utc(now: datetime) -> str:
    """The time of the event in UTC with milliseconds: `YYYY-MM-DDTHH:MM:SS.mmmZ`."""
    dt_utc = now.astimezone(timezone.utc)
    return (
        dt_utc.strftime("%Y-%m-%dT%H:%M:%S.")
        + f"{dt_utc.microsecond // _MICROSECONDS_PER_MILLISECOND:0{_MILLISECOND_DIGITS}d}Z"
    )


def format_json_line(event: LogEvent) -> str:
    """Format a LogEvent as a single JSON Lines (JSONL) object for machine consumers."""
    record: dict[str, Any] = {
        "ts": _format_iso_utc(event.timestamp),
        "level": event.level,
        "program": event.program,
        "pid": event.pid,
        "caller": f"{event.caller.module}:{event.caller.func}:{event.caller.line}",
        "user": event.user,
        "cmon_trace": event.trace_id,
        "msg": event.message,
    }
    if event.event is not None:
        record["event"] = event.event
    keys = event.correlation or {}
    for key in CONTEXT_KEYS:
        value = keys.get(key)
        if value is not None:
            record[key] = value
    # The stack belongs to the archive of the run, never to the console (SRQ-CLG-013).
    if event.error is not None and event.error.stack:
        record["err_stack"] = event.error.stack
    if event.fields:
        record["fields"] = dict(event.fields)
    try:
        return json.dumps(record, ensure_ascii=False, separators=_JSON_SEPARATORS)
    except (TypeError, ValueError) as err:
        # The logger of the program cannot be used here: a logger of its own would recurse into the
        # call that formats the line. The warning is the channel that names the failure without a
        # line of its own, and the line still goes out.
        warnings.warn(
            f"a field of the record cannot be written as JSON: {type(err).__name__}: {err} - "
            "the way out: log a field value of a type JSON writes "
            "(str, int, float, bool, None, list, dict)",
            RuntimeWarning,
            stacklevel=2,
        )
        fallback = {**record, "fields": _UNSERIALIZABLE}
        return json.dumps(fallback, ensure_ascii=False, separators=_JSON_SEPARATORS)


def _stream_is_tty(stream: Any) -> bool:
    """Whether the stream is a terminal, so that the console line may carry color.

    A stream that cannot be asked (a closed file, a bad descriptor) is written without color,
    and the failure is named.
    """
    isatty = getattr(stream, "isatty", None)
    if callable(isatty):
        try:
            return bool(isatty())
        except Exception as err:
            # The logger of the program must not fail for a broken stream, so the line goes out
            # without color - and the failure is named, so that it is not swallowed.
            warnings.warn(
                f"the stream cannot be asked whether it is a terminal: {type(err).__name__}: {err} - "
                "the way out: the console line goes out without color",
                RuntimeWarning,
                stacklevel=2,
            )
            return False
    return bool(getattr(stream, "is_tty", False))


def should_use_color(mode: ColorMode, stream: Any, env: Mapping[str, str]) -> bool:
    """Determine whether ANSI colors should be emitted for a stream."""
    if mode == "always":
        return True
    if mode == "never":
        return False
    no_color = env.get("NO_COLOR")
    if no_color is not None and no_color != "":
        return False
    force_color = env.get("FORCE_COLOR")
    if force_color is not None and force_color != "" and force_color != "0":
        return True
    return _stream_is_tty(stream)


def format_console_line(
    level: LogLevel,
    message: str,
    use_color: bool = True,
    fields: LogFields | None = None,
) -> str:
    """The console line of a level: the verdict of the level in front, the message and its fields behind it.

    The console carries one verdict: the level's own. A message that carries its own verdict
    (`REFUSED:`, `ERROR:`) must not get a second one, so the caller turns the prefix of the
    built-in console off (`console_prefix=False`), and the console shows the message as it was given.
    """
    fields_text = format_fields(fields)
    body = f"{message} ({fields_text})" if fields_text else message
    verdict = _CONSOLE_VERDICT.get(level, "")
    if not use_color:
        return f"{verdict} {body}" if verdict else body
    if level == "WARN":
        return f"{_YELLOW}{verdict}{_RESET} {body}"
    if level == "ERROR":
        return f"{_RED}{verdict}{_RESET} {body}"
    if level == "SUCCESS":
        return f"{_GREEN}{body}{_RESET}"
    if level in ("DEBUG", "TRACE"):
        return f"{_DIM}{body}{_RESET}"
    return body
