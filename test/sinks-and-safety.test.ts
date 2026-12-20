import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  createJsonlSink,
  createLogger,
  newTraceId,
  REDACTED,
  sanitizeTraceId,
  type LogEvent,
  type WritableLike,
} from "../src/index.js"

const AT = new Date(2026, 11, 5, 8, 30, 0, 0)

function makeDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "cmon-logging-safety-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function memoryStream(isTTY = false): WritableLike & { output: () => string } {
  let buf = ""
  return {
    isTTY,
    write(chunk: string) {
      buf += chunk
      return true
    },
    output: () => buf,
  }
}

test("secret redaction masks sensitive field keys and inline tokens by default", (t) => {
  const dir = makeDir(t)
  const stderr = memoryStream(false)
  const logger = createLogger({
    name: "sec",
    dir,
    now: () => AT,
    env: { USER: "tester", cmon_trace: "TRACE_SEC" },
    consoleStream: stderr,
    color: "never",
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.info("auth Bearer eyJhbGciOiJIUzI1NiJ9.supersecret and https://alice:hunter2@git.local/repo", {
    apiKey: "sk-123456789012345678901234",
    nested: { password: "secret-value", safe: "ok" },
    repo: "simon_ide",
  })

  const archive = readFileSync(logger.archivePath, "utf8")
  assert.doesNotMatch(archive, /supersecret/)
  assert.doesNotMatch(archive, /hunter2/)
  assert.doesNotMatch(archive, /sk-1234567890/)
  assert.doesNotMatch(archive, /secret-value/)
  assert.match(archive, /\[REDACTED\]/)
  assert.match(archive, /repo=simon_ide/)
  assert.doesNotMatch(stderr.output(), /supersecret|hunter2|sk-1234567890|secret-value/)
  assert.equal(REDACTED, "[REDACTED]")
})

test("newlines in messages and fields are escaped so text archives stay strictly single-line", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "ml",
    dir,
    now: () => AT,
    env: { USER: "tester", cmon_trace: "TRACE_ML" },
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.error("line one\nline two\r\nline three", { stack: "at foo\nat bar" })
  const lines = readFileSync(logger.archivePath, "utf8").trim().split("\n")
  assert.equal(lines.length, 1)
  assert.match(lines[0], /line one\\nline two\\nline three/)
  assert.match(lines[0], /cmon_trace=TRACE_ML$/)
})

test("level filtering separates consoleLevel from fileLevel and respects CMON_LOG_LEVEL", (t) => {
  const dir = makeDir(t)
  const stderr = memoryStream(false)
  const logger = createLogger({
    name: "lvl",
    dir,
    now: () => AT,
    env: { USER: "tester" },
    consoleStream: stderr,
    color: "never",
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.trace("trace-msg")
  logger.debug("debug-msg")
  logger.info("info-msg")

  // Default: consoleLevel=INFO, fileLevel=DEBUG
  assert.doesNotMatch(stderr.output(), /trace-msg|debug-msg/)
  assert.match(stderr.output(), /info-msg/)
  const fileText = readFileSync(logger.archivePath, "utf8")
  assert.doesNotMatch(fileText, /trace-msg/)
  assert.match(fileText, /debug-msg/)
  assert.match(fileText, /info-msg/)

  const stderrEnv = memoryStream(false)
  const warnOnly = createLogger({
    name: "envlvl",
    file: false,
    env: { USER: "tester", CMON_LOG_LEVEL: "WARN" },
    consoleStream: stderrEnv,
    color: "never",
  })
  warnOnly.info("hidden")
  warnOnly.warn("visible")
  assert.doesNotMatch(stderrEnv.output(), /hidden/)
  assert.match(stderrEnv.output(), /WARN: visible/)
})

test("an unknown CMON_LOG_LEVEL is named once and the run goes on with the default threshold", (t) => {
  const dir = makeDir(t)
  const stderr = memoryStream(false)
  const logger = createLogger({
    name: "badlvl",
    dir,
    now: () => AT,
    env: { USER: "tester", CMON_LOG_LEVEL: "NOTICE" },
    consoleStream: stderr,
    color: "never",
    autoFinalize: false,
  })
  t.after(() => logger.close())

  const lines = readFileSync(logger.archivePath, "utf8").trim().split("\n")
  const rejections = lines.filter((line) => line.includes("event=badlvl.log.level.rejected"))
  assert.equal(rejections.length, 1)
  assert.match(rejections[0], /\|\s+WARN\s+\|/)
  assert.match(rejections[0], /value=NOTICE/)
  assert.match(rejections[0], /known=TRACE,DEBUG,INFO,SUCCESS,WARN,ERROR,SILENT/)
  assert.match(rejections[0], /console_level=INFO/)
  assert.match(rejections[0], /file_level=DEBUG/)
  assert.match(
    stderr.output(),
    /WARN: CMON_LOG_LEVEL has a value that is not a level: 'NOTICE' - the way out: set CMON_LOG_LEVEL to one of TRACE, DEBUG, INFO, SUCCESS, WARN, ERROR, SILENT/,
  )

  // The run goes on with the default threshold: the level of the program is unchanged.
  logger.info("after the rejection")
  assert.match(stderr.output(), /after the rejection/)
})

test("NO_COLOR disables ANSI escape sequences even on a TTY stream", (t) => {
  const stderr = memoryStream(true)
  const logger = createLogger({
    name: "color",
    file: false,
    consoleStream: stderr,
    env: { USER: "tester", NO_COLOR: "1" },
  })
  logger.warn("plain warning")
  assert.equal(stderr.output(), "WARN: plain warning\n")
})

test("scoped child() merges fields, shares traceId, and does not close parent", (t) => {
  const events: LogEvent[] = []
  const parent = createLogger({
    name: "svc",
    file: false,
    console: false,
    now: () => AT,
    env: { USER: "tester", cmon_trace: "TRACE_CHILD" },
    fields: { service: "reqcoon" },
    sinks: [{ name: "mem", write: (e) => events.push(e) }],
  })
  const sub = parent.child({ component: "sync" })
  sub.info("synced", { count: 3 })
  sub.close() // must not close root

  parent.info("still open")
  parent.close()

  assert.equal(events.length, 2)
  assert.deepEqual(events[0].fields, { service: "reqcoon", component: "sync", count: 3 })
  assert.equal(events[0].traceId, "TRACE_CHILD")
  assert.deepEqual(events[1].fields, { service: "reqcoon" })
})

test("JSONL format and standalone createJsonlSink emit valid machine-readable JSON Lines with rotation", (t) => {
  const dir = makeDir(t)
  const jsonlPath = join(dir, "events.jsonl")
  const logger = createLogger({
    name: "jsonapp",
    logDir: dir,
    format: "jsonl",
    now: () => AT,
    env: { USER: "tester", cmon_trace: "TRACE_JSON" },
    console: false,
    sinks: [createJsonlSink({ path: jsonlPath, maxBytes: 120 })],
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.info("first event", { step: 1 })
  logger.warn("second event", { step: 2 })
  logger.close()

  assert.equal(basename(logger.archivePath), "20261205_083000_000_jsonapp_WARN.jsonl")
  const lines = readFileSync(logger.archivePath, "utf8").trim().split("\n")
  // Two logged lines and the end line of the run (SRQ-CLG-016).
  assert.equal(lines.length, 3)
  const parsed = JSON.parse(lines[0])
  assert.equal(parsed.level, "INFO")
  assert.equal(parsed.cmon_trace, "TRACE_JSON")
  assert.deepEqual(parsed.fields, { step: 1 })

  // Standalone jsonl sink rotated when exceeding 120 bytes.
  assert.ok(existsSync(join(dir, "events.1.jsonl")))
  assert.ok(existsSync(jsonlPath))
})

test("summary rotates when exceeding maxSummaryBytes", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "rot",
    dir,
    now: () => AT,
    env: { USER: "tester", cmon_trace: "TRACE_ROT" },
    console: false,
    maxSummaryBytes: 80,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.info("first summary line with enough length to exceed eighty bytes easily")
  logger.info("second summary line triggers rotation")

  const rotated = join(dir, "_clog", "rot_csummary.1.log")
  assert.ok(existsSync(rotated))
  assert.match(readFileSync(rotated, "utf8"), /first summary line/)
  assert.match(readFileSync(logger.summaryPath, "utf8"), /second summary line/)
})

test("monotonic ULIDs sort strictly within the same millisecond and sanitizeTraceId rejects injection", () => {
  const ids = Array.from({ length: 10 }, () => newTraceId(AT))
  for (let i = 1; i < ids.length; i++) {
    assert.ok(ids[i] > ids[i - 1], `expected ${ids[i]} > ${ids[i - 1]}`)
  }
  assert.equal(sanitizeTraceId("01J8ZC5M4K9W6R7T8Q9V0X1Y2Z"), "01J8ZC5M4K9W6R7T8Q9V0X1Y2Z")
  assert.equal(sanitizeTraceId("bad\nINJECTED | ERROR"), undefined)
  assert.equal(sanitizeTraceId("   "), undefined)
})

test("sink errors are isolated via onSinkError and Symbol.dispose finalizes cleanly", (t) => {
  const dir = makeDir(t)
  const errors: string[] = []
  let finalizedPath = ""
  {
    using logger = createLogger({
      name: "disp",
      dir,
      now: () => AT,
      env: { USER: "tester" },
      console: false,
      autoFinalize: false,
      sinks: [
        {
          name: "exploding",
          write() {
            throw new Error("boom")
          },
        },
      ],
      onSinkError: (_err, sinkName) => errors.push(sinkName),
    })
    logger.warn("survives failing sink")
    finalizedPath = logger.archivePath
  }
  // The end line of the run reaches the failing sink too (SRQ-CLG-016).
  assert.deepEqual(errors, ["exploding", "exploding"])
  const renamed = finalizedPath.replace(/\.log$/, "_WARN.log")
  assert.ok(existsSync(renamed))
})

test("real spawned Node child process shares parent archive and escalates parent rename on close", (t) => {
  const dir = makeDir(t)
  const distIndex = fileURLToPath(new URL("../src/index.js", import.meta.url))
  const childScript = join(dir, "child.mjs")
  writeFileSync(
    childScript,
    [
      `import { createLogger } from ${JSON.stringify(distIndex)}`,
      `const log = createLogger({ name: "spawned-child", console: false, autoFinalize: false })`,
      `log.error("boom from real subprocess", { exitCode: 1 })`,
      `log.close()`,
    ].join("\n"),
  )

  const parent = createLogger({
    name: "real-parent",
    dir,
    now: () => AT,
    env: { ...process.env, USER: "tester" },
    console: false,
    autoFinalize: false,
  })
  parent.info("before spawn")
  execFileSync(process.execPath, [childScript], { env: parent.childEnv() })
  parent.info("after spawn")
  parent.close()

  assert.equal(basename(parent.archivePath), "20261205_083000_000_real-parent_ERROR.log")
  const content = readFileSync(parent.archivePath, "utf8")
  assert.match(content, /before spawn/)
  assert.match(content, /boom from real subprocess \| exitCode=1 \| cmon_trace=/)
  assert.match(content, /after spawn/)
  // All 3 lines share the exact same traceId!
  const lines = content.trim().split("\n")
  // Three logged lines and the end line of the parent run (SRQ-CLG-016).
  assert.equal(lines.length, 4)
  for (const line of lines) {
    assert.ok(line.endsWith(`cmon_trace=${parent.traceId}`), `trace mismatch in: ${line}`)
  }
})

test("default consoleStream writes to process.stderr (never process.stdout) and restores Error.prepareStackTrace", (t) => {
  const dir = makeDir(t)
  const origStderr = process.stderr.write.bind(process.stderr)
  const origStdout = process.stdout.write.bind(process.stdout)
  let stderrBuf = ""
  let stdoutBuf = ""
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderrBuf += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof process.stderr.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdoutBuf += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof process.stdout.write
  const sentinel = (_err: Error, frames: NodeJS.CallSite[]) => frames
  const origPrepare = Error.prepareStackTrace
  Error.prepareStackTrace = sentinel
  t.after(() => {
    process.stderr.write = origStderr
    process.stdout.write = origStdout
    Error.prepareStackTrace = origPrepare
  })

  const logger = createLogger({
    name: "streams",
    dir,
    now: () => AT,
    env: { USER: "tester" },
    color: "never",
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.info("to stderr only")
  assert.equal(stderrBuf, "to stderr only\n")
  assert.equal(stdoutBuf, "")
  assert.equal(Error.prepareStackTrace, sentinel)
})

test("unwritable logDir degrades gracefully via onSinkError without crashing console logging", (t) => {
  const dir = makeDir(t)
  const blockerFile = join(dir, "not-a-directory")
  writeFileSync(blockerFile, "x")
  const stderr = memoryStream(false)
  const sinkErrors: string[] = []

  const logger = createLogger({
    name: "ro",
    logDir: join(blockerFile, "nested"),
    consoleStream: stderr,
    color: "never",
    env: { USER: "tester" },
    onSinkError: (_err, name) => sinkErrors.push(name),
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.error("still logged to stderr")
  assert.deepEqual(sinkErrors, ["clog-file"])
  assert.equal(logger.archivePath, "")
  assert.equal(stderr.output(), "ERR: still logged to stderr\n")
})
