# Changelog

All notable changes to `@cmoniq/cmoniq-logging` are documented in this file.

## 0.3.1 - 2026-12-20

### Fixed

- Bundle `redact-rules.tsv` inside `dist/src/` so standalone npm installs load the redaction rules instead of failing closed with `[REDACTION FAILED]`.

## 0.3.0 - 2026-12-20

### Added

- Structured TypeScript, Python, and Bash logging pipeline with `stderr`-safe console sink, race-free `_clog`/XDG archive sink, optional JSONL sink, and automatic session-grouped archives.
- Four correlation keys (`cmon_trace`, `cmon_session`, `cmon_task`, `cmon_request`), async logging context, child environment propagation, and W3C `traceparent` / `baggage` header support.
- Per-work outcome lines (`log.outcomeLine(...)`) with required-field tracking and automatic `duration_ms`.
- Run summary end lines (`event=<program>.run.finished`) recording outcome, exit code, duration, warning/error counts, and `build_id`.
- Configurable `consolePrefix: false`, `callerSkipPaths`, and automatic test-run archive isolation under `<TMPDIR>/cmon-logging-tests/<program>`.

### Changed

- Canonical single-line format with millisecond timestamps, timezone offsets, escaped line breaks/pipes/control characters, 30-day plain retention, and 150-day `_WARN`/`_ERROR` retention.
- Built-in secret and personal-data redaction across TypeScript, Python, and Bash backed by one shared rule table, failing closed if rules cannot be read.

### Fixed

- Warn once on unknown `CMON_LOG_LEVEL` values and continue with defaults instead of silently ignoring them.
- Escape correlation pipes, reject all-zero W3C parent IDs, inherit parent archive format, and escalate child errors on the run end line.
- Keep `token:` values readable when they do not look like secrets while masking `token=` and whole-word sensitive keys.

### Removed

- Legacy line-format fallbacks in archive readers and unused internal exports.
