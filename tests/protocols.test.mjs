import { Context } from '@deepseek-ai/cordis'
import { DeepSeekAuth } from '@deepseek-ai/dsh-deepseek-auth'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Config } from '../lib/index.js'
import { ConfiguredSearchProvider } from '../lib/connection.js'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { updateVolatile } = createRequire(require.resolve('@deepseek-ai/schemastery'))('@deepseek-ai/cosmokit')

test('protocol selection changes live, keeps credential domains separate and uses official DeepSeek request', async t => {
  const config = Config({ protocol: 'deepseek-search-api', deepseekEndpoint: 'https://search.example.test/v1/tools', deepseekCount: 8 })
  const refs = []
  const ctx = new Context()
  const owner = await ctx.plugin(child => {
    child.provide('credentials', { resolve: async ref => { refs.push(ref); return { value: 'test-deepseek-key' } } })
    new DeepSeekAuth(child)
  })
  t.after(() => owner.dispose())
  const network = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://search.example.test/v1/tools/search')
    assert.deepEqual(JSON.parse(init.body), { query: 'query', count: 3, need_content: false })
    return new Response(JSON.stringify({ results: [{ url: 'https://example.com', title: 'Example', snippet: 'text', date: null }] }))
  })
  const provider = new ConfiguredSearchProvider(ctx, config)
  const result = await provider.search({ query: 'query', maxResults: 3 })
  assert.deepEqual(result.sources, [{ url: 'https://example.com', title: 'Example', snippet: 'text' }])
  assert.deepEqual(refs, ['DEEPSEEK_API_KEY'])
  updateVolatile(config.protocol, Config({ protocol: 'codex-alpha' }).protocol)
  await assert.rejects(provider.search({ query: 'unused' }), /OpenAI authentication reuse/)
  assert.equal(network.mock.callCount(), 1)
})

test('schema rejects unknown protocols, invalid count and malformed address allowlists', () => {
  assert.throws(() => Config({ protocol: 'guess' }))
  assert.throws(() => Config({ deepseekCount: 51 }))
  assert.throws(() => Config({ fetchAllowedCidrs: ['198.18.0.1/15'] }))
  assert.deepEqual(Config({}).fetchAllowedCidrs.get(), [])
  assert.deepEqual(Config({ fetchAllowedCidrs: ['198.18.0.0/15', '192.168.96.0/20'] }).fetchAllowedCidrs.get(), ['198.18.0.0/15', '192.168.96.0/20'])
})

async function apiFixture(t) {
  const ctx = new Context()
  const keys = new Map([['TEST_FIRST_KEY', 'fake-first-key'], ['TEST_SECOND_KEY', 'fake-second-key']])
  const owner = await ctx.plugin(child => {
    child.provide('credentials', {
      resolve: async ref => keys.has(ref) ? { value: keys.get(ref) } : undefined,
      describe: async ref => ({ configured: keys.has(ref) }),
    })
    new DeepSeekAuth(child)
    child.effect(() => child.deepseekAuth.connect('account', 'deepseek-account', () => ({ baseURL: 'https://account.test' })))
    child.provide('deepseekAccount', { resolveRequestCredential: () => assert.fail('explicit API must not read account credentials') })
  })
  t.after(() => owner.dispose())
  const config = Config({ protocol: 'deepseek-search-api', searchRouting: 'configured',
    deepseekEndpoint: 'https://first.test/v1/tools', deepseekCredentialRef: 'TEST_FIRST_KEY' })
  return { config, keys, provider: new ConfiguredSearchProvider(ctx, config) }
}

test('explicit API retains the official five-per-second window and cancels a queued request before dispatch', async t => {
  const { provider } = await apiFixture(t)
  const starts = []
  t.mock.method(globalThis, 'fetch', async () => {
    starts.push(performance.now())
    return Response.json({ results: [] })
  })
  await Promise.all(Array.from({ length: 5 }, () => provider.search({ query: 'burst' })))
  assert.equal(starts.length, 5)
  const controller = new AbortController()
  const queued = provider.search({ query: 'cancelled' }, controller.signal)
  const rejected = assert.rejects(queued, { code: 'WEB_ABORTED' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(starts.length, 5)
  controller.abort()
  await rejected
  await provider.search({ query: 'after window' })
  assert.equal(starts.length, 6)
  assert.ok(starts[5] - starts[0] >= 990)
})

test('explicit API snapshots live endpoint and credential together, never falls back to an account, and names recovery settings', async t => {
  const { provider, config, keys } = await apiFixture(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([String(url), new Headers(init.headers).get('authorization')])
    return Response.json({ results: [] })
  })
  await provider.search({ query: 'first', llmProvider: 'deepseek-account' })
  const next = Config({ deepseekEndpoint: 'https://second.test/v1/tools/', deepseekCredentialRef: 'TEST_SECOND_KEY' })
  updateVolatile(config.deepseekEndpoint, next.deepseekEndpoint)
  updateVolatile(config.deepseekCredentialRef, next.deepseekCredentialRef)
  await provider.search({ query: 'second', llmProvider: 'deepseek-account' })
  assert.deepEqual(calls, [
    ['https://first.test/v1/tools/search', 'Bearer fake-first-key'],
    ['https://second.test/v1/tools/search', 'Bearer fake-second-key'],
  ])
  keys.delete('TEST_SECOND_KEY')
  await assert.rejects(provider.search({ query: 'missing' }), { code: 'WEB_PROVIDER_CREDENTIAL_MISSING' })
  assert.equal(calls.length, 2)
  keys.set('TEST_SECOND_KEY', 'fake-second-key')
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'fixture failure' }, { status: 503 }))
  await assert.rejects(provider.search({ query: 'failure' }), error =>
    error.code === 'WEB_PROVIDER_ERROR' && /search-enhancement.deepseekEndpoint/.test(error.message)
      && /search-enhancement.deepseekCredentialRef/.test(error.message) && !/fake-second-key/.test(error.message))
})
