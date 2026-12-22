---
name: "establish-a-good-logging-concept"
description: "The knowledge of good logging that cmon-logging is built against - 21 items with their sources, and for each one cmon-logging's answer (OK, CHOICE or DEV). Use when changing cmon-logging itself: its TypeScript src/, its Python package or the bash library 03_tools/lib/cmon_logging*.sh. Not for using the library in a project."
license: "Apache-2.0"
---

# Establish a good logging concept

## Concept

This skill is for work **on cmon-logging itself** (TypeScript `src/`, Python `python/`, bash
`03_tools/lib/cmon_logging*.sh`), not for using the library in a project.

Before you change the library, find the items below that your change touches. A change that breaks an
**OK** item needs Simon's decision; a change that turns a **DEV** item into OK is welcome; a **CHOICE**
stays unless Simon revisits it. When the answer of an item changes, change its row here in the same commit.
The three languages share one format (SRQ-CLG-006, SRQ-CLG-008): a change lands in all three, with a test.

**Answers:** OK - follows the knowledge; CHOICE - deviates on purpose, with its reason; DEV - an open
deviation.

## A - The record

| # | What a good logging library gives | Source | cmon-logging | Answer |
|---|---|---|---|---|
| A1 | every record says when, where, who and what | OWASP Logging Cheat Sheet | time, caller, user, program, message | OK |
| A2 | timestamps unambiguous and sortable: zone offset, below the second | RFC 3339; OTel logs data model | `YYYY-MM-DD HH:MM:SS.mmm±HH:MM`; readers accept only this form | OK |
| A3 | structured fields with stable names | Stripe canonical log lines; OTel attributes | `k=v` fields, `event`, the four `cmon_*` keys; the JSON line names the trace once (`cmon_trace`) | OK |
| A4 | severities from the standard set, mappable to OTel SeverityNumber | OTel logs data model | a sixth level `SUCCESS`, used by many callers; an exporter maps it to INFO | CHOICE |
| A5 | stable names for the events a person or a monitor searches for | OWASP Logging Vocabulary; Stripe | `event` = `<program>.<subject>.<outcome>`, a WARN for a wrong form (SRQ-CLG-014) | OK |

## B - Safety

| # | What a good logging library gives | Source | cmon-logging | Answer |
|---|---|---|---|---|
| B1 | line breaks and the delimiter encoded, so a value cannot forge a line | OWASP Logging Cheat Sheet | `\n` and `\|` escaped | OK |
| B2 | every other control character encoded | OWASP ("sanitize all event data"); terminal escape injection | C0 and DEL written as `\u00XX`, decoded by the readers | OK |
| B3 | secrets never logged; redaction a safety net, on by default | OWASP Logging Cheat Sheet | on by default: sensitive keys by their words, inline patterns (Bearer, JWT, tokens, URL credentials, PEM) | OK |
| B4 | the safety net fails closed | OWASP (fail safe) | a redactor that throws writes `[REDACTION FAILED]` without fields or error | OK |
| B5 | log files protected against reading and tampering | OWASP Logging Cheat Sheet | new folders 0700, new files 0600 | OK |

## C - Reliability

| # | What a good logging library gives | Source | cmon-logging | Answer |
|---|---|---|---|---|
| C1 | a failure of the logging never fails the program | Stripe canonical log lines | every sink write guarded, the error goes to `onSinkError` | OK |
| C2 | storage bounded: retention and rotation for everything | OWASP (retention); operations practice | plain archives 30 days, `_WARN`/`_ERROR` 150 days, summary rotates at 10 MB; the archive folder of a program is capped at 100 MiB and 2000 files, in all three languages | OK |
| C3 | cheap on the hot path | pino; Twelve-Factor (unbuffered stream) | a synchronous append and a stack walk for the caller, about 40 µs per call: fine for a command, a cost for a service that logs per streamed chunk | CHOICE |

## D - Correlation

| # | What a good logging library gives | Source | cmon-logging | Answer |
|---|---|---|---|---|
| D1 | the W3C trace context on the wire | W3C Trace Context | `traceparent` and `baggage` (SRQ-CLG-012) | OK |
| D2 | a record carries the trace id and the span id | OTel logs data model | no span id: the span id sent in `traceparent` is never logged; the line holds the trace as a ULID. Waits until a receiver outside the ecosystem needs it | DEV |

## E - The run

| # | What a good logging library gives | Source | cmon-logging | Answer |
|---|---|---|---|---|
| E1 | one wide line at the end of a run: outcome, exit code, duration, counts | Stripe canonical log lines; Honeycomb wide events | `<program>.run.finished` with outcome, exit_code, duration_ms, warnings, errors (SRQ-CLG-016); WARN when an error ends with the exit code 0, `exit_code=missing` when nobody gave it | OK |
| E2 | WARN lands where someone looks | SigNoz, OpenObserve (alert on sustained WARN) | the summary records INFO, SUCCESS, WARN, ERROR; the archive is renamed `_WARN` | OK |
| E3 | logs are a stream, apart from the program's output | Twelve-Factor XI | logs to stderr, results to stdout; the library writes its own archives - a developer machine has no log collector | CHOICE |
| E4 | the platform's standard logging is bridged | Python `logging` practice | `CmonLoggingHandler` routes `logging` records into cmon-logging | OK |
| E5 | an error logged once, with its causes; the stack where it is needed | Sonar RSPEC-2139; Errlog | name, message, code, five causes on the line, the stack only in the archive (SRQ-CLG-013) | OK |
| E6 | one wide line per piece of work (a call served, a command run): every field the reader needs, on one line | Stripe canonical log lines; Honeycomb wide events | `outcomeLine` / `outcome_line`: the fields are named at the start, the line is written at the end with `duration_ms`; a field never given is `missing` and makes the line a WARN, work left without an outcome ends as `failed`. bash has none: a script is one run, and its end line is its outcome line | OK |

**State of 2026-12-08:** 17 OK, 3 CHOICE, 1 DEV (D2). The check behind this table is
`06_agents_working_directory/process-review/drafts/cmon-logging-check-v1.md`.
