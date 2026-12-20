---
title: "UC-CLG-004 — Flag failed run archives and delete expired archives"
draft_state: ai-generated
verified: 2026-12-05
ai_reason: "Split from UC-CLG-001 during the Wave A requirements review (v4)."
---

# UC-CLG-004 — Flag failed run archives and delete expired archives

> **Status:** Built.
>
> **Required by:** [PRQ-CLG-001](../intent/PRQ-CLG-001-the-logs-of-a-run-are-written-through-one-shared-library.md)
>
> **Realised by:** `src/archive-ops.ts`, `src/archive.ts`, `python/src/cmon_logging/archive_ops.py`, `python/src/cmon_logging/archive.py`, `03_tools/lib/cmon_logging_clog.sh`

## Story

Over weeks of running local tools, hundreds of log archives accumulate. The developer wants failed or
warning runs to stand out immediately by filename and stay around longer, while old routine archives
disappear automatically without losing the per-program summary.

## Actors

the developer (primary: inspecting and maintaining log history) · cmon-logging (system)

## Trigger

A run finishes with warnings or errors, or existing run archives exceed their retention age.

## Precondition

Run archives exist in the program's log directory.

## Basic flow

1. When a run ends and its archive recorded a warning or an error, cmon-logging renames the archive with `_WARN` or `_ERROR` (`_ERROR` taking precedence over `_WARN`).
2. When cleanup checks existing archives, cmon-logging deletes plain archives older than 30 days and `_WARN` or `_ERROR` archives older than 150 days while keeping the per-program summary.

## Alternative flows

- **1a. The run recorded neither warnings nor errors:** the archive keeps its plain timestamped name.

## Postconditions

**After success:** failed and warning archives are immediately identifiable by name, retained longer than routine runs, and expired archives do not accumulate unboundedly.

## Acceptance criteria

`test/logger.test.ts`, `test/bash-family.test.ts`, and `python/tests/test_logger.py` prove SRQ-CLG-004 and SRQ-CLG-005.
