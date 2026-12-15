/** Protocol factories are the extension point; each captures one operation's settings. */
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { DeepSeekAuthCandidate } from '@deepseek-ai/dsh-deepseek-auth'
import { DeepSeekSearchApiProvider, DEEPSEEK_SEARCH_REQUESTS_PER_SECOND } from '@deepseek-ai/dsh-web-deepseek-api'
import type { WebSearchProvider } from '@deepseek-ai/dsh-web'
import type { Config } from './search-component.js'
import { CodexSearchProvider, type AlphaSearchConfig } from './provider.js'

export type SearchProtocol = 'codex-alpha' | 'deepseek-search-api'
type Factory = (ctx: Context, config: Config, alpha: () => Promise<AlphaSearchConfig>) => Promise<WebSearchProvider>

export const searchProtocols: Record<SearchProtocol, Factory> = {
  'codex-alpha': async (_ctx, _config, alpha) => new CodexSearchProvider(await alpha()),
  'deepseek-search-api': async (ctx, config) => {
    return new DeepSeekSearchApiProvider(() => {
      const baseURL = config.deepseekEndpoint.get()
      const reference = credentialRef(config.deepseekCredentialRef.get())
      // Explicit endpoints accept only their own referenced API key, never an account or model-route credential.
      const sources = ctx.get('deepseekAuth')?.candidates({
        consumer: 'search-enhancement', accepts: ['api-key'], billing: 'api-key',
        destination: { url: `${baseURL.replace(/\/+$/u, '')}/search` },
        connections: { 'api-key': { baseURL, reference } },
      }).filter((candidate): candidate is DeepSeekAuthCandidate => !('unresolved' in candidate)) ?? []
      return {
        auth: { sources },
        guidance: {
          subject: 'Search', plugin: 'search-enhancement', custom: true,
          baseURLField: 'deepseekEndpoint', apiKeyEnvField: 'deepseekCredentialRef',
        },
        count: config.deepseekCount.get(), requestsPerSecond: DEEPSEEK_SEARCH_REQUESTS_PER_SECOND,
      }
    })
  },
}
