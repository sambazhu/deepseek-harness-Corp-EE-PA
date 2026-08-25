/**
 * Authorized employee conversation service over Agents and Sessions.
 * @module @deepseek-ai/dsh-enterprise-conversation
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type AgentHandle, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type AgentPresets from '@deepseek-ai/dsh-agent-presets'
import { createUserMessage, freezeMessage } from '@deepseek-ai/dsh-llm'
import type { AssistantMessage, MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session, TurnEndReason } from '@deepseek-ai/dsh-session'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-enterprise-model-policy'
import type {} from '@deepseek-ai/dsh-employee-extension-market'
import type {
  AssistantProfileId,
  EmployeeAssistantId,
  EnterpriseChannelAccountId,
  EnterpriseChannelConversationId,
  EnterpriseChannelId,
  EnterprisePrincipal,
} from '@deepseek-ai/dsh-enterprise-identity'
import { EnterpriseDirectoryError } from '@deepseek-ai/dsh-enterprise-directory'
import type { ChannelConversationResolution, SessionOwnershipRecord } from '@deepseek-ai/dsh-enterprise-directory'

/** Request to create a new channel-local employee conversation. */
export interface CreateEnterpriseConversationInput {
  /** Employee assistant selected by the trusted channel flow. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Channel creating the distinct conversation. */
  readonly channelId: EnterpriseChannelId
  /** Caller-preallocated Session identity used for idempotent browser retries. */
  readonly sessionId?: SessionId
}

/** Accepted conversation identity and immutable ownership snapshot. */
export interface EnterpriseConversation {
  /** Harness Session identity used by subsequent operations. */
  readonly sessionId: SessionId
  /** Durable corporate ownership record. */
  readonly ownership: SessionOwnershipRecord
}

/** Accepted user message identity. */
export interface EnterprisePromptAcceptance {
  /** Session receiving the message. */
  readonly sessionId: SessionId
  /** Fresh durable message identity. */
  readonly messageId: MessageId
}

/** Trusted channel request for one stable external conversation. */
export interface ResolveEnterpriseChannelConversationInput {
  /** Administrator profile assigned to the configured channel account. */
  readonly assistantProfileId: AssistantProfileId
  /** Channel adapter resolving the conversation. */
  readonly channelId: EnterpriseChannelId
  /** Configured external account receiving messages. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider-local private conversation identity. */
  readonly channelConversationId: EnterpriseChannelConversationId
}

/** Exact identified prompt whose whole turn must settle. */
export interface RunEnterpriseTurnInput {
  /** Stable identity reserved in the inbound receipt before Agent admission. */
  readonly userMessageId: MessageId
  /** Non-empty channel text delivered to the model verbatim. */
  readonly text: string
  /** Cancellation for waiting and admission; an aborted wait leaves durable work recoverable. */
  readonly signal?: AbortSignal
}

/** Durable whole-turn result selected by the exact user-message identity. */
export interface EnterpriseTurnResult {
  /** Session that owns the completed turn. */
  readonly sessionId: SessionId
  /** Stable input identity that selected the turn. */
  readonly userMessageId: MessageId
  /** Durable reason closing the selected turn. */
  readonly reason: TurnEndReason
  /** Last model-produced message in the selected turn, when one exists. */
  readonly assistantMessage?: AssistantMessage
  /** Text blocks from the selected assistant message, joined in block order. */
  readonly replyText?: string
}

function turnForMessage(session: Session, messageId: MessageId): number | undefined {
  let openTurn: number | undefined
  for (const event of session.events) {
    if (event.type === 'turn/start') {
      openTurn = event.data.turn
    } else if (event.type === 'user/message' && event.data.id === messageId) {
      return openTurn
    } else if (event.type === 'turn/end' && event.data.turn === openTurn) {
      openTurn = undefined
    }
  }
  return undefined
}

function assistantText(message: AssistantMessage | undefined): string | undefined {
  if (message === undefined) return undefined
  const text = message.content
    .filter((block): block is Extract<(typeof message.content)[number], { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  return text.length === 0 ? undefined : text
}

function turnResult(session: Session, messageId: MessageId, claimedTurn?: number): EnterpriseTurnResult | undefined {
  const turn = turnForMessage(session, messageId) ?? claimedTurn
  if (turn === undefined) return undefined
  let assistantMessage: AssistantMessage | undefined
  for (const event of session.events) {
    if (event.type === 'assistant/message' && event.data.turn === turn) {
      assistantMessage = event.data.message
    } else if (event.type === 'turn/end' && event.data.turn === turn) {
      const replyText = assistantText(assistantMessage)
      return Object.freeze({
        sessionId: session.id,
        userMessageId: messageId,
        reason: event.data.reason,
        ...(assistantMessage === undefined ? {} : { assistantMessage }),
        ...(replyText === undefined ? {} : { replyText }),
      })
    }
  }
  return undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterpriseConversations: EnterpriseConversationService
    agentPresets: AgentPresets
    sessionPersistence: SessionPersistence
  }
}

/**
 * The sole corporate Consumer of Agent creation, resume, prompt, cancellation,
 * and employee Session listing. Every public operation accepts a principal
 * produced by trusted identity resolution and rechecks durable ownership.
 */
export class EnterpriseConversationService extends Service {
  static inject = ['agentPresets', 'agents', 'enterpriseDirectory', 'enterpriseModelPolicies', 'sessionPersistence']

  private readonly handles = new Map<SessionId, AgentHandle>()
  private readonly channelResolutions = new Map<string, Promise<EnterpriseConversation>>()
  private readonly turnRuns = new Map<string, Promise<EnterpriseTurnResult>>()
  private closing = false

  constructor(ctx: Context) {
    super(ctx, 'enterpriseConversations')
    ctx.on('agent/disposed', ({ agent }) => {
      if (this.handles.get(agent.id)?.agent === agent) this.handles.delete(agent.id)
    })
  }

  async* [Service.init](): AsyncGenerator<() => Promise<void>, void, void> {
    yield async () => {
      this.closing = true
      const handles = [...this.handles.values()]
      this.handles.clear()
      await Promise.all(handles.map(async (handle) => {
        await handle.dispose()
      }))
    }
    const persisted = await this.ctx.sessionPersistence.list()
    await this.ctx.enterpriseDirectory.reconcileSessionOwnership(persisted.map(header => header.id))
  }

  private assertOpen(): void {
    if (this.closing) throw new EnterpriseDirectoryError('invalid-state', 'enterprise conversation service is closing')
  }

  private async ownershipFor(principal: EnterprisePrincipal, id: SessionId): Promise<SessionOwnershipRecord> {
    const ownership = await this.ctx.enterpriseDirectory.getSessionOwnership(id)
    if (ownership === undefined) throw new EnterpriseDirectoryError('not-found', `enterprise Session "${id}" was not found`)
    if (ownership.employeeId !== principal.employeeId) {
      throw new EnterpriseDirectoryError('ownership-mismatch', `enterprise Session "${id}" is not owned by the authenticated employee`)
    }
    return ownership
  }

  private async liveAgent(principal: EnterprisePrincipal, id: SessionId): Promise<Agent> {
    const ownership = await this.ownershipFor(principal, id)
    const live = this.ctx.agents.get(id)
    if (live !== undefined) {
      this.assertSessionComposition(live, ownership)
      return live
    }
    const selection = this.ctx.enterpriseModelPolicies.resolve(ownership.modelPolicyId)
    const handle = await this.ctx.agents.resume({
      resumeSessionId: id,
      agentOptions: { provider: selection.provider, model: selection.model },
      setup: async (agentCtx) => {
        const agent = agentCtx.agent
        /* v8 ignore next -- AgentFactory calls resume setup only after installing its unpublished Agent. */
        if (agent === undefined) throw new Error('enterprise conversation resume setup has no unpublished Agent')
        this.assertSessionComposition(agent, ownership)
        await this.composeAgent(agentCtx, ownership, selection)
      },
    })
    this.handles.set(id, handle)
    return handle.agent
  }

  private installModelSelection(agentCtx: Context, selection: ModelSelection): void {
    installModelSelection(agentCtx, { current: selection, assembled: undefined })
  }

  private async composeAgent(
    agentCtx: Context,
    ownership: Pick<SessionOwnershipRecord, 'agentPreset' | 'extensionRevisionId'>,
    selection: ModelSelection,
  ): Promise<void> {
    this.installModelSelection(agentCtx, selection)
    if (ownership.extensionRevisionId === undefined) {
      await this.ctx.agentPresets.mount(agentCtx, ownership.agentPreset)
      return
    }
    const market = this.ctx.get('employeeExtensionMarket')
    if (market === undefined) {
      throw new EnterpriseDirectoryError(
        'invalid-state',
        `Session extension revision "${ownership.extensionRevisionId}" requires the employee extension market runtime`,
      )
    }
    await market.mountRevision(agentCtx, ownership.extensionRevisionId, ownership.agentPreset)
  }

  private assertSessionComposition(agent: Agent, ownership: SessionOwnershipRecord): void {
    const header = agent.session.header
    if (header.cwd !== ownership.workspace || header.agentPreset !== ownership.agentPreset) {
      throw new EnterpriseDirectoryError('ownership-mismatch', `enterprise Session "${agent.id}" metadata disagrees with corporate ownership`)
    }
  }

  /**
   * Create and publish a new employee Session after reserving its ownership.
   * @param principal - authenticated active employee.
   * @param input - assigned assistant and source channel.
   * @returns the new Session identity and committed ownership.
   */
  async create(principal: EnterprisePrincipal, input: CreateEnterpriseConversationInput): Promise<EnterpriseConversation> {
    this.assertOpen()
    const assistant = await this.ctx.enterpriseDirectory.getEmployeeAssistant(input.employeeAssistantId)
    if (assistant === undefined) throw new EnterpriseDirectoryError('not-found', `employee assistant "${input.employeeAssistantId}" was not found`)
    if (assistant.employeeId !== principal.employeeId) {
      throw new EnterpriseDirectoryError('ownership-mismatch', 'employee assistant is not owned by the authenticated employee')
    }
    const sessionId = input.sessionId ?? SessionId(randomUUID())
    const existing = await this.ctx.enterpriseDirectory.getSessionOwnership(sessionId)
    if (existing !== undefined) {
      if (existing.employeeId !== principal.employeeId
        || existing.employeeAssistantId !== input.employeeAssistantId
        || existing.channelId !== input.channelId) {
        throw new EnterpriseDirectoryError('conflict', `enterprise Session "${sessionId}" already has different ownership`)
      }
      await this.liveAgent(principal, sessionId)
      return Object.freeze({ sessionId, ownership: existing })
    }
    const reservation = await this.ctx.enterpriseDirectory.reserveSessionOwnership({
      sessionId,
      employeeAssistantId: input.employeeAssistantId,
      channelId: input.channelId,
    })
    try {
      const selection = this.ctx.enterpriseModelPolicies.resolve(reservation.ownership.modelPolicyId)
      const handle = await this.ctx.agents.create({
        sessionId,
        agentOptions: { provider: selection.provider, model: selection.model },
        meta: {
          cwd: reservation.ownership.workspace,
          agentPreset: reservation.ownership.agentPreset,
        },
        setup: async (agentCtx) => {
          await this.composeAgent(agentCtx, reservation.ownership, selection)
          return { commit: () => { reservation.commit() } }
        },
      })
      this.handles.set(sessionId, handle)
      const ownership = await this.ctx.enterpriseDirectory.getSessionOwnership(sessionId)
      if (ownership === undefined) {
        await handle.dispose()
        throw new EnterpriseDirectoryError('invalid-state', `Session ownership "${sessionId}" did not commit during Agent publication`)
      }
      return Object.freeze({ sessionId, ownership })
    } catch (error: unknown) {
      reservation.rollback()
      throw error
    }
  }

  /**
   * Resolve or create one channel-local conversation under the authenticated
   * employee's assignment for the account-selected profile.
   * @param principal - authenticated active employee.
   * @param input - profile and exact external conversation identities.
   * @returns the active Session and ownership snapshot.
   */
  resolveChannelConversation(
    principal: EnterprisePrincipal,
    input: ResolveEnterpriseChannelConversationInput,
  ): Promise<EnterpriseConversation> {
    this.assertOpen()
    const key = JSON.stringify([input.channelId, input.channelAccountId, input.channelConversationId])
    const existing = this.channelResolutions.get(key)
    if (existing !== undefined) return existing
    const operation = this.resolveChannelConversationOnce(principal, input).finally(() => {
      /* v8 ignore else -- this exact unresolved operation owns the key until its own finally callback runs. */
      if (this.channelResolutions.get(key) === operation) this.channelResolutions.delete(key)
    })
    this.channelResolutions.set(key, operation)
    return operation
  }

  private async resolveChannelConversationOnce(
    principal: EnterprisePrincipal,
    input: ResolveEnterpriseChannelConversationInput,
  ): Promise<EnterpriseConversation> {
    const assistant = await this.ctx.enterpriseDirectory.findEmployeeAssistant(principal.employeeId, input.assistantProfileId)
    if (assistant === undefined) {
      throw new EnterpriseDirectoryError('not-found', 'authenticated employee has no assignment for the channel assistant profile')
    }
    if (assistant.status !== 'active') throw new EnterpriseDirectoryError('disabled', `employee assistant "${assistant.id}" is disabled`)
    const resolution = await this.ctx.enterpriseDirectory.reserveChannelConversation({
      sessionId: SessionId(randomUUID()),
      employeeAssistantId: assistant.id,
      channelId: input.channelId,
      channelAccountId: input.channelAccountId,
      channelConversationId: input.channelConversationId,
    })
    if (resolution.kind === 'existing') {
      /* v8 ignore next 4 -- EnterpriseDirectory returns an existing binding only after matching this requested assignment. */
      if (resolution.binding.employeeId !== principal.employeeId
        || resolution.binding.employeeAssistantId !== assistant.id) {
        throw new EnterpriseDirectoryError('ownership-mismatch', 'channel conversation is not owned by the authenticated employee assistant')
      }
      const ownership = await this.ownershipFor(principal, resolution.binding.sessionId)
      if (ownership.channelId !== input.channelId || ownership.employeeAssistantId !== assistant.id) {
        throw new EnterpriseDirectoryError('ownership-mismatch', 'channel conversation disagrees with authoritative Session ownership')
      }
      await this.liveAgent(principal, ownership.sessionId)
      return Object.freeze({ sessionId: ownership.sessionId, ownership })
    }
    return this.publishChannelReservation(resolution)
  }

  private async publishChannelReservation(resolution: Extract<ChannelConversationResolution, { kind: 'reserved' }>): Promise<EnterpriseConversation> {
    try {
      const selection = this.ctx.enterpriseModelPolicies.resolve(resolution.ownership.modelPolicyId)
      const handle = await this.ctx.agents.create({
        sessionId: resolution.binding.sessionId,
        agentOptions: { provider: selection.provider, model: selection.model },
        meta: {
          cwd: resolution.ownership.workspace,
          agentPreset: resolution.ownership.agentPreset,
        },
        setup: async (agentCtx) => {
          await this.composeAgent(agentCtx, resolution.ownership, selection)
          return { commit: () => { resolution.commit() } }
        },
      })
      this.handles.set(handle.agent.id, handle)
      const ownership = await this.ctx.enterpriseDirectory.getSessionOwnership(handle.agent.id)
      if (ownership === undefined) {
        await handle.dispose()
        throw new EnterpriseDirectoryError('invalid-state', `channel Session ownership "${handle.agent.id}" did not commit during Agent publication`)
      }
      return Object.freeze({ sessionId: handle.agent.id, ownership })
    } catch (error: unknown) {
      resolution.rollback()
      throw error
    }
  }

  /**
   * Resume an employee-owned Session when cold, or return its live identity.
   * @param principal - authenticated active employee.
   * @param id - owned Session identity.
   * @returns the Session identity and ownership snapshot.
   */
  async resume(principal: EnterprisePrincipal, id: SessionId): Promise<EnterpriseConversation> {
    this.assertOpen()
    const ownership = await this.ownershipFor(principal, id)
    await this.liveAgent(principal, id)
    return Object.freeze({ sessionId: id, ownership })
  }

  /**
   * Queue one ordinary employee message on an authorized Session.
   * @param principal - authenticated active employee.
   * @param id - owned Session identity.
   * @param text - non-empty user text from the channel adapter.
   * @returns the accepted message identity.
   */
  async prompt(principal: EnterprisePrincipal, id: SessionId, text: string): Promise<EnterprisePromptAcceptance> {
    this.assertOpen()
    if (text.length === 0) throw new TypeError('enterprise conversation prompt text must not be empty')
    const agent = await this.liveAgent(principal, id)
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    agent.followup(message)
    return Object.freeze({ sessionId: id, messageId: message.id })
  }

  /**
   * Admit or recover one exact identified follow-up and wait for its whole
   * durable turn to close. Repeated calls share one live operation and never
   * append a second user message for the same pending or committed identity.
   * @param principal - authenticated active employee.
   * @param id - owned Session identity.
   * @param input - exact user-message identity, text, and optional cancellation.
   * @returns the selected turn's durable closing reason and final assistant text.
   */
  runTurn(principal: EnterprisePrincipal, id: SessionId, input: RunEnterpriseTurnInput): Promise<EnterpriseTurnResult> {
    this.assertOpen()
    if (input.text.length === 0) throw new TypeError('enterprise conversation turn text must not be empty')
    const key = `${id}:${input.userMessageId}`
    const existing = this.turnRuns.get(key)
    if (existing !== undefined) return existing
    const operation = this.runTurnOnce(principal, id, input).finally(() => {
      /* v8 ignore else -- this exact unresolved operation owns the key until its own finally callback runs. */
      if (this.turnRuns.get(key) === operation) this.turnRuns.delete(key)
    })
    this.turnRuns.set(key, operation)
    return operation
  }

  private async runTurnOnce(principal: EnterprisePrincipal, id: SessionId, input: RunEnterpriseTurnInput): Promise<EnterpriseTurnResult> {
    const agent = await this.liveAgent(principal, id)
    input.signal?.throwIfAborted()
    let claimedTurn: number | undefined
    const inspect = (): EnterpriseTurnResult | undefined => turnResult(agent.session, input.userMessageId, claimedTurn)
    const immediate = inspect()
    if (immediate !== undefined) return immediate

    const settled = Promise.withResolvers<EnterpriseTurnResult>()
    const finishIfReady = (): void => {
      const result = inspect()
      if (result !== undefined) settled.resolve(result)
    }
    const stopSession = this.ctx.on('session/event', (session) => {
      if (session === agent.session) finishIfReady()
    })
    const stopClaim = this.ctx.on('agent/inbox/claimed', ({ agent: subject, message, turn }) => {
      if (subject !== agent || message.id !== input.userMessageId) return
      claimedTurn = turn
      finishIfReady()
    })
    const abort = (): void => {
      settled.reject(input.signal?.reason instanceof Error ? input.signal.reason : new Error('enterprise turn wait aborted'))
    }
    input.signal?.addEventListener('abort', abort, { once: true })
    try {
      const pending = [...agent.inbox.nextTurn, ...agent.inbox.nextStep]
        .find(message => message.id === input.userMessageId)
      const hasCommittedInput = turnForMessage(agent.session, input.userMessageId) !== undefined
      if (!hasCommittedInput) {
        if (pending !== undefined) agent.inbox.remove(input.userMessageId)
        const message: UserMessage = freezeMessage({
          id: input.userMessageId,
          role: 'user',
          content: [{ type: 'text', text: input.text }],
          source: { kind: 'user' },
        })
        agent.followup(message)
      }
      finishIfReady()
      return await settled.promise
    } finally {
      input.signal?.removeEventListener('abort', abort)
      stopClaim()
      stopSession()
    }
  }

  /**
   * Cancel the active turn of an authorized live Session without resuming a cold one.
   * @param principal - authenticated active employee.
   * @param id - owned Session identity.
   * @returns whether a live Agent was present.
   */
  async cancel(principal: EnterprisePrincipal, id: SessionId): Promise<boolean> {
    this.assertOpen()
    await this.ownershipFor(principal, id)
    const agent = this.ctx.agents.get(id)
    if (agent === undefined) return false
    agent.cancel({ kind: 'user' })
    return true
  }

  /**
   * List only the authenticated employee's Sessions.
   * @param principal - authenticated active employee.
   * @returns ownership records newest first.
   */
  list(principal: EnterprisePrincipal): Promise<SessionOwnershipRecord[]> {
    this.assertOpen()
    return this.ctx.enterpriseDirectory.listSessionOwnership(principal.employeeId)
  }
}

export default EnterpriseConversationService
