import { randomBytes } from "node:crypto"
import {
  CONTEXT_KEYS,
  currentContext,
  sanitizeCorrelationValue,
  sanitizeSessionKey,
  withContext,
  type CorrelationKeys,
} from "./correlation.js"
import { hexToTrace, traceToHex } from "./trace.js"

/**
 * The W3C headers that carry the correlation keys over HTTP.
 *
 * The trace travels in the `traceparent` and the other keys in the `baggage`. The trace id
 * of the log lines stays a ULID; only the header carries the 32 hex characters that W3C
 * wants. A request that arrives without the headers, or with headers that are malformed,
 * gives no key — never an exception, never a guess.
 */

/** The name of the header that carries the trace. */
export const TRACEPARENT_HEADER = "traceparent"

/** The name of the header that carries the other keys. */
export const BAGGAGE_HEADER = "baggage"

/** The version of the traceparent that this library writes. */
const TRACEPARENT_VERSION = "00"

/** The flags of the traceparent that this library writes: the trace is sampled. */
const TRACEPARENT_FLAGS = "01"

/** A traceparent of this library: the version, the trace, the span and the flags. */
const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/

/** The headers of a request — the shape of the headers of Node and of fetch. */
export type HeaderLookup = Record<string, string | string[] | undefined>

/** The headers that carry the correlation keys of a request. */
export interface W3cHeaders {
  /** The name of a header and its value — the shape of the headers of a request. */
  readonly [name: string]: string | undefined
  /** The trace of the run, in the W3C form — absent when there is no trace to carry. */
  readonly traceparent?: string
  /** The other keys of the context, in the W3C form — absent when no key is set. */
  readonly baggage?: string
}

/** The trace to carry, when the caller names one. */
export interface OutgoingHeadersOptions {
  /**
   * The trace to carry when the context names none.
   *
   * The trace of the context wins over this one: the lines of the caller carry the trace
   * of the context, and a header that carried another trace would break the tie between
   * the two sides of the request.
   */
  readonly trace?: string
}

/**
 * The headers that carry the correlation keys of the current context.
 *
 * The `traceparent` carries the trace of the context — or the given trace, when the
 * context names none. The `baggage` carries the other keys that are set, in the order
 * session, task, request, with the values percent-encoded. A trace that is not a ULID
 * cannot be carried by a traceparent, so the header is left out.
 */
export function outgoingHeaders(options: OutgoingHeadersOptions = {}): W3cHeaders {
  const keys = currentContext()
  const trace = keys.cmon_trace ?? options.trace
  const traceparent = trace ? traceparentOf(trace) : undefined
  const baggage = baggageOf(keys)
  return {
    ...(traceparent ? { traceparent } : {}),
    ...(baggage ? { baggage } : {}),
  }
}

/**
 * The correlation keys that the headers of a request carry.
 *
 * The trace of the `traceparent` becomes the trace of the context, the keys of the
 * `baggage` become the session, the task and the request. A header that is missing, or
 * that is malformed, gives no key: the function never throws and never guesses.
 */
export function contextFromHeaders(headers: HeaderLookup): CorrelationKeys {
  const trace = traceOfTraceparent(headerValue(headers, TRACEPARENT_HEADER))
  const keys = keysOfBaggage(headerValue(headers, BAGGAGE_HEADER))
  return trace ? { cmon_trace: trace, ...keys } : keys
}

/**
 * Runs `fn` inside the context that the headers of a request carry.
 *
 * Every line written within it carries the trace of the caller and the keys of the
 * caller, also across `await` and without a change to the call that logs.
 */
export function withRequestContext<T>(headers: HeaderLookup, fn: () => T): T {
  return withContext(contextFromHeaders(headers), fn)
}

/** The traceparent that carries the trace — absent when the trace is not a ULID. */
function traceparentOf(trace: string): string | undefined {
  const hex = traceToHex(trace)
  if (!hex) return undefined
  const span = randomBytes(8).toString("hex")
  return `${TRACEPARENT_VERSION}-${hex}-${span}-${TRACEPARENT_FLAGS}`
}

/** The trace of a traceparent — absent when the header is missing or malformed. */
function traceOfTraceparent(value: string | undefined): string | undefined {
  if (!value) return undefined
  const match = TRACEPARENT_PATTERN.exec(value.trim())
  if (!match) return undefined
  const hex = match[1] as string
  // W3C forbids a trace id of nothing but zeros.
  if (/^0+$/.test(hex)) return undefined
  return hexToTrace(hex)
}

/** The baggage that carries the other keys — absent when no key is set. */
function baggageOf(keys: CorrelationKeys): string | undefined {
  const parts: string[] = []
  for (const key of CONTEXT_KEYS) {
    const value = keys[key]
    if (!value) continue
    parts.push(`${key}=${encodeURIComponent(value)}`)
  }
  return parts.length > 0 ? parts.join(",") : undefined
}

/** The keys of a baggage — the ones that are malformed are left out. */
function keysOfBaggage(value: string | undefined): CorrelationKeys {
  const keys: Record<string, string> = {}
  if (!value) return keys
  for (const part of value.split(",")) {
    const separator = part.indexOf("=")
    if (separator <= 0) continue
    const name = part.slice(0, separator).trim()
    let decoded: string
    try {
      decoded = decodeURIComponent(part.slice(separator + 1).trim())
    } catch {
      continue
    }
    if (name === "cmon_session") {
      const session = sanitizeSessionKey(decoded)
      if (session) keys.cmon_session = session
    } else if (name === "cmon_task") {
      const task = sanitizeCorrelationValue(decoded)
      if (task) keys.cmon_task = task
    } else if (name === "cmon_request") {
      const request = sanitizeCorrelationValue(decoded)
      if (request) keys.cmon_request = request
    }
  }
  return keys
}

/** The value of a header — the first one, when the header holds many. */
function headerValue(headers: HeaderLookup, name: string): string | undefined {
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue
    if (typeof value === "string") return value
    if (Array.isArray(value) && typeof value[0] === "string") return value[0]
  }
  return undefined
}
