"""TST-CLG-019: a test run writes its logs below the temp folder, not into the log folder of the machine."""

from __future__ import annotations

import os
import signal
import subprocess
import unittest
import warnings
from unittest.mock import patch

from cmon_logging import create_logger, find_test_file, is_test_file_name

from .helpers import AT, make_dir, test_env


def start_orphan_sleep(case: unittest.TestCase) -> int:
    """A process whose parent has exited, so that no test file is among the arguments of its parents."""
    result = subprocess.run(
        ["bash", "-c", "sleep 30 >/dev/null 2>&1 & echo $!"], capture_output=True, text=True, check=True
    )
    pid = int(result.stdout.strip())
    case.addCleanup(lambda: _kill(pid))
    return pid


def _kill(pid: int) -> None:
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass


class TestTestRunIsolation(unittest.TestCase):
    def test_clg_019_names_of_test_files(self) -> None:
        for name in ["test_x.py", "test-x.sh", "x.test.ts", "x_test.go", "dist/test/x.test.js", "test.x.mjs"]:
            self.assertTrue(is_test_file_name(name), name)
        for name in ["the_test_helpers.sh", "tst-id.ts", "functional-test-runner.ts", "test", "test.py",
                     "latest.py", "contest_x.py", "x.tests.ts"]:
            self.assertFalse(is_test_file_name(name), name)

    def test_clg_019_a_logger_made_by_a_test_writes_below_the_temp_folder(self) -> None:
        xdg = make_dir(self)
        temp = make_dir(self)
        logger = create_logger(
            name="mytool", now=lambda: AT, env=test_env(XDG_STATE_HOME=xdg, TMPDIR=temp),
            console=False, auto_finalize=False,
        )
        self.addCleanup(logger.close)
        logger.info("hello")
        self.assertEqual(logger.log_dir, os.path.join(temp, "cmon-logging-tests", "mytool"))
        self.assertTrue(os.path.exists(logger.archive_path))
        self.assertFalse(os.path.exists(os.path.join(xdg, "cmon-logging")))

    def test_clg_019_a_named_log_folder_wins_over_the_test_run(self) -> None:
        named = make_dir(self)
        logger = create_logger(
            name="mytool", now=lambda: AT, env=test_env(CMON_LOG_DIR=named, TMPDIR=make_dir(self)),
            console=False, auto_finalize=False,
        )
        self.addCleanup(logger.close)
        self.assertEqual(logger.log_dir, named)

    def test_clg_019_a_test_file_on_the_stack_is_found(self) -> None:
        orphan = start_orphan_sleep(self)
        self.assertEqual(find_test_file(["/a/b/run.py", "/a/b/test_run.py"], orphan), "/a/b/test_run.py")

    def test_clg_019_a_test_file_among_the_arguments_of_a_parent_is_found(self) -> None:
        holder = os.path.join(make_dir(self), "hold_test.sh")
        with open(holder, "w", encoding="utf-8") as handle:
            handle.write("sleep 30 &\necho $!\nwait\n")
        parent = subprocess.Popen(["bash", holder], stdout=subprocess.PIPE, text=True)
        self.addCleanup(parent.wait)
        self.addCleanup(parent.terminate)
        assert parent.stdout is not None
        self.addCleanup(parent.stdout.close)
        child = int(parent.stdout.readline().strip())
        self.addCleanup(lambda: _kill(child))
        self.assertEqual(find_test_file([], child), holder)

    def test_clg_019_a_process_without_a_test_file_among_its_parents_is_no_test_run(self) -> None:
        self.assertIsNone(find_test_file(["/a/b/run.py"], start_orphan_sleep(self)))

    def test_clg_019_a_process_that_cannot_be_read_is_reported(self) -> None:
        """A process that the scan cannot read is a failure of the scan: its cause is named."""
        with patch(
            "cmon_logging.detect_test_run.open",
            side_effect=PermissionError(13, "Permission denied", "/proc/1/cmdline"),
            create=True,
        ):
            with self.assertWarns(RuntimeWarning) as caught:
                self.assertIsNone(find_test_file([], os.getpid()))
        self.assertIn("PermissionError", str(caught.warning))
        self.assertIn("Permission denied", str(caught.warning))

    def test_clg_019_a_process_that_is_gone_ends_the_walk_without_a_word(self) -> None:
        """A process that is gone is the ordinary end of the chain, not a failure to report."""
        with patch(
            "cmon_logging.detect_test_run.open",
            side_effect=FileNotFoundError(2, "No such file or directory", "/proc/1/cmdline"),
            create=True,
        ):
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                self.assertIsNone(find_test_file([], os.getpid()))
        self.assertEqual([str(warning.message) for warning in caught], [])


if __name__ == "__main__":
    unittest.main()
