"""Call-stack inspection to locate the first frame outside cmon_logging and the skipped paths."""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from types import FrameType
from typing import Callable, Sequence

from .types import CallerInfo

_OWN_DIR = os.path.abspath(os.path.dirname(__file__))
_LOGGING_DIR = os.path.abspath(os.path.dirname(logging.__file__))
_UNKNOWN_NAME = "unknown"
"""The name the caller column carries when the frame names neither a module nor a function."""
_MODULE_FRAME_NAME = "<module>"
"""The name the interpreter gives to the frame of a module that runs as a script."""
_UNKNOWN_CALLER = CallerInfo(module=_UNKNOWN_NAME, func=_UNKNOWN_NAME, line=0)


def resolve_caller_skip_paths(extra: Sequence[str] | None = None) -> tuple[str, ...]:
    """The paths whose frames are never the caller: this package, `logging`, and the paths the program names.

    Resolved once per logger, so the walk of the stack compares plain strings.
    """
    named = extra if extra is not None else ()
    return (_OWN_DIR, _LOGGING_DIR, *(os.path.abspath(path) for path in named))


def _is_skipped_path(filename: str, skip_paths: Sequence[str]) -> bool:
    """Whether a file is one of the skipped paths or lies inside one of them."""
    if filename == "":
        return True
    resolved = os.path.abspath(filename)
    return any(resolved == path or resolved.startswith(path + os.sep) for path in skip_paths)


def capture_caller(
    skip_paths: Sequence[str] | None = None,
    *,
    on_recovery: Callable[[BaseException], None],
) -> CallerInfo:
    """Return the first stack frame outside of this package and the skipped paths.

    `on_recovery` takes the error when the stack cannot be read: the caller falls back to the
    unknown caller, and the report of that fallback belongs to the program that owns the logger.
    """
    paths = skip_paths if skip_paths is not None else resolve_caller_skip_paths()
    frame: FrameType | None = None
    try:
        frame = sys._getframe(1)
        while frame is not None:
            filename = frame.f_code.co_filename
            if filename != "" and not _is_skipped_path(filename, paths):
                module = Path(filename).stem
                if module == "":
                    module = _UNKNOWN_NAME
                func = frame.f_code.co_name
                if func == "":
                    func = _UNKNOWN_NAME
                if func == _MODULE_FRAME_NAME:
                    func = _UNKNOWN_NAME
                line = frame.f_lineno
                return CallerInfo(module=module, func=func, line=line)
            frame = frame.f_back
    except ValueError as err:
        # `sys._getframe` raises ValueError when the stack has no frame above the library.
        on_recovery(err)
        return _UNKNOWN_CALLER
    finally:
        del frame
    return _UNKNOWN_CALLER
