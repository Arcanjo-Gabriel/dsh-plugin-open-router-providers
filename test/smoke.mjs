/**
 * Host-only smoke test for the routing plugin. It mounts the plugin against a
 * fake `llm` service with a fake pi-ai adapter (the same shape as the real
 * built-in `llm-pi-ai` adapter) and checks the llm/stream waterfall and the
 * hidden adapter registration. No network, no credentials, no profile writes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = join(here, '..')

// Provide tiny stand-ins for the two bare imports used by the plugin's entry
// file, so this test does not depend on the packaged Desktop app.
const stubs = mkdtempSync(join(tmpdir(), 'orrt-test-'))
try {
  const stubModules = join(stubs, 'node_modules')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai'), { recursive: true })
  mkdirSync(join(stubModules, '@deepseek-ai', 'schemastery'), { recursive: true })
  writeFileSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-llm-pi-ai', type: 'module', exports: { '.': './index.js' } }))
  writeFileSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai', 'index.js'), [
    'export class PiAiAdapter {',
    '  constructor(config) { this.config = config; this.calls = [] }',
    '  async listModels(provider) {',
    '    const profile = this.config.profiles().get(provider);',
    '    if (!profile) return [];',
    '    const models = profile.piProvider.getModels();',
    '    return models.map((m) => ({ provider, id: m.id, name: m.name, inputModalities: [...m.input] }));',
    '  }',
    '  async resolveModel(provider, model) {',
    '    const profile = this.config.profiles().get(provider);',
    '    const found = profile.piProvider.getModels().find((m) => m.id === model);',
    '    return { provider, id: model, name: found.name, context: { contextWindow: found.contextWindow } };',
    '  }',
    '  stream(options) {',
    '    this.calls.push(options);',
    '    return (async function* () {',
    '      const profile = this.config.profiles().get(options.provider);',
    '      const model = profile.piProvider.getModels().find((m) => m.id === options.model);',
    '      const result = profile.piProvider.stream(model, {}, options);',
    '      if (result !== undefined && typeof result[Symbol.asyncIterator] === "function") {',
    '        for await (const chunk of result) { yield chunk; }',
    '        return;',
    '      }',
    '      yield { type: "text-delta", text: JSON.stringify({ provider: options.provider, model: options.model, routing: model.compat.openRouterRouting, baseUrl: model.baseUrl }) };',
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
  // Copy the entry point into the stub tree so Node resolves its bare imports
  // from our stub node_modules, while keeping the real plugin file untouched.
  const { copyFileSync, cpSync } = await import('node:fs')
  copyFileSync(join(pluginDir, 'index.js'), join(stubs, 'index.js'))
  cpSync(join(pluginDir, 'lib'), join(stubs, 'lib'), { recursive: true })
  const plugin = await import(pathToFileURL(join(stubs, 'index.js')).href)
  const { Config } = plugin

  function makeConfig(enabled, rules) {
    return {
      enabled: { get: () => enabled },
      rules: { get: () => rules },
      adaptive: { enabled: false, cache: false, grace: false, breaker: false, writeGuard: false, paidFallback: false },
      sidebar: true,
      log: false,
      healthCheck: false,
    }
  }

  function makeModel(id, api = 'openai-completions') {
    return { id, name: id, api, provider: 'openrouter-primalabs', baseUrl: 'https://openrouter.ai/api/v1', contextWindow: 1000000, input: ['text', 'image'], reasoning: false }
  }

  function makeFixture(enabled, rules) {
    const calls = []
    const adapters = new Map()
    const events = new EventEmitter()
    const effectDisposers = []
    const routes = new Map()
    const webServer = {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    }
    const sourceModels = [makeModel('deepseek/deepseek-v4.1-flash-1214'), makeModel('other/model')]
    const sourceProvider = {
      id: 'openrouter-primalabs',
      name: 'deepseekopen',
      getModels: () => sourceModels,
      stream: (model, _context, options) => (async function* () {
        for (const chunk of sourceProvider.sampleChunks ?? []) {
          await options?.onProviderStreamEvent?.(chunk, model);
        }
        const apiKey = await sourceAdapter.config.resolveApiKey(model.provider, sourceProfile);
        yield { type: 'text-delta', text: JSON.stringify({ provider: model.provider, model: model.id, apiKey, routing: model.compat.openRouterRouting, baseUrl: model.baseUrl }) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })(),
      streamSimple: () => { throw new Error('unused') },
      auth: {},
    }
    sourceProvider.sampleChunks = [
      {
        provider: 'DeepInfra',
        openrouter_metadata: {
          requested: 'deepseek/deepseek-v4.1-flash-1214',
          strategy: 'direct',
          region: 'iad',
          summary: 'available=2, selected=DeepInfra',
          attempt: 1,
          endpoints: {
            total: 2,
            available: [
              { provider: 'DeepInfra', model: 'deepseek/deepseek-v4.1-flash-1214', selected: true },
              { provider: 'Together', model: 'deepseek/deepseek-v4.1-flash-1214', selected: false },
            ],
          },
          attempts: [{ provider: 'DeepInfra', model: 'deepseek/deepseek-v4.1-flash-1214', status: 200 }],
        },
      },
    ]
    const sourceProfile = { provider: 'openrouter-primalabs', displayName: 'deepseekopen', piProvider: sourceProvider, configuredMaxTokens: new Map([['deepseek/deepseek-v4.1-flash-1214', 384000]]), modelErrors: new Map(), retryPolicy: {}, baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_PRIMALABS_API_KEY', maxRequestImageBytes: 100, maxRequestImages: 5, imageOffloadCountQuantum: 1, streamIdleTimeoutMs: 1000 }
    const sourceAdapter = {
      stream(options) {
        return (async function* () {
          yield { type: 'text-delta', text: JSON.stringify({ provider: options.provider, model: options.model, routing: undefined }) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
      config: {
        profiles: () => new Map([['openrouter-primalabs', sourceProfile]]),
        resolveApiKey: async (provider, profile) => `key-for:${provider}:${profile.apiKeyEnv}`,
        auth: { credentials: {}, authContext: {} },
        prepareHeaders: (request, headers) => headers,
      },
    }
    adapters.set('openrouter-primalabs', { adapter: sourceAdapter, provider: { id: 'openrouter-primalabs', name: 'deepseekopen' }, retryPolicy: {} })
    const llm = {
      adapters,
      registerAdapter(providers, adapter) {
        for (const provider of providers) {
          assert.equal(adapters.has(provider), false, 'duplicate provider ' + provider)
          adapters.set(provider, { adapter, provider: { id: provider, name: provider }, retryPolicy: {} })
        }
        events.emit('llm/adapters-updated')
        const dispose = () => {
          for (const provider of providers) adapters.delete(provider)
          events.emit('llm/adapters-updated')
        }
        effectDisposers.push(dispose)
        return dispose
      },
      stream(options) {
        calls.push(options)
        const registration = adapters.get(options.provider)
        if (!registration) throw new Error('NO_ADAPTER ' + options.provider)
        return registration.adapter.stream(options)
      },
    }
    const ctx = {
      llm,
      logger: { warn: (m) => calls.push({ warning: m }) },
      get: (name) => (name === 'llm' ? llm : name === 'webServer' ? webServer : undefined),
      effect: (fn) => { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
      on: (name, handler) => {
        events.on(name, (...args) => {
          if (name === 'llm/stream') return handler(...args)
          return handler(...args)
        })
        return () => events.off(name, handler)
      },
      inject: (_deps, callback) => { callback(ctx) },
      fiber: {},
    }
    // Wrap the waterfall: plugin handlers prepend; our dispatch mirrors Cordis.
    const pluginResult = plugin.apply(ctx, makeConfig(enabled, rules))
    const ownHidden = adapters.get('openrouter-routing::openrouter-primalabs')
    if (ownHidden !== undefined) ownHidden.adapter.config.sampleChunks = sourceProvider.sampleChunks
    return { calls, adapters, events, ctx, sourceAdapter, sourceProvider, sourceModels, effectDisposers, routes }
  }

  // Build a tiny waterfall around the plugin's llm/stream listener.
  function dispatch(fixture, options) {
    const listeners = fixture.events.listeners('llm/stream')
    let index = 0
    const next = () => {
      if (index >= listeners.length) return fixture.ctx.llm.stream(options)
      const listener = listeners[index++]
      return listener(options, next)
    }
    return next()
  }

  async function collect(iterable) {
    const chunks = []
    for await (const chunk of iterable) chunks.push(chunk)
    return chunks
  }

  test('only mode reroutes the matching model and sends provider.only without fallback', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/deepseek-v4.1-flash-1214', mode: 'only', providers: ['deepinfra', 'together'], allowFallbacks: false }])
    const chunks = await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    const text = chunks.find((c) => c.type === 'text-delta').text
    const seen = JSON.parse(text)
    assert.equal(seen.provider, 'openrouter-routing::openrouter-primalabs')
    assert.equal(seen.model, 'deepseek/deepseek-v4.1-flash-1214')
    assert.deepEqual(seen.routing, { only: ['deepinfra', 'together'], allow_fallbacks: false })
    assert.equal(seen.apiKey, 'key-for:openrouter-routing::openrouter-primalabs:OPENROUTER_PRIMALABS_API_KEY')
    assert.equal(seen.baseUrl, 'https://openrouter.ai/api/v1')
    // The only stream call is the internal one; the original provider route is
    // kept in the user-visible options and mapped through the hidden prefix.
    assert.equal(fx.calls.length, 1)
    assert.equal(fx.calls[0].provider, 'openrouter-routing::openrouter-primalabs')
    assert.equal(fx.calls[0].model, 'deepseek/deepseek-v4.1-flash-1214')
  })

  test('only mode with fallback requested emits allow_fallbacks true', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/deepseek-v4.1-flash-1214', mode: 'only', providers: ['deepinfra'], allowFallbacks: true }])
    const chunks = await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    assert.deepEqual(JSON.parse(chunks[0].text).routing, { only: ['deepinfra'], allow_fallbacks: true })
  })

  test('a full endpoint slug such as fireworks/spot/flex is forwarded verbatim', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/deepseek-v4.1-flash-1214', mode: 'only', providers: ['fireworks/spot/flex'], allowFallbacks: false }])
    const chunks = await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    assert.deepEqual(JSON.parse(chunks[0].text).routing, { only: ['fireworks/spot/flex'], allow_fallbacks: false })
  })

  test('order mode sends order with fallback true by default', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/*', mode: 'order', providers: ['deepinfra', 'together'] }])
    const chunks = await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    assert.deepEqual(JSON.parse(chunks[0].text).routing, { order: ['deepinfra', 'together'], allow_fallbacks: true })
  })

  test('non-matching model and non-matching route pass through untouched', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/*', mode: 'only', providers: ['deepinfra'] }])
    const nonMatchingModel = await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'other/model' }))
    assert.equal(JSON.parse(nonMatchingModel[0].text).routing, undefined)
    // A different OpenRouter route is also routed by an any-route rule, but a
    // non-OpenRouter route is not. Both paths below stay on their own route.
    const otherModels = [makeModel('deepseek/deepseek-v4.1-flash-1214')]
    const otherProvider = { id: 'other', name: 'other', getModels: () => otherModels, stream: () => {}, streamSimple: () => {}, auth: {} }
    fx.adapters.set('other', { adapter: { stream: () => (async function* () { yield { type: 'text-delta', text: 'from-other-route' } })(), config: { profiles: () => new Map([['other', { provider: 'other', displayName: 'other', piProvider: otherProvider, configuredMaxTokens: new Map(), modelErrors: new Map(), retryPolicy: {}, baseURL: 'https://openrouter.ai/api/v1', maxRequestImageBytes: 100, maxRequestImages: 5, imageOffloadCountQuantum: 1, streamIdleTimeoutMs: 1000 }]]), resolveApiKey: async () => 'k', auth: { credentials: {}, authContext: {} } } }, provider: { id: 'other', name: 'other' }, retryPolicy: {} })
    const nonMatchingRoute = await collect(dispatch(fx, { provider: 'other', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    assert.equal(JSON.parse(nonMatchingRoute[0].text).provider, 'openrouter-routing::other')
    const localModels = [makeModel('deepseek/deepseek-v4.1-flash-1214')]
    localModels[0].baseUrl = 'http://127.0.0.1:11434/v1'
    const localProvider = { id: 'local', name: 'local', getModels: () => localModels, stream: () => {}, streamSimple: () => {}, auth: {} }
    fx.adapters.set('local', { adapter: { stream: () => (async function* () { yield { type: 'text-delta', text: 'from-local-route' } })(), config: { profiles: () => new Map([['local', { provider: 'local', displayName: 'local', piProvider: localProvider, configuredMaxTokens: new Map(), modelErrors: new Map(), retryPolicy: {}, baseURL: 'http://127.0.0.1:11434/v1', maxRequestImageBytes: 100, maxRequestImages: 5, imageOffloadCountQuantum: 1, streamIdleTimeoutMs: 1000 }]]), resolveApiKey: async () => 'k', auth: { credentials: {}, authContext: {} } } }, provider: { id: 'local', name: 'local' }, retryPolicy: {} })
    const nonOpenRouterRoute = await collect(dispatch(fx, { provider: 'local', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    assert.equal(nonOpenRouterRoute[0].text, 'from-local-route')
  })

  test('a rule with a specific route only affects that route', async () => {
    const fx = makeFixture(true, [{ route: 'openrouter-primalabs', model: 'deepseek/*', mode: 'only', providers: ['deepinfra'] }])
    const chunks = await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    assert.equal(JSON.parse(chunks[0].text).routing.only[0], 'deepinfra')
  })

  test('empty providers opts the model out; disabled plugin does nothing', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/*', mode: 'only', providers: [] }])
    const chunks = await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    assert.equal(JSON.parse(chunks[0].text).routing, undefined)
    const disabled = makeFixture(false, [{ model: 'deepseek/*', mode: 'only', providers: ['deepinfra'] }])
    const off = await collect(dispatch(disabled, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    assert.equal(JSON.parse(off[0].text).routing, undefined)
  })

  test('hidden adapter advertises no models and does not duplicate them', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/*', mode: 'only', providers: ['deepinfra'] }])
    await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    const hidden = fx.adapters.get('openrouter-routing::openrouter-primalabs')
    assert.ok(hidden)
    assert.deepEqual(await hidden.adapter.listModels('openrouter-routing::openrouter-primalabs'), [])
  })

  test('rerouted requests opt in to OpenRouter router metadata', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/*', mode: 'only', providers: ['deepinfra'] }])
    await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    const hidden = fx.adapters.get('openrouter-routing::openrouter-primalabs')
    assert.ok(hidden)
    const headers = hidden.adapter.config.prepareHeaders(
      { provider: 'openrouter-routing::openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214', baseURL: 'https://openrouter.ai/api/v1' },
      new Headers({ accept: 'application/json' }),
    )
    assert.equal(headers.get('X-OpenRouter-Metadata'), 'enabled')
    // A non-OpenRouter base URL must not receive the OpenRouter-only header.
    const otherHeaders = hidden.adapter.config.prepareHeaders(
      { provider: 'openrouter-routing::openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214', baseURL: 'https://example.com/v1' },
      new Headers(),
    )
    assert.equal(otherHeaders.get('X-OpenRouter-Metadata'), null)
  })

  test('state reports the upstream provider from OpenRouter router metadata', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/*', mode: 'only', providers: ['deepinfra'] }])
    await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    const route = fx.routes.get('/api/openrouter-routing/state')
    assert.ok(route, 'state route registered')
    let status = 0
    let body = ''
    await route.handler(
      { method: 'GET', url: '/api/openrouter-routing/state' },
      {
        writeHead(value) { status = value },
        end(value) { body = value },
      },
    )
    assert.equal(status, 200)
    const state = JSON.parse(body)
    assert.equal(state.observations.length, 1)
    const observation = state.observations[0]
    assert.equal(observation.provider, 'DeepInfra')
    assert.equal(observation.providerModel, 'deepseek/deepseek-v4.1-flash-1214')
    assert.equal(observation.summary, 'available=2, selected=DeepInfra')
    assert.equal(observation.source, 'metadata')
    assert.equal(observation.route, 'openrouter-primalabs')
    assert.equal(observation.model, 'deepseek/deepseek-v4.1-flash-1214')
    assert.deepEqual(observation.preference, { only: ['deepinfra'], allow_fallbacks: false })
    assert.equal(observation.attemptCount, 1)
  })

  test('falls back to the chunk-level provider field when metadata is absent', async () => {
    const fx = makeFixture(true, [{ model: 'deepseek/*', mode: 'only', providers: ['deepinfra'] }])
    fx.sourceProvider.sampleChunks = [{ provider: 'Together' }]
    fx.adapters.get('openrouter-routing::openrouter-primalabs').adapter.config.sampleChunks = fx.sourceProvider.sampleChunks
    await collect(dispatch(fx, { provider: 'openrouter-primalabs', model: 'deepseek/deepseek-v4.1-flash-1214' }))
    const route = fx.routes.get('/api/openrouter-routing/state')
    let body = ''
    await route.handler({ method: 'GET', url: '/api/openrouter-routing/state' }, { writeHead() {}, end(value) { body = value } })
    const observation = JSON.parse(body).observations[0]
    assert.equal(observation.provider, 'Together')
    assert.equal(observation.source, 'chunk')
  })

  test('the exported Config schema declares the expected rule shape', () => {
    assert.equal(Config.dict.enabled !== undefined, true)
    assert.equal(Config.dict.rules !== undefined, true)
    const rule = Config.dict.rules.items
    assert.equal(rule.dict.model !== undefined, true)
    assert.equal(rule.dict.mode !== undefined, true)
    assert.equal(rule.dict.providers !== undefined, true)
    assert.equal(rule.dict.allowFallbacks !== undefined, true)
  })
} finally {
  rmSync(stubs, { recursive: true, force: true })
}
