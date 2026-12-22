import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  cleanupOldArchives,
  DEFAULT_CLEANUP_INTERVAL_MS,
  DEFAULT_KEEP_DAYS,
  DEFAULT_KEEP_FAILED_DAYS,
  DEFAULT_MAX_ARCHIVE_BYTES,
  DEFAULT_MAX_ARCHIVE_FILES,
  DEFAULT_MAX_SUMMARY_BYTES,
  escalateSeverity,
  LOG_DIR_MODE,
  LOG_FILE_MODE,
  maybeRotateSummary,
  reserveArchivePath,
  resolveMaxArchiveBytes,
  resolveMaxArchiveFiles,
  scanArchiveSeverity,
} from "./archive-ops.js"
import { findTestFile } from "./detect-test-run.js"
import { formatArchiveStamp, formatFileLine, formatJsonLine } from "./format.js"
import type { FileFormat, LogEvent, LogLevel, LogSink, LogThreshold, RunSeverity } from "./types.js"
import { meetsLevel } from "./types.js"

/** Classic directory name used when a caller explicitly passes `dir`. */
export const CLOG_DIR_NAME = "_clog"
/** The folder below the temp folder that takes the logs of test runs (SRQ-CLG-019). */
const TEST_LOG_DIR_NAME = "cmon-logging-tests"

const SUMMARY_SUFFIX = "_csummary.log"

/** Default summary levels, the same in every language (INFO, SUCCESS, WARN, ERROR; SRQ-CLG-003). */
export const DEFAULT_SUMMARY_LEVELS: readonly LogLevel[] = ["INFO", "SUCCESS", "WARN", "ERROR"]

const SAFE_GITIGNORE = [
  "# Ignore all cmon-logging files inside _clog by default so logs never dirty git repos.",
  "*",
  "",
].join("\n")

const LEGACY_TRACKED_GITIGNORE = [
  "# Ignore clog archive logs (they start with 20XX for the year)",
  "*.log",
  "",
  "# Ignore clog summary logs",
  `*${SUMMARY_SUFFIX}`,
  "",
  "# Explicitly track WARN and ERROR logs (legacy opt-in)",
  "!*_WARN.log",
  "!*_ERROR.log",
  "",
].join("\n")

/** Safe filename sanitization for program names. */
function sanitizeProgramName(name: string): string {
  const cleaned = name.trim().replace(/[^A-Za-z0-9._-]+/g, "_")
  return cleaned || "unknown"
}

/** Safe filename sanitization for `cmon_session` keys (`<host>:<id>` -> `<host>__<id>`). */
export function sanitizeSessionFilename(session: string): string {
  const cleaned = session.trim().replace(/:/g, "__").replace(/[^A-Za-z0-9._-]+/g, "_")
  return cleaned || "unknown"
}

/**
 * Resolves where log files are stored:
 *   1. `logDir` (used directly)
 *   2. `dir` (uses `<dir>/_clog` for explicit opt-in to the classic convention)
 *   3. `env.CMON_LOG_DIR` (used directly)
 *   4. in a test run (`testFile` names its test file): `<TMPDIR>/cmon-logging-tests/<program>` (SRQ-CLG-019)
 *   5. XDG state dir: `<XDG_STATE_HOME || ~/.local/state>/cmon-logging/<program>`
 */
export function resolveLogDir(
  options: { logDir?: string; dir?: string },
  program: string,
  env: NodeJS.ProcessEnv,
  testFile?: string,
): { logDir: string; isClogDir: boolean } {
  if (options.logDir) return { logDir: options.logDir, isClogDir: false }
  if (options.dir) return { logDir: join(options.dir, CLOG_DIR_NAME), isClogDir: true }
  if (env.CMON_LOG_DIR && env.CMON_LOG_DIR.trim() !== "") {
    return { logDir: env.CMON_LOG_DIR.trim(), isClogDir: false }
  }
  if (testFile) {
    const tempDir = env.TMPDIR && env.TMPDIR.trim() !== "" ? env.TMPDIR.trim() : tmpdir()
    return { logDir: join(tempDir, TEST_LOG_DIR_NAME, sanitizeProgramName(program)), isClogDir: false }
  }
  const stateHome =
    env.XDG_STATE_HOME && env.XDG_STATE_HOME.trim() !== ""
      ? env.XDG_STATE_HOME.trim()
      : join(env.HOME || homedir(), ".local", "state")
  return {
    logDir: join(stateHome, "cmon-logging", sanitizeProgramName(program)),
    isClogDir: false,
  }
}

function ensureLogDir(
  logDir: string,
  opts: { isClogDir: boolean; trackProblemsInGit: boolean },
): void {
  mkdirSync(logDir, { recursive: true, mode: LOG_DIR_MODE })
  if (opts.isClogDir) {
    const gitignore = join(logDir, ".gitignore")
    if (!existsSync(gitignore)) {
      writeFileSync(gitignore, opts.trackProblemsInGit ? LEGACY_TRACKED_GITIGNORE : SAFE_GITIGNORE)
    }
  }
}

export interface ClogFileSinkConfig {
  readonly program: string
  readonly logDir?: string
  readonly dir?: string
  readonly env: NodeJS.ProcessEnv
  readonly now: () => Date
  readonly pid: number
  readonly format: FileFormat
  readonly sessionKey?: string
  readonly minLevel: LogThreshold
  readonly summaryLevels: readonly LogLevel[]
  readonly keepDays: number
  readonly cleanupIntervalMs: number
  readonly maxSummaryBytes: number
  /** The cap of the size of the archive directory of the program (0 disables the cap). */
  readonly maxArchiveBytes: number
  /** The cap of the number of archive files in the log directory (0 disables the cap). */
  readonly maxArchiveFiles?: number
  readonly trackProblemsInGit: boolean
}

export interface ClogFileSink extends LogSink {
  readonly logDir: string
  readonly archivePath: string
  readonly summaryPath: string
  readonly isChild: boolean
  /** Many runs share a session archive, so none of them owns it (SRQ-CLG-015). */
  readonly isSessionArchive: boolean
  readonly highestSeverity: RunSeverity
  finalize(): void
}

/**
 * Race-free file sink implementing the cmon-logging archive + summary convention.
 *
 * - Atomically reserves a unique archive filename (`O_CREAT | O_EXCL`) so concurrent
 *   starts in the same millisecond never collide.
 * - Keeps archivePath immutable during the run so parent + child processes share one
 *   file safely via `O_APPEND`.
 * - On root finalize/close, removes empty unused archives and otherwise runs a
 *   constant-memory streaming scan to rename once with full WARN -> ERROR escalation.
 */
export function createClogFileSink(config: ClogFileSinkConfig): ClogFileSink {
  const safeName = sanitizeProgramName(config.program)
  const summarySet = new Set<LogLevel>(config.summaryLevels)
  const parentArchive = config.env.CLOG_ARCHIVE?.trim()
  const isChild = Boolean(parentArchive)
  const effectiveFormat: FileFormat = parentArchive
    ? parentArchive.endsWith(".jsonl")
      ? "jsonl"
      : parentArchive.endsWith(".log")
        ? "text"
        : config.format
    : config.format
  const ext = effectiveFormat === "jsonl" ? ".jsonl" : ".log"
  const isSessionArchive = !isChild && Boolean(config.sessionKey)
  // The archive of the running session is written to right now: the cap never evicts it.
  const sessionArchiveName =
    isSessionArchive && config.sessionKey
      ? `session_${sanitizeSessionFilename(config.sessionKey)}${ext}`
      : undefined

  let logDir: string
  let archivePath: string
  let summaryPath: string
  let severity: RunSeverity = "NONE"
  let finalized = false

  if (parentArchive) {
    archivePath = parentArchive
    logDir = dirname(parentArchive)
    summaryPath = config.env.CLOG_SUMMARY?.trim() || join(logDir, `${safeName}${SUMMARY_SUFFIX}`)
  } else {
    const resolved = resolveLogDir({ logDir: config.logDir, dir: config.dir }, safeName, config.env, findTestFile())
    logDir = resolved.logDir
    ensureLogDir(logDir, {
      isClogDir: resolved.isClogDir,
      trackProblemsInGit: config.trackProblemsInGit,
    })
    cleanupOldArchives(
      logDir,
      config.now(),
      config.keepDays,
      config.cleanupIntervalMs,
      DEFAULT_KEEP_FAILED_DAYS,
      config.maxArchiveBytes,
      sessionArchiveName,
      config.maxArchiveFiles ?? DEFAULT_MAX_ARCHIVE_FILES,
    )
    if (sessionArchiveName) {
      archivePath = join(logDir, sessionArchiveName)
    } else {
      archivePath = reserveArchivePath(logDir, formatArchiveStamp(config.now()), safeName, config.pid, ext)
    }
    summaryPath = join(logDir, `${safeName}${SUMMARY_SUFFIX}`)
  }

  function write(event: LogEvent): void {
    if (!meetsLevel(event.level, config.minLevel)) return
    const serialized = effectiveFormat === "jsonl" ? formatJsonLine(event) : formatFileLine(event)
    appendFileSync(archivePath, `${serialized}\n`, { mode: LOG_FILE_MODE })

    if (event.level === "ERROR") severity = escalateSeverity(severity, "ERROR")
    else if (event.level === "WARN") severity = escalateSeverity(severity, "WARN")

    if (summarySet.has(event.level)) {
      maybeRotateSummary(summaryPath, config.maxSummaryBytes)
      appendFileSync(summaryPath, `${serialized}\n`, { mode: LOG_FILE_MODE })
    }
  }

  function finalize(): void {
    if (finalized) return
    finalized = true
    if (isChild || isSessionArchive || !existsSync(archivePath)) return

    // Clean up an empty reserved archive if neither parent nor any child wrote a line.
    try {
      if (statSync(archivePath).size === 0) {
        unlinkSync(archivePath)
        return
      }
    } catch {
      return
    }

    const finalSeverity = escalateSeverity(severity, scanArchiveSeverity(archivePath, config.format))
    severity = finalSeverity
    if (finalSeverity === "NONE") return

    const suffix = `_${finalSeverity}${ext}`
    if (archivePath.endsWith(suffix)) return
    const renamed = archivePath.slice(0, -ext.length) + suffix
    try {
      renameSync(archivePath, renamed)
      archivePath = renamed
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err
      }
    }
  }

  return {
    name: "clog-file",
    minLevel: config.minLevel,
    get logDir() {
      return logDir
    },
    get archivePath() {
      return archivePath
    },
    get summaryPath() {
      return summaryPath
    },
    isChild,
    isSessionArchive,
    get highestSeverity() {
      return severity
    },
    write,
    close: finalize,
    finalize,
  }
}

export {
  cleanupOldArchives,
  DEFAULT_CLEANUP_INTERVAL_MS,
  DEFAULT_KEEP_DAYS,
  DEFAULT_KEEP_FAILED_DAYS,
  DEFAULT_MAX_ARCHIVE_BYTES,
  DEFAULT_MAX_ARCHIVE_FILES,
  DEFAULT_MAX_SUMMARY_BYTES,
  resolveMaxArchiveBytes,
  resolveMaxArchiveFiles,
}
