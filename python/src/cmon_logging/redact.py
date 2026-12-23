"""Zero-dependency secret redaction for log messages and structured fields."""

from __future__ import annotations

import errno
import re
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from .types import LogEvent, LogFields, LoggedError

REDACTED = "[REDACTED]"

# The message of an event whose redaction failed: none of its own text is written.
REDACTION_FAILED = "[REDACTION FAILED]"

# Words that make a field key sensitive wherever they stand in it (`accessToken`, `db_pass`).
# A key is compared word by word, so `promptTokens`, `passed`, and `author` stay readable.
# The words of the personal data are here as well, so the three languages hide the same field
# of a secret and of a person (SRQ-RDC-001).
_SENSITIVE_KEY_WORDS: frozenset[str] = frozenset(
    {
        "pass",
        "password",
        "passwd",
        "passphrase",
        "secret",
        "secrets",
        "token",
        "apikey",
        "auth",
        "authorization",
        "cookie",
        "cookies",
        "credential",
        "credentials",
        "email",
        "phone",
        "iban",
    }
)

# Neighbouring words that make a field key sensitive together (`apiKey`, `private_key`).
_SENSITIVE_KEY_PAIRS: tuple[tuple[str, str], ...] = (
    ("api", "key"),
    ("private", "key"),
    ("access", "key"),
    ("postal", "address"),
    ("home", "address"),
)

_CAMEL_SPLIT_1 = re.compile(r"([a-z0-9])([A-Z])")
_CAMEL_SPLIT_2 = re.compile(r"([A-Z]+)([A-Z][a-z])")
_NON_ALNUM = re.compile(r"[^a-z0-9]+")

_PEM_PRIVATE_KEY_RE = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)"
)

# The rule file that TypeScript, Python and bash share (SRQ-CLG-020).
REDACT_RULES_PATH = Path(__file__).resolve().parents[4] / "redactor" / "redact-rules.tsv"


def split_key_words(key: str) -> list[str]:
    """Split a field key into lowercase words: `XApiKey` and `x-api-key` -> ['x', 'api', 'key']."""
    spaced = _CAMEL_SPLIT_1.sub(r"\1 \2", key)
    spaced = _CAMEL_SPLIT_2.sub(r"\1 \2", spaced)
    return [word for word in _NON_ALNUM.split(spaced.lower()) if word]


def is_sensitive_key(key: str) -> bool:
    """Return True when the value of `key` is always masked by default_redact()."""
    words = split_key_words(key)
    if any(word in _SENSITIVE_KEY_WORDS for word in words):
        return True
    for i in range(len(words) - 1):
        pair = (words[i], words[i + 1])
        if pair in _SENSITIVE_KEY_PAIRS:
            return True
    return False


@dataclass(frozen=True)
class RedactRule:
    """A rule of the shared rule file, compiled: its match is written as before + [REDACTED] + after."""

    name: str
    pattern: re.Pattern[str]
    after_group: int  # the number of the group that holds `after`; `before` is always group 1


_SAFE_RULE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def count_groups(pattern: str) -> int:
    """Count the groups a pattern opens: every unescaped `(` outside `[...]` character classes."""
    count = 0
    in_class = False
    i = 0
    while i < len(pattern):
        ch = pattern[i]
        if ch == "\\":
            i += 1
        elif in_class:
            if ch == "]":
                in_class = False
        elif ch == "[":
            in_class = True
            if i + 1 < len(pattern) and pattern[i + 1] == "^":
                i += 1
            if i + 1 < len(pattern) and pattern[i + 1] == "]":
                i += 1
        elif ch == "(":
            # Non-capturing / lookaround groups `(?...)` do not capture, except Python named groups `(?P<name>...)`.
            if i + 1 < len(pattern) and pattern[i + 1] == "?":
                if i + 3 < len(pattern) and pattern[i + 2] == "P" and pattern[i + 3] == "<":
                    count += 1
            else:
                count += 1
        i += 1
    return count


def _rule_subject(columns: list[str], line_number: int) -> str:
    """Name a broken rule: its name when it is safe to quote, the line of the file otherwise.

    A rule whose text is not a plain name is never quoted, so a broken rule file cannot put its
    own text into the error that names it (SRQ-RDC-002).
    """
    if len(columns) >= 2 and _SAFE_RULE_NAME.match(columns[0]):
        return f"the rule {columns[0]!r}"
    return f"line {line_number}"


def load_redact_rules(path: Path | None = None) -> list[RedactRule]:
    """Read the shared rule file; each line becomes `(before)secret(after)` with the flags it names."""
    target = REDACT_RULES_PATH if path is None else path
    rules: list[RedactRule] = []
    for line_number, raw_line in enumerate(target.read_text(encoding="utf-8").split("\n"), start=1):
        line = raw_line.rstrip("\r")
        if not line.strip() or line.startswith("#"):
            continue
        columns = line.split("\t")
        subject = _rule_subject(columns, line_number)
        if len(columns) != 5:
            unit = "column" if len(columns) == 1 else "columns"
            raise ValueError(f"{target}: {subject} has {len(columns)} {unit} instead of 5")
        name, flags, before, secret, after = columns
        try:
            pattern = re.compile(f"({before})(?:{secret})({after})", re.IGNORECASE if flags == "i" else 0)
        except re.error:
            # The reason of the broken pattern is named, the pattern itself is not: it is the
            # secret the redactor exists to hide (SRQ-RDC-002).
            raise ValueError(
                f"{target}: {subject} has a pattern that is not a valid regular expression"
            ) from None
        rules.append(
            RedactRule(
                name=name,
                pattern=pattern,
                after_group=2 + count_groups(before) + count_groups(secret),
            )
        )
    return rules


# Read on first use: a missing or broken file raises on every line, which the logger writes as
# [REDACTION FAILED] instead of the text - a log without its rules must not write secrets.
_redact_rules: list[RedactRule] | None = None


def redact_text(text: str) -> str:
    """Mask a private key, then every secret the shared rule file describes."""
    global _redact_rules
    if _redact_rules is None:
        _redact_rules = load_redact_rules()
    out = _PEM_PRIVATE_KEY_RE.sub(REDACTED, text)
    for rule in _redact_rules:
        out = rule.pattern.sub(
            lambda match, rule=rule: f"{match.group(1)}{REDACTED}{match.group(rule.after_group) or ''}", out
        )
    return out


def _serialize_error(err: BaseException) -> dict[str, Any]:
    result: dict[str, Any] = {
        "name": type(err).__name__ or "Exception",
        "message": redact_text(str(err)),
    }
    code = getattr(err, "code", None)
    if isinstance(code, str) and code:
        result["code"] = code
    elif isinstance(err, OSError) and err.errno is not None:
        err_name = errno.errorcode.get(err.errno)
        if err_name:
            result["code"] = err_name
    return result


def _format_iso_date(value: datetime) -> str:
    if value.tzinfo is None:
        dt_utc = value.astimezone(timezone.utc)
    else:
        dt_utc = value.astimezone(timezone.utc)
    return dt_utc.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt_utc.microsecond // 1000:03d}Z"


def _redact_value(value: Any, seen: set[int], depth: int) -> Any:
    if isinstance(value, str):
        return redact_text(value)
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, BaseException):
        return _serialize_error(value)
    if isinstance(value, datetime):
        return _format_iso_date(value)
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, (list, tuple, Mapping)):
        obj_id = id(value)
        if depth >= 4 or obj_id in seen:
            return "[Circular]"
        seen.add(obj_id)
        if isinstance(value, (list, tuple)):
            return [_redact_value(item, seen, depth + 1) for item in value]
        copy: dict[str, Any] = {}
        for k, entry in value.items():
            key_str = str(k)
            copy[key_str] = (
                REDACTED if is_sensitive_key(key_str) else _redact_value(entry, seen, depth + 1)
            )
        return copy
    return value


def _redact_fields(fields: LogFields) -> dict[str, Any]:
    seen: set[int] = set()
    copy: dict[str, Any] = {}
    for k, value in fields.items():
        key_str = str(k)
        copy[key_str] = REDACTED if is_sensitive_key(key_str) else _redact_value(value, seen, 0)
    return copy


def default_redact(event: LogEvent) -> LogEvent:
    """Default zero-dependency redactor.

    Masks sensitive field keys, preserves safe Exception metadata (`name`, `code`,
    redacted `message`), and scrubs inline secrets from messages, fields, error
    causes, and archive stacks.
    """
    message = redact_text(event.message)
    fields = _redact_fields(event.fields) if event.fields is not None else None
    error = event.error
    if error is not None:
        error = LoggedError(
            name=error.name,
            message=redact_text(error.message),
            code=error.code,
            cause=redact_text(error.cause) if error.cause is not None else None,
            stack=redact_text(error.stack) if error.stack is not None else None,
        )
    if (
        message == event.message
        and fields is None
        and event.fields is None
        and error == event.error
    ):
        return event
    return replace(event, message=message, fields=fields, error=error)
