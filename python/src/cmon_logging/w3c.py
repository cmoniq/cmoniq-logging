"""W3C HTTP header helpers (`traceparent` and `baggage`) for SRQ-CLG-012."""

from __future__ import annotations

import re
import secrets
from typing import Callable, Mapping, Sequence, TypeVar, overload
from urllib.parse import quote, unquote

from .correlation import (
    CONTEXT_KEYS,
    _ContextScope,
    current_context,
    sanitize_correlation_value,
    sanitize_session_key,
    with_context,
)
from .trace import hex_to_trace, trace_to_hex

TRACEPARENT_HEADER = "traceparent"
BAGGAGE_HEADER = "baggage"

_TRACEPARENT_VERSION = "00"
_TRACEPARENT_FLAGS = "01"
_TRACEPARENT_PATTERN = re.compile(r"^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$")
_ALL_ZEROS_RE = re.compile(r"^0+$")

HeaderLookup = Mapping[str, str | Sequence[str] | None]

_T = TypeVar("_T")


def _traceparent_of(trace: str) -> str | None:
    hex_id = trace_to_hex(trace)
    if not hex_id:
        return None
    span = secrets.token_hex(8)
    while _ALL_ZEROS_RE.fullmatch(span):
        span = secrets.token_hex(8)
    return f"{_TRACEPARENT_VERSION}-{hex_id}-{span}-{_TRACEPARENT_FLAGS}"


def _trace_of_traceparent(value: str | None) -> str | None:
    if not value:
        return None
    match = _TRACEPARENT_PATTERN.fullmatch(value.strip())
    if not match:
        return None
    hex_id, parent_id = match.group(1), match.group(2)
    # W3C forbids an all-zero trace id or all-zero parent id.
    if _ALL_ZEROS_RE.fullmatch(hex_id) or _ALL_ZEROS_RE.fullmatch(parent_id):
        return None
    return hex_to_trace(hex_id)


_BAGGAGE_SAFE = "-_.!~*'()"


def _baggage_of(keys: Mapping[str, str]) -> str | None:
    parts: list[str] = []
    for key in CONTEXT_KEYS:
        value = keys.get(key)
        if not value:
            continue
        # Match JavaScript encodeURIComponent safe characters.
        parts.append(f"{key}={quote(value, safe=_BAGGAGE_SAFE)}")
    return ",".join(parts) if parts else None


def _keys_of_baggage(value: str | None) -> dict[str, str]:
    keys: dict[str, str] = {}
    if not value:
        return keys
    for part in value.split(","):
        sep = part.find("=")
        if sep <= 0:
            continue
        name = part[:sep].strip()
        raw_val = part[sep + 1 :].strip()
        # Reject malformed percent-encoding (e.g. lone '%' or non-hex escape) without throwing.
        if re.search(r"%(?![0-9A-Fa-f]{2})", raw_val):
            continue
        decoded = unquote(raw_val)
        if name == "cmon_session":
            session = sanitize_session_key(decoded)
            if session:
                keys["cmon_session"] = session
        elif name == "cmon_task":
            task = sanitize_correlation_value(decoded)
            if task:
                keys["cmon_task"] = task
        elif name == "cmon_request":
            request = sanitize_correlation_value(decoded)
            if request:
                keys["cmon_request"] = request
    return keys


def _header_value(headers: HeaderLookup, name: str) -> str | None:
    wanted = name.lower()
    for key, value in headers.items():
        if key.lower() != wanted:
            continue
        if isinstance(value, str):
            return value
        if isinstance(value, Sequence) and len(value) > 0 and isinstance(value[0], str):
            return value[0]
    return None


def outgoing_headers(*, trace: str | None = None) -> dict[str, str]:
    """Build W3C `traceparent` and `baggage` headers for the active context.

    The active context's `cmon_trace` wins over the explicit `trace` fallback.
    If the trace is not a valid ULID, `traceparent` is omitted.
    """
    keys = current_context()
    effective_trace = keys.get("cmon_trace") or trace
    traceparent = _traceparent_of(effective_trace) if effective_trace else None
    baggage = _baggage_of(keys)
    headers: dict[str, str] = {}
    if traceparent:
        headers[TRACEPARENT_HEADER] = traceparent
    if baggage:
        headers[BAGGAGE_HEADER] = baggage
    return headers


def context_from_headers(headers: HeaderLookup) -> dict[str, str]:
    """Extract correlation keys from W3C `traceparent` and `baggage` HTTP headers.

    Missing or malformed headers yield no key and never raise.
    """
    trace = _trace_of_traceparent(_header_value(headers, TRACEPARENT_HEADER))
    keys = _keys_of_baggage(_header_value(headers, BAGGAGE_HEADER))
    if trace:
        return {"cmon_trace": trace, **keys}
    return keys


@overload
def with_request_context(headers: HeaderLookup) -> _ContextScope: ...


@overload
def with_request_context(headers: HeaderLookup, fn: Callable[[], _T]) -> _T: ...


def with_request_context(
    headers: HeaderLookup, fn: Callable[[], _T] | None = None
) -> _ContextScope | _T:
    """Run work inside the logging context extracted from incoming HTTP headers."""
    if fn is None:
        return with_context(context_from_headers(headers))
    return with_context(context_from_headers(headers), fn)
