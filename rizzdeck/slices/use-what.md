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
