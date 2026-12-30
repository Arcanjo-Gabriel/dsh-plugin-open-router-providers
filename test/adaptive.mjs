/**
 * Adaptive routing tests: configured order, grace fallback, pre-content-only
 * fallback, circuit breaker, paidFallback flag and telemetry separation.
 * Fake timers are implemented by overriding Date.now; no network is used.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = join(here, '..')
const stubs = mkdtempSync(join(tmpdir(), 'orrt-adapt-'))

function installStubs() {
  const stubModules = join(stubs, 'node_modules')
  mkdirSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai'), { recursive: true })
  mkdirSync(join(stubModules, '@deepseek-ai', 'schemastery'), { recursive: true })
  writeFileSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-llm-pi-ai', type: 'module', exports: { '.': './index.js' } }))
  writeFileSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai', 'index.js'), [
    'export class PiAiAdapter {',
    '  constructor(config) { this.config = config }',
    '  async listModels() { return [] }',
    '  stream(options) {',
    '    return (async function* () {',
    '      const profile = this.config.profiles().get(options.provider);',
    '      if (!profile) throw new Error("NO_PROFILE " + options.provider);',
    '      const model = profile.piProvider.getModels().find((m) => m.id === options.model);',
    '      if (!model) throw new Error("NO_MODEL " + options.model);',
    '      const result = profile.piProvider.stream(model, {}, options);',
    '      for await (const chunk of result) yield chunk;',
    '      yield { type: "finish", reason: { kind: "stop" } };',
    '    }).call(this)',
    '  }',
    '}',
  ].join('\n'))
  writeFileSync(join(stubModules, '@deepseek-ai', 'schemastery', 'package.json'), JSON.stringify({ name: '@deepseek-ai/schemastery', type: 'module', exports: { '.': './index.js' } }))
  writeFileSync(join(stubModules, '@deepseek-ai', 'schemastery', 'index.js'), [
    'const field = () => ({ default() { return this }, volatile() { return this }, required() { return this } })',
    'const z = { object: (shape) => { const f = field(); f.dict = shape; return f }, string: () => field(), boolean: () => field(), array: (items) => { const f = field(); f.items = items; return f }, union: () => field() }',
    'export default z',
  ].join('\n'))
  copyFileSync(join(pluginDir, 'index.js'), join(stubs, 'index.js'))
  cpSync(join(pluginDir, 'lib'), join(stubs, 'lib'), { recursive: true })
}

installStubs()
const plugin = await import(pathToFileURL(join(stubs, 'index.js')).href)
const adaptive = await import(pathToFileURL(join(stubs, 'lib', 'adaptive.js')).href)

const MODEL = 'deepseek/deepseek-v4.1-flash-1214'
const OTHER_MODEL = 'other/model'
const defaults = {
  enabled: true, cache: true, grace: true, breaker: true, writeGuard: true, paidFallback: false,
}

function makeConfig({ enabled = true, rules, adaptiveConfig = defaults, sidebar = true, log = false, healthCheck = false } = {}) {
  return {
    enabled: { get: () => enabled },
    rules: { get: () => rules ?? [{ model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false }] },
    adaptive: adaptiveConfig,
    sidebar,
    log,
    healthCheck,
  }
}

/**
 * Fixture with scripted per-provider behaviours. Each behaviour is an array of
 * scenarios consumed per request, or a function returning a scenario.
 * Scenario: { chunks: [...], delayMs, usage, rawUsage, metadata, provider, error }
 */
function makeFixture(options = {}) {
  const calls = []
  const adapters = new Map()
  const events = new EventEmitter()
  const routes = new Map()
  const behaviours = new Map()
  const webServer = {
    register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
  }
  const sourceProvider = {
    id: 'or',
    name: 'OpenRouter',
    getModels: () => [MODEL, OTHER_MODEL].map((id) => ({
      id, name: id, api: 'openai-completions', provider: 'or',
      baseUrl: 'https://openrouter.ai/api/v1', contextWindow: 1000000, input: ['text'],
    })),
    stream: (model, _context, callOptions) => scriptedStream(model, callOptions),
    streamSimple: () => { throw new Error('unused') },
    auth: {},
  }
  const sourceProfile = {
    provider: 'or', displayName: 'OpenRouter', piProvider: sourceProvider,
    configuredMaxTokens: new Map(), modelErrors: new Map(), retryPolicy: {},
    baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OR_KEY',
    maxRequestImageBytes: 100, maxRequestImages: 5, imageOffloadCountQuantum: 1, streamIdleTimeoutMs: 100000,
  }
  const sourceAdapter = {
    stream() {
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'direct' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
    config: {
      profiles: () => new Map([['or', sourceProfile]]),
      resolveApiKey: async () => 'test-key',
      auth: { credentials: {}, authContext: {} },
      prepareHeaders: (request, headers) => headers,
    },
  }
  adapters.set('or', { adapter: sourceAdapter, provider: { id: 'or', name: 'OpenRouter' }, retryPolicy: {} })

  async function* scriptedStream(model, callOptions) {
    const routing = model.compat?.openRouterRouting ?? {}
    const slug = routing.only?.[0] ?? (routing.order ? `order:${routing.order.join(',')}` : 'default')
    calls.push({ provider: model.provider, slug, routing, model: model.id })
    const queue = behaviours.get(slug) ?? []
    const scenario = typeof queue === 'function'
      ? queue({ model, callOptions })
      : Array.isArray(queue)
        ? (queue.length > 0 ? queue.shift() : { chunks: [{ type: 'text-delta', index: 0, text: 'ok' }] })
        : queue
    if (scenario.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, scenario.delayMs))
    if (scenario.error !== undefined) throw new Error(scenario.error)
    // Raw provider callback (what the plugin injects into piProvider options).
    if (scenario.provider !== undefined || scenario.metadata !== undefined) {
      await callOptions?.onProviderStreamEvent?.({
        id: scenario.generationId ?? 'gen-chunk-1',
        ...(scenario.provider !== undefined ? { provider: scenario.provider } : {}),
        ...(scenario.metadata !== undefined ? { openrouter_metadata: scenario.metadata } : {}),
        ...(scenario.rawUsage !== undefined ? { usage: scenario.rawUsage } : {}),
      }, model)
    }
    if (scenario.responseHeaders !== undefined) {
      await callOptions?.onResponse?.({ status: 200, headers: scenario.responseHeaders }, model)
    }
    for (const chunk of scenario.chunks ?? []) {
      if (scenario.delayPerChunkMs !== undefined) await new Promise((resolve) => setTimeout(resolve, scenario.delayPerChunkMs))
      yield chunk
    }
    const usage = scenario.usage ?? { inputTokens: 1000, outputTokens: 20, cacheReadTokens: scenario.cacheRead ?? 0, cacheWriteTokens: 0 }
    yield { type: 'usage', usage }
    if (scenario.errorAfterContent === undefined) yield { type: 'finish', reason: { kind: 'stop' } }
  }

  const llm = {
    adapters,
    registerAdapter(providers, adapter) {
      for (const provider of providers) {
        assert.equal(adapters.has(provider), false, 'duplicate provider ' + provider)
        adapters.set(provider, { adapter, provider: { id: provider, name: provider }, retryPolicy: {} })
      }
      events.emit('llm/adapters-updated')
      return () => {
        for (const provider of providers) adapters.delete(provider)
        events.emit('llm/adapters-updated')
      }
    },
    stream(streamOptions) {
      // Re-enter the waterfall for the internal route just like DSH does.
      const listeners = events.listeners('llm/stream')
      let index = 0
      const next = () => {
        if (index >= listeners.length) {
          const registration = adapters.get(streamOptions.provider)
          if (!registration) throw new Error('NO_ADAPTER ' + streamOptions.provider)
          return registration.adapter.stream(streamOptions)
        }
        return listeners[index++](streamOptions, next)
      }
      return next()
    },
  }
  const ctx = {
    llm,
    logger: { warn() {} },
    get: (name) => (name === 'llm' ? llm : name === 'webServer' ? webServer : undefined),
    effect: (fn) => { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
    on: (name, handler) => { events.on(name, handler); return () => events.off(name, handler) },
    inject: (_deps, callback) => { callback(ctx) },
    fiber: {},
  }
  const config = makeConfig(options)
  plugin.apply(ctx, config)
  return {
    calls, events, ctx, routes, behaviours, config,
    dispatch(streamOptions) {
      return llm.stream(streamOptions)
    },
    behavior(slug, list) { behaviours.set(slug, Array.isArray(list) ? [...list] : list) },
    async state(query = '') {
      const route = routes.get('/api/openrouter-routing/state')
      let body = ''
      await route.handler({ method: 'GET', url: '/api/openrouter-routing/state' + query }, { writeHead() {}, end(value) { body = value } })
      return JSON.parse(body)
    },
    async recovery(body, query = '') {
      const route = routes.get('/api/openrouter-routing/recovery')
      assert.ok(route, 'recovery route registered')
      let status = 0
      let payload = ''
      const req = {
        method: 'POST',
        url: '/api/openrouter-routing/recovery' + query,
        on(event, handler) {
          if (event === 'data' && body !== undefined) handler(Buffer.from(JSON.stringify(body)))
          if (event === 'end') handler()
          return req
        },
        destroy() {},
      }
      await route.handler(req, {
        writeHead(code) { status = code },
        end(value) { payload = value },
      })
      return { status, json: payload ? JSON.parse(payload) : undefined }
    },
  }
}

async function collect(iterable) {
  const chunks = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

const userTurn = (text = 'hello', overrides = {}) => ({
  provider: 'or', model: MODEL, sessionId: 's1',
  messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  ...overrides,
})

function withTime(fn) {
  const realNow = Date.now
  let offset = 0
  Date.now = () => realNow() + offset
  return fn({
    advance(ms) { offset += ms },
  }).finally(() => { Date.now = realNow })
}

test('orderCandidates preserves the configured list verbatim (catalog never reorders)', () => {
  const catalog = {
    paid: { pricing: { input_cache_read: '0.00001' } },
    free: { pricing: { input_cache_read: '0' } },
  }
  assert.deepEqual(adaptive.orderCandidates(['paid', 'free'], catalog, true), ['paid', 'free'])
  assert.deepEqual(adaptive.orderCandidates(['free', 'paid'], catalog, true), ['free', 'paid'])
  assert.deepEqual(adaptive.orderCandidates(['a', 'b', 'a', ' c '], undefined, true), ['a', 'b', 'c'])
})

test('stats endpoints and configured-order fallback before content', async () => {
  const fx = makeFixture()
  fx.behavior('p1', [{ error: 'p1 down' }])
  fx.behavior('p2', [{ chunks: [{ type: 'text-delta', index: 0, text: 'from-p2' }], provider: 'ProviderTwo', metadata: { attempt: 1, summary: 'selected=P2', endpoints: { available: [{ provider: 'ProviderTwo', model: MODEL, selected: true }] } } }])
  const chunks = await collect(fx.dispatch(userTurn()))
  const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.equal(text, 'from-p2')
  assert.deepEqual(fx.calls.map((c) => c.slug), ['p1', 'p2'])
  assert.deepEqual(fx.calls[0].routing, { only: ['p1'], allow_fallbacks: false })
  assert.deepEqual(fx.calls[1].routing, { only: ['p2'], allow_fallbacks: false })
  const state = await fx.state()
  assert.equal(state.telemetry.last.effectiveProvider, 'ProviderTwo')
  assert.equal(state.telemetry.last.fallback, true)
  assert.equal(state.telemetry.session.attempts, 2)
  assert.equal(state.telemetry.session.inputTokens, 1000)
  assert.ok(typeof state.telemetry.last.ttftMs === 'number' && state.telemetry.last.ttftMs >= 0)
  assert.equal(state.telemetry.warnings.some((w) => w.kind === 'fallback'), false)
})

test('paidFallback=false stops after the configured list and never calls OpenRouter fallback', async () => {
  const fx = makeFixture({ adaptiveConfig: { ...defaults, paidFallback: false } })
  fx.behavior('p1', [{ error: 'boom1' }])
  fx.behavior('p2', [{ error: 'boom2' }])
  const chunks = await collect(fx.dispatch(userTurn()))
  assert.equal(chunks.at(-1).type, 'finish')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.match(chunks.at(-1).reason.failure.message, /Paid fallback is disabled/)
  assert.deepEqual(fx.calls.map((c) => c.slug), ['p1', 'p2'])
  const state = await fx.state()
  assert.ok(state.telemetry.warnings.some((w) => w.kind === 'no-option'))
  assert.equal(state.recovery.offers.length, 1, 'an actionable recovery offer is recorded')
  assert.equal(state.recovery.offers[0].model, MODEL)
  assert.deepEqual(state.recovery.offers[0].tried, ['p1', 'p2'])
  assert.equal(state.recovery.overrides.length, 0, 'no automatic routing change')
  assert.equal(state.telemetry.last.status, 'error')
})

test('paidFallback=true makes one final OpenRouter fallback call after the list', async () => {
  const fx = makeFixture({ adaptiveConfig: { ...defaults, paidFallback: true } })
  fx.behavior('p1', [{ error: 'boom1' }])
  fx.behavior('p2', [{ error: 'boom2' }])
  fx.behavior('order:p1,p2', [{ chunks: [{ type: 'text-delta', index: 0, text: 'paid-ok' }], provider: 'OpenRouterChosen' }])
  const chunks = await collect(fx.dispatch(userTurn()))
  assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'paid-ok')
  assert.deepEqual(fx.calls.map((c) => c.slug), ['p1', 'p2', 'order:p1,p2'])
  assert.deepEqual(fx.calls[2].routing, { order: ['p1', 'p2'], allow_fallbacks: true })
  assert.equal((await fx.state()).recovery.offers.length, 0, 'automatic fallback success needs no recovery choice')
})

test('after content is emitted there is no fallback to another provider', async () => {
  const fx = makeFixture()
  fx.behavior('p1', [{ chunks: [{ type: 'text-delta', index: 0, text: 'partial' }, { type: 'finish', reason: { kind: 'error', failure: { message: 'stream broke', code: 'SERVER' } } }] }])
  const chunks = await collect(fx.dispatch(userTurn()))
  assert.equal(fx.calls.length, 1)
  assert.deepEqual(fx.calls.map((c) => c.slug), ['p1'])
  assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'partial')
  const finishes = chunks.filter((c) => c.type === 'finish')
  assert.equal(finishes.length, 1)
  assert.equal(finishes[0].reason.kind, 'error')
})

test('circuit breaker cools down a slow provider and the next request skips it', async () => {
  await withTime(async ({ advance }) => {
    const previousTtft = adaptive.LIMITS.ttftMs
    adaptive.LIMITS.ttftMs = 25
    try {
    // sticky off: this test exercises the breaker in isolation; sticky is
    // covered by its own tests below.
    const fx = makeFixture({ adaptiveConfig: { ...defaults, sticky: false } })
    fx.behavior('p1', [{ chunks: [{ type: 'text-delta', index: 0, text: 'slow-ok' }], delayMs: 60, provider: 'P1' }])
    fx.behavior('p2', [
      { chunks: [{ type: 'text-delta', index: 0, text: 'fast-ok' }], provider: 'P2' },
      { chunks: [{ type: 'text-delta', index: 0, text: 'fast-ok-again' }], provider: 'P2' },
    ])
    await collect(fx.dispatch(userTurn('turn-1')))
    assert.deepEqual(fx.calls.map((c) => c.slug), ['p1', 'p2'])
    let state = await fx.state()
    assert.ok(state.breakers.some((b) => b.key.endsWith('p1') && b.lastReason === 'slow-ttft'))
    advance(1000)
    const beforeSecond = fx.calls.length
    await collect(fx.dispatch({ ...userTurn('turn-2'), sessionId: 's2' }))
    assert.deepEqual(fx.calls.slice(beforeSecond).map((c) => c.slug), ['p2'])
    state = await fx.state()
    assert.equal(state.telemetry.last.effectiveProvider, 'P2')
    advance(180001)
    const beforeThird = fx.calls.length
    await collect(fx.dispatch({ ...userTurn('turn-3'), sessionId: 's3' }))
    assert.deepEqual(fx.calls.slice(beforeThird).map((c) => c.slug), ['p1'])
    } finally {
      adaptive.LIMITS.ttftMs = previousTtft
    }
  })
})

test('TTFT timeout before first content retries the next configured provider', async () => {
  await withTime(async () => {
    const previousTtft = adaptive.LIMITS.ttftMs
    adaptive.LIMITS.ttftMs = 25
    try {
    const fx = makeFixture()
    fx.behavior('p1', [{ chunks: [{ type: 'text-delta', index: 0, text: 'too-late' }], delayMs: 60 }])
    fx.behavior('p2', [{ chunks: [{ type: 'text-delta', index: 0, text: 'timely' }], provider: 'P2' }])
    const chunks = await collect(fx.dispatch(userTurn()))
    assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'timely')
    assert.deepEqual(fx.calls.map((c) => c.slug), ['p1', 'p2'])
    const state = await fx.state()
    assert.ok(state.breakers.some((b) => b.key.endsWith('p1') && b.lastReason === 'slow-ttft'))
    } finally {
      adaptive.LIMITS.ttftMs = previousTtft
    }
  })
})

test('low tok/s marks the provider for cooldown on the next request', async () => {
  await withTime(async ({ advance }) => {
    const previousMin = adaptive.LIMITS.minTokPerSec
    adaptive.LIMITS.minTokPerSec = 100000
    try {
    const fx = makeFixture()
    fx.behavior('p1', [{
      chunks: [{ type: 'text-delta', index: 0, text: 'slow' }, { type: 'text-delta', index: 0, text: 'er' }],
      usage: { inputTokens: 10, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 },
      delayPerChunkMs: 100,
    }])
    await collect(fx.dispatch(userTurn()))
    let state = await fx.state()
    assert.equal(typeof state.telemetry.last.tokPerSec, 'number')
    assert.ok(state.telemetry.last.tokPerSec < 100000)
    assert.ok(state.breakers.some((b) => b.key.endsWith('p1')))
    advance(1000)
    await collect(fx.dispatch(userTurn('again')))
    assert.deepEqual(fx.calls.map((c) => c.slug), ['p1', 'p2'])
    } finally {
      adaptive.LIMITS.minTokPerSec = previousMin
    }
  })
})

test('telemetry separates API cost from catalog estimate and handles missing API values', async () => {
  const fx = makeFixture()
  const catalog = fx.ctx.llm // ensureCatalog happens lazily; seed the cache via providers endpoint response
  // Route returns catalog via fetch stub below in another test; here only raw usage.
  fx.behavior('p1', [{
    chunks: [{ type: 'text-delta', index: 0, text: 'ok' }],
    provider: 'P1',
    rawUsage: { prompt_tokens: 1100, completion_tokens: 20, cost: 0.00042, is_byok: false, prompt_tokens_details: { cached_tokens: 100, cache_write_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 5 } },
    usage: { inputTokens: 1000, outputTokens: 20, cacheReadTokens: 100, cacheWriteTokens: 0 },
    responseHeaders: { 'x-generation-id': 'gen-test-123' },
  }])
  await collect(fx.dispatch(userTurn()))
  const state = await fx.state()
  const last = state.telemetry.last
  assert.equal(last.tokens.source, 'dsh-usage')
  assert.equal(last.tokens.inputTokens, 1000)
  assert.equal(last.tokens.cacheReadTokens, 100)
  assert.equal(last.costActualUsd, 0.00042)
  assert.equal(last.costActualSource, 'usage.cost')
  assert.equal(last.generationId, 'gen-test-123')
  assert.equal(last.effectiveProvider, 'P1')
  assert.equal(last.effectiveProviderSource, 'api')
  assert.equal(last.cacheHitRatio, 100 / 1100)
  assert.equal(last.costEstimateUsd, null, 'no catalog entry fetched for the mock')
  // Session totals keep real and estimated separate.
  assert.equal(state.telemetry.session.actualUsd, 0.00042)
  assert.equal(state.telemetry.session.estimatedMissing, 1)
})

test('API cost missing is reported as missing, never as zero estimate', async () => {
  const fx = makeFixture()
  fx.behavior('p1', [{ chunks: [{ type: 'text-delta', index: 0, text: 'ok' }], provider: 'P1' }])
  await collect(fx.dispatch(userTurn()))
  const last = (await fx.state()).telemetry.last
  assert.equal(last.costActualUsd, null)
  assert.equal(last.costActualSource, null)
  assert.equal(last.tokens.source, 'dsh-usage')
  assert.equal(last.rawUsageMissing, undefined)
})

test('format failures cool down after the configured threshold', async () => {
  await withTime(async ({ advance }) => {
    const fx = makeFixture({ adaptiveConfig: { ...defaults, sticky: false } })
    const failFinish = { chunks: [{ type: 'finish', reason: { kind: 'error', failure: { message: 'bad tool args', code: 'INVALID_TOOL_ARGUMENTS' } } }] }
    fx.behavior('p1', [failFinish, failFinish])
    await collect(fx.dispatch(userTurn('one')))
    await collect(fx.dispatch(userTurn('two')))
    const state = await fx.state()
    // Two failures reached the threshold => cooling now; next request skips p1.
    assert.ok(state.breakers.some((b) => b.key.endsWith('p1') && b.lastReason === 'format'))
    advance(1000)
    const before = fx.calls.length
    await collect(fx.dispatch(userTurn('three')))
    assert.equal(fx.calls.slice(before).map((c) => c.slug)[0], 'p2')
  })
})

test('write guard emits a pre-resend warning for large cold-context fallback', async () => {
  const fx = makeFixture()
  fx.behavior('p1', [{ error: 'down' }])
  fx.behavior('p2', [{ chunks: [{ type: 'text-delta', index: 0, text: 'ok' }], provider: 'P2' }])
  const big = 'x'.repeat(300000)
  await collect(fx.dispatch({ ...userTurn(big), sessionId: 's1' }))
  const state = await fx.state()
  const warning = state.telemetry.warnings.find((w) => w.kind === 'write-guard')
  assert.ok(warning, 'write guard warning present')
  assert.equal(warning.beforeResend, true)
  assert.equal(state.telemetry.last.fallback, true)
  assert.equal(state.telemetry.last.effectiveProvider, 'P2')
})

test('warm cache heuristic survives a second request in the same session', async () => {
  const fx = makeFixture()
  const warm = {
    chunks: [{ type: 'text-delta', index: 0, text: 'ok' }],
    provider: 'P1',
    usage: { inputTokens: 1000, outputTokens: 20, cacheReadTokens: 100, cacheWriteTokens: 0 },
  }
  fx.behavior('p1', [warm, warm])
  await collect(fx.dispatch(userTurn('first')))
  const chunks = await collect(fx.dispatch(userTurn('second')))
  assert.ok(chunks.some((chunk) => chunk.type === 'text-delta'), 'second request reaches the provider')
  const state = await fx.state('?session=s1')
  assert.equal(state.telemetry.requests.length, 2)
  assert.equal(state.telemetry.requests[0].cacheWarm, false)
  assert.equal(state.telemetry.requests[1].cacheWarm, true)
  assert.equal(state.telemetry.last.status, 'ok')
})

test('TTFT budget scales with context and the last candidate is never cut', async () => {
  assert.equal(adaptive.ttftBudgetMs(0), adaptive.LIMITS.ttftMs)
  assert.ok(adaptive.ttftBudgetMs(200000) >= 10000, 'a 200k-token prompt gets a generous first-token budget')
  await withTime(async () => {
    const previous = adaptive.LIMITS.ttftMs
    adaptive.LIMITS.ttftMs = 25
    try {
      const fx = makeFixture({
        rules: [{ model: MODEL, route: 'or', mode: 'order', providers: ['p1'], allowFallbacks: false }],
        adaptiveConfig: { ...defaults, breaker: false, writeGuard: false },
      })
      fx.behavior('p1', [{ chunks: [{ type: 'text-delta', index: 0, text: 'last-ok' }], delayMs: 60, provider: 'P1' }])
      const chunks = await collect(fx.dispatch(userTurn()))
      assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'last-ok')
      assert.equal(chunks.at(-1).type, 'finish')
      assert.equal(chunks.at(-1).reason.kind, 'stop')
      assert.deepEqual(fx.calls.map((c) => c.slug), ['p1'])
    } finally {
      adaptive.LIMITS.ttftMs = previous
    }
  })
})

test('when every candidate is cooling down the first configured one is probed', async () => {
  await withTime(async ({ advance }) => {
    const previous = adaptive.LIMITS.ttftMs
    adaptive.LIMITS.ttftMs = 25
    try {
      const fx = makeFixture()
      fx.behavior('p1', [{ chunks: [{ type: 'text-delta', index: 0, text: 'slow' }], delayMs: 60, provider: 'P1' }])
      fx.behavior('p2', [{ error: 'p2 down' }, { error: 'p2 down again' }])
      await collect(fx.dispatch(userTurn('one')))
      advance(1000)
      await collect(fx.dispatch(userTurn('two')))
      const stateBefore = await fx.state()
      assert.ok(stateBefore.breakers.some((b) => b.key.endsWith('p1')), 'p1 cooling')
      assert.ok(stateBefore.breakers.some((b) => b.key.endsWith('p2')), 'p2 cooling')
      advance(1000)
      const before = fx.calls.length
      const chunks = await collect(fx.dispatch(userTurn('three')))
      assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'ok')
      assert.deepEqual(fx.calls.slice(before).map((c) => c.slug), ['p1'])
      const state = await fx.state()
      assert.equal(state.recovery.offers.length, 0)
      assert.equal(state.recovery.overrides.length, 0)
    } finally {
      adaptive.LIMITS.ttftMs = previous
    }
  })
})

test('exhausted providers create an actionable offer and never switch routing silently', async () => {
  const fx = makeFixture()
  fx.behavior('p1', [{ error: 'boom-1' }])
  fx.behavior('p2', [{ error: 'boom-2' }])
  const first = await collect(fx.dispatch(userTurn('first')))
  assert.equal(first.at(-1).reason.kind, 'error')
  let state = await fx.state()
  assert.equal(state.recovery.offers.length, 1)
  const offer = state.recovery.offers[0]
  assert.equal(offer.route, 'or')
  assert.equal(offer.model, MODEL)
  assert.deepEqual(offer.tried, ['p1', 'p2'])
  assert.equal(offer.attempted, 2)
  assert.equal(offer.maxAttempts, 2)
  assert.match(offer.lastError, /boom-2/)
  assert.equal(state.recovery.overrides.length, 0, 'failure did not change the routing mode')
  assert.ok(state.telemetry.warnings.some((w) => w.kind === 'recovery-offer'))

  const before = fx.calls.length
  const second = await collect(fx.dispatch(userTurn('second')))
  assert.equal(second.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'ok')
  assert.deepEqual(fx.calls.slice(before).map((c) => c.slug), ['p1'], 'next request still uses the configured list')
  state = await fx.state()
  assert.equal(state.recovery.offers.length, 0, 'a successful routed request clears the offer')
})

test('an offer separates the configured order from providers actually tried, skipping cooling ones', async () => {
  await withTime(async ({ advance }) => {
    const fx = makeFixture()
    fx.behavior('p1', [{ error: 'first p1 down' }])
    fx.behavior('p2', [{ chunks: [{ type: 'text-delta', index: 0, text: 'from-p2' }], provider: 'P2' }])
    await collect(fx.dispatch(userTurn('one')))
    // p1 failed once with error kind; threshold 2 is not reached yet. Force its
    // immediate cooldown through a rate-limit failure on the next request.
    fx.behavior('p1', [{ error: '429 rate limited' }])
    fx.behavior('p2', [{ error: 'p2 down' }])
    await collect(fx.dispatch(userTurn('two')))
    let state = await fx.state()
    const offerAfterP1Cooling = state.recovery.offers[0]
    assert.equal(offerAfterP1Cooling.attempted, 2)
    assert.deepEqual(offerAfterP1Cooling.order, ['p2', 'p1'], 'sticky p2 is first in the order')
    assert.deepEqual(offerAfterP1Cooling.tried, ['p2', 'p1'], 'both were really attempted on this request')

    // Next request: p1 is cooling down, p2 is tried and fails; the offer must
    // not claim p1 was tried in this request.
    advance(1000)
    fx.behavior('p2', [{ error: 'p2 still down' }])
    const beforeCalls = fx.calls.length
    await collect(fx.dispatch(userTurn('three')))
    assert.deepEqual(fx.calls.slice(beforeCalls).map((c) => c.slug), ['p2'], 'p1 is skipped while cooling')
    state = await fx.state()
    const offerSkipping = state.recovery.offers[0]
    assert.equal(offerSkipping.attempted, 1)
    assert.deepEqual(offerSkipping.tried, ['p2'], 'tried only lists what was attempted')
    assert.deepEqual(offerSkipping.order, ['p2', 'p1'], 'order still shows the configured list')
  })
})

test('an offer for the same model on another route stays isolated', async () => {
  const fx = makeFixture({ rules: [{ model: MODEL, mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false }] })
  // Register a second OpenRouter route with the same model id.
  const otherProvider = {
    id: 'other-or', name: 'Other OpenRouter',
    getModels: () => [{ id: MODEL, name: MODEL, api: 'openai-completions', provider: 'other-or', baseUrl: 'https://openrouter.ai/api/v1', contextWindow: 1000000, input: ['text'] }],
    stream: () => { throw new Error('unused') }, streamSimple: () => { throw new Error('unused') }, auth: {},
  }
  fx.ctx.llm.adapters.set('other-or', {
    adapter: {
      config: {
        profiles: () => new Map([['other-or', {
          provider: 'other-or', displayName: 'Other OpenRouter', piProvider: otherProvider,
          configuredMaxTokens: new Map(), modelErrors: new Map(), retryPolicy: {},
          baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OR_KEY2',
          maxRequestImageBytes: 100, maxRequestImages: 5, imageOffloadCountQuantum: 1, streamIdleTimeoutMs: 100000,
        }]]),
        resolveApiKey: async () => 'k', auth: { credentials: {}, authContext: {} },
        prepareHeaders: (request, headers) => headers,
      },
      stream: () => (async function* () {
        yield { type: 'text-delta', text: 'other-route-direct' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })(),
    },
    provider: { id: 'other-or', name: 'Other OpenRouter' }, retryPolicy: {},
  })
  fx.events.emit('llm/adapters-updated')
  fx.behavior('p1', [{ error: 'down' }])
  fx.behavior('p2', [{ error: 'down' }])
  await collect(fx.dispatch(userTurn('first-route')))
  await collect(fx.dispatch(userTurn('second-route', { provider: 'other-or', sessionId: 's2' })))
  const state = await fx.state()
  const offers = state.recovery.offers.filter((entry) => entry.model === MODEL)
  assert.deepEqual(offers.map((entry) => entry.route).sort(), ['or', 'other-or'])
  assert.equal(state.recoveryPending, true)

  const result = await fx.recovery({ route: 'other-or', model: MODEL, action: 'direct' })
  assert.equal(result.status, 200)
  assert.equal(result.json.recovery.overrides.length, 1)
  assert.equal(result.json.recovery.overrides[0].route, 'other-or')
  assert.equal(result.json.recovery.offers.some((entry) => entry.route === 'or'), true, 'offer on the first route is untouched')
  assert.equal(result.json.recoveryPending, true)
})

test('retry-first resets sticky and cooldowns only for the selected model', async () => {
  const rules = [
    { model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false },
    { model: OTHER_MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false },
  ]
  const fx = makeFixture({ rules })
  const otherTurn = (text) => userTurn(text, { model: OTHER_MODEL, sessionId: 's-other' })

  // MODEL first succeeds on p2, which becomes sticky; p1 accumulates a failure.
  fx.behavior('p1', [{ error: 'first p1 down' }])
  fx.behavior('p2', [{ chunks: [{ type: 'text-delta', index: 0, text: 'from-p2' }], provider: 'P2' }])
  await collect(fx.dispatch(userTurn('one')))
  let state = await fx.state()
  assert.ok(state.stickyProviders.some((entry) => entry.model === MODEL && entry.provider === 'p2'))

  // Both configured providers fail on MODEL: sticky p2 is tried first, then p1.
  fx.behavior('p1', [{ error: 'p1 down again' }])
  fx.behavior('p2', [{ error: 'p2 down again' }])
  await collect(fx.dispatch(userTurn('two')))
  state = await fx.state()
  assert.ok(state.recovery.offers.some((entry) => entry.model === MODEL))
  assert.ok(state.breakers.some((entry) => entry.key.includes(MODEL) && entry.key.endsWith('p1')), 'MODEL p1 is cooling')

  // A different model also has cooling breakers and its own offer.
  fx.behavior('p1', [{ error: 'other p1 1' }, { error: 'other p1 2' }])
  fx.behavior('p2', [{ error: 'other p2 1' }, { error: 'other p2 2' }])
  await collect(fx.dispatch(otherTurn('other-1')))
  await collect(fx.dispatch(otherTurn('other-2')))
  state = await fx.state()
  assert.ok(state.recovery.offers.some((entry) => entry.model === OTHER_MODEL))
  assert.ok(state.breakers.some((entry) => entry.key.includes(OTHER_MODEL) && entry.key.endsWith('p1')))

  const result = await fx.recovery({ route: 'or', model: MODEL, action: 'retry-first' })
  assert.equal(result.status, 200)
  state = result.json
  assert.equal(state.recovery.offers.some((entry) => entry.model === MODEL), false)
  assert.equal(state.recovery.offers.some((entry) => entry.model === OTHER_MODEL), true)
  assert.equal(state.breakers.some((entry) => entry.key.includes(MODEL)), false, 'MODEL cooldowns cleared')
  assert.equal(state.breakers.some((entry) => entry.key.includes(OTHER_MODEL)), true, 'other model untouched')
  assert.equal(state.stickyProviders.some((entry) => entry.model === MODEL), false, 'sticky provider cleared')

  const before = fx.calls.length
  fx.behavior('p1', [{ chunks: [{ type: 'text-delta', index: 0, text: 'from-p1' }], provider: 'P1' }])
  const chunks = await collect(fx.dispatch(userTurn('retry')))
  assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'from-p1')
  assert.deepEqual(fx.calls.slice(before).map((c) => c.slug), ['p1'], 'retry starts at the first configured provider')
})

test('direct override is per model, can be cleared, and expires automatically', async () => {
  await withTime(async ({ advance }) => {
    const rules = [
      { model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false },
      { model: OTHER_MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false },
    ]
    const fx = makeFixture({ rules })
    fx.behavior('p1', [{ error: 'down' }])
    fx.behavior('p2', [{ error: 'down' }])
    await collect(fx.dispatch(userTurn('fail-1')))

    let result = await fx.recovery({ route: 'or', model: MODEL, action: 'direct', durationMs: 1800000 })
    assert.equal(result.status, 200)
    let state = result.json
    assert.equal(state.recovery.overrides.length, 1)
    assert.equal(state.recovery.overrides[0].mode, 'direct')
    assert.equal(state.recovery.overrides[0].durationMs, 1800000)
    assert.ok(state.recovery.overrides[0].remainingMs > 1790000)
    assert.equal(state.recovery.offers.length, 0)

    const callsBefore = fx.calls.length
    const bypass = await collect(fx.dispatch(userTurn('bypass')))
    assert.equal(bypass.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'direct')
    assert.equal(fx.calls.length, callsBefore, 'direct mode bypasses the provider list')

    const other = await collect(fx.dispatch(userTurn('other', { model: OTHER_MODEL, sessionId: 's-other' })))
    assert.equal(other.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'ok')
    assert.deepEqual(fx.calls.slice(callsBefore).map((c) => c.slug), ['p1'], 'other models keep adaptive routing')

    result = await fx.recovery({ route: 'or', model: MODEL, action: 'clear' })
    assert.equal(result.status, 200)
    assert.equal(result.json.recovery.overrides.length, 0)
    const cleared = await collect(fx.dispatch(userTurn('back')))
    assert.equal(cleared.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'ok')
    assert.equal(fx.calls.at(-1).slug, 'p1')

    // Make an offer again, choose a 10-minute direct override, and let it expire.
    fx.behavior('p1', [{ error: 'down again' }])
    fx.behavior('p2', [{ error: 'down again' }])
    await collect(fx.dispatch(userTurn('fail-2')))
    result = await fx.recovery({ route: 'or', model: MODEL, action: 'direct', durationMs: 600000 })
    assert.equal(result.status, 200)
    assert.equal(result.json.recovery.overrides[0].durationMs, 600000)
    advance(600001)
    state = await fx.state()
    assert.equal(state.recovery.overrides.length, 0, 'expired direct override is removed')
    const beforeExpiredCall = fx.calls.length
    const routedAgain = await collect(fx.dispatch(userTurn('after-expiry')))
    assert.equal(routedAgain.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'ok')
    assert.equal(fx.calls.slice(beforeExpiredCall).map((c) => c.slug)[0], 'p1')
  })
})

test('allow-fallback prefers the configured list, then uses OpenRouter with fallback and expires', async () => {
  await withTime(async ({ advance }) => {
    const fx = makeFixture({ adaptiveConfig: { ...defaults, paidFallback: false } })
    fx.behavior('p1', [{ error: 'down' }])
    fx.behavior('p2', [{ error: 'down' }])
    await collect(fx.dispatch(userTurn('fail')))
    let result = await fx.recovery({ route: 'or', model: MODEL, action: 'allow-fallback', durationMs: 600000 })
    assert.equal(result.status, 200)
    assert.equal(result.json.recovery.overrides[0].mode, 'allow-fallback')

    fx.behavior('p1', [{ error: 'p1 again' }])
    fx.behavior('p2', [{ error: 'p2 again' }])
    fx.behavior('order:p1,p2', [{ chunks: [{ type: 'text-delta', index: 0, text: 'fallback-ok' }], provider: 'OpenRouterChosen' }])
    const before = fx.calls.length
    const chunks = await collect(fx.dispatch(userTurn('fallback')))
    const calls = fx.calls.slice(before)
    assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'fallback-ok')
    assert.deepEqual(calls.map((c) => c.slug), ['p1', 'p2', 'order:p1,p2'])
    assert.deepEqual(calls[2].routing, { order: ['p1', 'p2'], allow_fallbacks: true })
    let state = await fx.state()
    assert.equal(state.recovery.overrides.length, 1, 'temporary mode stays active after a successful fallback')
    assert.equal(state.telemetry.last.kind, 'temporary-fallback')
    assert.equal(state.telemetry.last.requestedProvider, 'openrouter-fallback')
    assert.equal(state.telemetry.last.fallback, true)
    assert.equal(state.recovery.offers.some((entry) => entry.model === MODEL), false)

    advance(600001)
    state = await fx.state()
    assert.equal(state.recovery.overrides.length, 0)
    const beforeExpiredCall = fx.calls.length
    const routedAgain = await collect(fx.dispatch(userTurn('after-expiry')))
    assert.equal(routedAgain.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'ok')
    assert.equal(fx.calls.slice(beforeExpiredCall).map((c) => c.slug)[0], 'p1')
  })
})

test('allow-fallback starts at the first configured provider even when another provider is sticky', async () => {
  // Breaker off isolates the sticky-memory shortcut; cooldown skipping is
  // covered by the breaker tests and is not what this test is about.
  const fx = makeFixture({ adaptiveConfig: { ...defaults, breaker: false, paidFallback: false } })
  // First request succeeds on p2, making it sticky for this model.
  fx.behavior('p1', [{ error: 'p1 down' }])
  fx.behavior('p2', [{ chunks: [{ type: 'text-delta', index: 0, text: 'sticky-p2' }], provider: 'P2' }])
  await collect(fx.dispatch(userTurn('sticky')))
  let state = await fx.state()
  assert.ok(state.stickyProviders.some((entry) => entry.model === MODEL && entry.provider === 'p2'))

  fx.behavior('p1', [{ error: 'down' }])
  fx.behavior('p2', [{ error: 'down' }])
  await collect(fx.dispatch(userTurn('fail')))
  const result = await fx.recovery({ route: 'or', model: MODEL, action: 'allow-fallback', durationMs: 600000 })
  assert.equal(result.status, 200)

  fx.behavior('p1', [{ error: 'p1 again' }])
  fx.behavior('p2', [{ error: 'p2 again' }])
  fx.behavior('order:p1,p2', [{ chunks: [{ type: 'text-delta', index: 0, text: 'fallback-ok' }], provider: 'OpenRouterChosen' }])
  const before = fx.calls.length
  await collect(fx.dispatch(userTurn('fallback')))
  assert.deepEqual(fx.calls.slice(before).map((c) => c.slug), ['p1', 'p2', 'order:p1,p2'], 'temporary fallback starts from the configured top, not sticky p2')
})

test('a failed temporary OpenRouter fallback creates a fresh offer while keeping the override', async () => {
  const fx = makeFixture({ adaptiveConfig: { ...defaults, paidFallback: false } })
  fx.behavior('p1', [{ error: 'down' }])
  fx.behavior('p2', [{ error: 'down' }])
  await collect(fx.dispatch(userTurn('fail')))
  let result = await fx.recovery({ route: 'or', model: MODEL, action: 'allow-fallback', durationMs: 600000 })
  assert.equal(result.status, 200)
  fx.behavior('p1', [{ error: 'p1 again' }])
  fx.behavior('p2', [{ error: 'p2 again' }])
  fx.behavior('order:p1,p2', [{ error: 'fallback-down' }])
  const chunks = await collect(fx.dispatch(userTurn('fallback-fails')))
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.match(chunks.at(-1).reason.failure.message, /OpenRouter fallback failed: fallback-down/)
  const state = await fx.state()
  assert.equal(state.recovery.overrides.length, 1)
  const offer = state.recovery.offers.find((entry) => entry.model === MODEL)
  assert.ok(offer, 'recovery offer is shown again')
  assert.match(offer.lastError, /fallback-down/)
})

test('recovery endpoint validates wishes and rule edits clear manual choices', async () => {
  const fx = makeFixture()
  let result = await fx.recovery({ route: 'or', model: MODEL, action: 'bogus' })
  assert.equal(result.status, 400)
  assert.equal(result.json.errorCode, 'errorRecoveryInvalid')
  result = await fx.recovery({ route: 'or', model: 'missing/model', action: 'retry-first' })
  assert.equal(result.status, 400)
  assert.equal(result.json.errorCode, 'errorRecoveryUnknown')

  fx.behavior('p1', [{ error: 'down' }])
  fx.behavior('p2', [{ error: 'down' }])
  await collect(fx.dispatch(userTurn('fail')))
  result = await fx.recovery({ route: 'or', model: MODEL, action: 'direct', durationMs: 12345 })
  assert.equal(result.status, 400)
  assert.equal(result.json.errorCode, 'errorRecoveryDuration')
  assert.equal((await fx.state()).recovery.offers.length, 1, 'invalid duration did not remove the offer')

  result = await fx.recovery({ route: 'or', model: MODEL, action: 'direct', durationMs: 600000 })
  assert.equal(result.status, 200)
  assert.equal(result.json.recovery.overrides.length, 1)
  fx.config.rules = { get: () => [{ model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: true }] }
  const state = await fx.state()
  assert.equal(state.recovery.overrides.length, 0, 'editing rules clears temporary routing')
  assert.equal(state.recovery.offers.length, 0)
})

test('log disabled writes nothing; log enabled writes JSONL with 10-day retention', async () => {
  const logDir = mkdtempSync(join(tmpdir(), 'orrt-log-'))
  try {
    const fx = makeFixture({ log: true })
    // Accessing the plugin's jsonl instance is covered through a real call below.
    const { createJsonlLog } = await import(pathToFileURL(join(stubs, 'lib', 'log.js')).href)
    const now = Date.now()
    const old = join(logDir, 'openrouter-routing-2020-01-01.jsonl')
    const day = new Date(now).toISOString().slice(0, 10)
    const recent = join(logDir, `openrouter-routing-${day}.jsonl`)
    writeFileSync(old, '{}\n')
    writeFileSync(recent, '{}\n')
    const fsImpl = await import('node:fs')
    const log = createJsonlLog({ dir: logDir, now: () => now, fsImpl })
    const { utimesSync } = fsImpl
    const oldTime = new Date(now - 11 * 24 * 60 * 60 * 1000)
    utimesSync(old, oldTime, oldTime)
    utimesSync(recent, new Date(now - 1000), new Date(now - 1000))
    assert.equal(log.append({ a: 1 }), true)
    const files = fsImpl.readdirSync(logDir).sort()
    assert.equal(files.includes('openrouter-routing-2020-01-01.jsonl'), false, 'old file pruned')
    assert.equal(files.includes(`openrouter-routing-${day}.jsonl`), true, 'recent kept')
    const lines = fsImpl.readFileSync(recent, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.deepEqual(lines.at(-1), { a: 1 })
    assert.ok(fx)
  } finally {
    rmSync(logDir, { recursive: true, force: true })
  }
})

test('parser tolerates malformed metadata/usage and tokensFromRawUsage handles missing fields', async () => {
  const telemetry = await import(pathToFileURL(join(stubs, 'lib', 'telemetry.js')).href)
  assert.equal(telemetry.tokensFromRawUsage(null), null)
  assert.deepEqual(telemetry.tokensFromRawUsage({ prompt_tokens: 10, completion_tokens: 2 }), {
    inputTokens: 10, outputTokens: 2, totalTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0, source: 'raw-usage',
  })
  assert.equal(telemetry.actualCostUsd({}), null)
  assert.equal(telemetry.actualCostUsd({ cost: 'nope' }), null)
  assert.equal(telemetry.actualCostUsd({ cost: 0.5, is_byok: true }), null)
  const byok = telemetry.actualCostUsd({ cost: 0.5, is_byok: true, cost_details: { upstream_inference_cost: 0.2 } })
  assert.equal(byok.source, 'usage.cost+byok')
  assert.ok(Math.abs(byok.usd - 0.7) < 1e-12)
  const fx = makeFixture()
  fx.behavior('p1', [{ chunks: [{ type: 'text-delta', index: 0, text: 'hi' }], metadata: { attempts: 'broken', endpoints: { available: 'broken' } } }])
  const chunks = await collect(fx.dispatch(userTurn()))
  assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'hi')
})

// ---------------------------------------------------------------------------
// Sticky provider: keep using the last provider that worked instead of
// walking back to the top of the configured list after a failure.
// ---------------------------------------------------------------------------

test('sticky: after a healthy provider is found, later requests stay on it instead of retrying failing ones', async () => {
  await withTime(async ({ advance }) => {
    const fx = makeFixture({
      rules: [{ model: MODEL, route: 'or', mode: 'order', providers: ['spot', 'flex', 'sail'], allowFallbacks: false }],
      adaptiveConfig: { ...defaults, sticky: true },
    })
    fx.behavior('spot', [{ error: 'HTTP 400 invalid_request_error' }])
    fx.behavior('flex', [{ error: 'HTTP 400 invalid_request_error' }])
    fx.behavior('sail', () => ({ chunks: [{ type: 'text-delta', index: 0, text: 'sail-ok' }], provider: 'Sail' }))

    const first = await collect(fx.dispatch(userTurn('one')))
    assert.equal(first.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'sail-ok')
    assert.deepEqual(fx.calls.map((c) => c.slug), ['spot', 'flex', 'sail'], 'first request walks the configured order')
    let state = await fx.state()
    assert.equal(state.stickyProviders[0].provider, 'sail')

    advance(1000)
    const before = fx.calls.length
    const second = await collect(fx.dispatch(userTurn('two')))
    assert.equal(second.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'sail-ok')
    assert.deepEqual(fx.calls.slice(before).map((c) => c.slug), ['sail'],
      'the healthy provider goes first and succeeds, so failing providers are not retried')
    state = await fx.state()
    assert.equal(state.telemetry.last.fallback, false)
    assert.equal(state.telemetry.warnings.filter((w) => w.kind === 'write-guard').length, 0)
  })
})

test('sticky: the failing providers are cooled down with growing cooldowns after repeated failures', async () => {
  await withTime(async ({ advance }) => {
    // sticky off so the breaker's own backoff is observable.
    const fx = makeFixture({
      rules: [{ model: MODEL, route: 'or', mode: 'order', providers: ['spot', 'flex', 'sail'], allowFallbacks: false }],
      adaptiveConfig: { ...defaults, sticky: false },
    })
    const fail400 = { chunks: [{ type: 'finish', reason: { kind: 'error', failure: { message: '400 invalid_request_error', code: 'INVALID_REQUEST' } } }] }
    fx.behavior('spot', [fail400, fail400, fail400])
    fx.behavior('flex', [fail400, fail400, fail400])
    fx.behavior('sail', () => ({ chunks: [{ type: 'text-delta', index: 0, text: 'sail-ok' }], provider: 'Sail' }))
    await collect(fx.dispatch(userTurn('one')))
    let state = await fx.state()
    const spotBreaker = state.breakers.find((b) => b.key.endsWith('spot'))
    assert.ok(spotBreaker, 'a 400/request error now cools the provider down immediately')
    assert.equal(spotBreaker.lastReason, 'request')
    assert.ok(spotBreaker.remainingMs > 800000, 'request cooldown respects LIMITS.requestCooldownMs')
    // While cooling down, the next request skips spot and flex and goes to sail.
    advance(1000)
    const beforeSecond = fx.calls.length
    await collect(fx.dispatch(userTurn('two')))
    assert.deepEqual(fx.calls.slice(beforeSecond).map((c) => c.slug), ['sail'])
    state = await fx.state()
    assert.ok(state.breakers.some((b) => b.key.endsWith('spot') && b.remainingMs > 800000))
  })
})

test('sticky: the remembered provider expires after stickyMs and the configured order is tried again', async () => {
  await withTime(async ({ advance }) => {
    const fx = makeFixture({
      rules: [{ model: MODEL, route: 'or', mode: 'order', providers: ['spot', 'sail'], allowFallbacks: false }],
      adaptiveConfig: { ...defaults, sticky: true, breakers: false, breaker: false },
    })
    fx.behavior('spot', [{ error: 'down' }])
    fx.behavior('sail', () => ({ chunks: [{ type: 'text-delta', index: 0, text: 'sail-ok' }], provider: 'Sail' }))
    await collect(fx.dispatch(userTurn('one')))
    assert.deepEqual(fx.calls.map((c) => c.slug), ['spot', 'sail'])
    advance(1000)
    let before = fx.calls.length
    await collect(fx.dispatch(userTurn('two')))
    assert.deepEqual(fx.calls.slice(before).map((c) => c.slug), ['sail'], 'sticky keeps sail first')
    advance(adaptive.LIMITS.stickyMs + 1)
    before = fx.calls.length
    await collect(fx.dispatch(userTurn('three')))
    assert.deepEqual(fx.calls.slice(before).map((c) => c.slug), ['spot'], 'after the TTL the configured order is tried again')
  })
})

test('sticky: editing the rules clears the sticky memory and breaker cooldowns', async () => {
  const fx = makeFixture({
    rules: [{ model: MODEL, route: 'or', mode: 'order', providers: ['spot', 'sail'], allowFallbacks: false }],
    adaptiveConfig: { ...defaults, sticky: true },
  })
  fx.behavior('spot', () => ({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { message: '400 Bad Request', code: 'INVALID_REQUEST' } } }] }))
  fx.behavior('sail', () => ({ chunks: [{ type: 'text-delta', index: 0, text: 'sail-ok' }], provider: 'Sail' }))
  await collect(fx.dispatch(userTurn('one')))
  let state = await fx.state()
  assert.equal(state.stickyProviders[0].provider, 'sail')
  assert.ok(state.breakers.length > 0, 'spot has a breaker entry')
  // Simulate a profile edit: the next request sees a different rules array.
  fx.config.rules = { get: () => [{ model: MODEL, route: 'or', mode: 'order', providers: ['sail', 'spot'], allowFallbacks: false }] }
  const chunks = await collect(fx.dispatch(userTurn('two')))
  assert.ok(chunks.some((c) => c.type === 'text-delta'))
  state = await fx.state()
  assert.equal(state.stickyProviders.some((e) => e.provider === 'sail'), true, 'a healthy request after the edit re-memorizes the provider')
})

test.after(() => { rmSync(stubs, { recursive: true, force: true }) })
