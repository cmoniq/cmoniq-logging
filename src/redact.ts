import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import type { LogEvent, LogFields, LoggedError } from "./types.js"

export const REDACTED = "[REDACTED]"

/** The message of an event whose redaction failed: none of its own text is written. */
export const REDACTION_FAILED = "[REDACTION FAILED]"

/**
 * Words that make a field key sensitive wherever they stand in it (`accessToken`, `db_pass`).
 * A key is compared word by word, so `promptTokens`, `passed` and `author` stay readable.
 *
 * The words of the personal data are here as well, so the three languages hide the same field
 * of a secret and of a person (SRQ-RDC-001).
 */
const SENSITIVE_KEY_WORDS: ReadonlySet<string> = new Set([
  "pass",
  "password",
  "passwd",
  "passphrase",
  "secret",
  "secrets",
  "token",
  "apikey",
  "auth",
  "authorization",
  "cookie",
  "cookies",
  "credential",
  "credentials",
  "email",
  "phone",
  "iban",
])

/** Neighbouring words that make a field key sensitive together (`apiKey`, `private_key`). */
const SENSITIVE_KEY_PAIRS: readonly (readonly [string, string])[] = [
  ["api", "key"],
  ["private", "key"],
  ["access", "key"],
  ["postal", "address"],
  ["home", "address"],
]

/** Splits a field key into its lowercase words: `XApiKey` and `x-api-key` both become `x api key`. */
export function splitKeyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0)
}

/** Whether the value of a field key is always masked by defaultRedact(). */
export function isSensitiveKey(key: string): boolean {
  const words = splitKeyWords(key)
  if (words.some((word) => SENSITIVE_KEY_WORDS.has(word))) return true
  return words.some((word, i) => SENSITIVE_KEY_PAIRS.some(([first, second]) => word === first && words[i + 1] === second))
}

/** The rule file bundled inside dist/src for standalone npm installs. */
const BUNDLED_REDACT_RULES_PATH = fileURLToPath(new URL("./redact-rules.tsv", import.meta.url))

/** The rule file that TypeScript, Python and bash share in the monorepo (SRQ-RDC-001). */
const MONOREPO_REDACT_RULES_PATH = fileURLToPath(new URL("../../../redactor/redact-rules.tsv", import.meta.url))

/** The rule file resolved for this install: monorepo source when present, else bundled dist copy. */
export const REDACT_RULES_PATH = existsSync(MONOREPO_REDACT_RULES_PATH)
  ? MONOREPO_REDACT_RULES_PATH
  : BUNDLED_REDACT_RULES_PATH

/** A rule of the shared rule file, compiled: its match is written as `before` + `[REDACTED]` + `after`. */
interface RedactRule {
  readonly name: string
  readonly pattern: RegExp
  /** The number of the group that holds `after`; `before` is always group 1. */
  readonly afterGroup: number
}

/** Matches a plain rule identifier (no whitespace or regex syntax) safe to quote in errors. */
const SAFE_RULE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** Counts the groups a pattern opens: every unescaped `(` outside `[...]` character classes. */
export function countGroups(pattern: string): number {
  let count = 0
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === "\\") {
      i++
    } else if (inClass) {
      if (ch === "]") inClass = false
    } else if (ch === "[") {
      inClass = true
      if (pattern[i + 1] === "^") i++
      if (pattern[i + 1] === "]") i++
    } else if (ch === "(") {
      // Non-capturing / lookaround groups `(?...)` do not capture, except named groups `(?<name>...)`.
      if (pattern[i + 1] === "?") {
        if (pattern[i + 2] === "<" && pattern[i + 3] !== "=" && pattern[i + 3] !== "!") {
          count++
        }
      } else {
        count++
      }
    }
  }
  return count
}

/**
 * The subject of a broken rule: the name of the rule when it is safe to quote, the line of the
 * file otherwise. A rule whose text is not a plain name is never quoted, so a broken rule file
 * cannot put its own text into the error that names it (SRQ-RDC-002).
 */
function ruleSubject(columns: readonly string[], lineNumber: number): string {
  return columns.length >= 2 && SAFE_RULE_NAME.test(columns[0])
    ? `the rule "${columns[0]}"`
    : `line ${lineNumber}`
}

/** Reads the shared rule file; each line becomes `(before)secret(after)` with the flags it names. */
export function loadRedactRules(path: string = REDACT_RULES_PATH): RedactRule[] {
  const rules: RedactRule[] = []
  const lines = readFileSync(path, "utf8").split("\n")
  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1
    const line = lines[index].replace(/\r$/, "")
    if (line.trim() === "" || line.startsWith("#")) continue
    const columns = line.split("\t")
    const subject = ruleSubject(columns, lineNumber)
    if (columns.length !== 5) {
      const unit = columns.length === 1 ? "column" : "columns"
      throw new Error(`${path}: ${subject} has ${columns.length} ${unit} instead of 5`)
    }
    const [name, flags, before, secret, after] = columns
    let pattern: RegExp
    try {
      // Wrap secret in a non-capturing group so alternation (e.g. `foo|bar`) stays scoped between before and after.
      pattern = new RegExp(`(${before})(?:${secret})(${after})`, flags === "i" ? "gi" : "g")
    } catch {
      // The reason of the broken pattern is named, the pattern itself is not: it is the secret
      // the redactor exists to hide (SRQ-RDC-002).
      throw new Error(`${path}: ${subject} has a pattern that is not a valid regular expression`)
    }
    rules.push({
      name,
      pattern,
      afterGroup: 2 + countGroups(before) + countGroups(secret),
    })
  }
  return rules
}

// Read on first use: a missing or broken file throws on every line, which the logger writes as
// [REDACTION FAILED] instead of the text - a log without its rules must not write secrets.
let redactRules: RedactRule[] | undefined

/** Masks a private key, then every secret the shared rule file describes. */
export function redactText(text: string): string {
  redactRules ??= loadRedactRules()
  let out = text.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    REDACTED,
  )
  for (const rule of redactRules) {
    out = out.replace(rule.pattern, (...match: string[]) => `${match[1]}${REDACTED}${match[rule.afterGroup] ?? ""}`)
  }
  return out
}

function serializeError(err: Error): Record<string, unknown> {
  const code = (err as NodeJS.ErrnoException).code
  return {
    name: err.name || "Error",
    message: redactText(err.message),
    ...(typeof code === "string" && code.length > 0 ? { code } : {}),
  }
}

function redactValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === "string") return redactText(value)
  if (value === null || typeof value !== "object") return value
  if (value instanceof Error) return serializeError(value)
  if (value instanceof Date) return value.toISOString()
  if (depth >= 4 || seen.has(value)) return "[Circular]"
  seen.add(value)

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen, depth + 1))
  }
  const copy: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    copy[key] = isSensitiveKey(key) ? REDACTED : redactValue(entry, seen, depth + 1)
  }
  return copy
}

function redactFields(fields: LogFields): LogFields {
  const seen = new WeakSet<object>()
  const copy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    copy[key] = isSensitiveKey(key) ? REDACTED : redactValue(value, seen, 0)
  }
  return copy
}

/**
 * Default zero-dependency redactor: masks sensitive field keys, preserves safe
 * Error metadata (`name`, `code`, redacted `message`), and scrubs inline secrets.
 */
export function defaultRedact(event: LogEvent): LogEvent {
  const message = redactText(event.message)
  const fields = event.fields ? redactFields(event.fields) : undefined
  // The details of an error carry the same text as the message and the stack, so they are
  // scrubbed as well — the stack reaches the archive, where a secret would still lie.
  let error = event.error
  if (error) {
    const redacted: LoggedError = {
      ...error,
      message: redactText(error.message),
      ...(error.stack ? { stack: redactText(error.stack) } : {}),
      ...(error.cause ? { cause: redactText(error.cause) } : {}),
    }
    error = redacted
  }
  if (message === event.message && fields === event.fields && error === event.error) return event
  return { ...event, message, ...(fields ? { fields } : {}), ...(error ? { error } : {}) }
}
