"""Tests for SRQ-CLG-012: W3C traceparent and baggage HTTP header helpers."""

from __future__ import annotations

import unittest
from pathlib import Path

from cmon_logging import (
    context_from_headers,
    create_logger,
    hex_to_trace,
    new_trace_id,
    outgoing_headers,
    trace_to_hex,
    with_context,
    with_request_context,
)

from .helpers import AT, make_dir, test_env


class TestW3cHeaders(unittest.TestCase):
    def test_clg_012_trace_round_trips_through_traceparent(self) -> None:
        ulid = new_trace_id(AT)
        hex_id = trace_to_hex(ulid)
        self.assertIsNotNone(hex_id)
        assert hex_id is not None
        self.assertEqual(len(hex_id), 32)
        self.assertEqual(hex_to_trace(hex_id), ulid)

        with with_context({"cmon_trace": ulid}):
            headers = outgoing_headers()

        self.assertIn("traceparent", headers)
        self.assertRegex(headers["traceparent"], rf"^00-{hex_id}-[0-9a-f]{{16}}-01$")
        parsed = context_from_headers(headers)
        self.assertEqual(parsed.get("cmon_trace"), ulid)

    def test_clg_012_other_keys_travel_in_baggage_percent_encoded(self) -> None:
        ulid = new_trace_id(AT)
        with with_context(
            {
                "cmon_trace": ulid,
                "cmon_session": "host:abc/1",
                "cmon_task": "task-42",
                "cmon_request": "req-7",
            }
        ):
            headers = outgoing_headers()

        self.assertIn("baggage", headers)
        self.assertIn("cmon_session=host%3Aabc%2F1", headers["baggage"])
        parsed = context_from_headers(headers)
        self.assertEqual(parsed["cmon_trace"], ulid)
        self.assertEqual(parsed["cmon_session"], "host:abc/1")
        self.assertEqual(parsed["cmon_task"], "task-42")
        self.assertEqual(parsed["cmon_request"], "req-7")

    def test_clg_012_missing_or_malformed_headers_give_no_key_and_no_exception(self) -> None:
        self.assertEqual(context_from_headers({}), {})
        self.assertEqual(
            context_from_headers(
                {
                    "traceparent": "00-00000000000000000000000000000000-0123456789abcdef-01",
                    "baggage": "cmon_session=bad%ZZ,cmon_task=ok|bad,broken",
                }
            ),
            {},
        )
        self.assertEqual(
            context_from_headers({"Traceparent": "not-a-traceparent"}),
            {},
        )
        # Non-ULID trace produces no traceparent header.
        self.assertEqual(outgoing_headers(trace="NOT_A_ULID"), {})

    def test_clg_012_lines_of_served_request_carry_caller_trace(self) -> None:
        caller_trace = new_trace_id(AT)
        with with_context({"cmon_trace": caller_trace, "cmon_session": "edge:s9"}):
            headers = outgoing_headers()

        d = make_dir(self)
        server_log = create_logger(
            name="server",
            dir=d,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(server_log.close)

        with with_request_context(headers):
            server_log.info("serving caller request")

        line = Path(server_log.archive_path).read_text(encoding="utf-8").strip()
        self.assertTrue(
            line.endswith(f"| cmon_trace={caller_trace} | cmon_session=edge:s9"),
            line,
        )


if __name__ == "__main__":
    unittest.main()
