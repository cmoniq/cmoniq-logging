"""The cap of the size of the archive directory of one program (TST-CLG-021)."""

from __future__ import annotations

import os
import unittest
from datetime import timedelta
from pathlib import Path

from cmon_logging import (
    cleanup_old_archives,
    create_logger,
    DEFAULT_MAX_ARCHIVE_BYTES,
    DEFAULT_MAX_ARCHIVE_FILES,
    resolve_max_archive_bytes,
    resolve_max_archive_files,
)

from .helpers import AT, make_dir, test_env

# The day of the clock of the family, so that the ages of the archives are known.
DAY = 24 * 60 * 60 * 1000


def write_archive(directory: Path, name: str, size: int, age_days: int = 0) -> Path:
    """Write an archive of a known size and age, so that the cap has something to weigh."""
    path = Path(directory, name)
    path.write_text("x" * size, encoding="utf-8")
    when = (AT - timedelta(days=age_days)).timestamp()
    os.utime(path, (when, when))
    return path


def archive_bytes(directory: Path) -> int:
    """The bytes of the archives that are left in the directory; the summary does not count."""
    total = 0
    for path in directory.iterdir():
        if path.suffix not in (".log", ".jsonl"):
            continue
        if path.name.endswith(("_csummary.log", "_csummary.1.log")):
            continue
        total += path.stat().st_size
    return total


class ArchiveCapTest(unittest.TestCase):
    def test_defaults_and_cap_evicts_oldest_archives_first_regardless_of_outcome(self) -> None:
        self.assertEqual(DEFAULT_MAX_ARCHIVE_BYTES, 1024 * 1024 * 1024, "default byte cap is 1 GiB")
        self.assertEqual(DEFAULT_MAX_ARCHIVE_FILES, 100_000, "default file-count cap is 100000")

        directory = Path(make_dir(self))
        write_archive(directory, "20260101_000000_000_fail_ERROR.log", 2000, 3)
        write_archive(directory, "20260102_000000_000_warn_WARN.log", 2000, 2)
        write_archive(directory, "20260103_000000_000_plain.log", 2000, 1)

        cleanup_old_archives(str(directory), AT, 30, 0, 150, 2500)

        self.assertFalse(
            Path(directory, "20260101_000000_000_fail_ERROR.log").exists(), "the oldest ERROR archive goes first"
        )
        self.assertFalse(
            Path(directory, "20260102_000000_000_warn_WARN.log").exists(), "the older WARN archive goes second"
        )
        self.assertTrue(
            Path(directory, "20260103_000000_000_plain.log").exists(), "the newest ordinary archive stays"
        )
        self.assertLessEqual(archive_bytes(directory), 2500, "the directory fits the cap")

    def test_3000_error_archives_from_one_day_do_not_remove_newer_ordinary_archive(self) -> None:
        directory = Path(make_dir(self))
        for i in range(3000):
            write_archive(directory, f"20260101_000000_{i:04d}_fail_ERROR.log", 64, 5)
        write_archive(directory, "20260102_000000_000_plain.log", 64, 1)

        cleanup_old_archives(str(directory), AT, 30, 0, 150)
        self.assertTrue(Path(directory, "20260102_000000_000_plain.log").exists())
        self.assertEqual(len([p for p in directory.iterdir() if p.suffix == ".log"]), 3001)

        cleanup_old_archives(str(directory), AT, 30, 0, 150, DEFAULT_MAX_ARCHIVE_BYTES, None, 2000)
        self.assertTrue(Path(directory, "20260102_000000_000_plain.log").exists())
        self.assertEqual(len([p for p in directory.iterdir() if p.suffix == ".log"]), 2000)

    def test_oldest_archive_goes_first_and_same_age_goes_by_name(self) -> None:
        directory = Path(make_dir(self))
        write_archive(directory, "20260101_000000_000_old.log", 1000, 5)
        write_archive(directory, "20260102_000000_000_new.log", 1000, 1)

        cleanup_old_archives(str(directory), AT, 30, 0, 150, 1500)

        self.assertFalse(
            Path(directory, "20260101_000000_000_old.log").exists(), "the older archive goes first"
        )
        self.assertTrue(
            Path(directory, "20260102_000000_000_new.log").exists(), "the newer archive stays"
        )

        same_age = Path(make_dir(self))
        write_archive(same_age, "20260101_000000_000_aaa_ERROR.log", 1000, 2)
        write_archive(same_age, "20260101_000000_000_bbb.log", 1000, 2)

        cleanup_old_archives(str(same_age), AT, 30, 0, 150, 1500)

        self.assertFalse(
            Path(same_age, "20260101_000000_000_aaa_ERROR.log").exists(), "the first name goes first regardless of outcome"
        )
        self.assertTrue(
            Path(same_age, "20260101_000000_000_bbb.log").exists(), "the second name stays"
        )

    def test_summary_and_session_archive_survive_age_and_cap(self) -> None:
        directory = Path(make_dir(self))
        write_archive(directory, "demo_csummary.log", 5000, 45)
        write_archive(directory, "session_host__abc.log", 5000, 45)
        write_archive(directory, "20260101_000000_000_expired.log", 500, 45)
        write_archive(directory, "20260101_000000_000_plain.log", 1000, 1)

        cleanup_old_archives(str(directory), AT, 30, 0, 150, 1000, "session_host__abc.log")

        self.assertTrue(Path(directory, "demo_csummary.log").exists(), "the summary is never deleted")
        self.assertTrue(
            Path(directory, "session_host__abc.log").exists(),
            "the archive of the running session survives both age deletion and cap",
        )
        self.assertFalse(
            Path(directory, "20260101_000000_000_expired.log").exists(), "another expired archive goes by age"
        )
        self.assertFalse(
            Path(directory, "20260101_000000_000_plain.log").exists(), "the other archive goes by cap"
        )

    def test_a_cap_beyond_the_safe_count_falls_back_to_the_default(self) -> None:
        self.assertEqual(
            resolve_max_archive_bytes({"CMON_MAX_ARCHIVE_BYTES": "9007199254740991"}),
            9007199254740991,
            "the largest count the family holds exactly is a cap",
        )
        self.assertEqual(
            resolve_max_archive_bytes({"CMON_MAX_ARCHIVE_BYTES": "9007199254740992"}),
            DEFAULT_MAX_ARCHIVE_BYTES,
            "a count beyond it falls back to the default, as the typescript family does",
        )
        self.assertEqual(
            resolve_max_archive_files({"CMON_MAX_ARCHIVE_FILES": "9007199254740992"}),
            DEFAULT_MAX_ARCHIVE_FILES,
            "a count beyond it falls back to the default, as the typescript family does",
        )

    def test_cap_of_zero_disables_the_eviction(self) -> None:
        directory = Path(make_dir(self))
        write_archive(directory, "20260101_000000_000_plain.log", 5000, 1)

        cleanup_old_archives(str(directory), AT, 30, 0, 150, 0)

        self.assertTrue(
            Path(directory, "20260101_000000_000_plain.log").exists(), "the archive stays"
        )

    def test_cap_comes_from_the_environment_and_a_broken_value_falls_back(self) -> None:
        self.assertEqual(resolve_max_archive_bytes({}), DEFAULT_MAX_ARCHIVE_BYTES, "no value means the default")
        self.assertEqual(
            resolve_max_archive_bytes({"CMON_MAX_ARCHIVE_BYTES": "4096"}), 4096, "the environment sets the cap"
        )
        self.assertEqual(
            resolve_max_archive_bytes({"CMON_MAX_ARCHIVE_BYTES": "0"}), 0, "zero disables the cap"
        )
        self.assertEqual(
            resolve_max_archive_bytes({"CMON_MAX_ARCHIVE_BYTES": "not a number"}),
            DEFAULT_MAX_ARCHIVE_BYTES,
            "a value that is no number falls back to the default",
        )
        self.assertEqual(
            resolve_max_archive_bytes({"CMON_MAX_ARCHIVE_BYTES": "-1"}),
            DEFAULT_MAX_ARCHIVE_BYTES,
            "a negative value falls back to the default",
        )
        self.assertEqual(
            resolve_max_archive_bytes({"CMON_MAX_ARCHIVE_BYTES": "4096"}, 8192),
            8192,
            "the option of the logger wins over the environment",
        )

    def test_logger_takes_the_cap_from_the_environment_and_from_its_own_option(self) -> None:
        from_env = Path(make_dir(self))
        env_clog = Path(from_env, "_clog")
        env_clog.mkdir(parents=True, exist_ok=True)
        write_archive(env_clog, "20260101_000000_000_old.log", 4000, 1)

        env_logger = create_logger(
            name="demo",
            dir=str(from_env),
            now=lambda: AT,
            env=test_env(CMON_MAX_ARCHIVE_BYTES="1000"),
            console=False,
            auto_finalize=False,
        )
        env_logger.close()

        self.assertFalse(
            Path(env_clog, "20260101_000000_000_old.log").exists(), "the archive over the cap is evicted"
        )

        from_option = Path(make_dir(self))
        option_clog = Path(from_option, "_clog")
        option_clog.mkdir(parents=True, exist_ok=True)
        write_archive(option_clog, "20260101_000000_000_old.log", 4000, 1)

        option_logger = create_logger(
            name="demo",
            dir=str(from_option),
            now=lambda: AT,
            env=test_env(CMON_MAX_ARCHIVE_BYTES="1000"),
            max_archive_bytes=100000,
            console=False,
            auto_finalize=False,
        )
        option_logger.close()

        self.assertTrue(
            Path(option_clog, "20260101_000000_000_old.log").exists(), "the option of the logger wins"
        )

    def test_cap_and_age_retention_work_together(self) -> None:
        directory = Path(make_dir(self))
        write_archive(directory, "20260101_000000_000_old.log", 1000, 40)
        write_archive(directory, "20260101_000000_000_recent_WARN.log", 4000, 2)
        write_archive(directory, "20260102_000000_000_recent.log", 4000, 1)
        write_archive(directory, "20260101_000000_000_old_ERROR.log", 1000, 200)

        cleanup_old_archives(str(directory), AT, 30, 0, 150, 5000)

        self.assertFalse(
            Path(directory, "20260101_000000_000_old.log").exists(), "the old plain archive goes by its age"
        )
        self.assertFalse(
            Path(directory, "20260101_000000_000_old_ERROR.log").exists(), "the old ERROR archive goes by its age"
        )
        self.assertFalse(
            Path(directory, "20260101_000000_000_recent_WARN.log").exists(), "the older WARN archive goes by the cap"
        )
        self.assertTrue(
            Path(directory, "20260102_000000_000_recent.log").exists(), "the newer plain archive stays"
        )

    def test_file_count_cap_evicts_oldest_tiny_archives_regardless_of_outcome(self) -> None:
        directory = Path(make_dir(self))
        write_archive(directory, "demo_csummary.log", 200, 1)
        write_archive(directory, "session_host__live.log", 200, 1)
        write_archive(directory, "20260101_000000_000_fail_ERROR.log", 200, 4)
        write_archive(directory, "20260102_000000_000_warn_WARN.log", 200, 3)
        write_archive(directory, "20260103_000000_000_plain_1.log", 200, 2)
        write_archive(directory, "20260104_000000_000_plain_2.log", 200, 1)

        cleanup_old_archives(str(directory), AT, 30, 0, 150, 100000, "session_host__live.log", 3)

        self.assertTrue(Path(directory, "demo_csummary.log").exists())
        self.assertTrue(Path(directory, "session_host__live.log").exists())
        self.assertFalse(Path(directory, "20260101_000000_000_fail_ERROR.log").exists())
        self.assertFalse(Path(directory, "20260102_000000_000_warn_WARN.log").exists())
        self.assertTrue(Path(directory, "20260103_000000_000_plain_1.log").exists())
        self.assertTrue(Path(directory, "20260104_000000_000_plain_2.log").exists())
        self.assertEqual(resolve_max_archive_files({}), DEFAULT_MAX_ARCHIVE_FILES)
        self.assertEqual(resolve_max_archive_files({"CMON_MAX_ARCHIVE_FILES": "500"}), 500)
        self.assertEqual(resolve_max_archive_files({"CMON_MAX_ARCHIVE_FILES": "0"}), 0)
        self.assertEqual(resolve_max_archive_files({"CMON_MAX_ARCHIVE_FILES": "bad"}), DEFAULT_MAX_ARCHIVE_FILES)
        self.assertEqual(resolve_max_archive_files({"CMON_MAX_ARCHIVE_FILES": "500"}, 250), 250)


if __name__ == "__main__":
    unittest.main()
