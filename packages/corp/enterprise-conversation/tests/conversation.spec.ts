import { afterEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import AgentRegistry, { Inbox, type Agent, type AgentFactory, type AgentHandle } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SESSION_FORMAT_VERSION, type SessionEvent, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type { SessionInspection, SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import {
  enterpriseChannelId,
  enterpriseIdentitySubject,
  modelPolicyId,
  type EnterprisePrincipal,
} from '@deepseek-ai/dsh-enterprise-identity'
import SqliteEnterpriseDirectory from '@deepseek-ai/dsh-enterprise-directory-sqlite'
import EnterpriseConversationService from '@deepseek-ai/dsh-enterprise-conversation'

class TestPersistence extends SessionPersistence {
  override readonly supportsRawArtifacts = false
  readonly headers: SessionHeader[] = []

  override locate(): undefined { return undefined }
  override create(): Promise<void> { return Promise.resolve() }
  override append(): Promise<void> { return Promise.resolve() }
  override load(): Promise<SessionInspection> { return Promise.reject(new Error('not used by the fake factory')) }
  override inspect(): Promise<SessionInspection> { return Promise.reject(new Error('not used by the fake factory')) }
  override readFrom(): Promise<{ meta: SessionHeader; events: SessionEvent[] }> { return Promise.reject(new Error('not used by the fake factory')) }
  override list(): Promise<SessionHeader[]> { return Promise.resolve([...this.headers]) }
  override listSnapshots(): Promise<SessionPersistenceSnapshot[]> { return Promise.resolve([]) }
}

class TestPresets extends Service {
  readonly mounted: string[] = []
  readonly broken = new Set<string>()

  constructor(ctx: Context) {
    super(ctx, 'agentPresets')
  }

  mount(_agentCtx: Context, id?: string): Promise<{ id: string }> {
    const selected = id ?? 'standard'
    if (this.broken.has(selected)) return Promise.reject(new Error(`preset "${selected}" is broken`))
    this.mounted.push(selected)
    return Promise.resolve({ id: selected })
  }
}

interface TestRuntime {
  readonly headers: Map<SessionId, SessionHeader>
  readonly messages: Map<SessionId, UserMessage[]>
  readonly handles: Map<SessionId, AgentHandle>
  readonly cancels: SessionId[]
}

function agentFor(ctx: Context, header: SessionHeader, runtime: TestRuntime): Agent {
  const session = Session.create(header.id, undefined, header)
  return {
    id: header.id,
    options: {},
    session,
    inbox: new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} }),
    status: 'idle',
    ctx,
    cancel: () => { runtime.cancels.push(header.id) },
    whenIdle: () => Promise.resolve(),
    runMaintenance: task => task(new AbortController().signal),
    send: (message) => { runtime.messages.get(header.id)?.push(message) },
    followup: (message) => { runtime.messages.get(header.id)?.push(message) },
    steer: (message) => { runtime.messages.get(header.id)?.push(message) },
    inject: (message) => { runtime.messages.get(header.id)?.push(message) },
  }
}

function factory(runtime: TestRuntime): AgentFactory {
  async function publish(ownerCtx: Context, header: SessionHeader, setup: Parameters<AgentFactory['createAgent']>[1]['setup']): Promise<AgentHandle> {
    const agentCtx = new Context()
    const agent = agentFor(agentCtx, header, runtime)
    Object.defineProperty(agentCtx, 'agent', { value: agent })
    const commit = await setup?.(agentCtx)
    commit?.commit()
    const unregister = ownerCtx.agents.register(agent)
    let disposed = false
    const handle: AgentHandle = {
      agent,
      dispose: () => {
        if (!disposed) {
          disposed = true
          unregister()
          runtime.handles.delete(header.id)
        }
        return Promise.resolve()
      },
    }
    runtime.handles.set(header.id, handle)
    return handle
  }

  return {
    async createAgent(ownerCtx, options) {
      const header: SessionHeader = Object.freeze({
        version: SESSION_FORMAT_VERSION,
        id: options.sessionId,
        createdAt: Date.now(),
        ...(options.meta?.cwd === undefined ? {} : { cwd: options.meta.cwd }),
        ...(options.meta?.agentPreset === undefined ? {} : { agentPreset: options.meta.agentPreset }),
      })
      runtime.headers.set(options.sessionId, header)
      runtime.messages.set(options.sessionId, [])
      return await publish(ownerCtx, header, options.setup)
    },
    async resume(ownerCtx, options) {
      const header = runtime.headers.get(options.resumeSessionId)
      if (header === undefined) throw new Error(`missing test Session "${options.resumeSessionId}"`)
      return await publish(ownerCtx, header, options.setup)
    },
  }
}

const fibers: Array<{ dispose(): Promise<void> }> = []

async function install(ctx: Context, plugin: Parameters<Context['plugin']>[0], config?: unknown): Promise<void> {
  const fiber = ctx.plugin(plugin, config)
  fibers.push(fiber)
  await fiber
}

async function setup() {
  const ctx = new Context()
  await install(ctx, TestPersistence)
  await install(ctx, AgentRegistry)
  await install(ctx, TestPresets)
  await install(ctx, SqliteEnterpriseDirectory, { path: ':memory:', tenantRoot: '/data/dsh/tenants' })
  const runtime: TestRuntime = { headers: new Map(), messages: new Map(), handles: new Map(), cancels: [] }
  await install(ctx, Object.assign((inner: Context) => {
    inner.agents.setFactory(factory(runtime))
  }, { inject: ['agents'] }))
  await install(ctx, EnterpriseConversationService)
  const employee = await ctx.enterpriseDirectory.createEmployee()
  const subject = enterpriseIdentitySubject('corp-oidc', `subject-${employee.id}`)
  await ctx.enterpriseDirectory.bindIdentity({ employeeId: employee.id, subject })
  const principal = await ctx.enterpriseDirectory.resolvePrincipal(subject)
  if (principal === undefined) throw new Error('test principal was not resolved')
  const profile = await ctx.enterpriseDirectory.createAssistantProfile({
    displayName: 'Corporate Assistant',
    agentPreset: 'standard',
    modelPolicyId: modelPolicyId('default'),
  })
  const assistant = await ctx.enterpriseDirectory.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
  return { ctx, runtime, principal, assistant }
}

async function secondPrincipal(ctx: Context): Promise<EnterprisePrincipal> {
  const employee = await ctx.enterpriseDirectory.createEmployee()
  const subject = enterpriseIdentitySubject('corp-oidc', `subject-${employee.id}`)
  await ctx.enterpriseDirectory.bindIdentity({ employeeId: employee.id, subject })
  const principal = await ctx.enterpriseDirectory.resolvePrincipal(subject)
  if (principal === undefined) throw new Error('second test principal was not resolved')
  return principal
}

afterEach(async () => {
  for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
})

describe('enterprise conversation service', () => {
  it('commits ownership with Agent publication and authorizes prompt and cancel', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const conversation = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    expect(conversation.ownership).toMatchObject({
      employeeId: principal.employeeId,
      workspace: assistant.workspace,
      agentPreset: 'standard',
      channelId: 'web',
    })

    const accepted = await ctx.enterpriseConversations.prompt(principal, conversation.sessionId, 'hello')
    expect(runtime.messages.get(conversation.sessionId)).toEqual([
      expect.objectContaining({ id: accepted.messageId, role: 'user', content: [{ type: 'text', text: 'hello' }] }),
    ])
    await expect(ctx.enterpriseConversations.cancel(principal, conversation.sessionId)).resolves.toBe(true)
    expect(runtime.cancels).toEqual([conversation.sessionId])
  })

  it('rejects cross-employee assignment and Session access before driving an Agent', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const other = await secondPrincipal(ctx)
    await expect(ctx.enterpriseConversations.create(other, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })).rejects.toMatchObject({ code: 'ownership-mismatch' })
    expect(runtime.headers.size).toBe(0)

    const conversation = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('wecom'),
    })
    await expect(ctx.enterpriseConversations.prompt(other, conversation.sessionId, 'steal')).rejects.toMatchObject({ code: 'ownership-mismatch' })
    expect(runtime.messages.get(conversation.sessionId)).toEqual([])
  })

  it('rolls back ownership when unpublished preset composition fails', async () => {
    const { ctx, principal } = await setup()
    const brokenProfile = await ctx.enterpriseDirectory.createAssistantProfile({
      displayName: 'Broken Assistant',
      agentPreset: 'broken',
      modelPolicyId: modelPolicyId('default'),
    })
    const broken = await ctx.enterpriseDirectory.assignEmployeeAssistant({ employeeId: principal.employeeId, profileId: brokenProfile.id })
    ;(ctx.agentPresets as unknown as TestPresets).broken.add('broken')

    await expect(ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: broken.id,
      channelId: enterpriseChannelId('web'),
    })).rejects.toThrow(/preset "broken" is broken/)
    await expect(ctx.enterpriseConversations.list(principal)).resolves.toEqual([])
  })

  it('refuses cold resume when persisted Session metadata disagrees with ownership', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const conversation = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    await runtime.handles.get(conversation.sessionId)?.dispose()
    const header = runtime.headers.get(conversation.sessionId)
    if (header === undefined) throw new Error('test header missing')
    runtime.headers.set(conversation.sessionId, { ...header, cwd: '/data/dsh/tenants/other/workspace' })

    await expect(ctx.enterpriseConversations.resume(principal, conversation.sessionId)).rejects.toMatchObject({ code: 'ownership-mismatch' })
  })
})
