import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  cleanupOldArchives,
  createLogger,
  DEFAULT_MAX_ARCHIVE_BYTES,
  DEFAULT_MAX_ARCHIVE_FILES,
  resolveMaxArchiveBytes,
  resolveMaxArchiveFiles,
} from "../src/index.js"
import { AT, makeDir, testEnv } from "./helpers.js"

/** The day of the clock of the family, so that the ages of the archives are known. */
const DAY = 24 * 60 * 60 * 1000

/** Writes an archive of a known size and age, so that the cap has something to weigh. */
function writeArchive(dir: string, name: string, size: number, ageDays = 0): void {
  const path = join(dir, name)
  writeFileSync(path, "x".repeat(size))
  const when = new Date(AT.getTime() - ageDays * DAY)
  utimesSync(path, when, when)
}

/** The bytes of the archives that are left in the directory; the summary does not count. */
function archiveBytes(dir: string): number {
  let total = 0
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".log") && !name.endsWith(".jsonl")) continue
    if (name.endsWith("_csummary.log") || name.endsWith("_csummary.1.log")) continue
    total += statSync(join(dir, name)).size
  }
  return total
}

test("TST-CLG-021: defaults are 1 GiB and 100000 files, and cap evicts the oldest archives first regardless of outcome", (t) => {
  assert.equal(DEFAULT_MAX_ARCHIVE_BYTES, 1024 * 1024 * 1024, "default byte cap is 1 GiB")
  assert.equal(DEFAULT_MAX_ARCHIVE_FILES, 100_000, "default file-count cap is 100000")

  const dir = makeDir(t)
  writeArchive(dir, "20260101_000000_000_fail_ERROR.log", 2000, 3)
  writeArchive(dir, "20260102_000000_000_warn_WARN.log", 2000, 2)
  writeArchive(dir, "20260103_000000_000_plain.log", 2000, 1)

  cleanupOldArchives(dir, AT, 30, 0, 150, 2500)

  assert.ok(!existsSync(join(dir, "20260101_000000_000_fail_ERROR.log")), "the oldest ERROR archive goes first")
  assert.ok(!existsSync(join(dir, "20260102_000000_000_warn_WARN.log")), "the older WARN archive goes second")
  assert.ok(existsSync(join(dir, "20260103_000000_000_plain.log")), "the newest ordinary archive stays")
  assert.ok(archiveBytes(dir) <= 2500, "the directory fits the cap")
})

test("TST-CLG-021: 3000 _ERROR archives from one day do not remove a newer ordinary archive", (t) => {
  const dir = makeDir(t)
  for (let i = 0; i < 3000; i += 1) {
    const pad = String(i).padStart(4, "0")
    writeArchive(dir, `20260101_000000_${pad}_fail_ERROR.log`, 64, 5)
  }
  writeArchive(dir, "20260102_000000_000_plain.log", 64, 1)

  // Under defaults (1 GiB, 100000 files), every archive survives.
  cleanupOldArchives(dir, AT, 30, 0, 150)
  assert.ok(existsSync(join(dir, "20260102_000000_000_plain.log")), "the newer ordinary archive survives under default caps")
  assert.equal(readdirSync(dir).filter((n) => n.endsWith(".log")).length, 3001)

  // Under a tighter file cap (2000), older _ERROR archives are evicted first and the newer ordinary archive still survives.
  cleanupOldArchives(dir, AT, 30, 0, 150, DEFAULT_MAX_ARCHIVE_BYTES, undefined, 2000)
  assert.ok(existsSync(join(dir, "20260102_000000_000_plain.log")), "the newer ordinary archive survives even when capped below 3000")
  assert.equal(readdirSync(dir).filter((n) => n.endsWith(".log")).length, 2000)
})

test("TST-CLG-021: the oldest archive goes first, and archives of the same age go by name", (t) => {
  const dir = makeDir(t)
  writeArchive(dir, "20260101_000000_000_old.log", 1000, 5)
  writeArchive(dir, "20260102_000000_000_new.log", 1000, 1)

  cleanupOldArchives(dir, AT, 30, 0, 150, 1500)

  assert.ok(!existsSync(join(dir, "20260101_000000_000_old.log")), "the older archive goes first")
  assert.ok(existsSync(join(dir, "20260102_000000_000_new.log")), "the newer archive stays")

  const sameAge = makeDir(t)
  writeArchive(sameAge, "20260101_000000_000_aaa_ERROR.log", 1000, 2)
  writeArchive(sameAge, "20260101_000000_000_bbb.log", 1000, 2)

  cleanupOldArchives(sameAge, AT, 30, 0, 150, 1500)

  assert.ok(!existsSync(join(sameAge, "20260101_000000_000_aaa_ERROR.log")), "at equal age, the smaller name goes first regardless of outcome")
  assert.ok(existsSync(join(sameAge, "20260101_000000_000_bbb.log")), "the second name stays")
})

test("TST-CLG-021: the summary and the archive of the running session survive both age deletion and the cap", (t) => {
  const dir = makeDir(t)
  writeArchive(dir, "demo_csummary.log", 5000, 45)
  writeArchive(dir, "session_host__abc.log", 5000, 45)
  writeArchive(dir, "20260101_000000_000_expired.log", 500, 45)
  writeArchive(dir, "20260101_000000_000_plain.log", 1000, 1)

  cleanupOldArchives(dir, AT, 30, 0, 150, 1000, "session_host__abc.log")

  assert.ok(existsSync(join(dir, "demo_csummary.log")), "the summary is never deleted by age or cap")
  assert.ok(existsSync(join(dir, "session_host__abc.log")), "the archive of the running session survives both age deletion and cap")
  assert.ok(!existsSync(join(dir, "20260101_000000_000_expired.log")), "another expired archive goes by age")
  assert.ok(!existsSync(join(dir, "20260101_000000_000_plain.log")), "the other archive goes by cap")
})

test("TST-CLG-021: a cap of 0 disables the eviction", (t) => {
  const dir = makeDir(t)
  writeArchive(dir, "20260101_000000_000_plain.log", 5000, 1)

  cleanupOldArchives(dir, AT, 30, 0, 150, 0)

  assert.ok(existsSync(join(dir, "20260101_000000_000_plain.log")), "the archive stays")
})

test("TST-CLG-021: the cap comes from CMON_MAX_ARCHIVE_BYTES, and a broken value falls back to the default", () => {
  assert.equal(resolveMaxArchiveBytes({}), DEFAULT_MAX_ARCHIVE_BYTES, "no value means the default")
  assert.equal(resolveMaxArchiveBytes({ CMON_MAX_ARCHIVE_BYTES: "4096" }), 4096, "the environment sets the cap")
  assert.equal(resolveMaxArchiveBytes({ CMON_MAX_ARCHIVE_BYTES: "0" }), 0, "zero disables the cap")
  assert.equal(
    resolveMaxArchiveBytes({ CMON_MAX_ARCHIVE_BYTES: "not a number" }),
    DEFAULT_MAX_ARCHIVE_BYTES,
    "a value that is no number falls back to the default",
  )
  assert.equal(
    resolveMaxArchiveBytes({ CMON_MAX_ARCHIVE_BYTES: "-1" }),
    DEFAULT_MAX_ARCHIVE_BYTES,
    "a negative value falls back to the default",
  )
  assert.equal(
    resolveMaxArchiveBytes({ CMON_MAX_ARCHIVE_BYTES: "4096" }, 8192),
    8192,
    "the option of the logger wins over the environment",
  )
  assert.equal(
    resolveMaxArchiveBytes({ CMON_MAX_ARCHIVE_BYTES: "9007199254740991" }),
    9007199254740991,
    "the largest count the family holds exactly is a cap",
  )
  assert.equal(
    resolveMaxArchiveBytes({ CMON_MAX_ARCHIVE_BYTES: "9007199254740992" }),
    DEFAULT_MAX_ARCHIVE_BYTES,
    "a count beyond it falls back to the default",
  )
})

test("TST-CLG-021: the logger takes the cap from the environment and from its own option", (t) => {
  const fromEnv = makeDir(t)
  const envClog = join(fromEnv, "_clog")
  mkdirSync(envClog, { recursive: true })
  writeArchive(envClog, "20260101_000000_000_old.log", 4000, 1)

  const envLogger = createLogger({
    name: "demo",
    dir: fromEnv,
    now: () => AT,
    env: testEnv({ CMON_MAX_ARCHIVE_BYTES: "1000" }),
    console: false,
    autoFinalize: false,
  })
  t.after(() => envLogger.close())

  assert.ok(!existsSync(join(envClog, "20260101_000000_000_old.log")), "the archive over the cap is evicted")

  const fromOption = makeDir(t)
  const optionClog = join(fromOption, "_clog")
  mkdirSync(optionClog, { recursive: true })
  writeArchive(optionClog, "20260101_000000_000_old.log", 4000, 1)

  const optionLogger = createLogger({
    name: "demo",
    dir: fromOption,
    now: () => AT,
    env: testEnv({ CMON_MAX_ARCHIVE_BYTES: "1000" }),
    maxArchiveBytes: 100000,
    console: false,
    autoFinalize: false,
  })
  t.after(() => optionLogger.close())

  assert.ok(existsSync(join(optionClog, "20260101_000000_000_old.log")), "the option of the logger wins")
})

test("TST-CLG-021: the cap and the age retention work together", (t) => {
  const dir = makeDir(t)
  writeArchive(dir, "20260101_000000_000_old.log", 1000, 40)
  writeArchive(dir, "20260101_000000_000_recent_WARN.log", 4000, 2)
  writeArchive(dir, "20260102_000000_000_recent.log", 4000, 1)
  writeArchive(dir, "20260101_000000_000_old_ERROR.log", 1000, 200)

  cleanupOldArchives(dir, AT, 30, 0, 150, 5000)

  assert.ok(!existsSync(join(dir, "20260101_000000_000_old.log")), "the old plain archive goes by its age")
  assert.ok(!existsSync(join(dir, "20260101_000000_000_old_ERROR.log")), "the old ERROR archive goes by its age")
  assert.ok(!existsSync(join(dir, "20260101_000000_000_recent_WARN.log")), "the older WARN archive goes by the cap before the newer plain archive")
  assert.ok(existsSync(join(dir, "20260102_000000_000_recent.log")), "the newer plain archive stays")
})

test("TST-CLG-021: the file-count cap evicts the oldest tiny archives regardless of outcome and spares the summary and the archive of the running session", (t) => {
  const dir = makeDir(t)
  writeArchive(dir, "demo_csummary.log", 200, 1)
  writeArchive(dir, "session_host__live.log", 200, 1)
  writeArchive(dir, "20260101_000000_000_fail_ERROR.log", 200, 4)
  writeArchive(dir, "20260102_000000_000_warn_WARN.log", 200, 3)
  writeArchive(dir, "20260103_000000_000_plain_1.log", 200, 2)
  writeArchive(dir, "20260104_000000_000_plain_2.log", 200, 1)

  // Total logical bytes (1200) is far below byte cap (100000), so only maxArchiveFiles=3 triggers eviction.
  cleanupOldArchives(dir, AT, 30, 0, 150, 100000, "session_host__live.log", 3)

  assert.ok(existsSync(join(dir, "demo_csummary.log")), "summary is never counted or evicted")
  assert.ok(existsSync(join(dir, "session_host__live.log")), "running session archive survives")
  assert.ok(!existsSync(join(dir, "20260101_000000_000_fail_ERROR.log")), "oldest archive (ERROR) goes first")
  assert.ok(!existsSync(join(dir, "20260102_000000_000_warn_WARN.log")), "second oldest archive (WARN) goes next")
  assert.ok(existsSync(join(dir, "20260103_000000_000_plain_1.log")), "newer plain archive survives within cap")
  assert.ok(existsSync(join(dir, "20260104_000000_000_plain_2.log")), "newest plain archive survives within cap")

  assert.equal(resolveMaxArchiveFiles({}), DEFAULT_MAX_ARCHIVE_FILES)
  assert.equal(resolveMaxArchiveFiles({ CMON_MAX_ARCHIVE_FILES: "500" }), 500)
  assert.equal(resolveMaxArchiveFiles({ CMON_MAX_ARCHIVE_FILES: "0" }), 0)
  assert.equal(resolveMaxArchiveFiles({ CMON_MAX_ARCHIVE_FILES: "bad" }), DEFAULT_MAX_ARCHIVE_FILES)
  assert.equal(resolveMaxArchiveFiles({ CMON_MAX_ARCHIVE_FILES: "500" }, 250), 250)
  assert.equal(
    resolveMaxArchiveFiles({ CMON_MAX_ARCHIVE_FILES: "9007199254740992" }),
    DEFAULT_MAX_ARCHIVE_FILES,
    "a count beyond the largest the family holds exactly falls back to the default",
  )
})
