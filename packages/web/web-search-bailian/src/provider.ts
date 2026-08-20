/**
 * `BailianSearchProvider`: a `WebSearchProvider` backed by Aliyun Bailian
 * (DashScope) native web search. It calls the DashScope text-generation
 * endpoint (`POST /api/v1/services/aigc/text-generation/generation`) with
 * `enable_search` and `search_options` — the only protocol that supports BOTH
 * the full search-feature set (forced search, `search_strategy`, vertical
 * search, time freshness, source limiting — per the Model Studio doc's
 * feature table) AND structured citeable sources (`search_info.search_results[]`
 * carrying `title`/`url`/`site_name`). The OpenAI-compatible Responses API
 * returns structured `web_search_call` sources but supports none of the
 * strategy controls; Chat Completions accepts the controls but returns no
 * sources at all.
 * @module @deepseek-ai/dsh-web-search-bailian/provider
 */

import { WebError } from '@deepseek-ai/dsh-web'
import type {
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from '@deepseek-ai/dsh-web'

/** Stable id this provider registers under. */
export const BAILIAN_PROVIDER_ID = 'bailian'

/** Default DashScope native text-generation endpoint base; `/generation` is appended. */
export const BAILIAN_DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation'

/**
 * Default model: the DeepSeek model name on Bailian that supports native
 * `enable_search` web search (per the Model Studio docs).
 */
export const BAILIAN_DEFAULT_MODEL = 'deepseek-v4-flash-0731'

/** Default upper bound on generated tokens for the Generation request. */
export const BAILIAN_DEFAULT_MAX_OUTPUT_TOKENS = 2048

/**
 * Default search strategy: `turbo` balances speed and recall for most
 * queries (per the Model Studio docs).
 */
export const BAILIAN_DEFAULT_SEARCH_STRATEGY = 'turbo'

/** Search strategies the Model Studio doc defines. */
export type BailianSearchStrategy = 'turbo' | 'max' | 'agent'

/** Attribution header sent on every request. Bump with the package version. */
const USER_AGENT = 'deepseek-harness/0.0.1'

/** Resolved provider options (the plugin's `apply` supplies env-var and constant defaults). */
export interface BailianSearchProviderOptions {
  /** Literal DashScope API key; when present it wins over {@link resolveApiKey}. */
  apiKey?: string
  /** Resolve the current DashScope API key for one search operation. */
  resolveApiKey?: () => Promise<string | undefined>
  /** Endpoint base; `/generation` is appended. */
  baseURL: string
  /** Bailian model name to invoke. */
  model: string
  /** Upper bound on generated tokens for the Generation request. */
  maxOutputTokens: number
  /** Search strategy: `turbo` (default), `max`, or `agent`. */
  searchStrategy: BailianSearchStrategy
}

/** One entry of `search_info.search_results[]`. */
export interface BailianSearchResultItem {
  readonly index?: number
  readonly title?: string
  readonly url?: string
  readonly site_name?: string
}

/** The `search_info` block of a DashScope Generation response. */
export interface BailianSearchInfo {
  readonly search_results?: readonly BailianSearchResultItem[]
}

/** One `message` inside `output.choices[]`. */
export interface BailianGenerationMessage {
  readonly content?: string
}

/** The parsed DashScope Generation response body. */
export interface BailianGenerationResponse {
  readonly code?: string
  readonly request_id?: string
  readonly message?: string
  readonly output?: {
    readonly text?: string
    readonly finish_reason?: string
    readonly search_info?: BailianSearchInfo
    readonly choices?: readonly {
      readonly message?: BailianGenerationMessage
    }[]
  }
  readonly usage?: unknown
}

/** Guard for non-blank strings used when cleaning up provider data. */
function nonBlank(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value.trim() : undefined
}

/**
 * Map a DashScope Generation response to a normalized search result: collect
 * every `search_info.search_results[]` entry (deduped, in order; `title` maps
 * to the source title and `site_name` to its snippet) and take the first
 * non-blank answer text (`output.choices[0].message.content`, falling back to
 * `output.text`).
 *
 * @param response - the parsed Generation response body.
 * @returns the normalized result.
 * @throws {@link WebError} when native search produced no source URL.
 */
export function mapBailianResponse(response: BailianGenerationResponse): WebSearchResult {
  const seen = new Set<string>()
  const sources: WebSearchSource[] = []
  for (const item of response.output?.search_info?.search_results ?? []) {
    const url = nonBlank(item.url)
    if (url === undefined || seen.has(url)) continue
    seen.add(url)
    const title = nonBlank(item.title)
    const siteName = nonBlank(item.site_name)
    sources.push({
      url,
      ...title !== undefined ? { title } : {},
      ...siteName !== undefined ? { snippet: siteName } : {},
    })
  }
  const messageText = nonBlank(response.output?.choices?.[0]?.message?.content)
  const outputText = nonBlank(response.output?.text)
  const content = messageText ?? outputText
  if (sources.length === 0) {
    throw new WebError(
      'Bailian returned no search_info sources; the request may not have triggered native web search',
      'WEB_PROVIDER_ERROR',
    )
  }
  return { sources, ...content !== undefined ? { content } : {}, truncated: false }
}

/** The Bailian-backed search provider; HTTP redirects fail as `WEB_PROVIDER_ERROR`. */
export class BailianSearchProvider implements WebSearchProvider {
  readonly id = BAILIAN_PROVIDER_ID

  /**
   * @param resolveOptions - the options for the NEXT operation, snapshotted
   * once at each operation's entry so one search never mixes two sections. A
   * thunk rather than a value because the plugin's settings section can change
   * between searches, and re-registering the provider to carry a new endpoint
   * would make the seam's selection observable to the user as a flicker.
   */
  constructor(private readonly resolveOptions: () => BailianSearchProviderOptions) {}

  available(): boolean {
    const options = this.resolveOptions()
    return ((options.apiKey?.length ?? 0) > 0 || options.resolveApiKey !== undefined)
      && URL.canParse(options.baseURL)
      && isPositiveInteger(options.maxOutputTokens)
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    // One snapshot for the whole operation: credential resolution awaits, and a
    // settings write landing inside that await must not send the key resolved
    // from the old section to the endpoint named by the new one.
    const options = this.resolveOptions()
    const apiKey = options.apiKey ?? (await options.resolveApiKey?.()) ?? ''
    if (apiKey.length === 0) {
      throw new WebError('Bailian search is unavailable: no API key resolved', 'WEB_PROVIDER_UNAVAILABLE')
    }
    throwIfSearchAborted(signal)
    const endpoint = `${options.baseURL}/generation`
    let response: Response
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'authorization': `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'accept': 'application/json',
          'user-agent': USER_AGENT,
        },
        body: JSON.stringify({
          model: options.model,
          input: {
            messages: [{
              role: 'user',
              // A bare instruction mirrors the DeepSeek provider's phrasing;
              // the search itself is carried by the enable_search parameter.
              content: `Perform a web search for the query: ${request.query}`,
            }],
          },
          parameters: {
            enable_search: true,
            search_options: {
              search_strategy: options.searchStrategy,
              // The response's `search_info.search_results[]` is only populated
              // when source reporting is requested.
              enable_source: true,
            },
            result_format: 'message',
            max_tokens: options.maxOutputTokens,
          },
        }),
        ...signal !== undefined ? { signal } : {},
      })
    } catch (error: unknown) {
      if (isAbortError(error)) throw new WebError('Bailian search aborted', 'WEB_ABORTED', { cause: error })
      throw new WebError(`Bailian search request failed: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }

    if (!response.ok) {
      const status = response.status
      let message = `Bailian API error (HTTP ${status})`
      try {
        const parsed = await response.json() as BailianGenerationResponse
        const detail = typeof parsed.message === 'string' ? parsed.message : undefined
        if (detail !== undefined && detail.length > 0) message = detail
      } catch (error: unknown) {
        // Cancellation mid-body must surface as WEB_ABORTED, not be swallowed
        // into a generic HTTP-error message.
        if (signal?.aborted === true || isAbortError(error)) throw new WebError('Bailian search aborted', 'WEB_ABORTED', { cause: error })
      }
      if (status === 401 || status === 403) message = `${message} (check the DASHSCOPE_API_KEY credential)`
      throw new WebError(message, 'WEB_PROVIDER_ERROR')
    }

    try {
      return mapBailianResponse(await response.json() as BailianGenerationResponse)
    } catch (error: unknown) {
      if (throwIfAborted(signal) || isAbortError(error)) throw new WebError('Bailian search aborted', 'WEB_ABORTED', { cause: error })
      if (error instanceof WebError) throw error
      throw new WebError(`Bailian search response parsing failed: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }
  }
}

/** True when the value is a positive integer (mirrors the other providers). */
function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0
}

/** True when the error is an `AbortError`-shaped cancellation. */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/** Throw a `WEB_ABORTED` WebError when the signal is already aborted. */
function throwIfSearchAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return
  throw new WebError('Bailian search aborted', 'WEB_ABORTED', { cause: new DOMException('Aborted', 'AbortError') })
}

/** True when the signal is already aborted (catch-site companion to {@link throwIfSearchAborted}). */
function throwIfAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}
