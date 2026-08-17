/**
 * `@deepseek-ai/dsh-web-search-bailian`: registers an Aliyun Bailian (DashScope)
 * backed `WebSearchProvider` with `ctx.web`. A function/namespace plugin (NOT
 * a default-export service): a search provider does not own the `ctx.web` key
 * — it registers INTO the seam's provider registry, exactly as
 * `@deepseek-ai/dsh-web-search-deepseek` registers into the same seam.
 *
 * The provider calls the DashScope native text-generation API with
 * `enable_search` and `search_options` — the only protocol offering both the
 * full search-feature set (including `search_strategy`) and structured
 * citeable sources (`search_info.search_results[]`). Billing follows
 * Bailian's web-search rules: model tokens plus a per-call search-strategy fee
 * (no free quota).
 *
 * @module @deepseek-ai/dsh-web-search-bailian
 */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { installSettingsSection, settingsNamespace } from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-web'
import {
  BailianSearchProvider,
  BAILIAN_DEFAULT_BASE_URL,
  BAILIAN_DEFAULT_MAX_OUTPUT_TOKENS,
  BAILIAN_DEFAULT_MODEL,
  BAILIAN_DEFAULT_SEARCH_STRATEGY,
} from './provider.ts'
import type { BailianSearchProviderOptions, BailianSearchStrategy } from './provider.ts'

export {
  BAILIAN_DEFAULT_BASE_URL,
  BAILIAN_DEFAULT_MAX_OUTPUT_TOKENS,
  BAILIAN_DEFAULT_MODEL,
  BAILIAN_DEFAULT_SEARCH_STRATEGY,
  BAILIAN_PROVIDER_ID,
  BailianSearchProvider,
} from './provider.ts'
export type { BailianSearchProviderOptions, BailianSearchStrategy } from './provider.ts'

/**
 * Default credential reference name. `DEEPSEEK_API_KEY` (not
 * `DASHSCOPE_API_KEY`) is the default because this harness profile stores the
 * user's DashScope key under that name — the chat adapter already points at
 * DashScope's endpoint, and the search provider must not silently run with a
 * different, unconfigured key. Override via {@link Config.apiKeyEnv} or the
 * settings section if you keep keys under another name.
 */
export const DEFAULT_API_KEY_ENV = 'DEEPSEEK_API_KEY'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-bailian'

/** The web seam this provider registers into. */
export const inject = ['web']

/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Literal DashScope API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey?: string
  /** Credential reference resolved for each search; defaults to {@link DEFAULT_API_KEY_ENV}. */
  apiKeyEnv?: string
  /** DashScope native text-generation endpoint base; `/generation` is appended. */
  baseURL?: string
  /** Bailian model name. Defaults to `deepseek-v4-flash-0731`. */
  model?: string
  /** Upper bound on generated tokens for the Generation request. Defaults to 2048. */
  maxOutputTokens?: number
  /** Search strategy (`turbo` default, `max`, or `agent`). */
  searchStrategy?: BailianSearchStrategy
}

export const Config: z<Config> = z.object({
  apiKey: z.string().role('secret'),
  apiKeyEnv: z.string().role('credential-ref').default(DEFAULT_API_KEY_ENV),
  baseURL: z.string(),
  model: z.string().default(BAILIAN_DEFAULT_MODEL),
  maxOutputTokens: z.number().step(1).min(1).default(BAILIAN_DEFAULT_MAX_OUTPUT_TOKENS),
  searchStrategy: z.union(['turbo', 'max', 'agent'] as const).default(BAILIAN_DEFAULT_SEARCH_STRATEGY),
})

/** Environment variable naming this provider's endpoint (independent of any chat base). */
const SEARCH_BASE_URL_ENV = 'BAILIAN_SEARCH_BASE_URL'

/** Settings namespace carrying this provider's endpoint, model, and key reference. */
export const WEB_SEARCH_BAILIAN_SETTINGS_NAMESPACE = settingsNamespace('web-search-bailian')

/** Project one resolved section into the options the provider serves its next search with. */
function resolveOptions(ctx: Context, config: Config): BailianSearchProviderOptions {
  const apiKeyEnv = credentialRef(config.apiKeyEnv ?? DEFAULT_API_KEY_ENV)
  const literalApiKey = config.apiKey !== undefined && config.apiKey.length > 0
    ? config.apiKey
    : undefined
  return {
    ...literalApiKey !== undefined ? { apiKey: literalApiKey } : {},
    resolveApiKey: async () => {
      const credentials = ctx.get('credentials')
      if (credentials !== undefined) return (await credentials.resolve(apiKeyEnv))?.value
      // Without the seam the environment is the whole credential plane.
      const ambient = launchEnvironmentOf(ctx).get(apiKeyEnv)
      return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined
    },
    baseURL: config.baseURL
      ?? launchEnvironmentOf(ctx).get(SEARCH_BASE_URL_ENV)?.value
      ?? BAILIAN_DEFAULT_BASE_URL,
    model: config.model ?? BAILIAN_DEFAULT_MODEL,
    maxOutputTokens: config.maxOutputTokens ?? BAILIAN_DEFAULT_MAX_OUTPUT_TOKENS,
    searchStrategy: config.searchStrategy ?? BAILIAN_DEFAULT_SEARCH_STRATEGY,
  }
}

/** Register the Bailian search provider with `ctx.web`. */
export function apply(ctx: Context, config: Config): void {
  let current: () => Config = () => config
  installSettingsSection(ctx, WEB_SEARCH_BAILIAN_SETTINGS_NAMESPACE, Config, config, {
    setSource: (source) => {
      current = source
    },
    // The registration carries no resolved value: the provider projects the
    // section per search, so a committed change needs no re-registration.
    onChange: () => {},
  })
  ctx.web.registerSearchProvider(new BailianSearchProvider(() => resolveOptions(ctx, current())))
}
