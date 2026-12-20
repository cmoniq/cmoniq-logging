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
