import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createLogger } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, findBashFamily, makeDir, memoryStream, testEnv } from "./helpers.js"

/**
 * SRQ-CLG-006: the console line of a warning or an error starts with `WARN:` or `ERR:`, unless
 * the program turns that prefix off. A program whose messages carry their own verdict
 * (`REFUSED:`, `ERROR:`) turns it off, and the console shows the message as it was given; the
 * archive keeps the level and the fields.
 */

const REFUSAL = "REFUSED: no task t-abc was found.\nRun: rattorney task list"

test("TST-CLG-006: with the prefix off the console shows the message as it was given", (t) => {
  const dir = makeDir(t)
  const stderr = memoryStream(true)
  const logger = createLogger({ name: "demo", dir, now: () => AT, env: testEnv(), consoleStream: stderr, color: "always", consolePrefix: false, autoFinalize: false })
  logger.error(REFUSAL, { event: "demo.task.refused", rule: "known-task" })
  logger.close(1)

  assert.equal(stderr.output(), `${REFUSAL}\n`)
  const archive = readdirSync(dir, { recursive: true }).map(String).find((name) => name.endsWith("_ERROR.log"))
  assert.ok(archive, "the archive keeps the level")
  assert.match(readFileSync(join(dir, archive), "utf8"), /\| ERROR +\| .* \| event=demo\.task\.refused rule=known-task \|/)
})

test("TST-CLG-006: by default the console line of an error starts with ERR:", (t) => {
  const stderr = memoryStream(false)
  const logger = createLogger({ name: "demo", dir: makeDir(t), now: () => AT, env: testEnv(), consoleStream: stderr, color: "never", autoFinalize: false })
  logger.error("the work broke")
  logger.close(1)
  assert.equal(stderr.output(), "ERR: the work broke\n")
})

test("TST-CLG-006: the bash family turns the prefix off with CLOG_CONSOLE_PREFIX=false", { skip: BASH_FAMILY_SKIP }, (t) => {
  const root = makeDir(t)
  const script = join(root, "demo.sh")
  writeFileSync(script, ["#!/usr/bin/env bash", `source "${findBashFamily()}"`, 'init_clog "demo"', 'clog_error "REFUSED: no task t-abc was found."', "exit 1", ""].join("\n"))
  const env = { PATH: process.env.PATH, HOME: root, USER: "tester", CMON_LOG_DIR: join(root, "logs") }
  const off = spawnSync("bash", [script], { env: { ...env, CLOG_CONSOLE_PREFIX: "false" }, encoding: "utf8" })
  // The family's own first line (`Logging initialized for demo`) comes before the message.
  assert.ok(off.stderr.endsWith("\nREFUSED: no task t-abc was found.\n"), off.stderr)
  assert.doesNotMatch(off.stderr, /ERR:/)
  const on = spawnSync("bash", [script], { env, encoding: "utf8" })
  // The bash family colors the prefix; the color codes are not part of what the test proves.
  assert.match(on.stderr.replace(/\x1b\[[0-9;]*m/g, ""), /ERR: REFUSED: no task t-abc was found\./)
})
