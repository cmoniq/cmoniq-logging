"""Tests for whole-word secret redaction and pipe column escaping."""

from __future__ import annotations

import unittest
from pathlib import Path

from cmon_logging import create_logger, is_sensitive_key

from .helpers import AT, make_dir


class TestRedactionAndColumns(unittest.TestCase):
    def test_redaction_matches_whole_words_so_counts_and_names_survive(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="words",
            dir=d,
            now=lambda: AT,
            env={"USER": "tester", "cmon_trace": "TRACE_WORDS"},
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info(
            "the call ended",
            {
                "promptTokens": 1200,
                "completionTokens": 300,
                "maxTokensPerAudit": 16000,
                "passed": 4,
                "bypass": "none",
                "author": "simon",
                "token": "value-1",
                "accessToken": "value-2",
                "api_key": "value-3",
                "x-api-key": "value-4",
                "APIKey": "value-5",
                "passwordHash": "value-6",
                "client_secret": "value-7",
                "Authorization": "value-8",
                "privateKey": "value-9",
                "credentials": "value-10",
                "db_pass": "value-11",
                "cookie": "value-12",
                "email": "value-13",
                "userPhone": "value-14",
                "iban": "value-15",
                "postalAddress": "value-16",
            },
        )

        line = Path(logger.archive_path).read_text(encoding="utf-8")
        for kept in (
            "promptTokens=1200",
            "completionTokens=300",
            "maxTokensPerAudit=16000",
            "passed=4",
            "bypass=none",
            "author=simon",
        ):
            self.assertIn(kept, line, f"{kept} should survive redaction: {line}")
        self.assertNotRegex(line, r"value-\d+")

    def test_key_check_splits_camel_abbreviations_snake_and_kebab(self) -> None:
        for key in (
            "XApiKey",
            "x-api-key",
            "AWS_ACCESS_KEY_ID",
            "refreshToken",
            "sessionCookie",
            "tokenCount",
        ):
            self.assertTrue(is_sensitive_key(key), key)
        # A key that names personal data is masked as well, so the three languages hide the same field.
        for key in (
            "email",
            "userEmail",
            "phone",
            "phoneNumber",
            "iban",
            "postalAddress",
            "homeAddress",
        ):
            self.assertTrue(is_sensitive_key(key), key)
        for key in ("tokens", "input_tokens", "keyboard", "passage", "authors", "monkey"):
            self.assertFalse(is_sensitive_key(key), key)

    def test_pipe_in_message_field_or_user_cannot_add_column(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="pipes",
            dir=d,
            now=lambda: AT,
            user="a|b",
            env={"USER": "tester", "cmon_trace": "TRACE_PIPES"},
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.error("left | right", {"choice": "x | y"})
        line = Path(logger.archive_path).read_text(encoding="utf-8").strip()
        # time | level | caller | user | message | fields | trace
        self.assertEqual(len(line.split(" | ")), 7, line)
        self.assertRegex(line, r"left \\\| right")
        self.assertRegex(line, r"cmon_trace=TRACE_PIPES$")


if __name__ == "__main__":
    unittest.main()
