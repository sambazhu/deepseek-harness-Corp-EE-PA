import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RpcId, type ApiProxy, type HostFrame, type MuxFrame, type RpcRequest } from '@deepseek-ai/dsh-host-apiproxy/api'
import { SessionId } from '@deepseek-ai/dsh-session'
import {
  assistantProfileId,
  employeeAssistantId,
  employeeId,
  enterpriseChannelId,
  enterpriseIdentitySubject,
  modelPolicyId,
  type EnterprisePrincipal,
} from '@deepseek-ai/dsh-enterprise-identity'
import type { ConnectionApiScopeResolver } from '@deepseek-ai/dsh-client-connection'
import EnterpriseWebWorkbenchService from '../src/index.ts'

const employee = employeeId('11111111-1111-4111-8111-111111111111')
const otherEmployee = employeeId('22222222-2222-4222-8222-222222222222')
const profileId = assistantProfileId('33333333-3333-4333-8333-333333333333')
const assignmentId = employeeAssistantId('44444444-4444-4444-8444-444444444444')
const webSession = SessionId('55555555-5555-4555-8555-555555555555')
const wecomSession = SessionId('66666666-6666-4666-8666-666666666666')
const childSession = SessionId('77777777-7777-4777-8777-777777777777')
const foreignSession = SessionId('88888888-8888-4888-8888-888888888888')
const subject = enterpriseIdentitySubject('ums', 'employee-subject')
const principal: EnterprisePrincipal = { employeeId: employee, subject, roles: ['employee'] }
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

function request<P>(payload: P, id = 'test'): RpcRequest<P> {
  return { rpcId: RpcId(id), payload }
}

async function* muxFrames(frames: MuxFrame[]): AsyncIterable<RpcRequest<MuxFrame>> {
  for (const [index, payload] of frames.entries()) yield request(payload, `mux-${String(index)}`)
}

async function* hostFrames(frames: HostFrame[]): AsyncIterable<RpcRequest<HostFrame>> {
  for (const [index, payload] of frames.entries()) yield request(payload, `host-${String(index)}`)
}

function api(calls: string[]): ApiProxy {
  const summaries = [
    { sessionId: webSession, updatedAt: 4, running: true, blank: false, cwd: '/tenants/employee/workspace' },
    { sessionId: wecomSession, updatedAt: 3, running: false, blank: false, cwd: '/tenants/employee/workspace' },
    { sessionId: childSession, updatedAt: 2, running: false, blank: false, parentSessionId: webSession, origin: 'subagent' as const },
    { sessionId: SessionId('99999999-9999-4999-8999-999999999991'), updatedAt: 2, running: false, blank: false, parentSessionId: webSession },
    { sessionId: SessionId('99999999-9999-4999-8999-999999999992'), updatedAt: 2, running: false, blank: false, parentSessionId: foreignSession, origin: 'subagent' as const },
    { sessionId: foreignSession, updatedAt: 1, running: false, blank: false, cwd: '/tenants/other/workspace' },
  ]
  const echo = async <T>(req: RpcRequest<unknown>, value: T) => ({ rpcId: req.rpcId, result: { ok: true as const, value } })
  return {
    sessions: {
      list: req => echo(req, { items: summaries }),
      search: req => echo(req, { items: [
        { sessionId: webSession, snippet: 'mine' },
        { sessionId: foreignSession, snippet: 'other' },
      ], hasMore: false }),
      create: req => echo(req, { sessionId: foreignSession }),
      history: req => echo(req, { events: [], hasMore: false }),
      models: req => echo(req, {
        current: { provider: 'deepseek-official', model: 'deepseek-v4' },
        routable: true,
        groups: [
          { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-v4', name: 'V4' }, { id: 'other', name: 'Other' }] },
          { id: 'other', name: 'Other', models: [] },
        ],
        failures: [],
      }),
      selectModel: req => echo(req, { selected: { provider: 'x', model: 'y' } }),
      rename: req => echo(req, { title: req.payload.title, seq: 1 }),
      fork: req => echo(req, { sessionId: childSession }),
      prompt: async (req) => {
        calls.push(`prompt:${req.payload.sessionId}`)
        return echo(req, { accepted: true as const })
      },
      attachment: req => echo(req, {
        attachment: {
          attachmentId: req.payload.attachmentId,
          mediaType: 'image/png',
          bytes: 1,
          width: 1,
          height: 1,
        },
        data: '',
      }),
      updateQueue: req => echo(req, { accepted: true as const }),
      cancel: req => echo(req, { accepted: true as const }),
    },
    workspace: {
      list: req => echo(req, { items: [], archivedSessionIds: [] }),
      create: req => echo(req, { workspace: {} as never, created: false }),
      rename: req => echo(req, { workspace: {} as never }),
      delete: req => echo(req, { deleted: true as const }),
      insertBefore: req => echo(req, { workspaceIds: [] }),
      insertSessionBefore: req => echo(req, { workspace: {} as never }),
      archiveSession: req => echo(req, { archivedSessionIds: [] }),
    },
    host: {
      describe: req => echo(req, { version: 'test', cwd: '/host', home: '/host', attachedSessions: 9, canOpenPath: true }),
      pickDirectory: req => echo(req, { path: '/host' }),
      listDirectory: req => echo(req, { path: '/host', home: '/host', crumbs: [], entries: [], truncated: false }),
      createDirectory: req => echo(req, { path: '/host/new' }),
      openPath: req => echo(req, { opened: true as const }),
    },
    agentPresets: {
      list: req => echo(req, { presets: [
        { id: 'standard', trust: 'system' as const, isDefault: true },
        { id: 'admin', trust: 'system' as const, isDefault: false },
      ], authorable: true, hasDocument: true }),
      select: req => echo(req, { agentPreset: req.payload.agentPreset }),
      read: req => echo(req, { agentPreset: req.payload.agentPreset, trust: 'system' as const, content: '' }),
      copy: req => echo(req, { agentPreset: req.payload.agentPreset }),
      openDocument: req => echo(req, { opened: true as const }),
      remove: req => echo(req, {}),
    },
    skills: { list: req => echo(req, { skills: [] }) },
    subagents: {
      list: req => echo(req, { entries: [], parentAvailable: true }),
      history: req => echo(req, { events: [], hasMore: false }),
      prompt: req => echo(req, { messageId: 'message' as never }),
      interrupt: req => echo(req, { accepted: true as const }),
    },
    goals: {
      create: req => echo(req, { ref: {} as never }), edit: req => echo(req, { ref: {} as never }),
      pause: req => echo(req, { ref: {} as never }), resume: req => echo(req, { ref: {} as never }),
      complete: req => echo(req, { ref: {} as never }), clear: req => echo(req, { cleared: true as const }),
    },
    settings: {
      describe: req => echo(req, { writable: true, hasDocument: true, namespaces: [] }),
      openDocument: req => echo(req, { opened: true as const }), update: req => echo(req, {} as never),
      replace: req => echo(req, {} as never), mutate: req => echo(req, {} as never),
    },
    credentials: {
      describe: req => echo(req, { credentials: {} }), set: req => echo(req, {}), unset: req => echo(req, {}),
    },
    llm: {
      providers: req => echo(req, { providers: [] }), models: req => echo(req, { groups: [], failures: [] }),
      discoverModels: req => echo(req, { models: [] }),
    },
    events: {
      mux: () => muxFrames([
        { type: 'session/subscribed', sessionId: webSession, lastSeq: 0 },
        { type: 'session/subscribed', sessionId: foreignSession, lastSeq: 0 },
        { type: 'question/requested', sessionId: webSession, questions: [] },
        { type: 'approval/requested', sessionId: webSession, approvalId: 'approval-web' as never, toolName: 'bash' },
        { type: 'question/requested', sessionId: wecomSession, questions: [] },
        { type: 'approval/requested', sessionId: wecomSession, approvalId: 'approval-wecom' as never, toolName: 'bash' },
        { type: 'host/remote-event', event: 'ignored', args: [] } as never,
        { type: 'stream/error', error: { code: 'internal', message: 'stream', details: {} } },
      ]),
      host: () => hostFrames([
        { type: 'host/session-status', sessionId: webSession, running: true },
        { type: 'host/session-status', sessionId: foreignSession, running: true },
        { type: 'host/remote-event', event: 'hidden', args: [] },
        { type: 'stream/error', error: { code: 'internal', message: 'stream', details: {} } },
      ]),
    },
    downloads: { sessionLog: async () => new Response('zip') },
    respond: async () => ({ accepted: true }),
  }
}

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  const calls: string[] = []
  const base = api(calls)
  const state: {
    webPrincipal: EnterprisePrincipal | undefined
    currentPrincipal: EnterprisePrincipal | undefined
    assignment: Record<string, unknown> | undefined
    profile: Record<string, unknown> | undefined
    profileSequence: Array<Record<string, unknown> | undefined>
    resumeError: unknown
  } = {
    webPrincipal: principal,
    currentPrincipal: principal,
    assignment: {
      id: assignmentId, employeeId: employee, profileId, workspace: '/tenants/employee/workspace',
      status: 'active', createdAt: 10, updatedAt: 20,
    },
    profile: {
      id: profileId, displayName: 'Employee Assistant', agentPreset: 'standard',
      modelPolicyId: modelPolicyId('corporate-default'), status: 'active', createdAt: 1, updatedAt: 2,
    },
    profileSequence: [],
    resumeError: undefined,
  }
  let resolver: ConnectionApiScopeResolver | undefined
  ctx.provide('apiProxy', base)
  ctx.provide('connection', {
    rpc: {} as never,
    apiScope: {
      use(value: ConnectionApiScopeResolver) {
        resolver = value
        return () => { resolver = undefined; return Promise.resolve() }
      },
    },
  })
  ctx.provide('enterpriseWebSessions', { resolve: async () => state.webPrincipal })
  ctx.provide('enterpriseDirectory', {
    resolvePrincipal: async () => state.currentPrincipal,
    findEmployeeAssistant: async () => state.assignment,
    getAssistantProfile: async () => state.profileSequence.length === 0 ? state.profile : state.profileSequence.shift(),
  })
  const ownership = [
    {
      sessionId: webSession, employeeAssistantId: assignmentId, employeeId: employee,
      channelId: enterpriseChannelId('web'), workspace: '/tenants/employee/workspace', agentPreset: 'standard',
      modelPolicyId: modelPolicyId('corporate-default'), createdAt: 1, activatedAt: 2,
    },
    {
      sessionId: wecomSession, employeeAssistantId: assignmentId, employeeId: employee,
      channelId: enterpriseChannelId('wecom'), workspace: '/tenants/employee/workspace', agentPreset: 'standard',
      modelPolicyId: modelPolicyId('corporate-default'), createdAt: 1, activatedAt: 2,
    },
  ]
  ctx.provide('enterpriseConversations', {
    list: async () => ownership,
    resume: async (_principal: EnterprisePrincipal, sessionId: SessionId) => {
      if (state.resumeError !== undefined) throw state.resumeError
      calls.push(`resume:${sessionId}`)
      return { sessionId, ownership: ownership[0] }
    },
    create: async (_principal: EnterprisePrincipal, input: { sessionId?: SessionId }) => {
      calls.push(`create:${String(input.sessionId)}`)
      return { sessionId: input.sessionId ?? webSession, ownership: ownership[0] }
    },
  })
  const fiber = ctx.plugin(EnterpriseWebWorkbenchService, { assistantProfileId: profileId })
  await fiber.await()
  if (resolver === undefined) throw new Error('scope resolver was not installed')
  const scope = await resolver(new Request('http://dsh.test/api/session.list', { headers: { cookie: 'fixture=session' } }), base)
  return { scope, calls, otherEmployee, base, resolver, state }
}

describe('enterprise Web workbench', () => {
  it('projects one employee workspace and marks non-Web conversations read-only', async () => {
    const { scope } = await fixture()
    const listed = await scope.api.sessions.list(request({}))
    expect(listed.result).toMatchObject({ ok: true, value: { items: [
      { sessionId: webSession, channelId: 'web' },
      { sessionId: wecomSession, channelId: 'wecom', inputMode: 'read-only' },
      { sessionId: childSession, channelId: 'web' },
    ] } })
    const workspaces = await scope.api.workspace.list(request({}))
    expect(workspaces.result).toMatchObject({ ok: true, value: { items: [{
      workspaceId: assignmentId,
      path: '/tenants/employee/workspace',
      title: 'Employee Assistant',
      sessionIds: [webSession, wecomSession, childSession],
    }] } })
    const host = await scope.api.host.describe(request({}))
    expect(host.result).toMatchObject({ ok: true, value: {
      cwd: '/tenants/employee/workspace', home: '/tenants/employee/workspace', attachedSessions: 1, canOpenPath: false,
    } })
  })

  it('creates Web conversations through the enterprise service and rejects cross-channel writes', async () => {
    const { scope, calls } = await fixture()
    const created = await scope.api.sessions.create(request({
      workspaceId: assignmentId as never,
      sessionId: webSession,
    }))
    expect(created.result).toMatchObject({ ok: true, value: { sessionId: webSession, agentPreset: 'standard' } })
    expect(calls).toContain(`create:${webSession}`)

    expect((await scope.api.sessions.prompt(request({
      sessionId: webSession, mode: 'queue', content: [{ type: 'text', text: 'hello' }],
    }))).result.ok).toBe(true)
    expect(calls).toContain(`resume:${webSession}`)
    const blocked = await scope.api.sessions.prompt(request({
      sessionId: wecomSession, mode: 'queue', content: [{ type: 'text', text: 'blocked' }],
    }))
    expect(blocked.result).toMatchObject({ ok: false, error: { code: 'internal' } })
    if (!blocked.result.ok) expect(blocked.result.error.message).toContain('read-only')
    expect((await scope.api.sessions.history(request({ sessionId: foreignSession }))).result)
      .toMatchObject({ ok: false, error: { code: 'session-not-found' } })
    expect(calls).toContain(`prompt:${webSession}`)
    expect(calls).not.toContain(`prompt:${wecomSession}`)
  })

  it('filters HTTP search, both streams, answer ids, and extension interceptors', async () => {
    const { scope } = await fixture()
    const search = await scope.api.sessions.search(request({ query: 'x' }), new AbortController().signal)
    expect(search.result).toMatchObject({ ok: true, value: { items: [{ sessionId: webSession }] } })
    const mux = []
    for await (const frame of scope.api.events.mux(request({}), new AbortController().signal)) mux.push(frame)
    expect(mux.map(frame => frame.payload.type)).toEqual([
      'session/subscribed', 'question/requested', 'approval/requested', 'stream/error',
    ])
    const answer = await scope.api.respond({
      type: 'client-response', rpcId: mux[1]!.rpcId, result: { ok: true, value: {} },
    })
    expect(answer).toEqual({ accepted: true })
    expect(await scope.api.respond({
      type: 'client-response', rpcId: RpcId('unknown'), result: { ok: true, value: {} },
    })).toEqual({ accepted: false, reason: 'not-pending' })
    const host = []
    for await (const frame of scope.api.events.host(request({}), new AbortController().signal)) host.push(frame)
    expect(host.map(frame => frame.payload.type)).toEqual(['host/session-status', 'stream/error'])
    expect(await scope.authorizeInterceptor('goals/create', {}, new AbortController().signal))
      .toMatchObject({ ok: false, error: { code: 'internal' } })
  })

  it('applies employee policy to every remaining standard workbench surface', async () => {
    const { scope, calls, base } = await fixture()
    const denied = async (operation: Promise<{ result: { ok: boolean } }>) => {
      expect((await operation).result.ok).toBe(false)
    }

    const models = await scope.api.sessions.models(request({ sessionId: webSession }))
    expect(models.result).toMatchObject({ ok: true, value: {
      groups: [{ id: 'deepseek-official', models: [{ id: 'deepseek-v4' }] }],
    } })
    expect((await scope.api.sessions.rename(request({ sessionId: webSession, title: 'Mine' }))).result.ok).toBe(true)
    expect((await scope.api.sessions.history(request({ sessionId: webSession }))).result.ok).toBe(true)
    expect((await scope.api.sessions.attachment(request({ sessionId: webSession, attachmentId: 'a' as never }))).result.ok).toBe(true)
    expect((await scope.api.sessions.updateQueue(request({ sessionId: webSession, itemId: 'item' as never, action: { kind: 'remove' as const } }))).result.ok).toBe(true)
    expect((await scope.api.sessions.cancel(request({ sessionId: webSession }))).result.ok).toBe(true)
    await denied(scope.api.sessions.selectModel(request({ sessionId: webSession, provider: 'x', model: 'y' })))
    await denied(scope.api.sessions.fork(request({ sessionId: webSession })))

    expect((await scope.api.skills.list(request({ sessionId: webSession }))).result.ok).toBe(true)
    expect((await scope.api.subagents.list(request({ parentSessionId: webSession }), new AbortController().signal)).result.ok).toBe(true)
    expect((await scope.api.subagents.history(request({ parentSessionId: webSession, childSessionId: childSession, mode: 'continuable' }), new AbortController().signal)).result.ok).toBe(true)
    expect((await scope.api.subagents.prompt(request({ parentSessionId: webSession, childSessionId: childSession, mode: 'continuable', content: [] }), new AbortController().signal)).result.ok).toBe(true)
    expect((await scope.api.subagents.interrupt(request({ parentSessionId: webSession, childSessionId: childSession, mode: 'continuable' }))).result.ok).toBe(true)
    for (const operation of [
      scope.api.goals.create(request({ sessionId: webSession, objective: 'goal' })),
      scope.api.goals.edit(request({ sessionId: webSession, ref: {} as never, objective: 'goal' })),
      scope.api.goals.pause(request({ sessionId: webSession, ref: {} as never })),
      scope.api.goals.resume(request({ sessionId: webSession, ref: {} as never })),
      scope.api.goals.complete(request({ sessionId: webSession, ref: {} as never })),
      scope.api.goals.clear(request({ sessionId: webSession, ref: {} as never })),
    ]) expect((await operation).result.ok).toBe(true)
    expect(calls.filter(item => item === `resume:${webSession}`).length).toBeGreaterThan(8)

    for (const operation of [
      scope.api.workspace.create(request({ path: '/x' })),
      scope.api.workspace.rename(request({ workspaceId: assignmentId as never, title: 'x' })),
      scope.api.workspace.delete(request({ workspaceId: assignmentId as never })),
      scope.api.workspace.insertBefore(request({ workspaceId: assignmentId as never })),
      scope.api.workspace.insertSessionBefore(request({ workspaceId: assignmentId as never, sessionId: webSession })),
      scope.api.workspace.archiveSession(request({ sessionId: webSession })),
      scope.api.host.pickDirectory(request({}), new AbortController().signal),
      scope.api.host.listDirectory(request({ path: '/' }), new AbortController().signal),
      scope.api.host.createDirectory(request({ path: '/', name: 'x' })),
      scope.api.host.openPath(request({ path: '/' }), new AbortController().signal),
      scope.api.agentPresets.select(request({ sessionId: webSession, agentPreset: 'standard' })),
      scope.api.agentPresets.read(request({ agentPreset: 'standard' })),
      scope.api.agentPresets.copy(request({ from: 'standard', agentPreset: 'x' })),
      scope.api.agentPresets.openDocument(request({ agentPreset: 'standard' }), new AbortController().signal),
      scope.api.agentPresets.remove(request({ agentPreset: 'standard' })),
      scope.api.settings.openDocument(request({}), new AbortController().signal),
      scope.api.settings.update(request({ ns: 'x', patch: {} })),
      scope.api.settings.replace(request({ ns: 'x', section: {} })),
      scope.api.settings.mutate(request({ ns: 'x', ops: [] })),
      scope.api.credentials.set(request({ ref: 'X', value: 'x' })),
      scope.api.credentials.unset(request({ ref: 'X' })),
      scope.api.llm.discoverModels(request({ settingsNs: 'x', provider: 'x' })),
    ]) await denied(operation)

    expect((await scope.api.agentPresets.list(request({}))).result).toMatchObject({ ok: true, value: {
      presets: [{ id: 'standard' }], authorable: false, hasDocument: false,
    } })
    expect((await scope.api.settings.describe(request({}))).result).toMatchObject({ ok: true, value: { writable: false } })
    expect((await scope.api.credentials.describe(request({ refs: [] }))).result).toMatchObject({ ok: true, value: { credentials: {} } })
    expect((await scope.api.llm.providers(request({}))).result).toMatchObject({ ok: true, value: { providers: [] } })
    expect((await scope.api.llm.models(request({}))).result).toMatchObject({ ok: true, value: { groups: [] } })
    expect(await scope.api.downloads.sessionLog({ sessionId: webSession }, new AbortController().signal)).toHaveProperty('status', 200)
    expect(await scope.api.downloads.sessionLog({ sessionId: foreignSession }, new AbortController().signal)).toHaveProperty('status', 404)
    base.downloads.sessionLog = () => Promise.reject(new Error('download unavailable'))
    await expect(scope.api.downloads.sessionLog({ sessionId: webSession }, new AbortController().signal))
      .rejects.toThrow('download unavailable')
  })

  it('rejects invalid employee workspace and preset choices before Agent creation', async () => {
    const { scope, calls } = await fixture()
    expect((await scope.api.sessions.create(request({ workspaceId: 'other' as never }))).result)
      .toMatchObject({ ok: false, error: { code: 'workspace-not-found' } })
    expect((await scope.api.sessions.create(request({ cwd: '/other' }))).result)
      .toMatchObject({ ok: false, error: { code: 'workspace-invalid-path' } })
    expect((await scope.api.sessions.create(request({ agentPreset: 'other' }))).result)
      .toMatchObject({ ok: false, error: { code: 'agent-preset-read-only' } })
    expect(calls.some(item => item.startsWith('create:'))).toBe(false)
  })

  it('fails closed across stale identity, directory, and downstream API failures', async () => {
    const { scope, base, resolver, state } = await fixture()
    const originalList = base.sessions.list.bind(base.sessions)
    const originalSearch = base.sessions.search.bind(base.sessions)
    const originalModels = base.sessions.models.bind(base.sessions)
    const originalHostDescribe = base.host.describe.bind(base.host)
    const originalPresetList = base.agentPresets.list.bind(base.agentPresets)
    const rpcFailure = <T>(req: RpcRequest<T>) => Promise.resolve({
      rpcId: req.rpcId,
      result: { ok: false as const, error: { code: 'internal' as const, message: 'downstream', details: {} } },
    })

    state.webPrincipal = undefined
    await expect(resolver(new Request('http://dsh.test/api/session.list'), base))
      .rejects.toThrow('authentication is required')
    state.webPrincipal = principal

    state.currentPrincipal = undefined
    expect((await scope.api.sessions.list(request({}))).result.ok).toBe(false)
    expect((await scope.api.sessions.search(request({ query: 'x' }), new AbortController().signal)).result.ok).toBe(false)
    expect((await scope.api.host.describe(request({}))).result.ok).toBe(false)
    state.currentPrincipal = { ...principal, employeeId: otherEmployee }
    expect((await scope.api.sessions.history(request({ sessionId: webSession }))).result.ok).toBe(false)
    state.currentPrincipal = principal

    state.assignment = undefined
    expect((await scope.api.sessions.create(request({}))).result.ok).toBe(false)
    state.assignment = { id: assignmentId, employeeId: employee, profileId, workspace: '/tenants/employee/workspace', status: 'disabled', createdAt: 1, updatedAt: 2 }
    expect((await scope.api.sessions.create(request({}))).result.ok).toBe(false)
    state.assignment = { id: assignmentId, employeeId: employee, profileId, workspace: '/tenants/employee/workspace', status: 'active', createdAt: 1, updatedAt: 2 }

    state.profile = undefined
    expect((await scope.api.sessions.create(request({}))).result.ok).toBe(false)
    expect((await scope.api.workspace.list(request({}))).result.ok).toBe(false)
    expect((await scope.api.agentPresets.list(request({}))).result.ok).toBe(false)
    state.profile = { id: profileId, displayName: 'Employee Assistant', agentPreset: 'standard', modelPolicyId: modelPolicyId('corporate-default'), status: 'disabled', createdAt: 1, updatedAt: 2 }
    expect((await scope.api.sessions.create(request({}))).result.ok).toBe(false)
    state.profile = { id: profileId, displayName: 'Employee Assistant', agentPreset: 'standard', modelPolicyId: modelPolicyId('corporate-default'), status: 'active', createdAt: 1, updatedAt: 2 }

    state.profileSequence = [state.profile, undefined]
    expect((await scope.api.sessions.create(request({}))).result.ok).toBe(false)
    state.profileSequence = [undefined, state.profile]
    expect((await scope.api.workspace.list(request({}))).result.ok).toBe(false)

    base.sessions.list = rpcFailure
    expect((await scope.api.sessions.list(request({}))).result.ok).toBe(false)
    base.sessions.list = originalList
    base.sessions.search = rpcFailure
    expect((await scope.api.sessions.search(request({ query: 'x' }), new AbortController().signal)).result.ok).toBe(false)
    base.sessions.search = originalSearch
    base.sessions.models = rpcFailure
    expect((await scope.api.sessions.models(request({ sessionId: webSession }))).result.ok).toBe(false)
    base.sessions.models = originalModels
    base.host.describe = rpcFailure
    expect((await scope.api.host.describe(request({}))).result.ok).toBe(false)
    base.host.describe = originalHostDescribe
    base.agentPresets.list = rpcFailure
    expect((await scope.api.agentPresets.list(request({}))).result.ok).toBe(false)
    base.agentPresets.list = originalPresetList

    state.resumeError = 'resume failed'
    expect((await scope.api.sessions.prompt(request({ sessionId: webSession, mode: 'queue', content: [] }))).result)
      .toMatchObject({ ok: false, error: { message: 'resume failed' } })
    state.resumeError = undefined
    expect((await scope.api.sessions.create(request({}))).result.ok).toBe(true)
  })
})
