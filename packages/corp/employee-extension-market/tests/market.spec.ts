import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { Context, Service } from '@deepseek-ai/cordis'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import CredentialProvider, { credentialRef, type CredentialInfo, type CredentialRef, type ResolvedCredential } from '@deepseek-ai/dsh-credentials'
import SqliteEnterpriseDirectory from '@deepseek-ai/dsh-enterprise-directory-sqlite'
import {
  employeeExtensionInstallId,
  enterpriseExtensionCatalogId,
  enterpriseIdentitySubject,
  modelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'

import EmployeeExtensionMarket, {
  resolveSpec,
  type EnterpriseExtensionCatalogRecord,
} from '@deepseek-ai/dsh-employee-extension-market'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { bindScopeParent, createScope, scopeOf, type ScopeKey } from '@deepseek-ai/dsh-scope'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'

class FixtureCredentials extends CredentialProvider {
  readonly values = new Map<CredentialRef, string>()

  override resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const value = this.values.get(ref)
    return Promise.resolve(value === undefined ? undefined : { value, source: 'fixture' })
  }

  override describe(ref: CredentialRef): Promise<CredentialInfo> {
    return Promise.resolve({ configured: this.values.has(ref), source: 'fixture', writable: true })
  }

  override set(ref: CredentialRef, value: string): Promise<void> {
    this.values.set(ref, value)
    return Promise.resolve()
  }

  override unset(ref: CredentialRef): Promise<void> {
    this.values.delete(ref)
    return Promise.resolve()
  }
}

class FixturePresets extends Service {
  readonly key: ScopeKey = { preset: 'standard' }
  failMount = false

  constructor(ctx: Context) {
    super(ctx, 'agentPresets')
  }

  standingKeyFor(): Promise<ScopeKey> {
    return Promise.resolve(this.key)
  }

  mount(agentCtx: Context, _id?: string, options?: { readonly parent?: ScopeKey }): Promise<void> {
    if (this.failMount) return Promise.reject(new Error('fixture preset mount failed'))
    const agentKey = scopeOf(agentCtx)
    if (agentKey === undefined) throw new Error('fixture agent is unscoped')
    bindScopeParent(agentKey, options?.parent ?? this.key)
    return Promise.resolve()
  }
}

const fibers: Array<Awaited<ReturnType<Context['plugin']>>> = []
const servers: Server[] = []
const roots: string[] = []

interface RawCatalogResponse {
  readonly raw: string | Buffer
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
}

function raw(rawBody: string | Buffer, options: Omit<RawCatalogResponse, 'raw'> = {}): RawCatalogResponse {
  return { raw: rawBody, ...options }
}

function isRawResponse(value: unknown): value is RawCatalogResponse {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, 'raw')
}

afterEach(async () => {
  await Promise.all(fibers.splice(0).reverse().map(fiber => fiber.dispose()))
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve()
      else reject(error)
    })
  })))
  roots.splice(0).forEach((root) => {
    rmSync(root, { recursive: true, force: true })
  })
  vi.restoreAllMocks()
})

function expectIncompatible(
  records: readonly EnterpriseExtensionCatalogRecord[],
  id: string,
  reasonFragment: string,
): void {
  const record = records.find(candidate => candidate.id === id)
  expect(record).toBeDefined()
  if (record === undefined || record.compatibility.compatible) throw new Error(`expected ${id} to be incompatible`)
  expect(record.compatibility.reason).toContain(reasonFragment)
}

async function catalog(
  records: Record<string, unknown>,
  inspect?: (headers: Record<string, string | string[] | undefined>) => void,
): Promise<string> {
  const server = createServer((request, response) => {
    inspect?.(request.headers)
    const path = request.url ?? ''
    const body = records[path]
    if (body === undefined) {
      response.writeHead(404, { 'content-type': 'application/json' }).end('{}')
      return
    }
    if (isRawResponse(body)) {
      response.writeHead(body.status ?? 200, { 'content-type': 'application/json', ...body.headers }).end(body.raw)
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  servers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fixture catalog has no TCP address')
  return `http://127.0.0.1:${String(address.port)}/`
}

async function mcpEndpoint(observedHeaders: Array<string | undefined>): Promise<string> {
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    observedHeaders.push(req.headers.authorization)
    const server = new McpServer({ name: 'employee-market-fixture', version: '1.0.0' }, { capabilities: { tools: {} } })
    server.registerTool('ping', { description: 'Replies pong.', inputSchema: {} }, async () => ({
      content: [{ type: 'text', text: 'pong' }],
    }))
    const transport = new StreamableHTTPServerTransport({})
    res.on('close', () => { void transport.close(); void server.close() })
    await server.connect(transport as Transport)
    await transport.handleRequest(req, res)
  }
  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => { res.writeHead(500).end(String(error)) })
  })
  servers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fixture MCP endpoint has no TCP address')
  return `http://127.0.0.1:${String(address.port)}/mcp`
}

async function runtime(
  records: Record<string, unknown>,
  apiKeyRef?: CredentialRef,
  config: { readonly maxResponseBytes?: number } = {},
) {
  const baseURL = await catalog(records)
  const root = mkdtempSync(join(tmpdir(), 'dsh-extension-market-'))
  roots.push(root)
  const ctx = new Context()
  const credentials = ctx.plugin(FixtureCredentials)
  fibers.push(credentials)
  await credentials
  const directory = ctx.plugin(SqliteEnterpriseDirectory, { path: ':memory:', tenantRoot: join(root, 'tenants') })
  fibers.push(directory)
  await directory
  const skills = ctx.plugin(SkillRegistry)
  fibers.push(skills)
  await skills
  const systemPrompt = ctx.plugin(SystemPrompt)
  fibers.push(systemPrompt)
  await systemPrompt
  const tools = ctx.plugin(ToolRuntime)
  fibers.push(tools)
  await tools
  const presets = ctx.plugin(FixturePresets)
  fibers.push(presets)
  await presets
  const market = ctx.plugin(EmployeeExtensionMarket, {
    baseURL,
    ...(apiKeyRef === undefined ? {} : { apiKeyRef }),
    ...config,
  })
  fibers.push(market)
  await market
  const employee = await ctx.enterpriseDirectory.createEmployee()
  const subject = enterpriseIdentitySubject('ums', 'employee-subject')
  await ctx.enterpriseDirectory.bindIdentity({ employeeId: employee.id, subject })
  const principal = await ctx.enterpriseDirectory.resolvePrincipal(subject)
  if (principal === undefined) throw new Error('fixture employee did not resolve')
  const profile = await ctx.enterpriseDirectory.createAssistantProfile({
    displayName: 'Corporate Assistant',
    agentPreset: 'standard',
    modelPolicyId: modelPolicyId('corporate-default'),
  })
  const assistant = await ctx.enterpriseDirectory.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
  return { ctx, principal, assistant }
}

function mcp(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `MCP ${id}`,
    version: '1.0.0',
    description: 'Approved MCP',
    category: null,
    subcategory: null,
    tags: [],
    server_url: 'http://mcp.internal.example/service',
    transport_type: 'http',
    auth_type: 'none',
    is_active: true,
    ...overrides,
  }
}

function skill(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `Skill ${id}`,
    version: '1.0.0',
    description: 'Approved Skill',
    category: null,
    subcategory: null,
    tags: [],
    body: `# Skill ${id}`,
    references: [],
    scripts: [],
    is_active: true,
    ...overrides,
  }
}

describe('employee extension market', () => {
  it('projects active compatible records and keeps unsupported transports and attachments visible', async () => {
    const { ctx } = await runtime({
      '/api/v1/mcps?limit=1000': [
        mcp('http', { category: 'Data', subcategory: 'Search' }),
        mcp('sse', { transport_type: 'sse' }),
        mcp('stdio', { transport_type: 'stdio', server_url: 'npx -y server' }),
        mcp('auth', { auth_type: 'api_key' }),
        mcp('inactive', { is_active: false }),
      ],
      '/api/v1/skills?limit=1000': [
        skill('body'),
        skill('attachment', { references: [{ type: 'attachment', path: 'references/a.md' }] }),
        skill('script', { scripts: [{ path: 'scripts/run.ts' }] }),
        skill('empty', { body: '' }),
        skill('oversize', { body: 'x'.repeat(1_048_577) }),
      ],
    })
    const mcpRecords = await ctx.employeeExtensionMarket.listCatalog('mcp')
    expect(mcpRecords.map(record => [record.id, record.compatibility.compatible])).toEqual([
      ['http', true], ['sse', false], ['stdio', false], ['auth', false], ['inactive', false],
    ])
    expectIncompatible(mcpRecords, 'sse', 'sse')
    expectIncompatible(mcpRecords, 'stdio', 'stdio')
    expectIncompatible(mcpRecords, 'auth', 'api_key')
    expectIncompatible(mcpRecords, 'inactive', 'inactive')
    const skillRecords = await ctx.employeeExtensionMarket.listCatalog('skill')
    expect(skillRecords.map(record => [record.id, record.compatibility.compatible])).toEqual([
      ['body', true], ['attachment', false], ['script', false], ['empty', false], ['oversize', false],
    ])
    expectIncompatible(skillRecords, 'attachment', 'attachments')
    expectIncompatible(skillRecords, 'script', 'scripts')
    expectIncompatible(skillRecords, 'empty', 'non-empty')
    expectIncompatible(skillRecords, 'oversize', '1048576')
  })

  it('applies defaults, accepts deployed description forms, and contains malformed list records', async () => {
    const minimalMcp = { id: 'minimal', name: 'Minimal', server_url: 'https://mcp.example/service', is_active: true }
    const minimalSkill = { id: 'minimal', name: 'Minimal', body: '# Minimal', is_active: true, references: null, scripts: null }
    const longDescription = '长'.repeat(1_782)
    const valid = await runtime({
      '/api/v1/mcps?limit=1000': [
        minimalMcp,
        mcp('long-description', { description: longDescription }),
        mcp('empty-description', { description: '' }),
      ],
      '/api/v1/skills?limit=1000': [minimalSkill, skill('catalog-length-description', { description: 's'.repeat(696) })],
    })
    const deployedMcp = await valid.ctx.employeeExtensionMarket.listCatalog('mcp')
    expect(deployedMcp).toHaveLength(3)
    expect(deployedMcp).toEqual([
      expect.objectContaining({ version: '1.0.0', tags: [], compatibility: { compatible: true } }),
      expect.objectContaining({ description: longDescription, compatibility: { compatible: true } }),
      expect.objectContaining({ compatibility: { compatible: true } }),
    ])
    expect(deployedMcp[2]).not.toHaveProperty('description')
    await expect(valid.ctx.employeeExtensionMarket.listCatalog('skill')).resolves.toEqual([
      expect.objectContaining({ version: '1.0.0', tags: [], compatibility: { compatible: true } }),
      expect.objectContaining({ description: 's'.repeat(696), compatibility: { compatible: true } }),
    ])

    const malformed: Array<{ readonly kind: 'mcp' | 'skill'; readonly value: unknown; readonly visible: boolean }> = [
      { kind: 'mcp', value: null, visible: false },
      { kind: 'mcp', value: [], visible: false },
      { kind: 'mcp', value: { ...mcp('bad-active'), is_active: 'yes' }, visible: true },
      { kind: 'mcp', value: { ...mcp('bad-type'), name: 1 }, visible: false },
      { kind: 'mcp', value: { ...mcp('bad-empty'), name: '' }, visible: false },
      { kind: 'mcp', value: { ...mcp('bad-long'), name: 'x'.repeat(201) }, visible: false },
      { kind: 'mcp', value: { ...mcp('bad-trim'), name: ' spaced ' }, visible: false },
      { kind: 'mcp', value: { ...mcp('bad-line'), name: 'line\nbreak' }, visible: false },
      { kind: 'mcp', value: { ...mcp('bad-description'), description: 1 }, visible: true },
      { kind: 'mcp', value: { ...mcp('bad-tags'), tags: 'internal' }, visible: true },
      { kind: 'mcp', value: { ...mcp('bad-tag'), tags: [1] }, visible: true },
      { kind: 'skill', value: { ...skill('bad-body'), body: 1 }, visible: true },
      { kind: 'skill', value: { ...skill('bad-reference'), references: [null] }, visible: true },
    ]
    for (const [index, entry] of malformed.entries()) {
      const path = `/api/v1/${entry.kind === 'mcp' ? 'mcps' : 'skills'}?limit=1000`
      const candidate = await runtime({ [path]: [entry.value] })
      const records = await candidate.ctx.employeeExtensionMarket.listCatalog(entry.kind)
      expect(records, `malformed catalog case ${String(index)}`).toHaveLength(entry.visible ? 1 : 0)
      if (records.length > 0) {
        expect(records[0]?.compatibility).toEqual({
          compatible: false,
          reason: 'This catalog record is malformed and cannot be installed.',
        })
      }
    }

    const partial = await runtime({
      '/api/v1/mcps?limit=1000': [
        mcp('before'),
        null,
        { ...mcp('blocked'), auth_type: 1, category: 'Data', subcategory: 'Search', tags: ['internal', 1] },
        mcp('after'),
      ],
    })
    await expect(partial.ctx.employeeExtensionMarket.listCatalog('mcp')).resolves.toEqual([
      expect.objectContaining({ id: 'before', compatibility: { compatible: true } }),
      expect.objectContaining({
        id: 'blocked',
        category: 'Data',
        subcategory: 'Search',
        tags: ['internal'],
        compatibility: { compatible: false, reason: 'This catalog record is malformed and cannot be installed.' },
      }),
      expect.objectContaining({ id: 'after', compatibility: { compatible: true } }),
    ])
  })

  it('classifies invalid MCP endpoints without exposing them to installation', async () => {
    const { ctx } = await runtime({
      '/api/v1/mcps?limit=1000': [
        mcp('relative', { server_url: '/relative' }),
        mcp('ftp', { server_url: 'ftp://mcp.example/service' }),
        mcp('credentials', { server_url: 'https://user:secret@mcp.example/service' }),
      ],
    })
    const records = await ctx.employeeExtensionMarket.listCatalog('mcp')
    expect(records.map(item => item.compatibility.compatible)).toEqual([false, false, false])
  })

  it('re-reads approved records, publishes immutable revisions, upgrades, and removes', async () => {
    const mcpId = enterpriseExtensionCatalogId('approved-mcp')
    const skillId = enterpriseExtensionCatalogId('approved-skill')
    const records: Record<string, unknown> = {
      '/api/v1/mcps/approved-mcp': mcp(mcpId),
      '/api/v1/skills/approved-skill': skill(skillId),
      '/api/v1/skills/no-description': {
        id: 'no-description', name: 'No Description', description: '', body: '# No description', is_active: true,
      },
    }
    const { ctx, principal, assistant } = await runtime(records)
    const first = await ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'mcp',
      catalogId: mcpId,
    })
    expect(first.installations).toHaveLength(1)
    expect(first.installations[0]).toMatchObject({
      kind: 'mcp',
      catalogId: mcpId,
      url: 'http://mcp.internal.example/service',
    })
    expect(first.installations[0]?.kind === 'mcp' ? first.installations[0].serverName : undefined)
      .toMatch(/^market_[0-9a-f]{12}$/u)
    records['/api/v1/mcps/approved-mcp'] = mcp(mcpId, { version: '2.0.0', server_url: 'https://mcp.internal.example/v2' })
    const upgraded = await ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'mcp',
      catalogId: mcpId,
    })
    expect(upgraded.parentRevisionId).toBe(first.id)
    expect(upgraded.installations[0]).toMatchObject({ id: first.installations[0]?.id, version: '2.0.0', url: 'https://mcp.internal.example/v2' })
    await expect(ctx.enterpriseDirectory.getEmployeeExtensionRevision(first.id)).resolves.toEqual(first)

    const withSkill = await ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'skill',
      catalogId: skillId,
    })
    expect(withSkill.installations.map(item => item.kind)).toEqual(['mcp', 'skill'])
    const removed = await ctx.employeeExtensionMarket.remove(principal, {
      employeeAssistantId: assistant.id,
      installId: withSkill.installations[0]!.id,
    })
    expect(removed.installations).toEqual([expect.objectContaining({ kind: 'skill', catalogId: skillId })])
    await expect(ctx.employeeExtensionMarket.listInstalled(principal, assistant.id)).resolves.toEqual(removed.installations)
    const fallbackDescription = await ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'skill',
      catalogId: enterpriseExtensionCatalogId('no-description'),
    })
    expect(fallbackDescription.installations.find(item => item.catalogId === 'no-description'))
      .toMatchObject({ description: 'No Description' })
  })

  it('rejects foreign assignments, unsupported details, missing records, and missing API credentials', async () => {
    const ref = credentialRef('DSH_EXTENSION_MARKET_API_KEY')
    const { ctx, principal, assistant } = await runtime({
      '/api/v1/mcps/unsupported': mcp('unsupported', { transport_type: 'sse' }),
    }, ref)
    await expect(ctx.employeeExtensionMarket.listCatalog('mcp')).rejects.toMatchObject({ code: 'catalog-unavailable' })
    await ctx.credentials.set(ref, 'market-secret')
    await expect(ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'mcp',
      catalogId: enterpriseExtensionCatalogId('unsupported'),
    })).rejects.toMatchObject({ code: 'incompatible' })
    await expect(ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'mcp',
      catalogId: enterpriseExtensionCatalogId('missing'),
    })).rejects.toMatchObject({ code: 'catalog-not-found' })
    const foreign = await ctx.enterpriseDirectory.createEmployee()
    await expect(ctx.employeeExtensionMarket.listInstalled({ ...principal, employeeId: foreign.id }, assistant.id))
      .rejects.toMatchObject({ code: 'ownership-mismatch' })
  })

  it('fails closed for network, status, encoding, list, and detail failures', async () => {
    const cases: Array<{ readonly response: unknown; readonly operation: 'list' | 'detail'; readonly code: string }> = [
      { response: raw('{}', { status: 503 }), operation: 'list', code: 'catalog-unavailable' },
      { response: raw('{'), operation: 'list', code: 'catalog-unavailable' },
      { response: raw(Buffer.from([0xff])), operation: 'list', code: 'catalog-unavailable' },
      { response: {}, operation: 'list', code: 'catalog-unavailable' },
      { response: raw('', { status: 204 }), operation: 'list', code: 'catalog-unavailable' },
      { response: { ...mcp('invalid-detail'), name: 1 }, operation: 'detail', code: 'catalog-unavailable' },
    ]
    for (const [index, entry] of cases.entries()) {
      const path = entry.operation === 'list' ? '/api/v1/mcps?limit=1000' : '/api/v1/mcps/invalid-detail'
      const { ctx, principal, assistant } = await runtime({ [path]: entry.response })
      const promise = entry.operation === 'list'
        ? ctx.employeeExtensionMarket.listCatalog('mcp')
        : ctx.employeeExtensionMarket.install(principal, {
          employeeAssistantId: assistant.id,
          kind: 'mcp',
          catalogId: enterpriseExtensionCatalogId('invalid-detail'),
        })
      await expect(promise, `catalog transport case ${String(index)}`).rejects.toMatchObject({ code: entry.code })
    }

    const unavailable = await runtime({ '/api/v1/mcps?limit=1000': [] })
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network down'))
    await expect(unavailable.ctx.employeeExtensionMarket.listCatalog('mcp')).rejects.toMatchObject({
      code: 'catalog-unavailable',
      message: 'enterprise extension market request failed',
    })
  })

  it('enforces the response limit while streaming the body', async () => {
    const { ctx } = await runtime({
      '/api/v1/mcps?limit=1000': [mcp('oversize')],
    }, undefined, { maxResponseBytes: 16 })
    await expect(ctx.employeeExtensionMarket.listCatalog('mcp')).rejects.toMatchObject({
      code: 'catalog-unavailable',
      message: 'enterprise extension market response exceeds 16 bytes',
    })

    const declared = await runtime({
      '/api/v1/mcps?limit=1000': raw('[]', { headers: { 'content-length': '17' } }),
    }, undefined, { maxResponseBytes: 16 })
    await expect(declared.ctx.employeeExtensionMarket.listCatalog('mcp')).rejects.toMatchObject({
      code: 'catalog-unavailable',
      message: 'enterprise extension market response exceeds 16 bytes',
    })
  })

  it('rejects missing and disabled assignments and corrupt revision pointers', async () => {
    const { ctx, principal, assistant } = await runtime({
      '/api/v1/skills/owned': skill('owned'),
    })
    await expect(ctx.employeeExtensionMarket.listInstalled(principal, assistant.id)).resolves.toEqual([])
    vi.spyOn(ctx.enterpriseDirectory, 'getEmployeeAssistant').mockResolvedValueOnce(undefined)
    await expect(ctx.employeeExtensionMarket.listInstalled(principal, assistant.id)).rejects.toMatchObject({ code: 'not-found' })
    vi.spyOn(ctx.enterpriseDirectory, 'getEmployeeAssistant').mockResolvedValueOnce({ ...assistant, status: 'disabled' })
    await expect(ctx.employeeExtensionMarket.listInstalled(principal, assistant.id)).rejects.toMatchObject({ code: 'disabled' })

    const revision = await ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'skill',
      catalogId: enterpriseExtensionCatalogId('owned'),
    })
    vi.spyOn(ctx.enterpriseDirectory, 'getEmployeeExtensionRevision').mockResolvedValueOnce(undefined)
    await expect(ctx.employeeExtensionMarket.listInstalled(principal, assistant.id)).rejects.toMatchObject({ code: 'invalid-state' })
    vi.spyOn(ctx.enterpriseDirectory, 'getEmployeeExtensionRevision').mockResolvedValueOnce(undefined)
    await expect(ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'skill',
      catalogId: enterpriseExtensionCatalogId('owned'),
    })).rejects.toMatchObject({ code: 'invalid-state' })
    vi.spyOn(ctx.enterpriseDirectory, 'getEmployeeExtensionRevision').mockResolvedValueOnce(undefined)
    await expect(ctx.employeeExtensionMarket.remove(principal, {
      employeeAssistantId: assistant.id,
      installId: revision.installations[0]!.id,
    })).rejects.toMatchObject({ code: 'invalid-state' })
  })

  it('rejects removal before installation and unknown installation ids', async () => {
    const { ctx, principal, assistant } = await runtime({
      '/api/v1/skills/removable': skill('removable'),
    })
    await expect(ctx.employeeExtensionMarket.remove(principal, {
      employeeAssistantId: assistant.id,
      installId: employeeExtensionInstallId('11111111-1111-4111-8111-111111111111'),
    })).rejects.toMatchObject({ code: 'not-found' })
    await ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'skill',
      catalogId: enterpriseExtensionCatalogId('removable'),
    })
    await expect(ctx.employeeExtensionMarket.remove(principal, {
      employeeAssistantId: assistant.id,
      installId: employeeExtensionInstallId('22222222-2222-4222-8222-222222222222'),
    })).rejects.toMatchObject({ code: 'not-found' })
  })

  it('mounts one immutable Skill revision only into descendant agent scopes', async () => {
    const skillId = enterpriseExtensionCatalogId('scoped-skill')
    const { ctx, principal, assistant } = await runtime({
      '/api/v1/skills/scoped-skill': skill(skillId),
    })
    const revision = await ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'skill',
      catalogId: skillId,
    })
    const first = createScope(ctx, { agent: 'first' })
    const second = createScope(ctx, { agent: 'second' })
    await ctx.employeeExtensionMarket.mountRevision(first.ctx, revision.id, 'standard')
    await ctx.employeeExtensionMarket.mountRevision(second.ctx, revision.id, 'standard')

    expect((await ctx.skills.list()).map(item => item.name)).toEqual([])
    const expectedName = (revision.installations[0] as { skillName: string }).skillName
    expect((await ctx.skills.list({ scope: scopeOf(first.ctx) })).map(item => item.name)).toEqual([expectedName])
    expect((await ctx.skills.list({ scope: scopeOf(second.ctx) })).map(item => item.name)).toEqual([expectedName])
    await first.dispose()
    expect((await ctx.skills.list({ scope: scopeOf(second.ctx) })).map(item => item.name)).toEqual([expectedName])
    await second.dispose()
    expect((await ctx.skills.list({ scope: scopeOf(second.ctx) })).map(item => item.name)).toEqual([])
  })

  it('releases a zero-reference revision layer when preset mounting fails', async () => {
    const skillId = enterpriseExtensionCatalogId('mount-failure-skill')
    const { ctx, principal, assistant } = await runtime({
      '/api/v1/skills/mount-failure-skill': skill(skillId),
    })
    const revision = await ctx.employeeExtensionMarket.install(principal, {
      employeeAssistantId: assistant.id,
      kind: 'skill',
      catalogId: skillId,
    })
    const presets = ctx.agentPresets as unknown as FixturePresets
    presets.failMount = true
    const failed = createScope(ctx, { agent: 'failed' })
    await expect(ctx.employeeExtensionMarket.mountRevision(failed.ctx, revision.id, 'standard'))
      .rejects.toThrow('fixture preset mount failed')
    expect(await ctx.skills.list({ scope: { employeeExtensionRevisionId: revision.id } })).toEqual([])
    await failed.dispose()

    presets.failMount = false
    const recovered = createScope(ctx, { agent: 'recovered' })
    await ctx.employeeExtensionMarket.mountRevision(recovered.ctx, revision.id, 'standard')
    expect((await ctx.skills.list({ scope: scopeOf(recovered.ctx) })).map(item => item.name)).toHaveLength(1)
    presets.failMount = true
    const failedWhileShared = createScope(ctx, { agent: 'failed-shared' })
    await expect(ctx.employeeExtensionMarket.mountRevision(failedWhileShared.ctx, revision.id, 'standard'))
      .rejects.toThrow('fixture preset mount failed')
    expect((await ctx.skills.list({ scope: scopeOf(recovered.ctx) })).map(item => item.name)).toHaveLength(1)
    await failedWhileShared.dispose()
    await recovered.dispose()
  })

  it('mounts MCP snapshots with resolved headers and closes failed or released scopes', async () => {
    const { ctx, assistant } = await runtime({})
    const observedHeaders: Array<string | undefined> = []
    const endpoint = await mcpEndpoint(observedHeaders)
    const ref = credentialRef('MCP_AUTHORIZATION')
    await ctx.credentials.set(ref, 'Bearer fixture')
    const revision = await ctx.enterpriseDirectory.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{
        id: employeeExtensionInstallId('33333333-3333-4333-8333-333333333333'),
        kind: 'mcp',
        catalogId: enterpriseExtensionCatalogId('runtime-mcp'),
        name: 'Runtime MCP',
        version: '1',
        serverName: 'market_runtime',
        url: endpoint,
        headers: { Authorization: ref },
      }],
    })
    const agent = createScope(ctx, { agent: 'mcp' })
    await ctx.employeeExtensionMarket.mountRevision(agent.ctx, revision.id, 'standard')
    expect(ctx.tools.schemas(scopeOf(agent.ctx)).map(tool => tool.name)).toContain('mcp__market_runtime__ping')
    expect(observedHeaders.length).toBeGreaterThan(0)
    expect(observedHeaders.every(value => value === 'Bearer fixture')).toBe(true)
    await agent.dispose()
    expect(ctx.tools.schemas(scopeOf(agent.ctx))).toEqual([])

    const missing = await ctx.enterpriseDirectory.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      expectedCurrentRevisionId: revision.id,
      installations: [{
        id: employeeExtensionInstallId('44444444-4444-4444-8444-444444444444'),
        kind: 'mcp',
        catalogId: enterpriseExtensionCatalogId('missing-credential'),
        name: 'Missing Credential MCP',
        version: '1',
        serverName: 'market_missing',
        url: endpoint,
        headers: { Authorization: credentialRef('MISSING_MCP_AUTHORIZATION') },
      }],
    })
    const failed = createScope(ctx, { agent: 'missing-mcp' })
    await expect(ctx.employeeExtensionMarket.mountRevision(failed.ctx, missing.id, 'standard'))
      .rejects.toMatchObject({ code: 'incompatible' })
    await failed.dispose()
  })

  it('rejects an unknown immutable revision during Agent setup', async () => {
    const { ctx } = await runtime({})
    const agent = createScope(ctx, { agent: 'unknown-revision' })
    await expect(ctx.employeeExtensionMarket.mountRevision(
      agent.ctx,
      '55555555-5555-4555-8555-555555555555' as never,
      'standard',
    )).rejects.toMatchObject({ code: 'not-found' })
    await agent.dispose()
  })

  it('validates catalog configuration before requests', () => {
    const environment = createLaunchEnvironmentSnapshot([{
      source: 'process',
      values: { DSH_CORP_EXTENSION_MARKET_BASE_URL: 'http://environment-market.example/root' },
    }])
    expect(() => resolveSpec({})).toThrow(/requires baseURL or DSH_CORP_EXTENSION_MARKET_BASE_URL/)
    expect(resolveSpec({}, environment).baseURL.href).toBe('http://environment-market.example/root/')
    expect(resolveSpec({ baseURL: 'http://explicit-market.example/' }, environment).baseURL.href)
      .toBe('http://explicit-market.example/')
    expect(() => resolveSpec({ baseURL: 'relative' })).toThrow(/absolute http or https URL/)
    expect(() => resolveSpec({ baseURL: 'ftp://market.example/' })).toThrow(/absolute http or https URL/)
    expect(() => resolveSpec({ baseURL: 'https://user:secret@market.example/' })).toThrow(/without embedded credentials/)
    expect(() => resolveSpec({ baseURL: 'https://market.example/?query=1' })).toThrow(/query or fragment/)
    expect(() => resolveSpec({ baseURL: 'https://market.example/#fragment' })).toThrow(/query or fragment/)
    expect(resolveSpec({ baseURL: 'http://market.example' }).baseURL.href).toBe('http://market.example/')
    expect(resolveSpec({ baseURL: 'http://market.example/root' }).baseURL.href).toBe('http://market.example/root/')
    expect(resolveSpec({
      baseURL: 'http://market.example/',
      apiKeyRef: 'MARKET_KEY',
      requestTimeoutMs: 12,
      maxResponseBytes: 34,
      mcpToolCallTimeoutMs: 56,
    })).toMatchObject({ requestTimeoutMs: 12, maxResponseBytes: 34, mcpToolCallTimeoutMs: 56 })
  })
})
