import { basename, dirname, extname, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import type { CallerInfo } from "./types.js"

const OWN_DIR = dirname(fileURLToPath(import.meta.url))
const UNKNOWN_CALLER: CallerInfo = { module: "unknown", func: "unknown", line: 0 }

/**
 * Captures V8 structured call sites while guaranteeing `Error.prepareStackTrace`
 * is always restored via try/finally.
 */
function readFrames(): NodeJS.CallSite[] {
  const original = Error.prepareStackTrace
  Error.prepareStackTrace = (_error, frames) => frames
  try {
    const holder: { stack?: unknown } = {}
    Error.captureStackTrace(holder, readFrames)
    const frames = holder.stack
    return Array.isArray(frames) ? (frames as NodeJS.CallSite[]) : []
  } catch {
    return []
  } finally {
    Error.prepareStackTrace = original
  }
}

/** A path or a `file:` URL as an absolute path. */
function toPath(location: string): string {
  try {
    return location.startsWith("file:") ? fileURLToPath(location) : resolve(location)
  } catch {
    return location
  }
}

/**
 * The paths whose frames are never the caller: this package and the paths the program names.
 *
 * Resolved once per logger, so the walk of the stack compares plain strings.
 */
export function callerSkipPathsOf(extra: readonly string[] = []): readonly string[] {
  return [OWN_DIR, ...extra.map(toPath)]
}

/** Whether a file is one of the skipped paths or lies inside one of them. */
function isSkipped(file: string, skipPaths: readonly string[]): boolean {
  return skipPaths.some((path) => file === path || file.startsWith(path + sep))
}

/** The first stack frame outside of this package and the skipped paths, with its file. */
function findCallerFrame(skipPaths: readonly string[]): { frame: NodeJS.CallSite; file: string } | undefined {
  for (const frame of readFrames()) {
    const name = frame.getFileName()
    if (!name) continue
    const file = toPath(name)
    if (!isSkipped(file, skipPaths)) return { frame, file }
  }
  return undefined
}

/** Returns the caller outside of this package and the skipped paths. */
export function captureCaller(skipPaths: readonly string[] = callerSkipPathsOf()): CallerInfo {
  const caller = findCallerFrame(skipPaths)
  if (caller === undefined) return UNKNOWN_CALLER
  const { frame, file } = caller
  return {
    module: basename(file, extname(file)) || "unknown",
    func: frame.getFunctionName() || frame.getMethodName() || "unknown",
    line: frame.getLineNumber() ?? 0,
  }
}

/** Returns the file of the caller outside of this package, or `undefined` when the stack names none. */
export function captureCallerFile(): string | undefined {
  return findCallerFrame(callerSkipPathsOf())?.file
}
