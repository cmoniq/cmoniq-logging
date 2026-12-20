"""SRQ-CLG-006: the formatting of a line names a failure instead of swallowing it."""

from __future__ import annotations

import json
import unittest

from cmon_logging import (
    CallerInfo,
    LogEvent,
    format_archive_stamp,
    format_console_line,
    format_file_line,
    format_json_line,
    format_time,
    should_use_color,
)

from .helpers import AT


def make_event(fields: dict[str, object] | None = None) -> LogEvent:
    """An event with the fields a test needs."""
    return LogEvent(
        timestamp=AT,
        level="WARN",
        message="the work broke",
        caller=CallerInfo(module="demo", func="main", line=12),
        user="tester",
        program="demo",
        pid=4711,
        trace_id="01JABCDEF0123456789ABCDEF",
        fields=fields,
    )


class BrokenStream:
    """A stream whose question about the terminal fails."""

    def isatty(self) -> bool:
        raise OSError(9, "Bad file descriptor")


class FormatFailureTest(unittest.TestCase):
    def test_clg_006_a_field_value_that_json_cannot_write_is_named(self) -> None:
        """A value that JSON cannot write takes the placeholder, and the failure is named."""
        with self.assertWarns(RuntimeWarning) as caught:
            line = format_file_line(make_event({"tags": {"a", "b"}}))
        self.assertIn("[Unserializable]", line)
        self.assertIn("TypeError", str(caught.warning))
        self.assertIn("set", str(caught.warning))
        self.assertIn("the way out", str(caught.warning))

    def test_clg_006_the_json_line_of_a_field_that_json_cannot_write_is_named(self) -> None:
        """The JSON line keeps its shape, and the failure is named."""
        with self.assertWarns(RuntimeWarning) as caught:
            line = format_json_line(make_event({"tags": {"a", "b"}}))
        record = json.loads(line)
        self.assertEqual(record["fields"], "[Unserializable]")
        self.assertIn("TypeError", str(caught.warning))
        self.assertIn("the way out", str(caught.warning))

    def test_clg_006_a_stream_that_cannot_be_asked_is_named(self) -> None:
        """A stream that cannot be asked is written without color, and the failure is named."""
        with self.assertWarns(RuntimeWarning) as caught:
            self.assertFalse(should_use_color("auto", BrokenStream(), {}))
        self.assertIn("OSError", str(caught.warning))
        self.assertIn("the way out", str(caught.warning))


class FormatValueTest(unittest.TestCase):
    def test_clg_006_the_time_of_a_line_keeps_its_shape(self) -> None:
        """The time of a line keeps the milliseconds and the offset of the zone."""
        self.assertRegex(format_time(AT), r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$")

    def test_clg_006_the_stamp_of_an_archive_keeps_its_milliseconds(self) -> None:
        """The stamp of an archive keeps the milliseconds of the second."""
        self.assertEqual(format_archive_stamp(AT), "20261205_083000_000")

    def test_clg_006_the_console_line_carries_the_verdict_of_the_level(self) -> None:
        """The console line of a level carries the verdict of that level, and no other."""
        self.assertEqual(format_console_line("WARN", "the work broke", False), "WARN: the work broke")
        self.assertEqual(format_console_line("ERROR", "the work broke", False), "ERR: the work broke")
        self.assertEqual(format_console_line("INFO", "the work broke", False), "the work broke")


if __name__ == "__main__":
    unittest.main()
