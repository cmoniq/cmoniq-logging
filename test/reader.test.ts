import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { checkTraceStatus, createLogger, parseLogLine, withContext } from "../src/index.js"
import { AT, makeDir, testEnv } from "./helpers.js"

test("parseLogLine parses canonical text lines with escaped pipes, event names, and all correlation keys", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "reader",
    dir,
    now: () => AT,
    user: "a|b",
    env: testEnv({ cmon_trace: "TRACE_R1" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  withContext({ cmon_session: "host:s1", cmon_task: "task-9" }, () => {
    logger.warn("left | right", { event: "reader.parse.checked", count: 3 })
  })

  const raw = readFileSync(logger.archivePath, "utf8").trim()
  const parsed = parseLogLine(raw)
  assert.ok(parsed)
  assert.match(parsed.timestamp, /^2026-12-05 08:30:00\.000[+-]\d{2}:\d{2}$/)
  assert.equal(parsed.level, "WARN")
  assert.equal(parsed.user, "a|b")
  assert.equal(parsed.message, "left | right")
  assert.equal(parsed.event, "reader.parse.checked")
  assert.equal(parsed.fields, "count=3")
  assert.equal(parsed.traceId, "TRACE_R1")
  assert.deepEqual(parsed.correlation, { cmon_session: "host:s1", cmon_task: "task-9" })
})

test("parseLogLine parses JSONL lines and ignores non-log lines", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "jreader",
    logDir: dir,
    format: "jsonl",
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_JR1", cmon_task: "task-j" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.error("boom", { event: "jreader.job.failed", code: 500 })
  const raw = readFileSync(logger.archivePath, "utf8").trim()
  const parsed = parseLogLine(raw)
  assert.ok(parsed)
  assert.equal(parsed.level, "ERROR")
  assert.equal(parsed.message, "boom")
  assert.equal(parsed.event, "jreader.job.failed")
  assert.equal(parsed.traceId, "TRACE_JR1")
  assert.deepEqual(parsed.correlation, { cmon_task: "task-j" })
  assert.deepEqual(parsed.fields, { code: 500 })
  assert.equal(parseLogLine("not a log line"), undefined)
})

test("checkTraceStatus scans directories and files and returns highest severity for a trace", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "status",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_OK" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.info("all good")
  withContext({ cmon_trace: "TRACE_W" }, () => {
    logger.info("starting")
    logger.warn("careful")
  })
  withContext({ cmon_trace: "TRACE_E" }, () => {
    logger.warn("first warn")
    logger.error("then fail")
  })

  assert.equal(checkTraceStatus(logger.logDir, "TRACE_OK"), "SUCCESS")
  assert.equal(checkTraceStatus(logger.logDir, "TRACE_W"), "WARN")
  assert.equal(checkTraceStatus(logger.archivePath, "TRACE_E"), "ERROR")
  assert.equal(checkTraceStatus(logger.logDir, "TRACE_MISSING"), undefined)
})
