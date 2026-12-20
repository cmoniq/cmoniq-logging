import { readFileSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"

/**
 * The file that carries the identity of a build, written next to the built code by the build
 * path of the ecosystem: the identity is the hash of the sources the build was made of.
 */
export const BUILD_IDENTITY_FILE = "build-identity.json"

/** The value a run reports when the build it loaded carries no identity. */
export const UNKNOWN_BUILD_IDENTITY = "unknown"

/** The shape of an identity: a short token that cannot forge a field of a log line. */
const IDENTITY_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

/** The identities read so far: a build is read once per process, not once per line. */
const identities = new Map<string, string>()

/**
 * The identity of the build the process loaded, read once and kept for the life of the process.
 *
 * A run log answers "which build made this run" only when the answer is read once: a build
 * that is replaced on the disk while the process runs must not change the identity the run
 * reports. The identity comes from the file the build path writes next to the built code;
 * a build without that file is unknown, and the run says so.
 */
export function loadedBuildIdentity(entry: string | undefined = process.argv[1]): string {
  if (!entry) return UNKNOWN_BUILD_IDENTITY
  const known = identities.get(entry)
  if (known !== undefined) return known
  const identity = readBuildIdentity(entry)
  identities.set(entry, identity)
  return identity
}

/** Reads the identity of the build that the given entry script belongs to. */
function readBuildIdentity(entry: string): string {
  try {
    // The entry is reached through a symlink (the installed command); the stamp sits next to
    // the file the process really loaded.
    const script = realpathSync(entry)
    const stamp = JSON.parse(readFileSync(join(dirname(script), BUILD_IDENTITY_FILE), "utf8")) as {
      identity?: unknown
    }
    const identity = stamp?.identity
    return typeof identity === "string" && IDENTITY_PATTERN.test(identity) ? identity : UNKNOWN_BUILD_IDENTITY
  } catch {
    // A failure of the logging never fails the program (C1): a build without a stamp is unknown.
    return UNKNOWN_BUILD_IDENTITY
  }
}
