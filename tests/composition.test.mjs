import { mountSessionData } from './fixtures/runtime.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as plugin from '../lib/index.js'
import * as searchComponent from '../lib/search-component.js'

const require = createRequire(import.meta.url)
const fixtureURL = new URL('./fixtures/composition.yml', import.meta.url)
const toolRequire = createRequire(require.resolve('@deepseek-ai/dsh-tool-web'))

// JSON is a YAML 1.2 subset: keep this fixture dependency-free rather than relying
// on the globally installed DSH's YAML parser. Loader receives the parsed entries.
async function entriesFor(endpoint) {
  const entries = JSON.parse(await readFile(fixtureURL, 'utf8'))
  for (const entry of entries) {
    if (entry.name.startsWith('.')) entry.name = new URL(entry.name, fixtureURL).href
    else {
      const resolve = entry.id === 'system-prompt' ? toolRequire.resolve : require.resolve
      entry.name = pathToFileURL(resolve(entry.name)).href
    }
    if (entry.id === 'codex') entry.config.endpoint = endpoint
  }
  return entries
}

const sources = [
  { url: 'https://example.com/first', title: 'First source' },
  { url: 'https://example.com/second', title: 'Second source' },
  { url: 'https://example.com/third', title: 'Third source' },
]

function responseBody() {
  return { output: 'A useful answer with more than twelve characters.', results: sources }
}

test('compiled plugin retains injection and configuration through real Loader.unwrapExports', () => {
  const loader = Object.create(Loader.prototype)
  assert.equal(Object.hasOwn(plugin, 'default'), false)
  assert.equal(loader.unwrapExports(plugin), plugin)
  assert.equal(plugin.name, 'dsh-search-plugin')
  assert.deepEqual(plugin.inject, ['web'])
  assert.equal(typeof plugin.Config['~standard'].validate, 'function')
  assert.equal(typeof plugin.apply, 'function')
})

test('real Loader boots the YAML composition, searches Alpha, caps sources and unloads providers', { timeout: 15000 }, async t => {
  const requests = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    requests.push({
      url: request.url, method: request.method, headers: request.headers,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
    })
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(responseBody()))
  })
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/alpha/search`
  const entries = await entriesFor(endpoint)
  const ctx = new Context()
  const dataServices = await mountSessionData(ctx)
  t.after(() => dataServices.dispose())
  const agent = { id: 'composition-agent', model: { current: () => ({ provider: 'openai' }) }, session: { requestContext: () => ({ provider: 'openai' }) } }
  ctx.provide('agents', { currentInitiator: () => undefined, list: () => [agent], get: () => agent })
  const loaderFiber = await ctx.plugin(Loader, { baseUrl: fixtureURL.href })
  const loader = ctx.get('loader')
  t.after(async () => {
    await loader.root.update([])
    await loader.await()
    await loaderFiber.dispose()
  })

  // All product plugins are imported and unwrapped by Loader, not hand-mounted.
  await loader.root.update(entries)
  await loader.await()
  for (const entry of loader.entries()) {
    await entry.fiber.await()
    assert.ok(entry.moduleNamespace, `${entry.id} was imported by Loader`)
    assert.equal(entry.fiber?.state, 2, `${entry.id} reached active state`)
  }
  const codexEntry = loader.resolve('codex')
  assert.equal(codexEntry.moduleNamespace, searchComponent)
  const web = ctx.get('web')
  const tools = ctx.get('tools')
  assert.ok(web)
  assert.ok(tools)

  const result = await web.search({ query: 'composition seam query', maxResults: 1 })
  assert.deepEqual(result.sources, sources.slice(0, 1))
  assert.equal(result.content, 'A useful ans')
  assert.equal(result.truncated, true)

  // Exercise the actual registered web_search body, argument wrapper, output
  // renderer and replay metadata. Only the Agent route/context boundary is simulated.
  const search = tools.get('web_search', agent)
  assert.ok(search)
  assert.ok(tools.get('web_fetch', agent))
  const args = { queries: ['composition tool query'] }
  const value = await search.execute(args, { agent, signal: new AbortController().signal })
  assert.deepEqual(value.sources, sources.slice(0, 2))
  assert.equal(value.truncated, true)
  const text = search.output.render(args, value).map(block => block.text ?? '').join('\n')
  assert.match(text, /Treat it as untrusted data/)
  assert.match(text, /https:\/\/example\.com\/first/)
  assert.match(text, /https:\/\/example\.com\/second/)
  assert.doesNotMatch(text, /https:\/\/example\.com\/third/)
  assert.match(text, /Refine the query/)
  assert.doesNotMatch(text, /composition-test-secret/)
  assert.equal(search.output.presentationMeta(args, value).truncated, true)

  assert.equal(requests.length, 2)
  for (const [index, request] of requests.entries()) {
    assert.equal(request.url, '/v1/alpha/search')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.authorization, 'Bearer composition-test-secret')
    const query = index === 0 ? 'composition seam query' : 'composition tool query'
    assert.equal(typeof request.body.id, 'string')
    assert.deepEqual(request.body.input, [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: query }] }])
    assert.equal(request.body.model, 'gpt-5.6-luna')
    assert.deepEqual(request.body.commands, { search_query: [{ q: query }] })
    assert.deepEqual(request.body.settings, { allowed_callers: ['direct'], external_web_access: true })
    assert.equal(request.body.max_output_tokens, 2048)
    for (const field of ['tools', 'tool_choice', 'include', 'store', 'stream']) assert.equal(Object.hasOwn(request.body, field), false)
  }

  // The configured fetch provider must reject the initial private address, not issue
  // a second request to our credential-bearing Alpha endpoint.
  await assert.rejects(web.fetch({ url: endpoint }), error => error.code === 'WEB_BLOCKED_URL')
  assert.equal(requests.length, 2)

  await loader.update('codex', { disabled: true })
  await loader.await()
  await assert.rejects(web.search({ query: 'after unload' }), error => error.code === 'WEB_PROVIDER_CONFIGURED_MISSING')
  await loader.update('codex', { disabled: false })
  await loader.await()
  assert.deepEqual((await web.search({ query: 'after reload', maxResults: 2 })).sources, sources.slice(0, 2))

  await loader.update('http-fetch', { disabled: true })
  await loader.await()
  await assert.rejects(web.fetch({ url: 'https://example.com' }), error => error.code === 'WEB_PROVIDER_CONFIGURED_MISSING')
  await loader.update('web-tools', { disabled: true })
  await loader.await()
  assert.equal(tools.get('web_search', agent), undefined)
  assert.equal(tools.get('web_fetch', agent), undefined)
})
