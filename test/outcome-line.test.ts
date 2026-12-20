import test from "node:test"
import assert from "node:assert/strict"
import { createLogger, MISSING_FIELD, type LogEvent } from "../src/index.js"
import { AT, testEnv } from "./helpers.js"

/**
 * The outcome line: one line per piece of work, written at its end, with every field the program
 * named at the start. A field the program never gave is written as `missing` and makes the line
 * a WARN; the work that is left without an outcome ends as `failed`.
 */

const FIELDS = ["path", "switched", "bytes_in", "bytes_out", "cuts", "cut_ids", "status"] as const

/** A logger of the program "gateway" that keeps its events in memory, on a clock of 40 ms a tick. */
function gatewayLogger(): { logger: ReturnType<typeof createLogger>; events: LogEvent[] } {
  const events: LogEvent[] = []
  let clock = AT.getTime()
  const logger = createLogger({
    name: "gateway",
    env: testEnv(),
    console: false,
    autoFinalize: false,
    now: () => new Date((clock += 40)),
    sinks: [{ name: "memory", minLevel: "TRACE", write: (event) => void events.push(event) }],
  })
  return { logger, events }
}

test("TST-CLG-017: the end of a piece of work writes one line with its event, every field of its list and its duration", () => {
  const { logger, events } = gatewayLogger()
  const line = logger.outcomeLine("call", FIELDS)
  line.set({ path: "/v1/messages", switched: true, bytes_in: 1200 })
  line.set({ bytes_out: 900, cuts: 2, cut_ids: "a1,b2" })
  line.set({ status: 200 })
  line.end("answered")

  assert.equal(events.length, 1, "exactly one line")
  const [event] = events
  assert.equal(event.level, "INFO")
  assert.equal(event.event, "gateway.call.answered")
  assert.equal(event.message, "call answered")
  assert.deepEqual(
    { ...event.fields, duration_ms: undefined },
    { path: "/v1/messages", switched: true, bytes_in: 1200, bytes_out: 900, cuts: 2, cut_ids: "a1,b2", status: 200, duration_ms: undefined },
  )
  assert.equal(event.fields?.duration_ms, 40, "the duration is measured by the library")
})

test("TST-CLG-017: a field that was never given is written as missing, and the line becomes a WARN that names it", () => {
  const { logger, events } = gatewayLogger()
  const line = logger.outcomeLine("call", FIELDS)
  line.set({ path: "/v1/messages", switched: false, bytes_in: 10, cut_ids: null, cuts: 0 })
  line.end("refused", { message: "REFUSED: the body is too large" })

  const [event] = events
  assert.equal(events.length, 1)
  assert.equal(event.level, "WARN", "a forgotten field raises an INFO line to WARN")
  assert.equal(event.fields?.bytes_out, MISSING_FIELD)
  assert.equal(event.fields?.status, MISSING_FIELD)
  assert.equal(event.fields?.cut_ids, null, "null is a field that does not apply, and it counts as given")
  assert.match(event.message, /^REFUSED: the body is too large \(fields not given: bytes_out, status\)$/)
})

test("TST-CLG-017: an ERROR stays an ERROR when a field is missing, and carries its error", () => {
  const { logger, events } = gatewayLogger()
  const line = logger.outcomeLine("call", ["path", "status"])
  line.set({ path: "/v1/messages" })
  line.end("failed", { level: "ERROR", message: "the next hop did not answer", err: new Error("ECONNREFUSED") })

  const [event] = events
  assert.equal(event.level, "ERROR")
  assert.equal(event.fields?.status, MISSING_FIELD)
  assert.equal(event.error?.message, "ECONNREFUSED")
})

test("TST-CLG-018: work that leaves its scope without an outcome ends as failed", () => {
  const { logger, events } = gatewayLogger()
  {
    using line = logger.outcomeLine("call", ["path"])
    line.set({ path: "/v1/messages" })
  }
  const [event] = events
  assert.equal(events.length, 1)
  assert.equal(event.level, "ERROR")
  assert.equal(event.event, "gateway.call.failed")
  assert.equal(event.message, "call ended without an outcome")
})

test("TST-CLG-018: a scope that ends after the outcome writes nothing more", () => {
  const { logger, events } = gatewayLogger()
  {
    using line = logger.outcomeLine("call", ["path"])
    line.set({ path: "/v1/messages" })
    line.end("answered")
  }
  assert.deepEqual(events.map((event) => event.event), ["gateway.call.answered"])
})

test("a second end writes a WARN and leaves the first line as it was", () => {
  const { logger, events } = gatewayLogger()
  const line = logger.outcomeLine("call", ["path"])
  line.set({ path: "/v1/messages" })
  line.end("answered")
  line.set({ path: "/changed" })
  line.end("refused")

  assert.deepEqual(events.map((event) => [event.level, event.event]), [
    ["INFO", "gateway.call.answered"],
    ["WARN", "gateway.call.ended_twice"],
  ])
  assert.equal(events[0].fields?.path, "/v1/messages")
})

test("the fields of the list are checked when the program is compiled", () => {
  const { logger } = gatewayLogger()
  const line = logger.outcomeLine("call", ["path"])
  // @ts-expect-error - a field that is not in the list does not compile.
  line.set({ pth: "/v1/messages" })
  line.end("answered")
})
