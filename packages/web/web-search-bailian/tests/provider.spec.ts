/** Unit behavior of `BailianSearchProvider` and the DashScope response mapping. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BailianSearchProvider,
  mapBailianResponse,
} from '@deepseek-ai/dsh-web-search-bailian/src/provider.ts'
import type {
  BailianGenerationResponse,
  BailianSearchProviderOptions,
} from '@deepseek-ai/dsh-web-search-bailian/src/provider.ts'

/** Construct the provider over a fixed options value; production passes a live thunk. */
const searchProvider = (options: BailianSearchProviderOptions): BailianSearchProvider =>
  new BailianSearchProvider(() => options)

/** Drop the literal key so an optional-key type never receives `undefined` under exactOptionalPropertyTypes. */
const withoutKey = (value: BailianSearchProviderOptions): BailianSearchProviderOptions => {
  const { apiKey: _apiKey, ...rest } = value
  return rest
}

const options: BailianSearchProviderOptions = {
  apiKey: 'dash-key',
  baseURL: 'https://dashscope.test/api/v1/services/aigc/text-generation',
  model: 'deepseek-v4-flash-0731',
  maxOutputTokens: 2048,
  searchStrategy: 'turbo',
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

/** One DashScope-shaped success body: two cited sources plus generated answer text. */
function generationResponse(): BailianGenerationResponse {
  return {
    request_id: 'r-1',
    output: {
      choices: [{ message: { content: 'answer grounded in results' } }],
      search_info: {
        search_results: [
          { index: 1, title: 'A', url: 'https://a.test', site_name: 'A Site' },
          { index: 2, title: 'B', url: 'https://b.test' },
        ],
      },
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('mapBailianResponse', () => {
  it('maps search_results to sources, site_name to snippet, message content to text', () => {
    expect(mapBailianResponse(generationResponse())).toEqual({
      sources: [
        { url: 'https://a.test', title: 'A', snippet: 'A Site' },
        { url: 'https://b.test', title: 'B' },
      ],
      content: 'answer grounded in results',
      truncated: false,
    })
  })

  it('falls back to output.text when no choice message content exists', () => {
    const result = mapBailianResponse({
      output: {
        text: 'plain text answer',
        search_info: { search_results: [{ url: 'https://a.test' }] },
      },
    })
    expect(result).toMatchObject({ content: 'plain text answer' })
  })

  it('omits content when neither message text nor output.text is present', () => {
    const result = mapBailianResponse({
      output: { search_info: { search_results: [{ url: 'https://a.test' }] } },
    })
    expect(result).not.toHaveProperty('content')
  })

  it('dedupes repeated urls (first wins) and skips blank urls, titles, and site names', () => {
    const result = mapBailianResponse({
      output: {
        search_info: {
          search_results: [
            { url: 'https://a.test', title: 'first', site_name: '   ' },
            { url: 'https://a.test', title: 'second' },
            { title: 'no url' },
            { url: '  ', title: 'blank url' },
            { url: 'https://b.test', title: '' },
          ],
        },
      },
    })
    expect(result.sources).toEqual([
      { url: 'https://a.test', title: 'first' },
      { url: 'https://b.test' },
    ])
  })

  it('throws WEB_PROVIDER_ERROR when native search returned no sources', () => {
    expect(() => mapBailianResponse({
      output: { choices: [{ message: { content: 'search never ran' } }] },
    })).toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })
})

describe('BailianSearchProvider availability', () => {
  it('is available with a literal key', () => {
    expect(searchProvider(options).available()).toBe(true)
  })

  it('is available with a key resolver instead of a literal', () => {
    expect(searchProvider({ ...withoutKey(options), resolveApiKey: async () => 'k' }).available()).toBe(true)
  })

  it('is unavailable with an empty literal key and no resolver', () => {
    expect(searchProvider({ ...options, apiKey: '' }).available()).toBe(false)
  })

  it('is misconfigured when the base URL is unparseable', () => {
    expect(searchProvider({ ...options, baseURL: 'not a url' }).available()).toBe(false)
  })

  it('is misconfigured when maxOutputTokens is not a positive integer', () => {
    expect(searchProvider({ ...options, maxOutputTokens: 0 }).available()).toBe(false)
    expect(searchProvider({ ...options, maxOutputTokens: 1.5 }).available()).toBe(false)
  })
})

describe('BailianSearchProvider request mapping', () => {
  it('posts one enable_search generation request with bearer auth', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(generationResponse()))
    vi.stubGlobal('fetch', fetchMock)
    await searchProvider(options).search({ query: 'hello' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://dashscope.test/api/v1/services/aigc/text-generation/generation')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    const headers = init.headers as Record<string, string>
    expect(headers['authorization']).toBe('Bearer dash-key')
    expect(headers['user-agent']).toBe('deepseek-harness/0.0.1')
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'deepseek-v4-flash-0731',
      input: {
        messages: [{ role: 'user', content: 'Perform a web search for the query: hello' }],
      },
      parameters: {
        enable_search: true,
        search_options: { search_strategy: 'turbo', enable_source: true },
        result_format: 'message',
        max_tokens: 2048,
      },
    })
  })

  it('forwards the abort signal', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(generationResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    await searchProvider(options).search({ query: 'q' }, controller.signal)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.signal).toBe(controller.signal)
  })

  it('prefers the literal key and never calls the resolver', async () => {
    const resolveApiKey = vi.fn(async () => 'resolver-key')
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(generationResponse()))
    vi.stubGlobal('fetch', fetchMock)
    await searchProvider({ ...options, apiKey: 'literal-key', resolveApiKey }).search({ query: 'q' })
    expect(resolveApiKey).not.toHaveBeenCalled()
    const headers = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>
    expect(headers['authorization']).toBe('Bearer literal-key')
  })

  it('serves one search from one section even when settings land during credential resolution', async () => {
    const before = { ...withoutKey(options), baseURL: 'https://before.test/v1', model: 'model-before' }
    const after = { ...withoutKey(options), baseURL: 'https://after.test/v1', model: 'model-after' }
    let current = before
    let commitSettings = () => {}
    const resolveApiKey = () => new Promise<string>((resolve) => {
      commitSettings = () => {
        current = after
        resolve('key-from-before')
      }
    })
    const fetchMock = vi.fn(async () => jsonResponse(generationResponse()))
    vi.stubGlobal('fetch', fetchMock)

    const provider = new BailianSearchProvider(() => ({ ...current, resolveApiKey }))
    const search = provider.search({ query: 'q' })
    await vi.waitFor(() => { expect(typeof commitSettings).toBe('function') })
    commitSettings()
    await search

    const [endpoint, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    // The key resolved from `before` must never reach `after`'s origin.
    expect(endpoint).toBe('https://before.test/v1/generation')
    expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer key-from-before')
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'model-before' })
  })
})

describe('BailianSearchProvider error handling', () => {
  it('refuses to dispatch when no key resolves', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(searchProvider({ ...withoutKey(options), resolveApiKey: async () => undefined })
      .search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps a pre-aborted call to WEB_ABORTED without dispatching', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    controller.abort(new Error('caller stopped'))
    await expect(searchProvider(options).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps a transport AbortError to WEB_ABORTED', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new DOMException('Aborted', 'AbortError')
    }))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('maps a transport failure to WEB_PROVIDER_ERROR', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('ECONNRESET')
    }))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'Bailian search request failed: Error: ECONNRESET',
      }))
  })

  it('surfaces the endpoint message and a credential hint on 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(
      { code: 'InvalidApiKey', message: 'Invalid API key.' },
      { status: 401 },
    )))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'Invalid API key. (check the DASHSCOPE_API_KEY credential)',
      }))
  })

  it('falls back to the HTTP status when the error body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>gateway</html>', { status: 500 })))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'Bailian API error (HTTP 500)',
      }))
  })

  it('falls back to the HTTP status when the error body carries no string message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ code: 'InternalError', message: 42 }, { status: 502 })))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'Bailian API error (HTTP 502)',
      }))
  })

  it('reports WEB_ABORTED when cancellation lands during the error-body read', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async () => {
      controller.abort(new Error('cancelled'))
      return new Response('never parsed', { status: 502 })
    }))
    await expect(searchProvider(options).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('rethrows the mapping WebError when a successful body carries no sources', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      output: { choices: [{ message: { content: 'search never ran' } }] },
    })))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'Bailian returned no search_info sources; the request may not have triggered native web search',
      }))
  })

  it('wraps an unparseable success body as WEB_PROVIDER_ERROR', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow('response parsing failed')
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })

  it('maps an aborted body read on a successful response to WEB_ABORTED', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      const response = new Response('{}')
      vi.spyOn(response, 'json').mockRejectedValue(new DOMException('Aborted', 'AbortError'))
      return response
    }))
    await expect(searchProvider(options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('maps an already-aborted signal past a failing body read to WEB_ABORTED', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async () => {
      controller.abort(new Error('cancelled'))
      return new Response('not json', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }))
    await expect(searchProvider(options).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })
})
