"""The outcome line: one line per piece of work, written at its end with every field of its list.

The program names the fields once, at the start, and gives each value where it becomes known.
A field the program never gave is written as `missing`, and the line becomes a WARN that names
it. A field that does not apply is given as `None` and counts as given. Work that leaves its
`with` block without an outcome ends as `failed`.
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any, Callable, Sequence

from .error import event_prefix_of
from .types import LOG_LEVEL_WEIGHT, LogLevel

if TYPE_CHECKING:
    from .logger import Logger

MISSING_FIELD = "missing"
"""The value an outcome line writes for a field of its list that the program never gave."""


class OutcomeLine:
    """The outcome line of one piece of work: a call a service answers, a command it runs."""

    def __init__(
        self,
        logger: Logger,
        subject: str,
        fields: Sequence[str],
        now: Callable[[], datetime],
    ) -> None:
        self._logger = logger
        self._subject = subject
        self._fields = tuple(fields)
        self._now = now
        self._started_at = now()
        self._given: dict[str, Any] = {}
        self._ended = False

    def set(self, **values: Any) -> None:
        """Give the values of fields of the list; a later value of a field replaces the earlier one."""
        if not self._ended:
            self._given.update(values)

    def end(
        self,
        outcome: str,
        *,
        level: LogLevel = "INFO",
        message: str | None = None,
        err: BaseException | None = None,
    ) -> None:
        """Write the line: the event `<program>.<subject>.<outcome>`, every field, and `duration_ms`."""
        prefix = event_prefix_of(self._logger.program)
        if self._ended:
            # A second end is a defect of the caller; the first end already wrote the line.
            self._logger.warn(
                f'the outcome line of "{self._subject}" was ended twice, the second time as "{outcome}"',
                {"event": f"{prefix}.{self._subject}.ended_twice"},
            )
            return
        self._ended = True
        missing = [field for field in self._fields if field not in self._given]
        if missing and LOG_LEVEL_WEIGHT[level] < LOG_LEVEL_WEIGHT["WARN"]:
            level = "WARN"
        text = message if message is not None else f"{self._subject} {outcome}"
        if missing:
            text = f"{text} (fields not given: {', '.join(missing)})"
        declared = {field: self._given.get(field, MISSING_FIELD) for field in self._fields}
        duration_ms = int((self._now() - self._started_at).total_seconds() * 1000)
        fields: dict[str, Any] = {
            "event": f"{prefix}.{self._subject}.{outcome}",
            **declared,
            **self._given,
            "duration_ms": duration_ms,
        }
        if err is not None:
            fields["err"] = err
        self._logger.clog(level, text, fields)

    def __enter__(self) -> OutcomeLine:
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        if self._ended:
            return
        if isinstance(exc_val, BaseException):
            self.end("failed", level="ERROR", message=f"{self._subject} failed", err=exc_val)
        else:
            self.end("failed", level="ERROR", message=f"{self._subject} ended without an outcome")
