import nodeTest, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { BASH_FAMILY_SKIP, bashRootEnv, makeDir, runBash, runBashOutput, writeBashArchive, writeBashScript } from "./helpers.js"

const test = (name: string, fn: (t: TestContext) => void | Promise<void>) =>
  nodeTest(name, { skip: BASH_FAMILY_SKIP }, fn)

/**
 * The caps of the archive folder of one program in the bash family: the bytes and the count of the
 * archives. The TypeScript family proves them in test/archive-cap.test.ts and the Python family in
 * python/tests/test_archive_cap.py; the bash family keeps the same promise.
 */

test("TST-CLG-021: the bash family caps the archive folder by age alone, regardless of outcome", (t) => {
  const scriptDir = makeDir(t)
  const script = writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"'])

  const folders = ["error", "err"]
  for (const folder of folders) {
    const clogDir = join(scriptDir, folder, "_clog")
    mkdirSync(clogDir, { recursive: true })
    const failedName = folder === "error" ? "20260101_000000_000_fail_ERROR.log" : "20260101_000000_000_fail_ERR.log"
    writeBashArchive(clogDir, failedName, 2000, 3)
    writeBashArchive(clogDir, "20260102_000000_000_warn_WARN.log", 2000, 2)
    writeBashArchive(clogDir, "20260103_000000_000_plain.log", 2000, 1)

    runBash(script, { ...bashRootEnv(t, scriptDir), CMON_LOG_DIR: clogDir, CMON_MAX_ARCHIVE_BYTES: "2500" })

    const left = readdirSync(clogDir)
    assert.ok(!left.includes(failedName), "the oldest failed archive goes first")
    assert.ok(!left.includes("20260102_000000_000_warn_WARN.log"), "the older _WARN archive goes second")
    assert.ok(left.includes("20260103_000000_000_plain.log"), "the newest ordinary archive stays")
  }
})

test("TST-CLG-021: in the bash family, 3000 _ERROR archives from one day do not remove a newer ordinary archive", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  for (let i = 0; i < 3000; i += 1) {
    const pad = String(i).padStart(4, "0")
    writeBashArchive(clogDir, `20260101_000000_${pad}_fail_ERROR.log`, 64, 5)
  }
  writeBashArchive(clogDir, "20260102_000000_000_plain.log", 64, 1)

  const script = writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"'])
  runBash(script, { ...bashRootEnv(t, scriptDir), CMON_LOG_DIR: clogDir })
  assert.ok(readdirSync(clogDir).includes("20260102_000000_000_plain.log"), "the newer ordinary archive survives under default caps")

  runBash(script, { ...bashRootEnv(t, scriptDir), CMON_LOG_DIR: clogDir, CMON_MAX_ARCHIVE_FILES: "2000" })
  assert.ok(readdirSync(clogDir).includes("20260102_000000_000_plain.log"), "the newer ordinary archive survives even under a 2000-file cap")
})

test("TST-CLG-021: the bash family evicts the oldest archive first, and archives of the same age go by their name", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeBashArchive(clogDir, "20260101_000000_000_old_ERROR.log", 1000, 5)
  writeBashArchive(clogDir, "20260102_000000_000_new.log", 1000, 1)
  writeBashArchive(clogDir, "20260103_000000_000_aaa_WARN.log", 1000, 2)
  writeBashArchive(clogDir, "20260103_000000_000_bbb.log", 1000, 2)

  runBash(writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...bashRootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "2500" })

  const left = readdirSync(clogDir)
  assert.ok(!left.includes("20260101_000000_000_old_ERROR.log"), "the oldest archive goes first")
  assert.ok(!left.includes("20260103_000000_000_aaa_WARN.log"), "the archive of the same age with the smaller name goes first")
  assert.ok(left.includes("20260103_000000_000_bbb.log"), "the archive of the same age with the larger name is kept")
  assert.ok(left.includes("20260102_000000_000_new.log"), "the newest archive is kept")
})

test("TST-CLG-021: the bash family never evicts the summary nor the archive of the running session by age or by cap", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeBashArchive(clogDir, "demo_csummary.log", 5000, 45)
  writeBashArchive(clogDir, "session_host__abc.log", 5000, 45)
  writeBashArchive(clogDir, "20260101_000000_000_expired.log", 500, 45)
  writeBashArchive(clogDir, "20260101_000000_000_plain.log", 1000, 1)

  runBash(writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...bashRootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "1000", cmon_session: "host:abc" })

  const left = readdirSync(clogDir)
  assert.ok(left.includes("demo_csummary.log"), "the summary is never deleted")
  assert.ok(left.includes("session_host__abc.log"), "the archive of the running session survives both age deletion and cap")
  assert.ok(!left.includes("20260101_000000_000_expired.log"), "another expired archive goes by age")
  assert.ok(!left.includes("20260101_000000_000_plain.log"), "the other archive goes by cap")
})

test("TST-CLG-021: a cap of 0 disables the eviction of the bash family", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeBashArchive(clogDir, "20260101_000000_000_plain.log", 5000)

  runBash(writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...bashRootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "0" })

  assert.ok(readdirSync(clogDir).includes("20260101_000000_000_plain.log"), "the archive is kept")
})

test("TST-CLG-021: the bash family takes the cap from CMON_MAX_ARCHIVE_BYTES, and a value that is no count of bytes falls back to the default", (t) => {
  const scriptDir = makeDir(t)
  const script = writeBashScript(scriptDir, "cap.sh", ['echo "cap=[$(resolve_max_archive_bytes)]"'])
  const env = bashRootEnv(t, scriptDir)

  assert.equal(runBashOutput(script, env), "cap=[1073741824]", "no value means the default of 1 GiB")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "4096" }), "cap=[4096]", "the environment sets the cap")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "0004096" }), "cap=[4096]", "zeros in front of the count are not octal")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "0" }), "cap=[0]", "a cap of 0 disables the eviction")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "not a number" }), "cap=[1073741824]", "a value that is no number falls back to the default")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_BYTES: "-1" }), "cap=[1073741824]", "a negative value falls back to the default")
})

test("TST-CLG-021: a broken cap in the bash family keeps the archives that a small cap would evict", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeBashArchive(clogDir, "20260101_000000_000_plain.log", 1000)

  runBash(writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...bashRootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "not a number" })

  assert.ok(readdirSync(clogDir).includes("20260101_000000_000_plain.log"), "the default of 1 GiB keeps the archive")
})

test("TST-CLG-021: the bash family caps the count of the archive files by age alone, regardless of outcome", (t) => {
  const scriptDir = makeDir(t)
  const script = writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"'])

  const folders = ["error", "err"]
  for (const folder of folders) {
    const clogDir = join(scriptDir, folder, "_clog")
    mkdirSync(clogDir, { recursive: true })
    const failedName = folder === "error" ? "20260101_000000_000_fail_ERROR.log" : "20260101_000000_000_fail_ERR.log"
    writeBashArchive(clogDir, failedName, 1000, 3)
    writeBashArchive(clogDir, "20260102_000000_000_warn_WARN.log", 1000, 2)
    writeBashArchive(clogDir, "20260103_000000_000_plain.log", 1000, 1)

    runBash(script, { ...bashRootEnv(t, scriptDir), CMON_LOG_DIR: clogDir, CMON_MAX_ARCHIVE_FILES: "1" })

    const left = readdirSync(clogDir)
    assert.ok(!left.includes(failedName), "the oldest failed archive goes first")
    assert.ok(!left.includes("20260102_000000_000_warn_WARN.log"), "the older _WARN archive goes second")
    assert.ok(left.includes("20260103_000000_000_plain.log"), "the newest ordinary archive stays")
  }
})

test("TST-CLG-021: the bash family never evicts the summary nor the archive of the running session, and the archive of the running session counts towards the cap", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeBashArchive(clogDir, "demo_csummary.log", 5000)
  writeBashArchive(clogDir, "session_host__abc.log", 5000)
  writeBashArchive(clogDir, "20260101_000000_000_plain.log", 1000, 2)
  writeBashArchive(clogDir, "20260102_000000_000_plain2.log", 1000, 1)

  runBash(writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...bashRootEnv(t, scriptDir), CMON_MAX_ARCHIVE_FILES: "2", cmon_session: "host:abc" })

  const left = readdirSync(clogDir)
  assert.ok(left.includes("demo_csummary.log"), "the summary is never evicted")
  assert.ok(left.includes("session_host__abc.log"), "the archive of the running session is never evicted")
  assert.ok(!left.includes("20260101_000000_000_plain.log"), "the oldest archive goes, because the archive of the running session counts towards the cap")
  assert.ok(left.includes("20260102_000000_000_plain2.log"), "the newer archive is kept")
})

test("TST-CLG-021: the bash family takes the count cap from CMON_MAX_ARCHIVE_FILES, and a value that is no count of files falls back to the default", (t) => {
  const scriptDir = makeDir(t)
  const script = writeBashScript(scriptDir, "cap.sh", ['echo "cap=[$(resolve_max_archive_files)]"'])
  const env = bashRootEnv(t, scriptDir)

  assert.equal(runBashOutput(script, env), "cap=[100000]", "no value means the default of 100000 files")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_FILES: "500" }), "cap=[500]", "the environment sets the cap")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_FILES: "0000500" }), "cap=[500]", "zeros in front of the count are not octal")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_FILES: "0" }), "cap=[0]", "a cap of 0 disables that cap")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_FILES: "not a number" }), "cap=[100000]", "a value that is no number falls back to the default")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_FILES: "-1" }), "cap=[100000]", "a negative value falls back to the default")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_FILES: "9007199254740991" }), "cap=[9007199254740991]", "the largest count the family holds exactly is a cap")
  assert.equal(runBashOutput(script, { ...env, CMON_MAX_ARCHIVE_FILES: "9007199254740992" }), "cap=[100000]", "a count beyond it falls back to the default, as the typescript family does")
})

test("TST-CLG-021: a count cap of 0 disables the eviction of the bash family, and the byte cap keeps its own", (t) => {
  const scriptDir = makeDir(t)
  const clogDir = join(scriptDir, "_clog")
  mkdirSync(clogDir)
  writeBashArchive(clogDir, "20260101_000000_000_plain.log", 5000)

  runBash(writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...bashRootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "0", CMON_MAX_ARCHIVE_FILES: "0" })
  assert.ok(readdirSync(clogDir).includes("20260101_000000_000_plain.log"), "both caps of 0 keep the archive")

  runBash(writeBashScript(scriptDir, "cap.sh", ['init_clog "cap"']), { ...bashRootEnv(t, scriptDir), CMON_MAX_ARCHIVE_BYTES: "1000", CMON_MAX_ARCHIVE_FILES: "0" })
  assert.ok(!readdirSync(clogDir).includes("20260101_000000_000_plain.log"), "the byte cap evicts, although the count cap is disabled")
})
