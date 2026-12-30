/**
 * Functional i18n tests: mount the Host plugin against stubs and exercise the
 * language endpoint; mount the client factory against a fake slot registry
 * and verify en/fr/pt dictionaries are registered and the interface language
 * can be switched and persisted through the language endpoint.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, copyFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = join(here, '..')
const stubs = mkdtempSync(join(tmpdir(), 'orrt-i18n-'))
const stubModules = join(stubs, 'node_modules')

function writeStubs() {
  mkdirSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai'), { recursive: true })
  mkdirSync(join(stubModules, '@deepseek-ai', 'schemastery'), { recursive: true })
  writeFileSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-llm-pi-ai', type: 'module', exports: { '.': './index.js' } }))
  writeFileSync(join(stubModules, '@deepseek-ai', 'dsh-llm-pi-ai', 'index.js'), [
    'export class PiAiAdapter { constructor(config) { this.config = config } async listModels() { return [] } }',
  ].join('\n'))
  writeFileSync(join(stubModules, '@deepseek-ai', 'schemastery', 'package.json'), JSON.stringify({ name: '@deepseek-ai/schemastery', type: 'module', exports: { '.': './index.js' } }))
  writeFileSync(join(stubModules, '@deepseek-ai', 'schemastery', 'index.js'), [
    'const field = () => ({ default() { return this }, volatile() { return this }, required() { return this }, pattern() { return this } })',
    'const z = { object: (shape) => { const f = field(); f.dict = shape; return f }, string: () => field(), boolean: () => field(), array: (items) => { const f = field(); f.items = items; return f }, union: () => field() }',
    'export default z',
  ].join('\n'))
  copyFileSync(join(pluginDir, 'index.js'), join(stubs, 'index.js'))
  cpSync(join(pluginDir, 'lib'), join(stubs, 'lib'), { recursive: true })
}

writeStubs()

function makeHostFixture(language = 'auto') {
  const routes = new Map()
  const edits = []
  const emitted = []
  const events = new EventEmitter()
  const webServer = { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } }
  const llm = {
    adapters: new Map(),
    registerAdapter() { return () => {} },
    stream() { throw new Error('not used') },
  }
  const config = {
    enabled: { get: () => true },
    rules: { get: () => [] },
    adaptive: { enabled: false, cache: false, grace: false, breaker: false, writeGuard: false, paidFallback: false },
    sidebar: true,
    log: false,
    healthCheck: false,
    language: { get: () => language },
  }
  const editor = {
    async edit(entry, update) {
      const next = update({ ...config, enabled: true, rules: [], adaptive: config.adaptive, sidebar: true, log: false, language: language })
      edits.push(next)
      config.language = { get: () => next.language }
      return next
    },
  }
  const ctx = {
    llm,
    logger: { warn() {} },
    get: (name) => (name === 'llm' ? llm : name === 'webServer' ? webServer : name === 'configEditor' ? editor : undefined),
    effect: (fn) => { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
    on: (name, handler) => { events.on(name, handler); return () => events.off(name, handler) },
    inject: (_deps, callback) => { callback(ctx) },
    fiber: { entry: { id: 'openrouter-routing', name: 'dsh-openrouter-routing' } },
  }
  return { ctx, config, routes, edits, emitted }
}

let plugin

test.before(async () => {
  plugin = await import(pathToFileURL(join(stubs, 'index.js')).href)
})

test.after(() => { rmSync(stubs, { recursive: true, force: true }) })

async function call(route, method, body) {
  let status = 0
  let payload = ''
  const req = { method, url: route.path, on(event, handler) { if (event === 'data') { if (body !== undefined) handler(Buffer.from(JSON.stringify(body))); } if (event === 'end') handler(); return req }, destroy() {} }
  await route.handler(req, { writeHead(code) { status = code }, end(value) { payload = value } })
  return { status, json: payload ? JSON.parse(payload) : undefined }
}

test('language endpoint reads the configured language, defaults to auto and persists a valid choice', async () => {
  const fx = makeHostFixture('auto')
  plugin.apply(fx.ctx, fx.config)
  const route = fx.routes.get('/api/openrouter-routing/language')
  assert.ok(route, 'language route registered')

  let res = await call(route, 'GET')
  assert.equal(res.status, 200)
  assert.equal(res.json.language, 'auto')

  res = await call(route, 'POST', { language: 'pt' })
  assert.equal(res.status, 200)
  assert.equal(res.json.language, 'pt')
  assert.equal(fx.edits.length, 1)
  assert.equal(fx.edits[0].language, 'pt')

  res = await call(route, 'POST', { language: 'fr' })
  assert.equal(res.status, 200)
  assert.equal(fx.edits[1].language, 'fr')

  res = await call(route, 'GET')
  assert.equal(res.json.language, 'fr')
})

test('language endpoint rejects invalid values with a coded diagnostic', async () => {
  const fx = makeHostFixture('en')
  plugin.apply(fx.ctx, fx.config)
  const route = fx.routes.get('/api/openrouter-routing/language')
  const res = await call(route, 'POST', { language: 'de' })
  assert.equal(res.status, 400)
  assert.equal(res.json.errorCode, 'errorInvalidLanguage')
  assert.equal(fx.edits.length, 0, 'nothing persisted')
})

test('state endpoint reports the active plugin language', async () => {
  const fx = makeHostFixture('pt')
  plugin.apply(fx.ctx, fx.config)
  const route = fx.routes.get('/api/openrouter-routing/state')
  let body = ''
  await route.handler({ method: 'GET', url: '/api/openrouter-routing/state' }, { writeHead() {}, end(value) { body = value } })
  assert.equal(JSON.parse(body).language, 'pt')
})

// ---------------------------------------------------------------------------
// Client factory: dictionaries registered, language switch, storage mirror.
// ---------------------------------------------------------------------------

function loadClient() {
  let registered
  const window = { __ModuleLoader__: { load(entry) { registered = entry } } }
  const storage = new Map()
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)) },
    removeItem: (k) => { storage.delete(k) },
  }
  const sandbox = { window, console, setTimeout, clearTimeout, setInterval, clearInterval, localStorage, fetch: async () => { throw new Error('fetch not expected in this test') } }
  vm.runInNewContext(readFileSync(join(pluginDir, 'client.js'), 'utf8'), sandbox, { filename: 'client.js' })
  const React = {
    createElement: () => ({}),
    Fragment: Symbol('Fragment'),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useMemo: (fn) => fn(),
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
  }
  const exports = registered.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected module: ' + name)
  })
  return { exports, registered, storage, localStorage }
}

test('client apply registers en/fr/pt dictionaries and reacts to host locale', () => {
  const { exports, registered } = loadClient()
  assert.equal(registered.id, 'dsh-openrouter-routing')
  assert.equal(exports.name, 'openrouter-routing')
  const registrations = new Map()
  const effects = []
  const localeRegistrations = []
  let hostLocale = 'pt'
  const localeListeners = new Set()
  const locale = {
    register(ns, dicts) { localeRegistrations.push({ ns, dicts }); return () => {} },
    getLocale: () => ({ active: hostLocale }),
    subscribe: (fn) => { localeListeners.add(fn); return () => localeListeners.delete(fn) },
  }
  const slots = {
    inject: (_name, fn) => { fn(); return () => {} },
    register: (options, component) => {
      const key = options.key ?? options.id ?? options.name
      registrations.set(`${options.name}:${key}`, { options, component })
      return () => { registrations.delete(`${options.name}:${key}`) }
    },
  }
  const ctx = {
    inject: (_deps, callback) => { if (_deps.includes('slots')) callback(ctx); if (_deps.includes('sidebarRightTabs')) callback(ctx) },
    get: (name) => (name === 'slots' ? slots : name === 'locale' ? locale : name === 'sidebarRightTabs' ? { register: () => () => {} } : undefined),
    effect: (fn) => { effects.push(fn); const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
  }
  exports.apply(ctx)
  assert.equal(localeRegistrations.length, 1)
  assert.equal(localeRegistrations[0].ns, 'openrouter-routing')
  assert.deepEqual(Object.keys(localeRegistrations[0].dicts), ['en', 'fr', 'pt'])
  for (const localeId of ['en', 'fr', 'pt']) {
    assert.ok(Object.keys(localeRegistrations[0].dicts[localeId]).length > 150, `${localeId} dictionary complete`)
  }
  assert.ok(registrations.has('plugins.bundle.config:dsh-openrouter-routing'), 'configuration page registered')
  assert.ok(registrations.has('sidebar.right.pane.tab:dsh-openrouter-routing'), 'sidebar panel registered')
  assert.ok(registrations.has('sidebar.right.pane.tab.title:dsh-openrouter-routing'), 'live tab title registered')
  assert.ok(registrations.has('sidebar.footer.action:openrouter-routing'), 'footer button registered')
  assert.ok(registrations.has('conversation.composer.dock:openrouter-routing-notice'), 'composer notice registered')
  assert.ok(localeListeners.size >= 1, 'subscribed to host locale changes')
})
