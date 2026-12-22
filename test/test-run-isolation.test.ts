import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { existsSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createLogger, findTestFile, isTestFileName } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, findBashFamily, makeDir, testEnv } from "./helpers.js"

/** A process whose parent has exited, so that no test file is among the arguments of its parents. */
function startOrphanSleep(t: TestContext): number {
  const pid = Number(execFileSync("bash", ["-c", "sleep 30 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).trim())
  t.after(() => kill(pid))
  return pid
}

function kill(pid: number): void {
  try {
    process.kill(pid)
  } catch {
    // already gone
  }
}

/** A bash script that logs one line through the bash family, written into `dir`. */
function writeBashProbe(dir: string, name: string): string {
  const script = join(dir, name)
  writeFileSync(script, `source "${findBashFamily()}"\ninit_clog probe\nclog_info "a line of the probe"\n`)
  return script
}

test("TST-CLG-019: the names of test files", () => {
  for (const name of ["test_x.py", "test-x.sh", "x.test.ts", "x_test.go", "dist/test/x.test.js", "test.x.mjs"]) {
    assert.ok(isTestFileName(name), name)
  }
  for (const name of ["the_test_helpers.sh", "tst-id.ts", "functional-test-runner.ts", "test", "test.py", "latest.py", "contest_x.py", "x.tests.ts"]) {
    assert.ok(!isTestFileName(name), name)
  }
})

test("TST-CLG-019: a logger made by a test writes below the temp folder, not into the state folder", (t) => {
  const xdg = makeDir(t)
  const temp = makeDir(t)
  const logger = createLogger({
    name: "mytool",
    now: () => AT,
    env: testEnv({ XDG_STATE_HOME: xdg, TMPDIR: temp }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  logger.info("hello")
  assert.equal(logger.logDir, join(temp, "cmon-logging-tests", "mytool"))
  assert.ok(existsSync(logger.archivePath))
  assert.ok(!existsSync(join(xdg, "cmon-logging")))
})

test("TST-CLG-019: a named log folder wins over the test run", (t) => {
  const named = makeDir(t)
  const logger = createLogger({
    name: "mytool",
    now: () => AT,
    env: testEnv({ CMON_LOG_DIR: named, TMPDIR: makeDir(t) }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())
  assert.equal(logger.logDir, named)
})

test("TST-CLG-019: a test file on the stack is found, as a path or as a file URL", (t) => {
  const orphan = startOrphanSleep(t)
  assert.equal(findTestFile("Error\n    at run (/a/b/run.js:1:2)\n    at /a/b/run.test.js:3:4", orphan), "/a/b/run.test.js")
  assert.equal(findTestFile("Error\n    at file:///a/b/x.test.mjs:3:4", orphan), "/a/b/x.test.mjs")
})

test("TST-CLG-019: a test file among the arguments of a parent process is found", async (t) => {
  const holder = join(makeDir(t), "hold_test.sh")
  writeFileSync(holder, "sleep 30 &\necho $!\nwait\n")
  const parent = spawn("bash", [holder], { stdio: ["ignore", "pipe", "ignore"] })
  t.after(() => parent.kill())
  const child = await new Promise<number>((resolve) => parent.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim()))))
  t.after(() => kill(child))
  assert.equal(findTestFile("", child), holder)
})

test("TST-CLG-019: a process without a test file among its parents is no test run", (t) => {
  assert.equal(findTestFile("Error\n    at run (/a/b/run.js:1:2)", startOrphanSleep(t)), undefined)
})

test("TST-CLG-019: a bash script started by a test writes below the temp folder, not beside itself", { skip: BASH_FAMILY_SKIP }, (t) => {
  const dir = makeDir(t)
  const temp = makeDir(t)
  const script = writeBashProbe(dir, "probe.sh")
  const result = spawnSync("bash", [script], { env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: temp }, encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.ok(!existsSync(join(dir, "_clog")), "nothing is written beside the script")
  assert.ok(readdirSync(join(temp, "cmon-logging-tests", "probe")).some((name) => name.endsWith("_probe.log")))
})

test("TST-CLG-019: a bash script outside a test run writes beside itself", { skip: BASH_FAMILY_SKIP }, async (t) => {
  const dir = makeDir(t)
  const script = writeBashProbe(dir, "probe.sh")
  // Started by a parent that exits at once, so that the test is no longer among its parents.
  execFileSync("bash", ["-c", `bash "${script}" >/dev/null 2>&1 &`], { env: { PATH: process.env.PATH, HOME: process.env.HOME } })
  const clog = join(dir, "_clog")
  for (let waited = 0; waited < 5000 && !(existsSync(clog) && readdirSync(clog).some((n) => n.endsWith("_probe.log"))); waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.ok(readdirSync(clog).some((name) => name.endsWith("_probe.log")))
  assert.ok(existsSync(join(clog, ".gitignore")), "the folder beside the script keeps its logs out of git")
})
