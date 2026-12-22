import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { createLogger, withContext } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, findBashFamily, makeDir, testEnv } from "./helpers.js"

test("TST-CLG-015: separate runs sharing cmon_session append into one session archive without renaming on WARN/ERROR", (t) => {
  const dir = makeDir(t)
  const env = testEnv({ cmon_session: "claude-code:ses_42" })

  const hook1 = createLogger({
    name: "hook",
    dir,
    now: () => AT,
    env,
    console: false,
    autoFinalize: false,
  })
  hook1.info("first hook call")
  hook1.warn("a warning inside hook 1")
  hook1.close()

  const hook2 = createLogger({
    name: "hook",
    dir,
    now: () => AT,
    env,
    console: false,
    autoFinalize: false,
  })
  hook2.error("an error inside hook 2")
  hook2.close()

  // Quiet hook invocation that logs nothing leaves the existing session archive intact.
  const hook3 = createLogger({
    name: "hook",
    dir,
    now: () => AT,
    env,
    console: false,
    autoFinalize: false,
  })
  hook3.close()

  assert.equal(hook1.archivePath, hook2.archivePath)
  assert.equal(basename(hook1.archivePath), "session_claude-code__ses_42.log")
  assert.ok(existsSync(hook1.archivePath))

  const archives = readdirSync(join(dir, "_clog")).filter(
    (f) => f.endsWith(".log") && !f.endsWith("_csummary.log"),
  )
  assert.deepEqual(archives, ["session_claude-code__ses_42.log"])

  const lines = readFileSync(hook1.archivePath, "utf8").trim().split("\n")
  assert.equal(lines.length, 3)
  assert.match(lines[0], /first hook call.*cmon_session=claude-code:ses_42$/)
  assert.match(lines[1], /a warning inside hook 1.*cmon_session=claude-code:ses_42$/)
  assert.match(lines[2], /an error inside hook 2.*cmon_session=claude-code:ses_42$/)
  // Each invocation kept its own traceId while sharing the session file.
  assert.notEqual(hook1.traceId, hook2.traceId)
})

test("TST-CLG-015: session archive works with withContext, JSONL, quiet runs, and 30-day expiry", (t) => {
  const dir = makeDir(t)

  // Quiet run with cmon_session creates no empty file.
  const quiet = withContext({ cmon_session: "opencode:quiet1" }, () =>
    createLogger({
      name: "hook",
      logDir: dir,
      format: "jsonl",
      now: () => AT,
      env: testEnv(),
      console: false,
      autoFinalize: false,
    }),
  )
  quiet.close()
  assert.equal(basename(quiet.archivePath), "session_opencode__quiet1.jsonl")
  assert.ok(!existsSync(quiet.archivePath), "quiet session run does not create an empty file")

  // Old inactive session archive is deleted by 30-day retention cleanup.
  const stale = join(dir, "session_opencode__stale.log")
  writeFileSync(stale, "old session\n")
  const old = new Date(AT.getTime() - 40 * 24 * 60 * 60 * 1000)
  utimesSync(stale, old, old)

  const fresh = createLogger({
    name: "hook",
    logDir: dir,
    now: () => AT,
    cleanupIntervalMs: 0,
    env: testEnv({ cmon_session: "opencode:fresh1" }),
    console: false,
    autoFinalize: false,
  })
  fresh.info("fresh session")
  fresh.close()

  assert.ok(!existsSync(stale), "expired session archive removed")
  assert.ok(existsSync(fresh.archivePath))
})

test("TST-CLG-015: repeated bash hook runs with cmon_session share one session archive", { skip: BASH_FAMILY_SKIP }, (t) => {
  const scriptDir = makeDir(t)
  const script = join(scriptDir, "hook.sh")
  writeFileSync(
    script,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `source "${findBashFamily()}"`,
      'init_clog "hook"',
      'clog_warn "$1"',
      "",
    ].join("\n"),
  )

  const env = { PATH: process.env.PATH, HOME: makeDir(t), USER: "tester", cmon_session: "antigravity:conv9", CMON_LOG_DIR: join(scriptDir, "_clog") }
  const r1 = spawnSync("bash", [script, "first bash hook"], { env, encoding: "utf8" })
  assert.equal(r1.status, 0, r1.stderr)
  const r2 = spawnSync("bash", [script, "second bash hook"], { env, encoding: "utf8" })
  assert.equal(r2.status, 0, r2.stderr)

  const clogDir = join(scriptDir, "_clog")
  const archives = readdirSync(clogDir).filter((f) => f.endsWith(".log") && !f.endsWith("_csummary.log"))
  assert.deepEqual(archives, ["session_antigravity__conv9.log"])
  const content = readFileSync(join(clogDir, archives[0]), "utf8")
  assert.match(content, /first bash hook/)
  assert.match(content, /second bash hook/)
})
