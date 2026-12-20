---
name: "use-cmon-logging"
description: "Applies logging in a project of Simon's through cmon-logging (TypeScript, Python, bash): what to log and where, levels, errors, event names and correlation keys, safety, stdout versus logs, the archives, and the tests that read them. Use when adding or reviewing logging, error handling or a CLI's output in Simon's projects. Not for changing the library itself."
license: "FSL-1.1-ALv2"
---

# Use cmon-logging

## Intro

A project with its own logging rules (PGXperts) follows them instead of this skill.

Every program in Simon's projects logs through **cmon-logging**: TypeScript `createLogger` from
`@cmoniq/cmoniq-logging`, Python `create_logger` from `cmon_logging`, bash `source 03_tools/lib/cmon_logging.sh`
and `init_clog "<name>"`. Never `console.log`, `print` or `echo` for a log line, never a logger of your
own. The API reference is the README of `08_devOps_projects/cmon-logging`.

## What to log, and where

- **Start and end of a run or a request**, with what it was asked to do. cmon-logging writes the end
  line itself (`<program>.run.finished` with outcome, exit code, duration, warnings, errors) when the
  logger closes: close it (`using`, `with`, `log.close(code)`) and give it the exit code when it closes
  before the process ends - `exit_code=missing` on that line means nobody did; in bash, keep the EXIT
  trap that `init_clog` installs.
- **One outcome line per piece of work** that ends with an outcome - a call a service answers, a
  command it runs. Name every field a reader needs once, at the start, and give each value where it
  becomes known; the library writes the line at the end with `duration_ms`:
  `using call = log.outcomeLine("call", CALL_FIELDS)` → `call.set({ … })` → `call.end("answered")`,
  or `call.end("refused", { level: "ERROR", message })` (Python: `with log.outcome_line(…) as call:`).
  A field that does not apply is given as `null`; never leave one out. The library writes a forgotten
  field as `missing` and makes the line a WARN, and ends work left without an outcome as `failed` -
  so do not log the same work again in separate "started" and "answered" lines.
- **Every boundary**: a call to another program, a service, a file the user named - before it (what is
  asked) and after it (what came back), with the values that a reader needs to repeat it. Every
  boundary, reload, or decision log carries structured fields (target/path, outcome/status,
  `duration_ms`, relevant counts, sizes, or ids) — never a bare message string.
- **Every decision that refuses or changes the path** (a refusal, a fallback, a retry), with the reason.
- **Not**: each step of a loop, values a reader cannot use, or what the result on stdout already says.
- **The archive of a successful run tells what happened**, not only the archive of a failed one: a
  program that logs only its refusals leaves no trace of what it did. Read the archive of one
  successful run before you call the logging done.

## Levels

- `ERROR`: the program could not do what it was asked. `WARN`: it did, but something is wrong that a
  person should look at. `INFO`: the steps above. `DEBUG`/`TRACE`: details for a developer.
- `SUCCESS` is the level of the end of a task that a person waits for (a deploy, a sync).
- A WARN that nobody needs to act on is INFO; an ERROR that the program recovers from is WARN.
- **The level agrees with the verdict** of the message and with the exit
  code: `REFUSED:` and `ERROR:` (the command did not do it, exit code not 0) are `ERROR`; `WARNING:`
  (it did, with a remark, exit code 0) is `WARN`.
- **One verdict on the console.** The built-in console sink puts `WARN:` / `ERR:` in front of a line;
  a message that carries its own verdict must not get a second one (`WARN: REFUSED: …`). Turn the
  built-in console off and write the message as it is through a sink of the program
  (rattorney: `src/logging/error-output-sink.ts`).

## Errors

- **Log an error once, where it is handled**, not at every level that passes it on. Pass the `Error`
  itself as the message: name, message, code and five causes go on the line, the stack into the archive.
- Wrap with a cause (`new Error("…", { cause })`, `raise … from err`) instead of logging and rethrowing.
- Never swallow a fallback or recovery silently: a `catch` or error listener that continues anyway
  logs a `WARN` with an `event` and the error cause.

## Names and keys

- A step that a person or a monitor has to find again gets an `event`: `<program>.<subject>.<outcome>`,
  lowercase, dots, e.g. `quotapus.call.refused`. Bash: `clog_warn "…" --event "…"`.
- One name per step: two different steps never share an event name (`run.started` is the start of the
  run, never also the start of a server).
- The caller column names the place that logged. A program that logs through a helper of its own
  (`reportRefusal`) names the helper in `callerSkipPaths` / `caller_skip_paths` - otherwise every line
  names the helper.
- Fields are `key=value` with stable names; the same thing has the same key everywhere.
- The four correlation keys come from the environment or `withContext` / `with_context`:
  `cmon_trace` (the run), `cmon_session` (the agent's session), `cmon_task` (the rattorney task),
  `cmon_request` (the rattorney request). Never invent them; set the context where the work starts.
- A child process gets the keys and the archive through `childEnv()` / `child_env()`; bash exports them.
- Over HTTP the trace travels in `traceparent` and the keys in `baggage` (helpers in the README).

## Safety

- **No secrets, tokens, passwords, keys, cookies or personal data in a line** - not as a message and
  not as a field. Redaction is on by default; it is a safety net, not permission.
- Do not turn redaction off (`CMON_REDACT=false`, `redact: false`) outside a test.

## Logs apart from the result

- Log lines go to stderr; the result of a command goes to stdout through `cprint` (TS, Python, bash).
  A JSON CLI or an stdio MCP server must never write a log line to stdout.

## Where the logs are

- One archive per run (`<stamp>_<program>.log`), renamed `_WARN` / `_ERROR` at the end, and a
  `<program>_csummary.log`. Plain archives go after 30 days, `_WARN`/`_ERROR` after 150.
- `CMON_LOG_DIR` sets the folder, `CMON_LOG_LEVEL` the level. Read an archive before guessing.

## Test it

- A failure path has a test that reads the archive and finds the ERROR line with its `event` and cause.
- Each outcome line has a test that reads it from the archive for one answered and one refused piece
  of work, and finds every field and no `=missing`.
- **The field list comes from the requirement row.** Where a row names the fields of an outcome line
  in the form "(`name`)", a test reads the row from `.specify/` and compares those names with the
  field list of the code (plus `duration_ms`, which the library adds): a field added to the row fails
  the build until the code logs it (squirrelevant: `test/squirrelevant-call-fields.test.ts`). The
  library finds a forgotten value; only this test finds a field that is missing from the list.
- Tests pass `dir`, `now`, `env` and `console: false` to `createLogger`, never the real log folder.
- **A test run writes below the temp folder by itself**: when a test file is on the call stack of the
  logger, or is an argument of its process or of a parent process, and no folder is named
  (`CMON_LOG_DIR`, `logDir`, `dir`), the archive goes to `<TMPDIR>/cmon-logging-tests/<program>`. It
  needs no setup, but it needs the name: a test file begins or ends its name with the word `test`
  (`x.test.ts`, `test_x.py`). After `npm test` the real folder `~/.local/state/cmon-logging/<program>`
  has no new file. A test that reads the archive of a bash script names its folder with `CMON_LOG_DIR`.
