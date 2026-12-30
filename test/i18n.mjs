/**
 * Interface-language tests: the plugin ships complete, key-identical
 * dictionaries for English, French and European Portuguese, a language
 * selector persisted through the Host configuration editor, and localized
 * warning/error diagnostics. No network, no real profile writes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = join(here, '..')
const clientSource = readFileSync(join(pluginDir, 'client.js'), 'utf8')

/** Load the client module in a sandbox and return the registered factory. */
function loadClientFactory() {
  let registered
  const window = {
    __ModuleLoader__: {
      load(entry) { registered = entry },
    },
  }
  const sandbox = { window, console, setTimeout, clearTimeout, setInterval, clearInterval }
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' })
  assert.ok(registered, 'client registers its factory')
  assert.equal(registered.id, 'dsh-openrouter-routing')
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: Symbol('Fragment'),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useMemo: (fn) => fn(),
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
  }
  const exports = registered.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected module request: ' + name)
  })
  return { exports, source: clientSource }
}

const { exports: client, source } = loadClientFactory()

test('client DICTIONARIES define complete, key-identical en/fr/pt dictionaries', () => {
  const start = source.indexOf('const DICTIONARIES = {')
  const open = source.indexOf('{', start)
  let depth = 0
  let end = -1
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) { end = i; break }
    }
  }
  assert.ok(end > open, 'DICTIONARIES object literal is balanced')
  const DICTIONARIES = vm.runInNewContext('(' + source.slice(open, end + 1) + ')')
  const locales = Object.keys(DICTIONARIES)
  assert.deepEqual(locales, ['en', 'fr', 'pt'])
  const enKeys = Object.keys(DICTIONARIES.en).sort()
  for (const locale of locales) {
    assert.deepEqual(Object.keys(DICTIONARIES[locale]).sort(), enKeys, `${locale} has exactly the English keys`)
    for (const key of enKeys) {
      assert.equal(typeof DICTIONARIES[locale][key], 'string', `${locale}.${key} is a string`)
      assert.ok(DICTIONARIES[locale][key].trim().length > 0, `${locale}.${key} is not empty`)
    }
  }
  // Every key used through t('…') or t("…") exists, including panelStatus.
  const used = new Set([...source.matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+)['"]/g)].map((m) => m[1]))
  const missing = [...used].filter((key) => !(key in DICTIONARIES.en))
  assert.deepEqual(missing, [], 'every literal t() key exists in the dictionaries')
  assert.ok(used.has('panelStatus'))
  assert.ok('panelStatus' in DICTIONARIES.en)
  // Placeholders must match across languages for every shared key.
  const placeholders = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')
  for (const locale of ['fr', 'pt']) {
    for (const key of enKeys) {
      assert.equal(placeholders(DICTIONARIES[locale][key]), placeholders(DICTIONARIES.en[key]),
        `${locale}.${key} keeps the same placeholders as English`)
    }
  }
})

test('Portuguese and French dictionaries do not fall back to English prose', () => {
  const start = source.indexOf('const DICTIONARIES = {')
  const open = source.indexOf('{', start)
  let depth = 0
  let end = -1
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') { depth -= 1; if (depth === 0) { end = i; break } }
  }
  const DICTIONARIES = vm.runInNewContext('(' + source.slice(open, end + 1) + ')')
  // Sample strings that must be localized in each language.
  assert.equal(DICTIONARIES.en.rules, 'Provider routing per model')
  assert.notEqual(DICTIONARIES.pt.rules, DICTIONARIES.en.rules)
  assert.match(DICTIONARIES.pt.rules, /Roteamento por modelo/)
  assert.match(DICTIONARIES.fr.rules, /Routage par modèle/)
  assert.match(DICTIONARIES.pt.sidebarTitle, /Roteamento OpenRouter/)
  assert.match(DICTIONARIES.fr.sidebarTitle, /Routage OpenRouter/)
  assert.match(DICTIONARIES.pt.save, /Guardar/)
  assert.match(DICTIONARIES.fr.save, /Enregistrer/)
  assert.match(DICTIONARIES.pt.panelStatus, /Estado/)
  assert.match(DICTIONARIES.fr.panelStatus, /État/)
  // No untranslated English sentence copied into pt/fr for the core form keys.
  const core = ['rulesHint', 'modeOnlyHint', 'fallbackNotice', 'saved', 'unsaved', 'modelRequired', 'languageHint']
  for (const key of core) {
    assert.notEqual(DICTIONARIES.pt[key], DICTIONARIES.en[key], `pt.${key} is translated`)
    assert.notEqual(DICTIONARIES.fr[key], DICTIONARIES.en[key], `fr.${key} is translated`)
  }
})

test('client exposes the plugin language selector with auto/en/fr/pt', () => {
  assert.match(source, /value: 'auto'|value: "auto"/)
  assert.match(source, /languageNameEn/)
  assert.match(source, /languageNameFr/)
  assert.match(source, /languageNamePt/)
  assert.match(source, /LANGUAGE_PATH = '\/api\/openrouter-routing\/language'/)
  assert.match(source, /setLanguage\(/)
  // No leftover partial dictionary used as a fallback.
  assert.equal(/\bPT\[key\]/.test(source), false)
  assert.equal(/\bconst PT\b/.test(source), false)
})

test('client registers en/fr/pt dictionaries with the Host locale service', () => {
  assert.match(source, /locale\.register\(NS, \{ en: DICTIONARIES\.en, fr: DICTIONARIES\.fr, pt: DICTIONARIES\.pt \}\)/)
  assert.match(source, /sidebar\.right\.pane\.tab\.title/)
  assert.match(source, /SidebarTabTitle/)
})

test('Host Config declares the language field defaulting to auto', async () => {
  const indexSource = readFileSync(join(pluginDir, 'index.js'), 'utf8')
  assert.match(indexSource, /language: z\.union\(\['auto', 'en', 'fr', 'pt'\]\)\.default\('auto'\)\.volatile\(\)/)
  const state = indexSource.match(/LANGUAGE_PATH = '([^']+)'/)
  assert.ok(state, 'language endpoint declared')
  assert.equal(state[1], '/api/openrouter-routing/language')
})

test('package locale files exist for en, fr and pt', () => {
  const base = join(pluginDir, 'locale')
  for (const locale of ['en', 'fr', 'pt']) {
    const file = join(base, locale + '.json')
    assert.ok(existsSync(file), `${locale}.json exists`)
    const json = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(typeof json.meta?.title, 'string')
    assert.equal(typeof json.meta?.description, 'string')
  }
})

test('Host language endpoint persists the selected language and validates it', async () => {
  const { EventEmitter: EE } = await import('node:events')
  void EE
  const indexSource = readFileSync(join(pluginDir, 'index.js'), 'utf8')
  // Lightweight structural checks on the endpoint handler.
  assert.match(indexSource, /if \(req\.method === 'GET'\) \{\s*sendJson\(res, 200, \{ language: readSettings\(config\)\.language \}\)/)
  assert.match(indexSource, /await editor\.edit\(entry, \(current\) => \(\{ \.\.\.current, language: input\.language \}\)\)/)
  assert.match(indexSource, /errorInvalidLanguage/)
  assert.match(indexSource, /errorNoEditor/)
})

test('Host recovery warnings and endpoint carry data for localized rendering', async () => {
  const indexSource = readFileSync(join(pluginDir, 'index.js'), 'utf8')
  assert.match(indexSource, /RECOVERY_PATH = '\/api\/openrouter-routing\/recovery'/)
  assert.match(indexSource, /kind: 'recovery-offer',\s*route,\s*model: modelId,/)
  assert.match(indexSource, /const attemptedList = Array\.isArray\(tried\) \? \[\.\.\.tried\] : \[\]/)
  assert.match(indexSource, /tried: attemptedList,\s*order: orderedList,\s*attempted/)
  assert.match(indexSource, /clearRecoveryOffer\(provider, modelId\)/)
  assert.match(indexSource, /applyRecoveryAction\(input\)/)
  assert.doesNotMatch(indexSource, /auto-disabled|safeMode|autoDisableAfter/, 'automatic pause was removed')
  assert.match(indexSource, /errorCode: 'errorNoEditor'/)
  assert.match(indexSource, /errorCode: 'errorInvalidModelParam'/)
})

test('client exposes the three recovery choices, durations and active override control', () => {
  assert.match(source, /API_RECOVERY = '\/api\/openrouter-routing\/recovery'/)
  assert.match(source, /RECOVERY_DURATIONS_MS = \[600000, 1800000, 3600000\]/)
  assert.match(source, /function RecoveryOfferCard\(props\)/)
  assert.match(source, /function RecoveryActiveCard\(props\)/)
  assert.match(source, /props\.run\('retry-first', offer\)/)
  assert.match(source, /props\.run\('direct', offer, durationMs\)/)
  assert.match(source, /props\.run\('allow-fallback', offer, durationMs\)/)
  assert.match(source, /props\.run\('clear', override\)/)
  assert.match(source, /method: 'POST'/)
  assert.match(source, /value\.recoveryDurationsMs/)
  assert.doesNotMatch(source, /safeMode|warnAutoDisabled|panelSafeMode/, 'old automatic-pause UI was removed')
})

test('plugin dictionaries cover the whole UI, not just the sidebar panel', () => {
  const start = source.indexOf('const DICTIONARIES = {')
  const open = source.indexOf('{', start)
  let depth = 0
  let end = -1
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') { depth -= 1; if (depth === 0) { end = i; break } }
  }
  const DICTIONARIES = vm.runInNewContext('(' + source.slice(open, end + 1) + ')')
  const formKeys = ['summary', 'loading', 'retry', 'enable', 'rules', 'model', 'route', 'mode', 'providers',
    'chooseProvider', 'add', 'remove', 'save', 'discard', 'addRule', 'removeRule', 'observed', 'observedHint',
    'observedEmpty', 'observedServedBy', 'observedUnknown', 'observedPreference', 'ruleNoMatch', 'noRulesHint']
  for (const key of formKeys) {
    assert.ok(key in DICTIONARIES.en, `en has ${key}`)
    assert.ok(key in DICTIONARIES.pt, `pt has ${key}`)
    assert.ok(key in DICTIONARIES.fr, `fr has ${key}`)
    assert.notEqual(DICTIONARIES.pt[key], DICTIONARIES.en[key], `pt.${key} is translated`)
    assert.notEqual(DICTIONARIES.fr[key], DICTIONARIES.en[key], `fr.${key} is translated`)
  }
  const panelKeys = ['panelTitle', 'panelSubtitle', 'panelStatus', 'panelModel', 'panelRequests',
    'panelWarnings', 'panelBreakers', 'panelCostNote', 'panelUpdated']
  for (const key of panelKeys) {
    assert.ok(key in DICTIONARIES.pt && key in DICTIONARIES.fr, `panel key ${key} exists in pt/fr`)
    assert.notEqual(DICTIONARIES.pt[key], DICTIONARIES.en[key], `pt.${key} is translated`)
    assert.notEqual(DICTIONARIES.fr[key], DICTIONARIES.en[key], `fr.${key} is translated`)
  }
})
