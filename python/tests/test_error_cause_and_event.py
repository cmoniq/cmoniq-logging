"""Tests for SRQ-CLG-013 (error cause chain + archive stack) and SRQ-CLG-014 (event step name)."""

from __future__ import annotations

import errno
import json
import unittest
from pathlib import Path

from cmon_logging import cause_chain, create_logger

from .helpers import AT, MemoryStream, make_dir, test_env


def _build_deep_chain(depth: int) -> Exception:
    err: Exception = ValueError("level 0")
    for i in range(1, depth):
        nxt = RuntimeError(f"level {i}")
        nxt.__cause__ = err
        err = nxt
    return err


class TestErrorCauseAndEvent(unittest.TestCase):
    def test_clg_013_logged_error_carries_name_code_and_cause_chain(self) -> None:
        d = make_dir(self)
        stderr = MemoryStream(False)
        logger = create_logger(
            name="quotapus",
            dir=d,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_E13"),
            console_stream=stderr,
            color="never",
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        root_cause = ConnectionRefusedError("the board did not answer")
        outer = OSError(errno.ECONNREFUSED, "the call failed")
        outer.__cause__ = root_cause

        logger.error(outer)

        archive_line = Path(logger.archive_path).read_text(encoding="utf-8").strip()
        self.assertIn("err.name=ConnectionRefusedError", archive_line)
        self.assertIn("err.code=ECONNREFUSED", archive_line)
        self.assertIn("err.cause=\"ConnectionRefusedError: the board did not answer\"", archive_line)
        self.assertIn("err.stack=", archive_line)

        # Stack goes to archive only, never to console.
        console_out = stderr.output()
        self.assertIn("err.name=ConnectionRefusedError", console_out)
        self.assertIn("err.code=ECONNREFUSED", console_out)
        self.assertNotIn("err.stack=", console_out)

    def test_clg_013_cause_chain_caps_at_five_levels_with_ellipsis(self) -> None:
        # 7 nested causes -> outer + 5 levels + " <- ..."
        deep = _build_deep_chain(8)
        chain = cause_chain(deep)
        self.assertIsNotNone(chain)
        assert chain is not None
        self.assertEqual(
            chain,
            "RuntimeError: level 6 <- RuntimeError: level 5 <- RuntimeError: level 4 <- RuntimeError: level 3 <- RuntimeError: level 2 <- ...",
        )

    def test_clg_013_json_line_carries_err_stack_top_level_and_error_fields(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="jerr",
            log_dir=d,
            format="jsonl",
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_JE13"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        try:
            try:
                raise KeyError("missing key")
            except KeyError as inner:
                raise RuntimeError("handler failed") from inner
        except RuntimeError as exc:
            logger.error(exc)

        parsed = json.loads(Path(logger.archive_path).read_text(encoding="utf-8").strip())
        self.assertEqual(parsed["msg"], "handler failed")
        self.assertIn("err_stack", parsed)
        self.assertIn("RuntimeError: handler failed", parsed["err_stack"])
        self.assertEqual(parsed["fields"]["err"]["name"], "RuntimeError")
        self.assertIn("KeyError", parsed["fields"]["err"]["cause"])
        self.assertNotIn("stack", parsed["fields"]["err"])

    def test_clg_014_valid_event_written_behind_message_and_top_level_in_json(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="quotapus",
            dir=d,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_EV14"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("the call was refused", {"event": "quotapus.call.refused", "quota": 0})
        lines = Path(logger.archive_path).read_text(encoding="utf-8").strip().splitlines()
        self.assertEqual(len(lines), 1)
        self.assertIn(
            "| the call was refused | event=quotapus.call.refused quota=0 | cmon_trace=TRACE_EV14",
            lines[0],
        )

        jd = make_dir(self)
        jlog = create_logger(
            name="quotapus",
            log_dir=jd,
            format="jsonl",
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_JEV14"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(jlog.close)

        jlog.info("the call was refused", {"event": "quotapus.call.refused"})
        parsed = json.loads(Path(jlog.archive_path).read_text(encoding="utf-8").strip())
        self.assertEqual(parsed["event"], "quotapus.call.refused")
        self.assertNotIn("fields", parsed)

    def test_clg_014_invalid_event_written_unchanged_plus_warn_line(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="quotapus",
            dir=d,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_BAD_EV"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("bad step", {"event": "BadEvent"})
        lines = Path(logger.archive_path).read_text(encoding="utf-8").strip().splitlines()
        self.assertEqual(len(lines), 2)
        self.assertIn("| INFO     |", lines[0])
        self.assertIn("event=BadEvent", lines[0])
        self.assertIn("| WARN     |", lines[1])
        self.assertIn(
            'the event name "BadEvent" does not have the form <program>.<subject>.<outcome>',
            lines[1],
        )


if __name__ == "__main__":
    unittest.main()
