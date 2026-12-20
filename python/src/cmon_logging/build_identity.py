"""The identity of the build a program loaded.

The build path of the ecosystem writes the identity of a build next to the built code, in the
file build-identity.json. A program reads that file once, from the folder of the script it runs:
the end line of the run names the build the run was made of, so that a log can be correlated
with the build that produced it. A program of a build that carries no identity reports the
build as unknown.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

# The file that carries the identity of a build, next to the built code.
BUILD_IDENTITY_FILE = "build-identity.json"

# The value a run reports when the build it loaded carries no identity.
UNKNOWN_BUILD_IDENTITY = "unknown"

# The shape of an identity: a short token that cannot forge a field of a log line.
_IDENTITY_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,64}$")

# The identities read so far: a build is read once per process, not once per line.
_identities: dict[str, str] = {}


def loaded_build_identity(entry: str | None = None) -> str:
    """The identity of the build the process loaded, read once and kept for the life of the process.

    A run log answers "which build made this run" only when the answer is read once: a build
    that is replaced on the disk while the process runs must not change the identity the run
    reports. The identity comes from the file the build path writes next to the built code; a
    build without that file is unknown, and the run says so.
    """
    if entry is None:
        entry = sys.argv[0] if sys.argv else ""
    if not entry:
        return UNKNOWN_BUILD_IDENTITY
    known = _identities.get(entry)
    if known is not None:
        return known
    identity = _read_build_identity(entry)
    _identities[entry] = identity
    return identity


def _read_build_identity(entry: str) -> str:
    """Read the identity of the build that the given entry script belongs to."""
    try:
        # The entry is reached through a symlink (the installed command); the stamp sits next to
        # the file the process really loaded.
        script = Path(os.path.realpath(entry))
        stamp = json.loads((script.parent / BUILD_IDENTITY_FILE).read_text(encoding="utf-8"))
        if not isinstance(stamp, dict):
            return UNKNOWN_BUILD_IDENTITY
        identity = stamp.get("identity")
        if isinstance(identity, str) and _IDENTITY_PATTERN.match(identity):
            return identity
    except Exception:
        # A failure of the logging never fails the program (C1): a build without a stamp is unknown.
        pass
    return UNKNOWN_BUILD_IDENTITY
