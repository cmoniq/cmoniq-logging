/**
 * The record of a declared connection (SRQ-CLG-022).
 *
 * Each test runs a real program in a package of its own: the name of the calling tool comes from
 * the `package.json` nearest to the calling file.
 */
import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { makeDir } from "./helpers.js"

const LOGGING_URL = new URL("../src/index.js", import.meta.url).href
const MINUTE_MS = 60 * 1000

interface Program {
  readonly script: string
  readonly state: string
  readonly records: string
}

/** A program whose code stands in `dist/` below the `package.json` of its tool. */
function makeProgram(t: TestContext, packageName: string, code: string): Program {
  const root = makeDir(t)
  const state = join(root, "state")
  mkdirSync(join(root, "dist"))
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: packageName, type: "module" }))
  writeFileSync(join(root, "dist", "package.json"), JSON.stringify({ type: "module" }))
  const script = join(root, "dist", "program.js")
  writeFileSync(script, `import { connectFrom, connectTo } from ${JSON.stringify(LOGGING_URL)}\n${code}\nconsole.log("done")\n`)
  return { script, state, records: join(state, "cmoniq", "connections") }
}

function runProgram(program: Program, env: NodeJS.ProcessEnv = { XDG_STATE_HOME: program.state }): void {
  const run = spawnSync(process.execPath, [program.script], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } })
  assert.deepEqual([run.status, run.stdout, run.stderr], [0, "done\n", ""])
}

function readRecords(folder: string): Record<string, unknown>[] {
  return readdirSync(folder)
    .sort()
    .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as Record<string, unknown>)
}

/** The records without their time. */
function readConnections(folder: string): unknown[] {
  return readRecords(folder).map(({ from, to, type }) => [from, to, type])
}

test("TST-CLG-022: connectTo and connectFrom record the direction, the type and the time in one file each", (t) => {
  const program = makeProgram(t, "@cmoniq/cmoniq-alpha", `connectTo("beta", "cli"); connectFrom("beta", "file"); connectTo("beta", "http")`)
  const before = Date.now()
  runProgram(program)
  assert.deepEqual(readConnections(program.records), [
    ["alpha", "beta", "cli"],
    ["alpha", "beta", "http"],
    ["beta", "alpha", "file"],
  ])
  for (const { at } of readRecords(program.records)) {
    const time = Date.parse(String(at))
    assert.ok(time >= before && time <= Date.now(), String(at))
  }
  assert.deepEqual(readdirSync(program.state), ["cmoniq"], "no log archive")
})

test("TST-CLG-022: the name of the tool is the package name without its scope and the prefix of Cmoniq", (t) => {
  for (const [packageName, tool] of [
    ["@cmoniq/cmoniq-alpha", "alpha"],
    ["@cmoniq-pro/alpha-pro", "alpha-pro"],
    ["@someone/cmoniq-own", "cmoniq-own"],
    ["own-tool", "own-tool"],
  ]) {
    const program = makeProgram(t, packageName, `connectTo("beta", "cli")`)
    runProgram(program)
    assert.deepEqual(readConnections(program.records), [[tool, "beta", "cli"]])
  }
})

test("TST-CLG-022: an address is recorded with scheme, host and port only", (t) => {
  const hidden = "s3cret"
  const login = `user:${hidden}@`
  const program = makeProgram(
    t,
    "alpha",
    `connectTo("http://${login}127.0.0.1:8001/v1/${hidden}?key=${hidden}#${hidden}", "http", ["beta", "gamma"])
     connectTo("postgres://${login}[::1]:5432/${hidden}", "sql")
     connectTo("https://example.test/${hidden}", "http")`,
  )
  runProgram(program)
  assert.deepEqual(readConnections(program.records), [
    ["alpha", "http://127.0.0.1:8001", "http"],
    ["alpha", "https://example.test", "http"],
    ["alpha", "postgres://[::1]:5432", "sql"],
  ])
  const names = readdirSync(program.records)
  assert.ok(!names.join().includes(hidden) && !JSON.stringify(readRecords(program.records)).includes(hidden))
})

test("TST-CLG-022: a target that is neither a part nor an address with a host is not recorded", (t) => {
  const targets = ["", "beta/../../x", "user:s3cret@host", "http://", "two words"]
  const program = makeProgram(t, "alpha", targets.map((target) => `connectTo(${JSON.stringify(target)}, "http")`).join("\n"))
  runProgram(program)
  assert.equal(existsSync(program.records), false)
})

test("TST-CLG-022: a connection is recorded again only after an hour", (t) => {
  const program = makeProgram(t, "alpha", `connectTo("beta", "cli"); connectTo("beta", "cli")`)
  runProgram(program)
  const path = join(program.records, readdirSync(program.records)[0])
  const mark = JSON.stringify({ mark: "unchanged" })
  const isRewrittenAfter = (ageMs: number): boolean => {
    writeFileSync(path, mark)
    const written = new Date(Date.now() - ageMs)
    utimesSync(path, written, written)
    runProgram(program)
    return readFileSync(path, "utf8") !== mark
  }
  assert.equal(isRewrittenAfter(59 * MINUTE_MS), false)
  assert.equal(isRewrittenAfter(61 * MINUTE_MS), true)
  assert.equal(isRewrittenAfter(-61 * MINUTE_MS), true, "a file from the future does not block the record")
  assert.equal(readdirSync(program.records).length, 1)
})

test("TST-CLG-022: a file that cannot be written gives the program no error", (t) => {
  const blocked = makeProgram(t, "alpha", `connectTo("beta", "cli")`)
  writeFileSync(blocked.state, "a file where the state folder should be")
  runProgram(blocked)

  const unnamed = makeProgram(t, "", `connectTo("beta", "cli")`)
  runProgram(unnamed)
  assert.equal(existsSync(unnamed.records), false)

  if (process.getuid?.() === 0) return
  const readOnly = makeProgram(t, "alpha", `connectTo("beta", "cli")`)
  mkdirSync(readOnly.records, { recursive: true })
  chmodSync(readOnly.records, 0o500)
  runProgram(readOnly)
  assert.deepEqual(readdirSync(readOnly.records), [])
  chmodSync(readOnly.records, 0o700)
})

test("TST-CLG-022: only the user can open the folder of the records", (t) => {
  const program = makeProgram(t, "alpha", `connectTo("beta", "cli")`)
  runProgram(program)
  assert.equal(statSync(program.records).mode & 0o777, 0o700)
})

test("TST-CLG-022: a test run without a named state folder records below the temp folder", (t) => {
  const program = makeProgram(t, "alpha", `connectTo("beta", "cli")`)
  const home = makeDir(t)
  const temp = makeDir(t)
  runProgram(program, { HOME: home, TMPDIR: temp })
  assert.deepEqual(readConnections(join(temp, "cmon-logging-tests", "connections")), [["alpha", "beta", "cli"]])
  assert.deepEqual(readdirSync(home), [])
})
