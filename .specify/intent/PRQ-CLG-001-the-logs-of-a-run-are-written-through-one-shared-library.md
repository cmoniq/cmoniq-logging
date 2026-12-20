---
title: "PRQ-CLG-001 — The logs of a run are written through one shared library"
draft_state: ai-generated
verified: 2026-12-05
ai_reason: "Written from the requirements that Simon approved on 2026-12-05, but not yet reviewed as a page."
---

# PRQ-CLG-001 — The logs of a run are written through one shared library

> **Vision:** [VIS-CLG-001](../vision/VIS-CLG-001-one-correlated-structured-log-foundation.md)

## Statement

The code of the simon-workbench ecosystem shall write its logs through the shared logging library
(cmon-logging), according to the global logging convention.

## Rationale

Every part of the ecosystem that logs on its own invents its own place, its own format and its own
idea of what a failed run looks like. A run that spans several parts is then unreadable: the lines
of its parts lie in different files, and the reader cannot tell which run they belong to.

## Scope

**In scope:** the place and retention of log files, the format of a log line, the archive of a run or
session, the summary of a program, correlation across async work, child processes, HTTP and languages,
structured outcomes and error chains for trace inspection, and delegating sensitive-data redaction to
redactor.
**Out of scope:** the business content of messages, routing logs to an external service, deciding
which events a program chooses to log, and the sensitive-data redaction rules themselves (owned by
redactor).

## Who decides

The developer decides the convention. The library follows it in every language of the ecosystem,
so that a run reads as one thing.

## Success evidence

The logs of a run of the ecosystem are found in one archive, in the format of the convention, and
the trace id of the run names every line of it.
