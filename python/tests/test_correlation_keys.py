"""Tests for SRQ-CLG-009, SRQ-CLG-010, SRQ-CLG-011: correlation keys, async context, child_env."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import unittest
from pathlib import Path

from cmon_logging import (
    InvalidCorrelationValueError,
    correlation_keys_from_env,
    create_logger,
    with_context,
)

from .helpers import AT, MemoryStream, find_bash_family, make_dir, test_env


class TestCorrelationKeys(unittest.TestCase):
    def test_clg_009_four_correlation_keys_on_text_and_json_lines(self) -> None:
        d = make_dir(self)
        env = test_env(
            cmon_trace="TRACE_9",
            cmon_session="host:sess1",
            cmon_task="task-7",
            cmon_request="req-42",
        )
        logger = create_logger(
            name="corr",
            dir=d,
            now=lambda: AT,
            env=env,
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("all four keys")
        line = Path(logger.archive_path).read_text(encoding="utf-8").strip()
        self.assertTrue(
            line.endswith(
                "| cmon_trace=TRACE_9 | cmon_session=host:sess1 | cmon_task=task-7 | cmon_request=req-42"
            ),
            line,
        )

    def test_clg_009_unset_keys_are_written_nowhere(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="onlytrace",
            dir=d,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_ONLY"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("no extra keys")
        line = Path(logger.archive_path).read_text(encoding="utf-8").strip()
        self.assertTrue(line.endswith("| cmon_trace=TRACE_ONLY"), line)
        self.assertNotIn("cmon_session", line)
        self.assertNotIn("cmon_task", line)
        self.assertNotIn("cmon_request", line)

    def test_clg_009_json_line_carries_every_set_key_as_top_level_field(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="jcorr",
            log_dir=d,
            format="jsonl",
            now=lambda: AT,
            env=test_env(
                cmon_trace="TRACE_J",
                cmon_session="hmg70:s1",
                cmon_task="t-99",
            ),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        logger.info("json correlation")
        parsed = json.loads(Path(logger.archive_path).read_text(encoding="utf-8").strip())
        self.assertEqual(parsed["cmon_trace"], "TRACE_J")
        self.assertEqual(parsed["cmon_session"], "hmg70:s1")
        self.assertEqual(parsed["cmon_task"], "t-99")
        self.assertNotIn("cmon_request", parsed)

    def test_clg_010_context_adds_keys_across_await_and_inner_wins_key_by_key(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="ctx",
            dir=d,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_CTX"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        async def run() -> None:
            with with_context({"cmon_session": "host:outer", "cmon_task": "task-1"}):
                logger.info("outer before await")
                await asyncio.sleep(0.005)
                logger.info("outer after await")
                with with_context({"cmon_task": "task-2", "cmon_request": "req-9"}):
                    await asyncio.sleep(0.005)
                    logger.info("inner after await")
                logger.info("back to outer")
            logger.info("outside context")

        asyncio.run(run())

        lines = Path(logger.archive_path).read_text(encoding="utf-8").strip().splitlines()
        self.assertEqual(len(lines), 5)
        self.assertIn("cmon_session=host:outer | cmon_task=task-1", lines[0])
        self.assertIn("cmon_session=host:outer | cmon_task=task-1", lines[1])
        self.assertIn("cmon_session=host:outer | cmon_task=task-2 | cmon_request=req-9", lines[2])
        self.assertIn("cmon_session=host:outer | cmon_task=task-1", lines[3])
        self.assertNotIn("cmon_request", lines[3])
        self.assertNotIn("cmon_session", lines[4])
        self.assertNotIn("cmon_task", lines[4])

    def test_clg_010_callback_form_works_too(self) -> None:
        d = make_dir(self)
        logger = create_logger(
            name="cb",
            dir=d,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_CB"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        result = with_context(
            {"cmon_task": "task-cb"},
            lambda: (logger.info("inside callback"), 42)[1],
        )
        self.assertEqual(result, 42)
        line = Path(logger.archive_path).read_text(encoding="utf-8").strip()
        self.assertIn("cmon_task=task-cb", line)

    def test_clg_009_invalid_env_correlation_value_is_an_error_that_names_the_value(self) -> None:
        with self.assertRaises(InvalidCorrelationValueError) as caught:
            correlation_keys_from_env({"cmon_session": "no-colon", "cmon_task": "task-7"})

        error = caught.exception
        self.assertEqual([item.key for item in error.rejected], ["cmon_session"])
        self.assertEqual(error.rejected[0].value, "no-colon")
        self.assertEqual(error.accepted, {"cmon_task": "task-7"})
        self.assertEqual(
            str(error),
            "cmon_session has a value that is not a correlation value: 'no-colon' - "
            "the way out: set cmon_session to a value of the shape `<host>:<id>`",
        )

    def test_clg_009_invalid_env_correlation_value_is_named_once_and_the_run_goes_on(self) -> None:
        d = make_dir(self)
        stderr = MemoryStream(False)
        logger = create_logger(
            name="badcorr",
            dir=d,
            now=lambda: AT,
            env=test_env(
                cmon_trace="TRACE_BAD",
                cmon_session="no-colon",
                cmon_task="task-7",
            ),
            console_stream=stderr,
            color="never",
            auto_finalize=False,
        )
        self.addCleanup(logger.close)

        archive = Path(logger.archive_path).read_text(encoding="utf-8")
        rejections = [line for line in archive.splitlines() if "event=badcorr.log.correlation.rejected" in line]
        self.assertEqual(len(rejections), 1, archive)
        self.assertIn("| WARN     |", rejections[0])
        self.assertIn("key=cmon_session", rejections[0])
        self.assertIn("value=no-colon", rejections[0])
        self.assertIn(
            "WARN: cmon_session has a value that is not a correlation value: 'no-colon' - "
            "the way out: set cmon_session to a value of the shape `<host>:<id>`",
            stderr.output(),
        )

        # The run goes on: the key that validates stays in the correlation, the one that does not is not written.
        logger.info("after the rejection")
        lines = Path(logger.archive_path).read_text(encoding="utf-8").strip().splitlines()
        info = [line for line in lines if "after the rejection" in line]
        self.assertEqual(len(info), 1, archive)
        self.assertIn("cmon_task=task-7", info[0])
        self.assertNotIn("cmon_session=", info[0])

    def test_clg_011_child_env_passes_all_set_keys_to_bash_child(self) -> None:
        parent_dir = make_dir(self)
        parent = create_logger(
            name="parent",
            dir=parent_dir,
            now=lambda: AT,
            env=test_env(cmon_trace="TRACE_P11"),
            console=False,
            auto_finalize=False,
        )
        self.addCleanup(parent.close)

        script_dir = make_dir(self)
        script = Path(script_dir, "child_corr.sh")
        script.write_text(
            "\n".join(
                [
                    "#!/usr/bin/env bash",
                    "set -euo pipefail",
                    f'source "{find_bash_family()}"',
                    'init_clog "child_corr"',
                    'clog_info "from bash child with keys"',
                    "",
                ]
            ),
            encoding="utf-8",
        )

        with with_context(
            {"cmon_session": "host:s11", "cmon_task": "task-11", "cmon_request": "req-11"}
        ):
            child_env = parent.child_env()
            self.assertEqual(child_env["cmon_trace"], "TRACE_P11")
            self.assertEqual(child_env["cmon_session"], "host:s11")
            self.assertEqual(child_env["cmon_task"], "task-11")
            self.assertEqual(child_env["cmon_request"], "req-11")

            res = subprocess.run(
                ["bash", str(script)],
                env={**os.environ, **child_env, "USER": "tester"},
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr)

        archive = Path(parent.archive_path).read_text(encoding="utf-8")
        bash_lines = [l for l in archive.splitlines() if "from bash child with keys" in l]
        self.assertEqual(len(bash_lines), 1)
        self.assertTrue(
            bash_lines[0].endswith(
                "| cmon_trace=TRACE_P11 | cmon_session=host:s11 | cmon_task=task-11 | cmon_request=req-11"
            ),
            bash_lines[0],
        )


if __name__ == "__main__":
    unittest.main()
