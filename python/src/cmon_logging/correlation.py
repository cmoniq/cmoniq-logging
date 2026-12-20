"""Correlation keys and async/sync logging context (SRQ-CLG-009, SRQ-CLG-010, SRQ-CLG-011)."""

from __future__ import annotations

import contextvars
import re
from dataclasses import dataclass
from typing import Any, Callable, Literal, Mapping, Sequence, TypeVar, get_args, overload

CorrelationKey = Literal["cmon_trace", "cmon_session", "cmon_task", "cmon_request"]
"""The four correlation keys shared with identical names across Bash, Python, and TypeScript."""

CorrelationKeys = Mapping[str, str]
"""Mapping holding a subset of correlation keys that carry a value."""

# The names of the keys live in the type alias, so this module writes them once.
CORRELATION_KEYS: tuple[CorrelationKey, ...] = get_args(CorrelationKey)
"""The keys of a context, in the order the text line writes them."""

# The trace key names the run and is written first; the context keys follow it.
CONTEXT_KEYS: tuple[CorrelationKey, ...] = CORRELATION_KEYS[1:]
"""The keys of a context that the text line writes after `cmon_trace`."""

_SAFE_VALUE_CHARACTERS = "A-Za-z0-9._:@/-"
"""The characters a correlation value may hold: no control character, no space, no pipe."""

_SAFE_VALUE_PATTERN = re.compile(rf"^[{_SAFE_VALUE_CHARACTERS}]+$")
_MAX_VALUE_LENGTH = 128

_SESSION_VALUE_SHAPE = "a value of the shape `<host>:<id>`"
_CORRELATION_VALUE_SHAPE = (
    f"a value that holds only the characters {_SAFE_VALUE_CHARACTERS} "
    f"and is at most {_MAX_VALUE_LENGTH} characters long"
)

_context_var: contextvars.ContextVar[dict[str, str]] = contextvars.ContextVar(
    "cmon_logging_context", default={}
)

_T = TypeVar("_T")


@dataclass(frozen=True, slots=True)
class RejectedCorrelationValue:
    """A correlation value of the environment that does not validate.

    `key` names the correlation key, `value` the value as the environment holds it and
    `shape` the value the key needs.
    """

    key: str
    value: str
    shape: str


class InvalidCorrelationValueError(ValueError):
    """The environment holds correlation values that do not validate.

    `rejected` names every value that does not validate and `accepted` holds the
    correlation keys that do, so the caller can report the rejections and keep the
    correlation that is good.
    """

    def __init__(
        self,
        rejected: tuple[RejectedCorrelationValue, ...],
        accepted: dict[str, str],
    ) -> None:
        """Hold the rejected values and the keys that validate, and say what is wrong."""
        super().__init__(rejected_correlation_message(rejected))
        self.rejected = rejected
        self.accepted = accepted


def rejected_correlation_message(rejected: Sequence[RejectedCorrelationValue]) -> str:
    """The message that names the correlation values of the environment that do not validate."""
    parts = [
        f"{item.key} has a value that is not a correlation value: '{item.value}' - "
        f"the way out: set {item.key} to {item.shape}"
        for item in rejected
    ]
    return "; ".join(parts)


def sanitize_correlation_value(raw: str | None) -> str | None:
    """Validate an externally supplied correlation value (no control chars, pipes, or oversize)."""
    if raw is None:
        return None
    trimmed = raw.strip()
    if len(trimmed) == 0 or len(trimmed) > _MAX_VALUE_LENGTH:
        return None
    if not _SAFE_VALUE_PATTERN.fullmatch(trimmed):
        return None
    return trimmed


def sanitize_session_key(raw: str | None) -> str | None:
    """Validate a session key of the shape `<host>:<id>`."""
    value = sanitize_correlation_value(raw)
    if value is None:
        return None
    sep = value.find(":")
    if sep <= 0 or sep == len(value) - 1:
        return None
    return value


def _context_value(key: str, raw: str) -> tuple[str | None, str]:
    """The value of a context key that validates, with the shape the value has to have.

    The shape travels with the value so that a rejection can name it: the session key
    has a shape of its own, the other context keys take the shape of a correlation value.
    """
    if key == "cmon_session":
        return sanitize_session_key(raw), _SESSION_VALUE_SHAPE
    return sanitize_correlation_value(raw), _CORRELATION_VALUE_SHAPE


def correlation_keys_from_env(env: Mapping[str, str]) -> dict[str, str]:
    """Read the correlation keys of the environment; a value that does not validate is an error.

    The environment is set by the program itself, so a correlation value that does not
    validate is a mistake of that program: it is named and raised, never dropped.
    """
    keys: dict[str, str] = {}
    rejected: list[RejectedCorrelationValue] = []
    for key in CONTEXT_KEYS:
        raw = env.get(key)
        if raw is None:
            continue
        value, shape = _context_value(key, raw)
        if value is None:
            rejected.append(RejectedCorrelationValue(key=key, value=raw, shape=shape))
            continue
        keys[key] = value
    if rejected:
        raise InvalidCorrelationValueError(tuple(rejected), keys)
    return keys


def defined_keys(keys: Mapping[str, str | None] | None) -> dict[str, str]:
    """Return only the correlation keys that carry a non-None value, in canonical order."""
    out: dict[str, str] = {}
    if keys is None:
        return out
    for key in CORRELATION_KEYS:
        value = keys.get(key)
        if value is not None:
            out[key] = value
    return out


def merge_correlation_keys(
    base: Mapping[str, str | None],
    override: Mapping[str, str | None],
) -> dict[str, str]:
    """Merge two correlation maps so `override` wins key by key."""
    merged = defined_keys(base)
    merged.update(defined_keys(override))
    return merged


def current_context() -> dict[str, str]:
    """Return a copy of the active logging context keys (empty outside any context)."""
    return dict(_context_var.get())


class _ContextScope:
    """Context manager pushing merged correlation keys into `contextvars`."""

    def __init__(self, keys: Mapping[str, str | None]) -> None:
        """Hold the keys of the context and the token that pops them again."""
        self._keys = keys
        self._token: contextvars.Token[dict[str, str]] | None = None

    def __enter__(self) -> dict[str, str]:
        """Push the merged keys into the context and hand them to the caller."""
        merged = merge_correlation_keys(current_context(), self._keys)
        self._token = _context_var.set(merged)
        return dict(merged)

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """Pop the keys of the context, also when the block ended with an error."""
        if self._token is not None:
            _context_var.reset(self._token)
            self._token = None


@overload
def with_context(keys: Mapping[str, str | None]) -> _ContextScope: ...


@overload
def with_context(keys: Mapping[str, str | None], fn: Callable[[], _T]) -> _T: ...


def with_context(
    keys: Mapping[str, str | None], fn: Callable[[], _T] | None = None
) -> _ContextScope | _T:
    """Run work inside a logging context carrying correlation keys across sync and async calls.

    Can be used either as a context manager:
        with with_context({"cmon_session": "host:abc", "cmon_task": "task-7"}):
            log.info("inside context")
            await do_work()

    Or with a callback (matching TypeScript):
        with_context({"cmon_task": "task-7"}, lambda: log.info("inside context"))
    """
    scope = _ContextScope(keys)
    if fn is None:
        return scope
    with scope:
        return fn()
