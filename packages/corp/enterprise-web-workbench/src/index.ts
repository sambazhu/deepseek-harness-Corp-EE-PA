/** Employee-scoped facade for the standard Harness Web workbench. @module @deepseek-ai/dsh-enterprise-web-workbench */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {
  ApiProxy,
  HostFrame,
  MuxFrame,
  RpcError,
  RpcRequest,
  RpcResponse,
  RpcResult,
  SessionSummary,
  WorkspaceView,
} from '@deepseek-ai/dsh-host-apiproxy/api'
import { RpcId } from '@deepseek-ai/dsh-host-apiproxy/api'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ConnectionApiScope } from '@deepseek-ai/dsh-client-connection'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import {
  assistantProfileId,
  enterpriseChannelId,
  type AssistantProfileId,
  type EnterprisePrincipal,
} from '@deepseek-ai/dsh-enterprise-identity'
import type {
  EmployeeAssistantRecord,
  SessionOwnershipRecord,
} from '@deepseek-ai/dsh-enterprise-directory'
import type {} from '@deepseek-ai/dsh-enterprise-conversation'
import type {} from '@deepseek-ai/dsh-enterprise-web-auth'

const WEB_CHANNEL = enterpriseChannelId('web')

/** Enterprise workbench configuration. */
export interface Config {
  /** Administrator-owned assistant profile exposed in the employee Web workbench. */
  assistantProfileId: string
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  assistantProfileId: z.string().required(),
})

interface VisibleSessions {
  readonly summaries: readonly SessionSummary[]
  readonly ownership: ReadonlyMap<SessionId, SessionOwnershipRecord>
}

class WorkbenchAccessError extends Error {
  constructor(readonly rpcError: RpcError) {
    super(rpcError.message)
  }
}

function internal(message: string): RpcError {
  return { code: 'internal', message, details: {} }
}

function unavailable<T>(request: RpcRequest<unknown>, message: string): RpcResponse<T> {
  return { rpcId: request.rpcId, result: { ok: false, error: internal(message) } }
}

function failed<T>(request: RpcRequest<unknown>, error: unknown): RpcResponse<T> {
  const rpcError = error instanceof WorkbenchAccessError
    ? error.rpcError
    : internal(error instanceof Error ? error.message : String(error))
  return { rpcId: request.rpcId, result: { ok: false, error: rpcError } }
}

function sessionMissing(sessionId: SessionId): WorkbenchAccessError {
  return new WorkbenchAccessError({
    code: 'session-not-found',
    message: 'Session was not found',
    details: { sessionId },
  })
}

function streamSession(frame: MuxFrame | HostFrame): SessionId | undefined {
  return 'sessionId' in frame ? frame.sessionId : undefined
}

/** Installs employee identity, ownership, and administrator-policy checks on the standard browser API. */
export class EnterpriseWebWorkbenchService extends Service {
  static inject = [
    'apiProxy',
    'connection',
    'enterpriseConversations',
    'enterpriseDirectory',
    'enterpriseWebSessions',
  ]

  private readonly profileId: AssistantProfileId
  private readonly responseIds = new Map<string, Set<RpcId>>()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'enterpriseWebWorkbench')
    this.profileId = assistantProfileId(config.assistantProfileId)
  }

  *[Service.init](): Generator<() => Promise<void>, void, void> {
    yield this.ctx.connection.apiScope.use(async (request, api) => {
      const principal = await this.resolvePrincipal(request.headers.get('cookie') ?? undefined)
      return this.scope(principal, api)
    })
  }

  private async resolvePrincipal(cookie: string | undefined): Promise<EnterprisePrincipal> {
    const principal = await this.ctx.enterpriseWebSessions.resolve(cookie)
    if (principal === undefined) throw new Error('enterprise Web authentication is required')
    return principal
  }

  private async activePrincipal(principal: EnterprisePrincipal): Promise<EnterprisePrincipal> {
    const current = await this.ctx.enterpriseDirectory.resolvePrincipal(principal.subject)
    if (current === undefined || current.employeeId !== principal.employeeId) {
      throw new Error('enterprise Web authentication is no longer active')
    }
    return current
  }

  private async assignment(principal: EnterprisePrincipal): Promise<EmployeeAssistantRecord> {
    await this.activePrincipal(principal)
    const assignment = await this.ctx.enterpriseDirectory.findEmployeeAssistant(principal.employeeId, this.profileId)
    if (assignment === undefined || assignment.status !== 'active') {
      throw new Error('authenticated employee has no active Web assistant assignment')
    }
    const profile = await this.ctx.enterpriseDirectory.getAssistantProfile(this.profileId)
    if (profile === undefined || profile.status !== 'active') {
      throw new Error('enterprise Web assistant profile is unavailable')
    }
    return assignment
  }

  private async visibleSessions(principal: EnterprisePrincipal, api: ApiProxy): Promise<VisibleSessions> {
    await this.activePrincipal(principal)
    const [records, listed] = await Promise.all([
      this.ctx.enterpriseConversations.list(principal),
      api.sessions.list({ rpcId: RpcId('enterprise-visible-sessions'), payload: {} }),
    ])
    if (!listed.result.ok) throw new WorkbenchAccessError(listed.result.error)
    const direct = new Map(records.map(record => [record.sessionId, record] as const))
    const visible = new Map(direct)
    let changed = true
    while (changed) {
      changed = false
      for (const summary of listed.result.value.items) {
        if (visible.has(summary.sessionId) || summary.parentSessionId === undefined) continue
        const parent = visible.get(summary.parentSessionId)
        if (parent === undefined || summary.origin !== 'subagent') continue
        visible.set(summary.sessionId, parent)
        changed = true
      }
    }
    return { summaries: listed.result.value.items, ownership: visible }
  }

  private async authorizeSession(
    principal: EnterprisePrincipal,
    api: ApiProxy,
    sessionId: SessionId,
    write: boolean,
  ): Promise<SessionOwnershipRecord> {
    const ownership = (await this.visibleSessions(principal, api)).ownership.get(sessionId)
    if (ownership === undefined) throw sessionMissing(sessionId)
    if (write && ownership.channelId !== WEB_CHANNEL) {
      throw new WorkbenchAccessError(internal('This channel conversation is read-only in the Web workbench'))
    }
    return ownership
  }

  private scope(principal: EnterprisePrincipal, base: ApiProxy): ConnectionApiScope {
    const read = (sessionId: SessionId): Promise<SessionOwnershipRecord> =>
      this.authorizeSession(principal, base, sessionId, false)
    const write = async (sessionId: SessionId): Promise<SessionOwnershipRecord> => {
      const ownership = await this.authorizeSession(principal, base, sessionId, true)
      await this.ctx.enterpriseConversations.resume(principal, ownership.sessionId)
      return ownership
    }
    const call = async <T>(
      request: RpcRequest<unknown>,
      access: Promise<unknown>,
      operation: () => Promise<RpcResponse<T>>,
    ): Promise<RpcResponse<T>> => {
      try {
        await access
        return await operation()
      } catch (error: unknown) {
        return failed(request, error)
      }
    }
    const sessions: ApiProxy['sessions'] = {
      ...base.sessions,
      list: async (request) => {
        try {
          const visible = await this.visibleSessions(principal, base)
          const items = visible.summaries.flatMap((summary) => {
            const ownership = visible.ownership.get(summary.sessionId)
            return ownership === undefined ? [] : [{
              ...summary,
              channelId: ownership.channelId,
              ...(ownership.channelId === WEB_CHANNEL ? {} : { inputMode: 'read-only' as const }),
            }]
          })
          return { rpcId: request.rpcId, result: { ok: true, value: { items } } }
        } catch (error: unknown) {
          return failed(request, error)
        }
      },
      search: async (request, signal) => {
        try {
          const [visible, result] = await Promise.all([
            this.visibleSessions(principal, base),
            base.sessions.search(request, signal),
          ])
          if (!result.result.ok) return result
          return {
            rpcId: request.rpcId,
            result: {
              ok: true,
              value: {
                items: result.result.value.items.filter(item => visible.ownership.has(item.sessionId)),
                hasMore: result.result.value.hasMore,
              },
            },
          }
        } catch (error: unknown) {
          return failed(request, error)
        }
      },
      create: async (request) => {
        try {
          const assignment = await this.assignment(principal)
          const workspaceId = WorkspaceId(assignment.id)
          if (request.payload.workspaceId !== undefined && request.payload.workspaceId !== workspaceId) {
            return {
              rpcId: request.rpcId,
              result: {
                ok: false,
                error: {
                  code: 'workspace-not-found',
                  message: 'Workspace was not found',
                  details: { workspaceId: request.payload.workspaceId },
                },
              },
            }
          }
          if (request.payload.cwd !== undefined && request.payload.cwd !== assignment.workspace) {
            return {
              rpcId: request.rpcId,
              result: {
                ok: false,
                error: {
                  code: 'workspace-invalid-path',
                  message: 'The requested path is outside the employee workspace',
                  details: { path: request.payload.cwd },
                },
              },
            }
          }
          const profile = await this.ctx.enterpriseDirectory.getAssistantProfile(this.profileId)
          if (profile === undefined) throw new Error('enterprise Web assistant profile is unavailable')
          if (request.payload.agentPreset !== undefined && request.payload.agentPreset !== profile.agentPreset) {
            return {
              rpcId: request.rpcId,
              result: {
                ok: false,
                error: {
                  code: 'agent-preset-read-only',
                  message: 'The enterprise assistant preset is administrator-managed',
                  details: { agentPreset: request.payload.agentPreset, reason: 'administrator-managed' },
                },
              },
            }
          }
          const conversation = await this.ctx.enterpriseConversations.create(principal, {
            employeeAssistantId: assignment.id,
            channelId: WEB_CHANNEL,
            ...(request.payload.sessionId === undefined ? {} : { sessionId: request.payload.sessionId }),
          })
          return {
            rpcId: request.rpcId,
            result: { ok: true, value: { sessionId: conversation.sessionId, agentPreset: profile.agentPreset } },
          }
        } catch (error: unknown) {
          return failed(request, error)
        }
      },
      history: request => call(request, read(request.payload.sessionId), () => base.sessions.history(request)),
      models: request => call(request, read(request.payload.sessionId), async () => {
        const result = await base.sessions.models(request)
        if (!result.result.ok) return result
        const current = result.result.value.current
        const groups = result.result.value.groups.flatMap(group => group.id === current.provider
          ? [{ ...group, models: group.models.filter(model => model.id === current.model) }]
          : [])
        return { ...result, result: { ok: true, value: { ...result.result.value, groups } } }
      }),
      selectModel: request => Promise.resolve(unavailable(request, 'The model is administrator-managed')),
      rename: request => call(request, write(request.payload.sessionId), () => base.sessions.rename(request)),
      fork: request => Promise.resolve(unavailable(request, 'Enterprise Web Session forking is unavailable')),
      prompt: request => call(request, write(request.payload.sessionId), () => base.sessions.prompt(request)),
      attachment: request => call(request, read(request.payload.sessionId), () => base.sessions.attachment(request)),
      updateQueue: request => call(request, write(request.payload.sessionId), () => base.sessions.updateQueue(request)),
      cancel: request => call(request, write(request.payload.sessionId), () => base.sessions.cancel(request)),
    }
    const workspace: ApiProxy['workspace'] = {
      ...base.workspace,
      list: async (request) => {
        try {
          const [assignment, visible, profile] = await Promise.all([
            this.assignment(principal),
            this.visibleSessions(principal, base),
            this.ctx.enterpriseDirectory.getAssistantProfile(this.profileId),
          ])
          if (profile === undefined) throw new Error('enterprise Web assistant profile is unavailable')
          const item: WorkspaceView = {
            workspaceId: WorkspaceId(assignment.id),
            path: assignment.workspace,
            title: profile.displayName,
            sessionIds: visible.summaries
              .filter(summary => visible.ownership.has(summary.sessionId))
              .map(summary => summary.sessionId),
            createdAt: new Date(assignment.createdAt).toISOString(),
            updatedAt: new Date(assignment.updatedAt).toISOString(),
          }
          return { rpcId: request.rpcId, result: { ok: true, value: { items: [item], archivedSessionIds: [] } } }
        } catch (error: unknown) {
          return failed(request, error)
        }
      },
      create: request => Promise.resolve(unavailable(request, 'Employee workspaces are administrator-managed')),
      rename: request => Promise.resolve(unavailable(request, 'Employee workspaces are administrator-managed')),
      delete: request => Promise.resolve(unavailable(request, 'Employee workspaces are administrator-managed')),
      insertBefore: request => Promise.resolve(unavailable(request, 'Employee workspaces are administrator-managed')),
      insertSessionBefore: request => Promise.resolve(unavailable(request, 'Employee workspaces are administrator-managed')),
      archiveSession: request => Promise.resolve(unavailable(request, 'Enterprise Session archiving is unavailable')),
    }
    const events: ApiProxy['events'] = {
      mux: (request, signal) => this.filterMux(principal, base, request, signal),
      host: (request, signal) => this.filterHost(principal, base, request, signal),
    }
    const api: ApiProxy = {
      ...base,
      sessions,
      workspace,
      events,
      host: {
        ...base.host,
        describe: async (request) => {
          try {
            const [assignment, visible, result] = await Promise.all([
              this.assignment(principal),
              this.visibleSessions(principal, base),
              base.host.describe(request),
            ])
            if (!result.result.ok) return result
            const running = visible.summaries.filter(summary =>
              summary.running && visible.ownership.has(summary.sessionId)).length
            return {
              rpcId: request.rpcId,
              result: {
                ok: true,
                value: {
                  ...result.result.value,
                  cwd: assignment.workspace,
                  home: assignment.workspace,
                  attachedSessions: running,
                  canOpenPath: false,
                },
              },
            }
          } catch (error: unknown) {
            return failed(request, error)
          }
        },
        pickDirectory: request => Promise.resolve(unavailable(request, 'Host filesystem browsing is unavailable')),
        listDirectory: request => Promise.resolve(unavailable(request, 'Host filesystem browsing is unavailable')),
        createDirectory: request => Promise.resolve(unavailable(request, 'Host filesystem browsing is unavailable')),
        openPath: request => Promise.resolve(unavailable(request, 'Host desktop access is unavailable')),
      },
      skills: {
        list: request => call(request, read(request.payload.sessionId), () => base.skills.list(request)),
      },
      subagents: {
        list: (request, signal) => call(request, read(request.payload.parentSessionId), () => base.subagents.list(request, signal)),
        history: (request, signal) => call(request, read(request.payload.parentSessionId), () => base.subagents.history(request, signal)),
        prompt: (request, signal) => call(request, write(request.payload.parentSessionId), () => base.subagents.prompt(request, signal)),
        interrupt: request => call(request, write(request.payload.parentSessionId), () => base.subagents.interrupt(request)),
      },
      goals: {
        create: request => call(request, write(request.payload.sessionId), () => base.goals.create(request)),
        edit: request => call(request, write(request.payload.sessionId), () => base.goals.edit(request)),
        pause: request => call(request, write(request.payload.sessionId), () => base.goals.pause(request)),
        resume: request => call(request, write(request.payload.sessionId), () => base.goals.resume(request)),
        complete: request => call(request, write(request.payload.sessionId), () => base.goals.complete(request)),
        clear: request => call(request, write(request.payload.sessionId), () => base.goals.clear(request)),
      },
      agentPresets: {
        ...base.agentPresets,
        list: async (request) => {
          try {
            const profile = await this.ctx.enterpriseDirectory.getAssistantProfile(this.profileId)
            if (profile === undefined) throw new Error('enterprise Web assistant profile is unavailable')
            const result = await base.agentPresets.list(request)
            if (!result.result.ok) return result
            return {
              rpcId: request.rpcId,
              result: {
                ok: true,
                value: {
                  presets: result.result.value.presets.filter(item => item.id === profile.agentPreset),
                  authorable: false,
                  hasDocument: false,
                },
              },
            }
          } catch (error: unknown) {
            return failed(request, error)
          }
        },
        select: request => Promise.resolve(unavailable(request, 'The assistant preset is administrator-managed')),
        read: request => Promise.resolve(unavailable(request, 'Assistant composition is not exposed to employees')),
        copy: request => Promise.resolve(unavailable(request, 'Assistant composition is administrator-managed')),
        openDocument: request => Promise.resolve(unavailable(request, 'Assistant composition is administrator-managed')),
        remove: request => Promise.resolve(unavailable(request, 'Assistant composition is administrator-managed')),
      },
      settings: {
        describe: request => Promise.resolve({
          rpcId: request.rpcId,
          result: { ok: true, value: { writable: false, hasDocument: false, namespaces: [] } },
        }),
        openDocument: request => Promise.resolve(unavailable(request, 'Deployment settings are administrator-managed')),
        update: request => Promise.resolve(unavailable(request, 'Deployment settings are administrator-managed')),
        replace: request => Promise.resolve(unavailable(request, 'Deployment settings are administrator-managed')),
        mutate: request => Promise.resolve(unavailable(request, 'Deployment settings are administrator-managed')),
      },
      credentials: {
        describe: request => Promise.resolve({
          rpcId: request.rpcId,
          result: { ok: true, value: { credentials: {} } },
        }),
        set: request => Promise.resolve(unavailable(request, 'Deployment credentials are administrator-managed')),
        unset: request => Promise.resolve(unavailable(request, 'Deployment credentials are administrator-managed')),
      },
      llm: {
        providers: request => Promise.resolve({
          rpcId: request.rpcId,
          result: { ok: true, value: { providers: [] } },
        }),
        models: request => Promise.resolve({
          rpcId: request.rpcId,
          result: { ok: true, value: { groups: [], failures: [] } },
        }),
        discoverModels: request => Promise.resolve(unavailable(request, 'Model configuration is administrator-managed')),
      },
      downloads: {
        sessionLog: async (request, signal) => {
          try {
            await read(request.sessionId)
          } catch (_error: unknown) {
            // Unauthorized download requests intentionally receive the same response as missing logs.
            return new Response('not found', { status: 404 })
          }
          return base.downloads.sessionLog(request, signal)
        },
      },
      respond: async (message) => {
        await this.activePrincipal(principal)
        const allowed = this.responseIds.get(principal.employeeId)
        if (allowed === undefined || !allowed.delete(message.rpcId)) {
          return { accepted: false, reason: 'not-pending' }
        }
        return base.respond(message)
      },
    }
    return {
      api,
      authorizeInterceptor: (_endpoint, _payload, _signal): Promise<RpcResult<unknown> | undefined> => Promise.resolve({
        ok: false,
        error: internal('Remote extension APIs are unavailable in the enterprise Web workbench'),
      }),
    }
  }

  private async *filterMux(
    principal: EnterprisePrincipal,
    base: ApiProxy,
    request: RpcRequest<{ since?: Record<SessionId, number> }>,
    signal: AbortSignal,
  ): AsyncIterable<RpcRequest<MuxFrame>> {
    for await (const envelope of base.events.mux(request, signal)) {
      const frame = envelope.payload
      if (frame.type === 'stream/error') {
        yield envelope
        continue
      }
      const sessionId = streamSession(frame)
      if (sessionId === undefined) continue
      let ownership: SessionOwnershipRecord
      try {
        ownership = await this.authorizeSession(principal, base, sessionId, false)
      } catch (_error: unknown) {
        continue
      }
      if ((frame.type === 'approval/requested' || frame.type === 'question/requested')
        && ownership.channelId === WEB_CHANNEL) {
        const ids = this.responseIds.get(principal.employeeId) ?? new Set<RpcId>()
        ids.add(envelope.rpcId)
        this.responseIds.set(principal.employeeId, ids)
      }
      if ((frame.type === 'approval/requested' || frame.type === 'question/requested')
        && ownership.channelId !== WEB_CHANNEL) continue
      yield envelope
    }
  }

  private async *filterHost(
    principal: EnterprisePrincipal,
    base: ApiProxy,
    request: RpcRequest<{}>,
    signal: AbortSignal,
  ): AsyncIterable<RpcRequest<HostFrame>> {
    for await (const envelope of base.events.host(request, signal)) {
      const frame = envelope.payload
      if (frame.type === 'stream/error') {
        yield envelope
        continue
      }
      const sessionId = streamSession(frame)
      if (sessionId === undefined) continue
      try {
        await this.authorizeSession(principal, base, sessionId, false)
        yield envelope
      } catch (_error: unknown) {
        // Another employee's Host frame is not visible in this stream.
      }
    }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Employee-scoped standard Web workbench gateway. */
    enterpriseWebWorkbench: EnterpriseWebWorkbenchService
  }
}

export default EnterpriseWebWorkbenchService
