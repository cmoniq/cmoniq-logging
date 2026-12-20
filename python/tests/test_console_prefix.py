"""SRQ-CLG-006: a program whose messages carry their own verdict turns the console prefix off."""

from __future__ import annotations

import io
import unittest
from pathlib import Path

from cmon_logging import create_logger

from .helpers import AT, make_dir, test_env

REFUSAL = "REFUSED: no task t-abc was found.\nRun: rattorney task list"


class ConsolePrefixTest(unittest.TestCase):
    def test_clg_006_with_the_prefix_off_the_console_shows_the_message_as_given(self) -> None:
        d = make_dir(self)
        console = io.StringIO()
        logger = create_logger(name="demo", dir=d, now=lambda: AT, env=test_env(), console_stream=console, color="always", console_prefix=False, auto_finalize=False)
        logger.error(REFUSAL, {"event": "demo.task.refused", "rule": "known-task"})
        logger.close(1)
        self.assertEqual(console.getvalue(), f"{REFUSAL}\n")
        archives = list(Path(d).rglob("*_ERROR.log"))
        self.assertEqual(len(archives), 1, "the archive keeps the level")
        self.assertRegex(archives[0].read_text(encoding="utf-8"), r"event=demo\.task\.refused rule=known-task")

    def test_clg_006_by_default_the_console_line_of_an_error_starts_with_err(self) -> None:
        console = io.StringIO()
        logger = create_logger(name="demo", dir=make_dir(self), now=lambda: AT, env=test_env(), console_stream=console, color="never", auto_finalize=False)
        logger.error("the work broke")
        logger.close(1)
        self.assertEqual(console.getvalue(), "ERR: the work broke\n")


if __name__ == "__main__":
    unittest.main()
