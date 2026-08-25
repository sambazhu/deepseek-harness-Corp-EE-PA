import { afterEach, describe, expect, it, vi } from 'vitest'
import { request as httpRequest } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import {
  assistantProfileId,
  employeeAssistantId,
  employeeExtensionInstallId,
  employeeId,
  enterpriseExtensionCatalogId,
  enterpriseIdentitySubject,
} from '@deepseek-ai/dsh-enterprise-identity'
import type { EmployeeAssistantRecord, EmployeeExtensionInstallation, EnterprisePrincipal } from '@deepseek-ai/dsh-enterprise-directory'
import type { EnterpriseExtensionCatalogRecord, EnterpriseExtensionKind } from '@deepseek-ai/dsh-employee-extension-market'
import EnterpriseExtensionMarketWeb from '@deepseek-ai/dsh-enterprise-extension-market-web'
import { renderEmployeeExtensionMarketPage } from '../src/page.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const principal: EnterprisePrincipal = Object.freeze({
  employeeId: employeeId('11111111-1111-4111-8111-111111111111'),
  subject: enterpriseIdentitySubject('ums', 'market-employee'),
  roles: Object.freeze(['employee'] as const),
})
const profileId = assistantProfileId('22222222-2222-4222-8222-222222222222')
const assistant: EmployeeAssistantRecord = Object.freeze({
  id: employeeAssistantId('33333333-3333-4333-8333-333333333333'),
  employeeId: principal.employeeId,
  profileId,
  workspace: '/tenants/employee/workspace',
  status: 'active',
  createdAt: 1,
  updatedAt: 2,
})
const installed: EmployeeExtensionInstallation = Object.freeze({
  id: employeeExtensionInstallId('44444444-4444-4444-8444-444444444444'),
  kind: 'skill',
  catalogId: enterpriseExtensionCatalogId('installed-skill'),
  name: 'Installed Skill',
  version: '1',
  description: 'Installed instructions',
  skillName: 'market-installed',
  body: 'PRIVATE SKILL BODY',
})

function record(kind: EnterpriseExtensionKind, id: string, compatible = true): EnterpriseExtensionCatalogRecord {
  const compatibility: EnterpriseExtensionCatalogRecord['compatibility'] = compatible
    ? { compatible: true }
    : { compatible: false, reason: 'runtime not supported' }
  return Object.freeze({
    kind,
    id: enterpriseExtensionCatalogId(id),
    name: `${kind.toUpperCase()} ${id}`,
    version: '1',
    description: `Description for ${id}`,
    tags: Object.freeze(['internal']),
    active: true,
    compatibility,
  })
}

function withoutDescription(value: EnterpriseExtensionCatalogRecord): EnterpriseExtensionCatalogRecord {
  const { description: _description, ...rest } = value
  return rest
}

class FixtureSessions extends Service {
  constructor(ctx: Context) { super(ctx, 'enterpriseWebSessions') }
  resolve(cookie: string | undefined): Promise<EnterprisePrincipal | undefined> {
    return Promise.resolve(cookie === 'fixture=session' ? principal : undefined)
  }
}

class FixtureDirectory extends Service {
  assistant: EmployeeAssistantRecord | undefined = assistant
  constructor(ctx: Context) { super(ctx, 'enterpriseDirectory') }
  findEmployeeAssistant(employee: string, profile: string): Promise<EmployeeAssistantRecord | undefined> {
    return Promise.resolve(employee === principal.employeeId && profile === profileId ? this.assistant : undefined)
  }
}

class FixtureMarket extends Service {
  readonly calls: string[] = []
  readonly catalog = [record('mcp', 'search'), record('mcp', 'legacy', false), record('skill', 'installed-skill')]

  constructor(ctx: Context) { super(ctx, 'employeeExtensionMarket') }
  listCatalog(kind: EnterpriseExtensionKind): Promise<EnterpriseExtensionCatalogRecord[]> {
    return Promise.resolve(this.catalog.filter(entry => entry.kind === kind))
  }
  listInstalled(): Promise<readonly EmployeeExtensionInstallation[]> { return Promise.resolve([installed]) }
  install(
    owner: EnterprisePrincipal,
    input: { employeeAssistantId: string; kind: EnterpriseExtensionKind; catalogId: string },
  ): Promise<void> {
    this.calls.push(`install:${owner.employeeId}:${input.employeeAssistantId}:${input.kind}:${input.catalogId}`)
    return Promise.resolve()
  }
  remove(owner: EnterprisePrincipal, input: { employeeAssistantId: string; installId: string }): Promise<void> {
    this.calls.push(`remove:${owner.employeeId}:${input.employeeAssistantId}:${input.installId}`)
    return Promise.resolve()
  }
}

async function application(): Promise<{ ctx: Context; baseURL: string; directory: FixtureDirectory; market: FixtureMarket }> {
  const ctx = new Context()
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(FixtureSessions)
  await ctx.plugin(FixtureDirectory)
  await ctx.plugin(FixtureMarket)
  await ctx.plugin(EnterpriseExtensionMarketWeb, { assistantProfileId: profileId })
  contexts.push(ctx)
  return {
    ctx,
    baseURL: `http://127.0.0.1:${String(ctx.webServer.port)}`,
    directory: ctx.get('enterpriseDirectory') as unknown as FixtureDirectory,
    market: ctx.get('employeeExtensionMarket') as unknown as FixtureMarket,
  }
}

function post(body: URLSearchParams): RequestInit {
  return {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: 'fixture=session', 'content-type': 'application/x-www-form-urlencoded' },
    body,
  }
}

async function chunkedPost(url: string, body: string): Promise<{ readonly status: number; readonly body: string }> {
  const target = new URL(url)
  return await new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname,
      method: 'POST',
      headers: { cookie: 'fixture=session', 'content-type': 'application/x-www-form-urlencoded' },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(chunk as Buffer))
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    request.once('error', reject)
    request.write(body)
    request.end()
  })
}

describe('employee extension market Web flow', () => {
  it('authenticates the employee and renders only credential-free market metadata', async () => {
    const { baseURL } = await application()
    const anonymous = await fetch(`${baseURL}/corp/extensions`)
    expect(anonymous.status).toBe(401)
    await expect(anonymous.json()).resolves.toEqual({ error: 'authentication-required' })

    const response = await fetch(`${baseURL}/corp/extensions`, { headers: { cookie: 'fixture=session' } })
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).toContain('MCP / Skills 市场')
    expect(body).toContain('MCP search')
    expect(body).toContain('暂不兼容')
    expect(body).toContain('Installed Skill')
    expect(body).not.toContain('PRIVATE SKILL BODY')
    expect(response.headers.get('content-security-policy')).toContain("form-action 'self'")

    const head = await fetch(`${baseURL}/corp/extensions`, { method: 'HEAD', headers: { cookie: 'fixture=session' } })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
  })

  it('routes install and remove using only the authenticated assignment and opaque ids', async () => {
    const { baseURL, market } = await application()
    const install = await fetch(`${baseURL}/corp/extensions/install`, post(new URLSearchParams({ kind: 'mcp', catalogId: 'search' })))
    expect(install.status).toBe(303)
    const remove = await fetch(`${baseURL}/corp/extensions/remove`, post(new URLSearchParams({ installId: installed.id })))
    expect(remove.status).toBe(303)
    expect(market.calls).toEqual([
      `install:${principal.employeeId}:${assistant.id}:mcp:search`,
      `remove:${principal.employeeId}:${assistant.id}:${installed.id}`,
    ])
    expect((await fetch(`${baseURL}/corp/extensions/install`, { headers: { cookie: 'fixture=session' } })).status).toBe(405)
    expect((await fetch(`${baseURL}/corp/extensions`, { method: 'POST', headers: { cookie: 'fixture=session' } })).status).toBe(405)
    expect((await fetch(`${baseURL}/corp/extensions/install`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'kind=mcp&catalogId=search',
    })).status).toBe(401)
  })

  it('fails closed for malformed actions and catalog outages', async () => {
    const { baseURL, market } = await application()
    const malformed = await fetch(`${baseURL}/corp/extensions/install`, {
      method: 'POST',
      headers: { cookie: 'fixture=session', 'content-type': 'application/json' },
      body: JSON.stringify({ catalogId: '<untrusted>' }),
    })
    expect(malformed.status).toBe(400)
    expect(await malformed.text()).not.toContain('<untrusted>')

    vi.spyOn(market, 'listCatalog').mockRejectedValueOnce(new Error('catalog offline'))
    const unavailable = await fetch(`${baseURL}/corp/extensions`, { headers: { cookie: 'fixture=session' } })
    expect(unavailable.status).toBe(503)
    expect(await unavailable.text()).toContain('catalog offline')

    const nonError = vi.spyOn(market, 'listCatalog').mockRejectedValueOnce('catalog unavailable')
    const generic = await fetch(`${baseURL}/corp/extensions`, { headers: { cookie: 'fixture=session' } })
    expect(generic.status).toBe(503)
    expect(await generic.text()).toContain('企业扩展市场暂时不可用。')
    nonError.mockRestore()

    const badKind = await fetch(`${baseURL}/corp/extensions/install`, post(new URLSearchParams({ kind: 'stdio', catalogId: 'search' })))
    expect(badKind.status).toBe(400)
    expect(await badKind.text()).toContain('extension kind must be mcp or skill')
    expect((await fetch(`${baseURL}/corp/extensions/install`, {
      method: 'POST', headers: { cookie: 'fixture=session' }, body: 'kind=mcp',
    })).status).toBe(400)
    expect((await fetch(`${baseURL}/corp/extensions/install`, post(new URLSearchParams({ kind: 'mcp' })))).status).toBe(400)
    expect((await fetch(`${baseURL}/corp/extensions/remove`, post(new URLSearchParams()))).status).toBe(400)

    const oversizedDeclared = await fetch(`${baseURL}/corp/extensions/remove`, post(new URLSearchParams({ installId: 'x'.repeat(9_000) })))
    expect(oversizedDeclared.status).toBe(400)
    const oversizedChunked = await chunkedPost(`${baseURL}/corp/extensions/remove`, `installId=${'x'.repeat(9_000)}`)
    expect(oversizedChunked.status).toBe(400)
    expect(oversizedChunked.body).toContain('request is too large')

    vi.spyOn(market, 'install').mockRejectedValueOnce('operation unavailable')
    const genericAction = await fetch(`${baseURL}/corp/extensions/install`, post(new URLSearchParams({ kind: 'skill', catalogId: 'installed-skill' })))
    expect(genericAction.status).toBe(400)
    expect(await genericAction.text()).toContain('企业扩展操作失败。')
  })

  it('fails closed when the authenticated employee has no active assignment', async () => {
    const { baseURL, directory } = await application()
    directory.assistant = undefined
    expect((await fetch(`${baseURL}/corp/extensions`, { headers: { cookie: 'fixture=session' } })).status).toBe(503)
    expect((await fetch(`${baseURL}/corp/extensions/install`, post(new URLSearchParams({ kind: 'mcp', catalogId: 'search' })))).status).toBe(400)
    directory.assistant = { ...assistant, status: 'disabled' }
    expect((await fetch(`${baseURL}/corp/extensions`, { headers: { cookie: 'fixture=session' } })).status).toBe(503)
    expect((await fetch(`${baseURL}/corp/extensions/remove`, post(new URLSearchParams({ installId: installed.id })))).status).toBe(400)
  })

  it('escapes employee-visible catalog text and never renders runtime snapshots', () => {
    const html = renderEmployeeExtensionMarketPage({
      installed: [installed],
      catalog: [{ ...record('skill', 'unsafe'), name: '<unsafe>', description: 'x<script>' }],
    }, 'failed <unsafe>')
    expect(html).toContain('&lt;unsafe&gt;')
    expect(html).toContain('x&lt;script&gt;')
    expect(html).not.toContain('PRIVATE SKILL BODY')

    const variants = renderEmployeeExtensionMarketPage({
      installed: [installed, { ...installed, id: employeeExtensionInstallId('55555555-5555-4555-8555-555555555555'), catalogId: enterpriseExtensionCatalogId('upgrade'), version: '0' }],
      catalog: [
        { ...withoutDescription(record('mcp', 'inactive')), active: false, tags: [] },
        record('skill', 'installed-skill'),
        record('skill', 'upgrade'),
        { ...record('skill', 'blocked', false), compatibility: { compatible: false, reason: '' } },
      ],
    })
    expect(variants).toContain('已停用')
    expect(variants).toContain('已安装')
    expect(variants).toContain('升级到 1')
    expect(variants).toContain('市场已停止该条目的新安装。')
    expect(variants).toContain('暂不兼容')
    expect(renderEmployeeExtensionMarketPage({ installed: [], catalog: [] })).toContain('市场暂无条目。')
  })

  it('rejects invalid configuration before registering routes', () => {
    expect(() => EnterpriseExtensionMarketWeb.Config({} as never)).toThrow()
  })
})
