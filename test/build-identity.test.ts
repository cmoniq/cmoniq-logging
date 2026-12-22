import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { BUILD_IDENTITY_FILE, loadedBuildIdentity, UNKNOWN_BUILD_IDENTITY } from "../src/build-identity.js"
import { parseLogLine } from "../src/index.js"
import { BASH_FAMILY_SKIP, findBashFamily, makeDir } from "./helpers.js"

/**
 * The identity of the build a run was made of: the run log answers "which build produced this
 * run" (SRQ-CLG-016). The identity is read once, from the file the build path writes next to
 * the built code, so that a build that is replaced while the process runs does not change what
 * the run reports. A build without that file is unknown, and the run says so.
 */

/** The identity of a build that was stamped by the build path. */
const FIRST_BUILD = "b01a25e9203674de"

/** The identity of the build that replaced the first one on the disk. */
const SECOND_BUILD = "c4f0a1d27b3e9f52"

/** The stamp of a build, as the build path writes it. */
function stampOf(identity: string): string {
  return JSON.stringify({ identity, builtAt: "2026-12-18T10:00:00.000Z" }, null, 2) + "\n"
}

/** The end line of the only archive of a folder. */
function endLineIn(dir: string): string {
  const archive = readdirSync(dir, { recursive: true }).map(String).find((name) => name.endsWith(".log"))
  assert.ok(archive, `the run left an archive in ${dir}`)
  const lines = readFileSync(join(dir, archive), "utf8").trim().split("\n")
  return lines.find((line) => line.includes("run.finished")) ?? assert.fail(`no end line in ${archive}`)
}

/** A program that logs one line and ends its run, so that the archive holds an end line. */
function programIn(dir: string, body = ""): string {
  const library = new URL("../src/index.js", import.meta.url).href
  const script = join(dir, "tool.mjs")
  writeFileSync(
    script,
    [
      `import { writeFileSync } from "node:fs"`,
      `import { createLogger } from "${library}"`,
      `const logger = createLogger({ name: "demo", dir: process.argv[2], console: false })`,
      `logger.info("the work")`,
      body,
      `logger.close(0)`,
      "",
    ].join("\n"),
  )
  return script
}

/** Runs a program and answers with the end line of its archive. */
function endLineOf(script: string, logDir: string): string {
  const result = spawnSync(process.execPath, [script, logDir], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  return endLineIn(logDir)
}

/** The environment of a bash run that is the root of its run: nothing of a parent is inherited. */
function rootEnv(t: TestContext, scriptDir: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: makeDir(t), USER: "tester", CMON_LOG_DIR: join(scriptDir, "_clog") }
}

test("TST-CLG-016: the end line of a run names the build the program loaded and stays readable", (t) => {
  const dir = makeDir(t)
  writeFileSync(join(dir, BUILD_IDENTITY_FILE), stampOf(FIRST_BUILD))
  const script = programIn(dir)

  const end = endLineOf(script, join(dir, "logs"))

  assert.match(end, new RegExp(`build_id=${FIRST_BUILD}\\b`), end)
  const parsed = parseLogLine(end)
  assert.ok(parsed, "the end line parses")
  assert.equal(parsed.event, "demo.run.finished")
})

test("TST-CLG-016: a program of a build without an identity reports the build as unknown", (t) => {
  const dir = makeDir(t)
  const script = programIn(dir)

  const end = endLineOf(script, join(dir, "logs"))

  assert.match(end, new RegExp(`build_id=${UNKNOWN_BUILD_IDENTITY}\\b`), end)
})

test("TST-CLG-016: the identity of a build is read once, so a build that is replaced on the disk does not change the run", (t) => {
  const dir = makeDir(t)
  const stamp = join(dir, BUILD_IDENTITY_FILE)
  writeFileSync(stamp, stampOf(FIRST_BUILD))
  // The build is replaced while the run is alive: the run reports the build it loaded.
  const script = programIn(
    dir,
    `writeFileSync(${JSON.stringify(stamp)}, ${JSON.stringify(stampOf(SECOND_BUILD))})`,
  )

  const first = endLineOf(script, join(dir, "logs1"))
  assert.match(first, new RegExp(`build_id=${FIRST_BUILD}\\b`), first)
  assert.doesNotMatch(first, new RegExp(`build_id=${SECOND_BUILD}\\b`), first)

  // A run that starts after the replacement reports the build that stands on the disk.
  const second = endLineOf(script, join(dir, "logs2"))
  assert.match(second, new RegExp(`build_id=${SECOND_BUILD}\\b`), second)
})

test("TST-CLG-016: the identity of the build is redacted like every other value", (t) => {
  const dir = makeDir(t)
  writeFileSync(join(dir, BUILD_IDENTITY_FILE), stampOf("ghp_AAAAAAAAAAAAAAAAAAAA"))
  const script = programIn(dir)

  const end = endLineOf(script, join(dir, "logs"))

  assert.match(end, /build_id=\[REDACTED\]/, end)
  assert.doesNotMatch(end, /ghp_/, "the secret of the stamp does not reach the archive")
})

test("TST-CLG-016: the identity of a build is read from the file next to the built code", (t) => {
  const dir = makeDir(t)
  const script = join(dir, "tool.mjs")
  writeFileSync(script, "// the built code\n")
  writeFileSync(join(dir, BUILD_IDENTITY_FILE), stampOf(FIRST_BUILD))

  assert.equal(loadedBuildIdentity(script), FIRST_BUILD)
})

test("TST-CLG-016: a build whose stamp cannot be read is unknown", (t) => {
  const dir = makeDir(t)
  writeFileSync(join(dir, "tool.mjs"), "// the built code\n")
  writeFileSync(join(dir, "other.mjs"), "// the built code\n")
  writeFileSync(join(dir, "third.mjs"), "// the built code\n")
  writeFileSync(join(dir, "fourth.mjs"), "// the built code\n")

  assert.equal(loadedBuildIdentity(join(dir, "tool.mjs")), UNKNOWN_BUILD_IDENTITY, "no stamp at all")

  writeFileSync(join(dir, BUILD_IDENTITY_FILE), "not json at all")
  assert.equal(loadedBuildIdentity(join(dir, "other.mjs")), UNKNOWN_BUILD_IDENTITY, "a stamp that is not json")

  writeFileSync(join(dir, BUILD_IDENTITY_FILE), JSON.stringify({ builtAt: "2026-12-18T10:00:00.000Z" }))
  assert.equal(loadedBuildIdentity(join(dir, "third.mjs")), UNKNOWN_BUILD_IDENTITY, "a stamp without an identity")

  writeFileSync(join(dir, BUILD_IDENTITY_FILE), JSON.stringify({ identity: "a b|c" }))
  assert.equal(loadedBuildIdentity(join(dir, "fourth.mjs")), UNKNOWN_BUILD_IDENTITY, "an identity that could forge a line")
})

test("TST-CLG-016: the end line of a bash run names the build the script belongs to", { skip: BASH_FAMILY_SKIP }, (t) => {
  const scriptDir = makeDir(t)
  writeFileSync(join(scriptDir, BUILD_IDENTITY_FILE), stampOf(FIRST_BUILD))
  const script = join(scriptDir, "run.sh")
  writeFileSync(
    script,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `source "${findBashFamily()}"`,
      'init_clog "run"',
      'clog_info "the work"',
      "",
    ].join("\n"),
  )

  const result = spawnSync("bash", [script], { env: rootEnv(t, scriptDir), encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)

  const end = endLineIn(join(scriptDir, "_clog"))
  assert.match(end, new RegExp(`build_id=${FIRST_BUILD}\\b`), end)
})

test("TST-CLG-016: the end line of a bash run of a build without an identity names the build as unknown", { skip: BASH_FAMILY_SKIP }, (t) => {
  const scriptDir = makeDir(t)
  const script = join(scriptDir, "run.sh")
  writeFileSync(
    script,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `source "${findBashFamily()}"`,
      'init_clog "run"',
      'clog_info "the work"',
      "",
    ].join("\n"),
  )

  const result = spawnSync("bash", [script], { env: rootEnv(t, scriptDir), encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)

  const end = endLineIn(join(scriptDir, "_clog"))
  assert.match(end, new RegExp(`build_id=${UNKNOWN_BUILD_IDENTITY}\\b`), end)
})
