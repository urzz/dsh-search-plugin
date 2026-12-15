import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-settings'
import { WebError, type WebSearchProvider, type WebSearchRequest, type WebSearchResult } from '@deepseek-ai/dsh-web'
import type { Config } from './search-component.js'
import type { AlphaSearchConfig } from './provider.js'
import { searchProtocols } from './protocols.js'
import { withDeepSeekSearch } from './native-search.js'

// Resolve the initiating Session route when no request route is supplied.
// A model name is never a routing signal.
type RoutedSearchRequest = WebSearchRequest & { llmProvider?: string }

function fail(message: string): never {
  throw new WebError(`Web search: ${message}`, 'CODEX_CONFIGURATION_ERROR')
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('OpenAI provider configuration is unavailable')
  return value as Record<string, unknown>
}

/** Resolve configuration and credentials for each search, without retaining secrets between operations. */
export class ConfiguredSearchProvider implements WebSearchProvider {
  readonly id = 'codex'
  private deepseekProvider?: Promise<WebSearchProvider>
  constructor(private readonly ctx: Context, private readonly config: Config) {}

  available(): boolean { return true }

  /** Capture endpoint, limits and the selected credential as one request configuration. */
  async resolve(): Promise<AlphaSearchConfig> {
    const config = this.config
    let endpoint = config.endpoint.get()
    let ref = config.credentialRef.get()
    const literal = config.apiKey.get()
    const limits = {
      timeoutMs: config.timeoutMs.get(), maxResponseBytes: config.maxResponseBytes.get(),
      maxAnswerChars: config.maxAnswerChars.get(),
    }
    if (config.authMode.get() === 'openai') {
      const provider = config.openaiProvider.get()
      const llm = this.ctx.get('llm')
      const settings = this.ctx.get('settings')
      if (!llm || !settings) fail('OpenAI authentication reuse requires the LLM and Settings services')
      const route = llm.listConfigurableProviders().find(entry => entry.provider === provider)
      if (!route) fail('selected OpenAI provider is not configured')
      if (route.error) fail('repair the selected OpenAI provider in model settings')
      const section = settings.describe({ redactSecrets: true }).find(entry => entry.ns === route.settingsNs)
      if (!section) fail('selected OpenAI provider settings are unavailable')
      let value: unknown = section.value
      for (const key of route.settingsPath) value = record(value)[key]
      const profile = record(value)
      if (profile.headers !== undefined && Object.keys(record(profile.headers)).length) {
        fail('custom OpenAI headers cannot be reused; configure a dedicated credential')
      }
      let base = typeof profile.baseURL === 'string' && profile.baseURL ? profile.baseURL : undefined
      if (!base) for (const name of route.baseURLEnv ?? []) {
        if (process.env[name]) { base = process.env[name]; break }
      }
      base ??= route.defaultBaseURL
      if (!base) fail('selected OpenAI provider has no endpoint')
      const expected = new URL(`${base.replace(/\/+$/, '')}/alpha/search`)
      // endpoint belongs to independent authentication; never forward reused keys there.
      endpoint = expected.href
      ref = typeof profile.apiKeyEnv === 'string' ? profile.apiKeyEnv : ''
      if (!ref) fail('this provider authentication cannot be reused; configure a dedicated credential')
    }
    if (!endpoint) fail('独立凭据模式需要填写 Alpha Search 完整端点；默认复用 OpenAI 模式无需填写端点')
    const credentials = this.ctx.get('credentials')
    const key = config.authMode.get() === 'credential' && literal
      ? literal : ref && credentials ? (await credentials.resolve(credentialRef(ref)))?.value : undefined
    if (!key) fail('API key is unavailable; configure the selected credential (OAuth reuse is not supported)')
    return { endpoint, apiKey: key, ...limits }
  }

  private usesNativeSearch(route: string | undefined): boolean {
    return this.config.searchRouting.get() === 'auto' && (route === 'deepseek-official' || route === 'deepseek-account')
  }

  async ready(llmProvider: string | undefined): Promise<boolean> {
    if (!this.usesNativeSearch(llmProvider)) return true
    return await withDeepSeekSearch(this.ctx, provider => {
      if (!provider.ready) throw new Error('DeepSeek search adapter has no readiness check')
      return provider.ready(llmProvider)
    }) ?? false
  }

  async search(request: RoutedSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    signal?.throwIfAborted()
    const route = request.llmProvider ?? this.ctx.get('agents')?.currentInitiator()?.session.requestContext()?.provider
    if (this.usesNativeSearch(route)) {
      const result = await withDeepSeekSearch(this.ctx, web => {
        signal?.throwIfAborted()
        return web.search(request, signal)
      })
      if (!result) fail('enable and configure the built-in DeepSeek search component (web-search-deepseek)')
      return result
    }
    const protocol = this.config.protocol.get()
    // Retain the official provider's rate window across calls; its options remain live per operation.
    const provider = await (protocol === 'deepseek-search-api'
      ? this.deepseekProvider ??= searchProtocols[protocol](this.ctx, this.config, () => this.resolve())
      : searchProtocols[protocol](this.ctx, this.config, () => this.resolve()))
    signal?.throwIfAborted()
    return provider.search(request, signal)
  }
}
