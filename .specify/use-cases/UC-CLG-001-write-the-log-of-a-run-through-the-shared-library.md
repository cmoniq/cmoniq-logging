---
title: "UC-CLG-001 — Write formatted logs into run, session, and test archives"
draft_state: ai-generated
verified: 2026-12-05
ai_reason: "Focused from the original UC-CLG-001 during the Wave A requirements review (v4)."
---

# UC-CLG-001 — Write formatted logs into run, session, and test archives

> **Status:** Built.
>
> **Required by:** [PRQ-CLG-001](../intent/PRQ-CLG-001-the-logs-of-a-run-are-written-through-one-shared-library.md)
>
> **Realised by:** `src/logger.ts`, `src/archive.ts`, `src/detect-test-run.ts`, `src/format.ts`, `src/sinks.ts`, `src/caller.ts`, `src/redact.ts`, `src/types.ts`, `src/index.ts`, `python/src/cmon_logging/`

## Story

A program of simon-workbench runs and writes log entries. Every line is redacted through redactor,
formatted in the canonical convention, written to the right scoped archive (per-run, shared session,
or isolated test directory) and to the per-program summary log, without polluting working trees or
leaving empty archives behind.

## Actors

a program of simon-workbench (primary) · the developer (stakeholder: the reader of the log)

## Trigger

The program creates a logger and writes log entries during a run, a session, or a test suite.

## Precondition

The program uses the shared logging library (cmon-logging).

## Basic flow

1. The program opens a logger and writes log entries through cmon-logging.
2. cmon-logging redacts each message and its fields through redactor.
3. cmon-logging formats each line with timestamp, level, caller, user, message, fields, and `cmon_trace`, and writes minimal human-readable output to stderr.
4. cmon-logging writes entries into a dedicated timestamped archive in `$XDG_STATE_HOME/cmon-logging/<program>` (falling back to `~/.local/state/cmon-logging/<program>`) and appends `INFO`, `SUCCESS`, `WARN` and `ERROR` entries to the per-program summary log.
5. If nothing was logged during the run, no archive remains after close.

## Alternative flows

- **4a. An explicit directory is given:** cmon-logging writes into `<dir>/_clog` with a safe default `.gitignore`.
- **4b. A test run is detected with no explicit directory:** cmon-logging isolates archives and summaries under `<tmpdir>/cmon-logging-tests/<program>`.
- **4c. `cmon_session` is set without an inherited `CLOG_ARCHIVE`:** cmon-logging appends into one shared `session_<host>__<id>` archive without per-exit renaming, expiring inactive session archives after 30 days.

## Postconditions

**After success:** entries lie in one formatted, redacted, properly scoped archive and summary log, and quiet runs leave no empty archives behind.

## Acceptance criteria

`test/logger.test.ts`, `test/session-archive.test.ts`, `test/test-run-isolation.test.ts`, `test/redact-rules.test.ts`, `test/bash-family.test.ts`, and their Python counterparts prove SRQ-CLG-001, 003, 006, 015, 019, and 020.
