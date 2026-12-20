"""Tests for SRQ-CLG-015: automatic session-grouped archives when cmon_session is set."""

from __future__ import annotations

import os
import unittest
from datetime import timedelta
from pathlib import Path

from cmon_logging import create_logger, with_context

from .helpers import AT, make_dir, test_env


class TestSessionArchive(unittest.TestCase):
    def test_clg_015_separate_runs_sharing_cmon_session_append_to_one_file(self) -> None:
        d = make_dir(self)
        env = test_env(cmon_session="claude-code:ses_42")

        hook1 = create_logger(
            name="hook", dir=d, now=lambda: AT, env=env, console=False, auto_finalize=False
        )
        hook1.info("first hook call")
        hook1.warn("a warning inside hook 1")
        hook1.close()

        hook2 = create_logger(
            name="hook", dir=d, now=lambda: AT, env=env, console=False, auto_finalize=False
        )
        hook2.error("an error inside hook 2")
        hook2.close()

        # Quiet run that logs nothing does not delete or touch the existing session archive.
        hook3 = create_logger(
            name="hook", dir=d, now=lambda: AT, env=env, console=False, auto_finalize=False
        )
        hook3.close()

        self.assertEqual(hook1.archive_path, hook2.archive_path)
        self.assertEqual(os.path.basename(hook1.archive_path), "session_claude-code__ses_42.log")
        self.assertTrue(os.path.exists(hook1.archive_path))

        archives = [
            f
            for f in os.listdir(os.path.join(d, "_clog"))
            if f.endswith(".log") and not f.endswith("_csummary.log")
        ]
        self.assertEqual(archives, ["session_claude-code__ses_42.log"])

        lines = Path(hook1.archive_path).read_text(encoding="utf-8").strip().splitlines()
        self.assertEqual(len(lines), 3)
        self.assertIn("first hook call", lines[0])
        self.assertIn("a warning inside hook 1", lines[1])
        self.assertIn("an error inside hook 2", lines[2])
        self.assertNotEqual(hook1.trace_id, hook2.trace_id)

    def test_clg_015_quiet_session_creates_no_file_and_old_session_expires(self) -> None:
        d = make_dir(self)
        with with_context({"cmon_session": "opencode:quiet1"}):
            quiet = create_logger(
                name="hook",
                log_dir=d,
                format="jsonl",
                now=lambda: AT,
                env=test_env(),
                console=False,
                auto_finalize=False,
            )
        quiet.close()
        self.assertEqual(os.path.basename(quiet.archive_path), "session_opencode__quiet1.jsonl")
        self.assertFalse(os.path.exists(quiet.archive_path))

        stale = Path(d, "session_opencode__stale.log")
        stale.write_text("old session\n", encoding="utf-8")
        old_ts = (AT - timedelta(days=40)).timestamp()
        os.utime(stale, (old_ts, old_ts))

        fresh = create_logger(
            name="hook",
            log_dir=d,
            now=lambda: AT,
            cleanup_interval_ms=0,
            env=test_env(cmon_session="opencode:fresh1"),
            console=False,
            auto_finalize=False,
        )
        fresh.info("fresh session")
        fresh.close()

        self.assertFalse(stale.exists())
        self.assertTrue(os.path.exists(fresh.archive_path))


if __name__ == "__main__":
    unittest.main()
