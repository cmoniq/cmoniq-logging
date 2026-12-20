"""Tests for canonical log reader (parse_log_line, check_trace_status) and CmonLoggingHandler."""

from __future__ import annotations

import logging
import unittest
from pathlib import Path

from cmon_logging import (
    CmonLoggingHandler,
    check_trace_status,
    create_logger,
    parse_log_line,
    with_context,
)

from .helpers import AT, MemoryStream, make_dir, test_env


def _emit_via_stdlib(std_logger: logging.Logger) -> None:
    std_logger.info("from stdlib logger")


class TestReaderAndStdlibHandler(unittest.TestCase):
    def test_parse_log_line_text_with_escaped_pipes_event_and_correlation(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="reader",
            dir=d,
            now=lambda: AT,
            user="a|b",
            env=test_env(cmon_trace="TRACE_R1"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        with with_context({"cmon_session": "host:s1", "cmon_task": "task-9"}):
            logger.warn("left | right", {"event": "reader.parse.checked", "count": 3})

        raw = Path(logger.archive_path).read_text(encoding="utf-8").strip()
        parsed = parse_log_line(raw)
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertRegex(parsed.timestamp, r"^2026-12-05 08:30:00\.000[+-]\d{2}:\d{2}$")
        self.assertEqual(parsed.level, "WARN")
        self.assertEqual(parsed.user, "a|b")
        self.assertEqual(parsed.message, "left | right")
        self.assertEqual(parsed.event, "reader.parse.checked")
        self.assertEqual(parsed.fields, "count=3")
        self.assertEqual(parsed.trace_id, "TRACE_R1")
        self.assertEqual(parsed.correlation, {"cmon_session": "host:s1", "cmon_task": "task-9"})

    def test_parse_log_line_jsonl_and_invalid_lines(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="jreader",
            log_dir=d,
            format="jsonl",
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_JR1", cmon_task="task-j"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.error("boom", {"event": "jreader.job.failed", "code": 500})
        raw = Path(logger.archive_path).read_text(encoding="utf-8").strip()
        parsed = parse_log_line(raw)
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertEqual(parsed.level, "ERROR")
        self.assertEqual(parsed.message, "boom")
        self.assertEqual(parsed.event, "jreader.job.failed")
        self.assertEqual(parsed.trace_id, "TRACE_JR1")
        self.assertEqual(parsed.correlation, {"cmon_task": "task-j"})
        self.assertEqual(parsed.fields, {"code": 500})
        self.assertIsNone(parse_log_line("not a log line"))

    def test_check_trace_status_scans_dir_and_file(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="status",
            dir=d,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_OK"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("all good")
        with with_context({"cmon_trace": "TRACE_W"}):
            logger.info("starting")
            logger.warn("careful")
        with with_context({"cmon_trace": "TRACE_E"}):
            logger.warn("first warn")
            logger.error("then fail")

        self.assertEqual(check_trace_status(logger.log_dir, "TRACE_OK"), "SUCCESS")
        self.assertEqual(check_trace_status(logger.log_dir, "TRACE_W"), "WARN")
        self.assertEqual(check_trace_status(logger.archive_path, "TRACE_E"), "ERROR")
        self.assertIsNone(check_trace_status(logger.log_dir, "TRACE_MISSING"))

    def test_cmon_logging_handler_routes_stdlib_logging_with_caller_and_exc_info(self) -> None:
        d = make_dir(self)
        stderr = MemoryStream(False)
        cmon_log = create_logger(
            name="bridge",
            dir=d,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_STDLIB"),
            console_stream=stderr,
            color="never",
            auto_finalize=False,
        )
        self.addCleanup(cmon_log.close)

        std = logging.getLogger("test.bridge.unit")
        std.setLevel(logging.DEBUG)
        std.propagate = False
        handler = CmonLoggingHandler(cmon_log)
        std.addHandler(handler)
        self.addCleanup(lambda: std.removeHandler(handler))

        _emit_via_stdlib(std)
        try:
            raise ValueError("bad token sk-123456789012345678901234")
        except ValueError:
            std.exception("caught in stdlib", extra={"event": "bridge.step.failed"})

        lines = Path(cmon_log.archive_path).read_text(encoding="utf-8").strip().splitlines()
        self.assertEqual(len(lines), 2)
        self.assertIn("test_reader_and_handler:_emit_via_stdlib:", lines[0])
        self.assertIn("logger=test.bridge.unit", lines[0])
        self.assertIn("cmon_trace=TRACE_STDLIB", lines[0])

        self.assertIn("| ERROR    |", lines[1])
        self.assertIn("event=bridge.step.failed", lines[1])
        self.assertIn("err.name=ValueError", lines[1])
        self.assertIn("err.stack=", lines[1])
        self.assertNotIn("sk-1234567890", lines[1])
        self.assertNotIn("err.stack=", stderr.output())


if __name__ == "__main__":
    unittest.main()
