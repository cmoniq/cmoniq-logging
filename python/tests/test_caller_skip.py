"""The caller column behind a logging helper of the program (TST-CLG-006).

A program that logs through a helper of its own would otherwise see the helper in the caller
column of every line: the option `caller_skip_paths` names the helper, and the column shows the
place that called it.
"""

from __future__ import annotations

import unittest
from pathlib import Path
from typing import Sequence

from cmon_logging import Logger, create_logger

from .caller_helper import CALLER_HELPER_PATH, report_through_helper
from .helpers import AT, make_dir, test_env


def refuse_something(logger: Logger) -> None:
    """The place that calls the helper: the caller column names it when the helper is skipped."""
    report_through_helper(logger, "REFUSED: something")


def caller_column(logger: Logger) -> str:
    """The caller column of the first line of the archive."""
    line = Path(logger.archive_path).read_text(encoding="utf-8").split("\n")[0]
    return line.split(" | ")[2].strip()


class TestCallerSkipPaths(unittest.TestCase):
    def logger(self, caller_skip_paths: Sequence[str] | None = None) -> Logger:
        logger = create_logger(
            name="demo",
            dir=make_dir(self),
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
            caller_skip_paths=caller_skip_paths,
        )
        self.addCleanup(logger.close)
        return logger

    def test_clg_006_without_skip_paths_the_column_names_the_helper(self) -> None:
        logger = self.logger()
        refuse_something(logger)
        self.assertRegex(caller_column(logger), r"^caller_helper:report_through_helper:\d+$")

    def test_clg_006_skipped_helper_names_the_place_that_called_it(self) -> None:
        logger = self.logger([CALLER_HELPER_PATH])
        refuse_something(logger)
        self.assertRegex(caller_column(logger), r"^test_caller_skip:refuse_something:\d+$")

    def test_clg_006_a_child_keeps_the_skipped_paths_of_its_parent(self) -> None:
        logger = self.logger([CALLER_HELPER_PATH])
        refuse_something(logger.child({"part": "child"}))
        self.assertRegex(caller_column(logger), r"^test_caller_skip:refuse_something:\d+$")


if __name__ == "__main__":
    unittest.main()
