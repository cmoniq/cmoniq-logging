import { randomBytes } from "node:crypto"

/** Crockford Base32 alphabet (excludes I, L, O, U). */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

/** The value of every character of the alphabet — the way back of the encoding. */
const CROCKFORD_VALUES: ReadonlyMap<string, number> = new Map(
  [...CROCKFORD, ...CROCKFORD.toLowerCase()].map((char, index) => [
    char,
    index >= CROCKFORD.length ? index - CROCKFORD.length : index,
  ]),
)
const TIME_LENGTH = 10
const RANDOM_LENGTH = 16
const MAX_TRACE_LENGTH = 128

/** Allowed characters for an externally supplied `cmon_trace` environment value. */
const SAFE_TRACE_PATTERN = /^[A-Za-z0-9._:-]+$/

/** Monotonic state so IDs generated within the same millisecond still sort strictly in order. */
let lastTimeMs = -1
let lastRandom = new Uint8Array(RANDOM_LENGTH)

function encodeTime(value: number): string {
  let rest = Math.max(0, Math.floor(value))
  let encoded = ""
  for (let i = 0; i < TIME_LENGTH; i++) {
    encoded = CROCKFORD[rest % 32] + encoded
    rest = Math.floor(rest / 32)
  }
  return encoded
}

function encodeRandom(digits: Uint8Array): string {
  let out = ""
  for (let i = 0; i < RANDOM_LENGTH; i++) {
    out += CROCKFORD[digits[i] & 31]
  }
  return out
}

function incrementRandom(digits: Uint8Array): boolean {
  for (let i = RANDOM_LENGTH - 1; i >= 0; i--) {
    if (digits[i] < 31) {
      digits[i] += 1
      return true
    }
    digits[i] = 0
  }
  return false
}

/**
 * Generates a 26-character monotonic ULID (Crockford Base32).
 * Compatible with bash `ulid` and sortable chronologically across processes.
 */
export function newTraceId(now: Date = new Date()): string {
  const ms = now.getTime()
  if (ms === lastTimeMs) {
    if (!incrementRandom(lastRandom)) {
      // Overflow within same ms (1 in 2^80): fall back to fresh random digits.
      const fresh = randomBytes(RANDOM_LENGTH)
      for (let i = 0; i < RANDOM_LENGTH; i++) lastRandom[i] = fresh[i] & 31
    }
  } else {
    lastTimeMs = ms
    const fresh = randomBytes(RANDOM_LENGTH)
    for (let i = 0; i < RANDOM_LENGTH; i++) lastRandom[i] = fresh[i] & 31
  }
  return encodeTime(ms) + encodeRandom(lastRandom)
}

/**
 * The 32 hex characters of a trace id — the form that W3C wants.
 *
 * A ULID is 128 bits: 48 bits of time and 80 bits of randomness. The trace id of the log
 * lines stays a ULID; only the header carries the hex form. A trace that is not a ULID has
 * no hex form, and the header that would carry it is left out.
 */
export function traceToHex(trace: string): string | undefined {
  if (trace.length !== TIME_LENGTH + RANDOM_LENGTH) return undefined
  let value = 0n
  for (const char of trace) {
    const digit = CROCKFORD_VALUES.get(char)
    if (digit === undefined) return undefined
    value = value * 32n + BigInt(digit)
  }
  // 26 characters of base 32 are 130 bits: the two highest bits of a ULID are zero.
  if (value >= 1n << 128n) return undefined
  return value.toString(16).padStart(32, "0")
}

/**
 * The ULID of 32 hex characters — the trace id of the log lines.
 *
 * This is the way back of `traceToHex`: a trace id that became hex becomes the same trace
 * id again. Hex that was never a trace id gives no trace id.
 */
export function hexToTrace(hex: string): string | undefined {
  if (!/^[0-9a-f]{32}$/i.test(hex)) return undefined
  const value = BigInt(`0x${hex.toLowerCase()}`)
  let out = ""
  for (let index = 0; index < TIME_LENGTH + RANDOM_LENGTH; index++) {
    const shift = BigInt(5 * (TIME_LENGTH + RANDOM_LENGTH - 1 - index))
    out += CROCKFORD[Number((value >> shift) & 31n)]
  }
  return out
}

/**
 * Validates an externally provided trace ID (e.g. from `process.env.cmon_trace`).
 * Rejects empty strings, whitespace, control characters, pipes, and oversized values
 * so untrusted env values cannot forge or corrupt log lines.
 */
export function sanitizeTraceId(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_TRACE_LENGTH) return undefined
  if (!SAFE_TRACE_PATTERN.test(trimmed)) return undefined
  return trimmed
}
