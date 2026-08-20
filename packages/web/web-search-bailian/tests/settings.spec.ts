/** The `web-search-bailian` settings section layered over the composition entry. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import { SettingsProvider } from '@deepseek-ai/dsh-settings'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import WebRuntime from '@deepseek-ai/dsh-web'
import * as bailianPlugin from '@deepseek-ai/dsh-web-search-bailian'
import { BAILIAN_PROVIDER_ID } from '@deepseek-ai/dsh-web-search-bailian'
import { WEB_SEARCH_BAILIAN_SETTINGS_NAMESPACE } from '@deepseek-ai/dsh-web-search-bailian'

/** The smallest real provider: one in-memory document, always writable. */
class MemorySettings extends SettingsProvider {
  doc: Record<string, unknown> = {}

  get writable(): boolean {
    return true
  }

  protected load(): Promise<Record<string, unknown>> {
    return Promise.resolve(structuredClone(this.doc))
  }

  protected persist(ns: SettingsNamespace, section: Record<string, unknown>): Promise<void> {
    this.doc = { ...this.doc, [ns]: structuredClone(section) }
    return Promise.resolve()
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

/** The smallest DashScope-shaped answer the provider accepts — enough to observe the request. */
const ONE_RESULT = {
  output: {
    choices: [{ message: { content: 'ok' } }],
    search_info: { search_results: [{ index: 1, url: 'https://a.test', title: 'A' }] },
  },
}

async function boot(): Promise<{ ctx: Context; settingsFiber: Fiber; pluginFiber: Fiber }> {
  const ctx = new Context()
  await ctx.plugin(WebRuntime, {})
  const settingsFiber = ctx.plugin(MemorySettings)
  await settingsFiber.await()
  const pluginFiber = ctx.plugin(bailianPlugin, {
    apiKey: 'dash-key',
    baseURL: 'https://dashscope.entry.test/api/v1/services/aigc/text-generation',
  })
  await pluginFiber.await()
  return { ctx, settingsFiber, pluginFiber }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/**
 * Run one search and answer the endpoint it reached. A fresh `Response` per
 * call because a body can only be read once, and the call history is cleared
 * because repeated `spyOn` returns the same spy.
 * @param ctx - context whose `ctx.web` serves the search.
 * @returns the URL the provider fetched.
 */
async function searchOnce(ctx: Context): Promise<string> {
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
    .mockImplementation(() => Promise.resolve(jsonResponse(ONE_RESULT)))
  fetchSpy.mockClear()
  await ctx.web.search({ query: 'anything' })
  return String((fetchSpy.mock.calls.at(-1)?.[0] as URL | string | undefined) ?? '')
}

describe('web-search-bailian settings section', () => {
  it('serves a stored endpoint to the next search without re-registering the provider', async () => {
    const bench = await boot()
    expect(await searchOnce(bench.ctx)).toContain('https://dashscope.entry.test/api/v1/services/aigc/text-generation')

    await bench.ctx.settings.update(WEB_SEARCH_BAILIAN_SETTINGS_NAMESPACE, {
      baseURL: 'https://dashscope.stored.test/api/v1/services/aigc/text-generation',
    })

    expect(await searchOnce(bench.ctx)).toContain('https://dashscope.stored.test/api/v1/services/aigc/text-generation')
    await bench.ctx.fiber.dispose()
  })

  it('keeps the literal key out of every described layer', async () => {
    const bench = await boot()
    await bench.ctx.settings.update(WEB_SEARCH_BAILIAN_SETTINGS_NAMESPACE, { apiKey: 'bailian-stored-secret' })

    const [descriptor] = bench.ctx.settings.describe({ redactSecrets: true })
      .filter(row => String(row.ns) === 'web-search-bailian')

    expect(JSON.stringify(descriptor)).not.toContain('bailian-stored-secret')
    expect(descriptor?.secrets).toEqual([{ path: ['apiKey'], set: true }])
    await bench.ctx.fiber.dispose()
  })

  it('falls back to the composition entry when the settings provider detaches', async () => {
    const bench = await boot()
    await bench.ctx.settings.update(WEB_SEARCH_BAILIAN_SETTINGS_NAMESPACE, {
      baseURL: 'https://dashscope.stored.test/api/v1/services/aigc/text-generation',
    })
    expect(await searchOnce(bench.ctx)).toContain('https://dashscope.stored.test/api/v1/services/aigc/text-generation')

    await bench.settingsFiber.dispose()

    expect(await searchOnce(bench.ctx)).toContain('https://dashscope.entry.test/api/v1/services/aigc/text-generation')
    await bench.ctx.fiber.dispose()
  })

  it('releases the namespace when the plugin unloads', async () => {
    const bench = await boot()
    expect(bench.ctx.settings.describe().map(row => String(row.ns))).toContain('web-search-bailian')

    await bench.pluginFiber.dispose()

    expect(bench.ctx.settings.describe().map(row => String(row.ns))).not.toContain('web-search-bailian')
    await bench.ctx.fiber.dispose()
  })
})

describe('web-search-bailian credential and endpoint resolution', () => {
  it('resolves the ambient environment key when no credentials service is mounted', async () => {
    const previous = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = 'env-key'
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(ONE_RESULT))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      await ctx.plugin(WebRuntime, { searchProvider: BAILIAN_PROVIDER_ID })
      bailianPlugin.apply(ctx, { baseURL: 'https://dashscope.env.test/api/v1/services/aigc/text-generation' })
      await ctx.web.search({ query: 'q' })
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
      expect(url).toBe('https://dashscope.env.test/api/v1/services/aigc/text-generation/generation')
      expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer env-key')
      await ctx.fiber.dispose()
    } finally {
      if (previous === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = previous
    }
  })

  it('honors a configured credential reference over the default name', async () => {
    const previous = process.env.DASHSCOPE_API_KEY
    process.env.DASHSCOPE_API_KEY = 'aliyun-key'
    const previousDefault = process.env.DEEPSEEK_API_KEY
    delete process.env.DEEPSEEK_API_KEY
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(ONE_RESULT))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      await ctx.plugin(WebRuntime, { searchProvider: BAILIAN_PROVIDER_ID })
      bailianPlugin.apply(ctx, {
        apiKeyEnv: 'DASHSCOPE_API_KEY',
        baseURL: 'https://dashscope.env.test/api/v1/services/aigc/text-generation',
      })
      await ctx.web.search({ query: 'q' })
      const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
      expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer aliyun-key')
      await ctx.fiber.dispose()
    } finally {
      if (previous === undefined) delete process.env.DASHSCOPE_API_KEY
      else process.env.DASHSCOPE_API_KEY = previous
      if (previousDefault === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = previousDefault
    }
  })

  it('fails as WEB_PROVIDER_UNAVAILABLE when neither config nor environment supplies a key', async () => {
    const previous = process.env.DEEPSEEK_API_KEY
    delete process.env.DEEPSEEK_API_KEY
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      await ctx.plugin(WebRuntime, { searchProvider: BAILIAN_PROVIDER_ID })
      bailianPlugin.apply(ctx, { baseURL: 'https://dashscope.env.test/api/v1/services/aigc/text-generation' })
      await expect(ctx.web.search({ query: 'q' }))
        .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
      expect(fetchMock).not.toHaveBeenCalled()
      await ctx.fiber.dispose()
    } finally {
      if (previous === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = previous
    }
  })

  it('resolves the credential for each search so a stored or rotated key needs no restart', async () => {
    const previous = process.env.DEEPSEEK_API_KEY
    delete process.env.DEEPSEEK_API_KEY
    const dir = await mkdtemp(join(tmpdir(), 'dsh-web-search-bailian-credentials-'))
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(ONE_RESULT))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      await ctx.plugin(WebRuntime, { searchProvider: BAILIAN_PROVIDER_ID })
      await ctx.plugin(LocalCredentialProvider, { path: join(dir, '.credentials.yaml'), watch: false })
      bailianPlugin.apply(ctx, { baseURL: 'https://dashscope.env.test/api/v1/services/aigc/text-generation' })

      await expect(ctx.web.search({ query: 'missing' }))
        .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))

      const ref = credentialRef('DEEPSEEK_API_KEY')
      await ctx.credentials.set(ref, 'stored-key')
      await ctx.web.search({ query: 'stored' })
      await ctx.credentials.set(ref, 'rotated-key')
      await ctx.web.search({ query: 'rotated' })

      const headers = fetchMock.mock.calls.map(([, init]) => (init as RequestInit).headers as Record<string, string>)
      expect(headers.map(value => value['authorization'])).toEqual(['Bearer stored-key', 'Bearer rotated-key'])
      await ctx.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
      if (previous === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = previous
    }
  })

  it('prefers the endpoint environment variable, then the built-in default', async () => {
    const previousEndpoint = process.env.BAILIAN_SEARCH_BASE_URL
    const previousKey = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = 'env-key'
    process.env.BAILIAN_SEARCH_BASE_URL = 'https://dashscope.envbase.test/api/v1/services/aigc/text-generation'
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(ONE_RESULT))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      await ctx.plugin(WebRuntime, { searchProvider: BAILIAN_PROVIDER_ID })
      bailianPlugin.apply(ctx, {})
      await ctx.web.search({ query: 'q' })
      expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://dashscope.envbase.test/api/v1/services/aigc/text-generation/generation')

      delete process.env.BAILIAN_SEARCH_BASE_URL
      await ctx.web.search({ query: 'q' })
      expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(`${bailianPlugin.BAILIAN_DEFAULT_BASE_URL}/generation`)
      const body: unknown = JSON.parse(((fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit])[1].body) as string)
      expect(body).toMatchObject({
        model: bailianPlugin.BAILIAN_DEFAULT_MODEL,
        parameters: {
          search_options: { search_strategy: bailianPlugin.BAILIAN_DEFAULT_SEARCH_STRATEGY },
          max_tokens: bailianPlugin.BAILIAN_DEFAULT_MAX_OUTPUT_TOKENS,
        },
      })
      await ctx.fiber.dispose()
    } finally {
      if (previousEndpoint === undefined) delete process.env.BAILIAN_SEARCH_BASE_URL
      else process.env.BAILIAN_SEARCH_BASE_URL = previousEndpoint
      if (previousKey === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = previousKey
    }
  })
})
