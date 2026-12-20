import type { TestContext } from "node:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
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
 * Finds the bash variation of the logging family, which lives in the repository that hosts this
 * package. The cross-language test needs the real family, not a stand-in for it.
 */
export function findBashFamily(): string {
  let dir = PACKAGE_ROOT
  for (let depth = 0; depth < 4; depth++) {
    const candidate = join(dir, "03_tools", "lib", "cmon_logging.sh")
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`the bash family of the logging family is not found above ${PACKAGE_ROOT}`)
}
