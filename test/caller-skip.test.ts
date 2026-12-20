/**
 * The caller column behind a logging helper of the program.
 *
 * A program that logs through a helper of its own would otherwise see the helper in the caller
 * column of every line: the option `callerSkipPaths` names the helper, and the column shows the
 * place that called it.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { createLogger, type Logger } from "../src/index.js"
import { CALLER_HELPER_URL, reportThroughHelper } from "./caller-helper.js"
import { AT, makeDir, testEnv } from "./helpers.js"

/** The place that calls the helper: the caller column names it when the helper is skipped. */
function refuseSomething(logger: Logger): void {
  reportThroughHelper(logger, "REFUSED: something")
}

/** The logger of one test, writing into an archive of its own. */
function testLogger(dir: string, callerSkipPaths?: readonly string[]): Logger {
  return createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
    ...(callerSkipPaths ? { callerSkipPaths } : {}),
  })
}

/** The caller column of the first line of the archive. */
function callerColumn(logger: Logger): string {
  const line = readFileSync(logger.archivePath, "utf8").split("\n")[0] ?? ""
  return line.split(" | ")[2]?.trim() ?? ""
}

test("TST-CLG-006: without callerSkipPaths the caller column names the helper", (t) => {
  const logger = testLogger(makeDir(t))
  t.after(() => logger.close())

  refuseSomething(logger)

  assert.match(callerColumn(logger), /^caller-helper:reportThroughHelper:\d+$/)
})

test("TST-CLG-006: callerSkipPaths given as a file URL names the place that called the helper", (t) => {
  const logger = testLogger(makeDir(t), [CALLER_HELPER_URL])
  t.after(() => logger.close())

  refuseSomething(logger)

  assert.match(callerColumn(logger), /^caller-skip\.test:refuseSomething:\d+$/)
})

test("TST-CLG-006: callerSkipPaths given as a plain path names the place that called the helper", (t) => {
  const logger = testLogger(makeDir(t), [fileURLToPath(CALLER_HELPER_URL)])
  t.after(() => logger.close())

  refuseSomething(logger)

  assert.match(callerColumn(logger), /^caller-skip\.test:refuseSomething:\d+$/)
})

test("TST-CLG-006: a child logger keeps the skipped paths of its parent", (t) => {
  const logger = testLogger(makeDir(t), [CALLER_HELPER_URL])
  t.after(() => logger.close())

  refuseSomething(logger.child({ part: "child" }))

  assert.match(callerColumn(logger), /^caller-skip\.test:refuseSomething:\d+$/)
})
