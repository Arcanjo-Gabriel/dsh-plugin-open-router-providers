/**
 * Opt-in, temporary JSONL routing log. One file per day, pruned after ten
 * days. Logging failures are swallowed (reported once through the logger) so
 * telemetry can never break a model call.
 */
import fsDefault from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const LOG_RETENTION_DAYS = 10
export const LOG_FILE_RE = /^openrouter-routing-\d{4}-\d{2}-\d{2}\.jsonl$/

export function defaultLogDir() {
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME.length > 0
    ? process.env.DSH_HOME
    : path.join(os.homedir(), '.dsh')
  return path.join(home, 'logs', 'openrouter-routing')
}

export function createJsonlLog(options = {}) {
  const retentionDays = Number.isFinite(options.retentionDays) && options.retentionDays > 0
    ? options.retentionDays : LOG_RETENTION_DAYS
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const fs = options.fsImpl ?? fsDefault
  const dir = typeof options.dir === 'string' && options.dir.length > 0 ? options.dir : defaultLogDir()
  const logger = options.logger
  let lastPrune = 0
  let warned = false
  const warn = (message) => {
    if (warned) return
    warned = true
    try { logger?.warn?.(message) } catch { /* ignore */ }
  }

  function prune(at = now()) {
    const cutoff = at - retentionDays * 24 * 60 * 60 * 1000
    let removed = 0
    let entries
    try {
      entries = fs.readdirSync(dir)
    } catch {
      return { removed: 0 }
    }
    for (const name of entries) {
      if (!LOG_FILE_RE.test(name)) continue
      const file = path.join(dir, name)
      let stat
      try {
        stat = fs.statSync(file)
      } catch {
        continue
      }
      if (stat.mtimeMs < cutoff) {
        try {
          fs.unlinkSync(file)
          removed += 1
        } catch {
          // A concurrent deletion or filesystem error must not break a call.
        }
      }
    }
    return { removed }
  }

  function append(record) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      const at = now()
      const day = new Date(at).toISOString().slice(0, 10)
      const file = path.join(dir, `openrouter-routing-${day}.jsonl`)
      fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
      if (lastPrune === 0 || at - lastPrune > 60 * 60 * 1000) {
        prune(at)
        lastPrune = at
      }
      return true
    } catch (error) {
      warn(`openrouter-routing: could not write JSONL log: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  return { append, prune, dir }
}
