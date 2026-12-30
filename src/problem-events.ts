/**
 * Zero-PII aggregator for canonical `<program>.<subject>.<outcome>` problem events
 * over recent cmon-logging archives (default 24h window).
 *
 * Reads only `*_csummary.log` when present (avoiding double-counting with individual
 * run/session archives), keeps only allowlisted canonical event codes (SRQ-CLG-014),
 * and never returns raw log messages, paths, arguments, or user fields.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { xdgStateHome } from "@cmoniq/cmoniq-config"
import { isValidEventName } from "./error.js"
import { parseLogLine, type ParsedLogLine } from "./reader.js"

const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000
const DEFAULT_MAX_EVENTS = 5
const CLOCK_SKEW_GRACE_MS = 60 * 1000
const SUMMARY_SUFFIX = "_csummary.log"
const PULSE_EVENT_CODE_RE = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+){2,4}$/

const REFUSAL_OUTCOMES: ReadonlySet<string> = new Set(["refused", "denied", "blocked"])
const PROBLEM_OUTCOMES: ReadonlySet<string> = new Set([
  "refused",
  "denied",
  "blocked",
  "failed",
  "error",
  "unreachable",
  "timeout",
])

function isRefusalOutcome(outcome: string): boolean {
  return REFUSAL_OUTCOMES.has(outcome) || outcome.endsWith("_refused")
}

export interface ProblemEventCount {
  readonly event: string
  readonly count: number
}

export interface ProblemEventSummary {
  readonly runs: number
  readonly errors: number
  readonly refusals: number
  readonly topProblemEvents: readonly ProblemEventCount[]
}

export interface CollectProblemEventsOptions {
  /** Root folder containing per-program subdirectories; defaults to `$XDG_STATE_HOME/cmon-logging`. */
  readonly logRoot?: string
  /** Optional allowlist of program subdirectory names under `logRoot`. */
  readonly programs?: readonly string[]
  /** Explicit program log directories; takes precedence over `logRoot` + `programs`. */
  readonly logDirs?: readonly string[]
  /** Reference timestamp for the rolling window; defaults to `new Date()`. */
  readonly now?: Date | string
  /** Rolling lookback window in milliseconds; defaults to 24 hours. */
  readonly windowMs?: number
  /** Maximum distinct problem event codes returned; defaults to 5. */
  readonly maxEvents?: number
  /** Environment checked when resolving `$XDG_STATE_HOME` / `$HOME`. */
  readonly env?: NodeJS.ProcessEnv
}

function defaultCmonLoggingRoot(env: NodeJS.ProcessEnv): string {
  return join(xdgStateHome(env), "cmon-logging")
}

function parseLineEpochMs(timestamp: string): number {
  const normalized = timestamp.includes("T") ? timestamp : timestamp.replace(" ", "T")
  return Date.parse(normalized)
}

function listTargetLogDirs(options: CollectProblemEventsOptions, env: NodeJS.ProcessEnv): string[] {
  if (options.logDirs !== undefined) {
    return options.logDirs.filter((dir) => existsSync(dir))
  }
  const root = options.logRoot ?? defaultCmonLoggingRoot(env)
  if (!existsSync(root)) return []

  if (options.programs !== undefined) {
    return options.programs.map((prog) => join(root, prog)).filter((dir) => existsSync(dir))
  }
  try {
    return readdirSync(root)
      .sort()
      .map((entry) => join(root, entry))
      .filter((full) => {
        try {
          return statSync(full).isDirectory()
        } catch {
          return false
        }
      })
  } catch {
    return []
  }
}

function selectFilesForProgramDir(dir: string, cutoffMs: number): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir).sort()
  } catch {
    return []
  }
  const summaries = entries.filter((name) => name.endsWith(SUMMARY_SUFFIX)).map((name) => join(dir, name))
  if (summaries.length > 0) return summaries

  const archives: string[] = []
  for (const name of entries) {
    if (!name.endsWith(".log") && !name.endsWith(".jsonl")) continue
    const full = join(dir, name)
    try {
      const st = statSync(full)
      if (st.isFile() && st.mtimeMs >= cutoffMs) archives.push(full)
    } catch {
      continue
    }
  }
  return archives
}

function eventOutcomeOf(event: string): string {
  const dot = event.lastIndexOf(".")
  return dot >= 0 ? event.slice(dot + 1) : ""
}

function isRunFinishedEvent(event: string): boolean {
  return event.endsWith(".run.finished")
}

function isTrackableProblemEvent(parsed: ParsedLogLine): parsed is ParsedLogLine & { readonly event: string } {
  if (!parsed.event) return false
  if (!isValidEventName(parsed.event) || !PULSE_EVENT_CODE_RE.test(parsed.event)) return false
  if (isRunFinishedEvent(parsed.event)) return false
  const outcome = eventOutcomeOf(parsed.event)
  return parsed.level === "ERROR" || parsed.level === "WARN" || PROBLEM_OUTCOMES.has(outcome) || outcome.endsWith("_refused")
}

/**
 * Scan recent cmon-logging archives and aggregate anonymous run, error, refusal,
 * and top canonical problem-event counts within the lookback window.
 */
export function collectProblemEventCounts(options: CollectProblemEventsOptions = {}): ProblemEventSummary {
  const env = options.env ?? process.env
  const nowDate = options.now === undefined ? new Date() : options.now instanceof Date ? options.now : new Date(options.now)
  const nowMs = nowDate.getTime()
  if (Number.isNaN(nowMs)) {
    throw new Error(`ERROR: invalid "now" timestamp for collectProblemEventCounts.`)
  }
  const windowMs = Math.max(1, Math.trunc(options.windowMs ?? DEFAULT_WINDOW_MS))
  const maxEvents = Math.max(0, Math.trunc(options.maxEvents ?? DEFAULT_MAX_EVENTS))
  const cutoffMs = nowMs - windowMs
  const upperMs = nowMs + CLOCK_SKEW_GRACE_MS

  let runs = 0
  let errors = 0
  let refusals = 0
  const counts = new Map<string, number>()

  for (const dir of listTargetLogDirs(options, env)) {
    for (const file of selectFilesForProgramDir(dir, cutoffMs)) {
      let content: string
      try {
        content = readFileSync(file, "utf8")
      } catch {
        continue
      }
      for (const raw of content.split("\n")) {
        if (!raw) continue
        const parsed = parseLogLine(raw)
        if (!parsed) continue
        const tsMs = parseLineEpochMs(parsed.timestamp)
        if (Number.isNaN(tsMs) || tsMs < cutoffMs || tsMs > upperMs) continue

        if (parsed.event && isRunFinishedEvent(parsed.event)) {
          runs += 1
        }
        const isRefusal =
          parsed.event !== undefined &&
          isValidEventName(parsed.event) &&
          isRefusalOutcome(eventOutcomeOf(parsed.event))
        if (isRefusal) {
          refusals += 1
        } else if (parsed.level === "ERROR") {
          errors += 1
        }
        if (isTrackableProblemEvent(parsed)) {
          counts.set(parsed.event, (counts.get(parsed.event) ?? 0) + 1)
        }
      }
    }
  }

  const topProblemEvents = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxEvents)
    .map(([event, count]) => ({ event, count }))

  return { runs, errors, refusals, topProblemEvents }
}
