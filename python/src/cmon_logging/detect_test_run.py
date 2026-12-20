"""Recognises a test run, so that its logs stay out of the log folder of the machine (SRQ-CLG-019).

A run is a test run when a test file is on the call stack of the logger, or is an argument of its
process or of one of its parent processes. The name alone tells a test file: the convention of the
general-development domain reserves it for files that hold tests. The runners' own marks
(PYTEST_CURRENT_TEST) are not used: unittest sets none, and a test that builds the environment of
its child by hand drops them, while the parent processes stay.

A process that cannot be read ends the walk with a warning that names the cause: a permission or a
failing disk is a failure of the scan, not a chain that holds no test file.
"""

from __future__ import annotations

import os
import re
import traceback
import warnings

#: The stem of a test file begins with `test` and a separator, or ends with a separator and `test`.
_TEST_FILE_STEM = re.compile(r"^test[._-].|.[._-]test$")


def is_test_file_name(path: str) -> bool:
    """Whether a path names a test file: its name without its last extension begins or ends with the word test."""
    name = os.path.basename(path)
    dot = name.rfind(".")
    stem = name[:dot] if dot > 0 else name
    return bool(_TEST_FILE_STEM.search(stem))


def find_test_file(stack_files: list[str] | None = None, pid: int | None = None) -> str | None:
    """The first test file on the call stack, or among the arguments of the process `pid` and its parents.

    Without `/proc` (not Linux) only the stack is read.
    """
    files = stack_files if stack_files is not None else [frame.filename for frame in traceback.extract_stack()]
    for file in files:
        if is_test_file_name(file):
            return file
    return _find_test_file_in_process_chain(os.getpid() if pid is None else pid)


def _find_test_file_in_process_chain(pid: int) -> str | None:
    """Walks from `pid` up to the first process: an argument counts only when it is an existing file with a test name.

    A process that is gone ends the walk without a word: the chain of a live program ends there
    anyway. A process that cannot be read for another reason (the permission of another user, a
    failing disk) is a failure of the scan: it is reported with its cause, so that it is not
    mistaken for a chain that holds no test file.
    """
    current = pid
    while current > 1:
        try:
            with open(f"/proc/{current}/cmdline", "rb") as handle:
                arguments = handle.read().decode("utf-8", "replace").split("\0")
            with open(f"/proc/{current}/stat", encoding="utf-8", errors="replace") as handle:
                stat = handle.read()
        except FileNotFoundError:
            # The process is gone, or there is no /proc at all: the chain ends here, which is no failure.
            return None
        except OSError as err:
            # The logger of the program does not exist yet here, and a logger of its own would recurse
            # into this scan: the warning is the channel that names the failure without a line of its own.
            warnings.warn(
                f"the process {current} of the test-run detection could not be read: {type(err).__name__}: {err}",
                RuntimeWarning,
                stacklevel=2,
            )
            return None
        for argument in arguments:
            if not argument or not is_test_file_name(argument):
                continue
            path = argument if os.path.isabs(argument) else os.path.join(f"/proc/{current}/cwd", argument)
            if os.path.isfile(path):
                return argument
        # The name of the process sits in parentheses and may hold spaces: the parent follows the last ")".
        current = int(stat[stat.rfind(")") + 2 :].split(" ")[1])
    return None
