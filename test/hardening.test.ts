import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  configureLogger,
  createLogger,
  getLogger,
  resetDefaultLogger,
  type LogEvent,
} from "../src/index.js"

const AT = new Date(2026, 11, 5, 8, 30, 0, 0)

function makeDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "cmon-logging-harden-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("severity scanner never false-positives on '| ERROR    |' or '\"level\":\"ERROR\"' inside INFO messages", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "nofp",
    dir,
    now: () => AT,
    env: { USER: "tester" },
    console: false,
    autoFinalize: false,
  })
  logger.info('saw literal "| ERROR    |" and {"level":"ERROR"} in payload')
  logger.close()

  assert.equal(basename(logger.archivePath), "20261205_083000_000_nofp.log")
  assert.equal(logger.highestSeverity, "NONE")
})

test("streaming severity scanner detects child ERROR past 64 KiB chunk boundary in constant memory", (t) => {
  const dir = makeDir(t)
  const parent = createLogger({
    name: "big",
    dir,
    now: () => AT,
    env: { USER: "tester" },
    console: false,
    autoFinalize: false,
  })
  const pad = "x".repeat(500)
  for (let i = 0; i < 160; i++) {
    parent.info(`filler ${i} ${pad}`)
  }

  const child = createLogger({
    name: "child",
    env: { ...parent.childEnv(), USER: "tester" },
    now: () => AT,
    console: false,
    autoFinalize: false,
  })
  child.error("late failure past 80 KiB")
  child.close()

  parent.close()
  assert.equal(basename(parent.archivePath), "20261205_083000_000_big_ERROR.log")
})

test("autoFinalize runs even when a CLI calls process.exit(1) directly", (t) => {
  const dir = makeDir(t)
  const distIndex = fileURLToPath(new URL("../src/index.js", import.meta.url))
  const script = join(dir, "exit-early.mjs")
  writeFileSync(
    script,
    [
      `import { createLogger } from ${JSON.stringify(distIndex)}`,
      `const log = createLogger({ name: "exitcli", dir: ${JSON.stringify(dir)}, console: false })`,
      `log.error("fatal error before explicit process.exit")`,
      `process.exit(1)`,
    ].join("\n"),
  )

  const res = spawnSync(process.execPath, [script], { encoding: "utf8" })
  assert.equal(res.status, 1)
  const clogDir = join(dir, "_clog")
  const errorFiles = readFileSync(join(clogDir, "exitcli_csummary.log"), "utf8")
  assert.match(errorFiles, /fatal error before explicit process\.exit/)
  const renamed = spawnSync("sh", ["-c", `ls "${clogDir}"/*_exitcli_ERROR.log`], { encoding: "utf8" })
  assert.equal(renamed.status, 0, "expected *_exitcli_ERROR.log after process.exit(1)")
})

test("atomic reservation prevents same-millisecond filename collisions and removes unused empty archives on close", (t) => {
  const dir = makeDir(t)
  const a = createLogger({ name: "same", dir, now: () => AT, pid: 1001, env: { USER: "t" }, console: false, autoFinalize: false })
  const b = createLogger({ name: "same", dir, now: () => AT, pid: 1002, env: { USER: "t" }, console: false, autoFinalize: false })
  assert.notEqual(a.archivePath, b.archivePath)

  a.info("only a logs")
  a.close()
  b.close()

  assert.ok(existsSync(a.archivePath))
  assert.ok(!existsSync(b.archivePath), "empty unused archive is cleaned up on close()")
})

test("extended redactor masks GitLab PAT, AWS key, PEM private key, JWT, and preserves Error name/code", (t) => {
  const events: LogEvent[] = []
  const logger = createLogger({
    name: "extsec",
    file: false,
    console: false,
    now: () => AT,
    env: { USER: "tester" },
    sinks: [{ name: "mem", write: (e) => events.push(e) }],
  })

  const err = Object.assign(new Error("failed with glpat-abcdef1234567890abcd"), { code: "ENOENT" })
  logger.error(
    "keys AKIAIOSFODNN7EXAMPLE eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U -----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN\n-----END PRIVATE KEY-----",
    { err },
  )
  logger.close()

  assert.equal(events.length, 1)
  assert.doesNotMatch(events[0].message, /AKIAIOSFODNN7EXAMPLE|dozjgNryP4J3jVm|MIIEvQIBADAN/)
  const serializedErr = events[0].fields?.err as Record<string, unknown>
  assert.equal(serializedErr.name, "Error")
  assert.equal(serializedErr.code, "ENOENT")
  assert.equal(serializedErr.message, "failed with [REDACTED]")
})

test("retention cleanup throttles scans within cleanupIntervalMs and runs again after the interval", (t) => {
  const dir = makeDir(t)
  const clogDir = join(dir, "_clog")
  const first = createLogger({
    name: "thr",
    dir,
    now: () => AT,
    cleanupIntervalMs: 60_000,
    env: { USER: "tester" },
    console: false,
    autoFinalize: false,
  })
  first.close()

  // Drop an expired file 10 seconds later — within the 60s throttle window it is skipped.
  const stale = join(clogDir, "20260101_000000_000_stale.log")
  writeFileSync(stale, "old\n")
  const oldTime = new Date(AT.getTime() - 40 * 24 * 60 * 60 * 1000)
  utimesSync(stale, oldTime, oldTime)

  const withinWindow = createLogger({
    name: "thr",
    dir,
    now: () => new Date(AT.getTime() + 10_000),
    cleanupIntervalMs: 60_000,
    env: { USER: "tester" },
    console: false,
    autoFinalize: false,
  })
  withinWindow.close()
  assert.ok(existsSync(stale), "throttled cleanup skipped redundant scan within interval")

  const afterWindow = createLogger({
    name: "thr",
    dir,
    now: () => new Date(AT.getTime() + 120_000),
    cleanupIntervalMs: 60_000,
    env: { USER: "tester" },
    console: false,
    autoFinalize: false,
  })
  afterWindow.close()
  assert.ok(!existsSync(stale), "cleanup ran once interval elapsed")
})

test("configureLogger replaces the shared singleton cleanly", (t) => {
  t.after(() => resetDefaultLogger())
  const first = configureLogger({ name: "first", file: false, console: false })
  assert.equal(getLogger().program, "first")
  const second = configureLogger({ name: "second", file: false, console: false })
  assert.equal(getLogger().program, "second")
  assert.notEqual(first, second)
})
