/**
 * Functional recovery UI tests. The client module is loaded in a VM with a
 * tiny React hooks renderer and a fake fetch; no browser, network or profile
 * writes are involved. They exercise the three offer buttons and the timed
 * override's "back to my providers" action.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const clientSource = readFileSync(join(here, '..', 'client.js'), 'utf8')
const MODEL = 'deepseek/deepseek-v4.1-flash-1214'
const API_STATE = '/api/openrouter-routing/state'
const API_RECOVERY = '/api/openrouter-routing/recovery'

function makeState({ withOffer = true, override = null } = {}) {
  return {
    enabled: true,
    sidebar: true,
    language: 'en',
    recoveryPending: withOffer,
    recoveryDurationsMs: [600000, 1800000, 3600000],
    defaultRecoveryMs: 600000,
    recovery: {
      offers: withOffer ? [{
        route: 'or', model: MODEL, reason: 'p1 down', tried: ['p1', 'p2'], order: ['p1', 'p2'],
        attempted: 2, maxAttempts: 2, lastError: 'p1 down', at: 10,
      }] : [],
      overrides: override === null ? [] : [override],
    },
    telemetry: {
      warnings: withOffer ? [
        { kind: 'recovery-offer', at: 11, route: 'or', model: MODEL, message: 'choice needed' },
        { kind: 'no-option', at: 10, route: 'or', model: MODEL, tried: ['p1', 'p2'], attempted: 2, lastError: 'p1 down' },
      ] : [],
      last: null,
      requests: [],
    },
  }
}

function createUiHarness(initialState) {
  const state = JSON.parse(JSON.stringify(initialState))
  const posts = []
  const instances = new Map()
  let current = null
  let renderedInstances = new Set()
  let tree = null
  let scheduled = false
  let component = null

  const fetch = async (url, options = {}) => {
    const respond = (payload) => ({
      ok: true, status: 200,
      text: async () => JSON.stringify(payload),
    })
    if (url === '/api/openrouter-routing/language') return respond({ language: 'en' })
    if (url === API_RECOVERY) {
      const body = JSON.parse(options.body)
      posts.push(body)
      const recovery = state.recovery
      recovery.offers = recovery.offers.filter((entry) => !(entry.route === body.route && entry.model === body.model))
      recovery.overrides = recovery.overrides.filter((entry) => !(entry.route === body.route && entry.model === body.model))
      if (body.action === 'direct' || body.action === 'allow-fallback') {
        recovery.overrides.push({
          route: body.route, model: body.model, mode: body.action,
          durationMs: body.durationMs, remainingMs: body.durationMs,
        })
      }
      return respond(state)
    }
    if (url === API_STATE || url.startsWith(API_STATE + '?')) return respond(state)
    return respond({})
  }

  const React = { Fragment: Symbol('Fragment') }
  React.createElement = (type, props, ...children) => ({
    type, props: props ?? {}, children: children.flat(Infinity),
  })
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
    queueMicrotask(() => {
      scheduled = false
      render()
    })
  }
  React.useState = (initial) => {
    const hook = hookAt('state', () => ({ value: typeof initial === 'function' ? initial() : initial }))
    return [hook.value, (next) => {
      const value = typeof next === 'function' ? next(hook.value) : next
      if (!Object.is(value, hook.value)) {
        hook.value = value
        schedule()
      }
    }]
  }
  React.useEffect = (fn, deps) => {
    const inst = current
    const index = inst.index++
    const previous = inst.hooks[index]
    if (previous === undefined) {
      inst.hooks[index] = { kind: 'effect', deps, fn, pending: true, cleanup: undefined }
    } else if (!sameDeps(previous.deps, deps)) {
      Object.assign(previous, { deps, fn, pending: true })
    }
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
      try {
        out = node.type({ ...node.props, children: node.children })
      } finally {
        current = previous
      }
      renderedInstances.add(inst)
      return renderNode(out, `${key}/out`)
    }
    return {
      ...node,
      children: renderNode(node.children ?? [], `${path}/children`),
    }
  }

  function render() {
    renderedInstances = new Set()
    tree = renderNode(React.createElement(component, { sessionId: 's1' }), 'root')
    const pending = []
    for (const inst of renderedInstances) {
      for (const hook of inst.hooks) {
        if (hook !== undefined && hook.kind === 'effect' && hook.pending) {
          hook.pending = false
          pending.push(hook)
        }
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
    console,
    fetch,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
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
      const key = `${options.name}:${options.key ?? options.id ?? options.name}`
      registrations.set(key, renderer)
      return () => registrations.delete(key)
    },
  }
  const ctx = {
    inject: (_deps, callback) => callback(ctx),
    get: (name) => (name === 'slots' ? slots : name === 'sidebarRightTabs' ? { register: () => () => {} } : undefined),
    effect: (fn) => { const cleanup = fn(); return () => { if (typeof cleanup === 'function') cleanup() } },
  }
  exports.apply(ctx)
  component = registrations.get('conversation.composer.dock:openrouter-routing-notice')
  assert.ok(component, 'composer notice component registered')
  render()

  return {
    posts,
    state,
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
  if (Array.isArray(node)) {
    for (const entry of node) findAll(entry, predicate, result)
    return result
  }
  if (predicate(node)) result.push(node)
  findAll(node.children ?? [], predicate, result)
  return result
}

function button(ui, label) {
  return findAll(ui, (node) => node.type === 'button' && textOf(node) === label)[0]
}

test('the UI shows all three recovery choices and retries from the first provider', async () => {
  const ui = createUiHarness(makeState())
  const initial = await ui.waitFor((tree) => button(tree, 'Try again from the first provider') !== undefined, 'three recovery buttons')
  assert.ok(button(initial, 'Use OpenRouter directly'))
  assert.ok(button(initial, 'Keep my order, allow fallback'))
  assert.match(textOf(initial), /Last error: p1 down/)
  assert.match(textOf(initial), /cost and quantization/)

  button(initial, 'Try again from the first provider').props.onClick()
  await ui.waitFor((tree) => button(tree, 'Try again from the first provider') === undefined, 'offer removal')
  assert.deepEqual(ui.posts, [{ route: 'or', model: MODEL, action: 'retry-first' }])
  assert.match(textOf(ui.tree), /The next request starts from the first configured provider/)
})

test('choosing 30 minutes sends a direct override for that model', async () => {
  const ui = createUiHarness(makeState())
  let tree = await ui.waitFor((candidate) => button(candidate, 'Use OpenRouter directly') !== undefined, 'recovery offer')
  const duration = findAll(tree, (node) => node.type === 'select')[0]
  assert.ok(duration)
  duration.props.onChange({ target: { value: '1800000' } })
  tree = await ui.waitFor((candidate) => findAll(candidate, (node) => node.type === 'select')[0]?.props.value === '1800000', '30 minute selection')
  button(tree, 'Use OpenRouter directly').props.onClick()
  tree = await ui.waitFor((candidate) => button(candidate, 'Back to my providers') !== undefined, 'active direct notice')
  assert.deepEqual(ui.posts, [{ route: 'or', model: MODEL, action: 'direct', durationMs: 1800000 }])
  assert.match(textOf(tree), /OpenRouter direct for deepseek\/deepseek-v4\.1-flash-1214 — 30 min left/)
  assert.match(textOf(tree), /Back to my providers/)
})

test('allow fallback sends the chosen duration and shows the active temporary mode', async () => {
  const ui = createUiHarness(makeState())
  const tree = await ui.waitFor((candidate) => button(candidate, 'Keep my order, allow fallback') !== undefined, 'recovery offer')
  button(tree, 'Keep my order, allow fallback').props.onClick()
  const active = await ui.waitFor((candidate) => button(candidate, 'Back to my providers') !== undefined, 'active fallback notice')
  assert.deepEqual(ui.posts, [{ route: 'or', model: MODEL, action: 'allow-fallback', durationMs: 600000 }])
  assert.match(textOf(active), /Your provider order \+ OpenRouter fallback for/)
  assert.match(textOf(active), /10 min left/)
})

test('the active notice can return to the configured provider list', async () => {
  const ui = createUiHarness(makeState({
    withOffer: false,
    override: { route: 'or', model: MODEL, mode: 'direct', durationMs: 1800000, remainingMs: 1700000 },
  }))
  const tree = await ui.waitFor((candidate) => button(candidate, 'Back to my providers') !== undefined, 'active override')
  button(tree, 'Back to my providers').props.onClick()
  await ui.waitFor((candidate) => button(candidate, 'Back to my providers') === undefined, 'override removal')
  assert.deepEqual(ui.posts, [{ route: 'or', model: MODEL, action: 'clear' }])
  assert.match(textOf(ui.tree), /Your configured provider list is active again/)
})

test('the offer names its route, shows visible explanations and says it replaces an active mode', async () => {
  const ui = createUiHarness(makeState({
    withOffer: true,
    override: { route: 'or', model: MODEL, mode: 'direct', durationMs: 600000, remainingMs: 300000 },
  }))
  const tree = await ui.waitFor((candidate) => button(candidate, 'Try again from the first provider') !== undefined, 'offer and active mode')
  const text = textOf(tree)
  assert.match(text, /Applies only to deepseek\/deepseek-v4\.1-flash-1214 on route or\./)
  assert.match(text, /Applying a choice below replaces the active temporary mode and restarts its timer\./)
  assert.match(text, /OpenRouter may pick any provider; cost and quantization may differ\./)
  assert.match(text, /Tries your list first, then lets OpenRouter pick another provider\./)
  assert.match(text, /In direct mode the plugin does not intercept these requests/)
  assert.equal(findAll(tree, (node) => node.type === 'div' && node.props['aria-live'] === 'polite').length >= 1, true)
  const focusCss = clientSource.includes('.orrt-recoveryBtn:focus-visible,.orrt-recoverySelect:focus-visible')
  assert.equal(focusCss, true)
})

test('a pending recovery flag is exposed to the sidebar button', async () => {
  const ui = createUiHarness(makeState({ withOffer: true }))
  await ui.waitFor((tree) => button(tree, 'Try again from the first provider') !== undefined, 'offer')
  // The sidebar component is not rendered in this composer harness; check the
  // shared state and the client branch that renders the pending marker.
  assert.equal(ui.state.recoveryPending, true)
  assert.match(clientSource, /value !== null && value\.recoveryPending === true/)
})

test('the UI renders a localized failure and a busy label while applying a choice', () => {
  assert.match(clientSource, /setError\(t\('recoveryFailed', \{ message: translated \}\)\)/)
  assert.match(clientSource, /t\('recoveryApplying'\)/)
  assert.match(clientSource, /className: 'orrt-recoveryError', role: 'alert'/)
  assert.match(clientSource, /translateDiagnostic\(t, code, message\)/)
})
