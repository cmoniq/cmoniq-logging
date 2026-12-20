"""A caller that cannot be read is reported, not swallowed (SRQ-CLG-006, SRQ-CLG-013).

The stack of the interpreter can be too shallow to name the place that logged a line. The
library falls back to the unknown caller in the caller column (SRQ-CLG-006) and writes a WARN
with an event and the error (SRQ-CLG-013), so the gap stands in the archive instead of being lost.
"""

from __future__ import annotations

import unittest
from pathlib import Path
from unittest.mock import patch

from cmon_logging import Logger, create_logger, parse_log_line

from .helpers import AT, make_dir, test_env

SHALLOW_STACK_MESSAGE = "call stack is not deep enough"
"""The message of the error the interpreter raises when the stack has no frame above the library."""


class TestCallerRecovery(unittest.TestCase):
    def logger(self) -> Logger:
        """A logger that writes only its archive, into a new folder of the test."""
        logger = create_logger(
            name="demo",
            dir=make_dir(self),
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)
        return logger

    def log_without_a_caller(self, logger: Logger) -> list:
        """Write one line through a stack too shallow to name the caller; return the parsed archive."""
        with patch("sys._getframe", side_effect=ValueError(SHALLOW_STACK_MESSAGE)):
            logger.info("the line that names no caller")
        archive = Path(logger.archive_path).read_text(encoding="utf-8")
        return [parse_log_line(line) for line in archive.splitlines()]

    def test_a_caller_that_cannot_be_read_writes_a_warn_with_the_cause(self) -> None:
        lines = self.log_without_a_caller(self.logger())
        warns = [line for line in lines if line is not None and line.level == "WARN"]
        self.assertEqual(len(warns), 1, lines)
        self.assertEqual(warns[0].event, "demo.log.caller.recovery")
        self.assertIn("err.name=ValueError", warns[0].fields)
        self.assertIn(SHALLOW_STACK_MESSAGE, warns[0].fields)

    def test_the_line_itself_still_goes_out_with_the_unknown_caller(self) -> None:
        lines = self.log_without_a_caller(self.logger())
        infos = [line for line in lines if line is not None and line.level == "INFO"]
        self.assertEqual(len(infos), 1, lines)
        self.assertEqual(infos[0].caller, "unknown:unknown:0")


if __name__ == "__main__":
    unittest.main()
