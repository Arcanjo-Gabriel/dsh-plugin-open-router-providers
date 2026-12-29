/**
 * Pure adaptive-routing policy. No I/O, no DSH imports: easy to test and
 * deterministic given the configured rule, a catalog snapshot and a clock.
 */

export const HIDDEN_PREFIX = 'openrouter-routing::'
export const FALLBACK_SLUG = '@fallback'

export const ADAPTIVE_DEFAULTS = Object.freeze({
  enabled: true,
  cache: true,
  grace: true,
  breaker: true,
  writeGuard: true,
  paidFallback: false,
})

export const LIMITS = {
  ttftMs: 2500,
  ttftPer1kTokensMs: 40,
  minTokPerSec: 15,
  minOutputTokens: 32,
  cooldownMs: 180000,
  failureThreshold: 2,
  largeContextTokens: 64000,
  catalogTtlMs: 600000,
  autoDisableAfter: 3,
  safeModeMs: 600000,
}

export function readAdaptive(raw) {
  // A missing adaptive block still uses the documented defaults, including
  // enabled=true, so existing profiles get the adaptive policy without edits.
  if (raw === undefined || raw === null) {
    return { ...ADAPTIVE_DEFAULTS }
  }
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const bool = (key) => {
    const value = input[key]
    return typeof value === 'boolean' ? value : ADAPTIVE_DEFAULTS[key]
  }
  return {
    enabled: bool('enabled'),
    cache: bool('cache'),
    grace: bool('grace'),
    breaker: bool('breaker'),
    writeGuard: bool('writeGuard'),
    paidFallback: bool('paidFallback'),
  }
}

export function hiddenRouteFor(route, slug) {
  if (slug === undefined || slug === null || slug === '') return HIDDEN_PREFIX + route
  return `${HIDDEN_PREFIX}${route}::${encodeURIComponent(String(slug))}`
}

/** Parse an internal hidden provider id into the original route and optional pinned slug. */
export function parseHiddenRoute(hiddenRoute) {
  if (typeof hiddenRoute !== 'string' || !hiddenRoute.startsWith(HIDDEN_PREFIX)) return undefined
  const rest = hiddenRoute.slice(HIDDEN_PREFIX.length)
  const split = rest.indexOf('::')
  if (split < 0) return { route: rest, slug: undefined }
  let slug
  try {
    slug = decodeURIComponent(rest.slice(split + 2))
  } catch {
    slug = rest.slice(split + 2)
  }
  return { route: rest.slice(0, split), slug }
}

export function isCacheFree(entry) {
  if (entry === null || entry === undefined || typeof entry !== 'object') return false
  if (typeof entry.cacheFree === 'boolean') return entry.cacheFree
  const pricing = entry.pricing
  if (pricing !== null && typeof pricing === 'object') {
    const read = Number(pricing.input_cache_read)
    return Number.isFinite(read) && read === 0
  }
  if (entry.cacheRead !== undefined && entry.cacheRead !== null) {
    const read = Number(entry.cacheRead)
    return Number.isFinite(read) && read === 0
  }
  return false
}

/**
 * Return the configured provider list in exactly the user-authored order.
 * The catalog is never consulted to reorder, add, remove or price-sort
 * candidates. `grace`/`catalog` stay in the signature for callers that label
 * cache-free options, but must not change the list.
 */
export function orderCandidates(providers, _catalog, _grace = true) {
  const list = []
  const seen = new Set()
  for (const value of Array.isArray(providers) ? providers : []) {
    if (typeof value !== 'string') continue
    const slug = value.trim()
    if (slug.length === 0 || seen.has(slug)) continue
    seen.add(slug)
    list.push(slug)
  }
  return list
}

/**
 * Per-route/model/provider circuit breaker. Time is always supplied by the
 * caller so tests can advance it without timers or sleeping.
 */
export function createBreaker() {
  const state = new Map()
  return {
    isCooling(key, now) {
      const entry = state.get(key)
      return entry !== undefined && entry.cooldownUntil > now
    },
    cooldownRemaining(key, now) {
      const entry = state.get(key)
      return entry === undefined ? 0 : Math.max(0, entry.cooldownUntil - now)
    },
    recordSuccess(key, now) {
      const previous = state.get(key) ?? {}
      state.set(key, {
        ...previous,
        consecutiveFailures: 0,
        cooldownUntil: 0,
        lastReason: 'ok',
        lastAt: now,
      })
    },
    /**
     * @param {'slow-ttft'|'slow-tokps'|'format'|'error'|'request'} reason
     * @returns {{ cooling: boolean, cooldownUntil: number, consecutiveFailures: number }}
     */
    recordFailure(key, reason, now, options = {}) {
      const previous = state.get(key) ?? {}
      const immediate = reason === 'slow-ttft' || reason === 'slow-tokps'
      const threshold = reason === 'request' ? Number.POSITIVE_INFINITY
        : (options.failureThreshold ?? LIMITS.failureThreshold)
      const failures = (previous.consecutiveFailures ?? 0) + 1
      const cooling = immediate || failures >= threshold
      const cooldownUntil = cooling
        ? now + (options.cooldownMs ?? LIMITS.cooldownMs)
        : (previous.cooldownUntil ?? 0)
      const next = {
        cooldownUntil,
        consecutiveFailures: cooling ? 0 : failures,
        lastReason: reason,
        lastAt: now,
      }
      state.set(key, next)
      return { cooling, cooldownUntil, consecutiveFailures: next.consecutiveFailures }
    },
    snapshot(now) {
      const result = []
      for (const [key, value] of state) {
        if (value.cooldownUntil > now) {
          result.push({
            key,
            cooldownUntil: value.cooldownUntil,
            remainingMs: value.cooldownUntil - now,
            lastReason: value.lastReason,
            lastAt: value.lastAt,
          })
        }
      }
      return result
    },
    reset() {
      state.clear()
    },
  }
}

export function failureKindFromFinish(reason) {
  if (reason === null || reason === undefined || typeof reason !== 'object') return 'error'
  if (reason.kind === 'error') {
    const code = reason.failure?.code
    if (code === 'INVALID_TOOL_ARGUMENTS' || code === 'EMPTY_RESPONSE') return 'format'
    if (code === 'AUTH' || code === 'INVALID_REQUEST' || code === 'INVALID_CREDENTIAL') return 'request'
    return 'error'
  }
  if (reason.kind === 'aborted') return 'aborted'
  return undefined
}

/**
 * First-token budget for one request. Large prompts naturally take longer to
 * prefill, so the 2.5 s base grows with the estimated prompt size (40 ms per
 * 1k tokens: ~200k tokens -> ~10.5 s) instead of cutting healthy requests.
 */
export function ttftBudgetMs(estimatedPromptTokens, baseMs = LIMITS.ttftMs) {
  const tokens = Number.isFinite(estimatedPromptTokens) && estimatedPromptTokens > 0
    ? estimatedPromptTokens : 0
  return Math.ceil(baseMs + (tokens / 1000) * LIMITS.ttftPer1kTokensMs)
}

/** Metrics of one successful attempt; returns the breaker reason, if any. */
export function slowReason(metrics, ttftLimitMs = LIMITS.ttftMs) {
  if (metrics === null || typeof metrics !== 'object') return undefined
  if (Number.isFinite(metrics.ttftMs) && metrics.ttftMs > ttftLimitMs) return 'slow-ttft'
  if (Number.isFinite(metrics.tokPerSec)
    && (metrics.outputTokens ?? 0) >= LIMITS.minOutputTokens
    && metrics.tokPerSec < LIMITS.minTokPerSec) return 'slow-tokps'
  return undefined
}

export function isVisibleContentChunk(chunk) {
  if (chunk === null || typeof chunk !== 'object') return false
  if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
    return typeof chunk.text === 'string' && chunk.text.length > 0
  }
  if (chunk.type === 'tool-call-delta') return true
  if (chunk.type === 'block-end') {
    const type = chunk.block?.type
    return type === 'text' || type === 'reasoning' || type === 'tool-call'
  }
  return false
}

/** Stable conversation identity (first system/developer + first non-system message). */
export function conversationFingerprint(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return 'empty'
  const system = messages.find((message) => message?.role === 'system' || message?.role === 'developer')
  const first = messages.find((message) => message?.role !== 'system' && message?.role !== 'developer')
  let text
  try {
    text = JSON.stringify([system ?? null, first ?? null])
  } catch {
    return 'unserializable'
  }
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 = Math.imul(h2 ^ code, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}`
}

export function estimatePromptTokens(options) {
  try {
    const size = JSON.stringify({
      messages: options?.messages ?? [],
      system: options?.system,
      tools: options?.tools ?? [],
    }).length
    return Math.ceil(size / 4)
  } catch {
    return 0
  }
}
