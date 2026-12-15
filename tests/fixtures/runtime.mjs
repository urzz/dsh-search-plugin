// rc.2 的真实数据与投影服务；所有会话仅驻留于测试内存。
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'

export async function mountSessionData(ctx) {
  const data = ctx.plugin(PersistedSessionData)
  await data.await()
  const projections = ctx.plugin(SessionProjections)
  await projections.await()
  return { dispose: async () => { await projections.dispose(); await data.dispose() } }
}

export function prepareSession(ctx, id, meta = {}) {
  const header = buildSessionHeader(id, meta)
  const data = new ArraySessionData(checkSessionLog(id, header, [], 0, 'snapshot'), ctx.sessionData)
  return ctx.sessions.prepare(data, { mode: 'create' })
}

export function createSession(ctx, id, options) {
  const session = prepareSession(ctx, id, options.meta)
  ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  return session
}
