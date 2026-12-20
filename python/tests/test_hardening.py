"""Hardening tests: streaming scanner, atexit finalization, atomic reservation, redaction, throttling."""

from __future__ import annotations

import errno
import os
import subprocess
import sys
import unittest
from datetime import timedelta
from pathlib import Path

from cmon_logging import (
    LogEvent,
    configure_logger,
    create_logger,
    get_logger,
    reset_default_logger,
)

from .helpers import AT, make_dir, pythonpath_env


class _MemorySink:
    def __init__(self, events: list[LogEvent]) -> None:
        self.name = "mem"
        self.min_level = None
        self._events = events

    def write(self, event: LogEvent) -> None:
        self._events.append(event)


class TestHardening(unittest.TestCase):
    def test_severity_scanner_no_false_positive_in_info_payload(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="nofp",
            dir=d,
            now=lambda: AT,
            env={"USER": "tester"},
            console=False,
            auto_finalize=False,
        )
        logger.info('saw literal "| ERROR    |" and {"level":"ERROR"} in payload')
        logger.close()

        self.assertEqual(os.path.basename(logger.archive_path), "20261205_083000_000_nofp.log")
        self.assertEqual(logger.highest_severity, "NONE")

    def test_streaming_severity_scanner_detects_error_past_64kib_boundary(self) -> None:
        d = make_dir(self)
        parent = create_logger(
            name="big",
            dir=d,
            now=lambda: AT,
            env={"USER": "tester"},
            console=False,
            auto_finalize=False,
        )
        pad = "x" * 500
        for i in range(160):
            parent.info(f"filler {i} {pad}")

        child = create_logger(
            name="child",
            env={**parent.child_env(), "USER": "tester"},
            now=lambda: AT,
            console=False,
            auto_finalize=False,
        )
        child.error("late failure past 80 KiB")
        child.close()

        parent.close()
        self.assertEqual(
            os.path.basename(parent.archive_path), "20261205_083000_000_big_ERROR.log"
        )

    def test_auto_finalize_runs_even_on_sys_exit_1(self) -> None:
        d = make_dir(self)
        script = Path(d, "exit_early.py")
        script.write_text(
            "\n".join(
                [
                    "import sys",
                    "from cmon_logging import create_logger",
                    f"log = create_logger(name='exitcli', dir={d!r}, console=False)",
                    'log.error("fatal error before explicit sys.exit")',
                    "sys.exit(1)",
                ]
            ),
            encoding="utf-8",
        )

        res = subprocess.run(
            [sys.executable, str(script)],
            env=pythonpath_env(),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(res.returncode, 1)
        clog_dir = Path(d, "_clog")
        summary = (clog_dir / "exitcli_csummary.log").read_text(encoding="utf-8")
        self.assertIn("fatal error before explicit sys.exit", summary)
        renamed = list(clog_dir.glob("*_exitcli_ERROR.log"))
        self.assertEqual(len(renamed), 1, f"expected *_exitcli_ERROR.log, found {os.listdir(clog_dir)}")

    def test_atomic_reservation_prevents_same_ms_collisions_and_removes_empty(self) -> None:
        d = make_dir(self)
        a = create_logger(
            name="same",
            dir=d,
            now=lambda: AT,
            pid=1001,
            env={"USER": "t"},
            console=False,
            auto_finalize=False,
        )
        b = create_logger(
            name="same",
            dir=d,
            now=lambda: AT,
            pid=1002,
            env={"USER": "t"},
            console=False,
            auto_finalize=False,
        )
        self.assertNotEqual(a.archive_path, b.archive_path)

        a.info("only a logs")
        a.close()
        b.close()

        self.assertTrue(os.path.exists(a.archive_path))
        self.assertFalse(os.path.exists(b.archive_path), "empty unused archive is cleaned up")

    def test_extended_redactor_masks_tokens_and_preserves_error_metadata(self) -> None:
        events: list[LogEvent] = []
        logger = create_logger(
            name="extsec",
            file=False,
            console=False,
            now=lambda: AT,
            env={"USER": "tester"},
            sinks=[_MemorySink(events)],
        )

        err = OSError(errno.ENOENT, "failed with glpat-abcdef1234567890abcd")
        logger.error(
            "keys AKIAIOSFODNN7EXAMPLE eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U -----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN\n-----END PRIVATE KEY-----",
            {"err": err},
        )
        logger.close()

        self.assertEqual(len(events), 1)
        self.assertNotRegex(
            events[0].message, r"AKIAIOSFODNN7EXAMPLE|dozjgNryP4J3jVm|MIIEvQIBADAN"
        )
        serialized_err = events[0].fields["err"]  # type: ignore[index]
        self.assertEqual(serialized_err["name"], "FileNotFoundError")
        self.assertEqual(serialized_err["code"], "ENOENT")
        self.assertIn("[REDACTED]", serialized_err["message"])
        self.assertNotIn("glpat-", serialized_err["message"])

    def test_retention_cleanup_throttles_within_interval_and_runs_after(self) -> None:
        d = make_dir(self)
        clog_dir = Path(d, "_clog")
        first = create_logger(
            name="thr",
            dir=d,
            now=lambda: AT,
            cleanup_interval_ms=60_000,
            env={"USER": "tester"},
            console=False,
            auto_finalize=False,
        )
        first.close()

        stale = clog_dir / "20260101_000000_000_stale.log"
        stale.write_text("old\n", encoding="utf-8")
        old_ts = (AT - timedelta(days=40)).timestamp()
        os.utime(stale, (old_ts, old_ts))

        within = create_logger(
            name="thr",
            dir=d,
            now=lambda: AT + timedelta(seconds=10),
            cleanup_interval_ms=60_000,
            env={"USER": "tester"},
            console=False,
            auto_finalize=False,
        )
        within.close()
        self.assertTrue(stale.exists(), "throttled cleanup skipped redundant scan within interval")

        after = create_logger(
            name="thr",
            dir=d,
            now=lambda: AT + timedelta(seconds=120),
            cleanup_interval_ms=60_000,
            env={"USER": "tester"},
            console=False,
            auto_finalize=False,
        )
        after.close()
        self.assertFalse(stale.exists(), "cleanup ran once interval elapsed")

    def test_configure_logger_replaces_shared_singleton(self) -> None:
        self.addCleanup(reset_default_logger)
        first = configure_logger(name="first", file=False, console=False)
        self.assertEqual(get_logger().program, "first")
        second = configure_logger(name="second", file=False, console=False)
        self.assertEqual(get_logger().program, "second")
        self.assertIsNot(first, second)


if __name__ == "__main__":
    unittest.main()
