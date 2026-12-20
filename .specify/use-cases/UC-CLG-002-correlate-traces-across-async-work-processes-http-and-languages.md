---
title: "UC-CLG-002 — Correlate traces across async work, child processes, HTTP, and languages"
draft_state: ai-generated
verified: 2026-12-05
ai_reason: "Split from UC-CLG-001 during the Wave A requirements review (v4)."
---

# UC-CLG-002 — Correlate traces across async work, child processes, HTTP, and languages

> **Status:** Built.
>
> **Required by:** [PRQ-CLG-001](../intent/PRQ-CLG-001-the-logs-of-a-run-are-written-through-one-shared-library.md)
>
> **Realised by:** `src/trace.ts`, `src/correlation.ts`, `src/w3c.ts`, `src/format.ts`, `src/logger.ts`, `python/src/cmon_logging/trace.py`, `python/src/cmon_logging/correlation.py`, `python/src/cmon_logging/w3c.py`, `03_tools/lib/cmon_logging_clog.sh`

## Story

A single user request crosses TypeScript, Python, Bash hooks, async tasks, and local HTTP services.
During trace inspection, every line from every hop carries the same correlation keys and lands in one
linked stream without callers threading metadata manually into every log statement.

## Actors

a program of simon-workbench (primary) · the developer (stakeholder: performing trace inspection)

## Trigger

A program binds correlation keys, awaits asynchronous work, spawns a child process, or calls/serves an
HTTP endpoint.

## Precondition

The participating programs use cmon-logging.

## Basic flow

1. The program sets correlation keys in a logging context.
2. cmon-logging propagates those keys across async boundaries and appends every set key to text lines and top-level JSON fields.
3. When spawning a child process in any supported language, cmon-logging passes the shared archive, summary, `cmon_trace`, and every set correlation key so child lines join the parent's unified archive while only the root process finalizes it.
4. Across HTTP hops, cmon-logging encodes `cmon_trace` in W3C `traceparent` and other keys in W3C `baggage`, restoring the context on the receiving service.

## Alternative flows

- **4a. An incoming HTTP header is missing or malformed:** cmon-logging adds no key and raises no exception.

## Postconditions

**After success:** every log line emitted across async calls, child processes, HTTP hops, and languages is linked by the same correlation keys.

## Acceptance criteria

`test/logger.test.ts`, `test/correlation-keys.test.ts`, `test/w3c-headers.test.ts`, and their Python/cross-language counterparts prove SRQ-CLG-007, 009, 010, and 012.
