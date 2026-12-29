/**
 * Pure token, cost and timing helpers. API-reported values and local estimates
 * are always returned in separate fields so callers can label them honestly.
 */

function nonNegative(value) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) && number >= 0 ? number : null
}

export function normalizeEndpoint(endpoint) {
  const pricing = endpoint?.pricing !== null && typeof endpoint?.pricing === 'object' ? endpoint.pricing : {}
  const prompt = nonNegative(pricing.prompt)
  const completion = nonNegative(pricing.completion)
  const cacheRead = nonNegative(pricing.input_cache_read)
  const cacheWrite = nonNegative(pricing.input_cache_write)
  const uptime = nonNegative(endpoint?.uptime_last_5m ?? endpoint?.uptime_last_30m)
  return {
    prompt,
    completion,
    cacheRead,
    cacheWrite,
    cacheFree: cacheRead === 0,
    quantization: typeof endpoint?.quantization === 'string' ? endpoint.quantization : null,
    status: Number.isFinite(endpoint?.status) ? endpoint.status : null,
    uptime,
    tag: typeof endpoint?.tag === 'string' ? endpoint.tag : undefined,
  }
}

export function actualCostUsd(rawUsage) {
  if (rawUsage === null || rawUsage === undefined || typeof rawUsage !== 'object') return null
  const reported = rawUsage.cost
  if (typeof reported !== 'number' || !Number.isFinite(reported) || reported < 0) return null
  if (rawUsage.is_byok === true) {
    const details = rawUsage.cost_details
    if (details === null || details === undefined || typeof details !== 'object') return null
    let upstream = nonNegative(details.upstream_inference_cost)
    if (upstream === null) {
      const input = nonNegative(details.upstream_inference_prompt_cost)
      const output = nonNegative(details.upstream_inference_completions_cost)
      if (input === null || output === null) return null
      upstream = input + output
    }
    return { usd: reported + upstream, source: 'usage.cost+byok' }
  }
  return { usd: reported, source: 'usage.cost' }
}

/** Local estimate from catalog prices (USD per token) and token counts. */
export function estimateCostUsd(tokens, pricing) {
  if (tokens === null || tokens === undefined || pricing === null || pricing === undefined) return null
  const prompt = nonNegative(pricing.prompt)
  const completion = nonNegative(pricing.completion)
  if (prompt === null || completion === null) return null
  const input = nonNegative(tokens.inputTokens) ?? 0
  const output = nonNegative(tokens.outputTokens) ?? 0
  const cacheReadTokens = nonNegative(tokens.cacheReadTokens) ?? 0
  const cacheWriteTokens = nonNegative(tokens.cacheWriteTokens) ?? 0
  const cacheReadPrice = nonNegative(pricing.cacheRead) ?? prompt
  const cacheWritePrice = nonNegative(pricing.cacheWrite) ?? prompt
  const usd = input * prompt
    + output * completion
    + cacheReadTokens * cacheReadPrice
    + cacheWriteTokens * cacheWritePrice
  if (!Number.isFinite(usd) || usd < 0) return null
  return {
    usd,
    source: 'catalog-estimate',
    breakdown: {
      inputUsd: input * prompt,
      outputUsd: output * completion,
      cacheReadUsd: cacheReadTokens * cacheReadPrice,
      cacheWriteUsd: cacheWriteTokens * cacheWritePrice,
    },
    cacheReadPriceAssumedInput: nonNegative(pricing.cacheRead) === null,
    cacheWritePriceAssumedInput: nonNegative(pricing.cacheWrite) === null,
    cacheWriteUnknown: nonNegative(pricing.cacheWrite) === null,
  }
}

/** Defensive parse of OpenRouter's raw usage object (prefer DSH usage when present). */
export function tokensFromRawUsage(rawUsage) {
  if (rawUsage === null || rawUsage === undefined || typeof rawUsage !== 'object') return null
  const promptTokens = nonNegative(rawUsage.prompt_tokens)
  if (promptTokens === null) return null
  const details = rawUsage.prompt_tokens_details !== null && typeof rawUsage.prompt_tokens_details === 'object'
    ? rawUsage.prompt_tokens_details : {}
  const cacheRead = nonNegative(details.cached_tokens)
    ?? nonNegative(rawUsage.prompt_cache_hit_tokens)
    ?? nonNegative(rawUsage.cached_tokens)
    ?? 0
  const cacheWrite = nonNegative(details.cache_write_tokens) ?? 0
  const input = Math.max(0, promptTokens - cacheRead - cacheWrite)
  const output = nonNegative(rawUsage.completion_tokens) ?? 0
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: input + output + cacheRead + cacheWrite,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    source: 'raw-usage',
  }
}

/** Canonical tokens from the DSH adapter chunk; DSH already separates cached input. */
export function tokensFromDshUsage(usage) {
  if (usage === null || usage === undefined || typeof usage !== 'object') return null
  const input = nonNegative(usage.inputTokens)
  if (input === null) return null
  const output = nonNegative(usage.outputTokens) ?? 0
  const cacheRead = nonNegative(usage.cacheReadTokens) ?? 0
  const cacheWrite = nonNegative(usage.cacheWriteTokens) ?? 0
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: nonNegative(usage.totalTokens) ?? input + output + cacheRead + cacheWrite,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    source: 'dsh-usage',
  }
}

export function cacheHitRatio(tokens) {
  if (tokens === null || tokens === undefined) return null
  const input = nonNegative(tokens.inputTokens) ?? 0
  const cacheRead = nonNegative(tokens.cacheReadTokens) ?? 0
  const cacheWrite = nonNegative(tokens.cacheWriteTokens) ?? 0
  const prompt = input + cacheRead + cacheWrite
  return prompt > 0 ? cacheRead / prompt : null
}

export function computeTokPerSec(tokens, startedAt, firstContentAt, endedAt) {
  const output = nonNegative(tokens?.outputTokens)
  if (output === null || output === 0) return null
  const start = firstContentAt !== null && firstContentAt !== undefined && firstContentAt > startedAt
    ? firstContentAt : startedAt
  const duration = (endedAt - start) / 1000
  if (!Number.isFinite(duration) || duration <= 0) return null
  return output / duration
}
