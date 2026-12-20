import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createLogger, isSensitiveKey } from "../src/index.js"
import { AT, makeDir } from "./helpers.js"

test("secret redaction matches whole words of a key, so counts and names that only contain a sensitive word survive", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "words",
    dir,
    now: () => AT,
    env: { USER: "tester", cmon_trace: "TRACE_WORDS" },
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.info("the call ended", {
    promptTokens: 1200,
    completionTokens: 300,
    maxTokensPerAudit: 16000,
    passed: 4,
    bypass: "none",
    author: "simon",
    token: "value-1",
    accessToken: "value-2",
    api_key: "value-3",
    "x-api-key": "value-4",
    APIKey: "value-5",
    passwordHash: "value-6",
    client_secret: "value-7",
    Authorization: "value-8",
    privateKey: "value-9",
    credentials: "value-10",
    db_pass: "value-11",
    cookie: "value-12",
    email: "value-13",
    userPhone: "value-14",
    iban: "value-15",
    postalAddress: "value-16",
  })

  const line = readFileSync(logger.archivePath, "utf8")
  for (const kept of ["promptTokens=1200", "completionTokens=300", "maxTokensPerAudit=16000", "passed=4", "bypass=none", "author=simon"]) {
    assert.ok(line.includes(kept), `${kept} survives the redaction: ${line}`)
  }
  assert.doesNotMatch(line, /value-\d+/)
})

test("the key check splits camel case, abbreviations, snake case and kebab case into words", () => {
  // A key with the singular word stays masked even when it names a count: the safe side.
  for (const key of ["XApiKey", "x-api-key", "AWS_ACCESS_KEY_ID", "refreshToken", "sessionCookie", "tokenCount"]) {
    assert.equal(isSensitiveKey(key), true, key)
  }
  // A key that names personal data is masked as well, so the three languages hide the same field.
  for (const key of ["email", "userEmail", "phone", "phoneNumber", "iban", "postalAddress", "homeAddress"]) {
    assert.equal(isSensitiveKey(key), true, key)
  }
  for (const key of ["tokens", "input_tokens", "keyboard", "passage", "authors", "monkey"]) {
    assert.equal(isSensitiveKey(key), false, key)
  }
})

test("a pipe in a message, a field or the user cannot add a column to a text line", (t) => {
  const dir = makeDir(t)
  const logger = createLogger({
    name: "pipes",
    dir,
    now: () => AT,
    user: "a|b",
    env: { USER: "tester", cmon_trace: "TRACE_PIPES" },
    console: false,
    autoFinalize: false,
  })
  t.after(() => logger.close())

  logger.error("left | right", { choice: "x | y" })
  const line = readFileSync(logger.archivePath, "utf8").trim()
  // time | level | caller | user | message | fields | trace
  assert.equal(line.split(" | ").length, 7, line)
  assert.match(line, /left \\\| right/)
  assert.match(line, /cmon_trace=TRACE_PIPES$/)
})
