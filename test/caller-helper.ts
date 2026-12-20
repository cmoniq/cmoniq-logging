import type { Logger } from "../src/index.js"

/**
 * A logging helper of a program: it writes the line for its caller.
 *
 * The test of `callerSkipPaths` needs a helper in a file of its own, so that the option can
 * name the file and the caller column can show the place that called the helper.
 */
export function reportThroughHelper(logger: Logger, message: string): void {
  logger.error(message, { event: "demo.helper.reported" })
}

/** The URL of this file, as a program names its helper in `callerSkipPaths`. */
export const CALLER_HELPER_URL = import.meta.url
