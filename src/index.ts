export * from "./types.js"
export { createLogger } from "./logger.js"
export { MISSING_FIELD } from "./outcome-line.js"
export {
  CONTEXT_KEYS,
  CORRELATION_KEYS,
  correlationKeysFromEnv,
  currentContext,
  definedKeys,
  mergeCorrelationKeys,
  sanitizeCorrelationValue,
  sanitizeSessionKey,
  withContext,
  type CorrelationKey,
  type CorrelationKeys,
} from "./correlation.js"
export { connectFrom, connectTo } from "./connection-record.js"
export { findTestFile, isTestFileName } from "./detect-test-run.js"
export { newTraceId, sanitizeTraceId, hexToTrace, traceToHex } from "./trace.js"
export {
  BAGGAGE_HEADER,
  TRACEPARENT_HEADER,
  contextFromHeaders,
  outgoingHeaders,
  withRequestContext,
  type HeaderLookup,
  type OutgoingHeadersOptions,
  type W3cHeaders,
} from "./w3c.js"
export {
  causeChain,
  describeError,
  errorFields,
  EVENT_NAME_PATTERN,
  isValidEventName,
  MAX_CAUSE_LEVELS,
  splitEventName,
  splitLoggedError,
  wrongEventNameMessage,
} from "./error.js"
export { defaultRedact, isSensitiveKey, redactText, REDACTED, REDACTION_FAILED, splitKeyWords } from "./redact.js"
export {
  escapeColumn,
  escapeSingleLine,
  formatArchiveStamp,
  formatConsoleLine,
  formatFields,
  formatFileLine,
  formatJsonLine,
  formatTime,
  shouldUseColor,
} from "./format.js"
export {
  CLOG_DIR_NAME,
  DEFAULT_CLEANUP_INTERVAL_MS,
  DEFAULT_KEEP_DAYS,
  DEFAULT_KEEP_FAILED_DAYS,
  DEFAULT_MAX_ARCHIVE_BYTES,
  DEFAULT_MAX_ARCHIVE_FILES,
  DEFAULT_MAX_SUMMARY_BYTES,
  DEFAULT_SUMMARY_LEVELS,
  cleanupOldArchives,
  createClogFileSink,
  resolveLogDir,
  resolveMaxArchiveBytes,
  resolveMaxArchiveFiles,
  sanitizeSessionFilename,
  type ClogFileSink,
  type ClogFileSinkConfig,
} from "./archive.js"
export {
  createConsoleSink,
  createJsonlSink,
  type ConsoleSinkOptions,
  type JsonlSinkOptions,
} from "./sinks.js"
export {
  checkTraceStatus,
  parseLogLine,
  type ParsedLogLine,
  type TraceStatus,
} from "./reader.js"
export {
  collectProblemEventCounts,
  type CollectProblemEventsOptions,
  type ProblemEventCount,
  type ProblemEventSummary,
} from "./problem-events.js"

import { createLogger } from "./logger.js"
import type { LogFields, Logger, LoggerOptions, LogLevel } from "./types.js"

let shared: Logger | undefined

/** Returns the lazily-initialized process-wide default logger. */
export function getLogger(options?: LoggerOptions): Logger {
  if (!shared) {
    shared = createLogger(options)
  }
  return shared
}

/** Replaces the process-wide default logger (closing any previous instance cleanly). */
export function configureLogger(options?: LoggerOptions): Logger {
  resetDefaultLogger()
  shared = createLogger(options)
  return shared
}

/** Closes and clears the process-wide default logger (useful in tests and graceful shutdown). */
export function resetDefaultLogger(): void {
  if (shared) {
    shared.close()
    shared = undefined
  }
}

/** Writes a log line through the default logger (file + stderr console). */
export function clog(level: LogLevel, message: string | Error, fields?: LogFields): void {
  getLogger().clog(level, message, fields)
}

/** Writes explicit UI output to stdout without writing a log line. */
export function cprint(level: LogLevel, message: string): void {
  getLogger().cprint(level, message)
}
