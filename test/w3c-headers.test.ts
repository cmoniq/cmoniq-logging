import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  BAGGAGE_HEADER,
  TRACEPARENT_HEADER,
  contextFromHeaders,
  createLogger,
  hexToTrace,
  newTraceId,
  outgoingHeaders,
  traceToHex,
  withContext,
  withRequestContext,
} from "../src/index.js"
import { AT, makeDir, testEnv } from "./helpers.js"

/**
 * The W3C headers of a request — the traceparent and the baggage.
 *
 * The trace of the run travels in the traceparent and the other keys in the baggage, so
 * that the lines of the caller and the lines of the server carry the same trace. A
 * header that is missing or malformed gives no key and never an exception.
 * Proves TST-CLG-012.
 */

/** The lines of the archive of a logger. */
function archiveLines(logger: { archivePath: string }): string[] {
  return readFileSync(logger.archivePath, "utf8").split("\n").filter((line) => line.length > 0)
}

/** A logger that writes into the archive of the test and nowhere else. */
function archiveLogger(t: TestContext) {
  const logger = createLogger({
    name: "served",
    dir: makeDir(t),
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  return logger
}

test("TST-CLG-012: the trace of the context round-trips through the traceparent", () => {
  const trace = newTraceId(new Date(2026, 11, 5, 8, 30, 0, 0))
  const headers = withContext({ cmon_trace: trace }, () => outgoingHeaders())

  assert.ok(headers.traceparent, "the traceparent is written")
  const parts = headers.traceparent.split("-")
  assert.equal(parts[0], "00", "the version of the traceparent is written")
  assert.equal(parts[1], traceToHex(trace), "the trace travels as 32 hex characters")
  assert.match(parts[2] as string, /^[0-9a-f]{16}$/, "the span id is 16 hex characters")
  assert.equal(parts[3], "01", "the flags are written")

  const keys = contextFromHeaders(headers)
  assert.equal(keys.cmon_trace, trace, "the trace comes back as the same ULID")
  assert.equal(hexToTrace(traceToHex(trace) as string), trace, "the conversion round-trips")
})

test("TST-CLG-012: the other keys travel in the baggage, percent-encoded", () => {
  const headers = withContext(
    { cmon_session: "host:abc123", cmon_task: "task-7", cmon_request: "req-9" },
    () => outgoingHeaders(),
  )

  assert.equal(
    headers.baggage,
    "cmon_session=host%3Aabc123,cmon_task=task-7,cmon_request=req-9",
    "the keys travel in the order of the line and the values are percent-encoded",
  )

  const keys = contextFromHeaders(headers)
  assert.equal(keys.cmon_session, "host:abc123")
  assert.equal(keys.cmon_task, "task-7")
  assert.equal(keys.cmon_request, "req-9")
})

test("TST-CLG-012: a header that is missing or malformed gives no key and no exception", () => {
  assert.deepEqual(contextFromHeaders({}), {}, "no header gives no key")
  assert.deepEqual(contextFromHeaders({ [TRACEPARENT_HEADER]: "nonsense" }), {})
  assert.deepEqual(contextFromHeaders({ [TRACEPARENT_HEADER]: "00-abc-def-01" }), {})
  assert.deepEqual(
    contextFromHeaders({ [TRACEPARENT_HEADER]: "00-" + "0".repeat(32) + "-0123456789abcdef-01" }),
    {},
    "a trace of nothing but zeros is no trace",
  )
  assert.deepEqual(contextFromHeaders({ [BAGGAGE_HEADER]: "cmon_task" }), {})
  assert.deepEqual(contextFromHeaders({ [BAGGAGE_HEADER]: "cmon_task=%E0%A4%A" }), {})
  assert.deepEqual(
    contextFromHeaders({ [BAGGAGE_HEADER]: "other_key=1,cmon_session=host" }),
    {},
    "a session without its host names no session",
  )
})

test("TST-CLG-012: the lines of a served request carry the trace of the caller", (t) => {
  const logger = archiveLogger(t)
  const trace = newTraceId(new Date(2026, 11, 5, 8, 30, 1, 0))

  const headers = withContext({ cmon_trace: trace }, () => outgoingHeaders())
  withRequestContext(headers, () => {
    logger.info("the request is served")
  })

  const line = archiveLines(logger)[0] ?? ""
  assert.ok(line.includes(`| cmon_trace=${trace}`), `the line carries the trace of the caller: ${line}`)
})
