"""SRQ-CLG-016: the end line of a run names the build the program loaded.

The identity of a build is read once, from the file the build path writes next to the built
code, so that a build that is replaced while the program runs does not change what the run
reports. A build without that file is unknown, and the run says so.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path

from cmon_logging.build_identity import BUILD_IDENTITY_FILE, loaded_build_identity, UNKNOWN_BUILD_IDENTITY

from .helpers import make_dir, pythonpath_env, test_env

# The identity of a build that was stamped by the build path.
FIRST_BUILD = "b01a25e9203674de"

# The identity of the build that replaced the first one on the disk.
SECOND_BUILD = "c4f0a1d27b3e9f52"


def stamp_of(identity: str) -> str:
    """The stamp of a build, as the build path writes it."""
    return json.dumps({"identity": identity, "builtAt": "2026-12-18T10:00:00.000Z"}, indent=2) + "\n"


def probe_in(dir: Path, body: str = "") -> Path:
    """A program that logs one line and ends its run, so that the archive holds an end line."""
    script = dir / "probe.py"
    script.write_text(
        "\n".join(
            [
                "import sys",
                "from cmon_logging import create_logger",
                "logger = create_logger(name='demo', dir=sys.argv[1])",
                "logger.info('the work')",
                body,
                "logger.close(0)",
                "",
            ]
        ),
        encoding="utf-8",
    )
    return script


def end_line_in(dir: Path) -> str:
    """The end line of the only archive of a folder."""
    archives = [p for p in dir.rglob("*.log") if not p.name.endswith("_csummary.log")]
    assert len(archives) == 1, f"the run left {len(archives)} archives in {dir}"
    lines = archives[0].read_text(encoding="utf-8").strip().split("\n")
    return next(line for line in lines if "run.finished" in line)


def run_probe(script: Path, log_dir: Path) -> str:
    """Run a program and answer with the end line of its archive."""
    result = subprocess.run(
        [sys.executable, str(script), str(log_dir)],
        env=pythonpath_env(test_env()),
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, f"the program failed: {result.stderr}"
    return end_line_in(log_dir)


class BuildIdentityTest(unittest.TestCase):
    def test_clg_016_end_line_names_the_build_the_program_loaded(self) -> None:
        dir = Path(make_dir(self))
        (dir / BUILD_IDENTITY_FILE).write_text(stamp_of(FIRST_BUILD), encoding="utf-8")
        script = probe_in(dir)

        end = run_probe(script, dir / "logs")

        assert re.search(rf"build_id={FIRST_BUILD}\b", end), end

    def test_clg_016_a_program_of_a_build_without_an_identity_reports_it_as_unknown(self) -> None:
        dir = Path(make_dir(self))
        script = probe_in(dir)

        end = run_probe(script, dir / "logs")

        assert re.search(rf"build_id={UNKNOWN_BUILD_IDENTITY}\b", end), end

    def test_clg_016_the_identity_is_read_once_so_a_replaced_build_does_not_change_the_run(self) -> None:
        dir = Path(make_dir(self))
        stamp = dir / BUILD_IDENTITY_FILE
        stamp.write_text(stamp_of(FIRST_BUILD), encoding="utf-8")
        # The build is replaced while the run is alive: the run reports the build it loaded.
        script = probe_in(
            dir,
            f"with open({str(stamp)!r}, 'w') as handle: handle.write({stamp_of(SECOND_BUILD)!r})",
        )

        first = run_probe(script, dir / "logs1")
        assert re.search(rf"build_id={FIRST_BUILD}\b", first), first
        assert not re.search(rf"build_id={SECOND_BUILD}\b", first), first

        # A run that starts after the replacement reports the build that stands on the disk.
        second = run_probe(script, dir / "logs2")
        assert re.search(rf"build_id={SECOND_BUILD}\b", second), second

    def test_clg_016_the_identity_of_the_build_is_redacted_like_every_other_value(self) -> None:
        dir = Path(make_dir(self))
        (dir / BUILD_IDENTITY_FILE).write_text(stamp_of("ghp_AAAAAAAAAAAAAAAAAAAA"), encoding="utf-8")
        script = probe_in(dir)

        end = run_probe(script, dir / "logs")

        assert "build_id=[REDACTED]" in end, end
        assert "ghp_" not in end, "the secret of the stamp does not reach the archive"

    def test_clg_016_the_identity_is_read_from_the_file_next_to_the_built_code(self) -> None:
        dir = Path(make_dir(self))
        script = dir / "probe.py"
        script.write_text("# the built code\n", encoding="utf-8")
        (dir / BUILD_IDENTITY_FILE).write_text(stamp_of(FIRST_BUILD), encoding="utf-8")

        assert loaded_build_identity(str(script)) == FIRST_BUILD

    def test_clg_016_a_build_whose_stamp_cannot_be_read_is_unknown(self) -> None:
        dir = Path(make_dir(self))
        script = dir / "probe.py"
        script.write_text("# the built code\n", encoding="utf-8")

        assert loaded_build_identity(str(script)) == UNKNOWN_BUILD_IDENTITY, "no stamp at all"

        (dir / BUILD_IDENTITY_FILE).write_text("not json at all", encoding="utf-8")
        assert loaded_build_identity(str(script)) == UNKNOWN_BUILD_IDENTITY, "a stamp that is not json"

        (dir / BUILD_IDENTITY_FILE).write_text(json.dumps({"builtAt": "2026-12-18T10:00:00.000Z"}), encoding="utf-8")
        assert loaded_build_identity(str(script)) == UNKNOWN_BUILD_IDENTITY, "a stamp without an identity"

        (dir / BUILD_IDENTITY_FILE).write_text(json.dumps({"identity": "a b|c"}), encoding="utf-8")
        assert loaded_build_identity(str(script)) == UNKNOWN_BUILD_IDENTITY, "an identity that could forge a line"


if __name__ == "__main__":
    unittest.main()
