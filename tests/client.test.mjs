import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const code = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const tick = async () => { await Promise.resolve(); await Promise.resolve() }

function harness(overrides = {}, interactive = false, withCredentials = true, fetchFormLoading = false) {
  const states = []
  let cursor = 0
  let mutationResult = true
  let registration
  const styles = []
  const cleanups = []
  const calls = []
  let face
  const registrations = []
  const components = []
  const faces = []
  const configs = {
    'dsh-search-plugin': { status: 'ready', value: { authMode: 'credential', credentialRef: 'DSH_CODEX_API_KEY', endpoint: 'https://search.example.test/v1/alpha/search' }, revision: 7, writable: true },
    'dsh-search-fetch': { status: 'ready', value: { fetchTimeoutMs: 30000 }, revision: 41, writable: true },
  }
  const formListeners = { 'dsh-search-plugin': new Set(), 'dsh-search-fetch': new Set() }
  let onCredential
  let onInventory
  let inventoryResult = { ok: true, value: { entries: [
    { entryId: 'dsh-search-plugin', moduleName: 'dsh-search-plugin/search', enabled: true },
    { entryId: 'dsh-search-fetch', moduleName: 'dsh-search-plugin/fetch', enabled: true },
    { entryId: 'dsh-search-session-query-tool', moduleName: 'dsh-search-plugin/session-query', enabled: true },
  ] } }
  let web = { searchProvider: 'codex', fetchProvider: 'search-http' }
  const settingsListeners = new Set()
  let onForm
  const document = {
    createElement: () => ({ dataset: {}, textContent: '', remove() { styles.splice(styles.indexOf(this), 1) } }),
    head: { append: style => styles.push(style) },
  }
  vm.runInNewContext(code, { window: { __ModuleLoader__: { load: value => { registration = value } } }, document, URL })
  assert.equal(registration.id, 'dsh-search-plugin')
  assert.equal(styles.length, 0, 'registration does not execute side effects')
  // Drive the actual component handlers with persistent hook state, without a DOM dependency.
  const plugin = registration.factory(id => id === 'react' && interactive ? {
    ...require(id),
    useId: () => 'route-hint',
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = initial
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
  } : require(id))
  assert.equal(styles.length, 0, 'materialization does not execute apply side effects')
  const credentials = {
    describe: async refs => { calls.push(['describe', ...refs]); return { ok: true, value: Object.fromEntries(refs.map(ref => [ref, { configured: false, writable: true }])) } },
    set: async (ref, value) => { calls.push(['set', ref, value]); return { ok: true, value: undefined } },
    unset: async ref => { calls.push(['unset', ref]); return { ok: true, value: undefined } },
    ...overrides,
  }
  assert.equal(plugin.inject.includes('remote.credentials'), false)
  const context = {
    inject: (dependencies, callback) => {
      if (dependencies.includes('remote.pluginInventory')) callback(context)
      else {
        assert.deepEqual(Array.from(dependencies), ['remote', 'remote.credentials'])
        if (withCredentials) callback(context)
      }
    },
    effect: factory => { const cleanup = factory(); if (typeof cleanup === 'function') cleanups.push(cleanup) },
    locale: { register: () => () => calls.push(['locale-disposed']) },
    configForms: { describe: () => {
      let previous
      let previousWeb
      let snapshot
      return {
        ensure: async () => {},
        getSnapshot: () => {
          const config = configs['dsh-search-fetch']
          if (config !== previous || web !== previousWeb) {
            previous = config
            previousWeb = web
            snapshot = { error: null, view: { writable: config.writable, namespaces: [ ...(config.status === 'ready' ? [{ ...config, ns: 'dsh-search-fetch' }] : []), ...(web ? [{ ns: 'web', value: web }] : []) ] } }
          }
          return snapshot
        },
        subscribe: fn => { formListeners['dsh-search-fetch'].add(fn); settingsListeners.add(fn); return () => { formListeners['dsh-search-fetch'].delete(fn); settingsListeners.delete(fn) } },
      }
    }, get: entry => {
      assert.ok(entry in configs)
      return {
        getSnapshot: () => fetchFormLoading && entry === 'dsh-search-fetch' ? { status: 'loading' } : configs[entry],
        subscribe: fn => { formListeners[entry].add(fn); onForm = fn; return () => { formListeners[entry].delete(fn); onForm = undefined } },
        mutate: async (ops, revision) => {
          calls.push(['mutate', ops, revision, entry])
          if (mutationResult instanceof Error) throw mutationResult
          if (!mutationResult || revision !== configs[entry].revision) return false
          const value = { ...configs[entry].value }
          for (const op of ops) {
            if (op.op === 'unset') delete value[op.path[0]]
            else value[op.path[0]] = op.value
          }
          configs[entry] = { ...configs[entry], value, revision: revision + 1 }
          for (const fn of formListeners[entry]) fn()
          return true
        },
      }
    } },
    remote: { credentials, pluginInventory: { list: async () => inventoryResult }, $on: (event, fn) => {
      if (event === 'plugin-manager/changed') { onInventory = fn; return () => { onInventory = undefined } }
      assert.equal(event, 'credentials/reference-updated'); onCredential = fn; return () => { onCredential = undefined }
    } },
    slots: {
      inject: (slot, fn) => { assert.equal(slot, 'plugins.row.config'); return fn() },
      register: (options, registeredComponent) => {
        assert.equal(options.key, `dsh-search-plugin#${registrations.length === (withCredentials ? 2 : 1) ? 'dsh-search-ui' : withCredentials && registrations.length === 0 ? 'dsh-search-plugin' : 'dsh-search-fetch'}`)
        registrations.push(options.name)
        components.push(registeredComponent)
        assert.equal(typeof registeredComponent, 'function')
        faces.push(options.inject())
        return () => calls.push(['slot-disposed'])
      },
    },
  }
  if (!withCredentials) delete context.remote.credentials
  plugin.apply(context)
  face = faces[0]
  assert.equal(registrations.length, withCredentials ? 3 : 2)
  const props = (index = 0) => ({
    view: 'page',
    t: key => key,
    ...faces[index],
    useConfig: select => select(faces[index].hooks.config.getSnapshot()),
    ...(faces[index].hooks.settings ? {
      useSettings: select => select(faces[index].hooks.settings.getSnapshot()),
      useProviderRows: select => select(faces[index].hooks.providerRows.getSnapshot()),
    } : {}),
    ...(faces[index].hooks.credential ? { useCredential: select => select(faces[index].hooks.credential.getSnapshot()) } : {}),
  })
  const expand = node => {
    if (Array.isArray(node)) return node.map((child, index) => {
      const expanded = expand(child)
      return expanded && typeof expanded === 'object' && !Array.isArray(expanded) ? { ...expanded, key: expanded.key ?? String(index) } : expanded
    })
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function') return expand(node.type(node.props))
    return { ...node, props: { ...node.props, children: expand(node.props?.children) } }
  }
  const tree = () => { cursor = 0; return components.map((Component, index) => expand(Component(props(index)))) }
  const render = () => renderToStaticMarkup(interactive ? tree() : components.map((Component, index) => createElement(Component, { ...props(index), key: index })))
  const nodes = (section) => {
    const result = []
    const visit = node => {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(visit); return }
      result.push(node)
      visit(node.props?.children)
    }
    visit(tree())
    if (!section) return result
    const form = result.find(node => node.type === 'form' && node.props['aria-label'] === section)
    result.length = 0
    visit(form)
    return result
  }
  const field = name => nodes().find(node => node.props?.name === name)
  const button = (label, section = 'searchSettings') => (label.startsWith('key') ? nodes() : nodes(section)).find(node => node.type === 'button' && node.props.children === label)
  const change = (name, value) => field(name).props.onChange({ target: { value } })
  const submit = async (section = 'searchSettings') => { nodes(section).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await tick() }
  return { face, faces, configs, calls, styles, render,
    overview: (view = 'page') => renderToStaticMarkup(createElement(components.at(-1), { ...props(components.length - 1), view })),
    updateOverview: (selection, result = inventoryResult) => { web = selection; inventoryResult = result; for (const listener of settingsListeners) listener(); onInventory?.() },
    inventoryListener: () => onInventory, renderComponent: index => renderToStaticMarkup(createElement(components[index], props(index))), field, button, change, submit, refuse: error => { mutationResult = error ?? false }, setConfig: (value, entry = 'dsh-search-plugin') => { configs[entry] = value; for (const fn of formListeners[entry]) fn() }, notify: ref => onCredential?.(ref), formChanged: () => onForm?.(), dispose: () => { for (const cleanup of cleanups.reverse()) cleanup() } }
}

test('shared root overview remains available without credentials and with both provider rows disabled', async () => {
  const app = harness({}, false, false)
  app.updateOverview({ searchProvider: 'deepseek-search-api', fetchProvider: 'http' }, { ok: true, value: { entries: [
    { entryId: 'dsh-search-plugin', moduleName: 'dsh-search-plugin/search', enabled: false },
    { entryId: 'dsh-search-fetch', moduleName: 'dsh-search-plugin/fetch', enabled: false },
    { entryId: 'dsh-search-session-query-tool', moduleName: 'dsh-search-plugin/session-query', enabled: true },
  ] } })
  await tick()
  const html = app.overview()
  assert.match(html, /deepseek-search-api/)
  assert.match(html, /<code>http<\/code>/)
  assert.equal((html.match(/rowDisabled/g) || []).length, 2)
  assert.equal((html.match(/routedElsewhere/g) || []).length, 2)
  assert.match(html, /sessionQueryRow<\/dt><dd>rowEnabled/)
  assert.match(html, /sessionQueryHint/)
  assert.doesNotMatch(html, /<form|<input|<select|credentials/)
  assert.deepEqual(Object.keys(app.faces.at(-1).hooks), ['settings', 'providerRows'])
  assert.equal(app.faces.at(-1).mutateWebConfig, undefined)
  assert.equal(app.overview('summary'), 'description')
  app.updateOverview({ searchProvider: 'codex', fetchProvider: 'search-http' })
  await tick()
  assert.equal((app.overview().match(/routedHere/g) || []).length, 2)
  assert.equal((app.overview().match(/rowDisabled/g) || []).length, 2, 'selection never implies enablement')
  app.updateOverview({}, { ok: true, value: { entries: [
    { entryId: 'dsh-search-session-query-tool', moduleName: 'dsh-search-plugin/session-query', enabled: false },
  ] } })
  await tick()
  assert.match(app.overview(), /sessionQueryRow<\/dt><dd>rowDisabled/)
  assert.doesNotMatch(app.overview(), /routedHere|routedElsewhere/)
  app.dispose()
  assert.equal(app.inventoryListener(), undefined)
})

test('overview distinguishes inventory errors, missing rows and absent routing', async () => {
  const app = harness()
  app.updateOverview({}, { ok: false, error: { message: 'denied' } })
  await tick()
  assert.match(app.overview(), /overviewRowsError/)
  assert.match(app.overview(), /providerUnselected/)
  assert.doesNotMatch(app.overview(), /rowDisabled|routedElsewhere/)
  app.updateOverview(undefined, { ok: true, value: { entries: [] } })
  await tick()
  assert.match(app.overview(), /rowUnavailable/)
  assert.match(app.overview(), /unavailable/)
  assert.doesNotMatch(app.overview(), /routedHere|routedElsewhere/)
  app.dispose()
})

test('overview labels Host automatic selection separately from plugin routing and stays read-only', () => {
  const app = harness()
  app.updateOverview({ searchProvider: null, fetchProvider: 'search-http' })
  assert.match(app.overview(), /<code>hostAutoSelection<\/code>/)
  assert.doesNotMatch(app.overview(), /<form|<select|searchRoutingAuto/)
  app.updateOverview({ searchProvider: '', fetchProvider: 'search-http' })
  assert.match(app.overview(), /<code><\/code>/)
  assert.doesNotMatch(app.overview(), /hostAutoSelection/)
  assert.equal(app.calls.some(call => call[0] === 'mutate'), false)
  app.dispose()
})

test('auto and configured routing save only the search component and retain both protocol configurations', async () => {
  for (const protocol of ['codex-alpha', 'deepseek-search-api']) {
    const app = harness({}, true)
    const config = app.configs['dsh-search-plugin']
    const value = { ...config.value, protocol, timeoutMs: 61000, maxResponseBytes: 2100000, maxAnswerChars: 17000, openaiProvider: 'openai-work', deepseekEndpoint: 'https://deepseek.example.test/v1/tools', deepseekCredentialRef: 'DEEPSEEK_CUSTOM', deepseekCount: 20 }
    app.setConfig({ ...config, value })
    const fetchBefore = structuredClone(app.configs['dsh-search-fetch'])
    assert.equal(app.field('searchRouting').props.value, 'auto')
    assert.equal(app.field('searchRouting').props['aria-describedby'], 'route-hint route-hint-native')
    assert.match(app.render(), /id="route-hint"[^>]*>searchRoutingAutoHint/)
    assert.match(app.render(), /id="route-hint-native"[^>]*>nativeSearchHint/)
    assert.equal(app.button('save').props.disabled, true)
    for (const searchRouting of ['configured', 'auto']) {
      const revision = app.configs['dsh-search-plugin'].revision
      app.change('searchRouting', searchRouting)
      if (searchRouting === 'configured') {
        assert.equal(app.field('searchRouting').props['aria-describedby'], 'route-hint')
        assert.match(app.render(), /id="route-hint"[^>]*>searchRoutingConfiguredHint/)
        assert.doesNotMatch(app.render(), /nativeSearchHint/)
      }
      await app.submit()
      const call = app.calls.filter(call => call[0] === 'mutate').at(-1)
      assert.deepEqual(JSON.parse(JSON.stringify(call)), ['mutate', [{ op: 'set', path: ['searchRouting'], value: searchRouting }], revision, 'dsh-search-plugin'])
      assert.deepEqual(app.configs['dsh-search-plugin'].value, { ...value, searchRouting })
      assert.deepEqual(app.configs['dsh-search-fetch'], fetchBefore)
      assert.equal(app.button('save').props.disabled, true)
    }
    assert.match(app.overview(), /<code>codex<\/code>/)
    assert.match(app.overview(), /<code>search-http<\/code>/)
    assert.equal(app.calls.some(call => call[0] === 'set' || call[0] === 'unset'), false, 'routing never writes credentials')
    app.dispose()
  }
})

test('search routing retains rejected drafts and fences shared configuration conflicts', async () => {
  for (const failure of [undefined, new Error('transport failed')]) {
    const app = harness({}, true)
    app.change('searchRouting', 'configured')
    app.refuse(failure)
    await app.submit()
    assert.match(app.render(), /role="status">failed/)
    assert.equal(app.field('searchRouting').props.value, 'configured')
    assert.equal(app.configs['dsh-search-plugin'].value.searchRouting, undefined)
    const current = app.configs['dsh-search-plugin']
    app.setConfig({ ...current, value: { ...current.value, searchRouting: 'auto', protocol: 'deepseek-search-api' }, revision: current.revision + 1 })
    assert.equal(app.field('searchRouting').props.value, 'configured')
    assert.equal(app.button('save').props.disabled, true)
    assert.equal(app.button('reset').props.disabled, true)
    assert.match(app.render(), /role="alert">conflict/)
    await app.submit()
    app.button('reset').props.onClick()
    await tick()
    assert.equal(app.calls.filter(call => call[0] === 'mutate').length, 1)
    app.button('discard').props.onClick()
    assert.equal(app.field('searchRouting').props.value, 'auto')
    assert.equal(app.field('protocol').props.value, 'deepseek-search-api')
    assert.doesNotMatch(app.render(), /role="alert">conflict|role="status">failed/)
    app.dispose()
  }
})

test('search routing shares read-only, loading and unavailable form states', async () => {
  const app = harness({}, true)
  app.change('searchRouting', 'configured')
  app.setConfig({ ...app.configs['dsh-search-plugin'], writable: false })
  assert.match(app.render(), /<fieldset disabled=""/)
  assert.match(app.render(), /role="status">readOnly/)
  assert.equal(app.button('save').props.disabled, true)
  assert.equal(app.button('reset').props.disabled, true)
  await app.submit()
  app.button('reset').props.onClick()
  await tick()
  assert.equal(app.calls.some(call => call[0] === 'mutate'), false)
  assert.equal(app.field('searchRouting').props.value, 'configured')
  for (const status of ['loading', 'unavailable']) {
    app.setConfig({ status, writable: false })
    assert.equal(app.field('searchRouting'), undefined)
    assert.match(app.render(), new RegExp(`role="status">${status}`))
  }
  app.dispose()
})

test('each component row renders only its own editor and no outer bundle entry is registered', () => {
  const app = harness()
  assert.match(app.renderComponent(0), /aria-label="searchSettings"/)
  assert.doesNotMatch(app.renderComponent(0), /aria-label="fetchSettings"/)
  assert.match(app.renderComponent(1), /aria-label="fetchSettings"/)
  assert.doesNotMatch(app.renderComponent(1), /aria-label="searchSettings"/)
  app.dispose()
})

test('component editors use preserved live configuration and write revision without a bundle form', async () => {
  const app = harness()
  assert.match(app.render(), /value="https:\/\/search\.example\.test\/v1\/alpha\/search"/)
  assert.doesNotMatch(app.render(), /unavailable/)
  let changes = 0
  const off = app.face.hooks.config.subscribe(() => changes++)
  app.setConfig({ status: 'ready', value: { authMode: 'credential', endpoint: 'https://rotated.example.test/v1/alpha/search' }, revision: 8, writable: false })
  assert.equal(changes, 1)
  assert.match(app.render(), /value="https:\/\/rotated\.example\.test\/v1\/alpha\/search"/)
  assert.match(app.render(), /readOnly/)
  const ops = [{ op: 'set', path: ['endpoint'], value: 'https://next.example.test/v1/alpha/search' }]
  assert.equal(await app.face.mutateConfig(ops, 8), true)
  assert.deepEqual(app.calls.find(call => call[0] === 'mutate'), ['mutate', ops, 8, 'dsh-search-plugin'])
  off()
  app.setConfig({ status: 'loading' })
  assert.match(app.render(), /loading/)
  app.setConfig({ status: 'unavailable' })
  assert.match(app.render(), /unavailable/)
  app.dispose()
})

test('Fetch reads validated mirror values even when callback serialization leaves the generic form loading', async () => {
  const app = harness({}, true, false, true)
  app.setConfig({ status: 'ready', value: { fetchAllowedCidrs: ['198.18.0.0/15', '192.168.96.0/20'], fetchTimeoutMs: 30000 }, revision: 41, writable: true }, 'dsh-search-fetch')
  assert.match(app.render(), /198\.18\.0\.0\/15/)
  assert.match(app.render(), /192\.168\.96\.0\/20/)
  const source = app.face.hooks.config
  assert.equal(source.getSnapshot(), source.getSnapshot(), 'React snapshots remain stable between mirror updates')
  app.change('fetchTimeoutMs', '31000')
  await app.submit('fetchSettings')
  assert.deepEqual(JSON.parse(JSON.stringify(app.calls.find(call => call[0] === 'mutate'))), ['mutate', [{ op: 'set', path: ['fetchTimeoutMs'], value: 31000 }], 41, 'dsh-search-fetch'])
  assert.equal(source.getSnapshot().revision, 42)
  app.setConfig({ status: 'unavailable' }, 'dsh-search-fetch')
  assert.match(app.render(), /unavailable/)
  app.dispose()
})

test('authentication mode shows only its relevant configuration and never a model field', () => {
  const app = harness()
  const independent = app.render()
  assert.match(independent, /<span>endpoint<\/span>/)
  assert.match(independent, /<span>credentialRef<\/span>/)
  assert.doesNotMatch(independent, /<span>openaiProvider<\/span>|<span>model<\/span>/)
  app.setConfig({ status: 'ready', value: { authMode: 'openai', openaiProvider: 'openai-work' }, revision: 8, writable: true })
  const reused = app.render()
  assert.match(reused, /value="openai-work"/)
  assert.doesNotMatch(reused, /<span>endpoint<\/span>|<span>credentialRef<\/span>|<span>model<\/span>|type="password"/)
  app.dispose()
})

test('credential writes use the credentials namespace, never return plaintext, and refresh status', async () => {
  const app = harness()
  await tick()
  const source = app.face.hooks.credential
  assert.equal(source.getSnapshot().ref, 'DSH_CODEX_API_KEY')
  assert.equal(source.getSnapshot().info.writable, true)
  await app.face.storeCredential('MY_SEARCH_KEY', 'private-value')
  await tick()
  assert.ok(app.calls.some(call => call[0] === 'set' && call[1] === 'MY_SEARCH_KEY' && call[2] === 'private-value'))
  assert.equal(JSON.stringify(source.getSnapshot()).includes('private-value'), false)
  await app.face.removeCredential('MY_SEARCH_KEY')
  await tick()
  assert.ok(app.calls.some(call => call[0] === 'unset' && call[1] === 'MY_SEARCH_KEY'))
  const count = app.calls.length
  app.notify('OTHER_KEY')
  assert.equal(app.calls.length, count, 'irrelevant credential events do not reload the active reference')
  app.notify('MY_SEARCH_KEY')
  assert.equal(app.calls.length, count + 1)
  app.dispose()
  assert.equal(app.styles.length, 0)
  assert.ok(app.calls.some(call => call[0] === 'slot-disposed'))
})

test('rc.4 RemoteResult failures are visible and secret write failure does not become success', async () => {
  const failure = new Error('permission denied')
  const app = harness({
    describe: async () => ({ ok: false, error: failure }),
    set: async () => ({ ok: false, error: failure }),
    unset: async () => ({ ok: false, error: failure }),
  })
  await tick()
  assert.equal(app.face.hooks.credential.getSnapshot().error, true)
  await assert.rejects(app.face.storeCredential('MY_KEY', 'secret'), /permission denied/)
  await assert.rejects(app.face.removeCredential('MY_KEY'), /permission denied/)
  app.dispose()
})

test('credential source fences stale requests and late answers after disposal', async () => {
  const pending = []
  const app = harness({ describe: refs => new Promise(resolve => pending.push({ ref: refs[0], resolve })) })
  const source = app.face.hooks.credential
  app.face.describeCredential('NEW_KEY')
  pending[1].resolve({ ok: true, value: { NEW_KEY: { configured: true, writable: false, source: 'env' } } })
  await tick()
  pending[0].resolve({ ok: true, value: { DSH_CODEX_API_KEY: { configured: false, writable: true } } })
  await tick()
  assert.equal(source.getSnapshot().ref, 'NEW_KEY')
  assert.equal(source.getSnapshot().info.configured, true)
  assert.equal(source.getSnapshot().info.writable, false)
  let updates = 0
  source.subscribe(() => updates++)
  app.face.describeCredential('LAST_KEY')
  assert.equal(updates, 1)
  const before = source.getSnapshot()
  app.dispose()
  pending[2].resolve({ ok: true, value: { LAST_KEY: { configured: true, writable: true } } })
  await tick()
  assert.equal(source.getSnapshot(), before)
  assert.equal(updates, 1)
  app.face.describeCredential('AFTER_DISPOSAL')
  assert.equal(pending.length, 3)
})

test('protocol switching preserves both drafts and saves them atomically with routing without clearing hidden values', async () => {
  const app = harness({}, true)
  app.change('searchRouting', 'configured')
  app.change('endpoint', 'https://alpha.test/search')
  app.change('protocol', 'deepseek-search-api')
  assert.equal(app.field('endpoint'), undefined)
  assert.equal(app.field('timeoutMs'), undefined, 'Alpha limits are not advertised for the official DeepSeek adapter')
  assert.equal(app.field('deepseekEndpoint').props.value, 'https://api.deepseek.com/v1/tools')
  assert.equal(app.field('deepseekCount').props.max, 50)
  app.change('deepseekEndpoint', 'https://deepseek.test/v1/tools')
  app.change('deepseekCount', '25')
  app.change('protocol', 'codex-alpha')
  assert.equal(app.field('endpoint').props.value, 'https://alpha.test/search')
  app.change('protocol', 'deepseek-search-api')
  assert.equal(app.field('deepseekCount').props.value, '25')
  await app.submit()
  const write = app.calls.find(call => call[0] === 'mutate')
  assert.equal(write[2], 7)
  const values = Object.fromEntries(write[1].map(op => [op.path[0], op.value]))
  assert.deepEqual(values, { searchRouting: 'configured', protocol: 'deepseek-search-api', endpoint: 'https://alpha.test/search', deepseekEndpoint: 'https://deepseek.test/v1/tools', deepseekCount: 25 })
  app.dispose()
})

test('fetch saves only its four fields and has no CIDR preset', async () => {
  const app = harness({}, true)
  app.change('endpoint', 'invalid-search-draft')
  app.change('fetchAllowedCidrs', ' 10.0.0.0/8\n\n198.18.0.0/15 ')
  assert.equal(app.button('cidrPreset', 'fetchSettings'), undefined)
  app.change('fetchTimeoutMs', '45000')
  await app.submit('fetchSettings')
  const ops = app.calls.find(call => call[0] === 'mutate')[1]
  assert.deepEqual(JSON.parse(JSON.stringify(ops)), [
    { op: 'set', path: ['fetchAllowedCidrs'], value: ['10.0.0.0/8', '198.18.0.0/15'] },
    { op: 'set', path: ['fetchTimeoutMs'], value: 45000 },
  ])
  assert.equal(app.field('endpoint').props.value, 'invalid-search-draft')
  app.dispose()
})

test('selected protocol credential uses official credential writes and clears plaintext on switching', async () => {
  const app = harness({}, true)
  await tick()
  app.change('key', 'alpha-secret')
  app.change('protocol', 'deepseek-search-api')
  await tick()
  assert.equal(app.face.hooks.credential.getSnapshot().ref, 'DEEPSEEK_API_KEY')
  assert.equal(app.field('key').props.value, '')
  app.change('deepseekCredentialRef', 'DEEPSEEK_CUSTOM')
  await tick()
  app.change('key', 'deepseek-secret')
  await app.button('keySave').props.onClick()
  await tick()
  assert.ok(app.calls.some(call => call[0] === 'set' && call[1] === 'DEEPSEEK_CUSTOM' && call[2] === 'deepseek-secret'))
  assert.equal(app.field('key').props.value, '')
  app.change('protocol', 'codex-alpha')
  assert.equal(app.field('key').props.value, '')
  assert.equal(app.calls.some(call => call[0] === 'mutate'), false)
  app.dispose()
})

test('save validation, refusal, conflict discard and reset use real action handlers', async () => {
  const app = harness({}, true)
  app.change('protocol', 'deepseek-search-api')
  app.change('deepseekCount', '51')
  await app.submit()
  assert.match(app.render(), /invalid/)
  assert.equal(app.calls.some(call => call[0] === 'mutate'), false)
  app.change('deepseekCount', '20')
  app.refuse()
  await app.submit()
  assert.match(app.render(), /failed/)
  assert.equal(app.field('deepseekCount').props.value, '20', 'rejected save retains the draft')
  app.setConfig({ status: 'ready', value: { protocol: 'deepseek-search-api', deepseekCount: 30 }, revision: 8, writable: true })
  assert.equal(app.button('save').props.disabled, true)
  assert.equal(app.button('reset').props.disabled, true)
  const writes = app.calls.filter(call => call[0] === 'mutate').length
  await app.submit()
  assert.equal(app.calls.filter(call => call[0] === 'mutate').length, writes)
  app.button('discard').props.onClick()
  assert.equal(app.field('deepseekCount').props.value, '30')
  assert.doesNotMatch(app.render(), /role="alert"/)
  await app.button('reset').props.onClick()
  await tick()
  const reset = app.calls.filter(call => call[0] === 'mutate').at(-1)
  assert.equal(reset[2], 8)
  assert.ok(reset[1].every(op => op.op === 'unset'))
  for (const field of ['searchRouting', 'protocol', 'endpoint', 'deepseekEndpoint', 'deepseekCredentialRef', 'deepseekCount']) {
    assert.ok(reset[1].some(op => op.path[0] === field))
  }
  app.dispose()
})

test('saved protocol chooses its credential reference on host updates', async () => {
  const app = harness()
  app.setConfig({ status: 'ready', value: { protocol: 'deepseek-search-api' }, revision: 8, writable: true })
  await tick()
  assert.equal(app.face.hooks.credential.getSnapshot().ref, 'DEEPSEEK_API_KEY')
  app.setConfig({ status: 'ready', value: { protocol: 'deepseek-search-api', deepseekCredentialRef: 'CUSTOM_REF' }, revision: 9, writable: true })
  await tick()
  assert.equal(app.face.hooks.credential.getSnapshot().ref, 'CUSTOM_REF')
  app.dispose()
})


test('search save and each reset leave the other form draft untouched', async () => {
  const app = harness({}, true)
  app.change('fetchTimeoutMs', '0')
  app.change('endpoint', 'https://next.test/search')
  await app.submit()
  let write = app.calls.filter(call => call[0] === 'mutate').at(-1)
  assert.deepEqual(JSON.parse(JSON.stringify(write[1])), [{ op: 'set', path: ['endpoint'], value: 'https://next.test/search' }])
  assert.equal(app.field('fetchTimeoutMs').props.value, '0')
  await app.submit('fetchSettings')
  assert.match(app.render(), /fetchInvalid/)
  assert.equal(app.calls.filter(call => call[0] === 'mutate').length, 1)
  app.change('endpoint', 'https://unsaved.test/search')
  app.button('reset', 'fetchSettings').props.onClick()
  await tick()
  write = app.calls.filter(call => call[0] === 'mutate').at(-1)
  assert.equal(write[2], 41)
  assert.equal(write[3], 'dsh-search-fetch')
  assert.deepEqual(JSON.parse(JSON.stringify(write[1])), ['fetchAllowedCidrs', 'fetchTimeoutMs', 'fetchMaxResponseBytes', 'fetchMaxContentChars'].map(field => ({ op: 'unset', path: [field] })))
  assert.equal(app.field('endpoint').props.value, 'https://unsaved.test/search')
  app.change('fetchTimeoutMs', '42000')
  app.button('reset').props.onClick()
  await tick()
  write = app.calls.filter(call => call[0] === 'mutate').at(-1)
  assert.ok(write[1].every(op => op.op === 'unset' && !op.path[0].startsWith('fetch')))
  assert.equal(app.field('fetchTimeoutMs').props.value, '42000')
  app.change('authMode', 'credential')
  app.change('endpoint', 'https://retained.test/search')
  app.button('discard', 'fetchSettings').props.onClick()
  assert.equal(app.field('endpoint').props.value, 'https://retained.test/search')
  app.change('fetchTimeoutMs', '43000')
  app.button('discard').props.onClick()
  assert.equal(app.field('fetchTimeoutMs').props.value, '43000')
  app.dispose()
})

test('each entry fences only its own conflicts while the other editor saves and resets', async () => {
  for (const changed of ['dsh-search-plugin', 'dsh-search-fetch']) {
    const app = harness({}, true)
    app.change('endpoint', 'https://draft.test/search')
    app.change('fetchTimeoutMs', '42000')
    const isSearch = changed === 'dsh-search-plugin'
    const section = isSearch ? 'searchSettings' : 'fetchSettings'
    const otherSection = isSearch ? 'fetchSettings' : 'searchSettings'
    const otherEntry = isSearch ? 'dsh-search-fetch' : 'dsh-search-plugin'
    const before = app.configs[changed]
    app.setConfig({ ...before, revision: before.revision + 1 }, changed)
    const updated = app.configs[changed]
    assert.equal(app.button('save', section).props.disabled, true)
    assert.equal(app.button('reset', section).props.disabled, true)
    assert.equal(app.button('save', otherSection).props.disabled, false)
    await app.submit(section)
    app.button('reset', section).props.onClick()
    await tick()
    assert.equal(app.calls.some(call => call[0] === 'mutate'), false)
    const otherRevision = app.configs[otherEntry].revision
    await app.submit(otherSection)
    assert.equal(app.configs[otherEntry].revision, otherRevision + 1)
    assert.equal(app.calls.filter(call => call[0] === 'mutate').at(-1)[3], otherEntry)
    app.button('reset', otherSection).props.onClick()
    await tick()
    assert.equal(app.configs[otherEntry].revision, otherRevision + 2)
    assert.equal(app.configs[changed], updated)
    assert.equal(app.field(isSearch ? 'endpoint' : 'fetchTimeoutMs').props.value, isSearch ? 'https://draft.test/search' : '42000')
    assert.equal(app.button('save', section).props.disabled, true)
    app.button('discard', section).props.onClick()
    assert.equal(app.button('reset', section).props.disabled, false)
    app.dispose()
  }
})

test('Fetch remains editable without remote.credentials and exposes no search credential face', async () => {
  const app = harness({}, true, false)
  assert.equal(app.face.hooks.credential, undefined)
  assert.equal(app.face.storeCredential, undefined)
  assert.doesNotMatch(app.render(), /searchSettings|unavailable/)
  app.change('fetchTimeoutMs', '45000')
  await app.submit('fetchSettings')
  const write = app.calls.find(call => call[0] === 'mutate')
  assert.equal(write[2], 41)
  assert.equal(write[3], 'dsh-search-fetch')
  assert.equal(app.configs['dsh-search-fetch'].value.fetchTimeoutMs, 45000)
  assert.equal(app.configs['dsh-search-plugin'].revision, 7)
  app.button('reset', 'fetchSettings').props.onClick()
  await tick()
  assert.equal(app.configs['dsh-search-fetch'].revision, 43)
  assert.equal(app.configs['dsh-search-fetch'].value.fetchTimeoutMs, undefined)
  app.dispose()
})
