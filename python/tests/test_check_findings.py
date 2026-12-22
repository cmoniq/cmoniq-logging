"""The findings of the check of 2026-12-08 (cmon-logging-check-v1.md), in the Python family.

A value cannot carry a control character into the archive, a failing redactor never lets a
secret through, the files of the log are the user's alone, and the JSON line names the trace
once.
"""

from __future__ import annotations

import json
import os
import re
import stat
import unittest
from pathlib import Path

from cmon_logging import create_logger, parse_log_line

from .helpers import AT, make_dir, test_env

RAW_CONTROL = re.compile(r"[\x00-\x09\x0b-\x1f\x7f]")


def mode_of(path: str) -> int:
    """The mode bits of a path, without the kind of the file."""
    return stat.S_IMODE(os.stat(path).st_mode)


class CheckFindingsTest(unittest.TestCase):
    def logger(self, **extra):
        """A logger that writes only its archive, into a new folder of the test."""
        log_dir = os.path.join(make_dir(self), "logs")
        options = dict(name="check", log_dir=log_dir, now=lambda: AT, env=test_env(), console=False, auto_finalize=False)
        options.update(extra)
        logger = create_logger(**options)
        self.addCleanup(logger.close)
        return log_dir, logger

    def test_b2_control_characters_are_escaped_and_decoded(self) -> None:
        _, logger = self.logger()
        logger.info("red \x1b[31mtext\x1b[0m bell\x07 tab\there del\x7f", {"note": "esc\x1bfield"})

        archive = Path(logger.archive_path).read_text(encoding="utf-8")
        self.assertIsNone(RAW_CONTROL.search(archive), archive)
        self.assertIn("red \\u001b[31mtext\\u001b[0m bell\\u0007 tab\\u0009here del\\u007f", archive)
        self.assertIn(" note=esc\\u001bfield |", archive)

        parsed = parse_log_line(archive.split("\n")[0])
        self.assertEqual(parsed.message, "red \x1b[31mtext\x1b[0m bell\x07 tab\there del\x7f")

    def test_b4_failing_redactor_writes_redaction_failed(self) -> None:
        reported: list[str] = []

        def broken(_event):
            raise RuntimeError("the redactor broke")

        _, logger = self.logger(redact=broken, on_sink_error=lambda err, sink: reported.append(f"{sink}: {err}"))
        logger.error(RuntimeError("password=hunter2hunter2 in the message"), {"password": "hunter2hunter2"})

        archive = Path(logger.archive_path).read_text(encoding="utf-8")
        self.assertNotIn("hunter2", archive)
        self.assertIn("| [REDACTION FAILED] |", archive)
        self.assertEqual(reported, ["redactor: the redactor broke"])

    def test_b4_broken_rule_file_writes_redaction_failed_without_mock(self) -> None:
        from cmon_logging import redact as redact_mod

        bad_rules = Path(make_dir(self)) / "broken-redact-rules.tsv"
        bad_rules.write_text("broken-rule\tonly-two-cols\n", encoding="utf-8")
        orig_path = redact_mod.REDACT_RULES_PATH
        orig_cache = redact_mod._redact_rules

        def restore() -> None:
            redact_mod.REDACT_RULES_PATH = orig_path
            redact_mod._redact_rules = orig_cache

        self.addCleanup(restore)
        redact_mod.REDACT_RULES_PATH = bad_rules
        redact_mod._redact_rules = None

        reported: list[str] = []
        _, logger = self.logger(on_sink_error=lambda err, sink: reported.append(f"{sink}: {err}"))
        logger.error(RuntimeError("password=hunter2hunter2 in the message"), {"password": "hunter2hunter2"})

        archive = Path(logger.archive_path).read_text(encoding="utf-8")
        self.assertNotIn("hunter2", archive)
        self.assertIn("| [REDACTION FAILED] |", archive)
        self.assertTrue(any(entry.startswith("redactor:") for entry in reported), reported)

    def test_b5_new_folder_and_files_are_private(self) -> None:
        log_dir, logger = self.logger()
        logger.info("one line for the archive and the summary")

        self.assertEqual(mode_of(log_dir), 0o700)
        self.assertEqual(mode_of(logger.archive_path), 0o600)
        self.assertEqual(mode_of(logger.summary_path), 0o600)

    def test_a3_json_line_names_the_trace_once(self) -> None:
        _, logger = self.logger(format="jsonl", env=test_env(cmon_trace="TRACE_ONCE"))
        logger.info("one json line")

        record = json.loads(Path(logger.archive_path).read_text(encoding="utf-8").split("\n")[0])
        self.assertEqual(record["cmon_trace"], "TRACE_ONCE")
        self.assertNotIn("traceId", record)

        old_json = parse_log_line(json.dumps({"ts": "2026-12-05T08:30:00.000Z", "level": "INFO", "msg": "old", "traceId": "TRACE_OLD"}))
        self.assertIsNone(old_json.trace_id, "an old traceId key is not read")
        self.assertIsNone(
            parse_log_line("2026-12-05 08:30:00 | INFO     | a:b:1 | tester | old time | cmon_trace=T"),
            "a line without milliseconds and offset is not read",
        )

    def test_a_message_framed_by_line_breaks_starts_its_line_with_its_first_word(self) -> None:
        _, logger = self.logger()
        logger.error("\nREFUSED by the gate.\n\nThe way out.\n")

        line = Path(logger.archive_path).read_text(encoding="utf-8").split("\n")[0]
        self.assertIn(" | REFUSED by the gate.\\n\\nThe way out. | ", line)


if __name__ == "__main__":
    unittest.main()
