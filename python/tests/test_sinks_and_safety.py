"""Tests for sinks, stream discipline, redaction, JSONL, context manager, and error isolation."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from typing import Any

from cmon_logging import (
    REDACTED,
    LogEvent,
    create_jsonl_sink,
    create_logger,
    new_trace_id,
    sanitize_trace_id,
)

from .helpers import AT, MemoryStream, make_dir, pythonpath_env


class _MemorySink:
    def __init__(self, events: list[LogEvent], name: str = "mem") -> None:
        self.name = name
        self.min_level = None
        self._events = events

    def write(self, event: LogEvent) -> None:
        self._events.append(event)


class _ExplodingSink:
    name = "exploding"
    min_level = None

    def write(self, event: LogEvent) -> None:
        raise RuntimeError("boom")


class TestSinksAndSafety(unittest.TestCase):
    def test_secret_redaction_masks_keys_and_inline_tokens(self) -> None:
        d = make_dir(self)
        stderr = MemoryStream(False)
        logger = create_logger(
            name="sec",
            dir=d,
            now=lambda: AT,
            env={"USER": "tester", "cmon_trace": "TRACE_SEC"},
            console_stream=stderr,
            color="never",
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info(
            "auth Bearer eyJhbGciOiJIUzI1NiJ9.supersecret and https://alice:hunter2@git.local/repo",
            {
                "apiKey": "sk-123456789012345678901234",
                "nested": {"password": "secret-value", "safe": "ok"},
                "repo": "simon_ide",
            },
        )

        archive = Path(logger.archive_path).read_text(encoding="utf-8")
        for forbidden in ("supersecret", "hunter2", "sk-1234567890", "secret-value"):
            self.assertNotIn(forbidden, archive)
            self.assertNotIn(forbidden, stderr.output())
        self.assertIn("[REDACTED]", archive)
        self.assertIn("repo=simon_ide", archive)
        self.assertEqual(REDACTED, "[REDACTED]")

    def test_newlines_escaped_for_strictly_single_line_archives(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="ml",
            dir=d,
            now=lambda: AT,
            env={"USER": "tester", "cmon_trace": "TRACE_ML"},
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.error("line one\nline two\r\nline three", {"stack": "at foo\nat bar"})
        lines = Path(logger.archive_path).read_text(encoding="utf-8").strip().split("\n")
        self.assertEqual(len(lines), 1)
        self.assertIn(r"line one\nline two\nline three", lines[0])
        self.assertTrue(lines[0].endswith("cmon_trace=TRACE_ML"))

    def test_level_filtering_separates_console_from_file_and_respects_env(self) -> None:
        d = make_dir(self)
        stderr = MemoryStream(False)
        logger = create_logger(
            name="lvl",
            dir=d,
            now=lambda: AT,
            env={"USER": "tester"},
            console_stream=stderr,
            color="never",
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.trace("trace-msg")
        logger.debug("debug-msg")
        logger.info("info-msg")

        # Default: console_level=INFO, file_level=DEBUG
        self.assertNotIn("trace-msg", stderr.output())
        self.assertNotIn("debug-msg", stderr.output())
        self.assertIn("info-msg", stderr.output())

        file_text = Path(logger.archive_path).read_text(encoding="utf-8")
        self.assertNotIn("trace-msg", file_text)
        self.assertIn("debug-msg", file_text)
        self.assertIn("info-msg", file_text)

        stderr_env = MemoryStream(False)
        warn_only = create_logger(
            name="envlvl",
            file=False,
            env={"USER": "tester", "CMON_LOG_LEVEL": "WARN"},
            console_stream=stderr_env,
            color="never",
        )
        warn_only.info("hidden")
        warn_only.warn("visible")
        self.assertNotIn("hidden", stderr_env.output())
        self.assertIn("WARN: visible", stderr_env.output())

    def test_unknown_cmon_log_level_is_named_once_and_the_run_goes_on(self) -> None:
        d = make_dir(self)
        stderr = MemoryStream(False)
        logger = create_logger(
            name="badlvl",
            dir=d,
            now=lambda: AT,
            env={"USER": "tester", "CMON_LOG_LEVEL": "NOTICE"},
            console_stream=stderr,
            color="never",
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        lines = Path(logger.archive_path).read_text(encoding="utf-8").strip().split("\n")
        rejections = [line for line in lines if "event=badlvl.log.level.rejected" in line]
        self.assertEqual(len(rejections), 1)
        self.assertIn("value=NOTICE", rejections[0])
        self.assertIn("known=TRACE,DEBUG,INFO,SUCCESS,WARN,ERROR,SILENT", rejections[0])
        self.assertIn("console_level=INFO", rejections[0])
        self.assertIn("file_level=DEBUG", rejections[0])
        self.assertIn(
            "WARN: CMON_LOG_LEVEL has a value that is not a level: 'NOTICE' - the way out: "
            "set CMON_LOG_LEVEL to one of TRACE, DEBUG, INFO, SUCCESS, WARN, ERROR, SILENT",
            stderr.output(),
        )

        # The run goes on with the default threshold: the level of the program is unchanged.
        logger.info("after the rejection")
        self.assertIn("after the rejection", stderr.output())

    def test_no_color_disables_ansi_on_tty(self) -> None:
        stderr = MemoryStream(True)
        logger = create_logger(
            name="color",
            file=False,
            console_stream=stderr,
            env={"USER": "tester", "NO_COLOR": "1"},
        )
        logger.warn("plain warning")
        self.assertEqual(stderr.output(), "WARN: plain warning\n")

    def test_scoped_child_merges_fields_and_does_not_close_parent(self) -> None:
        events: list[LogEvent] = []
        parent = create_logger(
            name="svc",
            file=False,
            console=False,
            now=lambda: AT,
            env={"USER": "tester", "cmon_trace": "TRACE_CHILD"},
            fields={"service": "reqcoon"},
            sinks=[_MemorySink(events)],
        )
        sub = parent.child({"component": "sync"})
        sub.info("synced", {"count": 3})
        sub.close()  # must not close root

        parent.info("still open")
        parent.close()

        self.assertEqual(len(events), 2)
        self.assertEqual(events[0].fields, {"service": "reqcoon", "component": "sync", "count": 3})
        self.assertEqual(events[0].trace_id, "TRACE_CHILD")
        self.assertEqual(events[1].fields, {"service": "reqcoon"})

    def test_jsonl_format_and_standalone_jsonl_sink_rotation(self) -> None:
        d = make_dir(self)
        jsonl_path = os.path.join(d, "events.jsonl")
        logger = create_logger(
            name="jsonapp",
            log_dir=d,
            format="jsonl",
            now=lambda: AT,
            env={"USER": "tester", "cmon_trace": "TRACE_JSON"},
            console=False,
            sinks=[create_jsonl_sink(path=jsonl_path, max_bytes=120)],
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("first event", {"step": 1})
        logger.warn("second event", {"step": 2})
        logger.close()

        self.assertEqual(
            os.path.basename(logger.archive_path), "20261205_083000_000_jsonapp_WARN.jsonl"
        )
        lines = Path(logger.archive_path).read_text(encoding="utf-8").strip().split("\n")
        self.assertEqual(len(lines), 3)  # two logged lines and the end line of the run (SRQ-CLG-016)
        parsed = json.loads(lines[0])
        self.assertEqual(parsed["level"], "INFO")
        self.assertEqual(parsed["cmon_trace"], "TRACE_JSON")
        self.assertEqual(parsed["fields"], {"step": 1})

        # Standalone jsonl sink rotated when exceeding 120 bytes.
        self.assertTrue(os.path.exists(os.path.join(d, "events.1.jsonl")))
        self.assertTrue(os.path.exists(jsonl_path))

    def test_summary_rotates_when_exceeding_max_summary_bytes(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="rot",
            dir=d,
            now=lambda: AT,
            env={"USER": "tester", "cmon_trace": "TRACE_ROT"},
            console=False,
            max_summary_bytes=80,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("first summary line with enough length to exceed eighty bytes easily")
        logger.info("second summary line triggers rotation")

        rotated = Path(d, "_clog", "rot_csummary.1.log")
        self.assertTrue(rotated.exists())
        self.assertIn("first summary line", rotated.read_text(encoding="utf-8"))
        self.assertIn("second summary line", Path(logger.summary_path).read_text(encoding="utf-8"))

    def test_monotonic_ulids_and_sanitize_trace_id(self) -> None:
        ids = [new_trace_id(AT) for _ in range(10)]
        for i in range(1, len(ids)):
            self.assertGreater(ids[i], ids[i - 1])
            self.assertEqual(len(ids[i]), 26)
        self.assertEqual(
            sanitize_trace_id("01J8ZC5M4K9W6R7T8Q9V0X1Y2Z"), "01J8ZC5M4K9W6R7T8Q9V0X1Y2Z"
        )
        self.assertIsNone(sanitize_trace_id("bad\nINJECTED | ERROR"))
        self.assertIsNone(sanitize_trace_id("   "))

    def test_sink_errors_isolated_and_context_manager_finalizes(self) -> None:
        d = make_dir(self)
        errors: list[str] = []
        with create_logger(
            name="disp",
            dir=d,
            now=lambda: AT,
            env={"USER": "tester"},
            console=False,
            auto_finalize=False,
            sinks=[_ExplodingSink()],
            on_sink_error=lambda _err, sink_name: errors.append(sink_name),
        ) as logger:
            logger.warn("survives failing sink")
            finalized_path = logger.archive_path

        # The end line of the run reaches the failing sink too (SRQ-CLG-016).
        self.assertEqual(errors, ["exploding", "exploding"])
        renamed = finalized_path.replace(".log", "_WARN.log")
        self.assertTrue(os.path.exists(renamed))

    def test_real_spawned_python_child_shares_parent_archive(self) -> None:
        d = make_dir(self)
        child_script = Path(d, "child.py")
        child_script.write_text(
            "\n".join(
                [
                    "from cmon_logging import create_logger",
                    'log = create_logger(name="spawned-child", console=False, auto_finalize=False)',
                    'log.error("boom from real subprocess", {"exitCode": 1})',
                    "log.close()",
                ]
            ),
            encoding="utf-8",
        )

        parent = create_logger(
            name="real-parent",
            dir=d,
            now=lambda: AT,
            env={**os.environ, "USER": "tester"},
            console=False,
            auto_finalize=False,
        )
        parent.info("before spawn")
        res = subprocess.run(
            [sys.executable, str(child_script)],
            env=pythonpath_env(parent.child_env()),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        parent.info("after spawn")
        parent.close()

        self.assertEqual(
            os.path.basename(parent.archive_path), "20261205_083000_000_real-parent_ERROR.log"
        )
        lines = Path(parent.archive_path).read_text(encoding="utf-8").strip().splitlines()
        self.assertEqual(len(lines), 4)  # three logged lines and the end line of the run (SRQ-CLG-016)
        self.assertIn("before spawn", lines[0])
        self.assertIn("boom from real subprocess | exitCode=1 | cmon_trace=", lines[1])
        self.assertIn("after spawn", lines[2])
        for line in lines:
            self.assertTrue(line.endswith(f"cmon_trace={parent.trace_id}"), line)

    def test_default_console_stream_writes_to_stderr_never_stdout(self) -> None:
        d = make_dir(self)
        stderr = MemoryStream(False)
        stdout = MemoryStream(False)
        orig_stderr, orig_stdout = sys.stderr, sys.stdout
        sys.stderr, sys.stdout = stderr, stdout  # type: ignore[assignment]
        try:
            logger = create_logger(
                name="streams",
                dir=d,
                now=lambda: AT,
                env={"USER": "tester"},
                color="never",
                auto_finalize=False,
            )
            self.addCleanup(logger.close)
            logger.info("to stderr only")
        finally:
            sys.stderr, sys.stdout = orig_stderr, orig_stdout

        self.assertEqual(stderr.output(), "to stderr only\n")
        self.assertEqual(stdout.output(), "")

    def test_unwritable_log_dir_degrades_gracefully(self) -> None:
        d = make_dir(self)
        blocker = Path(d, "not-a-directory")
        blocker.write_text("x", encoding="utf-8")
        stderr = MemoryStream(False)
        sink_errors: list[str] = []

        logger = create_logger(
            name="ro",
            log_dir=str(blocker / "nested"),
            console_stream=stderr,
            color="never",
            env={"USER": "tester"},
            on_sink_error=lambda _err, name: sink_errors.append(name),
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.error("still logged to stderr")
        self.assertEqual(sink_errors, ["clog-file"])
        self.assertEqual(logger.archive_path, "")
        self.assertEqual(stderr.output(), "ERR: still logged to stderr\n")


if __name__ == "__main__":
    unittest.main()
