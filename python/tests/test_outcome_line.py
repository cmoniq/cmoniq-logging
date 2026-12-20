"""The outcome line: one line per piece of work, with every field the program named at the start.

A field the program never gave is written as `missing` and makes the line a WARN; work that
leaves its `with` block without an outcome ends as `failed`.
"""

from __future__ import annotations

import unittest
from datetime import datetime, timedelta
from typing import Any

from cmon_logging import MISSING_FIELD, LogEvent, create_logger

from .helpers import AT, test_env

FIELDS = ("path", "switched", "bytes_in", "bytes_out", "cuts", "cut_ids", "status")


class _MemorySink:
    name = "memory"
    min_level = "TRACE"

    def __init__(self) -> None:
        self.events: list[LogEvent] = []

    def write(self, event: LogEvent) -> None:
        self.events.append(event)

    def flush(self) -> None:
        pass

    def close(self) -> None:
        pass


def _gateway_logger() -> tuple[Any, _MemorySink]:
    sink = _MemorySink()
    ticks = iter(range(1, 10_000))

    def clock() -> datetime:
        return AT + timedelta(milliseconds=40 * next(ticks))

    logger = create_logger(name="gateway", env=test_env(), console=False, file=False, auto_finalize=False, now=clock, sinks=[sink])
    return logger, sink


class OutcomeLineTest(unittest.TestCase):
    def test_clg_017_one_line_with_event_every_field_and_duration(self) -> None:
        logger, sink = _gateway_logger()
        line = logger.outcome_line("call", FIELDS)
        line.set(path="/v1/messages", switched=True, bytes_in=1200)
        line.set(bytes_out=900, cuts=2, cut_ids="a1,b2", status=200)
        line.end("answered")

        self.assertEqual(len(sink.events), 1)
        event = sink.events[0]
        self.assertEqual(event.level, "INFO")
        self.assertEqual(event.event, "gateway.call.answered")
        self.assertEqual(event.message, "call answered")
        fields = dict(event.fields or {})
        self.assertEqual(fields.pop("duration_ms"), 40)
        self.assertEqual(fields, {"path": "/v1/messages", "switched": True, "bytes_in": 1200, "bytes_out": 900, "cuts": 2, "cut_ids": "a1,b2", "status": 200})

    def test_clg_017_a_field_never_given_is_missing_and_the_line_is_a_warn(self) -> None:
        logger, sink = _gateway_logger()
        line = logger.outcome_line("call", FIELDS)
        line.set(path="/v1/messages", switched=False, bytes_in=10, cuts=0, cut_ids=None)
        line.end("refused", message="REFUSED: the body is too large")

        event = sink.events[0]
        self.assertEqual(event.level, "WARN")
        self.assertEqual(event.fields["bytes_out"], MISSING_FIELD)
        self.assertEqual(event.fields["status"], MISSING_FIELD)
        self.assertIsNone(event.fields["cut_ids"])
        self.assertEqual(event.message, "REFUSED: the body is too large (fields not given: bytes_out, status)")

    def test_clg_017_an_error_stays_an_error_when_a_field_is_missing_and_carries_its_error(self) -> None:
        logger, sink = _gateway_logger()
        line = logger.outcome_line("call", FIELDS)
        line.set(path="/v1/messages", switched=False, bytes_in=10)
        line.end("failed", level="ERROR", err=RuntimeError("upstream timed out"))

        event = sink.events[0]
        self.assertEqual(event.level, "ERROR")
        self.assertEqual(event.event, "gateway.call.failed")
        self.assertEqual(event.fields["bytes_out"], MISSING_FIELD)
        self.assertIsNotNone(event.error)
        self.assertEqual(event.error.message, "upstream timed out")

    def test_clg_018_a_block_left_without_an_outcome_ends_as_failed(self) -> None:
        logger, sink = _gateway_logger()
        with logger.outcome_line("call", ("path",)) as line:
            line.set(path="/v1/messages")
        self.assertEqual([(e.level, e.event, e.message) for e in sink.events], [("ERROR", "gateway.call.failed", "call ended without an outcome")])

    def test_clg_018_an_exception_ends_the_work_as_failed_with_its_error(self) -> None:
        logger, sink = _gateway_logger()
        with self.assertRaises(ConnectionError):
            with logger.outcome_line("call", ("path",)) as line:
                line.set(path="/v1/messages")
                raise ConnectionError("the next hop is down")
        event = sink.events[0]
        self.assertEqual((event.level, event.event), ("ERROR", "gateway.call.failed"))
        self.assertEqual(event.error.message, "the next hop is down")

    def test_a_second_end_writes_a_warn_and_keeps_the_first_line(self) -> None:
        logger, sink = _gateway_logger()
        line = logger.outcome_line("call", ("path",))
        line.set(path="/v1/messages")
        line.end("answered")
        line.end("refused")
        self.assertEqual([(e.level, e.event) for e in sink.events], [("INFO", "gateway.call.answered"), ("WARN", "gateway.call.ended_twice")])


if __name__ == "__main__":
    unittest.main()
