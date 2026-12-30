---
title: "System requirements — cmon-logging"
draft_state: ai-generated
verified: 2026-12-05
ai_reason: "Written from the requirements that Simon approved on 2026-12-05, but not yet reviewed as a page."
---

# System requirements — cmon-logging

These rows say what Simon wants, **also when it is not built yet**. Simon approved them on 2026-12-05.
**`open`** means not built. **`implemented`** means completely built, but with missing or incomplete proof.
**`verified`** means built and proved by its tests. **`partial`** means required and only partly built.

cmon-logging is the shared logging library of the Cmoniq ecosystem. Every part of the ecosystem
writes its log through it: one line format, one archive per run or session, one summary per program, one
correlated trace across languages and HTTP hops, structured outcomes and error chains for trace
inspection, and redaction delegated to redactor.

## Terms

| Term | Meaning |
|---|---|
| **run** | One execution of a program, from its start to its end. |
| **program** | The name a program gives to the library: it names the archive, the summary and the directory of the program. |
| **archive** | The file that holds the log entries of one run, named with the time of the run. |
| **summary** | The file that holds the important entries of the runs of one program, beside the archives. |
| **log call-site** | The place in the code that wrote the entry: the module, the function and the line (written into the `caller` column of a text log line). |
| **child environment** | The environment a program hands to the processes it spawns: the path of the archive of the run, the path of the summary, the trace id and the correlation keys that are set. |
| **outcome line** | the one line of a piece of work that ends with an outcome — a call that a service answers, a command that it runs — written when the work ends |

The terms **connection** and **declaration** are defined in the terms of `08_devOps_projects/cmoniq-map/.specify/system-requirements/cmoniq-map.md`.

## UC-CLG-001 — Write formatted logs into run, session, and test archives

| ID | Requirement | Verification | Serves | State |
|---|---|---|---|---|
| SRQ-CLG-001 | WHEN a Cmoniq program logs through cmon-logging, cmon-logging shall write each run's entries into a dedicated timestamped archive in `$XDG_STATE_HOME/cmon-logging/<program>` (falling back to `~/.local/state/cmon-logging/<program>`) or in `<dir>/_clog` with a default `.gitignore` when a directory is given explicitly, leaving no archive when nothing was logged. | test/logger.test.ts — TST-CLG-001, TST-CLG-002: "explicit dir uses _clog convention with safe default .gitignore (and opt-in legacy tracking)", "default log dir uses XDG state instead of polluting process.cwd()", "explicit dir never touches HOME", "every run gets its own timestamped archive and an empty archive is removed on close"; python/tests/test_logger.py | UC-CLG-001 | verified |
| SRQ-CLG-003 | WHEN a program writes a log entry at level `INFO`, `SUCCESS`, `WARN` or `ERROR`, cmon-logging shall append it to a per-program summary log alongside the run archives. | test/logger.test.ts — TST-CLG-003: "summary records INFO, SUCCESS, WARN and ERROR by default"; python/tests/test_logger.py | UC-CLG-001 | verified |
| SRQ-CLG-006 | WHEN a program logs a message, cmon-logging shall format each file log line as `YYYY-MM-DD HH:MM:SS.mmm±HH:MM \| LEVEL \| caller \| user \| message [\| fields] \| cmon_trace=<id>`, with line breaks and `\|` inside a column escaped, and write to stderr by default the message of each line, after `WARN:` or `ERR:` for a warning or an error, unless the program turns that prefix off. | test/logger.test.ts — TST-CLG-006: "file sink writes canonical family format with time, level, caller, user, message, and cmon_trace", "console sink defaults to stderr (never stdout) and cprint writes to stdout separately"; test/bash-family.test.ts — TST-CLG-006: "the bash family refuses a wrong call with its own verdict, the cause and the way out" | UC-CLG-001 | verified |
| SRQ-CLG-015 | WHEN a program runs with `cmon_session` set and without an inherited `CLOG_ARCHIVE`, cmon-logging shall append its entries to one shared session archive (`session_<host>__<id>.log` or `.jsonl`) instead of creating a separate archive per invocation, without renaming it on process exit, and shall still delete inactive session archives older than 30 days. | test/session-archive.test.ts — TST-CLG-015: "separate runs sharing cmon_session append into one session archive without renaming on WARN/ERROR", "session archive works with withContext, JSONL, quiet runs, and 30-day expiry", "repeated bash hook runs with cmon_session share one session archive"; python/tests/test_session_archive.py — "test_clg_015_separate_runs_sharing_cmon_session_append_to_one_file", "test_clg_015_quiet_session_creates_no_file_and_old_session_expires" | UC-CLG-001 | verified |
| SRQ-CLG-019 | WHEN a logger is created while no log folder was named (`CMON_LOG_DIR`, `logDir`, `dir`), and a test file is on the call stack of the logger, or is an argument of its process or of one of its parent processes (inspected via `/proc` on Linux), cmon-logging shall write the archive and the summary below `<tmpdir>/cmon-logging-tests/<program>` instead of the log folder of the machine. A test file is a file whose name, without its last extension, begins with `test` followed by `.`, `_` or `-` (`test_x.py`, `test-x.sh`), or ends with `.`, `_` or `-` followed by `test` (`x.test.ts`, `x_test.go`). | test/test-run-isolation.test.ts — TST-CLG-019: "the names of test files", "a logger made by a test writes below the temp folder, not into the state folder", "a named log folder wins over the test run", "a test file on the stack is found, as a path or as a file URL", "a test file among the arguments of a parent process is found", "a process without a test file among its parents is no test run", "a bash script started by a test writes below the temp folder, not beside itself", "a bash script outside a test run writes beside itself"; python/tests/test_test_run_isolation.py the same for Python | UC-CLG-001 | verified |
| SRQ-CLG-020 | WHEN cmon-logging writes a log line, cmon-logging shall redact its message and fields through redactor by default, allowing redaction to be disabled only by an explicit test-only opt-out (`redact: false` / `redact=False` / `CMON_REDACT=false`). | test/redaction-and-columns.test.ts; test/redact-rules.test.ts; python/tests/test_redact_rules.py (delegates sensitive-data redaction rules and fail-closed checks to redactor) | UC-CLG-001 | verified |

## UC-CLG-002 — Correlate traces across async work, child processes, HTTP, and languages

| ID | Requirement | Verification | Serves | State |
|---|---|---|---|---|
| SRQ-CLG-007 | WHEN a program spawns a child process with cmon-logging's child environment in any supported language of cmon-logging, cmon-logging shall pass the archive path, the summary path, `cmon_trace` and every set correlation key via shared environment variables so child entries join the parent's archive in one compatible format without the child finalizing the archive. | test/logger.test.ts — TST-CLG-007, TST-CLG-008: "child inherits cmon_trace and shared archive; child ERROR escalates parent archive on close without splitting", "a bash child joins the run archive of the typescript parent through the shared environment variables"; test/correlation-keys.test.ts — TST-CLG-011: "childEnv passes every correlation key that is set", "a bash child of a typescript parent writes the same keys"; python/tests/test_cross_language.py; python/tests/test_correlation_keys.py | UC-CLG-002 | verified |
| SRQ-CLG-009 | cmon-logging shall carry four correlation keys with the same names in every language: `cmon_trace`, `cmon_session`, `cmon_task` and `cmon_request`. It shall write each key that is set at the end of the text line and as a top-level field of a JSON line. | test/correlation-keys.test.ts — TST-CLG-009: "the four correlation keys are written at the end of the text line and as top-level fields of a JSON line", "the keys that are not set are written nowhere", "a JSON line carries every set key as a top-level field", "the bash family writes the same keys at the end of the line" | UC-CLG-002 | verified |
| SRQ-CLG-010 | WHEN a program runs work inside a logging context, cmon-logging shall add the keys of that context to every line written within it, also across asynchronous calls, without a change to the call that logs. | test/correlation-keys.test.ts — TST-CLG-010: "a context adds its keys to every line, also after an await, and an inner context wins key by key" | UC-CLG-002 | verified |
| SRQ-CLG-012 | WHEN a program sends or serves an HTTP request through cmon-logging's helpers, cmon-logging shall carry the trace in a W3C `traceparent` header and the other keys in a W3C `baggage` header, and shall set the context of the served request from them. | test/w3c-headers.test.ts — TST-CLG-012: "the trace of the context round-trips through the traceparent", "the other keys travel in the baggage, percent-encoded", "a header that is missing or malformed gives no key and no exception", "the lines of a served request carry the trace of the caller" | UC-CLG-002 | verified |

## UC-CLG-003 — Record structured errors, step events, and work/run outcomes for trace inspection

| ID | Requirement | Verification | Serves | State |
|---|---|---|---|---|
| SRQ-CLG-013 | WHEN a program logs an error, cmon-logging shall write on the line the error's name, message, code and the chain of its causes up to five levels, and shall write its stack into the archive of the run but not to the console. | test/error-cause-and-event.test.ts — TST-CLG-013: "a logged error carries its name, its code and the chain of its causes on the line", "the chain of the causes names at most five levels and says that it is longer", "the stack goes into the archive and never to the console", "a JSON line carries the stack as its own field and the details of the error as fields" | UC-CLG-003 | verified |
| SRQ-CLG-014 | WHEN a program logs a step that a person or a monitor has to find again (a start, an end, a refusal or a failure), cmon-logging shall write the name the program gives that step in the field `event`, in the form `<program>.<subject>.<outcome>` (three or more lowercase dot-separated words, for example `quotapus.call.refused`), writing the name unchanged on the text line and as a top-level field of a JSON line (and writing a malformed name unchanged with a WARN naming the expected form). | test/error-cause-and-event.test.ts — TST-CLG-014: "the name of the step is written as event=<name> behind the message", "a JSON line carries the name of the step as a top-level field", "a name of a wrong form is written as it is and a WARN names the form it misses", "the bash family writes the name of the step behind the message", "the bash family writes a name of a wrong form and a WARN names the form it misses"; test/bash-family.test.ts — TST-CLG-014: "the bash family writes a refused call into the archive with the name of the step" | UC-CLG-003 | verified |
| SRQ-CLG-016 | WHEN a root run that wrote at least one file line to a non-session archive ends, cmon-logging shall write one line with the event `<program>.run.finished` that names the outcome of the run, its exit code, its duration and the number of its warnings and errors, at the level INFO, or at the level WARN when the run (including child processes sharing its archive) logged an error and its exit code is 0. | test/run-end-line.test.ts — TST-CLG-016: "the end of a run writes one INFO line with its outcome, duration, warnings and errors", "a run that logged nothing gets no end line and leaves no archive", "a run of the bash family ends with its end line", "an error that ends with the exit code 0 makes the end line a warning", "without a code the end line takes process.exitCode, and says missing when none is set", "the end line of the bash family carries the exit code of the script"; python/tests/test_run_end_line.py covers the same in Python, with the exit code of `SystemExit`; test/build-identity.test.ts proves that the end line names the build the program loaded, that a build without an identity is reported as unknown, that the identity is read once and that it is redacted; python/tests/test_build_identity.py covers the same in Python. | UC-CLG-003 | verified |
| SRQ-CLG-017 | WHEN a piece of work ends, cmon-logging shall write its outcome line with the event `<program>.<subject>.<outcome>`, every field that the program named for the work when it opened it, and the duration of the work in `duration_ms`, and shall write a named field that the program never gave as `missing`, at the level WARN or above. | test/outcome-line.test.ts — TST-CLG-017: "the end of a piece of work writes one line with its event, every field of its list and its duration", "a field that was never given is written as missing, and the line becomes a WARN that names it", "an ERROR stays an ERROR when a field is missing, and carries its error"; python/tests/test_outcome_line.py the same for Python | UC-CLG-003 | verified |
| SRQ-CLG-018 | IF a piece of work leaves the scope it was opened in without an outcome, THEN cmon-logging shall end it with the outcome `failed` at the level ERROR. | test/outcome-line.test.ts — TST-CLG-018: "work that leaves its scope without an outcome ends as failed", "a scope that ends after the outcome writes nothing more"; python/tests/test_outcome_line.py also for a block left by an exception | UC-CLG-003 | verified |
| SRQ-CLG-021 | WHEN cmon-logging collects problem-event counts over recent log archives via `collectProblemEventCounts`, cmon-logging shall read `*_csummary.log` in each program log directory when present (falling back to recent `.log` and `.jsonl` archives only when no summary file exists) so entries are never double-counted, shall filter lines to the configured lookback window (default `24` hours), shall count finalized `.run.finished` runs, non-refusal `ERROR` lines, and canonical refusal outcomes (without double-counting `ERROR`-level refusals in `errors`), and shall return at most the top `5` canonical `<program>.<subject>.<outcome>` problem-event codes (excluding `.run.finished` footers and malformed event names) sorted descending by count and ascending by event code, returning zero raw log messages, zero paths, and zero user fields. | Test — `test/problem-events.test.ts` covers zero double-counting between archives and `*_csummary.log`, text and JSONL parsing, 24h lookback filtering, exclusion of malformed and `.run.finished` events, and deterministic top-5 sorting. | UC-CLG-003 | implemented |
| SRQ-CLG-022 | WHEN a program calls `connectTo` or `connectFrom`, cmon-logging shall record `from`, `to`, `type` and the time of the call in one file for each connection below `$XDG_STATE_HOME/cmoniq/connections`, at most once an hour for each connection, with every address shortened to scheme, host and port and without a log archive; IF the file cannot be written, THEN cmon-logging shall return to the program without an error. | Test — `test/connection-record.test.ts` runs real programs and covers both directions, one file for each connection, the limit of one hour, shortened addresses without credentials, the absence of a log archive, a file that cannot be written, and the separate folder of a test run. | UC-CLG-003 | implemented |

## UC-CLG-004 — Flag failed run archives and delete expired archives

| ID | Requirement | Verification | Serves | State |
|---|---|---|---|---|
| SRQ-CLG-004 | WHEN a run ends and its archive recorded a warning or an error, cmon-logging shall rename the archive with a `_WARN` or `_ERROR` suffix (with `_ERROR` taking precedence over `_WARN`). | test/logger.test.ts — TST-CLG-004: "archive escalates WARN -> ERROR cleanly on close()", "a warning alone renames the archive to _WARN" | UC-CLG-004 | verified |
| SRQ-CLG-005 | WHEN a run archive is older than 30 days, or older than 150 days for a failed archive named `_WARN`, `_ERROR`, or legacy `_ERR`, cmon-logging shall delete the run archive automatically; and WHEN the archives of one program hold more bytes or more files than the caps of the program (`maxArchiveBytes`, default 1 GiB; `maxArchiveFiles`, default 100000; the value `0` disables either cap), cmon-logging shall delete the oldest archives of the program first, regardless of the outcome of the run, until the archives of the program fit both caps, and shall never delete the summary or the archive of the running session. | test/logger.test.ts — TST-CLG-005: "cleanup removes plain archives after 30 days, WARN, ERROR and ERR archives after 150 days, and keeps the summary"; test/bash-family.test.ts — TST-CLG-005: "the bash family deletes plain archives after 30 days and _ERROR, _ERR and _WARN archives after 150 days"; test/bash-archive-cap.test.ts — TST-CLG-021: defaults of 1 GiB (`1073741824`) and `100000` files, oldest-first cap eviction regardless of outcome, 3000 `_ERROR` archives from one day not removing a newer ordinary archive, summary and running session archive surviving both age deletion and cap; test/archive-cap.test.ts — TST-CLG-021: defaults of 1 GiB and `100000` files, oldest-first eviction regardless of outcome, 3000 `_ERROR` archives from one day not removing a newer ordinary archive, summary and running session archive surviving both age deletion and cap, zero-cap disabling, env/option precedence, age and cap combined, and file-count cap; python/tests/test_archive_cap.py — matching Python tests for 1 GiB / `100000` defaults, oldest-first eviction regardless of outcome, 3000 `_ERROR` archives not removing a newer ordinary archive, and summary/running session surviving age and cap. | UC-CLG-004 | verified |

## Reasons and limits

- **SRQ-CLG-006, 016, 017, 018 and the term outcome line:** Simon approved their present wording in the chat on 2026-12-09.
- **SRQ-CLG-019:** Simon approved its wording in the chat on 2026-12-09. The tests of the ecosystem wrote
  their archives into the log folder of the machine, where a test archive of a fixed date and a real
  `_ERROR` archive could not be told apart. The name of the file tells a test run, because a runner's
  own mark (`NODE_TEST_CONTEXT`, `PYTEST_CURRENT_TEST`) is lost when a test builds the environment of
  its child by hand, while the parent processes stay. A child that a test starts without a logger of
  its own in the test process is no test run when the test file is only on the stack of the test
  (`python -m unittest discover`, `pytest` without file arguments).
- **SRQ-CLG-020:** sensitive-data redaction rules, shared example tests, and fail-closed guarantees moved
  to the dedicated redactor project (`PRQ-RDC-001`); cmon-logging keeps this delegation row so log writing
  stays bound to redactor.
- **SRQ-CLG-001:** the XDG state directory is the default, so that a program never writes into the
  working tree of the developer. A directory given explicitly opts into the `_clog` directory of
  the convention, with the `.gitignore` that keeps the logs out of the tree. The archive of a run
  is reserved atomically (`O_CREAT | O_EXCL`), so two runs of the same program in the same
  millisecond never share a file; an empty archive is deleted at run end.
- **SRQ-CLG-003:** the summary holds important entries (`INFO`, `SUCCESS`, `WARN`, `ERROR`, excluding
  `DEBUG`), so that the history of a program can be read without opening every archive.
- **SRQ-CLG-004:** the name of the archive says whether the run failed. The rename happens once,
  at the end of the run, and `_ERROR` wins over `_WARN`.
- **SRQ-CLG-005:** 30 days is the retention of the convention. The archives that carry a warning
  or an error are kept longer (150 days); they are the ones that are read during trace inspection.
  The caps hold the folder of a program small even when it is young: the plain archives go first,
  because the archives of the runs that warned or failed are the ones that are read during trace
  inspection, and the summary and the archive of the running session are never evicted.
- **SRQ-CLG-006:** the level is padded to eight characters, so that the level column of the line
  can be read by a scanner that looks at the line only.
- **SRQ-CLG-007:** only the root process finalizes the archive, because a child renaming its
  parent's archive would split the run in two. Shared environment names (`cmon_trace`,
  `CLOG_ARCHIVE`, `CLOG_SUMMARY`, and correlation keys) and the canonical line format form the
  contract across TypeScript, Python, and Bash.
- **SRQ-CLG-012:** the trace id stays a ULID in the log lines. It is turned into the 32 hex
  characters that W3C requires only where it goes into the `traceparent` header.
- **SRQ-CLG-014:** the name lets a person or a monitor find the step again after the wording of
  the message changed. The library writes the name; keeping it stable is the work of the program.
- **SRQ-CLG-015:** high-frequency hooks inside a coding-agent session (e.g. Claude Code or
  Antigravity hooks) would otherwise produce hundreds of 1–3 line archive files per session.
  Grouping automatically into `session_<host>__<id>.log` whenever `cmon_session` is set keeps
  the entire session in one chronological file with zero extra configuration.
