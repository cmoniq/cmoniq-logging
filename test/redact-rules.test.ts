import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { countGroups, loadRedactRules, redactText, REDACT_RULES_PATH } from "../src/redact.js"
import { BASH_FAMILY_SKIP, findBashFamily, PACKAGE_ROOT } from "./helpers.js"

// TST-CLG-020: the shared examples hold for every language, so the three redactors agree.
const EXAMPLES: readonly (readonly [string, string])[] = readFileSync(join(PACKAGE_ROOT, "test", "redact-examples.tsv"), "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "" && !line.startsWith("#"))
  .map((line) => {
    const [input, expected] = line.split("\t")
    return [input, expected] as const
  })

test("TST-CLG-020: TypeScript writes every shared example as expected", () => {
  assert.ok(EXAMPLES.length > 10)
  for (const [input, expected] of EXAMPLES) assert.equal(redactText(input), expected, `input: ${input}`)
})

test("TST-CLG-020: bash writes every shared example as expected", { skip: BASH_FAMILY_SKIP }, () => {
  const formatters = join(dirname(findBashFamily()), "lib", "cmon_logging_formatters.sh")
  const script = `set -euo pipefail; source "$1"; shift; for input in "$@"; do redact_text "$input"; printf '\\n'; done`
  const result = spawnSync("bash", ["-c", script, "bash", formatters, ...EXAMPLES.map(([input]) => input)], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.split("\n").slice(0, -1), EXAMPLES.map(([, expected]) => expected))
})

test("TST-CLG-020: the rule file is the one every language reads, and a broken one is refused", () => {
  const monorepoRules = join(PACKAGE_ROOT, "..", "redactor", "redact-rules.tsv")
  const expectedRules = existsSync(monorepoRules) ? monorepoRules : join(PACKAGE_ROOT, "dist", "src", "redact-rules.tsv")
  assert.equal(REDACT_RULES_PATH, expectedRules)
  assert.ok(loadRedactRules().length >= 8)
  assert.throws(() => loadRedactRules(join(PACKAGE_ROOT, "no-such-rules.tsv")), /ENOENT/)
  assert.equal(countGroups(String.raw`\b(a|b)\(c\)(d)`), 2)
  assert.equal(countGroups(String.raw`[(a)](b)[]()](c)[^]()](d)`), 3)
  assert.equal(countGroups(String.raw`(?:non-cap)(?<named>x)(?=look)(?!neg)`), 1)

  const altDir = mkdtempSync(join(tmpdir(), "cmon-logging-alt-rule-"))
  try {
    const altFile = join(altDir, "alt.tsv")
    writeFileSync(altFile, "alt-secret\t\tkey=\tfoo|bar\t;\n", "utf8")
    const [rule] = loadRedactRules(altFile)
    const masked = "prefix key=bar; suffix".replace(rule.pattern, (_m, ...args: unknown[]) => {
      const before = args[0] as string
      const after = args[rule.afterGroup - 1] as string
      return `${before}[REDACTED]${after}`
    })
    assert.equal(masked, "prefix key=[REDACTED]; suffix")
  } finally {
    rmSync(altDir, { recursive: true, force: true })
  }

  const dir = mkdtempSync(join(tmpdir(), "cmon-logging-bad-rule-"))
  try {
    const bad = join(dir, "bad.tsv")
    const leakedPattern = "([unclosed-secret-pattern"
    writeFileSync(bad, `spaced-rule i ${leakedPattern} [A-Z]+\n`, "utf8")
    assert.throws(
      () => loadRedactRules(bad),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        return /has 1 column instead of 5/.test(msg) && !msg.includes(leakedPattern)
      },
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-CLG-020: a broken rule is named by its name, and its text never reaches the error", () => {
  const dir = mkdtempSync(join(tmpdir(), "cmon-logging-broken-rule-"))
  try {
    const bad = join(dir, "bad.tsv")
    const leakedPattern = "[unclosed-secret-class"
    writeFileSync(bad, `broken-rule\ti\t\t${leakedPattern}\t\n`, "utf8")
    assert.throws(
      () => loadRedactRules(bad),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        return (
          /the rule "broken-rule" has a pattern that is not a valid regular expression/.test(msg) &&
          !msg.includes(leakedPattern)
        )
      },
    )

    const short = join(dir, "short.tsv")
    writeFileSync(short, "spaced-rule\ti\tonly-three-columns\n", "utf8")
    assert.throws(
      () => loadRedactRules(short),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        return /the rule "spaced-rule" has 3 columns instead of 5/.test(msg)
      },
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-CLG-020: bash writes [REDACTION FAILED] when a rule of the file does not compile", { skip: BASH_FAMILY_SKIP }, () => {
  const formatters = join(dirname(findBashFamily()), "lib", "cmon_logging_formatters.sh")
  const dir = mkdtempSync(join(tmpdir(), "cmon-logging-bad-rule-"))
  try {
    const bad = join(dir, "bad.tsv")
    const leakedPattern = "[unclosed-secret-class"
    writeFileSync(bad, `broken-rule\ti\t\t${leakedPattern}\t\n`, "utf8")
    const script = `source "$1"; CLOG_REDACT_RULES_PATH="$2"; load_redact_rules_clog || _CLOG_REDACT_RULES_LOADED=0; redact_text "token=abc"`
    const result = spawnSync("bash", ["-c", script, "bash", formatters, bad], { encoding: "utf8" })
    assert.equal(result.stdout, "[REDACTION FAILED]")
    assert.equal(result.stderr, "", "the broken rule must not reach the error output")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-CLG-020: bash counts the groups of a pattern like the other two languages", { skip: BASH_FAMILY_SKIP }, () => {
  const formatters = join(dirname(findBashFamily()), "lib", "cmon_logging_formatters.sh")
  const patterns = [
    String.raw`\b(a|b)\(c\)(d)`,
    String.raw`[(a)](b)[]()](c)[^]()](d)`,
    String.raw`[]()](x)[^]()](y)`,
    String.raw`[(a)](b)[\](c)](d)`,
  ]
  const script = `source "$1"; shift; for pattern in "$@"; do count_groups_clog "$pattern"; printf '%s\\n' "$REPLY"; done`
  const result = spawnSync("bash", ["-c", script, "bash", formatters, ...patterns], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  const counts = result.stdout.split("\n").slice(0, -1).map((value) => Number(value))
  assert.deepEqual(counts, patterns.map((pattern) => countGroups(pattern)))
})

test("TST-CLG-020: bash writes [REDACTION FAILED] when the rule file cannot be read", { skip: BASH_FAMILY_SKIP }, () => {
  const formatters = join(dirname(findBashFamily()), "lib", "cmon_logging_formatters.sh")
  const script = `source "$1"; CLOG_REDACT_RULES_PATH=/nonexistent; load_redact_rules_clog || _CLOG_REDACT_RULES_LOADED=0; redact_text "token=abc"`
  const result = spawnSync("bash", ["-c", script, "bash", formatters], { encoding: "utf8" })
  assert.equal(result.stdout, "[REDACTION FAILED]")
})

test("TST-CLG-020: built dist/src bundles redact-rules.tsv and redacts without a sibling redactor folder", async () => {
  const isolated = mkdtempSync(join(tmpdir(), "cmon-logging-standalone-"))
  try {
    const pkgDir = join(isolated, "pkg")
    cpSync(join(PACKAGE_ROOT, "dist", "src"), join(pkgDir, "dist", "src"), { recursive: true })
    const mod = await import(pathToFileURL(join(pkgDir, "dist", "src", "redact.js")).href)
    assert.equal(mod.REDACT_RULES_PATH, join(pkgDir, "dist", "src", "redact-rules.tsv"))
    assert.equal(mod.redactText("hello world"), "hello world")
    assert.equal(mod.redactText("Bearer " + "x".repeat(16)), "Bearer [REDACTED]")
  } finally {
    rmSync(isolated, { recursive: true, force: true })
  }
})

// NOTE: one-source-per-fact broken because standalone public mirror cmoniq/cmoniq-logging
// cannot read ../redactor/redact-rules.tsv during CI builds and redactor depends on
// cmon-logging; this test enforces byte-for-byte parity in the monorepo.
test("TST-CLG-020: standalone redact-rules.tsv copy stays byte-identical to redactor source", () => {
  const monorepoRules = join(PACKAGE_ROOT, "..", "redactor", "redact-rules.tsv")
  const standaloneRules = join(PACKAGE_ROOT, "redact-rules.tsv")
  assert.equal(existsSync(standaloneRules), true, "cmon-logging/redact-rules.tsv must exist for standalone builds")
  if (existsSync(monorepoRules)) {
    assert.equal(
      readFileSync(standaloneRules, "utf8"),
      readFileSync(monorepoRules, "utf8"),
      "cmon-logging/redact-rules.tsv drifted from ../redactor/redact-rules.tsv — copy ../redactor/redact-rules.tsv",
    )
  }
})
