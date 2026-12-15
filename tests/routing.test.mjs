import test from 'node:test'
import assert from 'node:assert/strict'
import { DeepSeekAuth } from '@deepseek-ai/dsh-deepseek-auth'
import { Context } from '@deepseek-ai/cordis'
import { WebRuntime } from '@deepseek-ai/dsh-web'
import { WEB_SEARCH_DEEPSEEK_SETTINGS_NAMESPACE } from '@deepseek-ai/dsh-web-search-deepseek'
import { Config } from '../lib/search-component.js'
import { ConfiguredSearchProvider } from '../lib/connection.js'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as webTools from '@deepseek-ai/dsh-tool-web'

const protocols = ['codex-alpha', 'deepseek-search-api']
const nativeRoutes = ['deepseek-official', 'deepseek-account']
const nativeBase = 'https://native.example.test/anthropic/v1'
const alphaEndpoint = 'https://alpha.example.test/v1/alpha/search'
const apiBase = 'https://api.example.test/v1/tools'

function responseFor(kind) {
  const results = [1, 2].map(n => ({ url: `https://result.example.test/${kind}/${n}`, title: `${kind} ${n}`, snippet: 'fixture excerpt', date: null }))
  return Response.json(kind === 'native'
    ? { content: [{ type: 'web_search_tool_result', content: results.map(result => ({ type: 'web_search_result', ...result })) }] }
    : kind === 'codex-alpha' ? { output: 'Alpha answer', results } : { results })
}

// Only infrastructure boundaries are faked. Routing, WebRuntime selection, native
// apply/auth/readiness and both saved-protocol implementations run unchanged.
async function fixture(t, input = {}) {
  const ctx = new Context()
  const state = {
    native: { baseURL: nativeBase, apiKeyEnv: 'TEST_NATIVE_KEY', model: 'fixture-search-model', maxTokens: 512, maxUses: 2 },
    enabled: true,
    sessionRequest: undefined,
    accountToken: 'fake-account-token',
    keys: new Map([['TEST_NATIVE_KEY', 'fake-native-key'], ['TEST_ALPHA_KEY', 'fake-alpha-key'], ['TEST_API_KEY', 'fake-api-key']]),
    agents: [],
  }
  const calls = { network: [], settings: [], resolved: [], described: [], account: [], events: [] }
  const config = Config({
    authMode: 'credential', endpoint: alphaEndpoint, credentialRef: 'TEST_ALPHA_KEY',
    deepseekEndpoint: apiBase, deepseekCredentialRef: 'TEST_API_KEY', ...input,
  })
  const webConfig = WebRuntime.Config({ searchProvider: 'codex' })
  let removeSettings
  const owner = await ctx.plugin(child => {
    child.provide('credentials', {
      resolve: async ref => { calls.resolved.push(ref); const value = state.keys.get(ref); return value === undefined ? undefined : { value } },
      describe: async ref => { calls.described.push(ref); return { configured: state.keys.has(ref) } },
    })
    removeSettings = child.provide('settings', {
      describe: options => {
        calls.settings.push(options)
        return state.enabled ? [{ ns: WEB_SEARCH_DEEPSEEK_SETTINGS_NAMESPACE, value: state.native }] : []
      },
    })
    child.provide('agents', {
      list: () => state.agents,
      get: id => state.agents.find(agent => agent.id === id),
      currentInitiator: () => state.sessionRequest === undefined ? undefined : { session: {
        requestContext: () => state.sessionRequest,
        append: (...args) => calls.events.push(args),
      } },
    })
    child.provide('deepseekAccount', {
      resolveRequestCredential: async endpoint => { calls.account.push(endpoint); return state.accountToken === undefined ? undefined : { headers: { 'x-dsh-auth-token': state.accountToken } } },
    })
    new DeepSeekAuth(child)
    child.effect(() => child.deepseekAuth.connect('account', 'deepseek-account', () => ({ baseURL: nativeBase })))
    child.effect(() => child.deepseekAuth.connect('api-key', 'deepseek-official', () => ({ baseURL: nativeBase, reference: 'TEST_NATIVE_KEY' })))
    new WebRuntime(child, webConfig)
    child.web.registerSearchProvider(new ConfiguredSearchProvider(child, config))
  })
  const scopes = new Set()
  owner.ctx.on('internal/plugin', fiber => { if (fiber.uid !== null) scopes.add(fiber) })
  const registrySize = ctx.registry.size
  function assertReleased() {
    assert.equal(ctx.registry.size, registrySize, 'temporary plugin registrations must be removed')
    for (const fiber of scopes) {
      assert.equal(fiber.uid, null, 'temporary fiber must be disposed')
      assert.equal(fiber.ctx.get('web'), undefined, 'isolated WebRuntime must be removed')
    }
    assert.equal(webConfig.searchProvider.get(), 'codex', 'host selection must not be changed')
  }
  t.after(async () => { try { assertReleased() } finally { await owner.dispose() } })
  const f = { ctx: owner.ctx, state, calls, scopes, config, webConfig, removeSettings, assertReleased, respond: call => responseFor(call.kind) }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const endpoint = String(url)
    const kind = endpoint.endsWith('/messages') ? 'native'
      : endpoint.endsWith('/alpha/search') ? 'codex-alpha'
        : endpoint.endsWith('/tools/search') ? 'deepseek-search-api' : undefined
    assert.ok(kind, `unexpected mocked endpoint: ${endpoint}`)
    const call = { endpoint, kind, headers: new Headers(init.headers), body: JSON.parse(init.body), signal: init.signal }
    calls.network.push(call)
    return f.respond(call)
  })
  return f
}

function assertProtocol(f, kind, query = 'routing fixture') {
  assert.equal(f.calls.network.length, 1)
  const [call] = f.calls.network
  assert.equal(call.kind, kind)
  if (kind === 'native') {
    assert.equal(call.endpoint, `${nativeBase}/messages`)
    assert.equal(call.body.model, 'fixture-search-model')
    assert.equal(call.body.tools[0].type, 'web_search_20250305')
    assert.ok(call.body.messages[0].content[0].text.includes(query))
    assert.deepEqual(f.calls.settings, [undefined], 'native settings must retain literal secrets')
    assert.equal(f.scopes.size, 1)
    if (f.state.sessionRequest?.provider === 'deepseek-account') {
      assert.equal(call.headers.get('x-dsh-auth-token'), 'fake-account-token')
      assert.equal(call.headers.get('x-api-key'), null)
      assert.deepEqual(f.calls.resolved, [])
    } else {
      assert.equal(call.headers.get('x-api-key'), 'fake-native-key')
      assert.deepEqual(f.calls.resolved, ['TEST_NATIVE_KEY'])
    }
    if (f.state.sessionRequest !== undefined) {
      assert.deepEqual(f.calls.events, [['web/deepseek-search-llm-request', {
        endpoint: call.endpoint, apiVersion: call.headers.get('anthropic-version'), body: call.body,
      }]])
    }
  } else {
    assert.equal(call.endpoint, kind === 'codex-alpha' ? alphaEndpoint : `${apiBase}/search`)
    assert.equal(call.headers.get('authorization'), `Bearer ${kind === 'codex-alpha' ? 'fake-alpha-key' : 'fake-api-key'}`)
    assert.deepEqual(f.calls.resolved, [kind === 'codex-alpha' ? 'TEST_ALPHA_KEY' : 'TEST_API_KEY'])
    assert.equal(kind === 'codex-alpha' ? call.body.commands.search_query[0].q : call.body.query, query)
    assert.deepEqual(f.calls.settings, [])
    assert.equal(f.scopes.size, 0)
  }
}

for (const protocol of protocols) {
  test(`auto routing uses provider identity with saved ${protocol}`, async t => {
    const cases = [
      ...nativeRoutes.map(route => ({ label: route, route, session: { provider: route, model: 'not-a-deepseek-model' }, native: true })),
      ...['openai', 'unknown-provider', 'deepseek-proxy'].map(route => ({ label: route, route, session: { provider: route, model: 'deepseek-v4-pro' }, native: false })),
      { label: 'no initiator or request route', native: false },
      { label: 'model name without provider', session: { model: 'deepseek-v4-pro' }, native: false },
    ]
    for (const row of cases) await t.test(row.label, async t => {
      const f = await fixture(t, { protocol })
      f.state.sessionRequest = row.session
      assert.equal(f.config.searchRouting.get(), 'auto')
      const result = await f.ctx.web.search({ query: 'routing fixture', maxResults: 1, model: row.session?.model, ...(row.route ? { llmProvider: row.route } : {}) })
      const kind = row.native ? 'native' : protocol
      assertProtocol(f, kind)
      assert.deepEqual(result.sources.map(source => source.url), [`https://result.example.test/${kind}/1`])
      assert.equal(result.truncated, true)
    })
  })

  test(`configured routing keeps saved ${protocol} for both DeepSeek providers`, async t => {
    for (const route of nativeRoutes) await t.test(route, async t => {
      const f = await fixture(t, { protocol, searchRouting: 'configured' })
      f.state.sessionRequest = { provider: route }
      f.state.enabled = false
      assert.equal(await f.ctx.web.searchReady(route), true)
      await f.ctx.web.search({ query: 'routing fixture', llmProvider: route })
      assertProtocol(f, protocol)
    })
  })
}

test('requests inherit the initiating Session provider; explicit request routes take precedence', async t => {
  const cases = [
    ...nativeRoutes.map(route => ({ label: `session ${route}`, session: route, expected: 'native' })),
    { label: 'explicit non-DeepSeek overrides DeepSeek session', session: 'deepseek-official', route: 'openai', expected: 'codex-alpha' },
    { label: 'explicit unknown overrides account session', session: 'deepseek-account', route: 'unrecognized', expected: 'codex-alpha' },
    { label: 'explicit DeepSeek overrides non-DeepSeek session', session: 'openai', route: 'deepseek-official', expected: 'native' },
  ]
  for (const row of cases) await t.test(row.label, async t => {
    const f = await fixture(t)
    f.state.sessionRequest = { provider: row.session, model: 'irrelevant-model' }
    await f.ctx.web.search({ query: 'routing fixture', ...(row.route ? { llmProvider: row.route } : {}) })
    assertProtocol(f, row.expected)
  })
})

test('native Agent creation and credential refresh finish without recursive provider-change readiness', { timeout: 3000 }, async t => {
  const f = await fixture(t)
  f.state.keys.clear()
  f.state.accountToken = undefined
  let checks = 0
  let changes = 0
  const ready = ConfiguredSearchProvider.prototype.ready
  // Bound the old recursive path so this regression fails without hanging the suite.
  t.mock.method(ConfiguredSearchProvider.prototype, 'ready', function (route) {
    if (++checks > 8) return Promise.reject(new Error('recursive readiness'))
    return ready.call(this, route)
  })
  f.ctx.on('web/providers-changed', () => { changes++ })
  const tools = await f.ctx.plugin(child => {
    child.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder() { return 0 } })
    new ToolsService(child)
    nativeRegistry.apply(child)
    webTools.apply(child, webTools.Config({}))
  })
  f.scopes.delete(tools) // This consumer inherits the host web service; only adapter scopes are isolated.
  t.after(() => tools.dispose())
  const agent = { id: 'native-agent', model: { current: () => ({ provider: 'deepseek-official' }) },
    session: { requestContext: () => ({ provider: 'deepseek-official' }) } }
  f.state.agents.push(agent)
  await f.ctx.parallel('agent/created', { agent })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(checks, 1)
  assert.equal(changes, 0, 'readiness must not mutate even an isolated provider registry')
  assert.equal(tools.ctx.tools.get('web_search', agent), undefined, 'missing credentials keep search hidden')
  assert.deepEqual(f.calls.network, [])
  f.state.keys.set('TEST_NATIVE_KEY', 'fake-native-key')
  f.ctx.emit('credentials/reference-updated', 'TEST_NATIVE_KEY')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(checks, 2)
  assert.equal(changes, 0)
  const search = tools.ctx.tools.get('web_search', agent)
  assert.ok(search)
  const result = await search.execute({ queries: ['native regression'] }, { agent, signal: new AbortController().signal })
  assert.equal(result.sources.length, 2)
  assert.equal(f.calls.network[0].kind, 'native')
  assert.equal(changes, 0, 'search and disposal must not restart host readiness')
  await tools.dispose()
  f.assertReleased()
})

test('native readiness retains official key/account checks without resolving keys or accessing network', async t => {
  for (const credential of ['none', 'api-key', 'account']) await t.test(credential, async t => {
    const f = await fixture(t)
    f.state.keys.clear()
    f.state.accountToken = credential === 'account' ? 'fake-account-token' : undefined
    if (credential === 'api-key') f.state.keys.set('TEST_NATIVE_KEY', 'fake-native-key')
    assert.equal(await f.ctx.web.searchReady('deepseek-official'), credential === 'api-key')
    assert.equal(await f.ctx.web.searchReady('deepseek-account'), credential !== 'none')
    const scopeCount = f.scopes.size
    for (const route of ['openai', 'unknown-provider', undefined]) assert.equal(await f.ctx.web.searchReady(route), true)
    assert.equal(scopeCount, 2)
    assert.equal(f.scopes.size, scopeCount, 'other routes must not construct a native scope')
    assert.deepEqual(f.calls.account, [`${nativeBase}/messages`])
    assert.deepEqual(f.calls.resolved, [])
    assert.deepEqual(f.calls.network, [])
  })
})

test('native settings changes take effect on the next operation', async t => {
  const f = await fixture(t)
  await f.ctx.web.search({ query: 'before', llmProvider: 'deepseek-official' })
  f.assertReleased()
  f.state.native = {
    ...f.state.native, baseURL: 'https://rotated.example.test/anthropic/v1', model: 'rotated-search-model',
    apiKey: 'fake-rotated-literal-key', apiVersion: '2024-01-01', maxTokens: 1024, maxUses: 4,
  }
  await f.ctx.web.search({ query: 'after', llmProvider: 'deepseek-official' })
  const [before, after] = f.calls.network
  assert.equal(before.endpoint, `${nativeBase}/messages`)
  assert.equal(before.headers.get('x-api-key'), 'fake-native-key')
  assert.equal(after.endpoint, 'https://rotated.example.test/anthropic/v1/messages')
  assert.equal(after.headers.get('x-api-key'), 'fake-rotated-literal-key')
  assert.equal(after.headers.get('anthropic-version'), '2024-01-01')
  assert.equal(after.body.model, 'rotated-search-model')
  assert.equal(after.body.max_tokens, 1024)
  assert.equal(after.body.tools[0].max_uses, 4)
  assert.equal(f.scopes.size, 2)
  assert.deepEqual(f.calls.settings, [undefined, undefined])
  assert.deepEqual(f.calls.resolved, ['TEST_NATIVE_KEY'])
})

test('disabled native component or missing Settings reports unavailable without protocol fallback', async t => {
  for (const missing of ['component', 'settings-service']) await t.test(missing, async t => {
    const f = await fixture(t)
    if (missing === 'component') f.state.enabled = false
    else f.removeSettings()
    for (const route of nativeRoutes) {
      assert.equal(await f.ctx.web.searchReady(route), false)
      await assert.rejects(f.ctx.web.search({ query: 'unused', llmProvider: route }), error =>
        error.code === 'CODEX_CONFIGURATION_ERROR' && /built-in DeepSeek search component/.test(error.message))
    }
    assert.deepEqual(f.calls.network, [])
    assert.equal(f.scopes.size, 0)
  })
})

for (const protocol of protocols) {
  test(`native HTTP failure does not fall back to saved ${protocol}`, async t => {
    const f = await fixture(t, { protocol })
    f.respond = () => Response.json({ error: { message: 'fixture native failure' } }, { status: 503 })
    await assert.rejects(f.ctx.web.search({ query: 'failure', llmProvider: 'deepseek-official' }), error =>
      error.code === 'WEB_PROVIDER_ERROR' && /fixture native failure/.test(error.message))
    assert.deepEqual(f.calls.network.map(call => call.kind), ['native'])
    assert.deepEqual(f.calls.resolved, ['TEST_NATIVE_KEY'])
    assert.equal(f.scopes.size, 1)
  })

  test(`pre-aborted searches dispatch nothing with saved ${protocol}`, async t => {
    for (const route of [...nativeRoutes, 'openai']) await t.test(route, async t => {
      const f = await fixture(t, { protocol })
      const reason = new Error('fixture pre-abort')
      await assert.rejects(f.ctx.web.search({ query: 'unused', llmProvider: route }, AbortSignal.abort(reason)), error => error === reason)
      assert.deepEqual(f.calls.network, [])
      assert.deepEqual(f.calls.settings, [])
      assert.deepEqual(f.calls.resolved, [])
      assert.equal(f.scopes.size, 0)
    })
  })
}

test('overlapping native and Alpha calls keep host selection and cancellation independent', async t => {
  for (const cancelled of ['native', 'codex-alpha']) await t.test(`cancel ${cancelled}`, async t => {
    const f = await fixture(t)
    const controllers = { native: new AbortController(), 'codex-alpha': new AbortController() }
    const entered = { native: Promise.withResolvers(), 'codex-alpha': Promise.withResolvers() }
    const release = {}
    t.after(() => { for (const controller of Object.values(controllers)) controller.abort() })
    f.respond = call => new Promise((resolve, reject) => {
      const abort = () => reject(call.signal.reason)
      call.signal.addEventListener('abort', abort, { once: true })
      release[call.kind] = () => {
        call.signal.removeEventListener('abort', abort)
        resolve(responseFor(call.kind))
      }
      entered[call.kind].resolve()
    })
    const pending = {
      native: f.ctx.web.search({ query: 'native concurrent', llmProvider: 'deepseek-official' }, controllers.native.signal),
      'codex-alpha': f.ctx.web.search({ query: 'alpha concurrent', llmProvider: 'openai' }, controllers['codex-alpha'].signal),
    }
    const rejection = assert.rejects(pending[cancelled], error => error.code === 'WEB_ABORTED')
    await Promise.all(Object.values(entered).map(entry => entry.promise))
    const native = f.calls.network.find(call => call.kind === 'native')
    const alpha = f.calls.network.find(call => call.kind === 'codex-alpha')
    assert.equal(native.signal, controllers.native.signal)
    assert.notEqual(native.signal, alpha.signal)
    assert.equal(native.headers.get('x-api-key'), 'fake-native-key')
    assert.equal(alpha.headers.get('authorization'), 'Bearer fake-alpha-key')
    assert.ok(native.body.messages[0].content[0].text.includes('native concurrent'))
    assert.equal(alpha.body.commands.search_query[0].q, 'alpha concurrent')
    assert.equal(f.webConfig.searchProvider.get(), 'codex')
    assert.equal(await f.ctx.web.searchReady('openai'), true)
    controllers[cancelled].abort(new Error('fixture concurrent abort'))
    await rejection
    const surviving = cancelled === 'native' ? 'codex-alpha' : 'native'
    assert.equal(f.calls.network.find(call => call.kind === surviving).signal.aborted, false)
    release[surviving]()
    const result = await pending[surviving]
    assert.equal(result.sources[0].url, `https://result.example.test/${surviving}/1`)
    assert.equal(f.calls.network.length, 2)
    assert.equal(f.scopes.size, 1)
    f.assertReleased()
  })
})
