import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type { WebRuntime, WebSearchProvider } from '@deepseek-ai/dsh-web'
import * as deepseek from '@deepseek-ai/dsh-web-search-deepseek'

/**
 * Run the official adapter with a snapshot of the active built-in component's
 * settings. Capture its provider through a private registration seam, preserving
 * native authentication, readiness and request recording without registry events.
 * Undefined means that the built-in component's settings are unavailable.
 */
export async function withDeepSeekSearch<T>(ctx: Context, operation: (provider: WebSearchProvider) => Promise<T>): Promise<T | undefined> {
  // Host-local only: the official adapter also supports a literal secret field.
  const section = ctx.get('settings')?.describe().find(row => row.ns === deepseek.WEB_SEARCH_DEEPSEEK_SETTINGS_NAMESPACE)
  if (!section) return undefined
  const config = deepseek.Config(section.value as Parameters<typeof deepseek.Config>[0])
  let provider: WebSearchProvider | undefined
  const fork = ctx.isolate('web').plugin(child => {
    // The official apply() only needs this registration method. A WebRuntime
    // would broadcast providers-changed and recursively restart Agent readiness.
    const registration: Pick<WebRuntime, 'registerSearchProvider'> = {
      registerSearchProvider(value) {
        provider = value
        return () => { provider = undefined }
      },
    }
    child.provide('web', registration as WebRuntime)
    deepseek.apply(child, config)
  })
  try {
    await fork
    if (!provider) throw new Error('DeepSeek search adapter did not register a provider')
    return await operation(provider)
  } finally {
    await fork.dispose()
  }
}
