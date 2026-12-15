import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { mountSessionData, createSession } from './fixtures/runtime.mjs'
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { Loader, Group } from '@deepseek-ai/cordis-plugin-loader';
import { SessionStore } from '@deepseek-ai/dsh-session-store';
import SqliteSessionQuery from '@deepseek-ai/dsh-session-query-sqlite';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot';

test('standalone patch owns its isolated backend without Web or credentials', async t => {
  const externalBase = await mkdtemp(join(tmpdir(), 'dsh-search-query-loader-'));
  t.after(async () => {
    assert.ok(externalBase.startsWith(join(tmpdir(), 'dsh-search-query-loader-')));
    await rm(externalBase, { recursive: true, force: true });
  });
  const ctx = new Context();
  ctx.provide('systemPrompt', { tools() {} });
  ctx.provide('agents', { turnBoundaryOf: () => ({}) });
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) });
  const dataServices = await mountSessionData(ctx);
  t.after(() => dataServices.dispose());
  const sessions = ctx.plugin(SessionStore);
  const tools = ctx.plugin(ToolsService);
  const registry = ctx.plugin(nativeRegistry);
  t.after(() => registry.dispose());
  const nativeQuery = ctx.plugin(SqliteSessionQuery, { path: ':memory:', openAt: 'never' });
  const loaderFiber = ctx.plugin(Loader, { baseUrl: pathToFileURL(join(externalBase, 'package.json')).href });
  await Promise.all([sessions.await(), tools.await(), nativeQuery.await(), loaderFiber.await()]);
  try {
    const rootQuery = ctx.sessionQuery;
    ctx.loader.builtins.group = Group;
    const patch = loadOverlayPatches('query-only-test', fileURLToPath(new URL('../session-query.patch.yml', import.meta.url)));
    const entries = composeEntries([patch]);
    assert.equal(ctx.get('web'), undefined);
    assert.equal(ctx.get('credentials'), undefined);
    await ctx.loader.root.update(entries);
    await ctx.loader.await();
    assert.deepEqual([...ctx.loader.entries()].filter(entry => !entry.options.group).map(entry => entry.options.name), [
      new URL('../lib/session-query.js', import.meta.url).href,
    ], 'standalone patch inserts only the session-query component');
    await ctx.loader.resolve('dsh-search-session-query-tool').fiber.await();
    const close = t.mock.method(SqliteSessionQuery.prototype, 'close');
    const tool = ctx.tools.get('session_query_enhance');
    assert.ok(tool, 'bundle registers the cross-workspace tool');
    const quickTools = { session_search_enhance: ['query'], session_event_read_enhance: ['session_id', 'seq'] };
    for (const [name, fields] of Object.entries(quickTools)) {
      const { parameters } = ctx.tools.getAll().map(tool => projectToolSchema(tool, false)).find(schema => schema.name === name);
      assert.deepEqual(Object.keys(parameters.properties), fields);
      assert.deepEqual(parameters.required, fields);
      assert.equal(parameters.additionalProperties, false);
      assert.equal(ctx.tools.get(name).timeoutMs, 30000);
    }
    assert.equal(tool.timeoutMs, 30000, 'component config defaults are applied');
    assert.equal(ctx.sessionQuery.config.openAt, 'never', 'the root query service is not replaced');
    const caller = createSession(ctx, 'bundle-caller', { meta: { cwd: '/workspace/a' } });
    const other = createSession(ctx, 'bundle-other', { meta: { cwd: '/workspace/b' } });
    other.append('user/message', {
      id: 'bundle-message', role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: 'bundle isolation marker' }],
    }, { surfaceOp: 'append' });
    const result = JSON.parse(await tool.execute({ action: 'search', query: 'isolation marker' }, {
      agent: { session: caller }, callId: 'bundle-call', signal: new AbortController().signal,
    }));
    assert.deepEqual(result.items.map(item => item.header.id), ['bundle-other']);
    await assert.rejects(rootQuery.searchSessions({ query: 'isolation marker' }), { code: 'SESSION_QUERY_SEARCH_DISABLED' });
    await ctx.loader.update('dsh-search-session-query-tool', { disabled: true });
    await ctx.loader.await();
    assert.equal(ctx.tools.get('session_query_enhance'), undefined);
    for (const name of Object.keys(quickTools)) assert.equal(ctx.tools.get(name), undefined);
    assert.equal(close.mock.callCount(), 1, 'disabling query closes its internal backend');
    assert.equal(close.mock.calls[0].this.config.openAt, 'first-search', 'only the internal backend is closed');
    assert.equal(ctx.sessionQuery.config.openAt, 'never', 'the root query service survives component disable');

    await ctx.loader.update('dsh-search-session-query-tool', { disabled: false, config: { timeoutMs: 1500 } });
    await ctx.loader.await();
    const reloaded = ctx.tools.get('session_query_enhance');
    assert.equal(reloaded.timeoutMs, 1500, 'the existing component entry still accepts user configuration');
    const repeated = JSON.parse(await reloaded.execute({ action: 'search', query: 'isolation marker' }, {
      agent: { session: caller }, callId: 'bundle-reload-call', signal: new AbortController().signal,
    }));
    assert.deepEqual(repeated.items.map(item => item.header.id), ['bundle-other']);
    const queryFiber = ctx.loader.resolve('dsh-search-session-query-tool').fiber;
    await ctx.loader.root.update([]);
    await ctx.loader.await();
    await queryFiber.await(); // Removed entries are no longer tracked by loader.await().
    assert.equal(ctx.tools.get('session_query_enhance'), undefined);
    assert.equal(close.mock.callCount(), 2, 'unloading the bundle closes the reloaded backend');
    assert.equal(ctx.sessionQuery.config.openAt, 'never');
  } finally {
    await loaderFiber.dispose();
    await nativeQuery.dispose();
    await tools.dispose();
    await sessions.dispose();
  }
});
