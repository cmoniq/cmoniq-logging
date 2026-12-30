/**
 * Records that a program uses a connection to another part of the map (SRQ-CLG-022).
 *
 * `connectTo` and `connectFrom` are the declaration of a connection: they stand in the function
 * that makes the call. The check of the source reads them there. At runtime they leave one small
 * file for each connection, so that a reader can tell which connections are really in use.
 */
import { mkdirSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { writeJsonConfigAtomic, xdgStateHome } from "@cmoniq/cmoniq-config"
import { LOG_DIR_MODE } from "./archive-ops.js"
import { TEST_LOG_DIR_NAME } from "./archive.js"
import { captureCallerFile } from "./caller.js"
import { findTestFile } from "./detect-test-run.js"

/** The time in which a connection is recorded once: a hook would otherwise write at every call. */
const RECORD_INTERVAL_MS = 60 * 60 * 1000
/** The name of a part of the map. Every other target has to be an address. */
const PART_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
/** The Cmoniq packages carry the name of their tool behind this prefix. */
const PACKAGE_PREFIX = /^@cmoniq\/cmoniq-/
const PACKAGE_SCOPE = /^@[^/]+\//

/** The tool names found so far, by the folder of the calling file. */
const toolNames = new Map<string, string>()
let isTestRun: boolean | undefined

/**
 * Declares that the calling tool calls `target` with a connection of `type`.
 *
 * `target` is a part of the map. When only the settings decide where the call goes, `target` is
 * the address and `possibleTargets` names every part that can answer there; only the check of the
 * source reads that list.
 */
export function connectTo(target: string, type: string, possibleTargets?: readonly string[]): void {
  void possibleTargets
  recordConnection((ownName) => ({ from: ownName, to: shortenTarget(target), type }))
}

/** Declares that the calling tool reads what `source` provides with a connection of `type`. */
export function connectFrom(source: string, type: string): void {
  recordConnection((ownName) => ({ from: shortenTarget(source), to: ownName, type }))
}

interface Connection {
  readonly from: string
  readonly to: string
  readonly type: string
}

function recordConnection(describe: (ownName: string) => Connection): void {
  try {
    const callerFile = captureCallerFile()
    if (callerFile === undefined) return
    const connection = describe(findToolName(dirname(callerFile)))
    const folder = resolveRecordFolder(process.env)
    const fileName = [connection.from, connection.to, connection.type].map(encodeURIComponent).join(",")
    const path = join(folder, `${fileName}.json`)
    const now = new Date()
    if (isRecent(path, now)) return
    mkdirSync(folder, { recursive: true, mode: LOG_DIR_MODE })
    writeJsonConfigAtomic(path, { ...connection, at: now.toISOString() })
  } catch {
    // A record that cannot be written never fails the program that makes the call.
  }
}

/** An address without its path, user name and query, because they can hold a secret. */
function shortenTarget(target: string): string {
  if (PART_NAME.test(target)) return target
  const { protocol, host } = new URL(target)
  if (host.length === 0) throw new Error("The target is neither a part of the map nor an address with a host.")
  return `${protocol}//${host}`
}

/** The name of the tool that the folder belongs to, from the nearest `package.json` with a name. */
function findToolName(folder: string): string {
  const known = toolNames.get(folder)
  if (known !== undefined) return known
  const packageName = readPackageName(folder)
  const parent = dirname(folder)
  if (packageName === undefined && parent === folder) throw new Error("No package.json names the calling tool.")
  const name = packageName?.replace(PACKAGE_PREFIX, "").replace(PACKAGE_SCOPE, "") ?? findToolName(parent)
  toolNames.set(folder, name)
  return name
}

function readPackageName(folder: string): string | undefined {
  let text: string
  try {
    text = readFileSync(join(folder, "package.json"), "utf8")
  } catch {
    return undefined
  }
  const { name } = JSON.parse(text) as { name?: unknown }
  return typeof name === "string" && name.length > 0 ? name : undefined
}

/**
 * The folder of the records. A test run without a state folder of its own writes below the temp
 * folder, like its logs, so that a test never counts as a use on this machine.
 */
function resolveRecordFolder(env: NodeJS.ProcessEnv): string {
  const hasNamedStateHome = (env.XDG_STATE_HOME ?? "").trim() !== ""
  if (!hasNamedStateHome) {
    isTestRun ??= findTestFile() !== undefined
    if (isTestRun) return join(tmpdir(), TEST_LOG_DIR_NAME, "connections")
  }
  return join(xdgStateHome(env), "cmoniq", "connections")
}

function isRecent(path: string, now: Date): boolean {
  const written = statSync(path, { throwIfNoEntry: false })
  if (written === undefined) return false
  const age = now.getTime() - written.mtimeMs
  return age >= 0 && age < RECORD_INTERVAL_MS
}
