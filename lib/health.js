/**
 * Public provider-health metadata. Everything here is pure (no I/O): it
 * normalizes OpenRouter's public endpoint catalog and matches the configured
 * provider preferences to the endpoints that can serve them.
 *
 * The catalog is a metadata GET. It sends no prompt and creates no generation,
 * so it consumes no model tokens. It is also not a guarantee that a request
 * will succeed: uptime excludes rate-limited requests and is null when the
 * window has too little traffic.
 */

export const HEALTH_INTERVAL_MS = 15 * 60 * 1000
export const HEALTH_MANUAL_COOLDOWN_MS = 15 * 1000
export const HEALTH_HISTORY_LIMIT = 8
export const MAX_HEALTH_HISTORY_KEYS = 400
export const HEALTH_TREND_EPSILON = 0.05
export const PRICE_FIELDS = ['prompt', 'completion', 'cacheRead', 'cacheWrite']

function priceNumber(value) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return finiteOrNull(number)
}

/** Normalize the public catalog pricing object (USD per token) to numbers or null. */
export function parsePricing(pricing) {
  const source = pricing !== null && typeof pricing === 'object' ? pricing : {}
  return {
    prompt: priceNumber(source.prompt),
    completion: priceNumber(source.completion),
    cacheRead: priceNumber(source.input_cache_read),
    cacheWrite: priceNumber(source.input_cache_write),
    discount: priceNumber(source.discount),
  }
}

/** True when at least one price field is a finite number. */
export function hasPricing(pricing) {
  if (pricing === null || typeof pricing !== 'object') return false
  return PRICE_FIELDS.some((field) => finiteOrNull(pricing[field]) !== null)
}

/**
 * Keep the last known value of each price field. A missing field in a new
 * catalog response must not erase a known baseline, otherwise its return
 * would be reported as a spurious first observation.
 */
export function mergePricing(previous, next) {
  const result = { prompt: null, completion: null, cacheRead: null, cacheWrite: null, discount: null }
  for (const field of [...PRICE_FIELDS, 'discount']) {
    const nextValue = finiteOrNull(next?.[field])
    const previousValue = finiteOrNull(previous?.[field])
    result[field] = nextValue !== null ? nextValue : previousValue
  }
  return result
}

/** Changed price fields between two normalized pricing objects; missing values never alert. */
export function diffPricing(previous, current) {
  const changes = []
  if (previous === null || previous === undefined || current === null || current === undefined) return changes
  for (const field of PRICE_FIELDS) {
    const before = finiteOrNull(previous[field])
    const after = finiteOrNull(current[field])
    if (before === null || after === null || before === after) continue
    changes.push({ field, before, after })
  }
  return changes
}

/**
 * Worst-case summary of one configured provider when its slug expands to
 * several endpoints (for example `fireworks` -> `fireworks/*`). Uptime is the
 * lowest reported value and status is unavailable if any endpoint is known
 * to be unavailable. Missing values stay missing (`null`).
 */
export function aggregateHealthEndpoints(endpoints) {
  const list = Array.isArray(endpoints) ? endpoints.filter((entry) => entry !== null && typeof entry === 'object') : []
  const statuses = list.map((entry) => entry.status).filter((value) => typeof value === 'number' && Number.isFinite(value))
  let status = null
  const failing = statuses.find((value) => value !== 0)
  if (failing !== undefined) status = failing
  else if (list.length > 0 && statuses.length === list.length && statuses.every((value) => value === 0)) status = 0
  const minimum = (field) => {
    const values = list.map((entry) => entry[field])
    if (values.length === 0) return null
    // Worst case: an endpoint without data makes that aggregate unknown
    // instead of letting a reported sibling hide the gap.
    if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value))) return null
    return Math.min(...values)
  }
  return {
    status,
    uptime5m: minimum('uptime5m'),
    uptime30m: minimum('uptime30m'),
    uptime1d: minimum('uptime1d'),
    endpointCount: list.length,
  }
}

/** Compare the latest two samples of one 30-minute uptime series. */
export function trendOfUptime(series, field = 'uptime30m', epsilon = HEALTH_TREND_EPSILON) {
  if (!Array.isArray(series) || series.length < 2) return null
  const latest = series[series.length - 1]?.[field]
  const previous = series[series.length - 2]?.[field]
  if (typeof latest !== 'number' || !Number.isFinite(latest)
    || typeof previous !== 'number' || !Number.isFinite(previous)) return null
  const delta = latest - previous
  if (delta > epsilon) return 'up'
  if (delta < -epsilon) return 'down'
  return 'stable'
}

/**
 * Append one bounded history sample to an in-memory Map. The map keeps at
 * most `maxKeys` keys and each series keeps at most `limit` samples. History
 * is advisory only and never read by routing, breakers or recovery.
 */
export function recordHealthSample(history, key, sample, {
  limit = HEALTH_HISTORY_LIMIT,
  maxKeys = MAX_HEALTH_HISTORY_KEYS,
} = {}) {
  if (!(history instanceof Map)) return
  let series = history.get(key)
  if (series === undefined) {
    series = []
    while (history.size >= maxKeys) {
      const oldest = history.keys().next().value
      if (oldest === undefined) break
      history.delete(oldest)
    }
    history.set(key, series)
  } else {
    history.delete(key)
    history.set(key, series)
  }
  series.push(sample)
  if (series.length > limit) series.splice(0, series.length - limit)
}

/** Time left before another manual health check is allowed. */
export function manualCooldownRemainingMs(lastManualAt, now = Date.now(), cooldownMs = HEALTH_MANUAL_COOLDOWN_MS) {
  if (typeof lastManualAt !== 'number' || !Number.isFinite(lastManualAt) || lastManualAt <= 0) return 0
  return Math.max(0, cooldownMs - Math.max(0, now - lastManualAt))
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function providerNameOf(endpoint) {
  const raw = endpoint?.provider_name ?? endpoint?.name
  if (typeof raw !== 'string' || raw.trim().length === 0) return ''
  return raw.replace(/\s*\|\s*[^|]*$/, '').trim() || raw.trim()
}

/** Parse the `data.endpoints` of GET /models/{model}/endpoints into health rows. */
export function parseHealthEndpoints(payload) {
  const list = payload?.data?.endpoints
  if (!Array.isArray(list)) throw new Error('OpenRouter did not return endpoints for this model')
  const byTag = new Map()
  for (const endpoint of list) {
    if (endpoint === null || typeof endpoint !== 'object') continue
    const tag = typeof endpoint.tag === 'string' && endpoint.tag.trim().length > 0
      ? endpoint.tag.trim()
      : (typeof endpoint.provider_slug === 'string' && endpoint.provider_slug.trim().length > 0
        ? endpoint.provider_slug.trim()
        : undefined)
    if (tag === undefined || byTag.has(tag)) continue
    byTag.set(tag, {
      slug: tag,
      provider: providerNameOf(endpoint),
      status: finiteOrNull(endpoint.status),
      uptime5m: finiteOrNull(endpoint.uptime_last_5m),
      uptime30m: finiteOrNull(endpoint.uptime_last_30m),
      uptime1d: finiteOrNull(endpoint.uptime_last_1d),
      quantization: typeof endpoint.quantization === 'string' ? endpoint.quantization : null,
      pricing: parsePricing(endpoint.pricing),
    })
  }
  return [...byTag.values()].sort((left, right) => left.slug.localeCompare(right.slug))
}

/**
 * A configured preference can be a whole provider slug (`fireworks`) or one
 * exact endpoint (`fireworks/spot/flex`). The base slug covers that provider's
 * endpoints, so match the exact tag or a tag below `${slug}/`.
 */
export function matchConfiguredProviders(endpoints, configuredSlugs) {
  const available = Array.isArray(endpoints) ? endpoints : []
  const slugs = []
  for (const value of Array.isArray(configuredSlugs) ? configuredSlugs : []) {
    if (typeof value !== 'string') continue
    const slug = value.trim()
    if (slug.length > 0 && !slugs.includes(slug)) slugs.push(slug)
  }
  return slugs.map((slug) => ({
    slug,
    endpoints: available
      .filter((endpoint) => endpoint.slug === slug || endpoint.slug.startsWith(`${slug}/`))
      .sort((left, right) => left.slug.localeCompare(right.slug)),
  }))
}

/**
 * Start the periodic check. `run` is invoked immediately and then on the
 * interval; the timer is unref'd so it never keeps a host process alive after
 * shutdown. The returned stop function clears the interval. `tick` is exposed
 * for deterministic tests without waiting for the wall clock.
 */
export function startHealthScheduler({
  run,
  intervalMs = HEALTH_INTERVAL_MS,
  immediate = true,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
}) {
  if (typeof run !== 'function') throw new TypeError('run must be a function')
  let stopped = false
  const tick = () => {
    if (stopped) return
    try {
      const result = run()
      if (result !== null && typeof result === 'object' && typeof result.catch === 'function') {
        result.catch(() => {})
      }
    } catch {
      // A scheduled check must never throw into the host's timer loop.
    }
  }
  if (immediate) tick()
  const handle = setIntervalFn(tick, intervalMs)
  if (handle !== null && typeof handle === 'object' && typeof handle.unref === 'function') handle.unref()
  return {
    intervalMs,
    tick,
    stop() {
      if (stopped) return
      stopped = true
      clearIntervalFn(handle)
    },
  }
}
