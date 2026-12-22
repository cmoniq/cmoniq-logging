import type { CorrelationKeys } from "./correlation.js"

/**
 * Canonical log levels of the cmon-logging family.
 * Shared across bash, Python, and TypeScript variations.
 */
export type LogLevel = "TRACE" | "DEBUG" | "INFO" | "SUCCESS" | "WARN" | "ERROR"

/** Minimum level filter for a logger or sink; "SILENT" suppresses all output. */
export type LogThreshold = LogLevel | "SILENT"

/** Numeric ordering used for level filtering and severity escalation. */
export const LOG_LEVEL_WEIGHT: Readonly<Record<LogThreshold, number>> = {
  TRACE: 10,
  DEBUG: 20,
  INFO: 30,
  SUCCESS: 35,
  WARN: 40,
  ERROR: 50,
  SILENT: 100,
}

/** The levels and thresholds the library knows, in the order of their weight. */
export const KNOWN_LOG_LEVELS: readonly LogThreshold[] = Object.keys(LOG_LEVEL_WEIGHT) as LogThreshold[]

/** Severity rank tracked across a run for archive naming on finalize/close. */
export type RunSeverity = "NONE" | "WARN" | "ERROR"

/** Optional structured context attached to a log event. */
export type LogFields = Readonly<Record<string, unknown>>

/** Source location captured from the call stack. */
export interface CallerInfo {
  readonly module: string
  readonly func: string
  readonly line: number
}

/**
 * The details of a logged error, as a line names them.
 *
 * The stack is kept apart from the fields on purpose: the fields reach the console,
 * the stack belongs to the archive of the run (SRQ-CLG-013).
 */
export interface LoggedError {
  readonly name: string
  readonly message: string
  readonly code?: string
  /** The chain of the causes: `A: msg <- B: msg`. */
  readonly cause?: string
  readonly stack?: string
}

/** Immutable canonical event flowing through the logging pipeline. */
export interface LogEvent {
  readonly timestamp: Date
  readonly level: LogLevel
  readonly message: string
  readonly fields?: LogFields
  readonly caller: CallerInfo
  readonly user: string
  readonly program: string
  readonly pid: number
  readonly traceId: string
  /** The correlation keys that are set for this line (the session, the task, the request). */
  readonly correlation?: CorrelationKeys
  /** The name of the step this line reports, in the form `<program>.<subject>.<outcome>`. */
  readonly event?: string
  /** The error this line reports, with its stack for the archive of the run. */
  readonly error?: LoggedError
}

/** Pluggable output target for log events. */
export interface LogSink {
  readonly name?: string
  readonly minLevel?: LogThreshold
  write(event: LogEvent): void
  flush?(): void
  close?(): void
}

/** Minimal writable stream interface (satisfied by process.stderr / process.stdout). */
export interface WritableLike {
  write(chunk: string): boolean | void
  readonly isTTY?: boolean
}

/** ANSI color behavior for console sinks. */
export type ColorMode = "auto" | "always" | "never"

/** Archive/file serialization format. */
export type FileFormat = "text" | "jsonl"

/** Transform applied to every event before dispatch to sinks (e.g. secret redaction). */
export type Redactor = (event: LogEvent) => LogEvent

/** Callback invoked when a sink throws, preventing logging errors from crashing callers. */
export type SinkErrorHandler = (error: unknown, sinkName: string) => void

/** Configuration for createLogger(). Every option has a safe default. */
export interface LoggerOptions {
  /** Logical program name used for archive/summary filenames and XDG subdirectory. */
  name?: string
  /**
   * Explicit program directory opting into the classic `<dir>/_clog/` convention.
   * Ignored if `logDir` is set.
   */
  dir?: string
  /** Explicit directory that holds log files directly (no `_clog` suffix appended). */
  logDir?: string
  /** Enable/disable the built-in file sink (default: true). */
  file?: boolean
  /** Format for the built-in file sink: family pipe-delimited "text" (default) or "jsonl". */
  format?: FileFormat
  /** Enable/disable the built-in console sink (default: true). */
  console?: boolean
  /** Stream for the built-in console sink (default: process.stderr — never stdout). */
  consoleStream?: WritableLike
  /**
   * The level prefix of the console line, `WARN:` and `ERR:` (default: true). A program whose
   * messages carry their own verdict (`REFUSED:`, `ERROR:`) turns it off: the console line is
   * then the message as it was given - no prefix, no fields, no color - and the archive keeps
   * the level, the event and the fields.
   */
  consolePrefix?: boolean
  /** Stream for cprint() explicit UI output (default: process.stdout). */
  printStream?: WritableLike
  /** ANSI color mode for console and cprint output (default: "auto"). */
  color?: ColorMode
  /** Shorthand minimum level applied to both console and file unless overridden. */
  level?: LogThreshold
  /** Minimum level for the built-in console sink (default: CMON_LOG_LEVEL or "INFO"). */
  consoleLevel?: LogThreshold
  /** Minimum level for the built-in file sink (default: CMON_LOG_LEVEL or "DEBUG"). */
  fileLevel?: LogThreshold
  /** Levels mirrored into `<name>_csummary.log` (default: INFO, SUCCESS, ERROR). */
  summaryLevels?: readonly LogLevel[]
  /** Days to retain plain run archives before cleanup (default: 30). */
  keepDays?: number
  /** Minimum interval between retention scans per logDir (default: 24h; 0 forces every startup). */
  cleanupIntervalMs?: number
  /** Rotate `<name>_csummary.log` to `*_csummary.1.log` when exceeding this size (default: 10 MiB; 0 disables). */
  maxSummaryBytes?: number
  /**
   * Cap of the size of the archive directory of the program (default: 100 MiB; 0 disables the
   * cap). Overrides `CMON_MAX_ARCHIVE_BYTES`. The oldest archives go first: the plain ones,
   * then the `_WARN` ones, then the `_ERROR` ones.
   */
  maxArchiveBytes?: number
  /**
   * Cap on the number of archive files retained per program (default: 2000; 0 disables the cap).
   * Overrides `CMON_MAX_ARCHIVE_FILES`. Evicts plain -> `_WARN` -> `_ERROR`, oldest first.
   */
  maxArchiveFiles?: number
  /**
   * When creating `<dir>/_clog/.gitignore`, ignore all logs by default (`false`).
   * Set `true` only to opt into the legacy bash convention tracking `*_WARN.log` and `*_ERROR.log`.
   */
  trackProblemsInGit?: boolean
  /** Built-in secret redaction (default: true), false to disable, or a custom Redactor. */
  redact?: boolean | Redactor
  /** Additional custom sinks receiving every accepted event. */
  sinks?: readonly LogSink[]
  /**
   * Files or folders whose frames are never the caller of a line (default: none), as paths
   * or `file:` URLs. A program that logs through a helper of its own names the helper here,
   * so the caller column shows the place that called the helper, not the helper itself.
   */
  callerSkipPaths?: readonly string[]
  /** Handler for sink write/close failures (default: silent isolation). */
  onSinkError?: SinkErrorHandler
  /** Bound structured fields attached to every event from this logger. */
  fields?: LogFields
  /** Override user name in log lines (default: env.USER / env.USERNAME / "unknown"). */
  user?: string
  /** Clock function for deterministic testing (default: () => new Date()). */
  now?: () => Date
  /** Environment map for reading/propagating cmon_trace, CLOG_ARCHIVE, CLOG_SUMMARY, etc. */
  env?: NodeJS.ProcessEnv
  /** Override PID for deterministic testing (default: process.pid). */
  pid?: number
  /** Automatically finalize archive on process `beforeExit` when root owns the archive (default: true). */
  autoFinalize?: boolean
}

/** How an outcome line ends: its level (INFO by default), its message, and the error behind it. */
export interface OutcomeLineEnd {
  readonly level?: LogLevel
  readonly message?: string
  readonly err?: Error
}

/**
 * The one line of a piece of work, written at its end with every field of its list.
 *
 * `set` takes only the fields of the list, so a misspelt field fails at compile time.
 * Leaving the scope of a `using` declaration without `end` ends the work as `failed`.
 */
export interface OutcomeLine<F extends string> extends Disposable {
  set(values: Partial<Record<F, unknown>>): void
  end(outcome: string, options?: OutcomeLineEnd): void
}

/** Public logger handle returned by createLogger() and child(). */
export interface Logger extends Disposable {
  readonly traceId: string
  readonly program: string
  readonly logDir: string
  readonly archivePath: string
  readonly summaryPath: string
  readonly highestSeverity: RunSeverity
  clog(level: LogLevel, message: string | Error, fields?: LogFields): void
  cprint(level: LogLevel, message: string): void
  /** Returns an in-process scoped logger inheriting sinks/traceId and merging bound fields. */
  child(boundFields: LogFields): Logger
  /** Returns an environment copy with cmon_trace, CLOG_ARCHIVE, and CLOG_SUMMARY for child processes. */
  childEnv(): NodeJS.ProcessEnv
  /**
   * Idempotently flushes sinks and (for the root owner) performs final severity-based archive rename.
   * The exit code goes on the end line of the run; without it, `process.exitCode` is used, and the
   * close at the exit of the process uses the code the process ends with.
   */
  close(exitCode?: number): void
  /**
   * Opens the outcome line of a piece of work: the event `<program>.<subject>.<outcome>`, every
   * field of `fields`, and `duration_ms`, written once when the work ends.
   */
  outcomeLine<const F extends string>(subject: string, fields: readonly F[]): OutcomeLine<F>
  trace(message: string | Error, fields?: LogFields): void
  debug(message: string | Error, fields?: LogFields): void
  info(message: string | Error, fields?: LogFields): void
  success(message: string | Error, fields?: LogFields): void
  warn(message: string | Error, fields?: LogFields): void
  error(message: string | Error, fields?: LogFields): void
}

/** Parse a level or threshold string (case-insensitive), returning undefined if invalid. */
export function parseLogLevel(raw: string | undefined): LogThreshold | undefined {
  if (!raw) return undefined
  const upper = raw.trim().toUpperCase()
  if (upper in LOG_LEVEL_WEIGHT) {
    return upper as LogThreshold
  }
  return undefined
}

/**
 * The value of the environment that names no level, or undefined when it names one or says nothing.
 *
 * The parser answers undefined for a value it does not know; the caller needs the value itself,
 * to name it in the line that reports the rejection.
 */
export function rejectedLogLevel(
  raw: string | undefined,
  parsed: LogThreshold | undefined,
): string | undefined {
  const value = raw?.trim()
  if (!value || parsed !== undefined) return undefined
  return value
}

/** True when `level` meets or exceeds `minLevel`. */
export function meetsLevel(level: LogLevel, minLevel: LogThreshold): boolean {
  return LOG_LEVEL_WEIGHT[level] >= LOG_LEVEL_WEIGHT[minLevel]
}
