import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Context, Service } from '@deepseek-ai/cordis'
import AgentRegistry, { emitAgentEvent, Inbox, type Agent, type AgentFactory, type AgentHandle } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, freezeMessage, MessageId, type UserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SESSION_FORMAT_VERSION, SessionId, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type { SessionInspection, SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import {
  enterpriseChannelAccountId,
  enterpriseChannelConversationId,
  enterpriseChannelId,
  employeeExtensionInstallId,
  enterpriseExtensionCatalogId,
  enterpriseIdentitySubject,
  employeeAssistantId,
  modelPolicyId,
  type EnterprisePrincipal,
} from '@deepseek-ai/dsh-enterprise-identity'
import SqliteEnterpriseDirectory from '@deepseek-ai/dsh-enterprise-directory-sqlite'
import EnterpriseConversationService from '@deepseek-ai/dsh-enterprise-conversation'
import EnterpriseModelPolicies from '@deepseek-ai/dsh-enterprise-model-policy'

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

class TestExtensionMarket extends Service {
  static inject = ['agentPresets']
  readonly mounted: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'employeeExtensionMarket')
  }

  async mountRevision(agentCtx: Context, revisionId: string, agentPreset: string): Promise<void> {
    this.mounted.push(revisionId)
    await (this.ctx.agentPresets as unknown as TestPresets).mount(agentCtx, agentPreset)
  }
}

interface TestRuntime {
  readonly headers: Map<SessionId, SessionHeader>
  readonly messages: Map<SessionId, UserMessage[]>
  readonly handles: Map<SessionId, AgentHandle>
  readonly cancels: SessionId[]
  readonly agentOptions: Map<SessionId, { readonly provider?: string; readonly model?: string }>
  completeTurns: boolean
  completedTurns: number
  omitSetupAgent: boolean
  skipCommit: boolean
}

function agentFor(ctx: Context, header: SessionHeader, runtime: TestRuntime): Agent {
  const session = Session.create(header.id, undefined, header)
  const publish = (event: SessionEvent): void => {
    ctx.emit('session/event', session, event)
  }
  const followup = (message: UserMessage): void => {
    runtime.messages.get(header.id)?.push(message)
    if (!runtime.completeTurns) return
    runtime.completedTurns += 1
    const turn = runtime.completedTurns
    const step = 1
    publish(session.append('turn/start', { turn }))
    publish(session.append('step/start', { turn, step }))
    publish(session.append('user/message', message, { surfaceOp: 'append' }))
    const answer = createAssistantMessage({
      content: [{ type: 'text', text: `answer:${message.content[0]?.type === 'text' ? message.content[0].text : ''}` }],
      source: { provider: 'test', model: 'test-model' },
    })
    publish(session.append('assistant/message', { turn, step, message: answer }, { surfaceOp: 'append', sourceEventSeqs: [] }))
    publish(session.append('step/end', { turn, step }))
    publish(session.append('turn/end', { turn, reason: { kind: 'completed' } }))
  }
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
    followup,
    steer: (message) => { runtime.messages.get(header.id)?.push(message) },
    inject: (message) => { runtime.messages.get(header.id)?.push(message) },
  }
}

function factory(runtime: TestRuntime): AgentFactory {
  async function publish(ownerCtx: Context, header: SessionHeader, setup: Parameters<AgentFactory['createAgent']>[1]['setup']): Promise<AgentHandle> {
    const agentCtx = new Context()
    const agent = agentFor(agentCtx, header, runtime)
    if (!runtime.omitSetupAgent) Object.defineProperty(agentCtx, 'agent', { value: agent })
    const commit = await setup?.(agentCtx)
    if (!runtime.skipCommit) commit?.commit()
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
      runtime.agentOptions.set(options.sessionId, options.agentOptions ?? {})
      runtime.messages.set(options.sessionId, [])
      return await publish(ownerCtx, header, options.setup)
    },
    async resume(ownerCtx, options) {
      const header = runtime.headers.get(options.resumeSessionId)
      if (header === undefined) throw new Error(`missing test Session "${options.resumeSessionId}"`)
      runtime.agentOptions.set(options.resumeSessionId, options.agentOptions ?? {})
      return await publish(ownerCtx, header, options.setup)
    },
  }
}

const fibers: Array<{ dispose(): Promise<void> }> = []
const roots: string[] = []

async function install(ctx: Context, plugin: Parameters<Context['plugin']>[0], config?: unknown): Promise<void> {
  const fiber = ctx.plugin(plugin, config)
  fibers.push(fiber)
  await fiber
}

async function setup(options: { readonly extensionMarket?: boolean } = {}) {
  const ctx = new Context()
  const root = mkdtempSync(join(tmpdir(), 'dsh-enterprise-conversation-'))
  roots.push(root)
  await install(ctx, TestPersistence)
  await install(ctx, AgentRegistry)
  await install(ctx, TestPresets)
  if (options.extensionMarket !== false) await install(ctx, TestExtensionMarket)
  await install(ctx, SqliteEnterpriseDirectory, { path: ':memory:', tenantRoot: join(root, 'tenants') })
  await install(ctx, EnterpriseModelPolicies, {
    policies: [{ id: 'default', provider: 'corp-gateway', model: 'corp-assistant', reasoningEffort: 'high' }],
  })
  const runtime: TestRuntime = {
    headers: new Map(),
    messages: new Map(),
    handles: new Map(),
    cancels: [],
    agentOptions: new Map(),
    completeTurns: false,
    completedTurns: 0,
    omitSetupAgent: false,
    skipCommit: false,
  }
  await install(ctx, Object.assign((inner: Context) => {
    inner.agents.setFactory(factory(runtime))
  }, { inject: ['agents'] }))
  ;(ctx.sessionPersistence as TestPersistence).headers.push(Object.freeze({
    version: SESSION_FORMAT_VERSION,
    id: SessionId('persisted-header'),
    createdAt: 1,
  }))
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
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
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
    expect(runtime.agentOptions.get(conversation.sessionId)).toEqual({ provider: 'corp-gateway', model: 'corp-assistant' })

    const accepted = await ctx.enterpriseConversations.prompt(principal, conversation.sessionId, 'hello')
    expect(runtime.messages.get(conversation.sessionId)).toEqual([
      expect.objectContaining({ id: accepted.messageId, role: 'user', content: [{ type: 'text', text: 'hello' }] }),
    ])
    await expect(ctx.enterpriseConversations.cancel(principal, conversation.sessionId)).resolves.toBe(true)
    expect(runtime.cancels).toEqual([conversation.sessionId])
  })

  it('pins each Session to the assistant extension revision selected at creation', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const firstRevision = await ctx.enterpriseDirectory.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{
        id: employeeExtensionInstallId('11111111-1111-4111-8111-111111111111'),
        kind: 'skill',
        catalogId: enterpriseExtensionCatalogId('writing'),
        name: 'Writing',
        version: '1',
        description: 'Writing instructions',
        skillName: 'market-writing',
        body: 'First revision.',
      }],
    })
    const first = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    expect(first.ownership.extensionRevisionId).toBe(firstRevision.id)

    const secondRevision = await ctx.enterpriseDirectory.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      expectedCurrentRevisionId: firstRevision.id,
      installations: [{
        id: employeeExtensionInstallId('11111111-1111-4111-8111-111111111111'),
        kind: 'skill',
        catalogId: enterpriseExtensionCatalogId('writing'),
        name: 'Writing',
        version: '2',
        description: 'Writing instructions',
        skillName: 'market-writing',
        body: 'Second revision.',
      }],
    })
    const second = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    expect(second.ownership.extensionRevisionId).toBe(secondRevision.id)

    await runtime.handles.get(first.sessionId)?.dispose()
    await ctx.enterpriseConversations.resume(principal, first.sessionId)
    const market = ctx.get('employeeExtensionMarket') as unknown as TestExtensionMarket
    expect(market.mounted).toEqual([firstRevision.id, secondRevision.id, firstRevision.id])
  })

  it('refuses to create a revision-pinned Session without the extension runtime', async () => {
    const { ctx, principal, assistant } = await setup({ extensionMarket: false })
    await ctx.enterpriseDirectory.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{
        id: employeeExtensionInstallId('66666666-6666-4666-8666-666666666666'),
        kind: 'skill',
        catalogId: enterpriseExtensionCatalogId('missing-runtime'),
        name: 'Missing Runtime',
        version: '1',
        description: 'Requires the market runtime',
        skillName: 'market-missing-runtime',
        body: 'Unavailable.',
      }],
    })
    const creation = ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    await expect(creation).rejects.toMatchObject({ code: 'invalid-state' })
    await expect(creation).rejects.toThrow('requires the employee extension market runtime')
  })

  it('honors a browser-preallocated Session id and makes a completed retry idempotent', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const sessionId = SessionId('55555555-5555-4555-8555-555555555555')
    const input = {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
      sessionId,
    }
    const first = await ctx.enterpriseConversations.create(principal, input)
    const retried = await ctx.enterpriseConversations.create(principal, input)
    expect(first.sessionId).toBe(sessionId)
    expect(retried).toEqual(first)
    expect(runtime.headers.size).toBe(1)
    await expect(ctx.enterpriseConversations.create(principal, {
      ...input,
      channelId: enterpriseChannelId('wecom'),
    })).rejects.toMatchObject({ code: 'conflict' })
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

  it('rolls back ownership when the administrator model policy is unavailable', async () => {
    const { ctx, runtime, principal } = await setup()
    const unknownProfile = await ctx.enterpriseDirectory.createAssistantProfile({
      displayName: 'Unknown Model Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('not-configured'),
    })
    const assignment = await ctx.enterpriseDirectory.assignEmployeeAssistant({
      employeeId: principal.employeeId,
      profileId: unknownProfile.id,
    })

    await expect(ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assignment.id,
      channelId: enterpriseChannelId('web'),
    })).rejects.toThrow(/model policy "not-configured" is not configured/)
    expect(runtime.headers.size).toBe(0)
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

  it('reuses one channel conversation and completes an exact turn only once', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    runtime.completeTurns = true
    const input = {
      assistantProfileId: assistant.profileId,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    }
    const firstOperation = ctx.enterpriseConversations.resolveChannelConversation(principal, input)
    const duplicateOperation = ctx.enterpriseConversations.resolveChannelConversation(principal, input)
    expect(duplicateOperation).toBe(firstOperation)
    const firstConversation = await firstOperation
    const secondConversation = await ctx.enterpriseConversations.resolveChannelConversation(principal, input)
    expect(secondConversation.sessionId).toBe(firstConversation.sessionId)

    const turnInput = { userMessageId: MessageId('wecom-message-a'), text: 'hello' }
    const first = ctx.enterpriseConversations.runTurn(principal, firstConversation.sessionId, turnInput)
    const duplicate = ctx.enterpriseConversations.runTurn(principal, firstConversation.sessionId, turnInput)
    expect(duplicate).toBe(first)
    await expect(first).resolves.toMatchObject({
      sessionId: firstConversation.sessionId,
      userMessageId: 'wecom-message-a',
      reason: { kind: 'completed' },
      replyText: 'answer:hello',
    })
    await expect(ctx.enterpriseConversations.runTurn(principal, firstConversation.sessionId, turnInput))
      .resolves.toMatchObject({ replyText: 'answer:hello' })
    expect(runtime.completedTurns).toBe(1)
    expect(runtime.messages.get(firstConversation.sessionId)).toHaveLength(1)
  })

  it('re-admits an exact pending durable message after resume without changing its identity', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const conversation = await ctx.enterpriseConversations.resolveChannelConversation(principal, {
      assistantProfileId: assistant.profileId,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    })
    const agent = runtime.handles.get(conversation.sessionId)?.agent
    if (agent === undefined) throw new Error('test Agent is missing')
    const userMessageId = MessageId('recovered-message')
    agent.inbox.append('next-turn', freezeMessage({
      id: userMessageId,
      role: 'user',
      content: [{ type: 'text', text: 'recover me' }],
      source: { kind: 'user' },
    }))
    runtime.completeTurns = true

    await expect(ctx.enterpriseConversations.runTurn(principal, conversation.sessionId, {
      userMessageId,
      text: 'recover me',
    })).resolves.toMatchObject({ userMessageId, replyText: 'answer:recover me' })
    expect(runtime.completedTurns).toBe(1)
    expect(runtime.messages.get(conversation.sessionId)?.map(message => message.id)).toEqual([userMessageId])
  })

  it('rejects missing assignments, unknown Sessions, and empty input before Agent work', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    await expect(ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: employeeAssistantId('00000000-0000-4000-8000-000000000001'),
      channelId: enterpriseChannelId('web'),
    })).rejects.toMatchObject({ code: 'not-found' })
    await expect(ctx.enterpriseConversations.resume(principal, SessionId('unknown-session')))
      .rejects.toMatchObject({ code: 'not-found' })

    const conversation = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    await expect(ctx.enterpriseConversations.prompt(principal, conversation.sessionId, '')).rejects.toThrow(/must not be empty/)
    expect(() => ctx.enterpriseConversations.runTurn(principal, conversation.sessionId, {
      userMessageId: MessageId('empty-turn'),
      text: '',
    })).toThrow(/must not be empty/)
    expect(runtime.messages.get(conversation.sessionId)).toEqual([])
  })

  it('resumes valid cold Sessions and reports an absent live Agent to cancel', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const conversation = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    await runtime.handles.get(conversation.sessionId)?.dispose()
    await expect(ctx.enterpriseConversations.cancel(principal, conversation.sessionId)).resolves.toBe(false)
    await expect(ctx.enterpriseConversations.resume(principal, conversation.sessionId)).resolves.toEqual(conversation)
    expect(runtime.handles.has(conversation.sessionId)).toBe(true)
  })

  it('fails closed when Agent publication does not commit directory ownership', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    runtime.skipCommit = true
    await expect(ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })).rejects.toMatchObject({ code: 'invalid-state' })
    expect(runtime.handles.size).toBe(0)
    await expect(ctx.enterpriseConversations.list(principal)).resolves.toEqual([])

    await expect(ctx.enterpriseConversations.resolveChannelConversation(principal, {
      assistantProfileId: assistant.profileId,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    })).rejects.toMatchObject({ code: 'invalid-state' })
    expect(runtime.handles.size).toBe(0)
    await expect(ctx.enterpriseConversations.list(principal)).resolves.toEqual([])
  })

  it('rejects unassigned and disabled assistants during channel resolution', async () => {
    const { ctx, principal, assistant } = await setup()
    const unassigned = await ctx.enterpriseDirectory.createAssistantProfile({
      displayName: 'Unassigned',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default'),
    })
    await expect(ctx.enterpriseConversations.resolveChannelConversation(principal, {
      assistantProfileId: unassigned.id,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    })).rejects.toMatchObject({ code: 'not-found' })

    const db = (ctx.enterpriseDirectory as unknown as { db: DatabaseSync }).db
    db.prepare("UPDATE employee_assistants SET status = 'disabled' WHERE id = ?").run(assistant.id)
    await expect(ctx.enterpriseConversations.resolveChannelConversation(principal, {
      assistantProfileId: assistant.profileId,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-b'),
    })).rejects.toMatchObject({ code: 'disabled' })
  })

  it('rolls back a channel reservation when preset mounting fails', async () => {
    const { ctx, principal, assistant } = await setup()
    ;(ctx.agentPresets as unknown as TestPresets).broken.add('standard')
    await expect(ctx.enterpriseConversations.resolveChannelConversation(principal, {
      assistantProfileId: assistant.profileId,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    })).rejects.toThrow(/preset "standard" is broken/)
    await expect(ctx.enterpriseConversations.list(principal)).resolves.toEqual([])
  })

  it('rechecks authoritative Session composition for an existing channel binding', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const input = {
      assistantProfileId: assistant.profileId,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    }
    const conversation = await ctx.enterpriseConversations.resolveChannelConversation(principal, input)
    await runtime.handles.get(conversation.sessionId)?.dispose()
    const db = (ctx.enterpriseDirectory as unknown as { db: DatabaseSync }).db
    db.prepare("UPDATE session_ownership SET channel_id = 'web' WHERE session_id = ?").run(conversation.sessionId)
    await expect(ctx.enterpriseConversations.resolveChannelConversation(principal, input))
      .rejects.toMatchObject({ code: 'ownership-mismatch' })
  })

  it('settles a claimed asynchronous turn from scoped Agent and Session events', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const first = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('wecom'),
    })
    const second = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    const agent = runtime.handles.get(first.sessionId)?.agent
    const other = runtime.handles.get(second.sessionId)?.agent
    if (agent === undefined || other === undefined) throw new Error('test Agents are missing')
    const input = { userMessageId: MessageId('async-message'), text: 'wait for events' }
    const result = ctx.enterpriseConversations.runTurn(principal, first.sessionId, input)
    await expect.poll(() => runtime.messages.get(first.sessionId)?.length).toBe(1)
    const message = runtime.messages.get(first.sessionId)?.[0]
    if (message === undefined) throw new Error('test message is missing')

    ctx.emit('session/event', other.session, other.session.append('step/start', { turn: 1, step: 1 }))
    ctx.emit('session/event', agent.session, agent.session.append('step/start', { turn: 7, step: 1 }))
    emitAgentEvent(ctx, other, 'agent/inbox/claimed', { message, turn: 7 })
    emitAgentEvent(ctx, agent, 'agent/inbox/claimed', {
      message: freezeMessage({ ...message, id: MessageId('different-message') }),
      turn: 7,
    })
    emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message, turn: 7 })
    const answer = createAssistantMessage({
      content: [{ type: 'reasoning', text: 'not user-visible' }],
      source: { provider: 'test', model: 'test-model' },
    })
    ctx.emit('session/event', agent.session, agent.session.append('assistant/message', {
      turn: 7,
      step: 1,
      message: answer,
    }, { surfaceOp: 'append', sourceEventSeqs: [] }))
    ctx.emit('session/event', agent.session, agent.session.append('turn/end', { turn: 7, reason: { kind: 'completed' } }))
    await expect(result).resolves.toMatchObject({
      userMessageId: input.userMessageId,
      assistantMessage: answer,
      reason: { kind: 'completed' },
    })
    expect((await result).replyText).toBeUndefined()
  })

  it('removes turn listeners when cancellation aborts a wait', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const conversation = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('wecom'),
    })
    const firstController = new AbortController()
    const first = ctx.enterpriseConversations.runTurn(principal, conversation.sessionId, {
      userMessageId: MessageId('aborted-error'),
      text: 'wait',
      signal: firstController.signal,
    })
    await expect.poll(() => runtime.messages.get(conversation.sessionId)?.length).toBe(1)
    firstController.abort(new Error('stop waiting'))
    await expect(first).rejects.toThrow('stop waiting')

    const secondController = new AbortController()
    const second = ctx.enterpriseConversations.runTurn(principal, conversation.sessionId, {
      userMessageId: MessageId('aborted-value'),
      text: 'wait again',
      signal: secondController.signal,
    })
    await expect.poll(() => runtime.messages.get(conversation.sessionId)?.length).toBe(2)
    secondController.abort('stop')
    await expect(second).rejects.toThrow('enterprise turn wait aborted')
  })

  it('recovers a later completed turn that has no assistant reply', async () => {
    const { ctx, runtime, principal, assistant } = await setup()
    const conversation = await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('wecom'),
    })
    const agent = runtime.handles.get(conversation.sessionId)?.agent
    if (agent === undefined) throw new Error('test Agent is missing')
    const earlier = freezeMessage({
      id: MessageId('earlier-message'),
      role: 'user',
      content: [{ type: 'text', text: 'earlier' }],
      source: { kind: 'user' },
    })
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('user/message', earlier, { surfaceOp: 'append' })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const target = freezeMessage({
      id: MessageId('no-assistant-message'),
      role: 'user',
      content: [{ type: 'text', text: 'target' }],
      source: { kind: 'user' },
    })
    agent.session.append('turn/start', { turn: 2 })
    agent.session.append('user/message', target, { surfaceOp: 'append' })
    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

    await expect(ctx.enterpriseConversations.runTurn(principal, conversation.sessionId, {
      userMessageId: target.id,
      text: 'target',
    })).resolves.toEqual({
      sessionId: conversation.sessionId,
      userMessageId: target.id,
      reason: { kind: 'completed' },
    })
  })

  it('refuses operations after the service begins disposal', async () => {
    const { ctx, principal, assistant } = await setup()
    await ctx.enterpriseConversations.create(principal, {
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    const service = ctx.enterpriseConversations
    const serviceFiber = fibers.pop()
    if (serviceFiber === undefined) throw new Error('service fiber is missing')
    await serviceFiber.dispose()
    expect(() => service.list(principal)).toThrow(/service is closing/)
  })
})
