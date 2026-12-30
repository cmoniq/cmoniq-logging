import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { collectProblemEventCounts, createLogger } from "../src/index.js"

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "cmon-logging-problem-events-"))
}

test("collectProblemEventCounts aggregates canonical problem events without double-counting archives vs summary", () => {
  const dir = scratch()
  try {
    const ratDir = join(dir, "rattorney")
    const rizzDir = join(dir, "rizzstructions")
    const fixedNow = new Date("2026-12-23T15:00:00.000Z")

    const ratLog = createLogger({
      name: "rattorney",
      logDir: ratDir,
      console: false,
      now: () => fixedNow,
    })
    ratLog.warn("commit gate refused", { event: "rattorney.commit.refused" })
    ratLog.warn("commit gate refused again", { event: "rattorney.commit.refused" })
    ratLog.error("unexpected crash", { event: "rattorney.store.failed" })
    ratLog.warn("malformed event ignored", { event: "NOT_A_VALID_EVENT" })
    ratLog.info("normal step ignored", { event: "rattorney.request.recorded" })
    ratLog.close(1)

    const rizzLog = createLogger({
      name: "rizzstructions",
      logDir: rizzDir,
      console: false,
      format: "jsonl",
      now: () => fixedNow,
    })
    rizzLog.error("service unreachable", { event: "rizzstructions.service.unreachable" })
    rizzLog.close(2)

    const summary = collectProblemEventCounts({
      logRoot: dir,
      now: new Date("2026-12-23T16:00:00.000Z"),
    })

    // Exactly 2 finalized runs, 2 ERROR lines, 2 refused events, zero double-counting between archive & summary
    assert.equal(summary.runs, 2)
    assert.equal(summary.errors, 2)
    assert.equal(summary.refusals, 2)
    assert.deepEqual(summary.topProblemEvents, [
      { event: "rattorney.commit.refused", count: 2 },
      { event: "rattorney.store.failed", count: 1 },
      { event: "rizzstructions.service.unreachable", count: 1 },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("collectProblemEventCounts filters outside 24h window and caps to top 5 sorted deterministically", () => {
  const dir = scratch()
  try {
    const progDir = join(dir, "reqcoon")
    const summaryPath = join(progDir, "reqcoon_csummary.log")
    const log = createLogger({ name: "reqcoon", logDir: progDir, console: false, now: () => new Date("2026-12-23T12:00:00.000Z") })
    log.close(0)

    const lines = [
      // Stale (> 24h old) -> excluded
      "2026-12-21 10:00:00.000+00:00 | ERROR | reqcoon:run:1 | alice | old | event=reqcoon.old.failed | cmon_trace=t0",
      // 6 distinct events inside window -> top 5 kept, alphabetical tie-break
      "2026-12-23 11:00:00.000+00:00 | WARN | reqcoon:run:1 | alice | m | event=reqcoon.zeta.refused | cmon_trace=t1",
      "2026-12-23 11:01:00.000+00:00 | WARN | reqcoon:run:1 | alice | m | event=reqcoon.alpha.refused | cmon_trace=t1",
      "2026-12-23 11:02:00.000+00:00 | WARN | reqcoon:run:1 | alice | m | event=reqcoon.alpha.refused | cmon_trace=t1",
      "2026-12-23 11:03:00.000+00:00 | ERROR | reqcoon:run:1 | alice | m | event=reqcoon.beta.failed | cmon_trace=t1",
      "2026-12-23 11:04:00.000+00:00 | ERROR | reqcoon:run:1 | alice | m | event=reqcoon.gamma.error | cmon_trace=t1",
      "2026-12-23 11:05:00.000+00:00 | ERROR | reqcoon:run:1 | alice | m | event=reqcoon.delta.timeout | cmon_trace=t1",
      "2026-12-23 11:06:00.000+00:00 | ERROR | reqcoon:run:1 | alice | m | event=reqcoon.epsilon.denied | cmon_trace=t1",
    ]
    writeFileSync(summaryPath, `${lines.join("\n")}\n`, "utf8")

    const summary = collectProblemEventCounts({
      logRoot: dir,
      programs: ["reqcoon"],
      now: "2026-12-23T12:00:00.000Z",
    })
    // ERROR-level refusal (epsilon.denied) counts toward refusals only, never double-counted in errors.
    assert.equal(summary.errors, 3)
    assert.equal(summary.refusals, 4)
    assert.equal(summary.topProblemEvents.length, 5)
    assert.deepEqual(summary.topProblemEvents, [
      { event: "reqcoon.alpha.refused", count: 2 },
      { event: "reqcoon.beta.failed", count: 1 },
      { event: "reqcoon.delta.timeout", count: 1 },
      { event: "reqcoon.epsilon.denied", count: 1 },
      { event: "reqcoon.gamma.error", count: 1 },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
