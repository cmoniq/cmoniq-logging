import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createLogger, parseLogLine } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, findBashFamily, makeDir, testEnv } from "./helpers.js"

/**
 * The findings of the check of 2026-12-08 (cmon-logging-check-v1.md): a value cannot carry a
 * control character into the archive, a failing redactor never lets a secret through, the
 * files of the log are the user's alone, and the JSON line names the trace once.
 */

/** The mode bits of a path, without the kind of the file. */
function modeOf(path: string): number {
  return statSync(path).mode & 0o777
}

/** A logger that writes only its archive, into a directory of the test. */
function fileLogger(t: TestContext, extra: Parameters<typeof createLogger>[0] = {}) {
  const dir = join(makeDir(t), "logs")
  const logger = createLogger({ name: "check", dir, now: () => AT, env: testEnv(), console: false, autoFinalize: false, ...extra })
  t.after(() => logger.close())
  return { dir, logger }
}

test("B2: a control character of a value is written as \\u00XX and the reader decodes it", (t) => {
  const { logger } = fileLogger(t)
  logger.info("red \u001b[31mtext\u001b[0m bell\u0007 tab\there del\u007f", { note: "esc\u001bfield" })

  const archive = readFileSync(logger.archivePath, "utf8")
  assert.doesNotMatch(archive, /[\u0000-\u0009\u000b-\u001f\u007f]/, "no raw control character may reach the archive")
  assert.match(archive, /red \\u001b\[31mtext\\u001b\[0m bell\\u0007 tab\\u0009here del\\u007f/)
  assert.match(archive, / note=esc\\u001bfield \|/)

  const parsed = parseLogLine(archive.split("\n")[0])
  assert.equal(parsed?.message, "red \u001b[31mtext\u001b[0m bell\u0007 tab\there del\u007f")
})

test("B4: a redactor that throws writes [REDACTION FAILED] without fields and reports the error", (t) => {
  const reported: string[] = []
  const { logger } = fileLogger(t, {
    redact: () => {
      throw new Error("the redactor broke")
    },
    onSinkError: (err, sink) => reported.push(`${sink}: ${(err as Error).message}`),
  })
  logger.error(new Error("password=hunter2hunter2 in the message"), { password: "hunter2hunter2", event: "check.redact.failed" })

  const archive = readFileSync(logger.archivePath, "utf8")
  assert.doesNotMatch(archive, /hunter2/, "the unredacted event must never be written")
  assert.match(archive, /\| \[REDACTION FAILED\] \|/)
  assert.deepEqual(reported, ["redactor: the redactor broke"])
})

test("B5: a new log folder is 0700 and its new files are 0600", (t) => {
  const { dir, logger } = fileLogger(t)
  logger.info("one line for the archive and the summary")

  assert.equal(modeOf(dir), 0o700)
  assert.equal(modeOf(logger.archivePath), 0o600)
  assert.equal(modeOf(logger.summaryPath), 0o600)
})

test("A3: the JSON line names the trace once, as cmon_trace, and the reader reads only the current format", (t) => {
  const { logger } = fileLogger(t, { format: "jsonl", env: testEnv({ cmon_trace: "TRACE_ONCE" }) })
  logger.info("one json line")

  const record = JSON.parse(readFileSync(logger.archivePath, "utf8").split("\n")[0]) as Record<string, unknown>
  assert.equal(record.cmon_trace, "TRACE_ONCE")
  assert.equal("traceId" in record, false)

  const oldJson = parseLogLine(JSON.stringify({ ts: "2026-12-05T08:30:00.000Z", level: "INFO", msg: "old", traceId: "TRACE_OLD" }))
  assert.equal(oldJson?.traceId, undefined, "an old traceId key is not read")
  assert.equal(parseLogLine("2026-12-05 08:30:00 | INFO     | a:b:1 | tester | old time | cmon_trace=T"), undefined, "a line without milliseconds and offset is not read")
})

test("B2 and B5 in bash: a control character is written as \\u00XX, and the folder and files are the user's alone", { skip: BASH_FAMILY_SKIP }, (t) => {
  const root = makeDir(t)
  const logDir = join(root, "logs")
  const script = join(root, "run.sh")
  writeFileSync(
    script,
    ["#!/usr/bin/env bash", "set -euo pipefail", `source "${findBashFamily()}"`, 'init_clog "check"', "clog_info \"red \"$'\\e'\"[31m bell\"$'\\a'\" tab\"$'\\t'", ""].join("\n"),
  )
  const result = spawnSync("bash", [script], { env: { PATH: process.env.PATH, HOME: root, USER: "tester", CMON_LOG_DIR: logDir }, encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)

  const files = readdirSync(logDir).filter((name) => name.endsWith(".log"))
  const archive = files.find((name) => !name.endsWith("_csummary.log"))
  assert.ok(archive, `no archive in ${files.join(", ")}`)
  const text = readFileSync(join(logDir, archive), "utf8")
  assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f]/)
  assert.match(text, /red \\u001b\[31m bell\\u0007 tab\\u0009/)

  assert.equal(modeOf(logDir), 0o700)
  for (const name of files) assert.equal(modeOf(join(logDir, name)), 0o600, name)
})

test("a message framed by line breaks for the console starts its archive line with its first word", (t) => {
  const { logger } = fileLogger(t)
  logger.error("\nREFUSED by the gate.\n\nThe way out.\n")

  const line = readFileSync(logger.archivePath, "utf8").split("\n")[0]
  assert.match(line, / \| REFUSED by the gate\.\\n\\nThe way out\. \| /)
})
