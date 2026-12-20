"""Canonical log-line parser and trace-status reader for cmon-logging archives (text + JSONL)."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from typing import Any, Literal

from .correlation import CONTEXT_KEYS, CORRELATION_KEYS
from .types import LOG_LEVEL_WEIGHT, LogLevel

TraceStatus = Literal["SUCCESS", "WARN", "ERROR"]

_TIMESTAMP_RE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$")
_UNESCAPED_SEP_RE = re.compile(r"(?<!\\) \| ")
_EVENT_TOKEN_RE = re.compile(r"^event=(\S+)(?:\s+(.*))?$")


@dataclass(frozen=True, slots=True)
class ParsedLogLine:
    """Structured view of one text or JSONL cmon-logging line."""

    timestamp: str
    level: LogLevel
    caller: str
    user: str
    message: str
    trace_id: str | None = None
    correlation: dict[str, str] | None = None
    event: str | None = None
    fields: str | dict[str, Any] | None = None


def _normalize_parsed_level(raw: str) -> LogLevel | None:
    upper = raw.strip().upper()
    if upper == "WARNING":
        return "WARN"
    if upper == "CRITICAL":
        return "ERROR"
    if upper in LOG_LEVEL_WEIGHT and upper != "SILENT":
        return upper  # type: ignore[return-value]
    return None


_ESCAPED_CONTROL = re.compile(r"\\u00([01][0-9a-f]|7f)")


def _unescape_column(text: str) -> str:
    """Reverse the escapes of a column: the separator and the control characters of the writer."""
    return _ESCAPED_CONTROL.sub(lambda m: chr(int(m.group(1), 16)), text.replace("\\|", "|"))


def _parse_json_line(line: str) -> ParsedLogLine | None:
    try:
        data = json.loads(line)
    except (ValueError, TypeError):
        return None
    if not isinstance(data, dict):
        return None
    level = _normalize_parsed_level(str(data.get("level", "")))
    if level is None:
        return None
    ts = str(data.get("ts", ""))
    caller = str(data.get("caller", ""))
    user = str(data.get("user", ""))
    msg = str(data.get("msg", ""))
    trace_id = data.get("cmon_trace")
    trace_str = str(trace_id) if isinstance(trace_id, str) and trace_id else None
    corr: dict[str, str] = {}
    for key in CONTEXT_KEYS:
        val = data.get(key)
        if isinstance(val, str) and val:
            corr[key] = val
    raw_event = data.get("event")
    event_str = str(raw_event) if isinstance(raw_event, str) and raw_event else None
    raw_fields = data.get("fields")
    fields = raw_fields if isinstance(raw_fields, dict) else None
    return ParsedLogLine(
        timestamp=ts,
        level=level,
        caller=caller,
        user=user,
        message=msg,
        trace_id=trace_str,
        correlation=corr if corr else None,
        event=event_str,
        fields=fields,
    )


def parse_log_line(line: str) -> ParsedLogLine | None:
    """Parse one canonical cmon-logging text or JSONL line; return None if unrecognized."""
    stripped = line.rstrip("\r\n")
    if not stripped:
        return None
    if stripped.startswith("{"):
        return _parse_json_line(stripped)

    cols = _UNESCAPED_SEP_RE.split(stripped)
    if len(cols) < 5:
        return None
    ts = cols[0].strip()
    if not _TIMESTAMP_RE.fullmatch(ts):
        return None
    level = _normalize_parsed_level(cols[1])
    if level is None:
        return None
    caller = _unescape_column(cols[2])
    user = _unescape_column(cols[3])
    message = _unescape_column(cols[4])

    tail = cols[5:]
    trace_id: str | None = None
    corr: dict[str, str] = {}
    remaining: list[str] = []
    for col in tail:
        matched_key = False
        for key in CORRELATION_KEYS:
            prefix = f"{key}="
            if col.startswith(prefix):
                val = _unescape_column(col[len(prefix) :])
                if key == "cmon_trace":
                    trace_id = val
                else:
                    corr[key] = val
                matched_key = True
                break
        if not matched_key:
            remaining.append(_unescape_column(col))

    event_name: str | None = None
    fields_text: str | None = None
    if remaining:
        joined = " | ".join(remaining)
        ev_match = _EVENT_TOKEN_RE.match(joined)
        if ev_match:
            event_name = ev_match.group(1)
            rest = ev_match.group(2)
            fields_text = rest if rest else None
        else:
            fields_text = joined

    return ParsedLogLine(
        timestamp=ts,
        level=level,
        caller=caller,
        user=user,
        message=message,
        trace_id=trace_id,
        correlation=corr if corr else None,
        event=event_name,
        fields=fields_text,
    )


def _iter_log_paths(path: str) -> list[str]:
    if os.path.isfile(path):
        return [path]
    if not os.path.isdir(path):
        return []
    out: list[str] = []
    try:
        for entry in sorted(os.listdir(path)):
            if entry.endswith(".log") or entry.endswith(".jsonl"):
                full = os.path.join(path, entry)
                if os.path.isfile(full):
                    out.append(full)
    except OSError:
        return []
    return out


def check_trace_status(log_dir_or_file: str, trace_id: str) -> TraceStatus | None:
    """Scan a log file or directory for lines matching `trace_id` and return highest severity.

    Returns `'ERROR'`, `'WARN'`, or `'SUCCESS'`, or `None` if no matching lines were found.
    """
    if not trace_id:
        return None
    highest: TraceStatus | None = None
    for file_path in _iter_log_paths(log_dir_or_file):
        try:
            with open(file_path, "r", encoding="utf-8", errors="replace") as fh:
                for raw in fh:
                    if trace_id not in raw:
                        continue
                    parsed = parse_log_line(raw)
                    if parsed is None or parsed.trace_id != trace_id:
                        continue
                    if parsed.level == "ERROR":
                        return "ERROR"
                    if parsed.level == "WARN":
                        highest = "WARN"
                    elif highest is None:
                        highest = "SUCCESS"
        except OSError:
            continue
    return highest
