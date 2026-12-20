"""Monotonic ULID trace ID generation, validation, and W3C 32-hex conversion."""

from __future__ import annotations

import re
import secrets
import threading
import time
from datetime import datetime

# Crockford Base32 alphabet (excludes I, L, O, U).
_CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_CROCKFORD_VALUES: dict[str, int] = {
    **{ch: idx for idx, ch in enumerate(_CROCKFORD)},
    **{ch.lower(): idx for idx, ch in enumerate(_CROCKFORD)},
}
_TIME_LENGTH = 10
_RANDOM_LENGTH = 16
_ULID_LENGTH = _TIME_LENGTH + _RANDOM_LENGTH
_MAX_TRACE_LENGTH = 128

# Allowed characters for an externally supplied `cmon_trace` environment value.
_SAFE_TRACE_PATTERN = re.compile(r"^[A-Za-z0-9._:-]+$")
_HEX_32_PATTERN = re.compile(r"^[0-9a-fA-F]{32}$")

# Thread-safe monotonic state so IDs generated within the same millisecond sort strictly in order.
_state_lock = threading.Lock()
_last_time_ms = -1
_last_random = bytearray(_RANDOM_LENGTH)


def _encode_time(value_ms: int) -> str:
    rest = max(0, int(value_ms))
    chars = [""] * _TIME_LENGTH
    for i in range(_TIME_LENGTH - 1, -1, -1):
        chars[i] = _CROCKFORD[rest % 32]
        rest //= 32
    return "".join(chars)


def _encode_random(digits: bytearray) -> str:
    return "".join(_CROCKFORD[d & 31] for d in digits)


def _increment_random(digits: bytearray) -> bool:
    for i in range(_RANDOM_LENGTH - 1, -1, -1):
        if digits[i] < 31:
            digits[i] += 1
            return True
        digits[i] = 0
    return False


def _fill_fresh_random(digits: bytearray) -> None:
    fresh = secrets.token_bytes(_RANDOM_LENGTH)
    for i in range(_RANDOM_LENGTH):
        digits[i] = fresh[i] & 31


def new_trace_id(now: datetime | None = None) -> str:
    """Generate a 26-character monotonic ULID (Crockford Base32).

    Compatible with Bash and TypeScript cmon-logging and sortable chronologically
    across processes.
    """
    global _last_time_ms
    ms = int(now.timestamp() * 1000) if now is not None else int(time.time() * 1000)
    with _state_lock:
        if ms == _last_time_ms:
            if not _increment_random(_last_random):
                # Overflow within same ms (1 in 2^80): fall back to fresh random digits.
                _fill_fresh_random(_last_random)
        else:
            _last_time_ms = ms
            _fill_fresh_random(_last_random)
        encoded_random = _encode_random(_last_random)
    return _encode_time(ms) + encoded_random


def trace_to_hex(trace: str) -> str | None:
    """Convert a 26-character ULID trace ID into 32 lowercase W3C hex characters."""
    if len(trace) != _ULID_LENGTH:
        return None
    value = 0
    for ch in trace:
        digit = _CROCKFORD_VALUES.get(ch)
        if digit is None:
            return None
        value = value * 32 + digit
    # 26 Base32 chars hold 130 bits; a valid 128-bit ULID has its two highest bits zero.
    if value >= (1 << 128):
        return None
    return f"{value:032x}"


def hex_to_trace(hex_str: str) -> str | None:
    """Convert 32 W3C hex characters back into a 26-character Crockford Base32 ULID."""
    if not _HEX_32_PATTERN.fullmatch(hex_str):
        return None
    value = int(hex_str, 16)
    chars = [
        _CROCKFORD[(value >> (5 * (_ULID_LENGTH - 1 - i))) & 31]
        for i in range(_ULID_LENGTH)
    ]
    return "".join(chars)


def sanitize_trace_id(raw: str | None) -> str | None:
    """Validate an externally provided trace ID (e.g. from os.environ['cmon_trace']).

    Rejects empty strings, whitespace, control characters, pipes, and oversized values
    so untrusted env values cannot forge or corrupt log lines.
    """
    if not raw:
        return None
    trimmed = raw.strip()
    if len(trimmed) == 0 or len(trimmed) > _MAX_TRACE_LENGTH:
        return None
    if not _SAFE_TRACE_PATTERN.fullmatch(trimmed):
        return None
    return trimmed
