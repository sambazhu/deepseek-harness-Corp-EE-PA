/** Keyless assembled snapshot for immutable employee Skill revisions. */

import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import CredentialProvider, { type CredentialInfo, type CredentialRef, type ResolvedCredential } from '@deepseek-ai/dsh-credentials'
import SqliteEnterpriseDirectory from '@deepseek-ai/dsh-enterprise-directory-sqlite'
import EmployeeExtensionMarket from '@deepseek-ai/dsh-employee-extension-market'
import {
  enterpriseExtensionCatalogId,
  enterpriseIdentitySubject,
  modelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'
import { bindScopeParent, createScope, scopeOf, type ScopeKey } from '@deepseek-ai/dsh-scope'
import SkillRegistry from '@deepseek-ai/dsh-skill'

class SnapshotCredentials extends CredentialProvider {
  override resolve(_ref: CredentialRef): Promise<ResolvedCredential | undefined> { return Promise.resolve(undefined) }
  override describe(_ref: CredentialRef): Promise<CredentialInfo> { return Promise.resolve({ configured: false, writable: false }) }
  override set(): Promise<void> { return Promise.reject(new Error('snapshot credentials are read-only')) }
  override unset(): Promise<void> { return Promise.reject(new Error('snapshot credentials are read-only')) }
}

class SnapshotTools extends Service {
  constructor(ctx: Context) { super(ctx, 'tools') }
}

class SnapshotPresets extends Service {
  private readonly key: ScopeKey = { preset: 'standard' }
  constructor(ctx: Context) { super(ctx, 'agentPresets') }
  standingKeyFor(): Promise<ScopeKey> { return Promise.resolve(this.key) }
  mount(agentCtx: Context, _id?: string, options?: { readonly parent?: ScopeKey }): Promise<void> {
    const agentKey = scopeOf(agentCtx)
    if (agentKey === undefined) throw new Error('snapshot Agent has no scope')
    bindScopeParent(agentKey, options?.parent ?? this.key)
    return Promise.resolve()
  }
}

let active: { readonly ctx: Context; readonly server: Server; readonly root: string } | undefined

afterEach(async () => {
  if (active === undefined) return
  await active.ctx.fiber.dispose()
  await new Promise<void>((resolve, reject) => {
    active?.server.close((error) => {
      if (error === undefined) resolve()
      else reject(error)
    })
  })
  rmSync(active.root, { recursive: true, force: true })
  active = undefined
})

it('snapshots an approved Skill across immutable Session-pinned revisions', async () => {
  let version = '1.0.0'
  let body = '# Research Skill v1\n\nUse only approved internal research sources.'
  const server = createServer((request, response) => {
    if (request.url !== '/api/v1/skills/research-skill') {
      response.writeHead(404, { 'content-type': 'application/json' }).end('{}')
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'research-skill',
      name: 'Internal Research',
      version,
      description: 'Use the approved internal research workflow.',
      category: 'Research',
      subcategory: null,
      tags: ['internal'],
      body,
      references: [],
      scripts: [],
      is_active: true,
    }))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('snapshot catalog has no TCP address')
  const root = mkdtempSync(join(tmpdir(), 'dsh-extension-market-snapshot-'))
  const ctx = new Context()
  active = { ctx, server, root }
  await ctx.plugin(SnapshotCredentials)
  await ctx.plugin(SqliteEnterpriseDirectory, { path: ':memory:', tenantRoot: join(root, 'tenants') })
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(SnapshotTools)
  await ctx.plugin(SnapshotPresets)
  await ctx.plugin(EmployeeExtensionMarket, { baseURL: `http://127.0.0.1:${String(address.port)}/` })

  const employee = await ctx.enterpriseDirectory.createEmployee({ displayName: 'Snapshot Employee' })
  const subject = enterpriseIdentitySubject('ums', 'snapshot-employee')
  await ctx.enterpriseDirectory.bindIdentity({ employeeId: employee.id, subject })
  const principal = await ctx.enterpriseDirectory.resolvePrincipal(subject)
  if (principal === undefined) throw new Error('snapshot principal was not resolved')
  const profile = await ctx.enterpriseDirectory.createAssistantProfile({
    displayName: 'Corporate Assistant',
    agentPreset: 'standard',
    modelPolicyId: modelPolicyId('corporate-default'),
  })
  const assistant = await ctx.enterpriseDirectory.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
  const catalogId = enterpriseExtensionCatalogId('research-skill')
  const first = await ctx.employeeExtensionMarket.install(principal, {
    employeeAssistantId: assistant.id,
    kind: 'skill',
    catalogId,
  })
  const firstAgent = createScope(ctx, { agent: 'first' })
  await ctx.employeeExtensionMarket.mountRevision(firstAgent.ctx, first.id, 'standard')
  const skillName = first.installations[0]?.kind === 'skill' ? first.installations[0].skillName : undefined
  if (skillName === undefined) throw new Error('snapshot did not install a Skill')
  const firstDefinition = await ctx.skills.get(skillName, { scope: scopeOf(firstAgent.ctx) })
  await firstAgent.dispose()

  version = '2.0.0'
  body = '# Research Skill v2\n\nUse approved internal research sources and cite every result.'
  const second = await ctx.employeeExtensionMarket.install(principal, {
    employeeAssistantId: assistant.id,
    kind: 'skill',
    catalogId,
  })
  const currentAgent = createScope(ctx, { agent: 'current' })
  const resumedAgent = createScope(ctx, { agent: 'resumed' })
  await ctx.employeeExtensionMarket.mountRevision(currentAgent.ctx, second.id, 'standard')
  await ctx.employeeExtensionMarket.mountRevision(resumedAgent.ctx, first.id, 'standard')
  const currentDefinition = await ctx.skills.get(skillName, { scope: scopeOf(currentAgent.ctx) })
  const resumedDefinition = await ctx.skills.get(skillName, { scope: scopeOf(resumedAgent.ctx) })

  expect({
    first: firstDefinition === undefined ? undefined : {
      name: firstDefinition.name,
      provider: firstDefinition.provider,
      content: firstDefinition.content,
    },
    current: currentDefinition === undefined ? undefined : {
      name: currentDefinition.name,
      provider: currentDefinition.provider,
      content: currentDefinition.content,
    },
    resumed: resumedDefinition === undefined ? undefined : {
      name: resumedDefinition.name,
      provider: resumedDefinition.provider,
      content: resumedDefinition.content,
    },
    ownership: {
      currentRevisionAdvanced: second.parentRevisionId === first.id,
      installIdentityStable: second.installations[0]?.id === first.installations[0]?.id,
      globalSkillCount: (await ctx.skills.list()).length,
    },
  }).toMatchInlineSnapshot(`
    {
      "current": {
        "content": "# Research Skill v2

    Use approved internal research sources and cite every result.",
        "name": "market-0040269e228b",
        "provider": "employee-extension-market",
      },
      "first": {
        "content": "# Research Skill v1

    Use only approved internal research sources.",
        "name": "market-0040269e228b",
        "provider": "employee-extension-market",
      },
      "ownership": {
        "currentRevisionAdvanced": true,
        "globalSkillCount": 0,
        "installIdentityStable": true,
      },
      "resumed": {
        "content": "# Research Skill v1

    Use only approved internal research sources.",
        "name": "market-0040269e228b",
        "provider": "employee-extension-market",
      },
    }
  `)
})
