- One archive per run (`<stamp>_<program>.log`), renamed `_WARN` / `_ERROR` at the end, and a
  `<program>_csummary.log`. Plain archives go after 30 days, `_WARN`/`_ERROR` after 150.
- `CMON_LOG_DIR` sets the folder, `CMON_LOG_LEVEL` the level. Read an archive before guessing.
