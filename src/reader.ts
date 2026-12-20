import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { CONTEXT_KEYS, CORRELATION_KEYS, type CorrelationKeys } from "./correlation.js"
import { LOG_LEVEL_WEIGHT, type LogLevel } from "./types.js"

/** Highest severity observed for a trace across a log file or directory. */
export type TraceStatus = "SUCCESS" | "WARN" | "ERROR"

/** Structured view of one canonical text or JSONL cmon-logging line. */
export interface ParsedLogLine {
  readonly timestamp: string
  readonly level: LogLevel
  readonly caller: string
  readonly user: string
  readonly message: string
  readonly traceId?: string
  readonly correlation?: CorrelationKeys
  readonly event?: string
  readonly fields?: string | Record<string, unknown>
}

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/
const UNESCAPED_SEP_RE = /(?<!\\) \| /
const EVENT_TOKEN_RE = /^event=(\S+)(?:\s+(.*))?$/

function normalizeParsedLevel(raw: string): LogLevel | undefined {
  const upper = raw.trim().toUpperCase()
  if (upper === "WARNING") return "WARN"
  if (upper === "CRITICAL") return "ERROR"
  if (upper in LOG_LEVEL_WEIGHT && upper !== "SILENT") {
    return upper as LogLevel
  }
  return undefined
}

/** Reverses the escapes of a column: the separator and the control characters of the writer. */
function unescapeColumn(text: string): string {
  return text
    .replace(/\\\|/g, "|")
    .replace(/\\u00([01][0-9a-f]|7f)/g, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

function parseJsonLine(line: string): ParsedLogLine | undefined {
  let data: unknown
  try {
    data = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined
  const rec = data as Record<string, unknown>
  const level = normalizeParsedLevel(String(rec.level ?? ""))
  if (!level) return undefined

  const rawTrace = rec.cmon_trace
  const traceId = typeof rawTrace === "string" && rawTrace.length > 0 ? rawTrace : undefined
  const corr: Record<string, string> = {}
  for (const key of CONTEXT_KEYS) {
    const val = rec[key]
    if (typeof val === "string" && val.length > 0) corr[key] = val
  }
  const event = typeof rec.event === "string" && rec.event.length > 0 ? rec.event : undefined
  const fields =
    rec.fields && typeof rec.fields === "object" && !Array.isArray(rec.fields)
      ? (rec.fields as Record<string, unknown>)
      : undefined

  return {
    timestamp: String(rec.ts ?? ""),
    level,
    caller: String(rec.caller ?? ""),
    user: String(rec.user ?? ""),
    message: String(rec.msg ?? ""),
    ...(traceId ? { traceId } : {}),
    ...(Object.keys(corr).length > 0 ? { correlation: corr } : {}),
    ...(event ? { event } : {}),
    ...(fields ? { fields } : {}),
  }
}

/** Parses one canonical cmon-logging text or JSONL line; returns undefined if unrecognized. */
export function parseLogLine(line: string): ParsedLogLine | undefined {
  const stripped = line.replace(/\r?\n$/, "")
  if (!stripped) return undefined
  if (stripped.startsWith("{")) return parseJsonLine(stripped)

  const cols = stripped.split(UNESCAPED_SEP_RE)
  if (cols.length < 5) return undefined
  const ts = cols[0].trim()
  if (!TIMESTAMP_RE.test(ts)) return undefined
  const level = normalizeParsedLevel(cols[1])
  if (!level) return undefined

  const caller = unescapeColumn(cols[2])
  const user = unescapeColumn(cols[3])
  const message = unescapeColumn(cols[4])

  let traceId: string | undefined
  const corr: Record<string, string> = {}
  const remaining: string[] = []
  for (const col of cols.slice(5)) {
    let matched = false
    for (const key of CORRELATION_KEYS) {
      const prefix = `${key}=`
      if (col.startsWith(prefix)) {
        const val = unescapeColumn(col.slice(prefix.length))
        if (key === "cmon_trace") traceId = val
        else corr[key] = val
        matched = true
        break
      }
    }
    if (!matched) remaining.push(unescapeColumn(col))
  }

  let event: string | undefined
  let fields: string | undefined
  if (remaining.length > 0) {
    const joined = remaining.join(" | ")
    const evMatch = EVENT_TOKEN_RE.exec(joined)
    if (evMatch) {
      event = evMatch[1]
      fields = evMatch[2] || undefined
    } else {
      fields = joined
    }
  }

  return {
    timestamp: ts,
    level,
    caller,
    user,
    message,
    ...(traceId ? { traceId } : {}),
    ...(Object.keys(corr).length > 0 ? { correlation: corr } : {}),
    ...(event ? { event } : {}),
    ...(fields ? { fields } : {}),
  }
}

function listLogPaths(target: string): string[] {
  if (!existsSync(target)) return []
  try {
    const st = statSync(target)
    if (st.isFile()) return [target]
    if (!st.isDirectory()) return []
    return readdirSync(target)
      .filter((name) => name.endsWith(".log") || name.endsWith(".jsonl"))
      .sort()
      .map((name) => join(target, name))
      .filter((full) => {
        try {
          return statSync(full).isFile()
        } catch {
          return false
        }
      })
  } catch {
    return []
  }
}

/**
 * Scans a log file or directory for lines matching `traceId` and returns the highest severity.
 * Returns `"ERROR"`, `"WARN"`, or `"SUCCESS"`, or `undefined` if no matching lines were found.
 */
export function checkTraceStatus(logDirOrFile: string, traceId: string): TraceStatus | undefined {
  if (!traceId) return undefined
  let highest: TraceStatus | undefined
  for (const filePath of listLogPaths(logDirOrFile)) {
    let content: string
    try {
      content = readFileSync(filePath, "utf8")
    } catch {
      continue
    }
    for (const raw of content.split("\n")) {
      if (!raw.includes(traceId)) continue
      const parsed = parseLogLine(raw)
      if (!parsed || parsed.traceId !== traceId) continue
      if (parsed.level === "ERROR") return "ERROR"
      if (parsed.level === "WARN") highest = "WARN"
      else if (highest === undefined) highest = "SUCCESS"
    }
  }
  return highest
}
