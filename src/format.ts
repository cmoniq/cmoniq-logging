import { CONTEXT_KEYS, type CorrelationKeys } from "./correlation.js"
import type { ColorMode, LogEvent, LogFields, LogLevel, WritableLike } from "./types.js"

const LEVEL_WIDTH = 8
const YELLOW = "\u001b[33m"
const RED = "\u001b[31m"
const GREEN = "\u001b[32m"
const DIM = "\u001b[2m"
const RESET = "\u001b[0m"

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

/**
 * Local machine time with milliseconds and the offset of the zone, `YYYY-MM-DD HH:mm:ss.SSS±HH:MM`
 * (SRQ-CLG-006): lines of the same second keep their order, and an hour repeated by a change of
 * the daylight saving time stays unambiguous.
 */
export function formatTime(now: Date): string {
  const offset = -now.getTimezoneOffset()
  const sign = offset < 0 ? "-" : "+"
  const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.` +
    `${String(now.getMilliseconds()).padStart(3, "0")}${zone}`
  )
}

/** Archive filename timestamp matching bash `%Y%m%d_%H%M%S_%3N`. */
export function formatArchiveStamp(now: Date): string {
  const ms = String(now.getMilliseconds()).padStart(3, "0")
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}_${ms}`
  )
}

/**
 * Guarantees strictly single-line, inert text: line breaks become `\\n`, NULs are dropped, and
 * every other control character becomes `\\u00XX`, so that a value can neither add a line nor
 * send an escape sequence to the terminal that shows the archive (OWASP: encode event data).
 */
export function escapeSingleLine(text: string): string {
  return text
    .replace(/\0/g, "")
    .replace(/\r\n/g, "\\n")
    .replace(/[\r\n]/g, "\\n")
    .replace(/[\u0001-\u001f\u007f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`)
}

function serializeFieldValue(value: unknown): string {
  if (typeof value === "string") {
    const clean = escapeSingleLine(value)
    return /[\s|"=]/.test(clean) ? JSON.stringify(clean) : clean
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value)
  }
  if (value === null || value === undefined) {
    return String(value)
  }
  if (value instanceof Error) {
    return JSON.stringify(escapeSingleLine(value.message))
  }
  try {
    return escapeSingleLine(JSON.stringify(value))
  } catch {
    return "\"[Unserializable]\""
  }
}

/**
 * Renders the details of an error as tokens of their own.
 *
 * The details are one fact — the name, the message, the code and the chain of the
 * causes — and a reader of a text line looks for each of them by its own name.
 */
function formatErrorDetails(value: unknown): string {
  if (typeof value !== "object" || value === null) return serializeFieldValue(value)
  const parts = Object.entries(value as Record<string, unknown>).map(
    ([k, v]) => `err.${escapeSingleLine(k)}=${serializeFieldValue(v)}`,
  )
  return parts.join(" ")
}

/** Renders optional structured fields as compact `k=v` tokens for text log lines. */
export function formatFields(fields: LogFields | undefined): string {
  if (!fields) return ""
  const entries = Object.entries(fields)
  if (entries.length === 0) return ""
  return entries
    .map(([k, v]) => (k === "err" ? formatErrorDetails(v) : `${escapeSingleLine(k)}=${serializeFieldValue(v)}`))
    .join(" ")
}

/**
 * The correlation keys that are set, as the tail of the text line: the trace first, then
 * the keys of the context, each of them only when it is set.
 */
function correlationTail(event: LogEvent): string {
  const parts = [`cmon_trace=${event.traceId}`]
  const keys: CorrelationKeys = event.correlation ?? {}
  for (const key of CONTEXT_KEYS) {
    const value = keys[key]
    if (value !== undefined) parts.push(`${key}=${escapeSingleLine(value)}`)
  }
  return parts.join(" | ")
}

/**
 * Formats a LogEvent in the canonical single-line pipe-delimited family format:
 * `YYYY-MM-DD HH:mm:ss | LEVEL    | module:func:line | USER | message [| event=<name> <fields>] [| err.stack=…] | cmon_trace=<id> [| cmon_session=…]`
 *
 * The name of the step comes directly after the message, before the other fields,
 * so that a reader finds it at the same place on every line (SRQ-CLG-014).
 */
export function formatFileLine(event: LogEvent): string {
  const level = event.level.padEnd(LEVEL_WIDTH)
  const caller = escapeColumn(escapeSingleLine(`${event.caller.module}:${event.caller.func}:${event.caller.line}`))
  // A message framed by blank lines for the console (a hook's refusal) starts no line of the
  // archive with an escaped line break: the frame is the console's, not the message's.
  const msg = escapeColumn(escapeSingleLine(event.message.replace(/^[\r\n]+|[\r\n]+$/g, "")))
  const tokens: string[] = []
  if (event.event !== undefined) tokens.push(`event=${serializeFieldValue(event.event)}`)
  const fieldsText = formatFields(event.fields)
  if (fieldsText) tokens.push(fieldsText)
  // The stack belongs to the archive of the run, never to the console (SRQ-CLG-013).
  if (event.error?.stack) tokens.push(`err.stack=${serializeFieldValue(event.error.stack)}`)
  const fieldsPart = tokens.length > 0 ? ` | ${escapeColumn(tokens.join(" "))}` : ""
  return `${formatTime(event.timestamp)} | ${level} | ${caller} | ${escapeColumn(escapeSingleLine(event.user))} | ${msg}${fieldsPart} | ${correlationTail(event)}`
}

/** Escapes the column separator of the text line, so that a value can never add a column. */
export function escapeColumn(text: string): string {
  return text.replace(/\|/g, "\\|")
}

/** Formats a LogEvent as a single JSON Lines (JSONL) object for machine consumers. */
export function formatJsonLine(event: LogEvent): string {
  const record: Record<string, unknown> = {
    ts: event.timestamp.toISOString(),
    level: event.level,
    program: event.program,
    pid: event.pid,
    caller: `${event.caller.module}:${event.caller.func}:${event.caller.line}`,
    user: event.user,
    cmon_trace: event.traceId,
    msg: event.message,
  }
  if (event.event !== undefined) record.event = event.event
  const keys: CorrelationKeys = event.correlation ?? {}
  for (const key of CONTEXT_KEYS) {
    const value = keys[key]
    if (value !== undefined) record[key] = value
  }
  // The stack belongs to the archive of the run, never to the console (SRQ-CLG-013).
  if (event.error?.stack) record.err_stack = event.error.stack
  if (event.fields && Object.keys(event.fields).length > 0) {
    record.fields = event.fields
  }
  try {
    return JSON.stringify(record)
  } catch {
    return JSON.stringify({ ...record, fields: "[Unserializable]" })
  }
}

/** Determines whether ANSI colors should be emitted for a stream. */
export function shouldUseColor(
  mode: ColorMode,
  stream: WritableLike,
  env: NodeJS.ProcessEnv,
): boolean {
  if (mode === "always") return true
  if (mode === "never") return false
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "" && env.FORCE_COLOR !== "0") {
    return true
  }
  return Boolean(stream.isTTY)
}

/** Minimal console representation matching the bash family, with optional ANSI color. */
export function formatConsoleLine(
  level: LogLevel,
  message: string,
  useColor = true,
  fields?: LogFields,
): string {
  const fieldsText = formatFields(fields)
  const body = fieldsText ? `${message} (${fieldsText})` : message
  if (!useColor) {
    if (level === "WARN") return `WARN: ${body}`
    if (level === "ERROR") return `ERR: ${body}`
    return body
  }
  switch (level) {
    case "WARN":
      return `${YELLOW}WARN:${RESET} ${body}`
    case "ERROR":
      return `${RED}ERR:${RESET} ${body}`
    case "SUCCESS":
      return `${GREEN}${body}${RESET}`
    case "DEBUG":
    case "TRACE":
      return `${DIM}${body}${RESET}`
    default:
      return body
  }
}
