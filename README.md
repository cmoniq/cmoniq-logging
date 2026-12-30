<!-- generated: public-kit.readme-header -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/lockup-light.svg" />
    <img src="./assets/lockup-light.svg" alt="cmon-logging by Cmoniq — Structured archive logger and parser shared across Cmoniq CLIs" width="740" height="110" />
  </picture>
</p>

<p align="center"><strong>Correlated, redacted, race-free local log archives shared across TypeScript, Python, and Bash.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@cmoniq/cmoniq-logging"><img src="https://img.shields.io/npm/v/%40cmoniq%2Fcmoniq-logging?style=flat-square&amp;color=0EB39C&amp;label=npm" alt="npm version" /></a>
  &nbsp;
  <a href="https://github.com/cmoniq/cmoniq-logging/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/cmoniq/cmoniq-logging/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI status" /></a>
</p>

<p align="center">
  <a href="llms.txt"><strong><code>llms.txt</code> (For Agents)</strong></a>
</p>
<!-- /generated -->

---

TypeScript (Node >= 22, ESM; resolves XDG state roots through zero-dependency `@cmoniq/cmoniq-config`), zero-dependency Python (Python >= 3.10), and Bash.

## Install

```bash
npm install @cmoniq/cmoniq-logging
```

Requires Node.js >= 22.

## Usage

### TypeScript

```ts
import { createLogger } from "@cmoniq/cmoniq-logging"

using log = createLogger({ name: "my-tool" })
log.info("starting sync", { repo: "my-repo" })

const sub = log.child({ component: "outbox" })
sub.warn("retrying request", { attempt: 2 })
// On scope exit (or log.close()), the root archive is finalized and renamed to *_WARN.log (or *_ERROR.log).
```

### Python

```python
from cmon_logging import create_logger

with create_logger(name="my-tool") as log:
    log.info("starting sync", {"repo": "my-repo"})

    sub = log.child({"component": "outbox"})
    sub.warn("retrying request", {"attempt": 2})
# On scope exit (or log.close()), the root archive is finalized and renamed to *_WARN.log (or *_ERROR.log).
```

## API

| Variation | Location | Output |
|---|---|---|
| TypeScript | `src/` | composable `LogEvent` pipeline (`stderr` console, race-free `_clog`/XDG file sink, optional JSONL) |
| Python | `python/` | composable `LogEvent` pipeline (`stderr` console, race-free `_clog`/XDG file sink, optional JSONL) |
| Bash | `cmon_logging.sh` | console + `_clog` archive + `cmon_trace` |

### Architecture

Every log call flows through one immutable pipeline:

```text
logger.info(msg, fields)
  -> Level check (skip stack capture when no sink accepts level)
  -> LogEvent { timestamp, level, message, fields, caller, user, program, pid, traceId, correlation }
  -> Redactor (built-in secret/token masking by default)
  -> Sinks[] (ConsoleSink -> stderr, ClogFileSink -> text/jsonl archive + summary, custom sinks)
```

Sink write/close failures are isolated (reported to `onSinkError` if provided) so logging never crashes a host program.

## Key design guarantees

1. **Stream discipline:** `clog` / console sink writes to **`process.stderr`** by default (never `stdout`), so JSON CLIs and stdio MCP servers stay clean. `cprint()` writes explicit UI output to `process.stdout`. Colors follow `NO_COLOR`, `FORCE_COLOR`, and `stream.isTTY` (`color: "auto"`). The console line of a warning or an error starts with `WARN:` or `ERR:`; a program whose messages carry their own verdict (`REFUSED:`, `ERROR:`) turns that off - `consolePrefix: false` (TypeScript), `console_prefix=False` (Python), `CLOG_CONSOLE_PREFIX=false` (bash) - and the console shows the message as it was given, without prefix, fields or color, while the archive keeps the level, the event and the fields. No sink of its own is needed for that.
2. **Safe log directory defaults:**
   - Default: XDG state dir (`$XDG_STATE_HOME/cmon-logging/<program>` or `~/.local/state/cmon-logging/<program>`), never polluting `process.cwd()` or working git checkouts.
   - Override via `CMON_LOG_DIR`, `logDir`, or explicit `dir` (which opts into `<dir>/_clog/`).
   - A test run without one of these writes to `<TMPDIR>/cmon-logging-tests/<program>`: a run is a test run when a test file (its name without its last extension begins with `test.`, `test_`, `test-` or ends with `.test`, `_test`, `-test`) is on the call stack of the logger or an argument of its process or of a parent process (Linux `/proc`). The bash family does the same instead of `<script_dir>/_clog`.
   - Inside `_clog/`, `.gitignore` defaults to ignoring all files (`*`) so logs never dirty working trees; set `trackProblemsInGit: true` to opt into the legacy bash `!*_WARN.log` / `!*_ERROR.log` allowlist.
   - Set `file: false` for pure `stderr` / read-only container environments.
3. **Race-free parent/child archive sharing:**
   - Root archive paths are reserved atomically (`O_CREAT | O_EXCL`) and stay immutable for the entire run so parent and child processes safely share one file via `O_APPEND` (`childEnv()` propagates `cmon_trace`, the correlation keys that are set, `CLOG_ARCHIVE`, and `CLOG_SUMMARY`).
   - Mid-run `renameSync` is never performed. On root `close()`, `Symbol.dispose`, or `process.once("exit")` (even on `process.exit(1)`), the root owner cleans up unused empty archives or runs a constant-memory streaming scan over the level column to perform **one** atomic rename, properly escalating `WARN` -> `ERROR`.
   - A run that owns its archive ends with one line, `event=<program>.run.finished outcome=ok|warn|error exit_code=… duration_ms=… warnings=… errors=… build_id=…`, in the archive and the summary but not on the console. It is INFO, or WARN when the run logged an error and ends with the exit code 0 - a failure its caller cannot see. The summary records INFO, SUCCESS, WARN and ERROR. Its caller is `<program>:finalize:0`, because the library writes it itself, not the code of the program.
   - **The build of the run**: `build_id` names the build the run was made of, so that a log can be correlated with the build that produced it. The identity is read once, when the logger is made, from the `build-identity.json` the build path writes next to the built code (the folder of the entry script) - a build that carries no such file is reported as `build_id=unknown`. The identity never comes from git, and a build that is replaced while the run is alive does not change what the run reports.
   - **The exit code**: pass it when the logger closes before the process ends - `log.close(code)` (TypeScript), `logger.close(code)` (Python). Without it, TypeScript takes `process.exitCode`, the close at the exit of the process takes the code the process ends with, Python's `with` takes it from `SystemExit` (any other exception is 1), and bash's EXIT trap takes `$?` (`finalize_clog <code>` from a trap of its own). A code nobody gave is written `exit_code=missing`.
   - Plain archives are deleted after 30 days, `_WARN` and `_ERROR` archives after 150 days; the summary and the archive of the running session are never deleted by age or by cap. Retention scans are throttled via `.last_cleanup` (`cleanupIntervalMs`, default 24 h) so high-frequency CLIs don't pay `readdir`/`stat` overhead on every invocation. The same scan keeps the directory below its size cap (`maxArchiveBytes`, default 1 GiB) and file-count cap (`maxArchiveFiles`, default 100000), evicting the oldest archives first regardless of outcome.
4. **Canonical family line format (single-line safe):**
   ```text
   2026-12-05 08:30:00.123+01:00 | INFO     | server:start:42 | dev | server started | port=8080 | cmon_trace=01J8ZC5M4K9W6R7T8Q9V0X1Y2Z
   ```
   The time carries milliseconds and the offset of the zone. Line breaks in messages/fields are escaped (`\n`), every other control character is written as `\u00XX`, and a `|` inside the caller, the user, the message or the fields is escaped (`\|`), so every line splits on ` | ` into the same columns and grep/awk parsers never break. The bash family writes the same escapes. Pass `format: "jsonl"` (or attach `createJsonlSink(...)`) for structured JSON Lines.
5. **Security & hygiene:** Built-in `defaultRedact` masks sensitive field keys and the inline secrets that `redact-rules.tsv` describes: the bearer token of a header, a url that carries a user and a password, the token prefix of GitHub, the token prefix of OpenAI and the value of a password, secret or api key field (the words of the api key may be separated by a space, a dash or an underscore). TypeScript, Python and bash read this one file, so the three languages hide the same text; `test/redact-examples.tsv` holds inputs with the text each language must write, and the tests of all three run it. After `token:` a value is hidden only when it looks like a key (20 or more letters, digits or `._~+/=-`), so `approval token: local` stays readable; `token=` hides any value. A rule file that cannot be read or that breaks - a rule with the wrong number of columns, or a pattern that does not compile - turns every message into `[REDACTION FAILED]` instead of writing it unmasked, and the text of the broken rule never reaches the error output. A private key spans several lines, which the shared syntax cannot express: TypeScript and Python mask it in their code. A key is split into its words (`accessToken`, `access_token` and `access-token` all become `access token`) and masked when one word is sensitive (`token`, `secret`, `password`, `pass`, `auth`, `authorization`, `cookie`, `credential`, `email`, `phone`, `iban`, …) or two neighbouring words are (`api key`, `private key`, `access key`, `postal address`, `home address`). The words of the personal data are masked as well, so the three languages hide the same field of a secret and of a person. Counts and names that only contain such a word stay readable: `promptTokens`, `passed`, `author`. External `cmon_trace` env values are sanitized to prevent log injection.

## The size of the archive directory

The age of an archive is one way to keep a log folder small; a program that logs often fills its
folder long before its oldest archive is 30 days old. The family therefore caps the size of the
archive directory of one program - TypeScript, Python and bash alike:

- **The cap:** `maxArchiveBytes` / `maxArchiveFiles` (TypeScript), `max_archive_bytes` /
  `max_archive_files` (Python) - the total bytes (default 1 GiB, `1073741824`) and file count
  (default `100000`) the archives of the program may hold together; `0` disables either cap. The bash
  family has no logger that could carry the option and reads both caps from the environment alone.
- **The environment:** `CMON_MAX_ARCHIVE_BYTES` and `CMON_MAX_ARCHIVE_FILES` set the caps for every
  program of the run. A value that is not a non-negative integer falls back to the default, and so
  does a count beyond the largest the family holds exactly, so a typo in the environment never
  empties a log folder and the three languages agree on the same value. The option of the logger
  wins over the environment.
- **The order of the eviction:** the oldest archives go first, regardless of the outcome of the run
  (plain, `_WARN`, `_ERROR`, or `_ERR`), and files of the same age go by code-point name.
- **What is never evicted:** the summary (`*_csummary.log`, `*_csummary.1.log`), the archive of the
  running session (spared from both age deletion and cap eviction), and every file that is not an
  archive (`*.log`, `*.jsonl`) - `.gitignore`, `.last_cleanup` and the rest stay.
- **When:** in the same throttled scan that deletes the archives by their age (`cleanupIntervalMs`,
  default 24 h), so the cap is not paid for on every invocation of a high-frequency CLI. The bash
  family knows no throttle: its scan runs with the initialization of the log folder.

## A level the library does not know

`CMON_LOG_LEVEL` names the threshold of the run in the TypeScript and the Python family. The
levels it knows are `TRACE`, `DEBUG`, `INFO`, `SUCCESS`, `WARN`, `ERROR` and `SILENT` (say
nothing). A value outside that list is neither used nor hidden: the logger writes **one** `WARN`
line when it is created, names the rejected value, the levels it accepts and the way out, and the
run goes on with the default threshold - `INFO` on the console, `DEBUG` in the archive:

```text
2026-12-09 20:14:33.512+01:00 | WARN     | svc:start:12 | dev | CMON_LOG_LEVEL has a value that is not a level: 'NOTICE' - the way out: set CMON_LOG_LEVEL to one of TRACE, DEBUG, INFO, SUCCESS, WARN, ERROR, SILENT | event=svc.log.level.rejected value=NOTICE known=TRACE,DEBUG,INFO,SUCCESS,WARN,ERROR,SILENT console_level=INFO file_level=DEBUG | cmon_trace=01J8ZC5M4K9W6R7T8Q9V0X1Y2Z
```

The step has the name `event=<program>.log.level.rejected`, so a monitor finds it by its name. The
console shows the same message with the `WARN:` prefix and the fields in brackets. The rejection
counts as a warning of the run: the archive is renamed `_WARN` and the end line of the run reports
`outcome=warn`. The bash family reads no level from the environment, so it has no such line.

## Correlation keys and the logging context

A run carries four correlation keys, with the same names in every language of the family:
`cmon_trace` (the run itself), `cmon_session`, `cmon_task` and `cmon_request`. A key that is
set is written at the end of the text line and as a top-level field of a JSON line; a key that
is not set is written nowhere:

```text
2026-12-05 08:30:00.123+01:00 | INFO     | server:start:42 | dev | the request is served | cmon_trace=01J8ZC5M4K9W6R7T8Q9V0X1Y2Z | cmon_session=host:abc123 | cmon_task=task-7
```

The keys come from the environment (`cmon_session`, `cmon_task`, `cmon_request`) or from a
logging context. A context adds its keys to every line written inside it, also across `await`,
without a change in the call that logs. An inner context overrides the outer one, key by key:

```ts
import { withContext } from "@cmoniq/cmoniq-logging"

await withContext({ cmon_session: "host:abc123", cmon_task: "task-7" }, async () => {
  log.info("the request is served") // carries cmon_session and cmon_task
  await doTheWork()
  log.info("the request is done") // carries them too
})
```

`childEnv()` passes every key that is set to a child process, so that the lines of a bash or a
python child of the run carry the same keys; the bash family exports them the same way.

When `cmon_session` is set (and no parent `CLOG_ARCHIVE` is inherited), all invocations of a program
in that session automatically append into one shared `session_<host>__<id>.log` (or `.jsonl`)
archive instead of creating a new timestamped file per invocation. This keeps high-frequency coding
agent hooks in one chronological file per session while still expiring inactive session files after
30 days.

## The trace over HTTP: `traceparent` and `baggage`

A program that sends or serves an HTTP request carries its trace in the W3C header
`traceparent` and the other keys in the W3C header `baggage`. The trace id of the lines stays
a ULID; only the header carries the 32 hex characters that W3C wants.

The caller writes the headers of the request:

```ts
import { outgoingHeaders, withContext } from "@cmoniq/cmoniq-logging"

const headers = withContext({ cmon_trace: logger.traceId }, () => outgoingHeaders())
await fetch(url, { headers })
```

The server reads them and writes its lines inside the context of the caller:

```ts
import { withRequestContext } from "@cmoniq/cmoniq-logging"

withRequestContext(req.headers, () => {
  log.info("the request is served") // carries the trace and the keys of the caller
})
```

A header that is missing or malformed gives no key: the server logs without a trace, and
nothing throws.

## Errors and the name of a step

A logged error carries its name, its code and the chain of its causes on the line. Its stack goes
into the archive of the run and never to the console.

### The details of an error

An `Error` is passed as the message of the call; its message becomes the message of the line, and
its details travel as the fields `err.name`, `err.message`, `err.code` and `err.cause`.

```typescript
import { createLogger } from "@cmoniq/cmoniq-logging"

const logger = createLogger({ name: "quotapus" })

const error = new Error("the call failed", { cause: new Error("the remote service did not answer") })
;(error as NodeJS.ErrnoException).code = "ECONNREFUSED"

logger.error(error)
```

```text
2026-12-05 08:30:00.123+01:00 | ERROR    | quotapus:call:42 | dev | the call failed | err.name=Error err.message=the call failed err.code=ECONNREFUSED err.cause=Error: the remote service did not answer | cmon_trace=01J8ZC5M4K9W6R7T8Q9V0X1Y2Z
```

The chain of the causes names at most five levels; a deeper chain ends with `<- ...`, so that a
reader knows that the line shows only the beginning of it. The stack is written beside the line in
the archive of the run (`err.stack=…`) and stays out of the console.

### The name of a step

The name of a step travels in the field `event` and has the form `<program>.<subject>.<outcome>`:
lowercase words separated by dots, for example `quotapus.call.refused`. It is written unchanged
behind the message on the text line and as a top-level field of a JSON line. A name of a wrong form
is written as it is, and a WARN line names the form it misses, so that a log is never lost.

```typescript
logger.info("the call was refused", { event: "quotapus.call.refused" })
```

```text
2026-12-05 08:30:00.123+01:00 | INFO     | quotapus:call:51 | dev | the call was refused | event=quotapus.call.refused | cmon_trace=01J8ZC5M4K9W6R7T8Q9V0X1Y2Z
```

The bash family writes the same name with an option:

```bash
clog_error "the call failed" --event "quotapus.call.failed"
```

```text
2026-12-05 08:30:00.123+01:00 | ERROR    | quotapus:call:42 | dev | the call failed | event=quotapus.call.failed | cmon_trace=01J8ZC5M4K9W6R7T8Q9V0X1Y2Z
```

### A wrong call in the bash family

The bash family refuses a call it cannot read: a level outside `TRACE DEBUG INFO SUCCESS WARN ERROR`,
an option it does not know, an `--event` without the name of the step, or a second message. The
refusal carries its own verdict, so the console shows it as it is; in the archive it is an ERROR
line with the event of the step that was refused (`<program>.clog.refused`), and the call returns 1.

```bash
clog_error "the call failed" --event "quotapus.call.failed" --retry 3
```

```text
REFUSED: clog was called with an option that the family does not know.
The option was: '--retry'
The known options are: --event <name>
The way out:
  clog "INFO" "your message" --event "program.subject.outcome"
```

### The caller behind a helper

A program that logs through a helper of its own (a `reportRefusal`) names the helper's file or
folder in `callerSkipPaths` (Python: `caller_skip_paths`), as a path or a `file:` URL. The caller
column then shows the place that called the helper instead of the helper on every line.

```typescript
createLogger({ name: "rattorney", callerSkipPaths: [new URL("./output.js", import.meta.url).href] })
```

### One outcome line per piece of work

A piece of work that ends with an outcome - a call that a service answers, a command that it runs -
gets one outcome line. The program names the fields of the line once, at the start, and gives each
value where it becomes known. The line is written once, at the end, with the event
`<program>.<subject>.<outcome>`, every field of the list and `duration_ms`, which the library
measures. An early way out can therefore not lose a field:

- a field that the program never gave is written as `missing`, and the line becomes a WARN that
  names it (`fields not given: bytes_out`); an ERROR stays an ERROR;
- a field that does not apply to this piece of work is given as `null` and counts as given;
- the work that leaves its `using` / `with` block without an outcome ends as `failed`, at ERROR;
- in TypeScript, `set` takes only the fields of the list: a misspelt field does not compile.

```typescript
const CALL_FIELDS = ["path", "switched", "bytes_in", "bytes_out", "status"] as const

using call = logger.outcomeLine("call", CALL_FIELDS)
call.set({ path, switched: config.switch })
if (!allowed) {
  call.set({ bytes_in: null, bytes_out: null, status: 405 })
  call.end("refused", { level: "ERROR", message: refusalText })
  return
}
call.set({ bytes_in: body.length, bytes_out: sent.length, status: answer.status })
call.end("answered")
```

```python
with logger.outcome_line("call", ("path", "status")) as call:
    call.set(path=path)
    call.set(status=answer.status)
    call.end("answered")
```

```text
2026-12-08 23:44:30.237+01:00 | INFO     | server:handle:131 | simon | call answered | event=squirrelevant.call.answered path=/v1/messages switched=true bytes_in=1200 bytes_out=900 status=200 duration_ms=412 | cmon_trace=01M9BX8WCSJTC3GDG0DAJ1DQ3X
```

The bash family has no outcome line: a script is one run, and the end line of the run
(`<program>.run.finished`) is its outcome line.

### Zero-PII problem-event aggregation

`collectProblemEventCounts(options)` scans recent archives (reading `*_csummary.log` when present
to avoid double-counting) and returns anonymous counts (`runs`, non-refusal `errors`, `refusals`,
and the top 5 canonical `<program>.<subject>.<outcome>` problem event codes) within a lookback
window (default 24 hours) without ever returning raw messages, file paths, or user fields.

### Declaring a connection to another tool

`connectTo(target, type)` stands in the function that calls another tool, `connectFrom(source, type)`
in the function that reads what another tool provides:

```ts
import { connectFrom, connectTo } from "@cmoniq/cmoniq-logging"

connectTo("reqcoon", "cli")
connectFrom("rizzstructions", "file")
connectTo(endpoint, "http", ["squirrelevant", "quotapus"]) // only the settings decide where it goes
```

Each connection has one small JSON file in `$XDG_STATE_HOME/cmoniq/connections` with `from`, `to`,
`type` and the time of the call, written at most once an hour. The name of the own tool comes from the
nearest `package.json`. An address keeps only its scheme, host and port. The record shows that a call
was made, not that it worked. When the file cannot be written, the program goes on without an error.

## Testing

```bash
# TypeScript
npm run typecheck
npm test

# Python
PYTHONPATH=python/src python3 -m unittest discover -s python/tests -t python -v
```

<!-- generated: public-kit.readme-footer -->
## Documentation

| Document | What's Inside |
| :--- | :--- |
| **[`llms.txt`](llms.txt)** | Compact machine-friendly entry point for coding agents |

## License

> [!NOTE]
> Licensed under **Apache License 2.0 (`Apache-2.0`)** — free, local, open source software running on your machine.

---

<p align="center">
  <img src="./assets/cmoniq-wordmark.svg" alt="Cmoniq" height="24" />
  <br />
  <sub>Part of the <strong>Cmoniq</strong> modular AI-engineering toolset &middot; <code>@cmoniq/cmoniq-logging</code></sub>
</p>
<!-- /generated -->
