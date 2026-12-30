/**
 * Public provider-health tests. `fetch` is replaced by an in-memory fake that
 * records every URL and method, so there is no network, no key and above all
 * no chat-completions request. Timers are injected through the scheduler's
 * pure helper for the interval test; the mounted plugin is inspected with the
 * state endpoint and its test-only checkHealth() handle.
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
const stubs = mkdtempSync(join(tmpdir(), 'orrt-health-'))

function installStubs() {
  const stubModules = join(stubs, 'node_modules')
  mkdirSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai'), { recursive: true })
  mkdirSync(join(stubModules, '@deepseek-ai', 'schemastery'), { recursive: true })
  writeFileSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-llm-pi-ai', type: 'module', exports: { '.': './index.js' } }))
  writeFileSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai', 'index.js'), 'export class PiAiAdapter { constructor(config) { this.config = config } async listModels() { return [] } }\n')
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
const health = await import(pathToFileURL(join(stubs, 'lib', 'health.js')).href)
test.after(() => { rmSync(stubs, { recursive: true, force: true }) })

const MODEL = 'deepseek/deepseek-v4.1-flash-1214'
const defaults = { enabled: true, cache: true, grace: true, breaker: true, writeGuard: true, paidFallback: false }

function makeEndpoint(tag, extra = {}) {
  return {
    tag,
    provider_name: tag.split('/')[0],
    status: 0,
    uptime_last_5m: 100,
    uptime_last_30m: 99.5,
    uptime_last_1d: 99.9,
    quantization: 'fp8',
    ...extra,
  }
}

function makeHealthPayload(model, endpoints) {
  return { data: { id: model, endpoints } }
}

function makeFixture({ rules, healthCheck = true, enabled = true, sidebar = true } = {}) {
  const calls = []
  const effects = []
  const events = new EventEmitter()
  const routes = new Map()
  const webServer = { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } }
  const llm = {
    adapters: new Map(),
    registerAdapter() { return () => {} },
    stream() { throw new Error('llm.stream must not be called by a health check') },
  }
  const config = {
    enabled: { get: () => enabled },
    rules: { get: () => rules ?? [{ model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false }] },
    adaptive: defaults,
    sidebar,
    log: false,
    healthCheck,
    language: 'auto',
  }
  const ctx = {
    llm,
    logger: { warn() {} },
    get: (name) => (name === 'llm' ? llm : name === 'webServer' ? webServer : undefined),
    effect: (fn) => {
      const dispose = fn()
      const runner = () => { if (typeof dispose === 'function') dispose() }
      effects.push(runner)
      return runner
    },
    on: (name, handler) => { events.on(name, handler); return () => events.off('llm/adapters-updated', handler) },
    inject: (_deps, callback) => { callback(ctx) },
    fiber: {},
  }
  const handle = plugin.apply(ctx, config)
  return {
    calls, events, routes, config, handle, llm,
    dispose() { for (const effect of effects) effect() },
    async state() {
      const route = routes.get('/api/openrouter-routing/state')
      let body = ''
      await route.handler({ method: 'GET', url: '/api/openrouter-routing/state' }, { writeHead() {}, end(value) { body = value } })
      return JSON.parse(body)
    },
    async healthRoute(method = 'GET', body) {
      const route = routes.get('/api/openrouter-routing/health')
      let status = 0
      let responseBody = ''
      const req = {
        method, url: '/api/openrouter-routing/health',
        on(event, handler) {
          if (event === 'data' && body !== undefined) handler(Buffer.from(JSON.stringify(body)))
          if (event === 'end') handler()
          return req
        },
        destroy() {},
      }
      await route.handler(req, { writeHead(code) { status = code }, end(value) { responseBody = value ?? '' } })
      return { status, json: responseBody ? JSON.parse(responseBody) : undefined }
    },
  }
}

let fetchImpl = async (url) => { throw new Error('unexpected fetch: ' + url) }
const realFetch = globalThis.fetch
globalThis.fetch = async (url, options) => {
  fetchCalls.push({ url: String(url), method: options?.method ?? 'GET' })
  return fetchImpl(url, options)
}
const fetchCalls = []

test.beforeEach(() => {
  fetchCalls.length = 0
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => makeHealthPayload(MODEL, []) })
})

test.after(() => { globalThis.fetch = realFetch })

test('parses public endpoint metadata and treats null uptime as unknown', () => {
  const endpoints = health.parseHealthEndpoints(makeHealthPayload(MODEL, [
    makeEndpoint('p1'),
    makeEndpoint('p2', { uptime_last_5m: null, uptime_last_30m: null, uptime_last_1d: 99.9 }),
    makeEndpoint('p3', { status: -1, uptime_last_5m: null, uptime_last_30m: null, uptime_last_1d: null }),
    makeEndpoint('p1', { uptime_last_1d: 1 }), // duplicate tag: first wins
  ]))
  assert.deepEqual(endpoints.map((entry) => entry.slug), ['p1', 'p2', 'p3'])
  assert.equal(endpoints[0].status, 0)
  assert.equal(endpoints[0].uptime5m, 100)
  assert.equal(endpoints[0].provider, 'p1')
  assert.equal(endpoints[1].uptime5m, null)
  assert.equal(endpoints[1].uptime30m, null)
  assert.equal(endpoints[2].status, -1)
  assert.equal(endpoints[2].uptime1d, null)
})

test('matches whole-provider slugs to their endpoints but not to a prefix-sharing provider', () => {
  const endpoints = [
    { slug: 'fireworks/spot/flex' }, { slug: 'fireworks/flex' }, { slug: 'fireworks-extra/flex' },
    { slug: 'sail-research/fp4' }, { slug: 'baidu' },
  ].map((entry) => ({ ...entry, status: 0 }))
  const matched = health.matchConfiguredProviders(endpoints, ['fireworks/spot/flex', 'fireworks', 'sail-research/fp4', 'baidu', 'missing'])
  assert.deepEqual(matched.map((entry) => entry.slug), ['fireworks/spot/flex', 'fireworks', 'sail-research/fp4', 'baidu', 'missing'])
  assert.deepEqual(matched[0].endpoints.map((entry) => entry.slug), ['fireworks/spot/flex'])
  assert.deepEqual(matched[1].endpoints.map((entry) => entry.slug), ['fireworks/flex', 'fireworks/spot/flex'])
  assert.deepEqual(matched[4].endpoints, [])
})

test('aggregates a multi-endpoint provider using the worst reported value and keeps unknown as null', () => {
  const worst = health.aggregateHealthEndpoints([
    { status: 0, uptime5m: 100, uptime30m: 99, uptime1d: 99.9 },
    { status: -1, uptime5m: 80, uptime30m: 70.5, uptime1d: 95 },
  ])
  assert.equal(worst.status, -1)
  assert.equal(worst.uptime5m, 80)
  assert.equal(worst.uptime30m, 70.5)
  assert.equal(worst.uptime1d, 95)
  assert.equal(worst.endpointCount, 2)
  const withUnknown = health.aggregateHealthEndpoints([
    { status: 0, uptime5m: 100, uptime30m: 99, uptime1d: 99.9 },
    { status: null, uptime5m: null, uptime30m: 70, uptime1d: null },
  ])
  assert.equal(withUnknown.status, null, 'an unknown status is never reported as operational')
  assert.equal(withUnknown.uptime5m, null, 'a missing sibling value makes that series unknown')
  assert.equal(withUnknown.uptime30m, 70, 'only the series with a missing value is unknown')
  assert.equal(withUnknown.uptime1d, null)
  assert.deepEqual(health.aggregateHealthEndpoints([]), {
    status: null, uptime5m: null, uptime30m: null, uptime1d: null, endpointCount: 0,
  })
})

test('trend compares only the last two reported 30-minute samples', () => {
  assert.equal(health.trendOfUptime([{ uptime30m: 99 }]), null, 'one sample has no trend')
  assert.equal(health.trendOfUptime([{ uptime30m: null }, { uptime30m: 99 }]), null, 'missing previous value has no trend')
  assert.equal(health.trendOfUptime([{ uptime30m: 99 }, { uptime30m: null }]), null, 'missing latest value has no trend')
  assert.equal(health.trendOfUptime([{ uptime30m: 99 }, { uptime30m: 80 }]), 'down')
  assert.equal(health.trendOfUptime([{ uptime30m: 80 }, { uptime30m: 99 }]), 'up')
  assert.equal(health.trendOfUptime([{ uptime30m: 99 }, { uptime30m: 99.02 }]), 'stable')
})

test('history keeps at most eight samples per key and a bounded number of keys', () => {
  const history = new Map()
  for (let i = 0; i < 12; i += 1) health.recordHealthSample(history, 'k', { at: i, uptime30m: i })
  assert.equal(history.get('k').length, health.HEALTH_HISTORY_LIMIT)
  assert.equal(history.get('k')[0].at, 4)
  assert.equal(history.get('k').at(-1).at, 11)
  for (let i = 0; i < 10; i += 1) health.recordHealthSample(history, `key-${i}`, { at: i }, { maxKeys: 3 })
  assert.equal(history.size, 3)
  assert.deepEqual([...history.keys()], ['key-7', 'key-8', 'key-9'])
  assert.equal(health.manualCooldownRemainingMs(1000, 4000, 15000), 12000)
  assert.equal(health.manualCooldownRemainingMs(1000, 20000, 15000), 0)
  assert.equal(health.manualCooldownRemainingMs(null, 20000, 15000), 0)
})

test('parses public catalog prices as USD per token and diffs only reported fields', () => {
  const parsed = health.parsePricing({ prompt: '0.000000028', completion: '0.00000015', input_cache_read: '0.000000018', discount: 0 })
  assert.equal(parsed.prompt, 0.000000028)
  assert.equal(parsed.completion, 0.00000015)
  assert.equal(parsed.cacheRead, 0.000000018)
  assert.equal(parsed.cacheWrite, null)
  assert.equal(health.hasPricing(parsed), true)
  assert.equal(health.hasPricing(health.parsePricing(null)), false)
  const changes = health.diffPricing(
    { prompt: 0.000000028, completion: 0.00000015, cacheRead: 0.000000018, cacheWrite: null },
    { prompt: 0.000000030, completion: 0.00000015, cacheRead: null, cacheWrite: 0.00000002 },
  )
  assert.deepEqual(changes, [{ field: 'prompt', before: 0.000000028, after: 0.000000030 }])
  assert.deepEqual(health.diffPricing(null, parsed), [])
})

test('merges price baselines without letting a missing field erase a known price', () => {
  const previous = health.parsePricing({ prompt: '0.000000028', completion: '0.00000015', input_cache_read: '0.000000018' })
  const merged = health.mergePricing(previous, health.parsePricing({ prompt: '0.000000030' }))
  assert.equal(merged.prompt, 0.000000030)
  assert.equal(merged.completion, 0.00000015)
  assert.equal(merged.cacheRead, 0.000000018)
  assert.equal(merged.cacheWrite, null)
})

test('the health endpoint detects a catalog price change between checks as a warning only', async () => {
  let prompt = '0.000000028'
  fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => makeHealthPayload(MODEL, [
      makeEndpoint('p1', { pricing: { prompt, completion: '0.00000015', input_cache_read: '0.000000018' } }),
    ]),
  })
  const fx = makeFixture()
  const first = await fx.handle.checkHealth()
  assert.deepEqual(first.priceChanges, [], 'first observation is a baseline, not a change')
  assert.equal(first.models[0].providers[0].endpoints[0].pricing.prompt, 0.000000028)
  prompt = '0.000000035'
  const second = await fx.handle.checkHealth()
  assert.equal(second.priceChanges.length, 1)
  const change = second.priceChanges[0]
  assert.equal(change.route, 'or')
  assert.equal(change.model, MODEL)
  assert.equal(change.slug, 'p1')
  assert.deepEqual(change.changes, [{ field: 'prompt', before: 0.000000028, after: 0.000000035 }])
  assert.equal(change.pricing.completion, 0.00000015, 'unchanged fields keep the last value')
  const state = await fx.state()
  assert.deepEqual(state.breakers, [], 'price monitoring never feeds the breaker')
  assert.equal(state.recovery.offers.length, 0)
  assert.equal(state.recovery.overrides.length, 0)
  assert.deepEqual(state.rules, [{
    model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false,
  }])
  const again = await fx.handle.checkHealth()
  assert.equal(again.priceChanges.length, 1, 'no change on a repeated identical catalog')
  fx.handle.stopHealth()
})

test('a price change on one model does not report other models, and missing pricing is ignored', async () => {
  const rules = [
    { model: MODEL, route: 'or', mode: 'order', providers: ['p1'], allowFallbacks: false },
    { model: 'other/model', route: 'or', mode: 'order', providers: ['x'], allowFallbacks: false },
  ]
  let price = '0.00000001'
  fetchImpl = async (url) => ({
    ok: true, status: 200,
    json: async () => url.includes('other/model')
      ? makeHealthPayload('other/model', [makeEndpoint('x', { pricing: { prompt: '0.00000002' } })])
      : makeHealthPayload(MODEL, [makeEndpoint('p1', { pricing: { prompt: price } })]),
  })
  const fx = makeFixture({ rules })
  await fx.handle.checkHealth()
  price = '0.00000002'
  const snapshot = await fx.handle.checkHealth()
  assert.equal(snapshot.priceChanges.length, 1)
  assert.equal(snapshot.priceChanges[0].model, MODEL)
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [makeEndpoint('p1')]) })
  const noPricing = await fx.handle.checkHealth()
  assert.equal(noPricing.priceChanges.length, 1, 'missing pricing neither adds nor erases a change')
  assert.equal(noPricing.models[0].providers[0].endpoints[0].pricing.prompt, null)
  fx.handle.stopHealth()
})

test('the health endpoint enforces the manual cooldown on the server and reports remaining time', async () => {
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [makeEndpoint('p1')]) })
  const fx = makeFixture()
  await new Promise((resolve) => setTimeout(resolve, 10))
  const burstStart = fetchCalls.length
  const first = await fx.healthRoute()
  assert.equal(first.status, 200)
  const countAfterFirst = fetchCalls.length
  const second = await fx.healthRoute()
  const third = await fx.healthRoute()
  assert.equal(second.status, 429)
  assert.equal(third.status, 429)
  assert.equal(second.json.errorCode, 'errorHealthCooldown')
  assert.equal(second.json.errorParams.seconds >= 1, true)
  assert.equal(second.json.retryAfterMs > 0, true)
  assert.equal(second.json.cooldownRemainingMs > 0, true)
  assert.equal(fetchCalls.length, countAfterFirst, 'repeated clicks do not reach the public API')
  assert.equal(fetchCalls.length - burstStart <= 1, true)
  const state = await fx.state()
  assert.equal(state.health.cooldownRemainingMs > 0, true)
  assert.equal(state.health.cooldownMs, 15000)
  fx.handle.stopHealth()
})

test('sidebar:false stops background polling and manual checks while routing stays enabled', async () => {
  const fx = makeFixture({ sidebar: false })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(fetchCalls.length, 0, 'no background metadata fetch without a visible panel')
  const state = await fx.state()
  assert.equal(state.enabled, true)
  assert.equal(state.health.enabled, true)
  assert.equal(state.health.sidebar, false)
  assert.equal(state.health.background, false)
  assert.equal(state.health.nextCheckAt, null)
  const route = await fx.healthRoute()
  assert.equal(route.status, 200)
  assert.equal(route.json.enabled, true)
  assert.equal(fetchCalls.length, 0)
  assert.deepEqual(state.rules[0].providers, ['p1', 'p2'], 'routing rule untouched')
  fx.handle.stopHealth()
})

test('turning sidebar off stops the scheduled poll; turning it back on resumes', async () => {
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [makeEndpoint('p1')]) })
  const fx = makeFixture()
  await fx.handle.checkHealth()
  const count = fetchCalls.length
  fx.config.sidebar = false
  fx.events.emit('config/update')
  await new Promise((resolve) => setTimeout(resolve, 20))
  const off = await fx.state()
  assert.equal(off.health.background, false)
  assert.equal(off.health.nextCheckAt, null)
  assert.equal(fetchCalls.length, count, 'no fetch once the UI is hidden')
  fx.config.sidebar = true
  fx.events.emit('config/update')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(fetchCalls.length > count, true, 'visible UI triggers a fresh check')
  fx.handle.stopHealth()
})

test('health is scoped by route+model and keeps same-model rules on different routes separate', async () => {
  const rules = [
    { model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false },
    { model: MODEL, route: 'alt', mode: 'only', providers: ['p2'], allowFallbacks: false },
  ]
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [makeEndpoint('p1'), makeEndpoint('p2')]) })
  const fx = makeFixture({ rules })
  const snapshot = await fx.handle.checkHealth()
  assert.equal(snapshot.models.length, 2)
  const byRoute = new Map(snapshot.models.map((entry) => [entry.route, entry]))
  assert.deepEqual(byRoute.get('or').providers.map((entry) => entry.slug), ['p1', 'p2'])
  assert.deepEqual(byRoute.get('alt').providers.map((entry) => entry.slug), ['p2'])
  assert.equal(fetchCalls.every((entry) => entry.url.endsWith(`/models/${MODEL}/endpoints`)), true)
  assert.equal(snapshot.models.every((entry) => entry.model === MODEL), true)
  fx.handle.stopHealth()
})

test('short history produces a trend on later checks and never alters routing or recovery', async () => {
  const values = [95, 80, 82]
  fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => makeHealthPayload(MODEL, [
      makeEndpoint('p1', { uptime_last_30m: values.shift() ?? 82 }),
    ]),
  })
  const fx = makeFixture()
  const first = await fx.handle.checkHealth()
  assert.equal(first.models[0].providers[0].summary.trend, null, 'no arrow with a single sample')
  assert.equal(first.models[0].providers[0].endpoints[0].trend, null)
  const second = await fx.handle.checkHealth()
  assert.equal(second.models[0].providers[0].summary.trend, 'down')
  assert.equal(second.models[0].providers[0].endpoints[0].trend, 'down')
  assert.equal(second.models[0].providers[0].summary.samples, 2)
  const third = await fx.handle.checkHealth()
  assert.equal(third.models[0].providers[0].summary.trend, 'up')
  assert.equal(third.models[0].providers[0].endpoints[0].trend, 'up')
  const state = await fx.state()
  assert.equal(state.recovery.offers.length, 0)
  assert.equal(state.recovery.overrides.length, 0)
  assert.deepEqual(state.breakers, [])
  assert.deepEqual(state.rules, [{
    model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false,
  }])
  fx.handle.stopHealth()
})

test('updating a rule or disabling the plugin clears the in-memory health history', async () => {
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [makeEndpoint('p1')]) })
  const rules = [{ model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false }]
  const fx = makeFixture({ rules })
  await fx.handle.checkHealth()
  await fx.handle.checkHealth()
  let state = await fx.state()
  assert.equal(state.health.models[0].providers[0].summary.samples, 2)
  fx.config.rules = { get: () => [{ ...rules[0], providers: ['p1'] }] }
  fx.events.emit('llm/adapters-updated')
  await new Promise((resolve) => setTimeout(resolve, 30))
  state = await fx.state()
  assert.equal(state.health.models[0].providers[0].summary.samples <= 1, true, 'history was reset on the rule change')
  fx.dispose()
})

test('scheduler runs immediately, repeats at the injected interval and stops cleanly', () => {
  const calls = []
  const timers = []
  const cleared = []
  const fakeSetInterval = (fn, ms) => { const handle = { fn, ms }; timers.push(handle); return handle }
  const fakeClearInterval = (handle) => { cleared.push(handle) }
  const scheduler = health.startHealthScheduler({
    run: () => { calls.push('run') },
    setIntervalFn: fakeSetInterval,
    clearIntervalFn: fakeClearInterval,
  })
  assert.equal(health.HEALTH_INTERVAL_MS, 15 * 60 * 1000)
  assert.equal(calls.length, 1, 'runs at startup')
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, 15 * 60 * 1000)
  timers[0].fn()
  timers[0].fn()
  assert.equal(calls.length, 3, 'repeats on each interval tick')
  scheduler.stop()
  assert.equal(cleared.length, 1)
  timers[0].fn()
  assert.equal(calls.length, 3, 'stopped scheduler ignores a late tick')
  scheduler.stop()
  assert.equal(cleared.length, 1, 'stop is idempotent')
})

test('a throwing check does not escape the scheduler', () => {
  const timers = []
  const scheduler = health.startHealthScheduler({
    run: () => { throw new Error('boom') },
    setIntervalFn: (fn) => { timers.push(fn); return { unref() {} } },
    clearIntervalFn() {},
  })
  timers[0]()
  scheduler.stop()
})

test('plugin starts the free check immediately and only fetches public metadata GETs', async () => {
  fetchImpl = async (url) => ({ ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [makeEndpoint('p1'), makeEndpoint('p2')]) })
  const fx = makeFixture()
  const state = await fx.state()
  assert.equal(state.health.enabled, true)
  assert.equal(state.health.intervalMs, 900000)
  await fx.handle.checkHealth()
  for (let i = 0; i < 50 && fetchCalls.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.ok(fetchCalls.length >= 1, 'the startup check made a public GET')
  assert.equal(fetchCalls.every((entry) => entry.method === 'GET'), true)
  assert.equal(fetchCalls.every((entry) => entry.url === 'https://openrouter.ai/api/v1/models/deepseek/deepseek-v4.1-flash-1214/endpoints' || entry.url.startsWith('https://openrouter.ai/api/v1/models/')), true)
  assert.equal(fetchCalls.some((entry) => /chat\/completions|generation/i.test(entry.url)), false, 'no generation request')
  const after = await fx.handle.checkHealth()
  assert.equal(after.checkedAt > 0, true)
  assert.equal(after.models.length, 1)
  assert.equal(after.models[0].model, MODEL)
  assert.deepEqual(after.models[0].providers.map((entry) => entry.slug), ['p1', 'p2'])
  assert.equal(after.models[0].providers[0].health, 'reported')
  assert.equal(after.models[0].providers[0].endpoints[0].uptime30m, 99.5)
  fx.handle.stopHealth()
})

test('health state is reported by /state and /health and does not alter routing or policy', async () => {
  fetchImpl = async (url) => ({ ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [
    makeEndpoint('p1', { status: -1, uptime_last_5m: null, uptime_last_30m: null, uptime_last_1d: 99 }),
  ]) })
  const fx = makeFixture()
  await fx.handle.checkHealth()
  const state = await fx.state()
  assert.equal(state.health.checkedAt > 0, true)
  const p1 = state.health.models[0].providers[0].endpoints[0]
  assert.equal(p1.status, -1)
  assert.equal(p1.uptime5m, null)
  assert.equal(p1.uptime1d, 99)
  assert.equal(state.enabled, true)
  assert.deepEqual(state.rules, [{
    model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false,
  }], 'rules unchanged')
  assert.deepEqual(state.breakers, [], 'health does not feed or reset the breaker')
  assert.equal(state.recovery.offers.length, 0)
  assert.equal(state.recovery.overrides.length, 0)
  const route = await fx.healthRoute()
  assert.equal(route.status, 200)
  assert.equal(route.json.models[0].providers[0].slug, 'p1')
  const post = await fx.healthRoute('POST')
  assert.equal(post.status, 405)
  fx.handle.stopHealth()
})

test('health check disabled makes no fetch and reports disabled while routing stays enabled', async () => {
  const fx = makeFixture({ healthCheck: false })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(fetchCalls.length, 0)
  const state = await fx.state()
  assert.equal(state.health.enabled, false)
  assert.equal(state.enabled, true)
  const route = await fx.healthRoute()
  assert.equal(route.status, 200)
  assert.equal(route.json.enabled, false)
  assert.equal(fetchCalls.length, 0)
  fx.handle.stopHealth()
})

test('an OpenRouter metadata error is reported with its message without breaking state', async () => {
  fetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) })
  const fx = makeFixture()
  const snapshot = await fx.handle.checkHealth()
  assert.match(snapshot.error ?? '', /HTTP 503/)
  assert.equal(snapshot.models[0].error.includes('503'), true)
  assert.deepEqual(snapshot.models[0].providers[0].endpoints, [])
  fx.handle.stopHealth()
})

test('an invalid catalog payload is an error for that model only', async () => {
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: {} }) })
  const fx = makeFixture()
  const snapshot = await fx.handle.checkHealth()
  assert.match(snapshot.models[0].error, /did not return endpoints/)
  fx.handle.stopHealth()
})

test('a rule/model edit refreshes the health targets and config healthCheck off stops the scheduler', async () => {
  const rules = [{ model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false }]
  const fx = makeFixture({ rules })
  await fx.handle.checkHealth()
  const before = await fx.state()
  assert.deepEqual(before.health.models.map((entry) => entry.model), [MODEL])
  // Add a concrete second model and a wildcard rule: only concrete models are queried.
  fx.config.rules = { get: () => [
    ...rules,
    { model: 'other/model', route: 'or', mode: 'order', providers: ['x'], allowFallbacks: false },
    { model: 'wildcard/*', route: 'or', mode: 'order', providers: ['y'], allowFallbacks: false },
  ] }
  fx.events.emit('llm/adapters-updated')
  // Wait for the immediate re-check triggered by the topology change to finish.
  let after = await fx.state()
  for (let i = 0; i < 200 && (after.health.checking || after.health.models.length < 2); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    after = await fx.state()
  }
  assert.deepEqual(after.health.models.map((entry) => entry.model).sort(), ['other/model', MODEL].sort())
  assert.equal(fetchCalls.some((entry) => entry.url.includes('wildcard')), false, 'wildcard model not queried')
  // Disable the health check specifically; routing stays on and no new fetch runs.
  fx.config.healthCheck = false
  const count = fetchCalls.length
  fx.events.emit('llm/adapters-updated')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(fetchCalls.length, count)
  const disabled = await fx.state()
  assert.equal(disabled.health.enabled, false)
  assert.equal(disabled.enabled, true)
  fx.handle.stopHealth()
})

test('changing the configured providers for a model refetches its health report immediately', async () => {
  const rules = [{ model: MODEL, route: 'or', mode: 'order', providers: ['p1', 'p2'], allowFallbacks: false }]
  let gate = null
  fetchImpl = async () => {
    if (gate !== null) await gate
    return {
      ok: true, status: 200,
      json: async () => makeHealthPayload(MODEL, [makeEndpoint('p1'), makeEndpoint('p2'), makeEndpoint('p3')]),
    }
  }
  const fx = makeFixture({ rules })
  await fx.handle.checkHealth()
  let state = await fx.state()
  assert.deepEqual(state.health.models[0].providers.map((entry) => entry.slug), ['p1', 'p2'])
  const countBefore = fetchCalls.length
  fx.config.rules = { get: () => [{ ...rules[0], providers: ['p2', 'p3'] }] }
  fx.events.emit('llm/adapters-updated')
  let after = await fx.state()
  for (let i = 0; i < 200 && (after.health.checking || after.health.models.length === 0); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    after = await fx.state()
  }
  assert.ok(fetchCalls.length > countBefore, 'provider list change triggered a new free check')
  assert.deepEqual(after.health.models[0].providers.map((entry) => entry.slug), ['p2', 'p3'])
  assert.equal(fetchCalls.every((entry) => entry.method === 'GET'), true)
  fx.handle.stopHealth()
})

test('a cached/old health check cannot overwrite a newer policy or disabled state', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  fetchImpl = async () => {
    await gate
    return { ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [makeEndpoint('stale')]) }
  }
  const fx = makeFixture()
  const pending = fx.handle.checkHealth()
  await new Promise((resolve) => setTimeout(resolve, 10))
  fx.config.healthCheck = false
  fx.events.emit('llm/adapters-updated')
  const state = await fx.state()
  assert.equal(state.health.enabled, false)
  assert.deepEqual(state.health.models, [])
  release()
  await pending
  const final = await fx.state()
  assert.equal(final.health.enabled, false)
  assert.deepEqual(final.health.models, [], 'cancelled check result is discarded')
  fx.handle.stopHealth()
})

test('a manual Check now during an automatic check waits for it instead of returning an empty snapshot', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  fetchImpl = async () => {
    calls += 1
    if (calls === 1) await gate
    return { ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [makeEndpoint('p1')]) }
  }
  const fx = makeFixture()
  await new Promise((resolve) => setTimeout(resolve, 10))
  const route = fx.healthRoute()
  let settled = false
  void route.then(() => { settled = true })
  await new Promise((resolve) => setTimeout(resolve, 15))
  assert.equal(settled, false, 'the manual route waits while the automatic check is still running')
  release()
  const result = await route
  assert.equal(settled, true)
  assert.equal(result.json.checkedAt > 0, true, 'the manual route returns the completed snapshot')
  assert.equal(result.json.models[0].providers[0].slug, 'p1')
  assert.equal(calls, 1, 'no duplicate metadata fetch while one check is in flight')
  fx.handle.stopHealth()
})

test('plugin unload clears the 15-minute interval and aborts an in-flight check', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  fetchImpl = async (url, options) => {
    calls += 1
    await gate
    if (options?.signal?.aborted) throw new Error('aborted')
    return { ok: true, status: 200, json: async () => makeHealthPayload(MODEL, [makeEndpoint('p1')]) }
  }
  const fx = makeFixture()
  await new Promise((resolve) => setTimeout(resolve, 10))
  fx.dispose()
  release()
  await new Promise((resolve) => setTimeout(resolve, 30))
  const after = calls
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(calls, after, 'no new metadata call after the plugin disposed its interval')
})
