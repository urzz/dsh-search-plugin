import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { WebRuntime } from '@deepseek-ai/dsh-web'
import * as deepseek from '@deepseek-ai/dsh-web-search-deepseek'

/**
 * Run the official adapter with a snapshot of the active built-in component's
 * settings. An isolated WebRuntime avoids changing the Host's provider selection
 * and preserves native authentication, readiness and request recording.
 * Undefined means that the built-in component's settings are unavailable.
 */
export async function withDeepSeekSearch<T>(ctx: Context, operation: (web: WebRuntime) => Promise<T>): Promise<T | undefined> {
  // Host-local only: the official adapter also supports a literal secret field.
  const section = ctx.get('settings')?.describe().find(row => row.ns === deepseek.WEB_SEARCH_DEEPSEEK_SETTINGS_NAMESPACE)
  if (!section) return undefined
  const config = deepseek.Config(section.value as Parameters<typeof deepseek.Config>[0])
  const fork = ctx.isolate('web').plugin(child => {
    new WebRuntime(child, WebRuntime.Config({ searchProvider: deepseek.DEEPSEEK_PROVIDER_ID }))
    deepseek.apply(child, config)
  })
  try {
    await fork
    return await operation(fork.ctx.web)
  } finally {
    await fork.dispose()
  }
}
