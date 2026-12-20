"""Core requirement tests (TST-CLG-001 through TST-CLG-008) for Python cmon-logging."""

from __future__ import annotations

import os
import unittest
from datetime import timedelta
from pathlib import Path

from cmon_logging import Logger, create_logger, resolve_log_dir

from .helpers import AT, MemoryStream, make_dir, test_env


def write_info(logger: Logger) -> None:
    """Write one line through the logger so the caller is a known function."""
    logger.info("the message")


class TestLoggerRequirements(unittest.TestCase):
    def test_clg_006_file_sink_canonical_family_format(self) -> None:
        d = make_dir(self)
        stderr = MemoryStream(False)
        logger = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE123"),
            user="tester",
            console_stream=stderr,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        write_info(logger)

        line = Path(logger.archive_path).read_text(encoding="utf-8").strip()
        self.assertRegex(
            line,
            r"^2026-12-05 08:30:00\.000[+-]\d{2}:\d{2} \| INFO     \| test_logger:write_info:\d+ \| tester \| the message \| cmon_trace=TRACE123$",
        )

    def test_clg_006_console_stderr_and_cprint_stdout(self) -> None:
        d = make_dir(self)
        stderr = MemoryStream(True)
        stdout = MemoryStream(True)
        logger = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env=test_env(),
            console_stream=stderr,
            print_stream=stdout,
            color="always",
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.warn("a warning")
        logger.error("an error")
        logger.info("a message")
        logger.cprint("SUCCESS", "ui output")

        self.assertEqual(
            stderr.output(),
            "\u001b[33mWARN:\u001b[0m a warning\n\u001b[31mERR:\u001b[0m an error\na message\n",
        )
        self.assertEqual(stdout.output(), "\u001b[32mui output\u001b[0m\n")

    def test_clg_001_explicit_dir_uses_clog_and_gitignore(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        self.assertEqual(os.path.dirname(logger.archive_path), os.path.join(d, "_clog"))
        self.assertEqual(os.path.basename(logger.archive_path), "20261205_083000_000_demo.log")
        self.assertEqual(logger.summary_path, os.path.join(d, "_clog", "demo_csummary.log"))

        safe_ignore = Path(d, "_clog", ".gitignore").read_text(encoding="utf-8")
        self.assertRegex(safe_ignore, r"(?m)^\*$")
        self.assertNotRegex(safe_ignore, r"!\*_WARN\.log")

        legacy_dir = make_dir(self)
        legacy = create_logger(
            name="demo",
            dir=legacy_dir,
            now=lambda: AT,
            env=test_env(),
            console=False,
            track_problems_in_git=True,
            auto_finalize=False,
        )
        self.addCleanup(legacy.close)

        legacy_ignore = Path(legacy_dir, "_clog", ".gitignore").read_text(encoding="utf-8")
        self.assertRegex(legacy_ignore, r"(?m)^!\*_WARN\.log$")
        self.assertRegex(legacy_ignore, r"(?m)^!\*_ERROR\.log$")

    def test_clg_001_default_log_dir_uses_xdg_state(self) -> None:
        # A logger made here is made by a test, so it writes below the temp folder (SRQ-CLG-019):
        # the default outside a test run is proved on the resolution itself.
        xdg = make_dir(self)
        resolved = resolve_log_dir(program="mytool", env=test_env(XDG_STATE_HOME=xdg))
        self.assertEqual(resolved.log_dir, os.path.join(xdg, "cmon-logging", "mytool"))
        self.assertFalse(resolved.is_clog_dir)

    def test_clg_001_explicit_dir_never_touches_home(self) -> None:
        home = make_dir(self)
        d = make_dir(self)
        logger = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env={"HOME": home, "USER": "tester"},
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("isolated")
        self.assertEqual(os.listdir(home), [])
        self.assertTrue(os.path.exists(logger.archive_path))

    def test_clg_002_unique_timestamped_archive_and_empty_removed_on_close(self) -> None:
        d = make_dir(self)
        first = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        first_path = first.archive_path
        first.info("a line of the first run")
        first.close()
        self.assertEqual(os.path.basename(first_path), "20261205_083000_000_demo.log")
        self.assertTrue(os.path.exists(first_path))

        # A run without a line leaves no archive behind.
        second = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        second_path = second.archive_path
        self.assertNotEqual(second_path, first_path)
        second.close()
        self.assertFalse(os.path.exists(second_path), "the empty archive of the run is removed")

    def test_clg_003_summary_records_info_success_warn_and_error(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("an information")
        logger.success("a success")
        logger.warn("a warning")
        logger.error("an error")

        summary = Path(logger.summary_path).read_text(encoding="utf-8")
        self.assertIn("an information", summary)
        self.assertIn("a success", summary)
        self.assertIn("an error", summary)
        self.assertIn("a warning", summary)

        archive = Path(logger.archive_path).read_text(encoding="utf-8")
        self.assertIn("a warning", archive)

    def test_clg_004_archive_escalates_warn_to_error_on_close(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )

        initial_path = logger.archive_path
        logger.warn("first a warning")
        self.assertEqual(logger.archive_path, initial_path)
        logger.error("then an error")
        self.assertEqual(logger.archive_path, initial_path)

        logger.close()
        self.assertEqual(
            os.path.basename(logger.archive_path), "20261205_083000_000_demo_ERROR.log"
        )
        self.assertTrue(os.path.exists(logger.archive_path))
        self.assertFalse(os.path.exists(initial_path))
        self.assertEqual(logger.highest_severity, "ERROR")
        content = Path(logger.archive_path).read_text(encoding="utf-8")
        self.assertIn("first a warning", content)
        self.assertIn("then an error", content)

    def test_clg_004_warning_alone_renames_archive_to_warn(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )

        logger.warn("only a warning")
        logger.close()

        self.assertEqual(
            os.path.basename(logger.archive_path), "20261205_083000_000_demo_WARN.log"
        )
        self.assertEqual(logger.highest_severity, "WARN")

    def test_clg_005_cleanup_removes_plain_archives_after_30_days_and_failed_after_150(self) -> None:
        d = make_dir(self)
        clog_dir = Path(d, "_clog")
        clog_dir.mkdir(parents=True)
        old_ts = (AT - timedelta(days=40)).timestamp()
        names = [
            "20260101_000000_000_old.log",
            "20260101_000000_000_old_WARN.log",
            "20260101_000000_000_old_ERROR.log",
            "20260101_000000_000_old_ERR.log",
            "demo_csummary.log",
        ]
        for name in names:
            p = clog_dir / name
            p.write_text("a line\n", encoding="utf-8")
            os.utime(p, (old_ts, old_ts))

        fresh = clog_dir / "20261201_000000_000_fresh.log"
        fresh.write_text("a line\n", encoding="utf-8")
        ancient_ts = (AT - timedelta(days=160)).timestamp()
        ancient_names = ["20250601_000000_000_old_WARN.log", "20250601_000000_000_old_ERROR.log", "20250601_000000_000_old_ERR.log"]
        for name in ancient_names:
            p = clog_dir / name
            p.write_text("a line\n", encoding="utf-8")
            os.utime(p, (ancient_ts, ancient_ts))

        logger = create_logger(
            name="demo",
            dir=d,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        self.assertFalse((clog_dir / names[0]).exists(), "old plain archive deleted")
        self.assertTrue((clog_dir / names[1]).exists(), "old WARN kept")
        self.assertTrue((clog_dir / names[2]).exists(), "old ERROR kept")
        self.assertTrue((clog_dir / names[3]).exists(), "legacy old ERR kept")
        self.assertTrue((clog_dir / names[4]).exists(), "summary kept")
        self.assertTrue(fresh.exists(), "fresh archive kept")
        for name in ancient_names:
            self.assertFalse((clog_dir / name).exists(), f"{name} older than 150 days deleted")

    def test_clg_007_child_inherits_trace_and_shared_archive(self) -> None:
        parent_dir = make_dir(self)
        parent = create_logger(
            name="parent",
            dir=parent_dir,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        parent.info("from the parent")

        child_dir = make_dir(self)
        child = create_logger(
            name="child",
            dir=child_dir,
            now=lambda: AT,
            env={**parent.child_env(), "USER": "tester"},
            console=False,
            auto_finalize=False,
        )
        child.warn("warning from child")
        child.error("error from child")
        child.close()

        # Child never renames the parent's shared archive mid-run.
        self.assertEqual(os.path.basename(parent.archive_path), "20261205_083000_000_parent.log")
        self.assertEqual(child.trace_id, parent.trace_id)
        self.assertFalse(
            os.path.exists(os.path.join(child_dir, "_clog")),
            "child creates no _clog directory of its own",
        )

        # Parent continues appending cleanly to the exact same file, then finalizes once.
        parent.info("parent after child")
        parent.close()

        self.assertEqual(
            os.path.basename(parent.archive_path), "20261205_083000_000_parent_ERROR.log"
        )
        files = [f for f in os.listdir(os.path.join(parent_dir, "_clog")) if "_parent" in f]
        self.assertEqual(files, ["20261205_083000_000_parent_ERROR.log"])

        content = Path(parent.archive_path).read_text(encoding="utf-8")
        self.assertIn("from the parent", content)
        self.assertIn("warning from child", content)
        self.assertIn("error from child", content)
        self.assertIn("parent after child", content)


if __name__ == "__main__":
    unittest.main()
