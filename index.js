/**
 * OpenRouter upstream-provider routing, per configured model.
 *
 * The native pi-ai adapter already understands `compat.openRouterRouting`, but
 * DeepSeek Harness withholds that field from its own provider configuration.
 * This plugin derives internal pi-ai routes whose models carry the field, then
 * transparently reroutes matching OpenRouter requests through them. The user's
 * original provider route, model, attribution and credential reference stay as
 * configured in the Models page.
 *
 * The internal routes advertise no models (`listModels()` returns an empty
 * array), so they do not duplicate entries in the model selector.
 */
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import z from '@deepseek-ai/schemastery'
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  FALLBACK_SLUG,
  HIDDEN_PREFIX,
  LIMITS,
  createBreaker,
  estimatePromptTokens,
  failureKindFromFinish,
  hiddenRouteFor,
  isVisibleContentChunk,
  orderCandidates,
  parseHiddenRoute,
  preferCandidate,
  conversationFingerprint,
  readAdaptive,
  slowReason,
  ttftBudgetMs,
} from './lib/adaptive.js'
import {
  actualCostUsd,
  cacheHitRatio,
  computeTokPerSec,
  estimateCostUsd,
  normalizeEndpoint,
  tokensFromDshUsage,
  tokensFromRawUsage,
} from './lib/telemetry.js'
import { createJsonlLog } from './lib/log.js'
import {
  aggregateHealthEndpoints,
  diffPricing,
  HEALTH_INTERVAL_MS,
  HEALTH_MANUAL_COOLDOWN_MS,
  hasPricing,
  manualCooldownRemainingMs,
  matchConfiguredProviders,
  mergePricing,
  parseHealthEndpoints,
  recordHealthSample,
  startHealthScheduler,
  trendOfUptime,
} from './lib/health.js'

export const name = 'openrouter-routing'
export const inject = ['llm']

const STATE_PATH = '/api/openrouter-routing/state'
const PROVIDERS_PATH = '/api/openrouter-routing/providers'
const LANGUAGE_PATH = '/api/openrouter-routing/language'
const RECOVERY_PATH = '/api/openrouter-routing/recovery'
const HEALTH_PATH = '/api/openrouter-routing/health'
const LANGUAGES = ['auto', 'en', 'fr', 'pt']
const OPENROUTER_API = 'https://openrouter.ai/api/v1'
const PROVIDER_CACHE_MS = 10 * 60 * 1000
const MAX_BODY_BYTES = 256 * 1024
const MAX_OBSERVATIONS = 50
const MAX_TELEMETRY = 200
const MAX_SESSIONS = 50
const MAX_TURNS_PER_SESSION = 50
const MAX_HEALTH_PRICE_BASELINES = 400
const MAX_HEALTH_PRICE_CHANGES = 50
const CACHE_WARM_WINDOW_MS = 60 * 60 * 1000

// Per-attempt observation sink. pi-ai invokes the wrapped provider's
// onProviderStreamEvent/onResponse synchronously inside the stream call, so
// the async context of the next() pull is the correct attempt.
const attemptStorage = new AsyncLocalStorage()

function providerFromMetadata(metadata) {
  const available = Array.isArray(metadata?.endpoints?.available) ? metadata.endpoints.available : []
  const selected = available.find((entry) =>
    entry !== null && typeof entry === 'object' && entry.selected === true)
  const attempts = Array.isArray(metadata?.attempts)
    ? metadata.attempts.filter((entry) =>
      entry !== null && typeof entry === 'object' && typeof entry.provider === 'string')
    : []
  const succeeded = [...attempts].reverse().find((entry) => entry.status === 200)
  const provider = (typeof selected?.provider === 'string' && selected.provider.length > 0
    ? selected.provider
    : undefined)
    ?? (typeof succeeded?.provider === 'string' && succeeded.provider.length > 0
      ? succeeded.provider
      : undefined)
  return { selected, attempts, provider }
}

function headerValue(response, name) {
  const headers = response?.headers
  if (headers === null || headers === undefined) return undefined
  try {
    if (typeof headers.get === 'function') {
      const value = headers.get(name)
      return typeof value === 'string' && value.length > 0 ? value : undefined
    }
    if (typeof headers === 'object') {
      const lower = name.toLowerCase()
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() !== lower) continue
        const value = headers[key]
        return typeof value === 'string' && value.length > 0 ? value : undefined
      }
    }
  } catch {
    // Defensive: header access must never break a call.
  }
  return undefined
}

function emptyTotals() {
  return {
    attempts: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    actualUsd: 0,
    actualMissing: 0,
    estimatedUsd: 0,
    estimatedMissing: 0,
    lastAt: 0,
  }
}

function addTotals(totals, record) {
  totals.attempts += 1
  totals.inputTokens += record.tokens?.inputTokens ?? 0
  totals.outputTokens += record.tokens?.outputTokens ?? 0
  totals.cacheReadTokens += record.tokens?.cacheReadTokens ?? 0
  totals.cacheWriteTokens += record.tokens?.cacheWriteTokens ?? 0
  if (record.costActualUsd === null || record.costActualUsd === undefined) totals.actualMissing += 1
  else totals.actualUsd += record.costActualUsd
  if (record.costEstimateUsd === null || record.costEstimateUsd === undefined) totals.estimatedMissing += 1
  else totals.estimatedUsd += record.costEstimateUsd
  totals.lastAt = record.at
}

const adaptiveSchema = z.object({
  enabled: z.boolean().default(true),
  cache: z.boolean().default(true),
  grace: z.boolean().default(true),
  breaker: z.boolean().default(true),
  writeGuard: z.boolean().default(true),
  paidFallback: z.boolean().default(false),
  sticky: z.boolean().default(true),
})

const ruleSchema = z.object({
  route: z.string(),
  model: z.string().required(),
  mode: z.union(['only', 'order']).default('only'),
  providers: z.array(z.string()).default([]),
  allowFallbacks: z.boolean(),
})

export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  rules: z.array(ruleSchema).default([]).volatile(),
  adaptive: adaptiveSchema.default({
    enabled: true,
    cache: true,
    grace: true,
    breaker: true,
    writeGuard: true,
    paidFallback: false,
    sticky: true,
  }),
  sidebar: z.boolean().default(true).volatile(),
  log: z.boolean().default(false),
  healthCheck: z.boolean().default(true),
  language: z.union(['auto', 'en', 'fr', 'pt']).default('auto').volatile(),
})

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function normalizeLanguage(value) {
  return typeof value === 'string' && LANGUAGES.includes(value) ? value : 'auto'
}

/** Error carrying a stable diagnostic code (plus optional params) the client localizes. */
function codedError(code, message, params) {
  const error = new Error(message)
  error.code = code
  if (params !== undefined) error.params = params
  return error
}

function readField(value, fallback) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    const current = value.get()
    return current === undefined ? fallback : current
  }
  return value === undefined ? fallback : value
}

function uniqueStrings(values) {
  const seen = new Set()
  const result = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

/**
 * Validate and normalize a rules array. The form is strict and reports the
 * offending rule; a hand-edited profile is lenient so one bad rule cannot stop
 * the plugin or unrelated requests.
 */
function normalizeRules(input, strict = true) {
  if (input === undefined || input === null) return []
  if (!Array.isArray(input)) {
    if (strict) throw codedError('errorRulesNotArray', 'rules must be an array')
    return []
  }
  const rules = []
  for (let index = 0; index < input.length; index += 1) {
    const entry = input[index]
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      if (strict) throw codedError('errorRuleNotObject', `rule ${index + 1} must be an object`, { n: index + 1 })
      continue
    }
    const model = typeof entry.model === 'string' ? entry.model.trim() : ''
    if (model.length === 0) {
      if (strict) throw codedError('errorModelRequiredRule', `rule ${index + 1}: model is required`, { n: index + 1 })
      continue
    }
    const route = typeof entry.route === 'string' ? entry.route.trim() : ''
    const mode = entry.mode === 'order' ? 'order' : 'only'
    const providers = []
    for (const provider of uniqueStrings(Array.isArray(entry.providers) ? entry.providers : [])) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(provider)) {
        if (strict) throw codedError('errorInvalidProviderSlug', `rule ${index + 1}: provider "${provider}" is not a valid OpenRouter provider slug`, { n: index + 1, slug: provider })
        continue
      }
      providers.push(provider)
    }
    const rule = { model, mode, providers }
    if (route.length > 0) rule.route = route
    if (typeof entry.allowFallbacks === 'boolean') rule.allowFallbacks = entry.allowFallbacks
    rules.push(rule)
  }
  return rules
}

function readSettings(config) {
  const enabled = readField(config?.enabled, true) !== false
  const raw = readField(config?.rules, [])
  const adaptive = readAdaptive(readField(config?.adaptive, undefined))
  const sidebar = readField(config?.sidebar, true) !== false
  const log = readField(config?.log, false) === true
  const language = normalizeLanguage(readField(config?.language, 'auto'))
  const healthCheck = readField(config?.healthCheck, true) !== false
  return { enabled, rules: normalizeRules(raw, false), adaptive, sidebar, log, healthCheck, language }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function globMatches(pattern, value) {
  const source = pattern
    .split('*')
    .map(escapeRegExp)
    .join('.*')
  return new RegExp(`^${source}$`, 'i').test(value)
}

function routeMatches(pattern, route) {
  if (pattern === undefined || pattern.length === 0) return true
  if (pattern.includes('*')) return globMatches(pattern, route)
  return pattern.toLowerCase() === route.toLowerCase()
}

function modelMatches(pattern, modelId) {
  if (pattern.includes('*')) return globMatches(pattern, modelId)
  const lowerPattern = pattern.toLowerCase()
  const lowerModel = modelId.toLowerCase()
  return lowerModel === lowerPattern || lowerModel.startsWith(`${lowerPattern}/`)
}

function findRule(rules, route, modelId) {
  for (const rule of rules) {
    if (!routeMatches(rule.route, route)) continue
    if (!modelMatches(rule.model, modelId)) continue
    return rule
  }
  return undefined
}

/**
 * Translate one rule to the OpenRouter `provider` request field that pi-ai
 * sends. No providers means the rule opts this model out of rerouting.
 */
function routingFromRule(rule) {
  if (rule === undefined || rule.providers.length === 0) return undefined
  const providers = [...rule.providers]
  if (rule.mode === 'order') {
    return { order: providers, allow_fallbacks: rule.allowFallbacks !== false }
  }
  return { only: providers, allow_fallbacks: rule.allowFallbacks === true }
}

function isOpenRouterUrl(value) {
  if (typeof value !== 'string' || value.length === 0) return false
  try {
    const host = new URL(value).hostname.toLowerCase()
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai')
  } catch {
    return false
  }
}

function isOpenRouterModel(profile, model) {
  if (profile.provider === 'openrouter' || model.provider === 'openrouter') return true
  return isOpenRouterUrl(model.baseUrl) || isOpenRouterUrl(profile.baseURL)
}

/** The live pi-ai adapters other than our own. */
function listSources(llm, ownAdapter) {
  const registry = llm?.adapters
  if (!(registry instanceof Map)) return []
  const sources = []
  for (const registration of registry.values()) {
    const adapter = registration?.adapter
    if (adapter === undefined || adapter === ownAdapter) continue
    const config = adapter.config
    if (config === undefined || typeof config.profiles !== 'function' || config.auth === undefined) continue
    let profiles
    try {
      profiles = config.profiles()
    } catch {
      continue
    }
    if (!(profiles instanceof Map)) continue
    sources.push({ adapter, config, profiles })
  }
  return sources
}

/**
 * Build the internal provider map. Only models that match a rule are
 * materialized, each with its own cloned model descriptor carrying the
 * OpenRouter routing preference.
 *
 * `onProviderEvent` observes the raw OpenRouter stream chunks of every
 * rerouted request without changing what pi-ai forwards to the caller.
 */
function computeHiddenProfiles(ctx, config, ownAdapter, onProviderEvent) {
  const hidden = new Map()
  const settings = readSettings(config)
  if (!settings.enabled) return hidden

  for (const source of listSources(ctx.llm, ownAdapter)) {
    for (const [route, profile] of source.profiles) {
      const piProvider = profile?.piProvider
      if (piProvider === undefined || typeof piProvider.getModels !== 'function') continue
      let models
      try {
        models = piProvider.getModels()
      } catch {
        continue
      }
      if (!Array.isArray(models)) continue

      const selected = []
      for (const model of models) {
        if (model === null || typeof model !== 'object' || typeof model.id !== 'string') continue
        if (model.api !== 'openai-completions') continue
        if (!isOpenRouterModel(profile, model)) continue
        const rule = findRule(settings.rules, route, model.id)
        const routing = routingFromRule(rule)
        if (routing === undefined) continue
        selected.push({ model, routing, rule })
      }
      if (selected.length === 0) continue

      const baseProvider = piProvider
      const addHiddenRoute = (hiddenRoute, entries) => {
        const hiddenModels = entries.map(({ model, routing }) => ({
          ...model,
          provider: hiddenRoute,
          compat: { ...(model.compat ?? {}), openRouterRouting: routing },
        }))
        const nextProvider = {
          id: hiddenRoute,
          name: profile.displayName ?? route,
          ...(baseProvider.baseUrl === undefined ? {} : { baseUrl: baseProvider.baseUrl }),
          auth: baseProvider.auth,
          getModels: () => hiddenModels,
          stream: (model, context, options) => baseProvider.stream(model, context, observeOptions(onProviderEvent, model, options)),
          streamSimple: (model, context, options) => baseProvider.streamSimple(model, context, observeOptions(onProviderEvent, model, options)),
        }
        const keep = new Set(hiddenModels.map((model) => model.id))
        const configuredMaxTokens = new Map()
        for (const [id, cap] of profile.configuredMaxTokens ?? []) {
          if (keep.has(id)) configuredMaxTokens.set(id, cap)
        }
        const { catalogError: _inheritedCatalogError, ...rest } = profile
        hidden.set(hiddenRoute, {
          ...rest,
          provider: hiddenRoute,
          displayName: profile.displayName ?? route,
          piProvider: nextProvider,
          modelErrors: new Map(),
          configuredMaxTokens,
        })
      }

      // Static legacy route: keeps the historical only/order behaviour.
      addHiddenRoute(HIDDEN_PREFIX + route, selected)

      if (settings.adaptive.enabled) {
        // One strictly pinned route per configured provider slug, preserving
        // the user's list; the catalog is never used to reorder this list.
        for (const slug of uniqueStrings(selected.flatMap(({ rule }) => rule?.providers ?? []))) {
          const pinned = selected
            .filter(({ rule }) => rule?.providers?.includes(slug))
            .map(({ model }) => ({
              model,
              routing: { only: [slug], allow_fallbacks: false },
            }))
          if (pinned.length > 0) addHiddenRoute(hiddenRouteFor(route, slug), pinned)
        }
        // Registered even when paidFallback is off: the temporary
        // allow-fallback recovery uses the same ordered-with-fallback route.
        const fallback = selected
          .filter(({ rule }) => rule?.providers?.length > 0)
          .map(({ model, rule }) => ({
            model,
            routing: { order: [...rule.providers], allow_fallbacks: true },
          }))
        if (fallback.length > 0) addHiddenRoute(hiddenRouteFor(route, FALLBACK_SLUG), fallback)
      }
    }
  }
  return hidden
}

/**
 * Add a non-intrusive `onProviderStreamEvent` observer to one pi-ai call.
 * The caller's own observer, if any, keeps receiving every chunk unchanged.
 */
function observeOptions(onProviderEvent, model, options) {
  if (typeof onProviderEvent !== 'function' && typeof options?.onResponse !== 'function') return options
  const original = options?.onProviderStreamEvent
  const originalResponse = options?.onResponse
  return {
    ...(options ?? {}),
    onProviderStreamEvent: async (chunk, providerModel) => {
      try {
        onProviderEvent(model, chunk, 'chunk')
      } catch {
        // Observation must never break a model call.
      }
      if (typeof original === 'function') return original(chunk, providerModel)
      return undefined
    },
    onResponse: (response, providerModel) => {
      try {
        onProviderEvent(model, response, 'response')
      } catch {
        // Observation must never break a model call.
      }
      if (typeof originalResponse === 'function') return originalResponse(response, providerModel)
      return undefined
    },
  }
}

function sourceRoutes(ctx, ownAdapter) {
  const routes = []
  for (const source of listSources(ctx.llm, ownAdapter)) {
    for (const [route, profile] of source.profiles) {
      const piProvider = profile?.piProvider
      if (piProvider === undefined || typeof piProvider.getModels !== 'function') continue
      let models
      try {
        models = piProvider.getModels()
      } catch {
        continue
      }
      if (!Array.isArray(models)) continue
      const seen = new Set()
      const list = []
      for (const model of models) {
        if (model === null || typeof model !== 'object' || typeof model.id !== 'string') continue
        if (model.api !== 'openai-completions') continue
        if (!isOpenRouterModel(profile, model)) continue
        if (seen.has(model.id)) continue
        seen.add(model.id)
        list.push({ id: model.id, name: typeof model.name === 'string' ? model.name : model.id })
      }
      if (list.length === 0) continue
      routes.push({
        provider: route,
        displayName: profile.displayName ?? route,
        models: list.sort((left, right) => left.id.localeCompare(right.id)),
      })
    }
  }
  return routes.sort((left, right) => left.provider.localeCompare(right.provider))
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(codedError('errorTooLarge', 'request body is too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function parseModelParam(req) {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost')
    return url.searchParams.get('model') ?? ''
  } catch {
    return ''
  }
}

async function fetchOpenRouterJson(url, signal) {
  const response = await fetch(url, {
    method: 'GET',
    headers: { accept: 'application/json' },
    signal,
  })
  if (!response.ok) throw codedError('errorOpenRouterHttp', `OpenRouter answered HTTP ${response.status}`, { status: response.status })
  return response.json()
}

async function fetchProvidersForModel(model) {
  const segments = model.split('/').filter((segment) => segment.length > 0)
  if (segments.length < 2) throw codedError('errorModelShape', 'the model must look like author/model')
  const encodedModel = segments.map(encodeURIComponent).join('/')
  const signal = AbortSignal.timeout(20000)
  const [endpointsResponse, providersResponse] = await Promise.all([
    fetchOpenRouterJson(`${OPENROUTER_API}/models/${encodedModel}/endpoints`, signal),
    fetchOpenRouterJson(`${OPENROUTER_API}/providers`, signal),
  ])
  const endpoints = endpointsResponse?.data?.endpoints
  const providerList = providersResponse?.data
  if (!Array.isArray(endpoints)) throw codedError('errorNoEndpoints', 'OpenRouter did not return endpoints for this model')
  if (!Array.isArray(providerList)) throw codedError('errorNoProviderCatalog', 'OpenRouter did not return a provider catalog')
  const byName = new Map()
  for (const provider of providerList) {
    if (provider !== null && typeof provider === 'object'
      && typeof provider.name === 'string' && typeof provider.slug === 'string') {
      byName.set(provider.name, provider.slug)
    }
  }
  // Each endpoint carries a `tag`: its exact provider routing slug. It has the
  // shape provider[/variant][/region][/tier] (for example "fireworks",
  // "fireworks/spot" or "fireworks/spot/flex"). Keep every distinct tag rather
  // than collapsing them to the base provider slug, so a service-tier or
  // region-specific endpoint can be selected by name.
  const seen = new Map()
  for (const endpoint of endpoints) {
    if (endpoint === null || typeof endpoint !== 'object') continue
    const rawName = endpoint.provider_name ?? endpoint.name
    if (typeof rawName !== 'string' || rawName.length === 0) continue
    const providerName = rawName.replace(/\s*\|\s*[^|]*$/, '').trim() || rawName
    const baseSlug = byName.get(providerName)
      ?? (typeof endpoint.provider_slug === 'string' && endpoint.provider_slug.length > 0
        ? endpoint.provider_slug
        : undefined)
    const tag = typeof endpoint.tag === 'string' && endpoint.tag.trim().length > 0
      ? endpoint.tag.trim()
      : baseSlug
    if (tag === undefined) continue
    if (seen.has(tag)) continue
    let suffix = ''
    if (baseSlug !== undefined && tag !== baseSlug) {
      suffix = tag.startsWith(`${baseSlug}/`) ? tag.slice(baseSlug.length + 1) : tag
    }
    const name = suffix.length > 0 ? `${providerName} — ${suffix}` : providerName
    seen.set(tag, {
      slug: tag,
      name,
      provider: providerName,
      ...(baseSlug === undefined ? {} : { baseSlug }),
      ...(endpoint.pricing !== null && typeof endpoint.pricing === 'object' ? { pricing: endpoint.pricing } : {}),
      ...(typeof endpoint.quantization === 'string' ? { quantization: endpoint.quantization } : {}),
      ...(typeof endpoint.service_tier === 'string' ? { serviceTier: endpoint.service_tier } : {}),
      ...(Number.isFinite(endpoint.uptime_last_5m) ? { uptimeLast5m: endpoint.uptime_last_5m } : {}),
      ...(Number.isFinite(endpoint.uptime_last_30m) ? { uptimeLast30m: endpoint.uptime_last_30m } : {}),
      ...(Number.isFinite(endpoint.status) ? { status: endpoint.status } : {}),
    })
  }
  return [...seen.values()].sort((left, right) =>
    left.name.localeCompare(right.name) || left.slug.localeCompare(right.slug))
}

/** Public metadata only: one GET per concrete model, no prompt or generation. */
async function fetchHealthForModels(entries, signal) {
  const results = new Map()
  for (const { model, url } of entries) {
    try {
      const payload = await fetchOpenRouterJson(url, signal)
      results.set(model, { endpoints: parseHealthEndpoints(payload), error: null })
    } catch (error) {
      results.set(model, { endpoints: null, error: messageOf(error) })
    }
  }
  return results
}

/**
 * Mount the host half. A missing webServer or configEditor keeps the routing
 * itself working; only the configuration page's save/load endpoints need them.
 */
export function apply(ctx, config) {
  let ownAdapter
  let hiddenHandle
  let hiddenKey = ''
  let updatingRoutes = false
  const providerCache = new Map()
  const catalogInflight = new Map()
  const observations = new Map()
  const breaker = createBreaker()
  const jsonl = createJsonlLog({ logger: ctx.logger })
  if (readSettings(config).log) jsonl.prune()
  // Manual recovery, scoped by originating OpenRouter route + model. Nothing
  // here changes the configured rule or is persisted into the profile.
  const recoveryOffers = new Map()
  const timedRecovery = new Map()
  const recoveryKeyFor = (route, modelId) => `${route}\u0000${modelId}`
  let lastPolicyKey = ''
  // Last provider that served a request successfully, per route/model. When
  // the configured list starts with providers that keep failing, the walk
  // starts from this healthy provider instead of the top of the list.
  const stickyProvider = new Map()
  const stickyKeyFor = (provider, modelId) => `${provider}\u0000${modelId}`
  // Write-guard warnings are deduplicated per session/slug so repeated
  // fallbacks through the same cold provider do not flood the panel.
  const writeGuardWarned = new Map()
  // Warm-cache heuristic keyed by route/model/slug/prefix fingerprint.
  const cacheState = new Map()
  // Per-session telemetry, bounded in memory.
  const sessions = new Map()
  const MAX_CACHE_STATE = 500
  const MAX_REQUESTS_PER_SESSION = 200
  // Provider health is public metadata, kept per configured model. It is
  // reported only: it never feeds routing, breakers or recovery decisions.
  const healthState = { checkedAt: null, startedAt: null, nextCheckAt: null, checking: false, error: null, models: [] }
  // Short, bounded, in-memory history for the UI trend. It is read only by
  // healthSnapshot (reporting) and never by routing, breakers or recovery.
  const healthHistory = new Map()
  // Last normalized public price baseline per route/model/endpoint, plus the
  // latest detected change for the UI. Reporting only: never routing input.
  const healthPriceBaselines = new Map()
  const healthPriceChanges = new Map()
  let healthLastManualAt = 0
  const healthTimers = new Set()
  let healthAbort
  let healthScheduler
  let healthGeneration = 0
  let healthStarted = false
  let healthLastPolicyKey = ''
  let healthInflight = null

  const catalogFor = (model) => providerCache.get(model)
  const healthHistoryKeyFor = (route, model, kind, slug) => `${route}\u0000${model}\u0000${kind}:${slug}`
  const healthPriceKeyFor = (route, model, slug) => `${route}\u0000${model}\u0000price:${slug}`

  const ensureCatalog = (model) => {
    if (typeof model !== 'string' || !model.includes('/') || model.includes('*')) return Promise.resolve(undefined)
    const cached = providerCache.get(model)
    if (cached !== undefined && Date.now() - cached.at < PROVIDER_CACHE_MS) return Promise.resolve(cached)
    const inflight = catalogInflight.get(model)
    if (inflight !== undefined) return inflight
    const promise = fetchProvidersForModel(model).then((providers) => {
      if (providerCache.size >= 50) {
        const oldest = providerCache.keys().next().value
        if (oldest !== undefined) providerCache.delete(oldest)
      }
      const entry = { at: Date.now(), providers }
      providerCache.set(model, entry)
      return entry
    }).catch(() => cached).finally(() => { catalogInflight.delete(model) })
    catalogInflight.set(model, promise)
    return promise
  }

  /** Concrete configured OpenRouter models from the rules (wildcards cannot be queried). */
  const healthTargets = () => {
    const settings = readSettings(config)
    const targetsByKey = new Map()
    const addTarget = (route, model) => {
      const key = `${route}\u0000${model}`
      if (targetsByKey.has(key)) return
      const applied = route === '*'
        ? findRule(settings.rules, '', model)
        : findRule(settings.rules, route, model)
      targetsByKey.set(key, { route, model, providers: applied?.providers ?? [] })
    }
    for (const rule of settings.rules) {
      if (typeof rule.model !== 'string' || rule.model.length === 0
        || !rule.model.includes('/') || rule.model.includes('*') || rule.model.includes('?')) continue
      const route = typeof rule.route === 'string' && rule.route.length > 0 ? rule.route : '*'
      addTarget(route, rule.model)
    }
    // Wildcard/prefix rules cannot be queried literally. Resolve them against
    // the concrete OpenRouter models configured on each source route, so the
    // health state remains keyed by the real route+model and uses the rule
    // that actually applies there.
    for (const source of sourceRoutes(ctx, ownAdapter)) {
      for (const model of source.models) {
        const applied = findRule(settings.rules, source.provider, model.id)
        if (applied === undefined || applied.providers.length === 0) continue
        addTarget(source.provider, model.id)
      }
    }
    // A route-agnostic rule is represented by concrete route/model entries
    // when those routes are known; keep the wildcard entry only when nothing
    // concrete exists (for example in a profile with no adapters yet).
    const concreteModels = new Set()
    for (const target of targetsByKey.values()) {
      if (target.route !== '*') concreteModels.add(target.model)
    }
    for (const [key, target] of targetsByKey) {
      if (target.route === '*' && concreteModels.has(target.model)) targetsByKey.delete(key)
    }
    const targets = [...targetsByKey.values()]
      .sort((left, right) => left.route.localeCompare(right.route) || left.model.localeCompare(right.model))
    const uniqueModels = [...new Set(targets.map((target) => target.model))].sort()
    return {
      settings,
      targets,
      entries: uniqueModels.map((model) => ({
        model,
        url: `${OPENROUTER_API}/models/${model.split('/').map(encodeURIComponent).join('/')}/endpoints`,
      })),
    }
  }
  const healthSnapshot = (now = Date.now()) => {
    const settings = readSettings(config)
    const active = settings.enabled && settings.healthCheck
    // The sidebar flag hides the only consumer of health snapshots. In that
    // state the manual endpoint and the scheduler stay off (no network use),
    // but the snapshot still describes the configured healthCheck flag.
    const background = active && settings.sidebar
    const cooldownRemainingMs = manualCooldownRemainingMs(healthLastManualAt, now, HEALTH_MANUAL_COOLDOWN_MS)
    return {
      enabled: active,
      background,
      sidebar: settings.sidebar,
      intervalMs: HEALTH_INTERVAL_MS,
      checking: healthState.checking,
      checkedAt: healthState.checkedAt,
      nextCheckAt: healthState.nextCheckAt,
      error: healthState.error,
      interval: HEALTH_INTERVAL_MS,
      cooldownMs: HEALTH_MANUAL_COOLDOWN_MS,
      cooldownRemainingMs,
      cooldownUntil: cooldownRemainingMs > 0 ? healthLastManualAt + HEALTH_MANUAL_COOLDOWN_MS : null,
      priceChanges: [...healthPriceChanges.values()].sort((left, right) => right.at - left.at),
      models: healthState.models.map((entry) => {
        const route = entry.route ?? '*'
        return {
          ...entry,
          providers: entry.providers.map((provider) => {
            const health = provider.endpoints.length === 0
              ? 'not_listed'
              : (provider.endpoints.every((endpoint) => endpoint.uptime5m === null && endpoint.uptime30m === null && endpoint.uptime1d === null)
                ? 'insufficient_data'
                : 'reported')
            const providerSeries = healthHistory.get(healthHistoryKeyFor(route, entry.model, 'provider', provider.slug)) ?? []
            return {
              slug: provider.slug,
              endpoints: provider.endpoints.map((endpoint) => ({
                ...endpoint,
                trend: trendOfUptime(healthHistory.get(healthHistoryKeyFor(route, entry.model, 'endpoint', endpoint.slug)) ?? [], 'uptime30m'),
              })),
              health,
              summary: {
                ...aggregateHealthEndpoints(provider.endpoints),
                health,
                trend: trendOfUptime(providerSeries, 'uptime30m'),
                samples: providerSeries.length,
              },
            }
          }),
        }
      }),
      now,
    }
  }

  const runHealthCheck = async () => {
    const { settings, targets, entries } = healthTargets()
    // sidebar:false means nothing shows the result: no scheduled poll and no
    // manual fetch. Only the state route remains, reporting the current data.
    if (!settings.enabled || !settings.healthCheck || !settings.sidebar || entries.length === 0) {
      return healthSnapshot()
    }
    if (healthState.checking && healthInflight !== null) return healthInflight
    healthState.checking = true
    const generation = healthGeneration
    const controller = new AbortController()
    healthAbort = controller
    const startedAt = Date.now()
    healthState.checkedAt = null
    healthState.error = null
    healthState.nextCheckAt = settings.sidebar ? startedAt + HEALTH_INTERVAL_MS : null
    const timer = setTimeout(() => controller.abort(), 30000)
    if (typeof timer.unref === 'function') timer.unref()
    healthTimers.add(timer)
    let inflight
    inflight = (async () => {
      try {
        const results = await fetchHealthForModels(entries, controller.signal)
        if (generation !== healthGeneration) return healthSnapshot()
        const checkedAt = Date.now()
        const models = targets.map((target) => {
          const result = results.get(target.model) ?? { endpoints: null, error: 'no result' }
          const providers = matchConfiguredProviders(result.endpoints ?? [], target.providers)
          if (result.error === null && Array.isArray(result.endpoints)) {
            const seenEndpoints = new Set()
            for (const provider of providers) {
              recordHealthSample(
                healthHistory,
                healthHistoryKeyFor(target.route, target.model, 'provider', provider.slug),
                { at: checkedAt, ...aggregateHealthEndpoints(provider.endpoints) },
              )
              for (const endpoint of provider.endpoints) {
                if (seenEndpoints.has(endpoint.slug)) continue
                seenEndpoints.add(endpoint.slug)
                if (hasPricing(endpoint.pricing)) {
                  const priceKey = healthPriceKeyFor(target.route, target.model, endpoint.slug)
                  const previous = healthPriceBaselines.get(priceKey)
                  const merged = mergePricing(previous, endpoint.pricing)
                  const changes = diffPricing(previous, endpoint.pricing)
                  while (healthPriceBaselines.size >= MAX_HEALTH_PRICE_BASELINES && !healthPriceBaselines.has(priceKey)) {
                    const oldest = healthPriceBaselines.keys().next().value
                    if (oldest === undefined) break
                    healthPriceBaselines.delete(oldest)
                  }
                  if (previous !== undefined && changes.length > 0) {
                    while (healthPriceChanges.size >= MAX_HEALTH_PRICE_CHANGES && !healthPriceChanges.has(priceKey)) {
                      const oldest = healthPriceChanges.keys().next().value
                      if (oldest === undefined) break
                      healthPriceChanges.delete(oldest)
                    }
                    healthPriceChanges.set(priceKey, {
                      route: target.route,
                      model: target.model,
                      slug: endpoint.slug,
                      provider: endpoint.provider,
                      at: checkedAt,
                      changes,
                      pricing: merged,
                    })
                  }
                  healthPriceBaselines.set(priceKey, merged)
                }
                recordHealthSample(
                  healthHistory,
                  healthHistoryKeyFor(target.route, target.model, 'endpoint', endpoint.slug),
                  {
                    at: checkedAt,
                    status: endpoint.status,
                    uptime5m: endpoint.uptime5m,
                    uptime30m: endpoint.uptime30m,
                    uptime1d: endpoint.uptime1d,
                  },
                )
              }
            }
          }
          return { route: target.route, model: target.model, providers, error: result.error }
        })
        healthState.error = models.every((entry) => entry.error !== null) ? (models[0]?.error ?? null) : null
        healthState.checkedAt = checkedAt
        healthState.models = models
      } catch (error) {
        if (generation === healthGeneration) {
          healthState.error = messageOf(error)
          healthState.checkedAt = Date.now()
        }
      } finally {
        clearTimeout(timer)
        healthTimers.delete(timer)
        if (healthAbort === controller) healthAbort = undefined
        if (generation === healthGeneration) {
          healthState.checking = false
          healthState.nextCheckAt = readSettings(config).sidebar ? Date.now() + HEALTH_INTERVAL_MS : null
          if (healthInflight === inflight) healthInflight = null
        }
      }
      return healthSnapshot()
    })()
    healthInflight = inflight
    return inflight
  }

  const sessionKey = (sessionId) => (typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : '__anonymous__')

  const getSession = (sessionId) => {
    const key = sessionKey(sessionId)
    let state = sessions.get(key)
    if (state === undefined) {
      state = {
        id: key,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        session: emptyTotals(),
        turn: emptyTotals(),
        previousTurn: null,
        last: null,
        requests: [],
        warnings: [],
      }
      sessions.set(key, state)
      while (sessions.size > MAX_SESSIONS) {
        const oldest = sessions.keys().next().value
        if (oldest === undefined) break
        sessions.delete(oldest)
      }
    }
    return state
  }

  const addWarning = (sessionId, warning) => {
    const state = getSession(sessionId)
    const entry = { at: Date.now(), ...warning }
    state.warnings.unshift(entry)
    if (state.warnings.length > 20) state.warnings.length = 20
    state.updatedAt = entry.at
    return entry
  }

  const policyKeyOf = (settings) => JSON.stringify({
    enabled: settings.enabled,
    rules: settings.rules,
    // Only policy fields that affect routing; a language or sidebar change
    // must not drop the healthy memory.
    adaptive: settings.adaptive,
  })

  const syncPolicy = (settings) => {
    const policyKey = policyKeyOf(settings)
    if (policyKey === lastPolicyKey) return
    lastPolicyKey = policyKey
    // Editing the rule or the adaptive policy is an explicit reset: clear
    // breaker cooldowns/streaks, sticky memory and manual recovery choices.
    breaker.reset()
    stickyProvider.clear()
    writeGuardWarned.clear()
    recoveryOffers.clear()
    timedRecovery.clear()
  }

  const clearRecoveryOffer = (route, modelId) => {
    recoveryOffers.delete(recoveryKeyFor(route, modelId))
  }
  const clearHealthHistory = () => {
    healthHistory.clear()
    healthLastManualAt = 0
  }
  const clearHealthPrices = () => {
    healthPriceBaselines.clear()
    healthPriceChanges.clear()
  }

  const offerRecovery = (sessionId, { route, modelId, reason, tried, order, attempted, maxAttempts, lastError }) => {
    const key = recoveryKeyFor(route, modelId)
    const attemptedList = Array.isArray(tried) ? [...tried] : []
    const orderedList = Array.isArray(order) ? [...order] : attemptedList
    recoveryOffers.set(key, {
      route,
      model: modelId,
      reason: String(reason || 'all configured providers failed').slice(0, 300),
      tried: attemptedList,
      order: orderedList,
      attempted: Number.isFinite(attempted) ? attempted : 0,
      maxAttempts: Number.isFinite(maxAttempts) ? maxAttempts : 0,
      lastError: String(lastError || '').slice(0, 600),
      at: Date.now(),
    })
    if (sessionId !== undefined) {
      addWarning(sessionId, {
        kind: 'recovery-offer',
        route,
        model: modelId,
        tried: attemptedList,
        order: orderedList,
        attempted,
        lastError: String(lastError || '').slice(0, 600),
        reason: String(reason || 'all configured providers failed').slice(0, 300),
        message: `No configured provider for ${modelId} succeeded. Choose retry, direct OpenRouter or temporary fallback in the recovery notice.`,
      })
    }
  }

  const recoverySnapshot = (now = Date.now()) => {
    for (const [key, entry] of timedRecovery) {
      if (entry.until <= now) timedRecovery.delete(key)
    }
    const recoveries = [...timedRecovery.values()]
      .sort((a, b) => a.until - b.until)
      .map((entry) => ({ ...entry, remainingMs: Math.max(0, entry.until - now) }))
    const offers = [...recoveryOffers.values()].sort((a, b) => b.at - a.at)
    return {
      offers,
      overrides: recoveries,
      pending: offers.length,
    }
  }

  const applyRecoveryAction = (input) => {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw codedError('errorRecoveryInvalid', 'invalid recovery payload')
    }
    const route = typeof input.route === 'string' ? input.route.trim() : ''
    const modelId = typeof input.model === 'string' ? input.model.trim() : ''
    const action = typeof input.action === 'string' ? input.action : ''
    if (route.length === 0 || route.length > 200 || modelId.length === 0 || modelId.length > 300) {
      throw codedError('errorRecoveryInvalid', 'invalid recovery target')
    }
    if (!['retry-first', 'direct', 'allow-fallback', 'clear'].includes(action)) {
      throw codedError('errorRecoveryInvalid', 'invalid recovery action')
    }
    syncPolicy(readSettings(config))
    const key = recoveryKeyFor(route, modelId)
    if (!recoveryOffers.has(key) && !timedRecovery.has(key)) {
      throw codedError('errorRecoveryUnknown', 'no recovery choice is pending for this model')
    }
    const now = Date.now()
    const timed = action === 'direct' || action === 'allow-fallback'
    let durationMs = LIMITS.defaultRecoveryMs
    if (timed) {
      if (input.durationMs !== undefined) {
        if (!Number.isFinite(input.durationMs) || !LIMITS.recoveryDurationsMs.includes(input.durationMs)) {
          throw codedError('errorRecoveryDuration', 'invalid recovery duration')
        }
        durationMs = input.durationMs
      }
      recoveryOffers.delete(key)
      timedRecovery.set(key, {
        route,
        model: modelId,
        mode: action,
        startedAt: now,
        until: now + durationMs,
        durationMs,
      })
    } else if (action === 'retry-first') {
      recoveryOffers.delete(key)
      timedRecovery.delete(key)
      stickyProvider.delete(key)
      breaker.resetPrefix(`${route}\u0000${modelId}\u0000`)
    } else {
      timedRecovery.delete(key)
    }
    return recoverySnapshot(now)
  }

  /** Read upstream provider, router metadata, headers and usage from raw OpenRouter payloads. */
  const observeProvider = (model, payload, kind) => {
    if (payload === null || typeof payload !== 'object') return
    const parsed = parseHiddenRoute(typeof model?.provider === 'string' ? model.provider : '')
    if (parsed === undefined) return
    const route = parsed.route
    const modelId = typeof model?.id === 'string' ? model.id : ''
    if (modelId.length === 0) return
    const active = attemptStorage.getStore()

    if (kind === 'response') {
      if (active !== undefined) {
        const generationId = headerValue(payload, 'x-generation-id')
        if (generationId !== undefined) active.generationId = generationId
        if (Number.isFinite(payload.status)) active.httpStatus = payload.status
      }
      return
    }

    const metadata = payload.openrouter_metadata !== null && typeof payload.openrouter_metadata === 'object'
      ? payload.openrouter_metadata : undefined
    if (active !== undefined) {
      if (metadata !== undefined) active.metadata = metadata
      if (payload.usage !== null && typeof payload.usage === 'object') active.rawUsage = payload.usage
      if (active.generationId === undefined && typeof payload.id === 'string' && payload.id.length > 0) {
        active.generationId = payload.id
      }
      const { provider: metaProvider } = providerFromMetadata(metadata)
      if (metaProvider !== undefined) active.provider = metaProvider
      else if (typeof payload.provider === 'string' && payload.provider.length > 0) active.provider = payload.provider
    }

    const { selected, attempts, provider: metadataProvider } = providerFromMetadata(metadata)
    const chunkProvider = typeof payload.provider === 'string' && payload.provider.length > 0 ? payload.provider : undefined
    const provider = metadataProvider ?? chunkProvider
    if (provider === undefined && metadata === undefined) return

    const key = `${route}\u0000${modelId}`
    const previous = observations.get(key) ?? { route, model: modelId }
    const next = { ...previous }
    if (provider !== undefined) next.provider = provider
    if (typeof selected?.model === 'string' && selected.model.length > 0) next.providerModel = selected.model
    if (metadata !== undefined) {
      if (Number.isFinite(metadata.attempt)) next.attempt = metadata.attempt
      if (typeof metadata.summary === 'string' && metadata.summary.length > 0) next.summary = metadata.summary
      if (typeof metadata.region === 'string' && metadata.region.length > 0) next.region = metadata.region
      if (typeof metadata.strategy === 'string' && metadata.strategy.length > 0) next.strategy = metadata.strategy
      if (typeof metadata.is_byok === 'boolean') next.isByok = metadata.is_byok
      if (attempts.length > 0) {
        next.attemptCount = attempts.length
        next.attempts = attempts.slice(-10).map((entry) => ({
          provider: entry.provider,
          model: typeof entry.model === 'string' ? entry.model : '',
          status: Number.isFinite(entry.status) ? entry.status : undefined,
        }))
      }
    }
    const routing = model?.compat?.openRouterRouting
    if (routing !== null && typeof routing === 'object') next.preference = routing
    if (metadataProvider !== undefined) next.source = 'metadata'
    else if (chunkProvider !== undefined) next.source = 'chunk'
    else if (next.source === undefined) next.source = 'metadata'
    if (parsed.slug !== undefined) next.endpointSlug = parsed.slug
    next.observedAt = Date.now()

    observations.delete(key)
    observations.set(key, next)
    while (observations.size > MAX_OBSERVATIONS) {
      const oldest = observations.keys().next().value
      if (oldest === undefined) break
      observations.delete(oldest)
    }
  }

  const sources = () => listSources(ctx.llm, ownAdapter)
  const compute = () => computeHiddenProfiles(ctx, config, ownAdapter, observeProvider)

  const sourceFor = (hiddenRoute) => {
    const parsed = parseHiddenRoute(typeof hiddenRoute === 'string' ? hiddenRoute : '')
    if (parsed === undefined) return undefined
    const original = parsed.route
    const all = sources()
    return all.find((source) => source.profiles.has(original)) ?? all[0]
  }

  const makeAdapter = () => {
    if (ownAdapter !== undefined) return ownAdapter
    const first = sources()[0]
    if (first === undefined) return undefined
    const adapter = new PiAiAdapter({
      profiles: compute,
      resolveApiKey: (provider, profile) => {
        const source = sourceFor(provider) ?? first
        return source.config.resolveApiKey(provider, profile)
      },
      auth: first.config.auth,
      prepareHeaders: (request, headers) => {
        const source = sourceFor(request.provider) ?? first
        const prepared = typeof source.config.prepareHeaders === 'function'
          ? source.config.prepareHeaders(request, headers)
          : headers
        // Ask OpenRouter for its router metadata so the final stream chunk reports
        // which upstream endpoint actually served the request.
        if (isOpenRouterUrl(request.baseURL) && typeof prepared?.set === 'function') {
          prepared.set('X-OpenRouter-Metadata', 'enabled')
        }
        return prepared
      },
      resolveAttachments: () => {
        const source = sources()[0] ?? first
        return typeof source.config.resolveAttachments === 'function'
          ? source.config.resolveAttachments()
          : ctx.get('attachments')
      },
      resolveImageAccess: (attachments, ref) => {
        const source = sources()[0] ?? first
        return typeof source.config.resolveImageAccess === 'function'
          ? source.config.resolveImageAccess(attachments, ref)
          : undefined
      },
    })
    // Internal routes must not show up as duplicate providers/models in pickers.
    adapter.listModels = () => Promise.resolve([])
    ownAdapter = adapter
    return ownAdapter
  }

  const disposeHiddenRoutes = () => {
    if (hiddenHandle === undefined) return
    const stop = hiddenHandle
    hiddenHandle = undefined
    hiddenKey = ''
    stop()
  }

  const updateRoutes = () => {
    // registerAdapter() emits llm/adapters-updated synchronously. Ignore that
    // reentrant notification while this update is still committing.
    if (updatingRoutes) return
    updatingRoutes = true
    try {
      let hidden
      try {
        hidden = compute()
      } catch (error) {
        ctx.logger?.warn?.(`openrouter-routing: could not resolve internal routes: ${messageOf(error)}`)
        return
      }
      const routes = [...hidden.keys()]
      if (routes.length === 0) {
        disposeHiddenRoutes()
        return
      }
      const adapter = makeAdapter()
      if (adapter === undefined) {
        disposeHiddenRoutes()
        return
      }
      const key = routes.join('\n')
      if (hiddenHandle !== undefined && hiddenKey === key) return
      disposeHiddenRoutes()
      try {
        hiddenHandle = ctx.effect(
          () => ctx.llm.registerAdapter(routes, adapter),
          'openrouter-routing: internal adapter routes',
        )
        hiddenKey = key
      } catch (error) {
        hiddenHandle = undefined
        hiddenKey = ''
        ctx.logger?.warn?.(`openrouter-routing: could not register internal routes: ${messageOf(error)}`)
      }
    } finally {
      updatingRoutes = false
    }
  }

  // A rule change is a volatile update, so re-evaluate routes when the next
  // request arrives, and whenever the provider topology changes.
  ctx.on('llm/adapters-updated', () => {
    updateRoutes()
  })

  const recordAttempt = (settings, info, attempt, outcome, extra = {}) => {
    const now = Date.now()
    const tokens = tokensFromDshUsage(attempt.dshUsage) ?? tokensFromRawUsage(attempt.rawUsage)
    const ttftMs = attempt.firstContentAt !== null && attempt.firstContentAt !== undefined
      ? attempt.firstContentAt - attempt.startedAt : null
    const latencyMs = (attempt.endedAt ?? now) - attempt.startedAt
    const tokPerSec = computeTokPerSec(tokens, attempt.startedAt, attempt.firstContentAt, attempt.endedAt ?? now)
    const actual = actualCostUsd(attempt.rawUsage)
    let estimated = null
    const catalog = catalogFor(info.model)
    if (catalog !== undefined && tokens !== null && info.kind !== 'paid-fallback' && info.kind !== 'temporary-fallback') {
      const entry = Array.isArray(catalog.providers)
        ? catalog.providers.find((provider) => provider !== null && provider.slug === info.slug)
        : undefined
      if (entry !== undefined) {
        const endpoint = normalizeEndpoint(entry)
        estimated = estimateCostUsd(tokens, {
          prompt: endpoint.prompt,
          completion: endpoint.completion,
          cacheRead: endpoint.cacheRead,
          cacheWrite: endpoint.cacheWrite,
        })
      }
    }
    const metadata = attempt.metadata !== null && typeof attempt.metadata === 'object' ? attempt.metadata : null
    const metaAttempts = Array.isArray(metadata?.attempts) ? metadata.attempts : []
    const openrouterFallback = (Number.isFinite(metadata?.attempt) && metadata.attempt > 1)
      || metaAttempts.some((entry) => entry !== null && typeof entry === 'object' && entry.status !== 200)
    const record = {
      at: now,
      sessionId: typeof info.sessionId === 'string' ? info.sessionId : null,
      route: info.route,
      model: info.model,
      requestedProvider: info.kind === 'paid-fallback' || info.kind === 'temporary-fallback' ? 'openrouter-fallback' : info.slug,
      attemptProvider: info.slug,
      effectiveProvider: attempt.provider ?? null,
      effectiveProviderSource: attempt.provider !== undefined ? 'api' : 'missing',
      kind: info.kind,
      attemptIndex: info.attemptIndex,
      fallback: info.attemptIndex > 0 || info.kind === 'paid-fallback' || info.kind === 'temporary-fallback' || openrouterFallback,
      fallbackReason: info.fallbackReason ?? null,
      status: outcome,
      finishKind: extra.finishKind ?? attempt.finishKind ?? null,
      error: extra.error ?? attempt.error ?? null,
      tokens,
      cacheHitRatio: cacheHitRatio(tokens),
      cacheWarm: info.cacheWarm === true,
      ttftMs,
      tokPerSec,
      latencyMs,
      costActualUsd: actual === null ? null : actual.usd,
      costActualSource: actual === null ? null : actual.source,
      costEstimateUsd: estimated === null ? null : estimated.usd,
      costEstimateSource: estimated === null ? null : estimated.source,
      costBreakdown: estimated === null ? null : estimated.breakdown,
      cacheWriteUnknown: estimated === null ? null : estimated.cacheWriteUnknown,
      generationId: attempt.generationId ?? null,
      breakerReason: extra.breakerReason ?? null,
      metadata: metadata === null ? null : {
        attempt: metadata.attempt,
        summary: metadata.summary,
        strategy: metadata.strategy,
        region: metadata.region,
        attempts: metaAttempts.slice(-10),
      },
    }
    const state = getSession(info.sessionId)
    addTotals(state.session, record)
    addTotals(state.turn, record)
    state.last = record
    state.updatedAt = now
    state.requests.push(record)
    if (state.requests.length > MAX_REQUESTS_PER_SESSION) {
      state.requests.splice(0, state.requests.length - MAX_REQUESTS_PER_SESSION)
    }
    if (settings.log) {
      jsonl.append({
        ts: new Date(now).toISOString(),
        session: record.sessionId,
        model: record.model,
        route: record.route,
        requested: record.requestedProvider,
        effective: record.effectiveProvider,
        fallback: record.fallback,
        fallbackReason: record.fallbackReason,
        status: record.status,
        finish: record.finishKind,
        attempt: record.attemptIndex,
        tokens: record.tokens,
        cacheHitRatio: record.cacheHitRatio,
        ttftMs: record.ttftMs,
        tokPerSec: record.tokPerSec,
        latencyMs: record.latencyMs,
        costActualUsd: record.costActualUsd,
        costEstimateUsd: record.costEstimateUsd,
        generationId: record.generationId,
        error: record.error,
      })
    }
    return record
  }

  /**
   * Run one pinned (or paid-fallback) attempt. Buffers chunks until the first
   * visible content so fallback never duplicates already-emitted output. The
   * caller inspects `attempt.outcome` and `attempt.committed`.
   */
  async function* runAttempt(options, provider, modelId, slug, info, attempt) {
    const settings = info.settings
    const hiddenRoute = slug === FALLBACK_SLUG ? hiddenRouteFor(provider, FALLBACK_SLUG) : hiddenRouteFor(provider, slug)
    const profiles = compute()
    const profile = profiles.get(hiddenRoute)
    if (profile === undefined) {
      attempt.outcome = 'error'
      attempt.error = 'no internal route for the selected provider'
      attempt.committed = false
      return
    }
    const models = profile.piProvider.getModels()
    if (!Array.isArray(models) || !models.some((model) => model.id === modelId)) {
      attempt.outcome = 'error'
      attempt.error = 'model is not configured on this provider route'
      attempt.committed = false
      return
    }
    const abort = new AbortController()
    const signals = [abort.signal]
    if (options.signal !== undefined) signals.push(options.signal)
    const signal = signals.length > 1 && typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : abort.signal
    const nextOptions = { ...options, provider: hiddenRoute, signal }
    let iterator
    try {
      iterator = ctx.llm.stream(nextOptions)[Symbol.asyncIterator]()
    } catch (error) {
      attempt.outcome = 'error'
      attempt.error = messageOf(error)
      attempt.committed = false
      attempt.endedAt = Date.now()
      return
    }
    const buffered = []
    let finished = false
    const ttftLimitMs = Number.isFinite(info.ttftLimitMs) ? info.ttftLimitMs : LIMITS.ttftMs
    try {
      while (true) {
        const result = await attemptStorage.run(attempt, () => iterator.next())
        if (result.done) break
        const chunk = result.value
        if (chunk === null || typeof chunk !== 'object') continue
        if (chunk.type === 'usage' && chunk.usage !== undefined) attempt.dshUsage = chunk.usage

        if (chunk.type === 'finish') {
          finished = true
          const reason = chunk.reason ?? {}
          if (!attempt.committed) {
            attempt.finishKind = reason.kind ?? null
            attempt.finishFailure = reason.failure ?? null
            if (reason.kind === 'error' || reason.kind === 'aborted') {
              attempt.outcome = reason.kind
              attempt.error = reason.failure?.message ?? reason.kind
            } else {
              attempt.outcome = 'empty'
              attempt.error = 'response completed without visible content'
            }
            return
          }
          attempt.finishKind = reason.kind ?? null
          attempt.finishFailure = reason.failure ?? null
          if (reason.kind === 'error' || reason.kind === 'aborted') {
            attempt.outcome = reason.kind
            attempt.error = reason.failure?.message ?? reason.kind
          } else {
            attempt.outcome = 'ok'
          }
          attempt.terminalYielded = true
          yield chunk
          return
        }

        if (!attempt.committed) {
          buffered.push(chunk)
          if (isVisibleContentChunk(chunk)) {
            const ttft = Date.now() - attempt.startedAt
            if (info.allowTtftCutoff === true && ttft > ttftLimitMs) {
              attempt.outcome = 'slow-ttft'
              attempt.error = `first token after ${ttft}ms exceeds ${ttftLimitMs}ms`
              return
            }
            attempt.firstContentAt = Date.now()
            attempt.committed = true
            for (const held of buffered) yield held
            buffered.length = 0
          }
          continue
        }
        yield chunk
      }
    } catch (error) {
      attempt.outcome = 'error'
      attempt.error = messageOf(error)
    } finally {
      attempt.endedAt = Date.now()
      if (!finished && iterator !== undefined) {
        try { abort.abort() } catch { /* ignore */ }
        try {
          const close = iterator.return?.bind(iterator)
          if (close !== undefined) await close()
        } catch { /* ignore */ }
      }
    }
    if (attempt.outcome === undefined) {
      attempt.outcome = 'error'
      attempt.error = attempt.committed
        ? 'stream ended without a terminal event'
        : 'stream ended without a terminal event or visible content'
    }
  }

  /** Adaptive multi-candidate path: user order, sequential, fallback only pre-content. */
  async function* adaptiveStream(options, provider, modelId, rule, settings, temporaryFallback = false) {
    const configured = orderCandidates(rule.providers, undefined, settings.adaptive.grace)
    const stickyKey = stickyKeyFor(provider, modelId)
    // "Keep my order, allow fallback" must start at the top of the list; the
    // sticky shortcut is skipped for that temporary mode only.
    const stickyEntry = settings.adaptive.sticky && !temporaryFallback ? stickyProvider.get(stickyKey) : undefined
    const stickyFresh = stickyEntry !== undefined && Date.now() - stickyEntry.at < LIMITS.stickyMs
    if (stickyEntry !== undefined && !stickyFresh) stickyProvider.delete(stickyKey)
    const sticky = stickyFresh ? stickyEntry.slug : undefined
    // The configured order is the fallback order; only the starting point
    // moves to the last provider that worked (sticky preference).
    const candidates = preferCandidate(configured, sticky)
    const fingerprint = conversationFingerprint(options.messages)
    const estimatedPrompt = estimatePromptTokens(options)
    const ttftLimitMs = ttftBudgetMs(estimatedPrompt)
    const sessionId = typeof options.sessionId === 'string' ? options.sessionId : undefined
    const cacheIdentity = sessionId ?? fingerprint
    const cacheKeyFor = (slug) => `${provider}\u0000${modelId}\u0000${slug}\u0000${cacheIdentity}`
    const baseReason = rule.allowFallbacks === true ? 'rule-allows-openrouter-fallbacks' : null
    let lastError = ''
    let attempted = 0
    const attemptedSlugs = []
    let writeWarned = false
    const nowAtStart = Date.now()
    const allCooling = candidates.length > 0 && candidates.every((candidate) =>
      settings.adaptive.breaker
      && breaker.isCooling(`${provider}\u0000${modelId}\u0000${candidate}`, nowAtStart))

    const cacheWarmFor = (slug) => {
      if (!settings.adaptive.cache) return false
      const entry = cacheState.get(cacheKeyFor(slug))
      return entry !== undefined && Date.now() - entry.at < CACHE_WARM_WINDOW_MS
    }

    const warnWriteGuard = (nextSlug) => {
      if (!settings.adaptive.writeGuard || writeWarned) return
      if (estimatedPrompt < LIMITS.largeContextTokens) return
      if (cacheWarmFor(nextSlug)) return
      const warnKey = `${sessionKey(sessionId)}\u0000${nextSlug}`
      const lastWarn = writeGuardWarned.get(warnKey)
      if (lastWarn !== undefined && Date.now() - lastWarn < LIMITS.writeGuardDedupeMs) return
      writeGuardWarned.set(warnKey, Date.now())
      if (writeGuardWarned.size > MAX_CACHE_STATE) {
        const oldest = writeGuardWarned.keys().next().value
        if (oldest !== undefined) writeGuardWarned.delete(oldest)
      }
      writeWarned = true
      addWarning(sessionId, {
        kind: 'write-guard',
        message: `Large context (~${estimatedPrompt} est. tokens) has no confirmed warm cache on ${nextSlug}; the resend may pay full write cost. Consider compacting/clearing history or using a lighter route for short turns.`,
        route: provider, model: modelId, provider: nextSlug, estimatedPromptTokens: estimatedPrompt,
        beforeResend: true,
      })
    }

    for (let index = 0; index < candidates.length; index += 1) {
      const slug = candidates[index]
      if (options.signal?.aborted) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'request aborted by caller', code: 'ABORTED' } } }
        return
      }
      const key = `${provider}\u0000${modelId}\u0000${slug}`
      // If every configured candidate is cooling down, probe the first one
      // instead of refusing the request; this avoids a dead-end state.
      const cooling = settings.adaptive.breaker && breaker.isCooling(key, Date.now())
      if (cooling && !(allCooling && index === 0)) {
        const remaining = breaker.cooldownRemaining(key, Date.now())
        lastError = `provider ${slug} is cooling down (${Math.ceil(remaining / 1000)}s left)`
        continue
      }
      const nextSlug = candidates.slice(index + 1).find((candidate) =>
        !(settings.adaptive.breaker && breaker.isCooling(`${provider}\u0000${modelId}\u0000${candidate}`, Date.now())))
      // Never cut the last available candidate: fallback needs somewhere to go.
      const allowTtftCutoff = settings.adaptive.grace && nextSlug !== undefined
      const cacheWarm = cacheWarmFor(slug)
      const info = {
        route: provider,
        model: modelId,
        slug,
        kind: 'candidate',
        attemptIndex: attempted,
        sessionId,
        settings,
        cacheWarm,
        ttftLimitMs,
        allowTtftCutoff,
        fallbackReason: attempted > 0
          ? `previous-provider-failed:${lastError.slice(0, 140)}`
          : (cooling ? 'cooldown-probe' : baseReason),
      }
      const now = Date.now()
      const attempt = {
        startedAt: now,
        endedAt: null,
        firstContentAt: null,
        committed: false,
        outcome: undefined,
        error: undefined,
        provider: undefined,
        rawUsage: null,
        dshUsage: undefined,
        metadata: undefined,
        generationId: undefined,
        httpStatus: undefined,
        finishKind: null,
        finishFailure: null,
        terminalYielded: false,
      }
      attempted += 1
      attemptedSlugs.push(slug)
      const cacheKey = cacheKeyFor(slug)

      if (attempted > 1) warnWriteGuard(slug)
      for await (const chunk of runAttempt(options, provider, modelId, slug, info, attempt)) {
        yield chunk
      }
      const outcome = attempt.outcome ?? 'error'

      if (attempt.committed) {
        if (outcome === 'ok') {
          const tokens = tokensFromDshUsage(attempt.dshUsage) ?? tokensFromRawUsage(attempt.rawUsage)
          const ttftMs = attempt.firstContentAt !== null ? attempt.firstContentAt - attempt.startedAt : null
          const tokPerSec = computeTokPerSec(tokens, attempt.startedAt, attempt.firstContentAt, attempt.endedAt)
          const slow = slowReason({ ttftMs, tokPerSec, outputTokens: tokens?.outputTokens }, ttftLimitMs)
          let breakerReason = null
          if (settings.adaptive.breaker) {
            if (slow !== undefined) {
              breaker.recordFailure(key, slow, Date.now())
              breakerReason = slow
            } else {
              breaker.recordSuccess(key, Date.now())
            }
          }
          // Sticky memory is independent of the circuit breaker: the provider
          // that just served a healthy request becomes the preferred starting
          // point for this route/model. A slow response does not overwrite it.
          if (slow === undefined) {
            stickyProvider.set(stickyKey, { slug, at: Date.now() })
            if (stickyProvider.size > MAX_CACHE_STATE) {
              const oldestSticky = stickyProvider.keys().next().value
              if (oldestSticky !== undefined) stickyProvider.delete(oldestSticky)
            }
          }
          if (settings.adaptive.cache && tokens !== null) {
            if (tokens.cacheReadTokens > 0) {
              cacheState.delete(cacheKey)
              cacheState.set(cacheKey, { at: Date.now() })
              while (cacheState.size > MAX_CACHE_STATE) {
                const oldest = cacheState.keys().next().value
                if (oldest === undefined) break
                cacheState.delete(oldest)
              }
            } else {
              cacheState.delete(cacheKey)
            }
          }
          recordAttempt(settings, info, attempt, 'ok', { finishKind: attempt.finishKind, breakerReason })
          clearRecoveryOffer(provider, modelId)
          return
        }
        // Content already reached the caller: never replay on another provider.
        let breakerReason = null
        if (settings.adaptive.breaker && outcome !== 'aborted') {
          const kind = failureKindFromFinish({
            kind: attempt.finishKind ?? 'error',
            failure: attempt.finishFailure,
          }) ?? 'error'
          breaker.recordFailure(key, kind === 'request' ? 'request' : kind, Date.now())
          breakerReason = kind
        }
        const record = recordAttempt(settings, info, attempt, outcome === 'aborted' ? 'aborted' : 'error', {
          finishKind: attempt.finishKind, error: attempt.error ?? null, breakerReason,
        })
        if (outcome === 'aborted') return
        if (!attempt.terminalYielded) {
          yield {
            type: 'finish',
            reason: {
              kind: 'error',
              failure: {
                message: attempt.error ?? record.error ?? 'provider failed after streaming started',
                code: 'PI_AI_ERROR',
              },
            },
          }
        }
        return
      }

      // No content was emitted: safe to try the next configured provider.
      lastError = attempt.error ?? `provider ${slug} failed`
      const failureKind = failureKindFromFinish({
        kind: attempt.finishKind ?? 'error',
        failure: attempt.finishFailure,
      }) ?? 'error'
      const reasonKind = outcome === 'slow-ttft' ? 'slow-ttft'
        : outcome === 'aborted' ? 'aborted'
          : failureKind
      let breakerReason = null
      if (settings.adaptive.breaker && outcome !== 'aborted') {
        // Every failure kind now has a bounded cooldown: request errors cool
        // down immediately, rate-limit and server errors cool down immediately
        // and grow with repetition, format/error cool down after the threshold.
        const failure = breaker.recordFailure(key, reasonKind === 'format' ? 'format' : reasonKind, Date.now(), {
          failureThreshold: LIMITS.failureThreshold,
        })
        breakerReason = reasonKind
        void failure
      }
      recordAttempt(settings, info, attempt, outcome === 'aborted' ? 'aborted' : 'error', {
        finishKind: attempt.finishKind, error: lastError, breakerReason,
      })
      if (outcome === 'aborted' && options.signal?.aborted) {
        yield {
          type: 'finish',
          reason: {
            kind: 'aborted',
            failure: { message: attempt.error ?? 'request aborted by caller', code: 'ABORTED' },
          },
        }
        return
      }
      if (nextSlug === undefined) break
    }

    if (options.signal?.aborted) {
      yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'request aborted by caller', code: 'ABORTED' } } }
      return
    }
    const triedText = candidates.join(', ')
    const message = attempted === 0
      ? `No configured provider is available for ${modelId} (all cooling down or unavailable: ${triedText}).`
      : `No available provider for ${modelId} after trying the configured list (${triedText}). Last error: ${lastError || 'unknown'}.`

    addWarning(sessionId, {
      kind: 'no-option',
      message: settings.adaptive.paidFallback
        ? `${message} Trying OpenRouter fallback because paidFallback is enabled.`
        : `${message} Paid fallback is disabled; no further request was sent.`,
      route: provider, model: modelId, attempted, maxAttempts: candidates.length,
      tried: candidates,
      paidFallback: settings.adaptive.paidFallback === true,
      lastError: lastError || '',
    })

    if (settings.log) {
      jsonl.append({
        ts: new Date().toISOString(),
        session: sessionId ?? null,
        model: modelId,
        route: provider,
        requested: triedText,
        effective: null,
        fallback: attempted > 0,
        fallbackReason: 'exhausted',
        status: 'exhausted',
        finish: null,
        attempt: attempted,
        tokens: null,
        ttftMs: null,
        tokPerSec: null,
        latencyMs: null,
        costActualUsd: null,
        costEstimateUsd: null,
        error: lastError || 'no available provider',
      })
    }

    const autoFallback = settings.adaptive.paidFallback === true
    if (autoFallback || temporaryFallback) {
      warnWriteGuard('OpenRouter fallback')
      if (autoFallback) {
        addWarning(sessionId, {
          kind: 'paid-fallback',
          message: 'All configured providers failed or are cooling down; trying OpenRouter fallback (may use a paid provider).',
          route: provider, model: modelId, reason: lastError || 'exhausted',
        })
      }
      const fallbackKind = temporaryFallback ? 'temporary-fallback' : 'paid-fallback'
      const info = {
        route: provider,
        model: modelId,
        slug: FALLBACK_SLUG,
        kind: fallbackKind,
        attemptIndex: attempted,
        sessionId,
        settings,
        cacheWarm: false,
        fallbackReason: `${fallbackKind}:${lastError.slice(0, 140)}`,
      }
      const now = Date.now()
      const attempt = {
        startedAt: now, endedAt: null, firstContentAt: null, committed: false,
        outcome: undefined, error: undefined, provider: undefined, rawUsage: null, dshUsage: undefined,
        metadata: undefined, generationId: undefined, httpStatus: undefined, finishKind: null, finishFailure: null,
        terminalYielded: false,
      }
      for await (const chunk of runAttempt(options, provider, modelId, FALLBACK_SLUG, info, attempt)) {
        yield chunk
      }
      const outcome = attempt.outcome ?? 'error'
      if (attempt.committed && outcome === 'ok') {
        if (settings.adaptive.breaker) breaker.recordSuccess(`${provider}\u0000${modelId}\u0000__fallback__`, Date.now())
        recordAttempt(settings, info, attempt, 'ok', { finishKind: attempt.finishKind })
        clearRecoveryOffer(provider, modelId)
        return
      }
      recordAttempt(settings, info, attempt, outcome === 'aborted' ? 'aborted' : 'error', {
        finishKind: attempt.finishKind, error: attempt.error ?? 'fallback failed',
      })
      if (outcome !== 'aborted') {
        offerRecovery(sessionId, {
          route: provider,
          modelId,
          reason: `temporary fallback failed: ${lastError || 'unknown'}`,
          order: candidates,
          tried: [...attemptedSlugs, 'OpenRouter fallback'],
          attempted,
          maxAttempts: candidates.length,
          lastError: attempt.error ?? 'fallback failed',
        })
      }
      if (attempt.committed) {
        if (outcome !== 'aborted' && !attempt.terminalYielded) {
          yield { type: 'finish', reason: { kind: 'error', failure: { message: attempt.error ?? 'fallback failed after streaming started', code: 'PI_AI_ERROR' } } }
        }
        return
      }
      if (attempt.terminalYielded) return
      yield {
        type: 'finish',
        reason: {
          kind: outcome === 'aborted' ? 'aborted' : 'error',
          failure: {
            message: `OpenRouter fallback failed: ${attempt.error ?? 'unknown error'}`,
            code: outcome === 'aborted' ? 'ABORTED' : 'PI_AI_ERROR',
          },
        },
      }
      return
    }

    offerRecovery(sessionId, {
      route: provider,
      modelId,
      reason: lastError || 'all configured providers failed',
      order: candidates,
      tried: attemptedSlugs,
      attempted,
      maxAttempts: candidates.length,
      lastError: lastError || message,
    })

    yield {
      type: 'finish',
      reason: {
        kind: 'error',
        failure: {
          message: `${message} Paid fallback is disabled, so the request stopped before using an unlisted provider. Choose retry, direct OpenRouter or temporary fallback in the recovery notice.`,
          code: 'PI_AI_ERROR',
        },
      },
    }
  }

  ctx.on('llm/stream', (options, next) => {
    const provider = typeof options?.provider === 'string' ? options.provider : ''
    if (provider.length === 0 || provider.startsWith(HIDDEN_PREFIX)) return next()
    updateRoutes()
    const settings = readSettings(config)
    if (!settings.enabled) return next()
    const modelId = typeof options.model === 'string' ? options.model : ''
    const rule = findRule(settings.rules, provider, modelId)
    if (routingFromRule(rule) === undefined) return next()

    // Editing the rules/adaptive policy is an explicit reset of breaker,
    // sticky memory and any manual recovery choice.
    syncPolicy(settings)

    // A rule without explicit providers stays untouched even when adaptive is on.
    if (rule.providers.length === 0) return next()

    if (!settings.adaptive.enabled) {
      const hiddenRoute = HIDDEN_PREFIX + provider
      const hiddenProfiles = compute()
      const profile = hiddenProfiles.get(hiddenRoute)
      if (profile === undefined) return next()
      const models = profile.piProvider.getModels()
      if (!Array.isArray(models) || !models.some((model) => model.id === modelId)) return next()
      // Spread keeps every request field intact while selecting the internal
      // route; the hidden prefix stops this listener from rerouting again.
      return ctx.llm.stream({ ...options, provider: hiddenRoute })
    }

    const recoveryKey = recoveryKeyFor(provider, modelId)
    const override = timedRecovery.get(recoveryKey)
    if (override !== undefined && override.until <= Date.now()) timedRecovery.delete(recoveryKey)
    const activeOverride = override !== undefined && override.until > Date.now() ? override : undefined
    if (activeOverride?.mode === 'direct') return next()

    // Warm the catalog lazily for cost estimates; never blocks the request and
    // never reorders providers.
    void ensureCatalog(modelId)
    return adaptiveStream(options, provider, modelId, rule, settings, activeOverride?.mode === 'allow-fallback')
  })

  const describe = (sessionId) => {
    const settings = readSettings(config)
    syncPolicy(settings)
    syncHealthScheduler()
    let defaultSelection = null
    try {
      defaultSelection = ctx.get('agentDefaultModel')?.currentSelection() ?? null
    } catch {
      defaultSelection = null
    }
    const hidden = compute()
    const activeRoutes = [...new Set([...hidden.keys()].map((route) => parseHiddenRoute(route)?.route ?? route))]
    const state = sessionId !== undefined && sessionId.length > 0 ? sessions.get(sessionId) : undefined
    const latestSession = sessionId !== undefined && sessionId.length > 0
      ? state
      : [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt)[0]
    return {
      ...settings,
      language: settings.language,
      rules: settings.rules,
      routes: sourceRoutes(ctx, ownAdapter),
      activeRoutes,
      defaultSelection,
      observations: [...observations.values()].reverse(),
      canSave: ctx.get('configEditor') !== undefined && ctx.fiber.entry !== undefined,
      breakers: breaker.snapshot(Date.now()),
      stickyProviders: [...stickyProvider.entries()].map(([key, entry]) => {
        const [route, model] = key.split('\u0000')
        return { route, model, provider: entry.slug, at: entry.at }
      }),
      breakerPolicy: {
        cooldownMs: LIMITS.cooldownMs,
        rateLimitCooldownMs: LIMITS.rateLimitCooldownMs,
        requestCooldownMs: LIMITS.requestCooldownMs,
        cooldownBackoffFactor: LIMITS.cooldownBackoffFactor,
        maxCooldownMs: LIMITS.maxCooldownMs,
        stickyMs: LIMITS.stickyMs,
        failureThreshold: LIMITS.failureThreshold,
        ttftMs: LIMITS.ttftMs,
        ttftPer1kTokensMs: LIMITS.ttftPer1kTokensMs,
        minTokPerSec: LIMITS.minTokPerSec,
        largeContextTokens: LIMITS.largeContextTokens,
      },
      recovery: recoverySnapshot(),
      recoveryPending: recoveryOffers.size > 0,
      recoveryDurationsMs: LIMITS.recoveryDurationsMs,
      defaultRecoveryMs: LIMITS.defaultRecoveryMs,
      health: healthSnapshot(),
      telemetry: latestSession !== undefined
        ? {
          sessionId: latestSession.id,
          last: latestSession.last,
          turn: latestSession.turn,
          previousTurn: latestSession.previousTurn,
          session: latestSession.session,
          requests: latestSession.requests.slice(-20),
          warnings: latestSession.warnings,
        }
        : null,
      log: { enabled: settings.log, dir: jsonl.dir, retentionDays: 10 },
    }
  }

  const parseSessionParam = (req) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const value = url.searchParams.get('session')
      return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : undefined
    } catch {
      return undefined
    }
  }

  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.get('webServer')
    if (webServer === undefined) return

    webCtx.effect(() => webServer.register({
      kind: 'exact',
      path: STATE_PATH,
      handler: async (req, res) => {
        if (req.method === 'GET') {
          sendJson(res, 200, describe(parseSessionParam(req)))
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'GET, POST' })
          res.end()
          return
        }
        try {
          const raw = await readRequestBody(req)
          const input = raw.length === 0 ? {} : JSON.parse(raw)
          if (input === null || typeof input !== 'object' || Array.isArray(input)) {
            throw codedError('errorInvalidPayload', 'invalid configuration payload')
          }
          const enabled = typeof input.enabled === 'boolean' ? input.enabled : readSettings(config).enabled
          const rules = normalizeRules(input.rules ?? readSettings(config).rules)
          const entry = ctx.fiber.entry
          const editor = ctx.get('configEditor')
          if (entry === undefined || editor === undefined) {
            sendJson(res, 503, { error: 'configuration editor is not available in this profile', errorCode: 'errorNoEditor' })
            return
          }
          await editor.edit(entry, (current) => ({ ...current, enabled, rules }))
          updateRoutes()
          syncHealthScheduler()
          sendJson(res, 200, describe(parseSessionParam(req)))
        } catch (error) {
          sendJson(res, 400, {
            error: messageOf(error),
            ...(typeof error?.code === 'string' ? { errorCode: error.code } : {}),
            ...(error?.params !== undefined ? { errorParams: error.params } : {}),
          })
        }
      },
    }), 'openrouter-routing: state endpoint')

    webCtx.effect(() => webServer.register({
      kind: 'exact',
      path: HEALTH_PATH,
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          res.writeHead(405, { allow: 'GET' })
          res.end()
          return
        }
        const settings = readSettings(config)
        if (!settings.enabled || !settings.healthCheck || !settings.sidebar) {
          sendJson(res, 200, healthSnapshot())
          return
        }
        const remainingMs = manualCooldownRemainingMs(healthLastManualAt, Date.now(), HEALTH_MANUAL_COOLDOWN_MS)
        if (remainingMs > 0) {
          sendJson(res, 429, {
            ...healthSnapshot(),
            error: 'health check cooldown active',
            errorCode: 'errorHealthCooldown',
            errorParams: { seconds: Math.ceil(remainingMs / 1000) },
            retryAfterMs: remainingMs,
          })
          return
        }
        // A manual "Check now" during an automatic check must wait for the
        // same in-flight check instead of returning a partial snapshot.
        healthLastManualAt = Date.now()
        const state = await runHealthCheck()
        sendJson(res, 200, state)
      },
    }), 'openrouter-routing: public health endpoint')

    webCtx.effect(() => webServer.register({
      kind: 'exact',
      path: RECOVERY_PATH,
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST' })
          res.end()
          return
        }
        try {
          const raw = await readRequestBody(req)
          const input = raw.length === 0 ? {} : JSON.parse(raw)
          applyRecoveryAction(input)
          sendJson(res, 200, describe(parseSessionParam(req)))
        } catch (error) {
          sendJson(res, 400, {
            error: messageOf(error),
            ...(typeof error?.code === 'string' ? { errorCode: error.code } : {}),
            ...(error?.params !== undefined ? { errorParams: error.params } : {}),
          })
        }
      },
    }), 'openrouter-routing: recovery choices endpoint')

    webCtx.effect(() => webServer.register({
      kind: 'exact',
      path: PROVIDERS_PATH,
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          res.writeHead(405, { allow: 'GET' })
          res.end()
          return
        }
        const model = parseModelParam(req).trim()
        if (model.length === 0 || model.length > 256 || model.includes('..')) {
          sendJson(res, 400, { error: 'missing or invalid model query parameter', errorCode: 'errorInvalidModelParam' })
          return
        }
        try {
          const entry = await ensureCatalog(model)
          if (entry === undefined) throw codedError('errorCatalogUnavailable', 'catalog unavailable')
          sendJson(res, 200, { model, providers: entry.providers, cached: false })
        } catch (error) {
          if (typeof error?.code === 'string') {
            sendJson(res, 502, {
              error: messageOf(error),
              errorCode: error.code,
              ...(error.params !== undefined ? { errorParams: error.params } : {}),
            })
          } else {
            sendJson(res, 502, {
              error: `could not load providers from OpenRouter: ${messageOf(error)}`,
              errorCode: 'errorProvidersLoadFailed',
              errorParams: { detail: messageOf(error) },
            })
          }
        }
      },
    }), 'openrouter-routing: provider catalog endpoint')

    webCtx.effect(() => webServer.register({
      kind: 'exact',
      path: LANGUAGE_PATH,
      handler: async (req, res) => {
        if (req.method === 'GET') {
          sendJson(res, 200, { language: readSettings(config).language })
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'GET, POST' })
          res.end()
          return
        }
        try {
          const raw = await readRequestBody(req)
          const input = raw.length === 0 ? {} : JSON.parse(raw)
          if (input === null || typeof input !== 'object' || Array.isArray(input)
            || typeof input.language !== 'string' || !LANGUAGES.includes(input.language)) {
            throw codedError('errorInvalidLanguage', 'invalid interface language')
          }
          const entry = ctx.fiber.entry
          const editor = ctx.get('configEditor')
          if (entry === undefined || editor === undefined) {
            sendJson(res, 503, { error: 'configuration editor is not available in this profile', errorCode: 'errorNoEditor' })
            return
          }
          await editor.edit(entry, (current) => ({ ...current, language: input.language }))
          sendJson(res, 200, { language: input.language })
        } catch (error) {
          sendJson(res, 400, {
            error: messageOf(error),
            ...(typeof error?.code === 'string' ? { errorCode: error.code } : {}),
            ...(error?.params !== undefined ? { errorParams: error.params } : {}),
          })
        }
      },
    }), 'openrouter-routing: language endpoint')
  })

  // Reset turn totals when the Session closes a turn.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return
    const id = typeof session?.id === 'string' ? session.id : undefined
    if (id === undefined) return
    const state = sessions.get(id)
    if (state === undefined) return
    if (state.turn.attempts > 0) {
      state.previousTurn = state.turn
      state.turn = emptyTotals()
    }
  })

  // Register routes for rules already present at plugin start, before the
  // first request arrives.
  updateRoutes()

  /** (Re)start the public health check for the currently configured models. */
  const healthPolicyKey = () => {
    const settings = readSettings(config)
    const targets = healthTargets().targets
      .map((entry) => ({ route: entry.route, model: entry.model, providers: entry.providers }))
    return JSON.stringify({
      enabled: settings.enabled,
      healthCheck: settings.healthCheck,
      sidebar: settings.sidebar,
      targets,
    })
  }
  const stopHealthScheduler = () => {
    healthGeneration += 1
    if (healthScheduler !== undefined) healthScheduler.stop()
    healthScheduler = undefined
    healthInflight = null
    healthAbort?.abort()
    healthAbort = undefined
    for (const timer of healthTimers) clearTimeout(timer)
    healthTimers.clear()
    healthState.checking = false
    clearHealthHistory()
    clearHealthPrices()
  }
  const syncHealthScheduler = () => {
    const key = healthPolicyKey()
    const settings = readSettings(config)
    if (key === healthLastPolicyKey && healthStarted) return
    healthLastPolicyKey = key
    stopHealthScheduler()
    healthStarted = true
    healthState.models = []
    healthState.checkedAt = null
    healthState.error = null
    clearHealthHistory()
    if (!settings.enabled || !settings.healthCheck) {
      healthState.nextCheckAt = null
      return
    }
    const { entries } = healthTargets()
    if (entries.length === 0) {
      healthState.nextCheckAt = null
      return
    }
    healthState.nextCheckAt = settings.sidebar ? Date.now() + HEALTH_INTERVAL_MS : null
    // With sidebar: false the UI is hidden. Keep the manual endpoint and a
    // check on policy changes, but do not poll in background without users.
    healthScheduler = settings.sidebar
      ? startHealthScheduler({ run: runHealthCheck })
      : undefined
  }
  ctx.on('llm/adapters-updated', () => {
    syncHealthScheduler()
  })
  ctx.on('config/update', () => {
    syncHealthScheduler()
  })
  // A plugin reload/recompose must not leave the previous 15-minute timer
  // (or an in-flight public metadata check) behind. `ctx.effect` is disposed
  // by the Host when this plugin instance unloads.
  ctx.effect(() => () => { stopHealthScheduler() }, 'openrouter-routing: public health scheduler')
  ctx.effect(() => () => {
    clearHealthHistory()
    clearHealthPrices()
  }, 'openrouter-routing: public health history')
  syncHealthScheduler()

  return {
    /** Exposed for deterministic tests: run a check now and return the snapshot. */
    checkHealth: async () => {
      await runHealthCheck()
      return healthSnapshot()
    },
    stopHealth: stopHealthScheduler,
  }
}
