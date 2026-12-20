"""A logging helper of a program: it writes the line for its caller.

The test of `caller_skip_paths` needs a helper in a file of its own, so that the option can
name the file and the caller column can show the place that called the helper.
"""

from __future__ import annotations

from cmon_logging import Logger

CALLER_HELPER_PATH = __file__


def report_through_helper(logger: Logger, message: str) -> None:
    """Write an ERROR line with an event, as a refusal helper of a program does."""
    logger.error(message, {"event": "demo.helper.reported"})
