/**
 * Recognises a test run, so that its logs stay out of the log folder of the machine (SRQ-CLG-019).
 *
 * A run is a test run when a test file is on the call stack of the logger, or is an argument
 * of its process or of one of its parent processes. The name alone tells a test file: the
 * convention of the general-development domain reserves it for files that hold tests. The
 * runners' own marks (NODE_TEST_CONTEXT, PYTEST_CURRENT_TEST) are not used: a test that builds
 * the environment of its child by hand drops them, while the parent processes stay.
 */
import { readFileSync, statSync } from "node:fs"
import { basename, isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"

/** The stem of a test file begins with `test` and a separator, or ends with a separator and `test`. */
const TEST_FILE_STEM = /^test[._-].|.[._-]test$/

/** A frame of a V8 stack names its file before `:line:column`, as a path or a `file://` URL. */
const STACK_FRAME_FILE = /(?:\(|\s)((?:file:\/\/)?\/[^\s()]+?):\d+:\d+\)?$/

/** Whether a path names a test file: its name without its last extension begins or ends with the word test. */
export function isTestFileName(path: string): boolean {
  const name = basename(path)
  const dot = name.lastIndexOf(".")
  const stem = dot > 0 ? name.slice(0, dot) : name
  return TEST_FILE_STEM.test(stem)
}

/**
 * The first test file on the call stack, or among the arguments of the process `pid` and its
 * parents; undefined when there is none. Without `/proc` (not Linux) only the stack is read.
 */
export function findTestFile(stack: string = captureStack(), pid: number = process.pid): string | undefined {
  for (const line of stack.split("\n")) {
    const match = STACK_FRAME_FILE.exec(line.trim())
    if (!match) continue
    const file = match[1].startsWith("file://") ? fileURLToPath(match[1]) : match[1]
    if (isTestFileName(file)) return file
  }
  return findTestFileInProcessChain(pid)
}

/** The whole stack: the default limit of 10 frames would cut off the test that created the logger. */
function captureStack(): string {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = Infinity
  try {
    return new Error().stack ?? ""
  } finally {
    Error.stackTraceLimit = limit
  }
}

/** Walks from `pid` up to the first process: an argument counts only when it is an existing file with a test name. */
function findTestFileInProcessChain(pid: number): string | undefined {
  let current = pid
  while (current > 1) {
    let cmdline: string
    let stat: string
    try {
      cmdline = readFileSync(`/proc/${current}/cmdline`, "utf8")
      stat = readFileSync(`/proc/${current}/stat`, "utf8")
    } catch {
      return undefined
    }
    for (const arg of cmdline.split("\0")) {
      if (!arg || !isTestFileName(arg)) continue
      const path = isAbsolute(arg) ? arg : join(`/proc/${current}/cwd`, arg)
      if (isFile(path)) return arg
    }
    // The name of the process sits in parentheses and may hold spaces: the parent follows the last ")".
    current = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1])
  }
  return undefined
}

/** Whether the path names a file; a flag or a word that only looks like a test name is not one. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
