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
  sticky: true,
})

export const LIMITS = {
  ttftMs: 2500,
  ttftPer1kTokensMs: 40,
  minTokPerSec: 15,
  minOutputTokens: 32,
  cooldownMs: 180000,
  rateLimitCooldownMs: 180000,
  requestCooldownMs: 900000,
  cooldownBackoffFactor: 2,
  maxCooldownMs: 6 * 60 * 60 * 1000,
  writeGuardDedupeMs: 5 * 60 * 1000,
  stickyMs: 30 * 60 * 1000,
  failureThreshold: 2,
  largeContextTokens: 64000,
  catalogTtlMs: 600000,
  recoveryDurationsMs: Object.freeze([10 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000]),
  defaultRecoveryMs: 10 * 60 * 1000,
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
    sticky: bool('sticky'),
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
 * Put the last healthy provider first, keeping every other provider in the
 * configured order. Sticky preference never removes or duplicates a provider:
 * if the sticky slug is no longer part of the list (the rule was edited), the
 * configured order is returned unchanged.
 */
export function preferCandidate(providers, preferred) {
  const list = Array.isArray(providers) ? [...providers] : []
  if (typeof preferred !== 'string' || preferred.length === 0) return list
  const index = list.indexOf(preferred)
  if (index <= 0) return list
  return [preferred, ...list.slice(0, index), ...list.slice(index + 1)]
}

/**
 * Per-route/model/provider circuit breaker. Time is always supplied by the
 * caller so tests can advance it without timers or sleeping.
 *
 * Cooldowns grow exponentially with repeated failures for the same key
 * (`cooldown -> 2x -> 4x ...`, capped at `LIMITS.maxCooldownMs`) and reset on
 * any success. Because the breaker remembers the streak even after a cooldown
 * expires, a provider that keeps failing is probed less and less often.
 * Deterministic request errors (400/413/422, `request`) cool down immediately
 * instead of never cooling down: retrying the same endpoint is not useful.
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
        streak: 0,
        cooldownUntil: 0,
        lastReason: 'ok',
        lastAt: now,
      })
    },
    /**
     * @param {'slow-ttft'|'slow-tokps'|'format'|'error'|'request'|'rate-limit'|'server'} reason
     * @returns {{ cooling: boolean, cooldownUntil: number, cooldownMs: number, consecutiveFailures: number, streak: number }}
     */
    recordFailure(key, reason, now, options = {}) {
      const previous = state.get(key) ?? {}
      const immediate = reason === 'slow-ttft' || reason === 'slow-tokps'
        || reason === 'rate-limit' || reason === 'server'
      const threshold = reason === 'request' ? 1
        : (options.failureThreshold ?? LIMITS.failureThreshold)
      const failures = (previous.consecutiveFailures ?? 0) + 1
      const cooling = immediate || failures >= threshold
      const streak = cooling ? (previous.streak ?? 0) + 1 : (previous.streak ?? 0)
      const base = reason === 'request'
        ? (options.requestCooldownMs ?? LIMITS.requestCooldownMs)
        : reason === 'rate-limit'
          ? (options.rateLimitCooldownMs ?? LIMITS.rateLimitCooldownMs)
          : (options.cooldownMs ?? LIMITS.cooldownMs)
      const factor = Number.isFinite(options.backoffFactor) && options.backoffFactor > 1
        ? options.backoffFactor : LIMITS.cooldownBackoffFactor
      const max = Number.isFinite(options.maxCooldownMs) ? options.maxCooldownMs : LIMITS.maxCooldownMs
      const cooldownMs = cooling
        ? Math.min(max, Math.round(base * Math.pow(factor, Math.max(0, streak - 1))))
        : 0
      const cooldownUntil = cooling ? now + cooldownMs : (previous.cooldownUntil ?? 0)
      const next = {
        cooldownUntil,
        consecutiveFailures: cooling ? 0 : failures,
        streak,
        lastReason: reason,
        lastAt: now,
      }
      state.set(key, next)
      return { cooling, cooldownUntil, cooldownMs, consecutiveFailures: next.consecutiveFailures, streak }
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
            streak: value.streak ?? 0,
          })
        }
      }
      return result
    },
    reset() {
      state.clear()
    },
    resetPrefix(prefix) {
      if (typeof prefix !== 'string' || prefix.length === 0) return
      for (const key of [...state.keys()]) {
        if (key.startsWith(prefix)) state.delete(key)
      }
    },
  }
}

export function failureKindFromFinish(reason) {
  if (reason === null || reason === undefined || typeof reason !== 'object') return 'error'
  if (reason.kind === 'error') {
    const code = reason.failure?.code
    if (code === 'INVALID_TOOL_ARGUMENTS' || code === 'EMPTY_RESPONSE') return 'format'
    if (code === 'AUTH' || code === 'INVALID_REQUEST' || code === 'INVALID_CREDENTIAL') return 'request'
    if (code === 'RATE_LIMIT') return 'rate-limit'
    if (code === 'SERVER') return 'server'
    // Some adapters surface HTTP status text without a specific code (or wrap
    // it in PI_AI_ERROR); read the wording so a 400/429/5xx still cools down.
    const text = typeof reason.failure?.message === 'string' ? reason.failure.message : ''
    if (/\b429\b|rate.?limit/i.test(text)) return 'rate-limit'
    if (/\b(?:400|413|422)\b|invalid.?request|payload too large|request body too large/i.test(text)) return 'request'
    if (/\b5\d\d\b/.test(text)) return 'server'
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
