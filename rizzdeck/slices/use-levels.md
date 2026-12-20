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
