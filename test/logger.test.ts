import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { createLogger, resolveLogDir, type Logger } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, findBashFamily, makeDir, memoryStream, testEnv } from "./helpers.js"

/** Writes one line through the logger, so that the caller of the line is a known one. */
function writeInfo(logger: Logger): void {
  logger.info("the message")
}

test("TST-CLG-006: file sink writes canonical family format with time, level, caller, user, message, and cmon_trace", (t) => {
  const dir = makeDir(t)
  const stderr = memoryStream(false)
  const logger = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv({ cmon_trace: "TRACE123" }),
    user: "tester",
    consoleStream: stderr,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  writeInfo(logger)

  const line = readFileSync(logger.archivePath, "utf8").trim()
  assert.match(
    line,
    /^2026-12-05 08:30:00\.000[+-]\d{2}:\d{2} \| INFO     \| logger\.test:writeInfo:\d+ \| tester \| the message \| cmon_trace=TRACE123$/,
  )
})

test("TST-CLG-006: console sink defaults to stderr (never stdout) and cprint writes to stdout separately", (t) => {
  const dir = makeDir(t)
  const stderr = memoryStream(true)
  const stdout = memoryStream(true)
  const logger = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv(),
    consoleStream: stderr,
    printStream: stdout,
    color: "always",
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.warn("a warning")
  logger.error("an error")
  logger.info("a message")
  logger.cprint("SUCCESS", "ui output")

  assert.equal(
    stderr.output(),
    "\u001b[33mWARN:\u001b[0m a warning\n\u001b[31mERR:\u001b[0m an error\na message\n",
  )
  assert.equal(stdout.output(), "\u001b[32mui output\u001b[0m\n")
})

test("TST-CLG-001: explicit dir uses _clog convention with safe default .gitignore (and opt-in legacy tracking)", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  assert.equal(dirname(logger.archivePath), join(dir, "_clog"))
  assert.equal(basename(logger.archivePath), "20261205_083000_000_demo.log")
  assert.equal(logger.summaryPath, join(dir, "_clog", "demo_csummary.log"))

  const safeIgnore = readFileSync(join(dir, "_clog", ".gitignore"), "utf8")
  assert.match(safeIgnore, /^\*$/m)
  assert.doesNotMatch(safeIgnore, /!\*_WARN\.log/)

  const legacyDir = makeDir(t)
  const legacy = createLogger({
    name: "demo",
    dir: legacyDir,
    now: () => AT,
    env: testEnv(),
    console: false,
    trackProblemsInGit: true,
    autoFinalize: false,
  })
  t.after(() => legacy.close())
  const legacyIgnore = readFileSync(join(legacyDir, "_clog", ".gitignore"), "utf8")
  assert.match(legacyIgnore, /^!\*_WARN\.log$/m)
  assert.match(legacyIgnore, /^!\*_ERROR\.log$/m)
})

test("TST-CLG-001: default log dir uses XDG state instead of polluting process.cwd()", (t) => {
  // A logger made here is made by a test, so it writes below the temp folder (SRQ-CLG-019):
  // the default outside a test run is proved on the resolution itself.
  const xdg = makeDir(t)
  assert.deepEqual(resolveLogDir({}, "mytool", testEnv({ XDG_STATE_HOME: xdg })), {
    logDir: join(xdg, "cmon-logging", "mytool"),
    isClogDir: false,
  })
})

test("TST-CLG-002: every run gets its own timestamped archive and an empty archive is removed on close", (t) => {
  const dir = makeDir(t)
  const first = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })
  const firstPath = first.archivePath
  first.info("a line of the first run")
  first.close()
  assert.equal(basename(firstPath), "20261205_083000_000_demo.log")
  assert.ok(existsSync(firstPath))

  // A run without a line leaves no archive behind.
  const second = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })
  const secondPath = second.archivePath
  assert.notEqual(secondPath, firstPath)
  second.close()
  assert.ok(!existsSync(secondPath), "the empty archive of the run is removed")
})

test("TST-CLG-003: summary records INFO, SUCCESS, WARN and ERROR by default", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.info("an information")
  logger.success("a success")
  logger.warn("a warning")
  logger.error("an error")

  const summary = readFileSync(logger.summaryPath, "utf8")
  assert.match(summary, /an information/)
  assert.match(summary, /a success/)
  assert.match(summary, /an error/)
  assert.match(summary, /a warning/)

  const archive = readFileSync(logger.archivePath, "utf8")
  assert.match(archive, /a warning/)
})

test("TST-CLG-004: archive escalates WARN -> ERROR cleanly on close()", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })

  const initialPath = logger.archivePath
  logger.warn("first a warning")
  // Mid-run path stays immutable so children never split the file.
  assert.equal(logger.archivePath, initialPath)
  logger.error("then an error")
  assert.equal(logger.archivePath, initialPath)

  logger.close()
  assert.equal(basename(logger.archivePath), "20261205_083000_000_demo_ERROR.log")
  assert.ok(existsSync(logger.archivePath))
  assert.ok(!existsSync(initialPath))
  assert.equal(logger.highestSeverity, "ERROR")
  const content = readFileSync(logger.archivePath, "utf8")
  assert.match(content, /first a warning/)
  assert.match(content, /then an error/)
})

test("TST-CLG-004: a warning alone renames the archive to _WARN", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })

  logger.warn("only a warning")
  logger.close()

  assert.equal(basename(logger.archivePath), "20261205_083000_000_demo_WARN.log")
  assert.equal(logger.highestSeverity, "WARN")
})

test("TST-CLG-005: cleanup removes plain archives after 30 days, WARN, ERROR and ERR archives after 150 days, and keeps the summary", (t) => {
  const dir = makeDir(t)
  const clogDir = join(dir, "_clog")
  const old = new Date(AT.getTime() - 40 * 24 * 60 * 60 * 1000)
  const names = [
    "20260101_000000_000_old.log",
    "20260101_000000_000_old_WARN.log",
    "20260101_000000_000_old_ERROR.log",
    "20260101_000000_000_old_ERR.log",
    "demo_csummary.log",
  ]
  mkdirSync(clogDir, { recursive: true })
  for (const name of names) {
    writeFileSync(join(clogDir, name), "a line\n")
    utimesSync(join(clogDir, name), old, old)
  }
  const fresh = join(clogDir, "20261201_000000_000_fresh.log")
  writeFileSync(fresh, "a line\n")
  const ancient = new Date(AT.getTime() - 160 * 24 * 60 * 60 * 1000)
  const ancientNames = ["20250601_000000_000_old_WARN.log", "20250601_000000_000_old_ERROR.log", "20250601_000000_000_old_ERR.log"]
  for (const name of ancientNames) {
    writeFileSync(join(clogDir, name), "a line\n")
    utimesSync(join(clogDir, name), ancient, ancient)
  }

  const logger = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  assert.ok(!existsSync(join(clogDir, names[0])), "old plain archive deleted")
  assert.ok(existsSync(join(clogDir, names[1])), "old WARN kept")
  assert.ok(existsSync(join(clogDir, names[2])), "old ERROR kept")
  assert.ok(existsSync(join(clogDir, names[3])), "legacy old ERR kept")
  assert.ok(existsSync(join(clogDir, names[4])), "summary kept")
  assert.ok(existsSync(fresh), "fresh archive kept")
  for (const name of ancientNames) assert.ok(!existsSync(join(clogDir, name)), `${name} older than 150 days deleted`)
})

test("TST-CLG-007: child inherits cmon_trace and shared archive; child ERROR escalates parent archive on close without splitting", (t) => {
  const parentDir = makeDir(t)
  const parent = createLogger({
    name: "parent",
    dir: parentDir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })
  parent.info("from the parent")

  const childDir = makeDir(t)
  const child = createLogger({
    name: "child",
    dir: childDir,
    now: () => AT,
    env: { ...parent.childEnv(), USER: "tester" },
    console: false,
    autoFinalize: false,
  })
  child.warn("warning from child")
  child.error("error from child")
  child.close()

  // Child never renames the parent's shared archive mid-run.
  assert.equal(basename(parent.archivePath), "20261205_083000_000_parent.log")
  assert.equal(child.traceId, parent.traceId)
  assert.ok(!existsSync(join(childDir, "_clog")), "child creates no _clog directory of its own")

  // Parent continues appending cleanly to the exact same file, then finalizes once.
  parent.info("parent after child")
  parent.close()

  assert.equal(basename(parent.archivePath), "20261205_083000_000_parent_ERROR.log")
  const files = readdirSync(join(parentDir, "_clog")).filter((f) => f.includes("_parent"))
  assert.deepEqual(files, ["20261205_083000_000_parent_ERROR.log"])

  const content = readFileSync(parent.archivePath, "utf8")
  assert.match(content, /from the parent/)
  assert.match(content, /warning from child/)
  assert.match(content, /error from child/)
  assert.match(content, /parent after child/)
})

test("TST-CLG-001: explicit dir never touches HOME", (t) => {
  const home = makeDir(t)
  const dir = makeDir(t)
  const logger = createLogger({
    name: "demo",
    dir,
    now: () => AT,
    env: { HOME: home, USER: "tester" },
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.info("isolated")
  assert.deepEqual(readdirSync(home), [])
  assert.ok(existsSync(logger.archivePath))
})

test("TST-CLG-008: a bash child joins the run archive of the typescript parent through the shared environment variables", { skip: BASH_FAMILY_SKIP }, (t) => {
  const parentDir = makeDir(t)
  const parent = createLogger({
    name: "parent",
    dir: parentDir,
    now: () => AT,
    env: testEnv(),
    console: false,
    autoFinalize: false,
  })
  parent.info("from the typescript parent")

  const scriptDir = makeDir(t)
  const script = join(scriptDir, "crosslang.sh")
  writeFileSync(
    script,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `source "${findBashFamily()}"`,
      'init_clog "crosslang"',
      'clog_info "message from the bash child"',
      "",
    ].join("\n"),
  )

  const result = spawnSync("bash", [script], {
    env: { ...process.env, ...parent.childEnv(), USER: "tester" },
    encoding: "utf8",
  })
  assert.equal(result.status, 0, `the bash child failed: ${result.stderr}`)

  // The child wrote into the archive of the run and kept the trace id of the run.
  const archive = readFileSync(parent.archivePath, "utf8")
  const bashLine = archive.split("\n").find((line) => line.includes("message from the bash child"))
  assert.ok(bashLine, "the bash line is in the archive of the parent")
  assert.match(
    bashLine,
    new RegExp(`^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}\\.\\d{3}[+-]\\d{2}:\\d{2} \\| INFO     \\| .* \\| cmon_trace=${parent.traceId}$`),
  )
  assert.match(archive, /from the typescript parent/)

  // The child kept no archive of its own.
  assert.ok(!existsSync(join(scriptDir, "_clog")), "the child keeps no archive of its own")

  // The root finalizes the run of both languages once.
  parent.close()
  assert.equal(basename(parent.archivePath), "20261205_083000_000_parent.log")
  const files = readdirSync(join(parentDir, "_clog")).filter((f) => f.includes("_parent"))
  assert.deepEqual(files, ["20261205_083000_000_parent.log"])
})
