- Log lines go to stderr; the result of a command goes to stdout through `cprint` (TS, Python, bash).
  A JSON CLI or an stdio MCP server must never write a log line to stdout.
