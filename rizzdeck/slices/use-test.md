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
