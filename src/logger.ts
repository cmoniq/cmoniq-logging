import { basename, extname } from "node:path"
import {
  createClogFileSink,
  DEFAULT_CLEANUP_INTERVAL_MS,
  DEFAULT_KEEP_DAYS,
  DEFAULT_MAX_SUMMARY_BYTES,
  DEFAULT_SUMMARY_LEVELS,
  resolveMaxArchiveBytes,
  resolveMaxArchiveFiles,
  type ClogFileSink,
} from "./archive.js"
import { loadedBuildIdentity } from "./build-identity.js"
import { callerSkipPathsOf, captureCaller } from "./caller.js"
import {
  correlationKeysFromEnv,
  currentContext,
  definedKeys,
  mergeCorrelationKeys,
  type CorrelationKeys,
} from "./correlation.js"
import {
  eventPrefixOf,
  isValidEventName,
  rejectedLevelMessage,
  splitEventName,
  splitLoggedError,
  wrongEventNameMessage,
} from "./error.js"
import { formatConsoleLine, shouldUseColor } from "./format.js"
import { MISSING_FIELD, openOutcomeLine } from "./outcome-line.js"
import { defaultRedact, REDACTION_FAILED } from "./redact.js"
import { createConsoleSink } from "./sinks.js"
import { newTraceId, sanitizeTraceId } from "./trace.js"
import {
  KNOWN_LOG_LEVELS,
  meetsLevel,
  type CallerInfo,
  parseLogLevel,
  type LogEvent,
  type LogFields,
  type Logger,
  type LoggerOptions,
  type LogLevel,
  type LogSink,
  type LogThreshold,
  type Redactor,
  type RunSeverity,
  rejectedLogLevel,
} from "./types.js"

function detectProgramName(): string {
  const entry = process.argv[1]
  return entry ? basename(entry, extname(entry)) : "unknown"
}

function resolveRedactor(option: LoggerOptions["redact"]): Redactor | undefined {
  if (option === false) return undefined
  if (typeof option === "function") return option
  return defaultRedact
}

/** What is left of an event whose redaction failed: its frame, without its message, fields or error. */
function redactionFailed(event: LogEvent): LogEvent {
  return { ...event, message: REDACTION_FAILED, fields: undefined, error: undefined }
}

function mergeFields(base: LogFields | undefined, extra: LogFields | undefined): LogFields | undefined {
  if (!base && !extra) return undefined
  if (!base) return extra
  if (!extra) return base
  return { ...base, ...extra }
}

/**
 * Creates a structured, zero-dependency cmon-logging logger.
 *
 * Pipeline: LogEvent -> Level check -> Redactor -> Sinks[] (isolated via onSinkError).
 */
export function createLogger(options: LoggerOptions = {}): Logger {
  const program = options.name ?? detectProgramName()
  const env = options.env ?? process.env
  const now = options.now ?? (() => new Date())
  const pid = options.pid ?? process.pid
  const user = options.user ?? env.USER ?? env.USERNAME ?? "unknown"
  const traceId = sanitizeTraceId(env.cmon_trace) ?? newTraceId(now())
  // The correlation keys of the run: the trace of the run and the keys of the environment.
  const baseKeys: CorrelationKeys = { ...correlationKeysFromEnv(env), cmon_trace: traceId }
  // The build this run was made of, read once: the run reports the build it loaded, not the
  // build that happens to stand on the disk when the run ends.
  const buildId = loadedBuildIdentity()

  const envLevel = parseLogLevel(env.CMON_LOG_LEVEL)
  const consoleLevel: LogThreshold = options.consoleLevel ?? options.level ?? envLevel ?? "INFO"
  const fileLevel: LogThreshold = options.fileLevel ?? options.level ?? envLevel ?? "DEBUG"
  const redactor = resolveRedactor(options.redact)
  const onSinkError = options.onSinkError
  const callerSkipPaths = callerSkipPathsOf(options.callerSkipPaths)

  const sessionKey = currentContext().cmon_session ?? baseKeys.cmon_session

  const sinks: LogSink[] = []
  let fileSink: ClogFileSink | undefined

  if (options.file !== false) {
    try {
      fileSink = createClogFileSink({
        program,
        logDir: options.logDir,
        dir: options.dir,
        env,
        now,
        pid,
        format: options.format ?? "text",
        sessionKey,
        minLevel: fileLevel,
        summaryLevels: options.summaryLevels ?? DEFAULT_SUMMARY_LEVELS,
        keepDays: options.keepDays ?? DEFAULT_KEEP_DAYS,
        cleanupIntervalMs: options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS,
        maxSummaryBytes: options.maxSummaryBytes ?? DEFAULT_MAX_SUMMARY_BYTES,
        maxArchiveBytes: resolveMaxArchiveBytes(env, options.maxArchiveBytes),
        maxArchiveFiles: resolveMaxArchiveFiles(env, options.maxArchiveFiles),
        trackProblemsInGit: options.trackProblemsInGit ?? false,
      })
      sinks.push(fileSink)
    } catch (err) {
      onSinkError?.(err, "clog-file")
    }
  }

  if (options.console !== false) {
    sinks.push(
      createConsoleSink({
        stream: options.consoleStream ?? process.stderr,
        minLevel: consoleLevel,
        color: options.color ?? "auto",
        env,
        prefix: options.consolePrefix ?? true,
      }),
    )
  }

  if (options.sinks) {
    for (const custom of options.sinks) {
      sinks.push(custom)
    }
  }

  const printStream = options.printStream ?? process.stdout
  const printUseColor = shouldUseColor(options.color ?? "auto", printStream, env)

  let localSeverity: RunSeverity = "NONE"
  let closed = false
  // What the end line of the run reports (SRQ-CLG-016).
  const startedAtMs = now().getTime()
  let warnings = 0
  let errors = 0
  let fileLines = 0

  function updateSeverity(level: LogLevel): void {
    if (level === "ERROR") {
      localSeverity = "ERROR"
      errors += 1
    } else if (level === "WARN") {
      if (localSeverity !== "ERROR") localSeverity = "WARN"
      warnings += 1
    }
  }

  function runSeverity(): RunSeverity {
    const sinkSev = fileSink?.highestSeverity ?? "NONE"
    if (localSeverity === "ERROR" || sinkSev === "ERROR") return "ERROR"
    if (localSeverity === "WARN" || sinkSev === "WARN") return "WARN"
    return "NONE"
  }

  function anySinkAccepts(level: LogLevel): boolean {
    for (const sink of sinks) {
      if (!sink.minLevel || meetsLevel(level, sink.minLevel)) {
        return true
      }
    }
    return false
  }

  /** Writes an event to every sink that accepts its level; `filesOnly` leaves out the console. */
  function write(event: LogEvent, filesOnly = false): void {
    for (const sink of sinks) {
      if (sink.minLevel && !meetsLevel(event.level, sink.minLevel)) continue
      if (filesOnly && sink.name === "console") continue
      if (sink === fileSink) fileLines += 1
      try {
        sink.write(event)
      } catch (err) {
        onSinkError?.(err, sink.name ?? "custom-sink")
      }
    }
  }

  function emit(
    level: LogLevel,
    message: string | Error,
    bound: LogFields | undefined,
    callFields?: LogFields,
    filesOnly = false,
    caller?: CallerInfo,
  ): void {
    updateSeverity(level)
    if (!anySinkAccepts(level)) return

    const merged = mergeFields(bound, callFields)
    // The name of the step leaves the fields: it is a column of its own on the line (SRQ-CLG-014).
    const { event: eventName, fields: withoutEvent } = splitEventName(merged)
    // The details of an error travel as fields; the stack stays apart, for the archive (SRQ-CLG-013).
    const { message: text, fields: errFields, error } = splitLoggedError(message, withoutEvent)
    const fields = errFields ?? withoutEvent
    // The keys of the running context win over the keys of the run, key by key.
    const keys = mergeCorrelationKeys(baseKeys, currentContext())
    const correlation = definedKeys({
      cmon_session: keys.cmon_session,
      cmon_task: keys.cmon_task,
      cmon_request: keys.cmon_request,
    })
    let event: LogEvent = {
      timestamp: now(),
      level,
      message: text,
      ...(fields ? { fields } : {}),
      ...(eventName !== undefined ? { event: eventName } : {}),
      ...(error ? { error } : {}),
      caller: caller ?? captureCaller(callerSkipPaths),
      user,
      program,
      pid,
      traceId: keys.cmon_trace ?? traceId,
      ...(Object.keys(correlation).length > 0 ? { correlation } : {}),
    }
    if (redactor) {
      try {
        event = redactor(event)
      } catch (err) {
        // The safety net fails closed: an event that could not be scrubbed keeps none of its text.
        event = redactionFailed(event)
        onSinkError?.(err, "redactor")
      }
    }
    write(event, filesOnly)
    // A name of a wrong form is written as it is, and a WARN names the form it misses (SRQ-CLG-014).
    if (eventName !== undefined && !isValidEventName(eventName)) {
      updateSeverity("WARN")
      write({
        ...event,
        level: "WARN",
        message: wrongEventNameMessage(eventName),
        fields: undefined,
        event: undefined,
        error: undefined,
      })
    }
  }

  const exitListener = (code: number): void => {
    close(code)
  }

  if (fileSink && !fileSink.isChild && options.autoFinalize !== false) {
    // Use `exit` (not `beforeExit`) so explicit `process.exit(code)` also runs synchronous finalize().
    process.once("exit", exitListener)
  }

  /**
   * The last line of a run that owns its archive (SRQ-CLG-016): one line to find a run by its
   * outcome without reading it. A run that wrote nothing keeps its empty archive deleted.
   * The library writes it, often from the exit listener where no frame of the program is on the
   * stack, so its caller is fixed: `<program>:finalize:0`, as in Python and bash.
   * The line names the build the run was made of, so that the log of a run can be correlated
   * with the build that produced it.
   */
  function writeEndLine(exitCode: number | undefined): void {
    if (!fileSink || fileSink.isChild || fileSink.isSessionArchive || fileLines === 0) return
    const severity = runSeverity()
    const code = exitCode ?? (typeof process.exitCode === "number" ? process.exitCode : undefined)
    // An error that ends with the exit code 0 is a failure the caller of the program cannot see.
    emit(errors > 0 && code === 0 ? "WARN" : "INFO", "the run finished", undefined, {
      event: `${eventPrefixOf(program)}.run.finished`,
      outcome: severity === "NONE" ? "ok" : severity.toLowerCase(),
      exit_code: code ?? MISSING_FIELD,
      duration_ms: now().getTime() - startedAtMs,
      warnings,
      errors,
      build_id: buildId,
    }, true, { module: program, func: "finalize", line: 0 })
  }

  function close(exitCode?: number): void {
    if (closed) return
    writeEndLine(exitCode)
    closed = true
    process.removeListener("exit", exitListener)
    for (const sink of sinks) {
      try {
        sink.flush?.()
        sink.close?.()
      } catch (err) {
        onSinkError?.(err, sink.name ?? "custom-sink")
      }
    }
  }

  function makeHandle(boundFields: LogFields | undefined, isRoot: boolean): Logger {
    const clog = (level: LogLevel, message: string | Error, fields?: LogFields): void => {
      emit(level, message, boundFields, fields)
    }
    const cprint = (level: LogLevel, message: string): void => {
      printStream.write(`${formatConsoleLine(level, message, printUseColor)}\n`)
    }
    const handleClose = (exitCode?: number): void => {
      if (isRoot) close(exitCode)
    }

    const handle: Logger = {
      traceId,
      program,
      get logDir() {
        return fileSink?.logDir ?? ""
      },
      get archivePath() {
        return fileSink?.archivePath ?? ""
      },
      get summaryPath() {
        return fileSink?.summaryPath ?? ""
      },
      get highestSeverity() {
        return runSeverity()
      },
      clog,
      cprint,
      child(extraFields: LogFields): Logger {
        return makeHandle(mergeFields(boundFields, extraFields), false)
      },
      childEnv(): NodeJS.ProcessEnv {
        // The child of a run carries the keys of the run and the keys of the context it
        // is started in, so that its lines carry the same keys (SRQ-CLG-011).
        const keys = mergeCorrelationKeys(baseKeys, currentContext())
        const child: NodeJS.ProcessEnv = {
          ...env,
          cmon_trace: keys.cmon_trace ?? traceId,
        }
        if (keys.cmon_session) child.cmon_session = keys.cmon_session
        if (keys.cmon_task) child.cmon_task = keys.cmon_task
        if (keys.cmon_request) child.cmon_request = keys.cmon_request
        if (fileSink) {
          child.CLOG_ARCHIVE = fileSink.archivePath
          child.CLOG_SUMMARY = fileSink.summaryPath
        }
        return child
      },
      close: handleClose,
      [Symbol.dispose]: () => handleClose(),
      outcomeLine: (subject, fields) => openOutcomeLine(handle, subject, fields, () => now().getTime()),
      trace: (message, fields) => clog("TRACE", message, fields),
      debug: (message, fields) => clog("DEBUG", message, fields),
      info: (message, fields) => clog("INFO", message, fields),
      success: (message, fields) => clog("SUCCESS", message, fields),
      warn: (message, fields) => clog("WARN", message, fields),
      error: (message, fields) => clog("ERROR", message, fields),
    }
    return handle
  }

  // A level the library does not know is named once: an input is never dropped silently, and a
  // typo in the environment must not stop the program (SRQ-CLG-008).
  const rejectedLevel = rejectedLogLevel(env.CMON_LOG_LEVEL, envLevel)
  if (rejectedLevel !== undefined) {
    emit("WARN", rejectedLevelMessage(rejectedLevel), undefined, {
      event: `${eventPrefixOf(program)}.log.level.rejected`,
      value: rejectedLevel,
      known: KNOWN_LOG_LEVELS.join(","),
      console_level: consoleLevel,
      file_level: fileLevel,
    })
  }

  return makeHandle(options.fields, true)
}
