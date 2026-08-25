import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import CredentialProvider, { credentialRef, type CredentialInfo, type CredentialRef, type ResolvedCredential } from '@deepseek-ai/dsh-credentials'
import type { EnterpriseConversation, EnterpriseTurnResult, ResolveEnterpriseChannelConversationInput, RunEnterpriseTurnInput } from '@deepseek-ai/dsh-enterprise-conversation'
import { EnterpriseDirectoryError } from '@deepseek-ai/dsh-enterprise-directory'
import SqliteEnterpriseDirectory from '@deepseek-ai/dsh-enterprise-directory-sqlite'
import {
  employeeId,
  enterpriseChannelAccountId,
  enterpriseChannelId,
  enterpriseIdentitySubject,
  modelPolicyId,
  type AssistantProfileId,
  type EnterprisePrincipal,
} from '@deepseek-ai/dsh-enterprise-identity'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WebSocketServer, type WebSocket } from 'ws'
import EnterpriseWecomChannels, { wecomIdentitySubject, type Config as WecomChannelConfig } from '@deepseek-ai/dsh-channel-wecom'

/** Minimal WeCom WebSocket frame observed by the protocol fixture. */
export interface WireFrame {
  readonly cmd?: string
  readonly headers: { readonly req_id: string }
  readonly body?: Record<string, unknown>
}

export class FixtureCredentials extends CredentialProvider {
  private readonly values = new Map<CredentialRef, string>([[credentialRef('WECOM_BOT_SECRET'), 'fixture-secret']])
  constructor(ctx: Context, private readonly config: { readonly missing?: boolean } = {}) { super(ctx) }

  override resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const value = this.config.missing === true ? undefined : this.values.get(ref)
    return Promise.resolve(value === undefined ? undefined : { value, source: 'fixture' })
  }
  override describe(ref: CredentialRef): Promise<CredentialInfo> {
    return Promise.resolve({ configured: this.values.has(ref), ...(this.values.has(ref) ? { source: 'fixture' } : {}), writable: true })
  }
  override set(ref: CredentialRef, value: string): Promise<void> { this.values.set(ref, value); return Promise.resolve() }
  override unset(ref: CredentialRef): Promise<void> { this.values.delete(ref); return Promise.resolve() }
}

/** Deterministic corporate conversation Consumer for transport-only tests. */
export class FixtureConversations extends Service {
  static inject = ['enterpriseDirectory']
  runCalls = 0
  readonly inputs: RunEnterpriseTurnInput[] = []
  readonly entered = Promise.withResolvers<undefined>()
  readonly release = Promise.withResolvers<undefined>()

  constructor(ctx: Context, private readonly config: {
    readonly replyText?: string
    readonly omitReplyText?: boolean
    readonly reason?: EnterpriseTurnResult['reason']
    readonly failure?: Error
  } = {}) { super(ctx, 'enterpriseConversations') }

  async resolveChannelConversation(
    principal: EnterprisePrincipal,
    input: ResolveEnterpriseChannelConversationInput,
  ): Promise<EnterpriseConversation> {
    const assistant = await this.ctx.enterpriseDirectory.findEmployeeAssistant(principal.employeeId, input.assistantProfileId)
    if (assistant === undefined) throw new EnterpriseDirectoryError('not-found', 'fixture employee assistant is missing')
    const resolution = await this.ctx.enterpriseDirectory.reserveChannelConversation({
      sessionId: SessionId(`fixture-session-${String(this.runCalls + 1)}`),
      employeeAssistantId: assistant.id,
      channelId: input.channelId,
      channelAccountId: input.channelAccountId,
      channelConversationId: input.channelConversationId,
    })
    if (resolution.kind === 'reserved') resolution.commit()
    const sessionId = resolution.binding.sessionId
    const ownership = await this.ctx.enterpriseDirectory.getSessionOwnership(sessionId)
    if (ownership === undefined) throw new Error('fixture Session ownership is missing')
    return Object.freeze({ sessionId, ownership })
  }

  async runTurn(_principal: EnterprisePrincipal, id: SessionId, input: RunEnterpriseTurnInput): Promise<EnterpriseTurnResult> {
    this.runCalls += 1
    this.inputs.push(input)
    this.entered.resolve(undefined)
    const signal = input.signal
    if (signal === undefined) {
      await this.release.promise
    } else {
      let rejectAbort: ((reason: unknown) => void) | undefined
      const aborted = new Promise<void>((_resolve, reject) => { rejectAbort = reject })
      const onAbort = (): void => { rejectAbort?.(signal.reason) }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
      try {
        await Promise.race([this.release.promise, aborted])
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    }
    if (this.config.failure !== undefined) throw this.config.failure
    return Object.freeze({
      sessionId: id,
      userMessageId: input.userMessageId,
      reason: this.config.reason ?? { kind: 'completed' as const },
      ...(this.config.omitReplyText === true
        ? {}
        : this.config.replyText === undefined
          ? { replyText: `answer:${input.text}` }
          : { replyText: this.config.replyText }),
    })
  }

  cancel(): Promise<boolean> { return Promise.resolve(true) }
}

/** One official-SDK mock endpoint and its credential-free observations. */
export interface FixtureServer {
  readonly server: WebSocketServer
  readonly url: string
  readonly sent: WireFrame[]
  readonly auth: WireFrame[]
  readonly connections: WebSocket[]
}

/** Start one local endpoint speaking the official SDK acknowledgement protocol. */
export async function fixtureServer(options: {
  readonly acknowledgeAuth?: boolean
  readonly rejectResponseCount?: number
} = {}): Promise<FixtureServer> {
  const sent: WireFrame[] = []
  const auth: WireFrame[] = []
  const connections: WebSocket[] = []
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', (socket) => {
    connections.push(socket)
    socket.on('message', (data) => {
      const serialized = Array.isArray(data)
        ? Buffer.concat(data).toString('utf8')
        : data instanceof ArrayBuffer
          ? Buffer.from(data).toString('utf8')
          : data.toString('utf8')
      const frame = JSON.parse(serialized) as WireFrame
      if (frame.cmd === 'aibot_subscribe') {
        auth.push(frame)
        if (options.acknowledgeAuth === false) return
      } else {
        sent.push(frame)
      }
      const rejected = frame.cmd === 'aibot_respond_msg'
        && sent.filter(candidate => candidate.cmd === 'aibot_respond_msg').length <= (options.rejectResponseCount ?? 0)
      socket.send(JSON.stringify({
        headers: frame.headers,
        errcode: rejected ? 1 : 0,
        errmsg: rejected ? 'fixture rejected response' : 'ok',
      }))
    })
  })
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  return { server, url: `ws://127.0.0.1:${String(port)}`, sent, auth, connections }
}

/** Construct one private text callback frame. */
export function callback(reqId: string, messageId: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    cmd: 'aibot_msg_callback',
    headers: { req_id: reqId },
    body: {
      msgid: messageId,
      aibotid: 'bot-a',
      chattype: 'single',
      from: { userid: 'user-a' },
      msgtype: 'text',
      text: { content: 'hello' },
      ...overrides,
    },
  })
}

/** Complete transport harness with deterministic cleanup. */
export interface WecomHarness {
  readonly ctx: Context
  readonly socket: WebSocket
  readonly server: FixtureServer
  readonly conversations: FixtureConversations
  readonly principal: EnterprisePrincipal
  dispose(): Promise<void>
}

async function provision(ctx: Context, options: {
  readonly assign?: boolean
  readonly bind?: boolean
  readonly disabled?: boolean
}): Promise<{ readonly profileId: AssistantProfileId; readonly principal: EnterprisePrincipal }> {
  const employee = await ctx.enterpriseDirectory.createEmployee({ displayName: 'Employee A' })
  const profile = await ctx.enterpriseDirectory.createAssistantProfile({
    displayName: 'WeCom Assistant',
    agentPreset: 'standard',
    modelPolicyId: modelPolicyId('default'),
  })
  if (options.assign !== false) {
    await ctx.enterpriseDirectory.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
  }
  const account = await ctx.enterpriseDirectory.createEmployeeChannelAccount({
    employeeId: employee.id,
    channelId: enterpriseChannelId('wecom'),
    channelAccountId: enterpriseChannelAccountId('bot-a'),
    credentialRef: credentialRef('WECOM_BOT_SECRET'),
  })
  if (options.bind !== false) await ctx.enterpriseDirectory.activateEmployeeChannelAccount({
    employeeId: employee.id,
    channelId: account.channelId,
    channelAccountId: account.channelAccountId,
    subject: wecomIdentitySubject('wecom', 'bot-a', 'user-a'),
  })
  if (options.disabled === true) await ctx.enterpriseDirectory.setEmployeeStatus(employee.id, 'disabled')
  return {
    profileId: profile.id,
    principal: Object.freeze({
      employeeId: employeeId(employee.id),
      subject: enterpriseIdentitySubject('ums', 'fixture-user'),
      roles: Object.freeze(['employee' as const]),
    }),
  }
}

async function close(ctx: Context, wire: FixtureServer): Promise<void> {
  await ctx.fiber.dispose()
  for (const connection of wire.connections) connection.terminate()
  await new Promise<void>((resolve) => { wire.server.close(() => { resolve() }) })
}

function fixtureTenantRoot(ctx: Context): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-wecom-tenant-'))
  ctx.effect(() => () => { rmSync(root, { recursive: true, force: true }) })
  return join(root, 'tenants')
}

async function makeHarness(ctx: Context, wire: FixtureServer, principal: EnterprisePrincipal): Promise<WecomHarness> {
  const socket = wire.connections[0]
  if (socket === undefined) throw new Error('fixture WebSocket was not connected')
  let disposed = false
  return {
    ctx,
    socket,
    server: wire,
    conversations: ctx.enterpriseConversations as unknown as FixtureConversations,
    principal,
    async dispose() {
      if (disposed) return
      disposed = true
      await close(ctx, wire)
    },
  }
}

/** Mount the production channel directly over the real SQLite provider. */
export async function setupDirect(options: {
  readonly assign?: boolean
  readonly bind?: boolean
  readonly disabled?: boolean
  readonly missingSecret?: boolean
  readonly rejectResponseCount?: number
  readonly conversation?: ConstructorParameters<typeof FixtureConversations>[1]
  readonly channel?: Omit<Partial<WecomChannelConfig>, 'assistantProfileId'>
} = {}): Promise<WecomHarness> {
  const wire = await fixtureServer(options.rejectResponseCount === undefined
    ? {}
    : { rejectResponseCount: options.rejectResponseCount })
  const ctx = new Context()
  try {
    await ctx.plugin(FixtureCredentials, options.missingSecret === undefined ? {} : { missing: options.missingSecret })
    await ctx.plugin(SqliteEnterpriseDirectory, { path: ':memory:', tenantRoot: fixtureTenantRoot(ctx) })
    const { profileId, principal } = await provision(ctx, options)
    await ctx.plugin(FixtureConversations, options.conversation)
    await ctx.plugin(EnterpriseWecomChannels, {
      assistantProfileId: profileId,
      wsUrl: wire.url,
      connectTimeoutMs: 2_000,
      requestTimeoutMs: 2_000,
      heartbeatIntervalMs: 60_000,
      ...options.channel,
    })
    return await makeHarness(ctx, wire, principal)
  } catch (error: unknown) {
    await close(ctx, wire)
    throw error
  }
}

/** Boot the checked-in fixture composition and channel through the real Loader. */
export async function setupThroughLoader(
  configPath: string,
  options: { readonly bind?: boolean } = {},
): Promise<WecomHarness> {
  const wire = await fixtureServer()
  const ctx = new Context()
  try {
    const tenantRoot = fixtureTenantRoot(ctx)
    ctx.baseUrl = new URL('./', pathToFileURL(configPath)).href
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['fixture-credentials', FixtureCredentials],
      ['@deepseek-ai/dsh-enterprise-directory-sqlite', SqliteEnterpriseDirectory],
      ['fixture-conversations', FixtureConversations],
      ['@deepseek-ai/dsh-channel-wecom', EnterpriseWecomChannels],
    ])
    ctx.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (specifier.endsWith('/fixture-credentials.ts')) return FixtureCredentials
        if (specifier.endsWith('/fixture-conversations.ts')) return FixtureConversations
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof ctx.loader.internal>
    await ctx.loader.create({
      name: 'cordis:include',
      config: {
        path: pathToFileURL(configPath).href,
        patches: [{ id: 'directory', config: { path: ':memory:', tenantRoot } }],
      },
    })
    await ctx.loader.await()
    const { profileId, principal } = await provision(ctx, options)
    await ctx.loader.create({
      name: '@deepseek-ai/dsh-channel-wecom',
      config: {
        assistantProfileId: profileId,
        wsUrl: wire.url,
        connectTimeoutMs: 2_000,
        requestTimeoutMs: 2_000,
        heartbeatIntervalMs: 60_000,
      },
    })
    await ctx.loader.await()
    return await makeHarness(ctx, wire, principal)
  } catch (error: unknown) {
    await close(ctx, wire)
    throw error
  }
}

/** Wait for a deterministic protocol condition without fixed sleeps. */
export async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('WeCom fixture condition timed out')
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
}

/** Remove provider-minted stream ids from product-visible reply observations. */
export function normalizedReplies(frames: readonly WireFrame[]): unknown[] {
  return frames.map((frame) => {
    const stream = frame.body?.stream as Record<string, unknown> | undefined
    return {
      cmd: frame.cmd,
      body: stream === undefined ? frame.body : { ...frame.body, stream: { ...stream, id: '<dynamic>' } },
    }
  })
}
