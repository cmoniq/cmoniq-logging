- **Log an error once, where it is handled**, not at every level that passes it on. Pass the `Error`
  itself as the message: name, message, code and five causes go on the line, the stack into the archive.
- Wrap with a cause (`new Error("…", { cause })`, `raise … from err`) instead of logging and rethrowing.
- Never swallow a fallback or recovery silently: a `catch` or error listener that continues anyway
  logs a `WARN` with an `event` and the error cause.
