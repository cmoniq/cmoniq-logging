import nodeTest, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createLogger } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, bashRootEnv, makeDir, runBash, runBashOutput, testEnv, writeBashArchive, writeBashScript } from "./helpers.js"

const test = (name: string, fn: (t: TestContext) => void | Promise<void>) =>
  nodeTest(name, { skip: BASH_FAMILY_SKIP }, fn)

/** The archives of a log directory, without the summaries. */
function archivesIn(clogDir: string): string[] {
  return readdirSync(clogDir).filter((name) => name.endsWith(".log") && !name.endsWith("_csummary.log"))
}

/** The wrong calls the family refuses, with the line that names the cause of the refusal. */
const REFUSED_CALLS: ReadonlyArray<{ call: string; cause: RegExp }> = [
  { call: 'clog_error "the message" --colour', cause: /The option was: '--colour'/ },
  { call: 'clog_info "the message" --event', cause: /The name of the step is missing after: --event/ },
  { call: 'clog_info "the message" "the second message"', cause: /The extra argument was: 'the second message'/ },
  { call: 'clog "LOUD" "the message"', cause: /The level was: 'LOUD'/ },
]

test("TST-CLG-007: a bash child that warns keeps the typescript run in one archive, and the root renames it to _WARN", (t) => {
  const parentDir = makeDir(t)
  const parent = createLogger({ name: "parent", dir: parentDir, now: () => AT, env: testEnv(), console: false, autoFinalize: false })
  parent.info("before the child")

  const scriptDir = makeDir(t)
  const child = writeBashScript(scriptDir, "child.sh", ['init_clog "child"', 'clog_warn "the child saw something odd"'])
  runBash(child, { ...process.env, ...parent.childEnv(), USER: "tester" })

  parent.info("after the child")
  parent.close()

  assert.deepEqual(archivesIn(join(parentDir, "_clog")), ["20261205_083000_000_parent_WARN.log"])
  const archive = readFileSync(parent.archivePath, "utf8")
  assert.match(archive, /before the child/)
  assert.match(archive, /\| WARN     \| .*the child saw something odd/)
  assert.match(archive, /after the child/)
})

test("TST-CLG-007: a bash child that logs without init_clog joins the run of its parent", (t) => {
  const parentDir = makeDir(t)
  const parent = createLogger({ name: "parent", dir: parentDir, now: () => AT, env: testEnv(), console: false, autoFinalize: false })
  t.after(() => parent.close())

  const scriptDir = makeDir(t)
  const child = writeBashScript(scriptDir, "lazy.sh", ['clog_info "from the lazy child"'])
  runBash(child, { ...process.env, ...parent.childEnv(), USER: "tester" })

  const line = readFileSync(parent.archivePath, "utf8").split("\n").find((l) => l.includes("from the lazy child"))
  assert.ok(line, "the line of the lazy child is in the archive of the parent")
  assert.match(line, new RegExp(`cmon_trace=${parent.traceId}$`))
  assert.ok(!existsSync(join(scriptDir, "_clog")), "the lazy child writes no archive of its own")
})

test("TST-CLG-004: a bash run that warns and then errs ends as one _ERROR archive", (t) => {
  const scriptDir = makeDir(t)
  const script = writeBashScript(scriptDir, "run.sh", [
    'init_clog "run"',
    'clog_warn "a warning first"',
    'clog_error "then an error"',
    'clog_info "and the run goes on"',
  ])
  runBash(script, bashRootEnv(t, scriptDir))

  const archives = archivesIn(join(scriptDir, "_clog"))
  assert.equal(archives.length, 1, archives.join(", "))
  assert.match(archives[0], /_run_ERROR\.log$/)
  const archive = readFileSync(join(scriptDir, "_clog", archives[0]), "utf8")
  assert.match(archive, /a warning first/)
  assert.match(archive, /then an error/)
  assert.match(archive, /and the run goes on/)
})

test("TST-CLG-007: in a bash run, the warning of a child renames the archive of the root at the end, in one archive", (t) => {
  const scriptDir = makeDir(t)
  const child = writeBashScript(scriptDir, "child.sh", ['init_clog "child"', 'clog_warn "the child warns"'])
  const root = writeBashScript(scriptDir, "root.sh", [
    'init_clog "root"',
    'clog_info "the root starts"',
    `bash "${child}"`,
    'clog_info "the root ends"',
  ])
  runBash(root, bashRootEnv(t, scriptDir))

  const archives = archivesIn(join(scriptDir, "_clog"))
  assert.equal(archives.length, 1, archives.join(", "))
  assert.match(archives[0], /_root_WARN\.log$/)
  const archive = readFileSync(join(scriptDir, "_clog", archives[0]), "utf8")
  assert.match(archive, /the root starts/)
  assert.match(archive, /the child warns/)
  assert.match(archive, /the root ends/)
})

test("TST-CLG-004: the bash root renames only at the end, so a child running beside a warning of the root stays in the run", (t) => {
  const scriptDir = makeDir(t)
  const child = writeBashScript(scriptDir, "background.sh", ['while [[ ! -f "$1" ]]; do sleep 0.05; done', 'clog_info "the background child writes after the warning"'])
  const go = join(scriptDir, "go")
  const root = writeBashScript(scriptDir, "root.sh", [
    'init_clog "root"',
    `bash "${child}" "${go}" &`,
    'clog_warn "the root warns while the child runs"',
    `touch "${go}"`,
    "wait",
  ])
  runBash(root, bashRootEnv(t, scriptDir))

  const archives = archivesIn(join(scriptDir, "_clog"))
  assert.equal(archives.length, 1, archives.join(", "))
  assert.match(archives[0], /_root_WARN\.log$/)
  assert.match(readFileSync(join(scriptDir, "_clog", archives[0]), "utf8"), /the background child writes after the warning/)
})

test("TST-CLG-005: the bash family deletes plain archives after 30 days and _ERROR, _ERR and _WARN archives after 150 days", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
  const names = ["20260101_000000_000_old.log", "20260101_000000_000_old_ERROR.log", "20260101_000000_000_old_ERR.log", "20260101_000000_000_old_WARN.log"]
  for (const name of names) {
    writeFileSync(join(clogDir, name), "a line\n")
    utimesSync(join(clogDir, name), old, old)
  }

  const ancient = new Date(Date.now() - 160 * 24 * 60 * 60 * 1000)
  const ancientNames = ["20250601_000000_000_old_ERROR.log", "20250601_000000_000_old_ERR.log", "20250601_000000_000_old_WARN.log"]
  for (const name of ancientNames) {
    writeFileSync(join(clogDir, name), "a line\n")
    utimesSync(join(clogDir, name), ancient, ancient)
  }

  runBash(writeBashScript(scriptDir, "cleanup.sh", ['init_clog "cleanup"']), bashRootEnv(t, scriptDir))

  const left = readdirSync(clogDir)
  assert.ok(!left.includes(names[0]), "the old plain archive is deleted")
  for (const kept of names.slice(1)) assert.ok(left.includes(kept), `${kept} is kept`)
  for (const gone of ancientNames) assert.ok(!left.includes(gone), `${gone} older than 150 days is deleted`)
})

test("TST-CLG-006: the bash family writes its console lines to stderr and keeps stdout for cprint", (t) => {
  const scriptDir = makeDir(t)
  const script = writeBashScript(scriptDir, "streams.sh", ['init_clog "streams"', 'clog_info "a log line"', 'clog_error "an error line"', 'cprint INFO "the result"'])
  const result = spawnSync("bash", [script], { env: bashRootEnv(t, scriptDir), encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "the result\n")
  assert.match(result.stderr, /a log line/)
  assert.match(result.stderr, /an error line/)
})

test("TST-CLG-006: a bash line stays one line with its columns when the message holds a pipe or a newline", (t) => {
  const scriptDir = makeDir(t)
  runBash(writeBashScript(scriptDir, "pipes.sh", ['init_clog "pipes"', "clog_info $'left | right\\nnext line'"]), bashRootEnv(t, scriptDir))

  const archive = readFileSync(join(scriptDir, "_clog", archivesIn(join(scriptDir, "_clog"))[0]), "utf8")
  const line = archive.split("\n").find((l) => l.includes("left"))
  assert.ok(line, archive)
  assert.match(line, /left \\\| right\\nnext line/)
  // time | level | caller | user | message | trace
  assert.equal(line.split(" | ").length, 6, line)
  assert.ok(!archive.includes("\nnext line"), "the newline does not start a line of its own")
})

test("TST-CLG-006: a bash message framed by line breaks for the console starts its archive line with its first word", (t) => {
  const scriptDir = makeDir(t)
  runBash(writeBashScript(scriptDir, "framed.sh", ['init_clog "framed"', "clog_info $'\\nREFUSED by the gate.\\n\\nThe way out.\\n'"]), bashRootEnv(t, scriptDir))

  const archive = readFileSync(join(scriptDir, "_clog", archivesIn(join(scriptDir, "_clog"))[0]), "utf8")
  const line = archive.split("\n").find((l) => l.includes("REFUSED"))
  assert.ok(line, archive)
  assert.match(line, / \| REFUSED by the gate\.\\n\\nThe way out\. \| /)
})

test("bash family uses safe default .gitignore, supports CMON_LOG_DIR, and redacts inline secrets", (t) => {
  const scriptDir = makeDir(t)
  runBash(
    writeBashScript(scriptDir, "sec.sh", [
      'init_clog "sec"',
      'clog_info "auth Bearer eyJhbGciOiJIUzI1NiJ9.supersecret and https://alice:hunter2@git.local/repo sk-123456789012345678901234"',
    ]),
    bashRootEnv(t, scriptDir),
  )

  const ignore = readFileSync(join(scriptDir, "_clog", ".gitignore"), "utf8")
  assert.match(ignore, /^\*$/m)
  assert.doesNotMatch(ignore, /!\*_ERR\.log/)

  const archive = readFileSync(join(scriptDir, "_clog", archivesIn(join(scriptDir, "_clog"))[0]), "utf8")
  assert.doesNotMatch(archive, /supersecret|hunter2|sk-1234567890/)
  assert.match(archive, /\[REDACTED\]/)

  const customLogDir = makeDir(t)
  runBash(
    writeBashScript(scriptDir, "custom.sh", ['init_clog "custom"', 'clog_info "in custom dir"']),
    { ...bashRootEnv(t, scriptDir), CMON_LOG_DIR: customLogDir },
  )
  const customArchives = archivesIn(customLogDir)
  assert.equal(customArchives.length, 1)
  assert.match(readFileSync(join(customLogDir, customArchives[0]), "utf8"), /in custom dir/)
})

test("TST-CLG-006: the bash family refuses a wrong call with its own verdict, the cause and the way out", (t) => {
  for (const refused of REFUSED_CALLS) {
    const scriptDir = makeDir(t)
    const script = writeBashScript(scriptDir, "gate.sh", ['init_clog "gate"', refused.call])
    const result = spawnSync("bash", [script], { env: bashRootEnv(t, scriptDir), encoding: "utf8" })

    assert.equal(result.status, 1, `the refused call ${refused.call} ended with ${result.status}`)
    assert.match(result.stderr, /^REFUSED: /m)
    assert.match(result.stderr, refused.cause)
    assert.match(result.stderr, /The way out:/)
    assert.doesNotMatch(result.stderr, /^ERR: /m)
    assert.doesNotMatch(result.stderr, /^WARN: /m)
  }
})

test("TST-CLG-014: the bash family writes a refused call into the archive with the name of the step", (t) => {
  const scriptDir = makeDir(t)
  const script = writeBashScript(scriptDir, "gate.sh", ['init_clog "gate"', 'clog_error "the message" --colour'])
  const result = spawnSync("bash", [script], { env: bashRootEnv(t, scriptDir), encoding: "utf8" })
  assert.equal(result.status, 1, result.stderr)

  const archive = readFileSync(join(scriptDir, "_clog", archivesIn(join(scriptDir, "_clog"))[0]), "utf8")
  const line = archive.split("\n").find((l) => l.includes("REFUSED"))
  assert.ok(line, archive)
  assert.match(line, /\| ERROR    \| gate:main:\d+ \| tester \| /)
  assert.match(line, /event=gate\.clog\.refused/)
})
