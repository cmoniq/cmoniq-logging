import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { LOG_DIR_MODE, LOG_FILE_MODE } from "./archive-ops.js"
import { formatConsoleLine, formatJsonLine, shouldUseColor } from "./format.js"
import type { ColorMode, LogEvent, LogSink, LogThreshold, WritableLike } from "./types.js"
import { meetsLevel } from "./types.js"

export interface ConsoleSinkOptions {
  readonly stream?: WritableLike
  readonly minLevel?: LogThreshold
  readonly color?: ColorMode
  readonly env?: NodeJS.ProcessEnv
  /** False writes the message as it was given: no level prefix, no fields, no color (default: true). */
  readonly prefix?: boolean
}

/**
 * Console sink writing minimal family output to `process.stderr` by default
 * (safe for JSON-emitting CLIs and stdio MCP servers).
 */
export function createConsoleSink(options: ConsoleSinkOptions = {}): LogSink {
  const stream = options.stream ?? process.stderr
  const minLevel = options.minLevel ?? "INFO"
  const env = options.env ?? process.env
  const useColor = shouldUseColor(options.color ?? "auto", stream, env)

  return {
    name: "console",
    minLevel,
    write(event: LogEvent): void {
      if (!meetsLevel(event.level, minLevel)) return
      if (options.prefix === false) {
        stream.write(event.message.endsWith("\n") ? event.message : `${event.message}\n`)
        return
      }
      stream.write(`${formatConsoleLine(event.level, event.message, useColor, event.fields)}\n`)
    },
  }
}

export interface JsonlSinkOptions {
  readonly path: string
  readonly minLevel?: LogThreshold
  /** Rotate `file.jsonl` -> `file.1.jsonl` when size reaches maxBytes (default: 0 = disabled). */
  readonly maxBytes?: number
}

/**
 * Standalone structured JSON Lines file sink for services and machine-parsed logs.
 */
export function createJsonlSink(options: JsonlSinkOptions): LogSink {
  const minLevel = options.minLevel ?? "DEBUG"
  const maxBytes = options.maxBytes ?? 0
  mkdirSync(dirname(options.path), { recursive: true, mode: LOG_DIR_MODE })

  return {
    name: "jsonl-file",
    minLevel,
    write(event: LogEvent): void {
      if (!meetsLevel(event.level, minLevel)) return
      if (maxBytes > 0 && existsSync(options.path)) {
        try {
          if (statSync(options.path).size >= maxBytes) {
            const rotated = options.path.replace(/(\.[^.]+)$/, ".1$1")
            renameSync(options.path, rotated)
          }
        } catch {
          // Continue appending on transient stat/rename race.
        }
      }
      appendFileSync(options.path, `${formatJsonLine(event)}\n`, { mode: LOG_FILE_MODE })
    },
  }
}
