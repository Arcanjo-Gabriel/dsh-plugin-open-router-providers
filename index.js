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

export const name = 'openrouter-routing'
export const inject = ['llm']

const HIDDEN_PREFIX = 'openrouter-routing::'
const STATE_PATH = '/api/openrouter-routing/state'
const PROVIDERS_PATH = '/api/openrouter-routing/providers'
const OPENROUTER_API = 'https://openrouter.ai/api/v1'
const PROVIDER_CACHE_MS = 10 * 60 * 1000
const MAX_BODY_BYTES = 256 * 1024
const MAX_OBSERVATIONS = 50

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
})

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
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
    if (strict) throw new Error('rules must be an array')
    return []
  }
  const rules = []
  for (let index = 0; index < input.length; index += 1) {
    const entry = input[index]
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      if (strict) throw new Error(`rule ${index + 1} must be an object`)
      continue
    }
    const model = typeof entry.model === 'string' ? entry.model.trim() : ''
    if (model.length === 0) {
      if (strict) throw new Error(`rule ${index + 1}: model is required`)
      continue
    }
    const route = typeof entry.route === 'string' ? entry.route.trim() : ''
    const mode = entry.mode === 'order' ? 'order' : 'only'
    const providers = []
    for (const provider of uniqueStrings(Array.isArray(entry.providers) ? entry.providers : [])) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(provider)) {
        if (strict) throw new Error(`rule ${index + 1}: provider "${provider}" is not a valid OpenRouter provider slug`)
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
  return { enabled, rules: normalizeRules(raw, false) }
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
        selected.push({ model, routing })
      }
      if (selected.length === 0) continue

      const hiddenRoute = HIDDEN_PREFIX + route
      const hiddenModels = selected.map(({ model, routing }) => ({
        ...model,
        provider: hiddenRoute,
        compat: { ...(model.compat ?? {}), openRouterRouting: routing },
      }))

      const baseProvider = piProvider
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
  }
  return hidden
}

/**
 * Add a non-intrusive `onProviderStreamEvent` observer to one pi-ai call.
 * The caller's own observer, if any, keeps receiving every chunk unchanged.
 */
function observeOptions(onProviderEvent, model, options) {
  if (typeof onProviderEvent !== 'function') return options
  const original = options?.onProviderStreamEvent
  return {
    ...(options ?? {}),
    onProviderStreamEvent: async (chunk, providerModel) => {
      try {
        onProviderEvent(model, chunk)
      } catch {
        // Observation must never break a model call.
      }
      if (typeof original === 'function') return original(chunk, providerModel)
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
        reject(new Error('request body is too large'))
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
  if (!response.ok) throw new Error(`OpenRouter answered HTTP ${response.status}`)
  return response.json()
}

async function fetchProvidersForModel(model) {
  const segments = model.split('/').filter((segment) => segment.length > 0)
  if (segments.length < 2) throw new Error('the model must look like author/model')
  const encodedModel = segments.map(encodeURIComponent).join('/')
  const signal = AbortSignal.timeout(20000)
  const [endpointsResponse, providersResponse] = await Promise.all([
    fetchOpenRouterJson(`${OPENROUTER_API}/models/${encodedModel}/endpoints`, signal),
    fetchOpenRouterJson(`${OPENROUTER_API}/providers`, signal),
  ])
  const endpoints = endpointsResponse?.data?.endpoints
  const providerList = providersResponse?.data
  if (!Array.isArray(endpoints)) throw new Error('OpenRouter did not return endpoints for this model')
  if (!Array.isArray(providerList)) throw new Error('OpenRouter did not return a provider catalog')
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
    })
  }
  return [...seen.values()].sort((left, right) =>
    left.name.localeCompare(right.name) || left.slug.localeCompare(right.slug))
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
  // Latest OpenRouter routing report per original route + model, most
  // recently updated last. Purely in-memory: a restart starts empty.
  const observations = new Map()

  /** Read the upstream provider from one raw OpenRouter stream chunk. */
  const observeProvider = (model, chunk) => {
    if (chunk === null || typeof chunk !== 'object') return
    const metadata = chunk.openrouter_metadata !== null && typeof chunk.openrouter_metadata === 'object'
      ? chunk.openrouter_metadata
      : undefined
    const available = Array.isArray(metadata?.endpoints?.available) ? metadata.endpoints.available : []
    const selected = available.find((entry) =>
      entry !== null && typeof entry === 'object' && entry.selected === true)
    const attempts = Array.isArray(metadata?.attempts)
      ? metadata.attempts.filter((entry) =>
        entry !== null && typeof entry === 'object' && typeof entry.provider === 'string')
      : []
    const succeededAttempt = [...attempts].reverse().find((entry) => entry.status === 200)
    const chunkProvider = typeof chunk.provider === 'string' && chunk.provider.length > 0
      ? chunk.provider
      : undefined
    const metadataProvider = (typeof selected?.provider === 'string' && selected.provider.length > 0
      ? selected.provider
      : undefined)
      ?? (typeof succeededAttempt?.provider === 'string' && succeededAttempt.provider.length > 0
        ? succeededAttempt.provider
        : undefined)
    const provider = metadataProvider ?? chunkProvider
    if (provider === undefined && metadata === undefined) return

    const hiddenRoute = typeof model?.provider === 'string' ? model.provider : ''
    if (!hiddenRoute.startsWith(HIDDEN_PREFIX)) return
    const route = hiddenRoute.slice(HIDDEN_PREFIX.length)
    const modelId = typeof model?.id === 'string' ? model.id : ''
    if (modelId.length === 0) return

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
    if (typeof hiddenRoute !== 'string' || !hiddenRoute.startsWith(HIDDEN_PREFIX)) return undefined
    const original = hiddenRoute.slice(HIDDEN_PREFIX.length)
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

  ctx.on('llm/stream', (options, next) => {
    const provider = typeof options?.provider === 'string' ? options.provider : ''
    if (provider.length === 0 || provider.startsWith(HIDDEN_PREFIX)) return next()
    updateRoutes()
    const settings = readSettings(config)
    if (!settings.enabled) return next()
    const modelId = typeof options.model === 'string' ? options.model : ''
    const rule = findRule(settings.rules, provider, modelId)
    if (routingFromRule(rule) === undefined) return next()

    const hiddenRoute = HIDDEN_PREFIX + provider
    const hiddenProfiles = compute()
    const profile = hiddenProfiles.get(hiddenRoute)
    if (profile === undefined) return next()
    const models = profile.piProvider.getModels()
    if (!Array.isArray(models) || !models.some((model) => model.id === modelId)) return next()

    // Spread keeps every request field intact while selecting the internal
    // route; the hidden prefix stops this listener from rerouting again.
    return ctx.llm.stream({ ...options, provider: hiddenRoute })
  })

  const describe = () => {
    const settings = readSettings(config)
    let defaultSelection = null
    try {
      defaultSelection = ctx.get('agentDefaultModel')?.currentSelection() ?? null
    } catch {
      defaultSelection = null
    }
    const hidden = compute()
    return {
      ...settings,
      routes: sourceRoutes(ctx, ownAdapter),
      activeRoutes: [...hidden.keys()].map((route) => route.slice(HIDDEN_PREFIX.length)),
      defaultSelection,
      observations: [...observations.values()].reverse(),
      canSave: ctx.get('configEditor') !== undefined && ctx.fiber.entry !== undefined,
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
          sendJson(res, 200, describe())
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
            throw new Error('invalid configuration payload')
          }
          const enabled = typeof input.enabled === 'boolean' ? input.enabled : readSettings(config).enabled
          const rules = normalizeRules(input.rules ?? readSettings(config).rules)
          const entry = ctx.fiber.entry
          const editor = ctx.get('configEditor')
          if (entry === undefined || editor === undefined) {
            sendJson(res, 503, { error: 'configuration editor is not available in this profile' })
            return
          }
          await editor.edit(entry, (current) => ({ ...current, enabled, rules }))
          updateRoutes()
          sendJson(res, 200, describe())
        } catch (error) {
          sendJson(res, 400, { error: messageOf(error) })
        }
      },
    }), 'openrouter-routing: state endpoint')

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
          sendJson(res, 400, { error: 'missing or invalid model query parameter' })
          return
        }
        try {
          const cached = providerCache.get(model)
          if (cached !== undefined && Date.now() - cached.at < PROVIDER_CACHE_MS) {
            sendJson(res, 200, { model, providers: cached.providers, cached: true })
            return
          }
          const providers = await fetchProvidersForModel(model)
          if (providerCache.size >= 50) {
            const oldest = providerCache.keys().next().value
            if (oldest !== undefined) providerCache.delete(oldest)
          }
          providerCache.set(model, { at: Date.now(), providers })
          sendJson(res, 200, { model, providers, cached: false })
        } catch (error) {
          sendJson(res, 502, { error: `could not load providers from OpenRouter: ${messageOf(error)}` })
        }
      },
    }), 'openrouter-routing: provider catalog endpoint')
  })

  // Register routes for rules already present at plugin start, before the
  // first request arrives.
  updateRoutes()
}
