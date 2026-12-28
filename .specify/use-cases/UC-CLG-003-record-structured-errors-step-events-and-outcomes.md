---
title: "UC-CLG-003 — Record structured errors, step events, and work/run outcomes for trace inspection"
draft_state: ai-generated
verified: 2026-12-05
ai_reason: "Split from UC-CLG-001 during the Wave A requirements review (v4)."
---

# UC-CLG-003 — Record structured errors, step events, and work/run outcomes for trace inspection

> **Status:** Built.
>
> **Required by:** [PRQ-CLG-001](../intent/PRQ-CLG-001-the-logs-of-a-run-are-written-through-one-shared-library.md)
>
> **Realised by:** `src/error.ts`, `src/outcome-line.ts`, `src/logger.ts`, `src/problem-events.ts`, `python/src/cmon_logging/error.py`, `python/src/cmon_logging/outcome_line.py`, `python/src/cmon_logging/logger_core.py`

## Story

When a run or scoped operation fails or finishes unexpectedly, the developer performs trace inspection
and expects stable `event` names, guaranteed work-unit and run-end outcome lines, and full error cause
chains with stack traces kept in the archive rather than cluttering stderr.

## Actors

a program of simon-workbench (primary) · the developer (stakeholder: performing trace inspection)

## Trigger

A program logs an error, logs a named step event, opens/closes a scoped piece of work, or finishes a
run.

## Precondition

The program uses cmon-logging.

## Basic flow

1. For errors, cmon-logging writes name, message, code, and up to five cause levels on the line, storing the stack in the archive only.
2. For named steps, cmon-logging writes `event=<program>.<subject>.<outcome>` on text lines and as a top-level JSON field.
3. For a scoped piece of work, cmon-logging writes one outcome line carrying the event, every declared field, and `duration_ms`.
4. At run end, cmon-logging writes `<program>.run.finished` with outcome, exit code, duration, and warning/error counts.

## Alternative flows

- **2a. A step event name does not match `<program>.<subject>.<outcome>`:** cmon-logging writes the name unchanged and logs a WARN naming the expected form.
- **3a. A declared outcome field was never supplied:** cmon-logging writes `missing` for that field at level WARN or above.
- **3b. Work leaves its scope without recording an outcome:** cmon-logging closes it with outcome `failed` at level ERROR.
- **4a. A run logged an error but exited with code 0:** cmon-logging elevates the run-end line to level WARN.

## Postconditions

**After success:** every error, named step, scoped work unit, and run leaves a consistent, searchable record for trace inspection.

## Acceptance criteria

`test/error-cause-and-event.test.ts`, `test/run-end-line.test.ts`, `test/outcome-line.test.ts`, `test/problem-events.test.ts`, `test/bash-family.test.ts`, and their Python counterparts prove SRQ-CLG-013, 014, 016, 017, 018, and 021.
