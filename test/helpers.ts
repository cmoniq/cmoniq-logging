import type { TestContext } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { WritableLike } from "../src/index.js"

/** The moment every test of the family writes at, so that the names of the files are stable. */
export const AT = new Date(2026, 11, 5, 8, 30, 0, 0)

/** The root of the package, so that a test finds the bash family of the ecosystem beside it. */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

/** The environment of a program under test: the user is always known, the rest is given. */
export function testEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { USER: "tester", ...extra }
}

/** A directory that lives until the test ends, and that the test may write into. */
export function makeDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "cmon-logging-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A stream that keeps what was written into it, so that a test can read it. */
export function memoryStream(isTTY = false): WritableLike & { output: () => string } {
  let buf = ""
  return {
    isTTY,
    write(chunk: string) {
      buf += chunk
      return true
    },
    output: () => buf,
  }
}

/**
 * Looks up the bash variation of the logging family (`03_tools/lib/cmon_logging.sh`) in an
 * enclosing monorepo, or returns `null` in a standalone package checkout (e.g. GitHub CI).
 */
export function tryFindBashFamily(): string | null {
  let dir = PACKAGE_ROOT
  for (let depth = 0; depth < 4; depth++) {
    const candidate = join(dir, "03_tools", "lib", "cmon_logging.sh")
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/** Skip reason for cross-language bash tests when running outside the enclosing monorepo. */
export const BASH_FAMILY_SKIP: string | false =
  tryFindBashFamily() !== null ? false : "monorepo bash family (03_tools/lib/cmon_logging.sh) not present in standalone checkout"

/**
 * Finds the bash variation of the logging family, which lives in the repository that hosts this
 * package. The cross-language test needs the real family, not a stand-in for it.
 */
export function findBashFamily(): string {
  const found = tryFindBashFamily()
  if (found !== null) return found
  throw new Error(`the bash family of the logging family is not found above ${PACKAGE_ROOT}`)
}

/** Writes a bash script that sources the family and runs the given lines. */
export function writeBashScript(dir: string, name: string, lines: readonly string[]): string {
  const script = join(dir, name)
  writeFileSync(script, ["#!/usr/bin/env bash", "set -euo pipefail", `source "${findBashFamily()}"`, ...lines, ""].join("\n"))
  return script
}

/** Runs a bash script and fails the test with its output when it fails. */
export function runBash(script: string, env: NodeJS.ProcessEnv): void {
  const result = spawnSync("bash", [script], { env, encoding: "utf8" })
  assert.equal(result.status, 0, `the bash script ${script} failed: ${result.stderr}${result.stdout}`)
}

/** Runs a bash script and returns what it wrote to stdout. */
export function runBashOutput(script: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync("bash", [script], { env, encoding: "utf8" })
  assert.equal(result.status, 0, `the bash script ${script} failed: ${result.stderr}${result.stdout}`)
  return result.stdout.trim()
}

/**
 * The environment of a bash run that is the root of its run: nothing of a parent is inherited. A
 * run of a test writes below the temp folder (SRQ-CLG-019), so the folder beside the script is named.
 */
export function bashRootEnv(t: TestContext, scriptDir: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: makeDir(t), USER: "tester", CMON_LOG_DIR: join(scriptDir, "_clog") }
}

/** Writes an archive of a known size and age, so that the cap has something to weigh. */
export function writeBashArchive(clogDir: string, name: string, size: number, ageDays = 0): void {
  const path = join(clogDir, name)
  writeFileSync(path, "x".repeat(size))
  const when = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000)
  utimesSync(path, when, when)
}
