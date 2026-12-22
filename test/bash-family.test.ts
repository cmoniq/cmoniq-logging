import nodeTest, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createLogger } from "../src/index.js"
import { AT, BASH_FAMILY_SKIP, findBashFamily, makeDir, testEnv } from "./helpers.js"

const test = (name: string, fn: (t: TestContext) => void | Promise<void>) =>
  nodeTest(name, { skip: BASH_FAMILY_SKIP }, fn)

/** Writes a bash script that sources the family and runs the given lines. */
function writeScript(dir: string, name: string, lines: readonly string[]): string {
  const script = join(dir, name)
  writeFileSync(script, ["#!/usr/bin/env bash", "set -euo pipefail", `source "${findBashFamily()}"`, ...lines, ""].join("\n"))
  return script
}

/** Runs a bash script and fails the test with its output when it fails. */
function runBash(script: string, env: NodeJS.ProcessEnv): void {
  const result = spawnSync("bash", [script], { env, encoding: "utf8" })
  assert.equal(result.status, 0, `the bash script ${script} failed: ${result.stderr}${result.stdout}`)
}

/** Runs a bash script and returns what it wrote to stdout. */
function runBashOutput(script: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync("bash", [script], { env, encoding: "utf8" })
  assert.equal(result.status, 0, `the bash script ${script} failed: ${result.stderr}${result.stdout}`)
  return result.stdout.trim()
}

/**
 * The environment of a bash run that is the root of its run: nothing of a parent is inherited. A
 * run of a test writes below the temp folder (SRQ-CLG-019), so the folder beside the script is named.
 */
function rootEnv(t: TestContext, scriptDir: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: makeDir(t), USER: "tester", CMON_LOG_DIR: join(scriptDir, "_clog") }
}

/** The archives of a log directory, without the summaries. */
function archivesIn(clogDir: string): string[] {
  return readdirSync(clogDir).filter((name) => name.endsWith(".log") && !name.endsWith("_csummary.log"))
}

/** Writes an archive of a known size and age, so that the cap has something to weigh. */
function writeArchive(clogDir: string, name: string, size: number, ageDays = 0): void {
  const path = join(clogDir, name)
  writeFileSync(path, "x".repeat(size))
  const when = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000)
  utimesSync(path, when, when)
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
  const child = writeScript(scriptDir, "child.sh", ['init_clog "child"', 'clog_warn "the child saw something odd"'])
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
  const child = writeScript(scriptDir, "lazy.sh", ['clog_info "from the lazy child"'])
  runBash(child, { ...process.env, ...parent.childEnv(), USER: "tester" })

  const line = readFileSync(parent.archivePath, "utf8").split("\n").find((l) => l.includes("from the lazy child"))
  assert.ok(line, "the line of the lazy child is in the archive of the parent")
  assert.match(line, new RegExp(`cmon_trace=${parent.traceId}$`))
  assert.ok(!existsSync(join(scriptDir, "_clog")), "the lazy child writes no archive of its own")
})

test("TST-CLG-004: a bash run that warns and then errs ends as one _ERROR archive", (t) => {
  const scriptDir = makeDir(t)
  const script = writeScript(scriptDir, "run.sh", [
    'init_clog "run"',
    'clog_warn "a warning first"',
    'clog_error "then an error"',
    'clog_info "and the run goes on"',
  ])
  runBash(script, rootEnv(t, scriptDir))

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
  const child = writeScript(scriptDir, "child.sh", ['init_clog "child"', 'clog_warn "the child warns"'])
  const root = writeScript(scriptDir, "root.sh", [
    'init_clog "root"',
    'clog_info "the root starts"',
    `bash "${child}"`,
    'clog_info "the root ends"',
  ])
  runBash(root, rootEnv(t, scriptDir))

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
  const child = writeScript(scriptDir, "background.sh", ['while [[ ! -f "$1" ]]; do sleep 0.05; done', 'clog_info "the background child writes after the warning"'])
  const go = join(scriptDir, "go")
  const root = writeScript(scriptDir, "root.sh", [
    'init_clog "root"',
    `bash "${child}" "${go}" &`,
    'clog_warn "the root warns while the child runs"',
    `touch "${go}"`,
    "wait",
  ])
  runBash(root, rootEnv(t, scriptDir))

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

  runBash(writeScript(scriptDir, "cleanup.sh", ['init_clog "cleanup"']), rootEnv(t, scriptDir))

  const left = readdirSync(clogDir)
  assert.ok(!left.includes(names[0]), "the old plain archive is deleted")
  for (const kept of names.slice(1)) assert.ok(left.includes(kept), `${kept} is kept`)
  for (const gone of ancientNames) assert.ok(!left.includes(gone), `${gone} older than 150 days is deleted`)
})

test("TST-CLG-021: the bash family caps the archive folder, the plain archives go first, then the _WARN ones, then the _ERROR and _ERR ones", (t) => {
  const scriptDir = makeDir(t)
  const script = writeScript(scriptDir, "cap.sh", ['init_clog "cap"'])

  // The archives of a run that warned and of a run that failed, each in a folder of its own, so
  // that the tier of the failed archives shows for the _ERROR name and for the _ERR name.
  const folders = ["error", "err"]
  for (const folder of folders) {
    const clogDir = join(scriptDir, folder, "_clog")
    mkdirSync(clogDir, { recursive: true })
    writeArchive(clogDir, "20260101_000000_000_plain.log", 2000)
    writeArchive(clogDir, "20260101_000000_000_warn_WARN.log", 2000)
    writeArchive(clogDir, folder === "error" ? "20260101_000000_000_fail_ERROR.log" : "20260101_000000_000_fail_ERR.log", 2000)

    runBash(script, { ...rootEnv(t, scriptDir), CMON_LOG_DIR: clogDir, CMON_MAX_ARCHIVE_BYTES: "2500" })

    const left = readdirSync(clogDir)
    assert.ok(!left.includes("20260101_000000_000_plain.log"), "the plain archive goes first")
    assert.ok(!left.includes("20260101_000000_000_warn_WARN.log"), "the _WARN archive goes second")
    assert.ok(left.includes(folder === "error" ? "20260101_000000_000_fail_ERROR.log" : "20260101_000000_000_fail_ERR.log"), "the failed archive goes last")
  }
})

test("TST-CLG-021: the bash family evicts the oldest archive of a tier first, and archives of the same age go by their name", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeArchive(clogDir, "20260101_000000_000_old.log", 1000, 5)
  writeArchive(clogDir, "20260102_000000_000_new.log", 1000, 1)
  writeArchive(clogDir, "20260103_000000_000_aaa.log", 1000, 2)
  writeArchive(clogDir, "20260103_000000_000_bbb.log", 1000, 2)

  runBash(writeScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...rootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "2500" })

  const left = readdirSync(clogDir)
  assert.ok(!left.includes("20260101_000000_000_old.log"), "the oldest archive goes first")
  assert.ok(!left.includes("20260103_000000_000_aaa.log"), "the archive of the same age with the smaller name goes first")
  assert.ok(left.includes("20260103_000000_000_bbb.log"), "the archive of the same age with the larger name is kept")
  assert.ok(left.includes("20260102_000000_000_new.log"), "the newest archive is kept")
})

test("TST-CLG-021: the bash family never evicts the summary nor the archive of the running session", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeArchive(clogDir, "demo_csummary.log", 5000)
  writeArchive(clogDir, "session_host__abc.log", 5000)
  writeArchive(clogDir, "20260101_000000_000_plain.log", 1000)

  runBash(writeScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...rootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "1000", cmon_session: "host:abc" })

  const left = readdirSync(clogDir)
  assert.ok(left.includes("demo_csummary.log"), "the summary is never evicted")
  assert.ok(left.includes("session_host__abc.log"), "the archive of the running session is never evicted")
  assert.ok(!left.includes("20260101_000000_000_plain.log"), "the other archive goes")
})

test("TST-CLG-021: a cap of 0 disables the eviction of the bash family", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeArchive(clogDir, "20260101_000000_000_plain.log", 5000)

  runBash(writeScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...rootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "0" })

  assert.ok(readdirSync(clogDir).includes("20260101_000000_000_plain.log"), "the archive is kept")
})

test("TST-CLG-021: the bash family takes the cap from CMON_MAX_ARCHIVE_BYTES, and a value that is no count of bytes falls back to the default", (t) => {
  const scriptDir = makeDir(t)
  const script = writeScript(scriptDir, "cap.sh", ['echo "cap=[$(resolve_max_archive_bytes)]"'])
  const env = rootEnv(t, scriptDir)

  assert.equal(runBashOutput(script, env), "cap=[104857600]", "no value means the default of 100 MiB")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "4096" }), "cap=[4096]", "the environment sets the cap")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "0004096" }), "cap=[4096]", "zeros in front of the count are not octal")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "0" }), "cap=[0]", "a cap of 0 disables the eviction")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "not a number" }), "cap=[104857600]", "a value that is no number falls back to the default")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "-1" }), "cap=[104857600]", "a negative value falls back to the default")
})

test("TST-CLG-021: a broken cap in the bash family keeps the archives that a small cap would evict", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeArchive(clogDir, "20260101_000000_000_plain.log", 1000)

  runBash(writeScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...rootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "not a number" })

  assert.ok(readdirSync(clogDir).includes("20260101_000000_000_plain.log"), "the default of 100 MiB keeps the archive")
})

test("TST-CLG-006: the bash family writes its console lines to stderr and keeps stdout for cprint", (t) => {
  const scriptDir = makeDir(t)
  const script = writeScript(scriptDir, "streams.sh", ['init_clog "streams"', 'clog_info "a log line"', 'clog_error "an error line"', 'cprint INFO "the result"'])
  const result = spawnSync("bash", [script], { env: rootEnv(t, scriptDir), encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "the result\n")
  assert.match(result.stderr, /a log line/)
  assert.match(result.stderr, /an error line/)
})

test("TST-CLG-006: a bash line stays one line with its columns when the message holds a pipe or a newline", (t) => {
  const scriptDir = makeDir(t)
  runBash(writeScript(scriptDir, "pipes.sh", ['init_clog "pipes"', "clog_info $'left | right\\nnext line'"]), rootEnv(t, scriptDir))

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
  runBash(writeScript(scriptDir, "framed.sh", ['init_clog "framed"', "clog_info $'\\nREFUSED by the gate.\\n\\nThe way out.\\n'"]), rootEnv(t, scriptDir))

  const archive = readFileSync(join(scriptDir, "_clog", archivesIn(join(scriptDir, "_clog"))[0]), "utf8")
  const line = archive.split("\n").find((l) => l.includes("REFUSED"))
  assert.ok(line, archive)
  assert.match(line, / \| REFUSED by the gate\.\\n\\nThe way out\. \| /)
})

test("bash family uses safe default .gitignore, supports CMON_LOG_DIR, and redacts inline secrets", (t) => {
  const scriptDir = makeDir(t)
  runBash(
    writeScript(scriptDir, "sec.sh", [
      'init_clog "sec"',
      'clog_info "auth Bearer eyJhbGciOiJIUzI1NiJ9.supersecret and https://alice:hunter2@git.local/repo sk-123456789012345678901234"',
    ]),
    rootEnv(t, scriptDir),
  )

  const ignore = readFileSync(join(scriptDir, "_clog", ".gitignore"), "utf8")
  assert.match(ignore, /^\*$/m)
  assert.doesNotMatch(ignore, /!\*_ERR\.log/)

  const archive = readFileSync(join(scriptDir, "_clog", archivesIn(join(scriptDir, "_clog"))[0]), "utf8")
  assert.doesNotMatch(archive, /supersecret|hunter2|sk-1234567890/)
  assert.match(archive, /\[REDACTED\]/)

  const customLogDir = makeDir(t)
  runBash(
    writeScript(scriptDir, "custom.sh", ['init_clog "custom"', 'clog_info "in custom dir"']),
    { ...rootEnv(t, scriptDir), CMON_LOG_DIR: customLogDir },
  )
  const customArchives = archivesIn(customLogDir)
  assert.equal(customArchives.length, 1)
  assert.match(readFileSync(join(customLogDir, customArchives[0]), "utf8"), /in custom dir/)
})

test("TST-CLG-006: the bash family refuses a wrong call with its own verdict, the cause and the way out", (t) => {
  for (const refused of REFUSED_CALLS) {
    const scriptDir = makeDir(t)
    const script = writeScript(scriptDir, "gate.sh", ['init_clog "gate"', refused.call])
    const result = spawnSync("bash", [script], { env: rootEnv(t, scriptDir), encoding: "utf8" })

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
  const script = writeScript(scriptDir, "gate.sh", ['init_clog "gate"', 'clog_error "the message" --colour'])
  const result = spawnSync("bash", [script], { env: rootEnv(t, scriptDir), encoding: "utf8" })
  assert.equal(result.status, 1, result.stderr)

  const archive = readFileSync(join(scriptDir, "_clog", archivesIn(join(scriptDir, "_clog"))[0]), "utf8")
  const line = archive.split("\n").find((l) => l.includes("REFUSED"))
  assert.ok(line, archive)
  assert.match(line, /\| ERROR    \| gate:main:\d+ \| tester \| /)
  assert.match(line, /event=gate\.clog\.refused/)
})
