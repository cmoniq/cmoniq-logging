"""Shared test helpers for the Python cmon-logging test suite."""

from __future__ import annotations

import os
import shutil
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

# Deterministic timestamp matching the TypeScript suite: 2026-12-05 08:30:00.000.
AT = datetime(2026, 12, 5, 8, 30, 0, 0)

PYTHON_ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = PYTHON_ROOT / "src"
PACKAGE_ROOT = PYTHON_ROOT.parent


def test_env(**extra: str) -> dict[str, str]:
    """Environment for a program under test: USER is always known, the rest is given."""
    env = {"USER": "tester"}
    env.update(extra)
    return env


def make_dir(case: unittest.TestCase, prefix: str = "cmon-logging-py-") -> str:
    """Create a temporary directory cleaned up automatically when the test finishes."""
    path = tempfile.mkdtemp(prefix=prefix)
    case.addCleanup(lambda: shutil.rmtree(path, ignore_errors=True))
    return path


class MemoryStream:
    """In-memory WritableLike stream with configurable TTY status."""

    def __init__(self, is_tty: bool = False) -> None:
        self._is_tty = is_tty
        self._chunks: list[str] = []

    def isatty(self) -> bool:
        return self._is_tty

    def write(self, chunk: str) -> int:
        self._chunks.append(chunk)
        return len(chunk)

    def output(self) -> str:
        return "".join(self._chunks)


def find_bash_family() -> str:
    """Locate `03_tools/lib/cmon_logging.sh` in the hosting repository."""
    cur = PACKAGE_ROOT
    for _ in range(5):
        candidate = cur / "03_tools" / "lib" / "cmon_logging.sh"
        if candidate.exists():
            return str(candidate)
        if cur.parent == cur:
            break
        cur = cur.parent
    raise FileNotFoundError(f"03_tools/lib/cmon_logging.sh not found above {PACKAGE_ROOT}")


def find_ts_dist_index() -> str | None:
    """Locate the built TypeScript `dist/src/index.js` entry point if present."""
    candidate = PACKAGE_ROOT / "dist" / "src" / "index.js"
    return str(candidate) if candidate.exists() else None


def pythonpath_env(base_env: dict[str, str] | None = None) -> dict[str, str]:
    """Return an env dict with `PYTHONPATH` pointing to the package `src/` directory."""
    env = dict(os.environ if base_env is None else base_env)
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{SRC_DIR}{os.pathsep}{existing}" if existing else str(SRC_DIR)
    return env
