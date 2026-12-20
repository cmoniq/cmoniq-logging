"""Built-in console and JSONL sinks."""

from __future__ import annotations

import os
import re
import sys
from typing import Mapping

from .archive_ops import LOG_DIR_MODE, append_line
from .format import format_console_line, format_json_line, should_use_color
from .types import ColorMode, LogEvent, LogThreshold, WritableLike, meets_level


class ConsoleSink:
    """Console sink writing minimal family output to `sys.stderr` by default."""

    def __init__(
        self,
        *,
        stream: WritableLike | None = None,
        min_level: LogThreshold = "INFO",
        color: ColorMode = "auto",
        env: Mapping[str, str] | None = None,
        prefix: bool = True,
    ) -> None:
        self._name = "console"
        self._min_level: LogThreshold = min_level
        self._stream: WritableLike = stream if stream is not None else sys.stderr
        effective_env = env if env is not None else os.environ
        self._use_color = should_use_color(color, self._stream, effective_env)
        self._prefix = prefix

    @property
    def name(self) -> str:
        return self._name

    @property
    def min_level(self) -> LogThreshold:
        return self._min_level

    def write(self, event: LogEvent) -> None:
        if not meets_level(event.level, self._min_level):
            return
        if not self._prefix:
            # The message carries its own verdict: it is written as it was given.
            self._stream.write(event.message if event.message.endswith("\n") else f"{event.message}\n")
            return
        self._stream.write(
            f"{format_console_line(event.level, event.message, self._use_color, event.fields)}\n"
        )


def create_console_sink(
    *,
    stream: WritableLike | None = None,
    min_level: LogThreshold = "INFO",
    color: ColorMode = "auto",
    env: Mapping[str, str] | None = None,
    prefix: bool = True,
) -> ConsoleSink:
    """Create a console sink targeting `sys.stderr` by default (never stdout).

    `prefix=False` writes the message as it was given: no level prefix, no fields, no color.
    """
    return ConsoleSink(stream=stream, min_level=min_level, color=color, env=env, prefix=prefix)


class JsonlSink:
    """Standalone structured JSON Lines file sink for services and machine-parsed logs."""

    def __init__(
        self,
        *,
        path: str,
        min_level: LogThreshold = "DEBUG",
        max_bytes: int = 0,
    ) -> None:
        self._name = "jsonl-file"
        self._path = path
        self._min_level: LogThreshold = min_level
        self._max_bytes = max_bytes
        parent = os.path.dirname(path)
        if parent:
            os.makedirs(parent, mode=LOG_DIR_MODE, exist_ok=True)

    @property
    def name(self) -> str:
        return self._name

    @property
    def min_level(self) -> LogThreshold:
        return self._min_level

    def write(self, event: LogEvent) -> None:
        if not meets_level(event.level, self._min_level):
            return
        if self._max_bytes > 0 and os.path.exists(self._path):
            try:
                if os.stat(self._path).st_size >= self._max_bytes:
                    rotated = re.sub(r"(\.[^.]+)$", r".1\1", self._path)
                    if rotated == self._path:
                        rotated = f"{self._path}.1"
                    os.replace(self._path, rotated)
            except OSError:
                # Continue appending on transient stat/rename race.
                pass
        append_line(self._path, format_json_line(event))


def create_jsonl_sink(
    *,
    path: str,
    min_level: LogThreshold = "DEBUG",
    max_bytes: int = 0,
) -> JsonlSink:
    """Create a standalone JSONL sink with optional size-based single-backup rotation."""
    return JsonlSink(path=path, min_level=min_level, max_bytes=max_bytes)
