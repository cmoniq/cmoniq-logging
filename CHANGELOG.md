# Changelog

All notable changes to `@cmoniq/cmoniq-logging` are documented in this file.

## 0.8.0 - 2026-12-30

### Added

- Add `connectTo(target, type)` and `connectFrom(source, type)` to declare in the code that a tool calls another tool or reads what it provides. Each connection leaves one small JSON file in `$XDG_STATE_HOME/cmoniq/connections`, written at most once an hour. An address keeps only its scheme, host and port, and a failed write never stops the program.

### Documentation

- Describe the connection declarations in `README.md` and use neutral names in the examples.

## 0.7.2 - 2026-12-30

### Changed

- Raise per-program log archive retention limits to 1 GiB and 100,000 files and evict the oldest archives first regardless of outcome across TypeScript, Python, and Bash.

### Fixed

- Preserve the archive of the active running session during both age-based cleanup and cap eviction across TypeScript, Python, and Bash.
- Avoid double-counting `ERROR`-level refusals in `collectProblemEventCounts`.

### Documentation

- Document non-refusal error counts in `collectProblemEventCounts` and the 1 GiB / 100,000-file archive retention policy in `README.md`.

## 0.7.1 - 2026-12-28

### Changed

- Resolve XDG state directories through `@cmoniq/cmoniq-config` for consistent cross-platform log and archive paths.

### Fixed

- Remove workstation-specific paths and placeholder names from the bundled rizzdeck and skill documentation.

## 0.7.0 - 2026-12-23

### Added

- Add zero-PII `collectProblemEventCounts` aggregator for counting canonical problem events across daily JSONL log files.

### Documentation

- Document `collectProblemEventCounts` and its zero-PII aggregation contract in `README.md` and `llms.txt`.

## 0.6.1 - 2026-12-23

### Fixed

- Isolate alternation groups in TypeScript and Python secret redaction patterns so partial patterns cannot leak into adjacent branches.
- Reject uncompilable redaction-rule patterns consistently across TypeScript, Python, and Bash without echoing the offending pattern text in error output.

### Documentation

- Document inline space-separated API key matching and invalid redaction-rule refusal behavior in `README.md`.

## 0.6.0 - 2026-12-22

### Added

- Cap archive file counts in the Bash logging library (`cmon_logging.sh`) using the same environment-configured retention limits as the TypeScript and Python implementations.
- Add project brand artwork (`icon.svg`, light/dark lockups, and social preview card) and updated `README.md` header with npm and CI badges.

### Changed

- Fall back to the default retention cap in the Python logging library when an environment-configured cap exceeds the largest exact integer count supported.

### Fixed

- Avoid echoing malformed rule text in redaction-rule error messages and ignore parentheses inside regex character classes (`[...]`) when counting capture groups across TypeScript and Python.
- Match space-separated `api key` assignments in the shared rule file, so that the three languages hide them alike.

### Documentation

- Document archive count and size cap environment variables and fallback behavior for the Bash, Python, and TypeScript implementations.

## 0.5.3 - 2026-12-22

### Fixed

- Skip bash integration tests that depend on monorepo-only shell scripts when running tests in standalone package checkouts.

## 0.5.2 - 2026-12-22

### Changed

- Relicense `@cmoniq/cmoniq-logging` from FSL-1.1-ALv2 to Apache-2.0 and update package `homepage` to `https://cmoniq.eu/#tools`.
- Add thin GitHub Actions CI workflow (`.github/workflows/ci.yml`) and live npm/CI status badges in `README.md`.

## 0.5.1 - 2026-12-22

### changed

- ship verbatim FSL-1.1-ALv2 LICENSE (SRQ-HRN-116)

### fixed

- remove private names and owner-specific phrasing from public package sources and docs (SRQ-HRN-116)

## 0.5.0 - 2026-12-22

### Added

- Enforce an archive file-count cap (`maxArchiveFiles` / `CMON_MAX_ARCHIVE_FILES`) alongside the byte cap in both the TypeScript and Python archive sinks, evicting oldest plain archives first while preserving the active session archive.
- Ship the Cmoniq Tier 3 public library kit (`llms.txt` and `assets/cmoniq-wordmark.svg`) and bundle a standalone `redact-rules.tsv` fallback for independent builds.

### Documentation

- Document archive file-count capping (`maxArchiveFiles` and `CMON_MAX_ARCHIVE_FILES`) and align the README structure with the Tier 3 library kit.

## 0.4.0 - 2026-12-22

### Added

- Cap the total size of a program's archive directory via `maxArchiveBytes` / `CMON_MAX_ARCHIVE_BYTES` (default 100 MiB, `0` disables) in the TypeScript and Python archive sinks, evicting oldest plain archives first, then `_WARN`, then `_ERROR`, while preserving the active session archive.

### Documentation

- Document archive directory size capping (`maxArchiveBytes` and `CMON_MAX_ARCHIVE_BYTES`) in the README and reference docs.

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
