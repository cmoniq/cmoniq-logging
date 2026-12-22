import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import type { FileFormat, RunSeverity } from "./types.js"

const CLEANUP_MARKER = ".last_cleanup"
const SCAN_CHUNK_BYTES = 64 * 1024
/** The summary is never deleted by the age of its file: it rotates by its size instead. */
const SUMMARY_SUFFIXES = ["_csummary.log", "_csummary.1.log"]
/** The archive of a run that warned or failed: it is read more often, so it is kept longer (SRQ-CLG-005). */
const FAILED_ARCHIVE = /_(WARN|ERROR|ERR)\.(log|jsonl)$/
/** The archive of a run that warned: the cap evicts it after the plain ones. */
const WARN_ARCHIVE = /_WARN\.(log|jsonl)$/
/** The archive of a run that failed: the cap evicts it last. */
const ERROR_ARCHIVE = /_(ERROR|ERR)\.(log|jsonl)$/

/** The environment variable that caps the size of the archive directory of one program. */
const MAX_ARCHIVE_BYTES_ENV = "CMON_MAX_ARCHIVE_BYTES"
/** The environment variable that caps the count of archive files in one program's log directory. */
const MAX_ARCHIVE_FILES_ENV = "CMON_MAX_ARCHIVE_FILES"
/** A cap is a plain non-negative integer: anything else in the environment is a typo, not a cap. */
const MAX_ARCHIVE_CAP_PATTERN = /^[0-9]+$/

/** The tier of the archives the cap evicts first: the plain ones. */
const TIER_PLAIN = 0
/** The tier of the archives of the runs that warned: they go after the plain ones. */
const TIER_WARN = 1
/** The tier of the archives of the runs that failed: they go last. */
const TIER_ERROR = 2
/** The tiers of the eviction, in the order the cap empties them. */
const EVICTION_TIERS = [TIER_PLAIN, TIER_WARN, TIER_ERROR]

/** Anchored patterns matching ONLY the level column of family text lines, never message text. */
const TEXT_ERROR_LINE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} \| ERROR    \| /
const TEXT_WARN_LINE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} \| WARN     \| /

/**
 * The modes of what the log creates: the archives can hold prompts, paths and data of the
 * user, so only the user may read them (OWASP: protect the logs). An existing folder or file
 * keeps its mode.
 */
export const LOG_DIR_MODE = 0o700
export const LOG_FILE_MODE = 0o600

export const DEFAULT_KEEP_DAYS = 30
export const DEFAULT_KEEP_FAILED_DAYS = 150
export const DEFAULT_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000
export const DEFAULT_MAX_SUMMARY_BYTES = 10 * 1024 * 1024
/** The cap of the archive directory of one program: 100 MiB of archives, 0 disables the cap. */
export const DEFAULT_MAX_ARCHIVE_BYTES = 100 * 1024 * 1024
/** The cap of archive files in one program's log directory: 2000 files, 0 disables the cap. */
export const DEFAULT_MAX_ARCHIVE_FILES = 2000

export function escalateSeverity(current: RunSeverity, next: RunSeverity): RunSeverity {
  if (current === "ERROR" || next === "ERROR") return "ERROR"
  if (current === "WARN" || next === "WARN") return "WARN"
  return "NONE"
}

function lineSeverity(line: string, format: FileFormat): RunSeverity {
  if (format === "jsonl") {
    if (!line.startsWith("{")) return "NONE"
    try {
      const parsed = JSON.parse(line) as { level?: unknown }
      if (parsed.level === "ERROR") return "ERROR"
      if (parsed.level === "WARN") return "WARN"
    } catch {
      return "NONE"
    }
    return "NONE"
  }
  if (TEXT_ERROR_LINE.test(line)) return "ERROR"
  if (TEXT_WARN_LINE.test(line)) return "WARN"
  return "NONE"
}

/**
 * Constant-memory streaming severity scanner for shared parent/child archives.
 * Matches only the actual level field of each line (never message payloads) and
 * short-circuits immediately upon finding the first ERROR line.
 */
export function scanArchiveSeverity(path: string, format: FileFormat): RunSeverity {
  if (!existsSync(path)) return "NONE"
  let fd: number
  try {
    fd = openSync(path, "r")
  } catch {
    return "NONE"
  }
  const buffer = Buffer.allocUnsafe(SCAN_CHUNK_BYTES)
  let severity: RunSeverity = "NONE"
  let carry = ""
  try {
    while (true) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      const chunk = carry + buffer.toString("utf8", 0, bytesRead)
      const lines = chunk.split("\n")
      carry = lines.pop() ?? ""
      for (const line of lines) {
        severity = escalateSeverity(severity, lineSeverity(line, format))
        if (severity === "ERROR") return "ERROR"
      }
    }
    if (carry.length > 0) {
      severity = escalateSeverity(severity, lineSeverity(carry, format))
    }
  } catch {
    return severity
  } finally {
    closeSync(fd)
  }
  return severity
}

function isSummary(name: string): boolean {
  return SUMMARY_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

function shouldRunCleanup(logDir: string, nowMs: number, intervalMs: number): boolean {
  if (intervalMs <= 0) return true
  const marker = join(logDir, CLEANUP_MARKER)
  if (!existsSync(marker)) return true
  try {
    const raw = Number(statSync(marker).mtimeMs)
    const content = Number.parseInt(
      (() => {
        const fd = openSync(marker, "r")
        try {
          const b = Buffer.alloc(32)
          const n = readSync(fd, b, 0, b.length, 0)
          return b.toString("utf8", 0, n).trim()
        } finally {
          closeSync(fd)
        }
      })(),
      10,
    )
    const lastMs = Number.isFinite(content) ? content : raw
    return nowMs - lastMs >= intervalMs
  } catch {
    return true
  }
}

function recordCleanupTime(logDir: string, nowMs: number): void {
  try {
    writeFileSync(join(logDir, CLEANUP_MARKER), `${nowMs}\n`)
  } catch {
    // Non-fatal: cleanup throttling is best-effort.
  }
}

/**
 * Resolves the cap of the archive directory of one program: the explicit option wins, then
 * `CMON_MAX_ARCHIVE_BYTES`, then the default. A value that is not a count of bytes falls back
 * to the default, so a typo in the environment never empties the archive directory.
 */
export function resolveMaxArchiveBytes(env: NodeJS.ProcessEnv, explicit?: number): number {
  if (explicit !== undefined) return explicit
  const raw = env[MAX_ARCHIVE_BYTES_ENV]?.trim()
  if (!raw || !MAX_ARCHIVE_CAP_PATTERN.test(raw)) return DEFAULT_MAX_ARCHIVE_BYTES
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) ? parsed : DEFAULT_MAX_ARCHIVE_BYTES
}

/**
 * Resolves the file-count cap of one program's archive directory: explicit option wins, then
 * `CMON_MAX_ARCHIVE_FILES`, then the default. Non-integer values fall back to the default.
 */
export function resolveMaxArchiveFiles(env: NodeJS.ProcessEnv, explicit?: number): number {
  if (explicit !== undefined) return explicit
  const raw = env[MAX_ARCHIVE_FILES_ENV]?.trim()
  if (!raw || !MAX_ARCHIVE_CAP_PATTERN.test(raw)) return DEFAULT_MAX_ARCHIVE_FILES
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) ? parsed : DEFAULT_MAX_ARCHIVE_FILES
}

/** An archive of a run that the cap may evict to keep the directory below its size. */
interface ArchiveCandidate {
  readonly name: string
  readonly size: number
  readonly mtimeMs: number
}

/** The tier an archive is evicted in: the plain ones go first, the failed ones last. */
function evictionTier(name: string): number {
  if (ERROR_ARCHIVE.test(name)) return TIER_ERROR
  if (WARN_ARCHIVE.test(name)) return TIER_WARN
  return TIER_PLAIN
}

/** True for the files the cap may touch: the archives of the runs, never the summary. */
function isEvictableArchive(name: string): boolean {
  if (isSummary(name)) return false
  return name.endsWith(".log") || name.endsWith(".jsonl")
}

/**
 * Evicts the archives of the oldest runs until the directory satisfies both `maxBytes` and `maxFiles`.
 *
 * The plain archives go first, then the `_WARN` ones, then the `_ERROR` ones; inside a tier the
 * oldest file goes first. The summary is never evicted (it rotates by its size), and the archive
 * of the running session is spared: it is written to right now.
 */
function evictToArchiveCap(
  logDir: string,
  maxBytes: number,
  excludeName?: string,
  maxFiles = DEFAULT_MAX_ARCHIVE_FILES,
): void {
  let entries: string[]
  try {
    entries = readdirSync(logDir)
  } catch {
    return
  }
  const candidates: ArchiveCandidate[] = []
  let total = 0
  let fileCount = 0
  for (const name of entries) {
    if (!isEvictableArchive(name)) continue
    const target = join(logDir, name)
    let size: number
    let mtimeMs: number
    try {
      const stat = statSync(target)
      size = stat.size
      mtimeMs = stat.mtimeMs
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") continue
      throw err
    }
    total += size
    fileCount += 1
    if (name === excludeName) continue
    candidates.push({ name, size, mtimeMs })
  }
  const overCap = (): boolean => (maxBytes > 0 && total > maxBytes) || (maxFiles > 0 && fileCount > maxFiles)
  if (!overCap()) return
  for (const tier of EVICTION_TIERS) {
    const inTier = candidates.filter((candidate) => evictionTier(candidate.name) === tier)
    // The name is compared by code point, so the order does not depend on the locale of the machine.
    inTier.sort((a, b) => a.mtimeMs - b.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const candidate of inTier) {
      if (!overCap()) return
      try {
        unlinkSync(join(logDir, candidate.name))
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err
      }
      total -= candidate.size
      fileCount -= 1
    }
  }
}

/**
 * Deletes plain archives older than `keepDays` and the archives of runs that warned or failed
 * older than `keepFailedDays`, throttled to at most once per
 * `cleanupIntervalMs` so high-frequency CLIs don't scan directories on every start.
 *
 * The same scan keeps the directory below `maxArchiveBytes` and `maxArchiveFiles` (0 disables
 * either cap): it evicts the oldest archives until the directory fits, the plain ones first.
 * `excludeName` names the archive of the running session, which is never evicted.
 */
export function cleanupOldArchives(
  logDir: string,
  now: Date,
  keepDays = DEFAULT_KEEP_DAYS,
  cleanupIntervalMs = 0,
  keepFailedDays = DEFAULT_KEEP_FAILED_DAYS,
  maxArchiveBytes = DEFAULT_MAX_ARCHIVE_BYTES,
  excludeName?: string,
  maxArchiveFiles = DEFAULT_MAX_ARCHIVE_FILES,
): void {
  if ((keepDays <= 0 && maxArchiveBytes <= 0 && maxArchiveFiles <= 0) || !existsSync(logDir)) return
  const nowMs = now.getTime()
  if (!shouldRunCleanup(logDir, nowMs, cleanupIntervalMs)) return

  const day = 24 * 60 * 60 * 1000
  if (keepDays > 0) {
    const limit = nowMs - keepDays * day
    const failedLimit = nowMs - keepFailedDays * day
    let entries: string[]
    try {
      entries = readdirSync(logDir)
    } catch {
      return
    }
    for (const name of entries) {
      if ((!name.endsWith(".log") && !name.endsWith(".jsonl")) || isSummary(name)) {
        continue
      }
      const target = join(logDir, name)
      try {
        if (statSync(target).mtimeMs < (FAILED_ARCHIVE.test(name) ? failedLimit : limit)) {
          unlinkSync(target)
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
          throw err
        }
      }
    }
  }
  if (maxArchiveBytes > 0 || maxArchiveFiles > 0) {
    evictToArchiveCap(logDir, maxArchiveBytes, excludeName, maxArchiveFiles)
  }
  recordCleanupTime(logDir, nowMs)
}

/** Rotates `<name>_csummary.log` -> `<name>_csummary.1.log` when exceeding `maxBytes`. */
export function maybeRotateSummary(summaryPath: string, maxBytes: number): void {
  if (maxBytes <= 0 || !existsSync(summaryPath)) return
  try {
    if (statSync(summaryPath).size >= maxBytes) {
      const rotated = summaryPath.replace(/\.log$/, ".1.log")
      renameSync(summaryPath, rotated)
    }
  } catch {
    // Non-fatal on concurrent stat/rename race.
  }
}

/**
 * Atomically reserves a unique archive filename using O_CREAT | O_EXCL (`wx`)
 * so two processes starting in the same millisecond never collide on one file.
 */
export function reserveArchivePath(
  logDir: string,
  stamp: string,
  program: string,
  pid: number,
  ext: string,
): string {
  const candidates = [
    join(logDir, `${stamp}_${program}${ext}`),
    join(logDir, `${stamp}_${program}_${pid}${ext}`),
  ]
  for (const candidate of candidates) {
    try {
      const fd = openSync(candidate, "wx", LOG_FILE_MODE)
      closeSync(fd)
      return candidate
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err
    }
  }
  for (let seq = 1; seq < 1000; seq++) {
    const candidate = join(logDir, `${stamp}_${program}_${pid}_${seq}${ext}`)
    try {
      const fd = openSync(candidate, "wx", LOG_FILE_MODE)
      closeSync(fd)
      return candidate
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err
    }
  }
  return join(logDir, `${stamp}_${program}_${pid}_${Date.now()}${ext}`)
}
