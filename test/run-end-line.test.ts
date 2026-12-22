import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createLogger } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, findBashFamily, makeDir, memoryStream, testEnv } from "./helpers.js"

/**
 * SRQ-CLG-016: when a run ends, one line with the event `<program>.run.finished` names the
 * outcome of the run, its exit code, its duration and the number of its warnings and errors - at
 * INFO, or at WARN when the run logged an error and ends with the exit code 0. It goes to the
 * archive, not to the console: a command should not end with a line the user did not ask for.
 * The line names the build the run was made of, so that the log of a run can be correlated with
 * the build that produced it.
 */

const END_LINE = /\| (INFO|WARN) +\| .* \| the run finished \| event=demo\.run\.finished outcome=(\w+) exit_code=(\S+) duration_ms=(\d+) warnings=(\d+) errors=(\d+) build_id=(\S+) \|/

test("TST-CLG-016: the end of a run writes one INFO line with its outcome, duration, warnings and errors", (t) => {
  const dir = makeDir(t)
  const stderr = memoryStream(false)
  let clock = AT.getTime()
  const logger = createLogger({ name: "demo", dir, now: () => new Date((clock += 250)), env: testEnv(), consoleStream: stderr, color: "never", autoFinalize: false })

  logger.info("the work starts")
  logger.warn("a warning")
  logger.error("an error")
  logger.child({ part: "a" }).close()
  logger.close(2)

  const archives = readdirSync(dir, { recursive: true }).map(String).filter((name) => name.endsWith("_ERROR.log"))
  assert.equal(archives.length, 1, `one archive named _ERROR: ${archives.join(", ")}`)
  const lines = readFileSync(join(dir, archives[0]), "utf8").trim().split("\n")
  const ends = lines.filter((line) => END_LINE.test(line))
  assert.equal(ends.length, 1, "one end line, also when a child handle closes")
  assert.equal(lines.at(-1), ends[0], "the end line is the last line")
  const [, level, outcome, exitCode, duration, warnings, errors] = END_LINE.exec(ends[0]) ?? []
  assert.deepEqual([level, outcome, exitCode, warnings, errors], ["INFO", "error", "2", "1", "1"])
  assert.ok(Number(duration) > 0, "the duration is measured")
  assert.doesNotMatch(stderr.output(), /run finished/, "the console does not get the end line")
})

test("TST-CLG-016: a run that logged nothing gets no end line and leaves no archive", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({ name: "demo", dir, now: () => AT, env: testEnv(), console: false, autoFinalize: false })
  logger.close()
  const archives = readdirSync(dir, { recursive: true }).map(String).filter((name) => /^\d{8}_.*\.log$/.test(name.split("/").at(-1) ?? ""))
  assert.deepEqual(archives, [])
})

test("TST-CLG-016: a run of the bash family ends with its end line", { skip: BASH_FAMILY_SKIP }, (t) => {
  const root = makeDir(t)
  const logDir = join(root, "logs")
  const script = join(root, "demo.sh")
  writeFileSync(script, ["#!/usr/bin/env bash", "set -euo pipefail", `source "${findBashFamily()}"`, 'init_clog "demo"', 'clog_warn "a warning"', ""].join("\n"))
  const result = spawnSync("bash", [script], { env: { PATH: process.env.PATH, HOME: root, USER: "tester", CMON_LOG_DIR: logDir }, encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stderr, /run finished/)

  const archive = readdirSync(logDir).find((name) => name.endsWith("_WARN.log"))
  assert.ok(archive, "the archive is named _WARN")
  const last = readFileSync(join(logDir, archive), "utf8").trim().split("\n").at(-1) ?? ""
  const [, , outcome, exitCode, , warnings, errors] = END_LINE.exec(last) ?? []
  assert.deepEqual([outcome, exitCode, warnings, errors], ["warn", "0", "1", "0"], last)
})

/** The end line of the only archive of a folder. */
function endLineIn(dir: string): RegExpExecArray {
  const archive = readdirSync(dir, { recursive: true }).map(String).find((name) => name.endsWith(".log") && !name.includes("csummary"))
  assert.ok(archive, "the run has an archive")
  const end = readFileSync(join(dir, archive), "utf8").trim().split("\n").find((line) => END_LINE.test(line))
  return END_LINE.exec(end ?? "") ?? assert.fail(`no end line in ${archive}`)
}

test("TST-CLG-016: an error that ends with the exit code 0 makes the end line a warning", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({ name: "demo", dir, now: () => AT, env: testEnv(), console: false, autoFinalize: false })
  logger.error("an error")
  logger.close(0)
  const [, level, , exitCode] = endLineIn(dir)
  assert.deepEqual([level, exitCode], ["WARN", "0"])
})

test("TST-CLG-016: without a code the end line takes process.exitCode, and says missing when none is set", (t) => {
  const dirSet = makeDir(t)
  const logger = createLogger({ name: "demo", dir: dirSet, now: () => AT, env: testEnv(), console: false, autoFinalize: false })
  logger.info("the work")
  process.exitCode = 4
  try {
    logger.close()
  } finally {
    process.exitCode = undefined
  }
  assert.equal(endLineIn(dirSet)[3], "4")

  const dirNone = join(makeDir(t), "none")
  const other = createLogger({ name: "demo", dir: dirNone, now: () => AT, env: testEnv(), console: false, autoFinalize: false })
  other.info("the work")
  other.close()
  assert.equal(endLineIn(dirNone)[3], "missing")
})

test("TST-CLG-016: the end line of the bash family carries the exit code of the script", { skip: BASH_FAMILY_SKIP }, (t) => {
  const root = makeDir(t)
  const logDir = join(root, "logs")
  const script = join(root, "demo.sh")
  writeFileSync(script, ["#!/usr/bin/env bash", `source "${findBashFamily()}"`, 'init_clog "demo"', 'clog_error "an error"', "exit 0", ""].join("\n"))
  const result = spawnSync("bash", [script], { env: { PATH: process.env.PATH, HOME: root, USER: "tester", CMON_LOG_DIR: logDir }, encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  const [, level, , exitCode] = endLineIn(logDir)
  assert.deepEqual([level, exitCode], ["WARN", "0"], "an error that ends with 0 is a warning")

  writeFileSync(script, ["#!/usr/bin/env bash", `source "${findBashFamily()}"`, 'init_clog "demo"', 'clog_info "the work"', "exit 3", ""].join("\n"))
  const failing = spawnSync("bash", [script], { env: { PATH: process.env.PATH, HOME: root, USER: "tester", CMON_LOG_DIR: join(root, "logs3") }, encoding: "utf8" })
  assert.equal(failing.status, 3)
  assert.equal(endLineIn(join(root, "logs3"))[3], "3")
})

test("TST-CLG-016: the end line written at the exit of the process names the run as its caller, not the runtime", (t) => {
  const dir = makeDir(t)
  const probe = join(dir, "probe.mjs")
  const library = new URL("../src/index.js", import.meta.url).href
  writeFileSync(probe, `import { createLogger } from "${library}"\nconst logger = createLogger({ name: "probe", dir: process.argv[2], console: false })\nlogger.info("the work")\nprocess.exit(0)\n`)
  const result = spawnSync(process.execPath, [probe, dir], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)

  const archive = readdirSync(join(dir, "_clog")).find((name) => name.endsWith("_probe.log"))
  assert.ok(archive, "the run left its archive")
  const end = readFileSync(join(dir, "_clog", archive), "utf8").trim().split("\n").at(-1) ?? ""
  assert.match(end, /probe\.run\.finished/)
  assert.equal(end.split(" | ")[2], "probe:finalize:0")
})
