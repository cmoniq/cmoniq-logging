"""SRQ-CLG-016: the end of a run writes one INFO line with its outcome, duration, warnings and errors.

The line goes to the archive, not to the console: a command should not end with a line the user
did not ask for.
"""

from __future__ import annotations

import io
import os
import re
import subprocess
import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path

from cmon_logging import create_logger

from .helpers import AT, make_dir, pythonpath_env, test_env

END_LINE = re.compile(
    r"\| INFO     \| .* \| the run finished \| event=demo\.run\.finished "
    r"outcome=(\w+) exit_code=(\S+) duration_ms=(\d+) warnings=(\d+) errors=(\d+) build_id=(\S+) \|"
)


class RunEndLineTest(unittest.TestCase):
    def test_clg_016_end_line_names_outcome_duration_warnings_and_errors(self) -> None:
        d = make_dir(self)
        console = io.StringIO()
        ticks = iter(range(10_000))

        def clock() -> datetime:
            return AT + timedelta(milliseconds=250 * next(ticks))

        logger = create_logger(name="demo", dir=d, now=clock, env=test_env(), console_stream=console, color="never", auto_finalize=False)
        logger.info("the work starts")
        logger.warn("a warning")
        logger.error("an error")
        logger.child({"part": "a"}).close()
        logger.close(2)

        archives = [p for p in Path(d).rglob("*_ERROR.log")]
        self.assertEqual(len(archives), 1)
        lines = archives[0].read_text(encoding="utf-8").strip().split("\n")
        ends = [line for line in lines if END_LINE.search(line)]
        self.assertEqual(len(ends), 1, "one end line, also when a child handle closes")
        self.assertEqual(lines[-1], ends[0], "the end line is the last line")
        outcome, exit_code, duration, warnings, errors, build_id = END_LINE.search(ends[0]).groups()  # type: ignore[union-attr]
        self.assertEqual([outcome, exit_code, warnings, errors], ["error", "2", "1", "1"])
        self.assertGreater(int(duration), 0)
        self.assertEqual(build_id, "unknown", "the run names the build it loaded")
        self.assertNotIn("run finished", console.getvalue())

    def end_line_of(self, d: str) -> str:
        lines = [line for p in Path(d).rglob("2*.log") for line in p.read_text(encoding="utf-8").split("\n")]
        ends = [line for line in lines if "the run finished" in line]
        self.assertEqual(len(ends), 1)
        return ends[0]

    def test_clg_016_an_error_that_ends_with_exit_code_0_is_a_warning(self) -> None:
        d = make_dir(self)
        logger = create_logger(name="demo", dir=d, now=lambda: AT, env=test_env(), console=False, auto_finalize=False)
        logger.error("an error")
        logger.close(0)
        self.assertRegex(self.end_line_of(d), r"\| WARN     \| .* exit_code=0 ")

    def test_clg_016_an_exit_code_nobody_gave_is_missing(self) -> None:
        d = make_dir(self)
        logger = create_logger(name="demo", dir=d, now=lambda: AT, env=test_env(), console=False, auto_finalize=False)
        logger.info("the work")
        logger.close()
        self.assertRegex(self.end_line_of(d), r"\| INFO     \| .* exit_code=missing ")

    def test_clg_016_with_takes_the_exit_code_of_system_exit(self) -> None:
        d = make_dir(self)
        with self.assertRaises(SystemExit):
            with create_logger(name="demo", dir=d, now=lambda: AT, env=test_env(), console=False, auto_finalize=False) as logger:
                logger.info("the work")
                raise SystemExit(3)
        self.assertRegex(self.end_line_of(d), r" exit_code=3 ")

    def test_clg_016_a_run_that_logged_nothing_gets_no_end_line(self) -> None:
        d = make_dir(self)
        logger = create_logger(name="demo", dir=d, now=lambda: AT, env=test_env(), console=False, auto_finalize=False)
        logger.close()
        self.assertEqual([p for p in Path(d).rglob("2*.log")], [])


    def test_clg_016_the_end_line_at_exit_names_the_run_as_its_caller(self) -> None:
        d = make_dir(self)
        probe = os.path.join(d, "probe.py")
        with open(probe, "w", encoding="utf-8") as handle:
            handle.write(
                "import sys\nfrom cmon_logging import create_logger\n"
                "logger = create_logger(name='probe', dir=sys.argv[1], console=False)\n"
                "logger.info('the work')\nsys.exit(0)\n"
            )
        result = subprocess.run([sys.executable, probe, d], env=pythonpath_env(), capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        archives = [p for p in Path(d, "_clog").glob("*_probe.log")]
        self.assertEqual(len(archives), 1, archives)
        end = archives[0].read_text(encoding="utf-8").strip().splitlines()[-1]
        self.assertIn("probe.run.finished", end)
        self.assertEqual(end.split(" | ")[2], "probe:finalize:0")

if __name__ == "__main__":
    unittest.main()
