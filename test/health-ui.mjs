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

function createUiHarness(initialState, { healthPost = null } = {}) {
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
  const slots = {
    inject: (_name, fn) => { fn(); return () => {} },
    register: (options, renderer) => {
      registrations.set(`${options.name}:${options.key ?? options.id ?? options.name}`, renderer)
      return () => {}
    },
  }
  const ctx = {
    inject: (_deps, callback) => callback(ctx),
    get: (name) => (name === 'slots' ? slots : name === 'sidebarRightTabs' ? { register: () => () => {} } : undefined),
    effect: (fn) => { const cleanup = fn(); return () => { if (typeof cleanup === 'function') cleanup() } },
  }
  exports.apply(ctx)
  component = registrations.get('sidebar.right.pane.tab:dsh-openrouter-routing')
  assert.ok(component, 'OpenRouter panel component registered')
  render()

  return {
    calls, healthPosts, state,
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
