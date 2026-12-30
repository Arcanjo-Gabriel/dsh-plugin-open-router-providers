/**
 * Functional provider-health UI tests: the client is loaded in a VM with a
 * tiny React-hooks renderer and a fake fetch. No network or profile writes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const clientSource = readFileSync(join(here, '..', 'client.js'), 'utf8')
const API_STATE = '/api/openrouter-routing/state'
const API_HEALTH = '/api/openrouter-routing/health'

function makeState(health = null) {
  return {
    enabled: true, sidebar: true, language: 'en',
    recoveryDurationsMs: [600000, 1800000, 3600000], defaultRecoveryMs: 600000,
    recovery: { offers: [], overrides: [] }, recoveryPending: false,
    health: health ?? {
      enabled: true, intervalMs: 900000, checking: false,
      checkedAt: Date.parse('2026-12-30T13:00:00Z'), nextCheckAt: Date.parse('2026-12-30T13:15:00Z'),
      error: null,
      models: [{
        model: 'deepseek/deepseek-v4.1-flash-1214', error: null,
        providers: [
          {
            slug: 'fireworks/spot/flex', health: 'reported',
            endpoints: [{
              slug: 'fireworks/spot/flex', provider: 'fireworks', status: 0,
              uptime5m: null, uptime30m: null, uptime1d: 99.7235, quantization: 'unknown',
            }],
          },
          {
            slug: 'baidu', health: 'reported',
            endpoints: [{
              slug: 'baidu', provider: 'baidu', status: 0,
              uptime5m: 100, uptime30m: 100, uptime1d: 100, quantization: 'fp8',
            }],
          },
          { slug: 'missing-provider', health: 'not_listed', endpoints: [] },
        ],
      }],
    },
    telemetry: { warnings: [], last: null, requests: [] },
  }
}

function createUiHarness(initialState, {
  healthPost = null, openTab = null,
  componentKey = 'sidebar.right.pane.tab:dsh-openrouter-routing',
} = {}) {
  const state = JSON.parse(JSON.stringify(initialState))
  const calls = []
  const healthPosts = []
  const instances = new Map()
  let current = null
  let renderedInstances = new Set()
  let tree = null
  let scheduled = false
  let component = null

  const fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options?.method ?? 'GET' })
    if (url === '/api/openrouter-routing/language') return { ok: true, status: 200, text: async () => JSON.stringify({ language: 'en' }) }
    if (url === API_HEALTH) {
      if ((options?.method ?? 'GET') !== 'GET') healthPosts.push(true)
      const payload = typeof healthPost === 'function' ? healthPost(state) : state.health
      if (payload && payload.__cooldown) {
        return {
          ok: false, status: 429,
          text: async () => JSON.stringify({
            error: 'health check cooldown active', errorCode: 'errorHealthCooldown',
            errorParams: { seconds: 7 }, cooldownRemainingMs: 7000, cooldownMs: 15000,
          }),
        }
      }
      if (payload && payload.__error) {
        return {
          ok: false, status: 503,
          text: async () => JSON.stringify({ error: 'metadata unavailable', errorCode: 'errorOpenRouterHttp' }),
        }
      }
      state.health = payload ?? state.health
      return { ok: true, status: 200, text: async () => JSON.stringify(state.health) }
    }
    if (url === API_STATE || String(url).startsWith(API_STATE + '?')) {
      return { ok: true, status: 200, text: async () => JSON.stringify(state) }
    }
    return { ok: true, status: 200, text: async () => '{}' }
  }

  const React = { Fragment: Symbol('Fragment') }
  React.createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) })
  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
  const instanceFor = (key) => {
    if (!instances.has(key)) instances.set(key, { hooks: [], index: 0 })
    return instances.get(key)
  }
  const hookAt = (kind, init) => {
    const inst = current
    const index = inst.index++
    if (inst.hooks[index] === undefined) inst.hooks[index] = { kind, ...init() }
    return inst.hooks[index]
  }
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => { scheduled = false; render() })
  }
  React.useState = (initial) => {
    const hook = hookAt('state', () => ({ value: typeof initial === 'function' ? initial() : initial }))
    return [hook.value, (next) => {
      const value = typeof next === 'function' ? next(hook.value) : next
      if (!Object.is(value, hook.value)) { hook.value = value; schedule() }
    }]
  }
  React.useEffect = (fn, deps) => {
    const inst = current
    const index = inst.index++
    const previous = inst.hooks[index]
    if (previous === undefined) inst.hooks[index] = { kind: 'effect', deps, fn, pending: true, cleanup: undefined }
    else if (!sameDeps(previous.deps, deps)) Object.assign(previous, { deps, fn, pending: true })
  }
  React.useCallback = (fn, deps) => {
    const hook = hookAt('callback', () => ({ fn, deps }))
    if (!sameDeps(hook.deps, deps)) Object.assign(hook, { fn, deps })
    return hook.fn
  }
  React.useMemo = (fn, deps) => {
    const hook = hookAt('memo', () => ({ value: fn(), deps }))
    if (!sameDeps(hook.deps, deps)) Object.assign(hook, { value: fn(), deps })
    return hook.value
  }
  React.useRef = (value) => hookAt('ref', () => ({ current: value }))

  function renderNode(node, path) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map((entry, index) => renderNode(entry, `${path}/${index}`))
    if (typeof node !== 'object') return node
    if (typeof node.type === 'function') {
      if (node.type === React.Fragment) return renderNode(node.children, path)
      const key = `${path}/${node.type.name || 'component'}`
      const inst = instanceFor(key)
      inst.index = 0
      const previous = current
      current = inst
      let out
      try { out = node.type({ ...node.props, children: node.children }) } finally { current = previous }
      renderedInstances.add(inst)
      return renderNode(out, `${key}/out`)
    }
    return { ...node, children: renderNode(node.children ?? [], `${path}/children`) }
  }

  function render() {
    renderedInstances = new Set()
    tree = renderNode(React.createElement(component, { sessionId: 's1' }), 'root')
    const pending = []
    for (const inst of renderedInstances) {
      for (const hook of inst.hooks) {
        if (hook !== undefined && hook.kind === 'effect' && hook.pending) { hook.pending = false; pending.push(hook) }
      }
    }
    for (const hook of pending) {
      if (typeof hook.cleanup === 'function') hook.cleanup()
      const cleanup = hook.fn()
      hook.cleanup = typeof cleanup === 'function' ? cleanup : undefined
    }
  }

  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { sandbox.registered = entry } } },
    console, fetch,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
  }
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' })
  const exports = sandbox.registered.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected module: ' + name)
  })
  const registrations = new Map()
  const tabTypes = []
  let opened = []
  const slots = {
    inject: (_name, fn) => { fn(); return () => {} },
    register: (options, renderer) => {
      registrations.set(`${options.name}:${options.key ?? options.id ?? options.name}`, renderer)
      return () => {}
    },
  }
  const ctx = {
    inject: (_deps, callback) => callback(ctx),
    get: (name) => {
      if (name === 'slots') return slots
      if (name === 'sidebarRightTabs') return { register: (definition) => { tabTypes.push(definition); return () => {} } }
      if (name === 'sidebarRight') return { openTab: (kind) => { opened.push(kind); if (typeof openTab === 'function') openTab(kind) } }
      return undefined
    },
    effect: (fn) => { const cleanup = fn(); return () => { if (typeof cleanup === 'function') cleanup() } },
  }
  exports.apply(ctx)
  component = registrations.get(componentKey)
  assert.ok(component, 'OpenRouter panel component registered')
  render()

  return {
    calls, healthPosts, state,
    tabTypes, registrations, get opened() { return opened },
    get tree() { return tree },
    async waitFor(predicate, label = 'UI state') {
      for (let attempt = 0; attempt < 80; attempt += 1) {
        if (tree !== null && predicate(tree)) return tree
        await new Promise((resolve) => setImmediate(resolve))
      }
      throw new Error(`timed out waiting for ${label}`)
    },
  }
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.children ?? [])
}

function findAll(node, predicate, result = []) {
  if (node === null || node === undefined || typeof node !== 'object') return result
  if (Array.isArray(node)) { for (const entry of node) findAll(entry, predicate, result); return result }
  if (predicate(node)) result.push(node)
  findAll(node.children ?? [], predicate, result)
  return result
}

function button(ui, label) {
  return findAll(ui, (node) => node.type === 'button' && textOf(node) === label)[0]
}

test('the panel shows public health status, uptime and unknown values without inventing them', async () => {
  const ui = createUiHarness(makeState())
  const tree = await ui.waitFor((candidate) => /Provider health \(public catalog\)/.test(textOf(candidate)), 'health card')
  const text = textOf(tree)
  assert.match(text, /Free check: reads OpenRouter.*public metadata every 15 minutes\. It sends no prompt and uses no tokens\./)
  assert.match(text, /Updated at/)
  assert.match(text, /Next automatic check at/)
  assert.match(text, /deepseek\/deepseek-v4\.1-flash-1214/)
  assert.match(text, /fireworks\/spot\/flex/)
  assert.match(text, /5 min —/)
  assert.match(text, /30 min —/)
  assert.match(text, /24 h 99\.7%/)
  assert.match(text, /5 min 100\.0%/)
  assert.match(text, /Quantization: fp8/)
  assert.match(text, /Not listed for this model/)
  assert.match(text, /Operational/)
  assert.equal(/undefined|NaN/.test(text), false, 'no raw null/undefined leaked')
})

test('the manual check sends a GET to the health endpoint and refreshes the panel', async () => {
  let checks = 0
  const health = makeState().health
  const ui = createUiHarness(makeState(health), {
    healthPost: () => {
      checks += 1
      return {
        ...health,
        checkedAt: Date.parse('2026-12-30T13:12:00Z'),
        nextCheckAt: Date.parse('2026-12-30T13:27:00Z'),
        models: health.models.map((entry) => ({
          ...entry,
          providers: entry.providers.map((provider) => ({
            ...provider,
            endpoints: provider.endpoints.map((endpoint) => ({
              ...endpoint,
              uptime5m: endpoint.uptime5m === null ? 99.2 : endpoint.uptime5m,
              status: endpoint.slug === 'fireworks/spot/flex' ? -1 : endpoint.status,
            })),
          })),
        })),
      }
    },
  })
  const tree = await ui.waitFor((candidate) => button(candidate, 'Check now') !== undefined, 'health card button')
  button(tree, 'Check now').props.onClick()
  const updated = await ui.waitFor((candidate) => /5 min 99\.2%/.test(textOf(candidate)), 'updated health')
  assert.equal(checks, 1)
  assert.equal(ui.healthPosts.length, 0, 'the manual check is not a POST')
  assert.equal(ui.calls.some((c) => c.url === API_HEALTH && c.method === 'GET'), true, 'health check uses GET')
  assert.match(textOf(updated), /Unavailable \(status −1\)|Unavailable \(status -1\)/)
})

test('a metadata HTTP error is shown without crashing the panel and telemetry still renders', async () => {
  const broken = makeState().health
  const ui = createUiHarness(
    { ...makeState(broken), telemetry: { warnings: [], last: null, requests: [] } },
    { healthPost: () => ({ __error: true }) },
  )
  const tree = await ui.waitFor((candidate) => button(candidate, 'Check now') !== undefined, 'health card button')
  button(tree, 'Check now').props.onClick()
  const failed = await ui.waitFor((candidate) => /Could not apply|Health check failed|OpenRouter answered HTTP/.test(textOf(candidate)), 'error message')
  const text = textOf(failed)
  assert.match(text, /Health check failed|OpenRouter answered HTTP/)
  assert.match(text, /Provider routing|routing|No routed request yet|OpenRouter routing/)
})

test('when healthCheck is disabled the panel omits the health card', async () => {
  const ui = createUiHarness(makeState({ enabled: false, checking: false, checkedAt: null, nextCheckAt: null, error: null, models: [] }))
  await new Promise((resolve) => setTimeout(resolve, 20))
  await ui.waitFor((tree) => /OpenRouter routing/.test(textOf(tree)), 'panel')
  assert.equal(/Provider health \(public catalog\)/.test(textOf(ui.tree)), false)
})

test('health readiness fields are wired in state and the check is a GET with no chat request', () => {
  assert.match(clientSource, /API_HEALTH = '\/api\/openrouter-routing\/health'/)
  assert.match(clientSource, /async function \(url, options\)|const check = useCallback\(async \(\) =>/)
  assert.match(clientSource, /await requestJson\(API_HEALTH\)/)
  assert.equal(clientSource.includes("method: 'POST';\n"), false)
})

test('a multi-endpoint provider shows a worst-case aggregate and expands to every variant', async () => {
  const base = makeState()
  const model = base.health.models[0]
  model.providers = [
    {
      slug: 'fireworks', health: 'reported',
      summary: { status: -1, uptime5m: 90, uptime30m: 80, uptime1d: 99, endpointCount: 2, trend: 'down' },
      endpoints: [
        {
          slug: 'fireworks/flex', provider: 'fireworks', status: 0,
          uptime5m: 100, uptime30m: 80, uptime1d: 99.9, quantization: 'fp8', trend: 'down',
        },
        {
          slug: 'fireworks/spot/flex', provider: 'fireworks', status: -1,
          uptime5m: 90, uptime30m: null, uptime1d: null, quantization: null, trend: null,
        },
      ],
    },
    { slug: 'missing', health: 'not_listed', endpoints: [] },
  ]
  const ui = createUiHarness(base)
  const collapsed = await ui.waitFor((candidate) => /2 endpoints/.test(textOf(candidate)), 'aggregate row')
  let text = textOf(collapsed)
  assert.match(text, /30 min 80\.0%/)
  assert.match(text, /5 min 90\.0%/)
  assert.match(text, /30 min trend: falling/)
  assert.match(text, /Unavailable \(status -1\)/)
  assert.equal(/fireworks\/flex/.test(text), false, 'individual variants stay hidden until expanded')
  const toggle = button(collapsed, 'Show endpoints')
  assert.ok(toggle)
  toggle.props.onClick()
  const expanded = await ui.waitFor((candidate) => /fireworks\/flex/.test(textOf(candidate)), 'expanded variants')
  text = textOf(expanded)
  assert.match(text, /fireworks\/flex/)
  assert.match(text, /fireworks\/spot\/flex/)
  assert.match(text, /30 min —/, 'missing endpoint uptime stays a dash')
  assert.match(text, /24 h —/)
  assert.ok(button(expanded, 'Hide endpoints'))
})

test('the trend is omitted without enough history and shown when reported', async () => {
  const base = makeState()
  const first = createUiHarness(base)
  const tree = await first.waitFor((candidate) => /Provider health \(public catalog\)/.test(textOf(candidate)), 'health card')
  assert.equal(/30 min trend/.test(textOf(tree)), false, 'no arrow with less than two samples')
  base.health.models[0].providers[1].summary = {
    status: 0, uptime5m: 100, uptime30m: 100, uptime1d: 100, endpointCount: 1, trend: 'stable',
  }
  base.health.models[0].providers[1].endpoints[0].trend = 'stable'
  const second = createUiHarness(base)
  const withTrend = await second.waitFor((candidate) => /30 min trend: stable/.test(textOf(candidate)), 'trend text')
  assert.match(textOf(withTrend), /30 min trend: stable/)
})

test('Check now is disabled and shows the remaining cooldown seconds', async () => {
  const health = makeState().health
  health.cooldownMs = 15000
  health.cooldownRemainingMs = 9500
  const ui = createUiHarness(makeState(health))
  const tree = await ui.waitFor((candidate) => /Check again in 10 s/.test(textOf(candidate)), 'cooldown button')
  const cooling = button(tree, 'Check again in 10 s')
  assert.ok(cooling)
  assert.equal(cooling.props.disabled, true)
  assert.equal(button(tree, 'Check now'), undefined)
})

test('the panel shows a 429 cooldown diagnostic from the server without crashing', async () => {
  const health = makeState().health
  health.cooldownMs = 15000
  health.cooldownRemainingMs = 0
  const ui = createUiHarness(makeState(health), {
    healthPost: () => ({ ...health, __cooldown: true }),
  })
  const tree = await ui.waitFor((candidate) => button(candidate, 'Check now') !== undefined, 'health card button')
  button(tree, 'Check now').props.onClick()
  const failed = await ui.waitFor((candidate) => /Please wait 7 s/.test(textOf(candidate)), 'cooldown diagnostic')
  assert.match(textOf(failed), /Please wait 7 s before checking health again/)
  assert.match(textOf(failed), /Provider health \(public catalog\)/)
})

test('the panel viewport can scroll vertically and the secondary diagnostics live in their own tab', async () => {
  const ui = createUiHarness(makeState())
  const tree = await ui.waitFor((candidate) => /Provider health \(public catalog\)/.test(textOf(candidate)), 'health card')
  const panel = findAll(tree, (node) => node.type === 'div' && node.props.className === 'orrt-panel')[0]
  assert.ok(panel)
  assert.match(clientSource, /\.orrt-panel\{[^}]*height:100%[^}]*overflow-y:auto/)
  assert.match(clientSource, /\.orrt-panel\{[^}]*min-height:0/)
  assert.equal(/Routing diagnostics/.test(textOf(tree)), false, 'diagnostics are not in the main view')
  assert.equal(button(tree, 'Open diagnostics tab') !== undefined, true)
  button(tree, 'Open diagnostics tab').props.onClick()
  await ui.waitFor(() => ui.opened.includes('openrouter-routing-diagnostics'), 'diagnostics tab open')
  assert.equal(ui.tabTypes.some((entry) => entry.kind === 'openrouter-routing-diagnostics'), true)
  assert.ok(ui.registrations.has('sidebar.right.pane.tab:dsh-openrouter-routing-diagnostics'))
  assert.ok(ui.registrations.has('sidebar.right.pane.tab.title:dsh-openrouter-routing-diagnostics'))
})

test('the diagnostics tab shows breakers, warnings and log state instead of the usage view', async () => {
  const base = makeState()
  base.breakers = [{ key: 'or\u0000deepseek/deepseek-v4.1-flash-1214\u0000p1', remainingMs: 42000, lastReason: 'error', streak: 2 }]
  base.telemetry = {
    warnings: [{ kind: 'no-option', at: 10, route: 'or', model: 'deepseek/deepseek-v4.1-flash-1214', tried: ['p1'], attempted: 1, lastError: 'boom' }],
    last: null, requests: [],
  }
  base.log = { enabled: true }
  base.stickyProviders = [{ route: 'or', model: 'deepseek/deepseek-v4.1-flash-1214', provider: 'p1' }]
  const ui = createUiHarness(base, { componentKey: 'sidebar.right.pane.tab:dsh-openrouter-routing-diagnostics' })
  const tree = await ui.waitFor((candidate) => /Routing diagnostics/.test(textOf(candidate)), 'diagnostics panel')
  const text = textOf(tree)
  assert.match(text, /Cooling down \(circuit breaker\)/)
  assert.match(text, /42s left/)
  assert.match(text, /2 consecutive failures/)
  assert.match(text, /Sticky provider/)
  assert.match(text, /JSONL log: opt-in enabled/)
  assert.match(text, /No available provider for .* after trying the configured list \(p1\)/)
  assert.equal(/Provider health \(public catalog\)/.test(text), false, 'the usage view stays out of diagnostics')
  assert.equal(/ReferenceError|undefined/.test(text), false)
  assert.ok(ui.registrations.has('sidebar.right.pane.tab:dsh-openrouter-routing-diagnostics'))
  assert.ok(ui.tabTypes.some((entry) => entry.id === 'dsh-openrouter-routing-diagnostics'))
})

test('price changes from the health check are shown in the health card without changing routing', async () => {
  const base = makeState()
  base.health.checkedAt = Date.parse('2026-12-30T13:00:00Z')
  base.health.priceChanges = [{
    route: 'or', model: 'deepseek/deepseek-v4.1-flash-1214', slug: 'p1', at: Date.parse('2026-12-30T13:00:00Z'),
    changes: [
      { field: 'prompt', before: 0.000000028, after: 0.000000035 },
      { field: 'cacheRead', before: 0.000000018, after: null },
    ],
    pricing: { prompt: 0.000000035, completion: 0.00000015, cacheRead: 0.000000018, cacheWrite: null },
  }]
  base.health.models[0].providers[0].endpoints[0].pricing = {
    prompt: 0.000000035, completion: 0.00000015, cacheRead: 0.000000018, cacheWrite: null,
  }
  const ui = createUiHarness(base)
  const tree = await ui.waitFor((candidate) => /Catalog price changes/.test(textOf(candidate)), 'price alert')
  const text = textOf(tree)
  assert.match(text, /input \$0\.028 → \$0\.035/)
  assert.equal(/cache read \$0\.018 → —/.test(text), true, 'missing price changes are not invented')
  assert.match(text, /input \$0\.035 · output \$0\.15 · cache read \$0\.018/)
  assert.match(text, /Prices are USD per 1M tokens/)
})
