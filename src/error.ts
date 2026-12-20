import { KNOWN_LOG_LEVELS, type LogFields, type LoggedError } from "./types.js"

/** The most levels of causes a line names; a deeper chain ends with "...". */
export const MAX_CAUSE_LEVELS = 5

/** The form of the name of a step: `<program>.<subject>.<outcome>` in lowercase words. */
export const EVENT_NAME_PATTERN = /^[a-z0-9_]+(\.[a-z0-9_]+){2,}$/

/** Whether a name of a step has the form the family expects. */
export function isValidEventName(name: string): boolean {
  return EVENT_NAME_PATTERN.test(name)
}

/** The first word of the events of a program: its name in lowercase, other characters as `_`. */
export function eventPrefixOf(program: string): string {
  return program.toLowerCase().replace(/[^a-z0-9_]/g, "_")
}

/** The message that names the wrong form of an event name. */
export function wrongEventNameMessage(name: string): string {
  return `the event name "${name}" does not have the form <program>.<subject>.<outcome>`
}

/** The message that names a level the library does not know, and the way out. */
export function rejectedLevelMessage(value: string): string {
  const known = KNOWN_LOG_LEVELS.join(", ")
  return `CMON_LOG_LEVEL has a value that is not a level: '${value}' - the way out: set CMON_LOG_LEVEL to one of ${known}`
}

function isErrorLike(value: unknown): value is Error {
  return value instanceof Error
}

/**
 * The chain of the causes of an error: `A: msg <- B: msg`.
 *
 * At most five levels are named; a deeper chain ends with "..." so that a reader
 * knows that there is more than the line shows.
 */
export function causeChain(error: Error): string | undefined {
  const parts: string[] = []
  let cause: unknown = (error as { cause?: unknown }).cause
  let deeper = false
  while (cause !== undefined && cause !== null) {
    if (parts.length >= MAX_CAUSE_LEVELS) {
      deeper = true
      break
    }
    if (isErrorLike(cause)) {
      parts.push(`${cause.name || "Error"}: ${cause.message}`)
      cause = (cause as { cause?: unknown }).cause
      continue
    }
    parts.push(`cause: ${String(cause)}`)
    break
  }
  if (parts.length === 0) return undefined
  return deeper ? `${parts.join(" <- ")} <- ...` : parts.join(" <- ")
}

/** The details of an error as a line names them. */
export function describeError(error: Error): LoggedError {
  const code = (error as NodeJS.ErrnoException).code
  const cause = causeChain(error)
  return {
    name: error.name || "Error",
    message: error.message,
    ...(typeof code === "string" && code.length > 0 ? { code } : {}),
    ...(cause ? { cause } : {}),
    ...(typeof error.stack === "string" && error.stack.length > 0 ? { stack: error.stack } : {}),
  }
}

/**
 * The details of an error as the fields of a line carry them.
 *
 * The stack is left out — it belongs to the archive of the run, not to the console
 * (SRQ-CLG-013).
 */
export function errorFields(error: LoggedError): LogFields {
  return {
    err: {
      name: error.name,
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.cause ? { cause: error.cause } : {}),
    },
  }
}

/**
 * The name of the step a call reports, taken from the field `event`.
 *
 * The name leaves the fields, because it is a column of its own on the line and a
 * top-level field of a JSON line (SRQ-CLG-014).
 */
export function splitEventName(fields: LogFields | undefined): {
  event?: string
  fields?: LogFields
} {
  if (!fields || fields.event === undefined) return { fields }
  const { event, ...rest } = fields
  const name = typeof event === "string" ? event : String(event)
  return { event: name, fields: Object.keys(rest).length > 0 ? rest : undefined }
}

/**
 * The error a call reports: the message itself, or the field `err`.
 *
 * The message of an error becomes the message of the line, so that a reader sees the
 * same text as the program; the details of the error travel as the field `err`, and
 * the stack stays apart, because it belongs to the archive of the run (SRQ-CLG-013).
 */
export function splitLoggedError(
  message: string | Error,
  fields: LogFields | undefined,
): { message: string; fields?: LogFields; error?: LoggedError } {
  const text = typeof message === "string" ? message : message.message
  const fromMessage = message instanceof Error ? message : undefined
  const fieldError = fields?.err instanceof Error ? fields.err : undefined
  const error = fromMessage ?? fieldError
  if (!error) return { message: text, fields }

  const described = describeError(error)
  const { err, ...rest } = fields ?? {}
  return {
    message: text,
    fields: { ...rest, ...errorFields(described) },
    error: described,
  }
}
