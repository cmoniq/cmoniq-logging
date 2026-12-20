"""Structured error cause chains (SRQ-CLG-013) and canonical event step names (SRQ-CLG-014)."""

from __future__ import annotations

import errno
import os
import re
import traceback
from typing import Any

from .types import KNOWN_LOG_LEVELS, LogFields, LoggedError

MAX_CAUSE_LEVELS = 5
"""Maximum cause levels written on a log line; deeper chains end with ` <- ...`."""

EVENT_NAME_PATTERN = re.compile(r"^[a-z0-9_]+(\.[a-z0-9_]+){2,}$")
"""Canonical event step name: `<program>.<subject>.<outcome>` in lowercase dot-separated words."""

_OWN_DIR = os.path.abspath(os.path.dirname(__file__))
_OWN_PREFIX = _OWN_DIR + os.sep


def is_valid_event_name(name: str) -> bool:
    """Return True if `name` matches `<program>.<subject>.<outcome>`."""
    return bool(EVENT_NAME_PATTERN.fullmatch(name))


def event_prefix_of(program: str) -> str:
    """The first word of the events of a program: its name in lowercase, other characters as `_`."""
    return re.sub(r"[^a-z0-9_]", "_", program.lower())


def rejected_level_message(value: str) -> str:
    """The message that names a level the library does not know, and the way out."""
    known = ", ".join(KNOWN_LOG_LEVELS)
    return f"CMON_LOG_LEVEL has a value that is not a level: '{value}' - the way out: set CMON_LOG_LEVEL to one of {known}"


def wrong_event_name_message(name: str) -> str:
    """Warning message emitted when an `event` name does not match the canonical form."""
    return f'the event name "{name}" does not have the form <program>.<subject>.<outcome>'


def _next_cause(err: BaseException) -> Any:
    """The cause that follows an exception: the explicit cause, a `cause` attribute or the context.

    A context that was suppressed (`raise ... from None`) is not a cause.
    """
    if err.__cause__ is not None:
        return err.__cause__
    custom = getattr(err, "cause", None)
    if custom is not None:
        return custom
    if not err.__suppress_context__ and err.__context__ is not None:
        return err.__context__
    return None


def cause_chain(error: BaseException) -> str | None:
    """Format the chain of causes of an exception as `A: msg <- B: msg` (max 5 levels)."""
    parts: list[str] = []
    seen: set[int] = {id(error)}
    cause = _next_cause(error)
    deeper = False
    while cause is not None:
        if len(parts) >= MAX_CAUSE_LEVELS:
            deeper = True
            break
        if isinstance(cause, BaseException):
            if id(cause) in seen:
                deeper = True
                break
            seen.add(id(cause))
            parts.append(f"{type(cause).__name__ or 'Exception'}: {cause}")
            cause = _next_cause(cause)
            continue
        parts.append(f"cause: {cause}")
        break
    if not parts:
        return None
    joined = " <- ".join(parts)
    return f"{joined} <- ..." if deeper else joined


def _extract_error_code(error: BaseException) -> str | None:
    """The code of an error: its own `code` attribute or the name of the errno of an OSError."""
    code = getattr(error, "code", None)
    if isinstance(code, str) and code:
        return code
    if isinstance(error, OSError) and error.errno is not None:
        err_name = errno.errorcode.get(error.errno)
        if err_name:
            return err_name
    return None


def _extract_error_stack(error: BaseException) -> str | None:
    """The stack of an error for the archive: its traceback, a `stack` attribute or the call stack."""
    if error.__traceback__ is not None:
        rendered = "".join(
            traceback.format_exception(type(error), error, error.__traceback__)
        ).strip()
        if rendered:
            return rendered
    custom_stack = getattr(error, "stack", None)
    if isinstance(custom_stack, str) and custom_stack:
        return custom_stack
    # Unraised exception: capture call stack outside cmon_logging so the archive still records where it was logged.
    frames = [
        f
        for f in traceback.extract_stack()
        if not (
            os.path.abspath(f.filename) == _OWN_DIR
            or os.path.abspath(f.filename).startswith(_OWN_PREFIX)
        )
    ]
    header = f"{type(error).__name__ or 'Exception'}: {error}"
    if not frames:
        return header
    formatted_frames = "".join(traceback.format_list(frames)).rstrip("\n")
    return f"{header}\n{formatted_frames}"


def describe_error(error: BaseException) -> LoggedError:
    """Capture name, message, code, 5-level cause chain, and archive stack of an exception."""
    return LoggedError(
        name=type(error).__name__ or "Exception",
        message=str(error),
        code=_extract_error_code(error),
        cause=cause_chain(error),
        stack=_extract_error_stack(error),
    )


def error_fields(error: LoggedError) -> dict[str, Any]:
    """Return the console-safe `err` field dict (stack omitted for SRQ-CLG-013)."""
    err_dict: dict[str, Any] = {
        "name": error.name,
        "message": error.message,
    }
    if error.code:
        err_dict["code"] = error.code
    if error.cause:
        err_dict["cause"] = error.cause
    return {"err": err_dict}


def split_event_name(
    fields: LogFields | None,
) -> tuple[str | None, dict[str, Any] | None]:
    """Extract `event` from fields so it is emitted in its own canonical position (SRQ-CLG-014)."""
    if not fields or "event" not in fields or fields["event"] is None:
        return None, dict(fields) if fields is not None else None
    raw_event = fields["event"]
    name = raw_event if isinstance(raw_event, str) else str(raw_event)
    rest = {k: v for k, v in fields.items() if k != "event"}
    return name, rest if rest else None


def split_logged_error(
    message: str | BaseException,
    fields: LogFields | None,
) -> tuple[str, dict[str, Any] | None, LoggedError | None]:
    """Extract a logged exception from `message` or `fields['err']` (SRQ-CLG-013)."""
    text = message if isinstance(message, str) else str(message)
    from_msg = message if isinstance(message, BaseException) else None
    raw_field_err = fields.get("err") if fields else None
    from_field = raw_field_err if isinstance(raw_field_err, BaseException) else None
    err = from_msg if from_msg is not None else from_field
    if err is None:
        return text, dict(fields) if fields is not None else None, None

    described = describe_error(err)
    rest = {k: v for k, v in (fields or {}).items() if k != "err"}
    merged = {**rest, **error_fields(described)}
    return text, merged, described
