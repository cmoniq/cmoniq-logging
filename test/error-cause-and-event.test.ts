import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createLogger } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, findBashFamily, makeDir, memoryStream, testEnv } from "./helpers.js"

/** Writes a bash script that sources the family of the ecosystem and runs the given lines. */
function writeScript(dir: string, name: string, lines: readonly string[]): string {
  const script = join(dir, name)
  writeFileSync(
    script,
    ["#!/usr/bin/env bash", "set -euo pipefail", `source "${findBashFamily()}"`, ...lines, ""].join("\n"),
  )
  return script
}

/** The output of a bash run, on both of its streams. */
function runBash(script: string, env: NodeJS.ProcessEnv): { stdout: string; stderr: string } {
  const result = spawnSync("bash", [script], { env, encoding: "utf8" })
  assert.equal(result.status, 0, `the bash script ${script} failed: ${result.stderr}${result.stdout}`)
  return { stdout: result.stdout, stderr: result.stderr }
}

/** The environment of a bash run that is the root of its run. */
function rootEnv(t: TestContext, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: makeDir(t), USER: "tester", ...extra }
}

/** The lines of the archive of a logger. */
function archiveLines(logger: { archivePath: string }): string[] {
  return readFileSync(logger.archivePath, "utf8").split("\n").filter((line) => line.length > 0)
}

/** An error with a chain of causes of the given depth, the outermost one first. */
function errorWithCauses(depth: number): Error {
  let cause: Error | undefined
  for (let level = depth; level >= 1; level--) {
    cause = new Error(`the cause ${level}`, { cause })
  }
  const error = new Error("the outer failure", { cause })
  ;(error as NodeJS.ErrnoException).code = "EFAIL"
  return error
}

test("TST-CLG-013: a logged error carries its name, its code and the chain of its causes on the line", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "errored",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_ERR" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.error(errorWithCauses(2))

  const line = archiveLines(logger)[0]
  assert.match(line, /err\.name=Error/)
  assert.match(line, /err\.code=EFAIL/)
  assert.match(line, /err\.cause="Error: the cause 1 <- Error: the cause 2"/)
})

test("TST-CLG-013: the chain of the causes names at most five levels and says that it is longer", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "deepcauses",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_DEEP" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.error(errorWithCauses(7))

  const line = archiveLines(logger)[0]
  assert.match(line, /err\.cause="Error: the cause 1 <- Error: the cause 2 <- Error: the cause 3 <- Error: the cause 4 <- Error: the cause 5 <- \.\.\."/)
  assert.ok(!line.includes("the cause 6"), line)
})

test("TST-CLG-013: the stack goes into the archive and never to the console", (t) => {
  const dir = makeDir(t)
  const console = memoryStream()
  const logger = createLogger({
    name: "stackfree",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_STACK" }),
    consoleStream: console,
    color: "never",
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.error(errorWithCauses(1))

  const line = archiveLines(logger)[0]
  assert.match(line, /err\.stack=/)
  const written = console.output()
  assert.ok(!written.includes("err.stack"), written)
  assert.ok(!written.includes("at "), written)
})

test("TST-CLG-013: a JSON line carries the stack as its own field and the details of the error as fields", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "jsonerror",
    dir,
    format: "jsonl",
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_JSON_ERR" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.error(errorWithCauses(1))

  const parsed = JSON.parse(archiveLines(logger)[0])
  assert.equal(typeof parsed.err_stack, "string")
  const details = parsed.fields.err as Record<string, unknown>
  assert.equal(details.name, "Error")
  assert.equal(details.code, "EFAIL")
  assert.equal(details.cause, "Error: the cause 1")
  assert.equal(details.stack, undefined)
})

test("TST-CLG-014: the name of the step is written as event=<name> behind the message", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "evented",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_EVENT" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.info("the step is done", { event: "quotapus.call.refused" })

  const line = archiveLines(logger)[0]
  assert.match(line, /the step is done \| event=quotapus\.call\.refused/)
})

test("TST-CLG-014: a JSON line carries the name of the step as a top-level field", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "jsonevent",
    dir,
    format: "jsonl",
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_JSON_EVENT" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.info("the step is done", { event: "quotapus.call.refused" })

  const parsed = JSON.parse(archiveLines(logger)[0])
  assert.equal(parsed.event, "quotapus.call.refused")
})

test("TST-CLG-014: a name of a wrong form is written as it is and a WARN names the form it misses", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "badevent",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE_BAD_EVENT" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.info("the step is done", { event: "BadName" })

  const lines = archiveLines(logger)
  assert.equal(lines.length, 2, lines.join("\n"))
  assert.match(lines[0], /the step is done \| event=BadName/)
  assert.match(lines[1], /WARN/)
  assert.match(lines[1], /the event name "BadName" does not have the form <program>\.<subject>\.<outcome>/)
})

test("TST-CLG-014: the bash family writes the name of the step behind the message", { skip: BASH_FAMILY_SKIP }, (t) => {
  const scriptDir = makeDir(t)
  const script = writeScript(scriptDir, "evented.sh", [
    'init_clog "evented"',
    'clog_error "the call was refused" --event "quotapus.call.refused"',
  ])
  runBash(script, rootEnv(t, { CMON_LOG_DIR: join(scriptDir, "_clog") }))

  const archives = readdirSync(join(scriptDir, "_clog")).filter(
    (name) => name.endsWith(".log") && !name.endsWith("_csummary.log"),
  )
  assert.equal(archives.length, 1, archives.join(", "))
  const archive = readFileSync(join(scriptDir, "_clog", archives[0]), "utf8")
  const line = archive.split("\n").find((l) => l.includes("the call was refused"))
  assert.ok(line, archive)
  assert.match(line, /the call was refused \| event=quotapus\.call\.refused/)
})

test("TST-CLG-014: the bash family writes a name of a wrong form and a WARN names the form it misses", { skip: BASH_FAMILY_SKIP }, (t) => {
  const scriptDir = makeDir(t)
  const script = writeScript(scriptDir, "badevent.sh", [
    'init_clog "badevent"',
    'clog_error "the call was refused" --event "BadName"',
  ])
  const { stderr } = runBash(script, rootEnv(t, { CMON_LOG_DIR: join(scriptDir, "_clog") }))

  const archives = readdirSync(join(scriptDir, "_clog")).filter(
    (name) => name.endsWith(".log") && !name.endsWith("_csummary.log"),
  )
  assert.equal(archives.length, 1, archives.join(", "))
  const archive = readFileSync(join(scriptDir, "_clog", archives[0]), "utf8")
  const lines = archive.split("\n").filter((l) => l.length > 0)
  const written = lines.find((l) => l.includes("the call was refused"))
  assert.ok(written, archive)
  assert.match(written, /the call was refused \| event=BadName/)
  const warn = lines.find((l) => l.includes("WARN"))
  assert.ok(warn, archive)
  assert.match(warn, /the event name "BadName" does not have the form <program>\.<subject>\.<outcome>/)
  assert.match(stderr, /the event name "BadName" does not have the form <program>\.<subject>\.<outcome>/)
})

test("TST-CLG-014: an invalid event name escalates logger.highestSeverity to WARN even with file: false", () => {
  const stderr = memoryStream(false)
  const logger = createLogger({
    name: "sev",
    file: false,
    consoleStream: stderr,
    color: "never",
    now: () => AT,
    env: testEnv(),
  })
  logger.info("bad step", { event: "BadName" })
  assert.equal(logger.highestSeverity, "WARN")
  logger.close()
})
