/**
 * Authorized employee conversation service over Agents and Sessions.
 * @module @deepseek-ai/dsh-enterprise-conversation
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type AgentPresets from '@deepseek-ai/dsh-agent-presets'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type { EmployeeAssistantId, EnterpriseChannelId, EnterprisePrincipal } from '@deepseek-ai/dsh-enterprise-identity'
import { EnterpriseDirectoryError } from '@deepseek-ai/dsh-enterprise-directory'
import type { SessionOwnershipRecord } from '@deepseek-ai/dsh-enterprise-directory'

/** Request to create a new channel-local employee conversation. */
export interface CreateEnterpriseConversationInput {
  /** Employee assistant selected by the trusted channel flow. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Channel creating the distinct conversation. */
  readonly channelId: EnterpriseChannelId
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
  static inject = ['agentPresets', 'agents', 'enterpriseDirectory', 'sessionPersistence']

  private readonly handles = new Map<SessionId, AgentHandle>()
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
    const handle = await this.ctx.agents.resume({
      resumeSessionId: id,
      setup: async (agentCtx) => {
        const agent = agentCtx.agent
        if (agent === undefined) throw new Error('enterprise conversation resume setup has no unpublished Agent')
        this.assertSessionComposition(agent, ownership)
        await this.ctx.agentPresets.mount(agentCtx, ownership.agentPreset)
      },
    })
    this.handles.set(id, handle)
    return handle.agent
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
    const sessionId = SessionId(randomUUID())
    const reservation = await this.ctx.enterpriseDirectory.reserveSessionOwnership({
      sessionId,
      employeeAssistantId: input.employeeAssistantId,
      channelId: input.channelId,
    })
    try {
      const handle = await this.ctx.agents.create({
        sessionId,
        meta: {
          cwd: reservation.ownership.workspace,
          agentPreset: reservation.ownership.agentPreset,
        },
        setup: async (agentCtx) => {
          await this.ctx.agentPresets.mount(agentCtx, reservation.ownership.agentPreset)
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
