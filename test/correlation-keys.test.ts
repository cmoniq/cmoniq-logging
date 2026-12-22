import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createLogger, withContext } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, findBashFamily, makeDir, testEnv } from "./helpers.js"

/** Writes a bash script that sources the family of the ecosystem and runs the given lines. */
function writeScript(dir: string, name: string, lines: readonly string[]): string {
  const script = join(dir, name)
  writeFileSync(script, ["#!/usr/bin/env bash", "set -euo pipefail", `source "${findBashFamily()}"`, ...lines, ""].join("\n"))
  return script
}

/** Runs a bash script and fails the test with its output when it fails. */
function runBash(script: string, env: NodeJS.ProcessEnv): void {
  const result = spawnSync("bash", [script], { env, encoding: "utf8" })
  assert.equal(result.status, 0, `the bash script ${script} failed: ${result.stderr}${result.stdout}`)
}

/** The environment of a bash run that is the root of its run. */
function rootEnv(t: TestContext, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: makeDir(t), USER: "tester", ...extra }
}

/** The lines of the archive of a logger. */
function archiveLines(logger: { archivePath: string }): string[] {
  return readFileSync(logger.archivePath, "utf8").split("\n").filter((line) => line.length > 0)
}

test("TST-CLG-009: the four correlation keys are written at the end of the text line and as top-level fields of a JSON line", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "correlated",
    dir,
    now: () => AT,
    env: testEnv({
      cmon_trace: "TRACE_CORR",
      cmon_session: "host:abc123",
      cmon_task: "task-7",
      cmon_request: "req-9",
    }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.info("a line with the four keys")

  const line = archiveLines(logger)[0]
  assert.match(line, /\| cmon_trace=TRACE_CORR \| cmon_session=host:abc123 \| cmon_task=task-7 \| cmon_request=req-9$/)
})

test("TST-CLG-009: the keys that are not set are written nowhere", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "sparse",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_SPARSE", cmon_task: "task-1" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.info("only the trace and the task")

  const line = archiveLines(logger)[0]
  assert.match(line, /\| cmon_trace=TRACE_SPARSE \| cmon_task=task-1$/)
  assert.ok(!line.includes("cmon_session"), line)
  assert.ok(!line.includes("cmon_request"), line)
})

test("TST-CLG-009: a JSON line carries every set key as a top-level field", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "jsoncorrelated",
    dir,
    format: "jsonl",
    now: () => AT,
    env: testEnv({
      cmon_trace: "TRACE_JSON_CORR",
      cmon_session: "host:abc123",
      cmon_task: "task-7",
      cmon_request: "req-9",
    }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.info("a line with the four keys")

  const parsed = JSON.parse(archiveLines(logger)[0])
  assert.equal(parsed.cmon_trace, "TRACE_JSON_CORR")
  assert.equal(parsed.cmon_session, "host:abc123")
  assert.equal(parsed.cmon_task, "task-7")
  assert.equal(parsed.cmon_request, "req-9")
})

test("TST-CLG-009: the bash family writes the same keys at the end of the line", { skip: BASH_FAMILY_SKIP }, (t) => {
  const scriptDir = makeDir(t)
  const script = writeScript(scriptDir, "keys.sh", ['init_clog "keys"', 'clog_info "a line with the keys"'])
  runBash(
    script,
    rootEnv(t, {
      CMON_LOG_DIR: join(scriptDir, "_clog"),
      cmon_trace: "TRACE_BASH_CORR",
      cmon_session: "host:abc123",
      cmon_task: "task-7",
      cmon_request: "req-9",
    }),
  )

  const archives = readdirSync(join(scriptDir, "_clog")).filter((name) => name.endsWith(".log") && !name.endsWith("_csummary.log"))
  assert.equal(archives.length, 1, archives.join(", "))
  const archive = readFileSync(join(scriptDir, "_clog", archives[0]), "utf8")
  const line = archive.split("\n").find((l) => l.includes("a line with the keys"))
  assert.ok(line, archive)
  assert.match(line, /\| cmon_trace=TRACE_BASH_CORR \| cmon_session=host:abc123 \| cmon_task=task-7 \| cmon_request=req-9$/)
})

test("TST-CLG-010: a context adds its keys to every line, also after an await, and an inner context wins key by key", async (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "context",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_CTX" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  await withContext({ cmon_task: "outer", cmon_session: "host:outer" }, async () => {
    logger.info("the outer line")
    await new Promise((resolve) => setTimeout(resolve, 1))
    logger.info("the line after the await")
    await withContext({ cmon_task: "inner", cmon_request: "req-inner" }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      logger.info("the inner line")
    })
    logger.info("the line back in the outer context")
  })
  logger.info("the line outside every context")

  const lines = archiveLines(logger)
  const outer = lines.find((l) => l.includes("the outer line"))
  const afterAwait = lines.find((l) => l.includes("the line after the await"))
  const inner = lines.find((l) => l.includes("the inner line"))
  const back = lines.find((l) => l.includes("the line back in the outer context"))
  const outside = lines.find((l) => l.includes("the line outside every context"))
  assert.ok(outer && afterAwait && inner && back && outside, lines.join("\n"))

  assert.match(outer, /\| cmon_session=host:outer \| cmon_task=outer$/)
  assert.match(afterAwait, /\| cmon_session=host:outer \| cmon_task=outer$/)
  assert.match(inner, /\| cmon_session=host:outer \| cmon_task=inner \| cmon_request=req-inner$/)
  assert.match(back, /\| cmon_session=host:outer \| cmon_task=outer$/)
  assert.match(outside, /\| cmon_trace=TRACE_CTX$/)
})

test("TST-CLG-011: childEnv passes every correlation key that is set", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "parent",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_CHILD_ENV", cmon_session: "host:s1", cmon_task: "t1" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  const child = logger.childEnv()
  assert.equal(child.cmon_trace, "TRACE_CHILD_ENV")
  assert.equal(child.cmon_session, "host:s1")
  assert.equal(child.cmon_task, "t1")
  assert.equal(child.cmon_request, undefined)
})

test("TST-CLG-011: a bash child of a typescript parent writes the same keys", { skip: BASH_FAMILY_SKIP }, (t) => {
  const parentDir = makeDir(t)
  const parent = createLogger({
    name: "parent",
    dir: parentDir,
    now: () => AT,
    env: testEnv({
      cmon_trace: "TRACE_PARENT",
      cmon_session: "host:abc123",
      cmon_task: "task-7",
      cmon_request: "req-9",
    }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => parent.close())
  parent.info("the line of the parent")

  const scriptDir = makeDir(t)
  const script = writeScript(scriptDir, "child.sh", ['init_clog "child"', 'clog_info "the line of the bash child"'])
  runBash(script, { ...process.env, ...parent.childEnv(), USER: "tester" })

  const line = readFileSync(parent.archivePath, "utf8")
    .split("\n")
    .find((l) => l.includes("the line of the bash child"))
  assert.ok(line, "the line of the bash child is in the archive of the parent")
  assert.match(line, /\| cmon_trace=TRACE_PARENT \| cmon_session=host:abc123 \| cmon_task=task-7 \| cmon_request=req-9$/)
})
