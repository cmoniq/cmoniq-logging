import { AsyncLocalStorage } from "node:async_hooks"

/**
 * The correlation keys of the family, with the same names in every language.
 * `cmon_trace` names the run, the other three name the session, the task and the
 * request inside it.
 */
export type CorrelationKey = "cmon_trace" | "cmon_session" | "cmon_task" | "cmon_request"

/** The correlation keys that carry a value. */
export type CorrelationKeys = Readonly<Partial<Record<CorrelationKey, string>>>

/** The keys of a context, in the order the text line writes them. */
export const CORRELATION_KEYS: readonly CorrelationKey[] = [
  "cmon_trace",
  "cmon_session",
  "cmon_task",
  "cmon_request",
]

/** The keys of a context that the text line writes after `cmon_trace`. */
export const CONTEXT_KEYS: readonly CorrelationKey[] = ["cmon_session", "cmon_task", "cmon_request"]

/** Characters a correlation value may hold: a value never breaks the line of the log. */
const SAFE_VALUE_PATTERN = /^[A-Za-z0-9._:@/-]+$/

/** The longest value a key may hold; a longer one is not written. */
const MAX_VALUE_LENGTH = 128

/**
 * Validates an externally supplied correlation value (from the environment or from a
 * context), the way `sanitizeTraceId` validates the trace: no control characters, no
 * pipe that would add a column, no oversized value.
 */
export function sanitizeCorrelationValue(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_VALUE_LENGTH) return undefined
  if (!SAFE_VALUE_PATTERN.test(trimmed)) return undefined
  return trimmed
}

/**
 * A session key names `<host>:<id>`; a value without that shape names no session and
 * is not written.
 */
export function sanitizeSessionKey(raw: string | undefined): string | undefined {
  const value = sanitizeCorrelationValue(raw)
  if (!value) return undefined
  const separator = value.indexOf(":")
  if (separator <= 0 || separator === value.length - 1) return undefined
  return value
}

/** The correlation keys that the environment of a program carries. */
export function correlationKeysFromEnv(env: NodeJS.ProcessEnv): CorrelationKeys {
  const keys: Record<string, string> = {}
  const session = sanitizeSessionKey(env.cmon_session)
  if (session) keys.cmon_session = session
  const task = sanitizeCorrelationValue(env.cmon_task)
  if (task) keys.cmon_task = task
  const request = sanitizeCorrelationValue(env.cmon_request)
  if (request) keys.cmon_request = request
  return keys
}

/** The keys of a context that carry a value, without the ones that are unset. */
export function definedKeys(keys: CorrelationKeys | undefined): CorrelationKeys {
  const out: Record<string, string> = {}
  if (!keys) return out
  for (const key of CORRELATION_KEYS) {
    const value = keys[key]
    if (value !== undefined) out[key] = value
  }
  return out
}

/** The context keys of a merge: the ones of the second part win, key by key. */
export function mergeCorrelationKeys(
  base: CorrelationKeys,
  override: CorrelationKeys,
): CorrelationKeys {
  return { ...definedKeys(base), ...definedKeys(override) }
}

/**
 * The context of the running code, empty outside a context. The store holds the keys
 * of the innermost context; the context of the caller is merged into it, so that an
 * inner context overrides the outer one, key by key.
 */
const contextStorage = new AsyncLocalStorage<CorrelationKeys>()

/** The correlation keys of the running context; empty when no context is running. */
export function currentContext(): CorrelationKeys {
  return contextStorage.getStore() ?? {}
}

/**
 * Runs `fn` inside a logging context: every line written within it carries the keys of
 * the context, also across `await`, without a change to the call that logs. An inner
 * context overrides the outer one, key by key.
 */
export function withContext<T>(keys: CorrelationKeys, fn: () => T): T {
  const merged = mergeCorrelationKeys(currentContext(), keys)
  return contextStorage.run(merged, fn)
}
