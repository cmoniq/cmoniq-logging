import { eventPrefixOf } from "./error.js"
import { LOG_LEVEL_WEIGHT, type LogLevel, type Logger, type OutcomeLine, type OutcomeLineEnd } from "./types.js"

/** The value an outcome line writes for a field of its list that the program never gave. */
export const MISSING_FIELD = "missing"

/**
 * Opens the outcome line of one piece of work: a call a service answers, a command it runs.
 *
 * The program names the fields of the line once, at the start, and gives each value where it
 * becomes known. The line is written once, at the end, with every field of the list, so that an
 * early way out cannot lose a field: a field the program never gave is written as `missing`, and
 * the line becomes a WARN that names it. A field that does not apply to this piece of work is
 * given as `null` and counts as given. The work that is left without an outcome ends as `failed`.
 */
export function openOutcomeLine<F extends string>(
  logger: Logger,
  subject: string,
  fields: readonly F[],
  nowMs: () => number,
): OutcomeLine<F> {
  const startedAt = nowMs()
  const given: Record<string, unknown> = {}
  let ended = false

  const end = (outcome: string, options: OutcomeLineEnd = {}): void => {
    const event = `${eventPrefixOf(logger.program)}.${subject}.${outcome}`
    if (ended) {
      // A second end is a defect of the caller; the first end already wrote the line.
      logger.warn(`the outcome line of "${subject}" was ended twice, the second time as "${outcome}"`, {
        event: `${eventPrefixOf(logger.program)}.${subject}.ended_twice`,
      })
      return
    }
    ended = true
    const missing = fields.filter((field) => !(field in given))
    const asked = options.level ?? "INFO"
    const level: LogLevel = missing.length > 0 && LOG_LEVEL_WEIGHT[asked] < LOG_LEVEL_WEIGHT.WARN ? "WARN" : asked
    const text = options.message ?? `${subject} ${outcome}`
    const message = missing.length > 0 ? `${text} (fields not given: ${missing.join(", ")})` : text
    const declared = Object.fromEntries(fields.map((field) => [field, field in given ? given[field] : MISSING_FIELD]))
    logger.clog(level, message, {
      event,
      ...declared,
      ...given,
      duration_ms: nowMs() - startedAt,
      ...(options.err ? { err: options.err } : {}),
    })
  }

  return {
    set(values: Partial<Record<F, unknown>>): void {
      if (ended) return
      // `undefined` means "not known yet"; `null` is the value of a field that does not apply.
      for (const [field, value] of Object.entries(values)) {
        if (value !== undefined) given[field] = value
      }
    },
    end,
    [Symbol.dispose](): void {
      if (!ended) end("failed", { level: "ERROR", message: `${subject} ended without an outcome` })
    },
  }
}
