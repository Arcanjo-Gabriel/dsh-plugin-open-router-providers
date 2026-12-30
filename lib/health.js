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
