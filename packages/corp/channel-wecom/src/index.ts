/** Enterprise WeCom private-chat channel over the official AI Bot WebSocket SDK. @module @deepseek-ai/dsh-channel-wecom */

import { createHash, randomInt, randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { EnterpriseConversation, EnterpriseTurnResult } from '@deepseek-ai/dsh-enterprise-conversation'
import {
  EnterpriseDirectoryError,
  type EmployeeChannelAccountRecord,
  type InboundReceiptKey,
  type InboundReceiptRecord,
} from '@deepseek-ai/dsh-enterprise-directory'
import {
  assistantProfileId,
  enterpriseChannelAccountId,
  enterpriseChannelConversationId,
  enterpriseChannelId,
  enterpriseIdentitySubject,
  enterpriseInboundMessageId,
  identityProviderId,
  identitySubjectId,
  type EnterprisePrincipal,
} from '@deepseek-ai/dsh-enterprise-identity'
import { MessageId } from '@deepseek-ai/dsh-llm'
import type { TextMessage } from '@wecom/aibot-node-sdk'
import {
  WecomBotRuntime,
  type WecomBotSpec,
  type WecomMessageFrame,
  type WecomRuntimeOptions,
} from './runtime.ts'
import type {
  BindEmployeeWecomBotInput,
  EmployeeWecomBindingView,
  WecomBotStatus,
} from './types.ts'

export type {
  BindEmployeeWecomBotInput,
  EmployeeWecomBindingView,
  WecomBotStatus,
  WecomConnectionState,
} from './types.ts'
export { WecomBotRuntime } from './runtime.ts'

/** Enterprise WeCom channel plugin configuration. */
export interface Config {
  /** Administrator-owned assistant profile shared by Web and personal WeCom bots. */
  readonly assistantProfileId: string
  /** Identity-provider id owning encoded `(botId, userid)` subjects. */
  readonly identityProviderId?: string
  /** Optional private-deployment WebSocket URL for every employee bot. */
  readonly wsUrl?: string
  /** Lifetime of an employee's provider-side verification code. */
  readonly bindingCodeTtlMs?: number
  /** Deadline for one bot to authenticate during startup. */
  readonly connectTimeoutMs?: number
  /** Deadline for one accepted employee turn before cancellation. */
  readonly replyTimeoutMs?: number
  /** SDK reconnect base delay. */
  readonly reconnectIntervalMs?: number
  /** SDK reconnect attempts after a lost connection. */
  readonly maxReconnectAttempts?: number
  /** SDK authentication attempts before terminal failure. */
  readonly maxAuthFailureAttempts?: number
  /** SDK heartbeat interval. */
  readonly heartbeatIntervalMs?: number
  /** SDK request deadline. */
  readonly requestTimeoutMs?: number
  /** Maximum UTF-8 bytes in each outbound Markdown message. */
  readonly maxReplyBytes?: number
  /** Maximum UTF-8 bytes accepted from one private text frame. */
  readonly maxInboundTextBytes?: number
}

const CHANNEL_ID = enterpriseChannelId('wecom')
const MAX_EXTERNAL_ID_LENGTH = 512
const MAX_PROTOCOL_REPLY_BYTES = 20_480
const DEFAULT_CONNECT_TIMEOUT_MS = 20_000
const DEFAULT_REPLY_TIMEOUT_MS = 600_000
const DEFAULT_RECONNECT_INTERVAL_MS = 1_000
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 10
const DEFAULT_MAX_AUTH_FAILURE_ATTEMPTS = 5
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
const DEFAULT_MAX_REPLY_BYTES = 18_000
const DEFAULT_MAX_INBOUND_TEXT_BYTES = 20_480
const DEFAULT_BINDING_CODE_TTL_MS = 600_000

const THINKING_REPLY = '正在思考中…'
const GROUP_UNSUPPORTED_REPLY = '企业员工助理暂不支持群聊，请在企业微信中与机器人私聊。'
const MESSAGE_UNSUPPORTED_REPLY = '企业员工助理当前仅支持私聊文本消息。'
const EMPTY_MESSAGE_REPLY = '请输入非空文本消息。'
const MESSAGE_TOO_LARGE_REPLY = '消息内容过长，请缩短后重试。'
const EMPLOYEE_UNBOUND_REPLY = '该企业微信账号尚未绑定企业员工助理，请联系管理员。'
const BINDING_PENDING_REPLY = '请先在企业员工助理 Web 页面完成机器人验证。'
const BINDING_VERIFIED_REPLY = '企业微信机器人绑定成功，现在可以开始使用员工助理。'
const ASSISTANT_UNAVAILABLE_REPLY = '当前企业员工助理不可用，请联系管理员。'
const TURN_FAILED_REPLY = '消息处理失败，请稍后重试。'
const EMPTY_REPLY = '助理没有生成可发送的文本回复，请重试。'

/** Schemastery validator for {@link Config}. */
export const Config = z.object({
  assistantProfileId: z.string().required(),
  identityProviderId: z.string().default('wecom'),
  wsUrl: z.string(),
  bindingCodeTtlMs: z.number().step(1).min(1).default(DEFAULT_BINDING_CODE_TTL_MS),
  connectTimeoutMs: z.number().step(1).min(1).default(DEFAULT_CONNECT_TIMEOUT_MS),
  replyTimeoutMs: z.number().step(1).min(1).default(DEFAULT_REPLY_TIMEOUT_MS),
  reconnectIntervalMs: z.number().step(1).min(1).default(DEFAULT_RECONNECT_INTERVAL_MS),
  maxReconnectAttempts: z.number().step(1).min(0).default(DEFAULT_MAX_RECONNECT_ATTEMPTS),
  maxAuthFailureAttempts: z.number().step(1).min(1).default(DEFAULT_MAX_AUTH_FAILURE_ATTEMPTS),
  heartbeatIntervalMs: z.number().step(1).min(1).default(DEFAULT_HEARTBEAT_INTERVAL_MS),
  requestTimeoutMs: z.number().step(1).min(1).default(DEFAULT_REQUEST_TIMEOUT_MS),
  maxReplyBytes: z.number().step(1).min(1).max(MAX_PROTOCOL_REPLY_BYTES).default(DEFAULT_MAX_REPLY_BYTES),
  maxInboundTextBytes: z.number().step(1).min(1).default(DEFAULT_MAX_INBOUND_TEXT_BYTES),
})

interface ResolvedConfig {
  readonly profileId: ReturnType<typeof assistantProfileId>
  readonly wsUrl?: string
  readonly identityProviderId: ReturnType<typeof identityProviderId>
  readonly runtime: WecomRuntimeOptions
  readonly bindingCodeTtlMs: number
  readonly replyTimeoutMs: number
  readonly maxReplyBytes: number
  readonly maxInboundTextBytes: number
}

function requiredExternalId(value: string, field: string): string {
  if (value.length === 0 || value.length > MAX_EXTERNAL_ID_LENGTH || value.trim() !== value) {
    throw new TypeError(`WeCom ${field} must be trimmed, non-empty, and at most ${MAX_EXTERNAL_ID_LENGTH} characters`)
  }
  return value
}

function websocketURL(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (/[\r\n\u2028\u2029]/u.test(value)) throw new TypeError('WeCom wsUrl must be a single-line absolute URL')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TypeError('WeCom wsUrl must be a single-line absolute URL')
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new TypeError('WeCom wsUrl must use ws or wss')
  return url.href
}

function positiveSafeInteger(value: number | undefined, fallback: number, field: string): number {
  const resolved = value ?? fallback
  if (!Number.isSafeInteger(resolved) || resolved < 1) throw new TypeError(`WeCom ${field} must be a positive safe integer`)
  return resolved
}

function resolveConfig(config: Config): ResolvedConfig {
  const wsUrl = websocketURL(config.wsUrl)
  const maxReconnectAttempts = config.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS
  if (!Number.isSafeInteger(maxReconnectAttempts) || maxReconnectAttempts < 0) {
    throw new TypeError('WeCom maxReconnectAttempts must be a non-negative safe integer')
  }
  const maxReplyBytes = positiveSafeInteger(config.maxReplyBytes, DEFAULT_MAX_REPLY_BYTES, 'maxReplyBytes')
  if (maxReplyBytes > MAX_PROTOCOL_REPLY_BYTES) {
    throw new TypeError(`WeCom maxReplyBytes must not exceed ${MAX_PROTOCOL_REPLY_BYTES}`)
  }
  return Object.freeze({
    profileId: assistantProfileId(config.assistantProfileId),
    ...(wsUrl === undefined ? {} : { wsUrl }),
    identityProviderId: identityProviderId(config.identityProviderId ?? 'wecom'),
    runtime: Object.freeze({
      connectTimeoutMs: positiveSafeInteger(config.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS, 'connectTimeoutMs'),
      reconnectIntervalMs: positiveSafeInteger(config.reconnectIntervalMs, DEFAULT_RECONNECT_INTERVAL_MS, 'reconnectIntervalMs'),
      maxReconnectAttempts,
      maxAuthFailureAttempts: positiveSafeInteger(config.maxAuthFailureAttempts, DEFAULT_MAX_AUTH_FAILURE_ATTEMPTS, 'maxAuthFailureAttempts'),
      heartbeatIntervalMs: positiveSafeInteger(config.heartbeatIntervalMs, DEFAULT_HEARTBEAT_INTERVAL_MS, 'heartbeatIntervalMs'),
      requestTimeoutMs: positiveSafeInteger(config.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS, 'requestTimeoutMs'),
    }),
    bindingCodeTtlMs: positiveSafeInteger(config.bindingCodeTtlMs, DEFAULT_BINDING_CODE_TTL_MS, 'bindingCodeTtlMs'),
    replyTimeoutMs: positiveSafeInteger(config.replyTimeoutMs, DEFAULT_REPLY_TIMEOUT_MS, 'replyTimeoutMs'),
    maxReplyBytes,
    maxInboundTextBytes: positiveSafeInteger(config.maxInboundTextBytes, DEFAULT_MAX_INBOUND_TEXT_BYTES, 'maxInboundTextBytes'),
  })
}

/**
 * Construct the exact directory subject used for a WeCom bot/user binding.
 * @param providerId - configured identity-provider id.
 * @param botId - authenticated remote bot id.
 * @param userId - provider-local employee userid.
 * @returns the immutable external identity tuple.
 */
export function wecomIdentitySubject(providerId: string, botId: string, userId: string): ReturnType<typeof enterpriseIdentitySubject> {
  const account = enterpriseChannelAccountId(botId)
  const user = identitySubjectId(userId)
  return enterpriseIdentitySubject(providerId, JSON.stringify([account, user]))
}

function receiptKey(bot: WecomBotSpec, messageId: string): InboundReceiptKey {
  return Object.freeze({
    channelId: CHANNEL_ID,
    channelAccountId: enterpriseChannelAccountId(bot.botId),
    inboundMessageId: enterpriseInboundMessageId(messageId),
  })
}

function splitUtf8(text: string, maxBytes: number): string[] {
  const chunks: string[] = []
  let current = ''
  let bytes = 0
  for (const character of text) {
    const size = Buffer.byteLength(character)
    if (current.length > 0 && bytes + size > maxBytes) {
      chunks.push(current)
      current = character
      bytes = size
    } else {
      current += character
      bytes += size
    }
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterpriseWecomChannels: EnterpriseWecomChannels
  }
}

interface ManagedBotRuntime {
  account: EmployeeChannelAccountRecord
  runtime?: WecomBotRuntime
  startError?: string
}

interface VerificationChallenge {
  readonly code: string
  readonly expiresAt: number
}

function botSecretRef(employee: string, botId: string): CredentialRef {
  const digest = createHash('sha256').update(employee).update('\0').update(botId).digest('hex').slice(0, 24).toUpperCase()
  return credentialRef(`DSH_WECOM_BOT_SECRET_${digest}`)
}

/** Employee-owned WeCom private-chat runtime over durable corporate routing. */
export class EnterpriseWecomChannels extends Service {
  static inject = ['credentials', 'enterpriseDirectory', 'enterpriseConversations']
  static Config = Config

  private readonly spec: ResolvedConfig
  private readonly shutdown = new AbortController()
  private readonly runtimes = new Map<string, ManagedBotRuntime>()
  private readonly challenges = new Map<string, VerificationChallenge>()
  private readonly accountOperations = new Map<string, Promise<void>>()
  private readonly receiptTasks = new Map<string, Promise<void>>()
  private readonly conversationQueues = new Map<string, Promise<void>>()

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'enterpriseWecomChannels')
    this.spec = resolveConfig(config)
  }

  async* [Service.init](): AsyncGenerator<() => Promise<void>, void, void> {
    yield async () => {
      this.shutdown.abort(new Error('enterprise WeCom channel is stopping'))
      await Promise.allSettled([...this.accountOperations.values()])
      await Promise.all([...this.runtimes.values()].flatMap(managed => managed.runtime === undefined
        ? []
        : [managed.runtime.stop()]))
      await Promise.allSettled([...this.receiptTasks.values(), ...this.conversationQueues.values()])
      this.runtimes.clear()
      this.challenges.clear()
      this.accountOperations.clear()
    }
    const accounts = await this.ctx.enterpriseDirectory.listEmployeeChannelAccounts(CHANNEL_ID)
    const starts = accounts.map((account) => {
      const managed: ManagedBotRuntime = { account }
      this.runtimes.set(account.employeeId, managed)
      return this.startManaged(managed)
    })
    await Promise.all(starts)
  }

  private accountOperation<T>(employee: string, operation: () => Promise<T>): Promise<T> {
    if (this.shutdown.signal.aborted) {
      return Promise.reject(new EnterpriseDirectoryError('invalid-state', 'enterprise WeCom channel is stopping'))
    }
    const previous = this.accountOperations.get(employee) ?? Promise.resolve()
    const result = previous.then(async () => {
      if (this.shutdown.signal.aborted) {
        throw new EnterpriseDirectoryError('invalid-state', 'enterprise WeCom channel is stopping')
      }
      return operation()
    })
    const settled = result.then(() => undefined, () => undefined).finally(() => {
      if (this.accountOperations.get(employee) === settled) this.accountOperations.delete(employee)
    })
    this.accountOperations.set(employee, settled)
    return result
  }

  private runtimeSpec(account: EmployeeChannelAccountRecord): WecomBotSpec {
    return Object.freeze({
      id: account.employeeId,
      botId: account.channelAccountId,
      secretRef: account.credentialRef,
      assistantProfileId: this.spec.profileId,
      ...(this.spec.wsUrl === undefined ? {} : { wsUrl: this.spec.wsUrl }),
    })
  }

  private async startManaged(managed: ManagedBotRuntime): Promise<void> {
    await managed.runtime?.stop()
    delete managed.runtime
    delete managed.startError
    const resolved = await this.ctx.credentials.resolve(managed.account.credentialRef)
    if (resolved === undefined) {
      managed.startError = 'credential-unavailable'
      return
    }
    const bot = this.runtimeSpec(managed.account)
    const runtime = new WecomBotRuntime(bot, this.spec.runtime, {
      onMessage: (frame) => {
        void this.acceptFrame(runtime, frame).catch((error: unknown) => {
          this.ctx.logger.warn('employee WeCom bot "%s" failed to process an inbound frame', bot.id)
          this.ctx.logger.warn(error)
        })
      },
      onAuthenticated: () => {
        void this.recoverBot(runtime).catch((error: unknown) => {
          this.ctx.logger.warn('employee WeCom bot "%s" failed to recover pending receipts', bot.id)
          this.ctx.logger.warn(error)
        })
      },
    })
    managed.runtime = runtime
    try {
      await runtime.start(resolved.value, this.shutdown.signal)
    } catch (error: unknown) {
      /* v8 ignore next -- only teardown can abort this shared lifecycle while start is pending. */
      if (this.shutdown.signal.aborted) throw error
      managed.startError = error instanceof Error ? error.name : 'connection-failed'
    }
  }

  /**
   * Return credential-free status for every employee-owned bot.
   * @returns immutable status snapshots in durable account order.
   */
  listStatuses(): readonly WecomBotStatus[] {
    return Object.freeze([...this.runtimes.values()].map(managed => this.statusOf(managed)))
  }

  private statusOf(managed: ManagedBotRuntime): WecomBotStatus {
    const runtime = managed.runtime?.status
    const lastError = managed.startError ?? runtime?.lastError
    return Object.freeze({
      employeeId: managed.account.employeeId,
      botId: managed.account.channelAccountId,
      bindingState: managed.account.state,
      state: managed.startError === undefined
        ? (runtime?.state ?? 'stopped')
        : 'failed',
      ...(runtime?.connectedAt === undefined ? {} : { connectedAt: runtime.connectedAt }),
      ...(lastError === undefined ? {} : { lastError }),
    })
  }

  private challengeFor(employee: string): VerificationChallenge | undefined {
    const challenge = this.challenges.get(employee)
    if (challenge === undefined) return undefined
    if (Date.now() < challenge.expiresAt) return challenge
    this.challenges.delete(employee)
    return undefined
  }

  private issueChallenge(employee: string): VerificationChallenge {
    const challenge = Object.freeze({
      code: randomInt(0, 100_000_000).toString().padStart(8, '0'),
      expiresAt: Date.now() + this.spec.bindingCodeTtlMs,
    })
    this.challenges.set(employee, challenge)
    return challenge
  }

  /**
   * Read the authenticated employee's bot and current verification challenge.
   * @param principal - active employee resolved from a trusted Web session.
   * @returns employee-only binding state without credential values.
   */
  async bindingView(principal: EnterprisePrincipal): Promise<EmployeeWecomBindingView> {
    const account = await this.ctx.enterpriseDirectory.getEmployeeChannelAccount(CHANNEL_ID, principal.employeeId)
    if (account === undefined) return Object.freeze({})
    const managed = this.runtimes.get(principal.employeeId)
    if (managed === undefined) throw new EnterpriseDirectoryError('invalid-state', 'configured employee WeCom bot has no runtime owner')
    const challenge = account.state === 'pending' ? this.challengeFor(principal.employeeId) : undefined
    return Object.freeze({
      status: this.statusOf(managed),
      ...(challenge === undefined ? {} : { verificationCode: challenge.code, verificationExpiresAt: challenge.expiresAt }),
    })
  }

  /**
   * Register one personal bot for the authenticated employee and start its connection.
   * @param principal - active employee resolved from a trusted Web session.
   * @param input - provider bot id and operation-local secret.
   * @returns pending binding with a short-lived provider-side verification code.
   */
  bind(
    principal: EnterprisePrincipal,
    input: BindEmployeeWecomBotInput,
  ): Promise<EmployeeWecomBindingView> {
    return this.accountOperation(principal.employeeId, () => this.bindEmployeeBot(principal, input))
  }

  private async bindEmployeeBot(
    principal: EnterprisePrincipal,
    input: BindEmployeeWecomBotInput,
  ): Promise<EmployeeWecomBindingView> {
    const botId = enterpriseChannelAccountId(requiredExternalId(input.botId, 'botId'))
    if (input.secret.length === 0 || input.secret.trim() !== input.secret) {
      throw new TypeError('WeCom bot secret must be trimmed and non-empty')
    }
    const assistant = await this.ctx.enterpriseDirectory.findEmployeeAssistant(principal.employeeId, this.spec.profileId)
    if (assistant === undefined || assistant.status !== 'active') {
      throw new EnterpriseDirectoryError('not-found', 'employee has no active assignment for the WeCom assistant profile')
    }
    const ref = botSecretRef(principal.employeeId, botId)
    const account = await this.ctx.enterpriseDirectory.createEmployeeChannelAccount({
      employeeId: principal.employeeId,
      channelId: CHANNEL_ID,
      channelAccountId: botId,
      credentialRef: ref,
    })
    try {
      await this.ctx.credentials.set(ref, input.secret)
    } catch (error: unknown) {
      await this.ctx.enterpriseDirectory.removeEmployeeChannelAccount(CHANNEL_ID, principal.employeeId)
      throw error
    }
    const managed: ManagedBotRuntime = { account }
    this.runtimes.set(principal.employeeId, managed)
    this.issueChallenge(principal.employeeId)
    await this.startManaged(managed)
    return this.bindingView(principal)
  }

  /**
   * Mint a replacement verification code for the employee's pending bot.
   * @param principal - active employee resolved from a trusted Web session.
   * @returns refreshed employee-only binding state.
   */
  regenerateVerificationCode(
    principal: EnterprisePrincipal,
  ): Promise<EmployeeWecomBindingView> {
    return this.accountOperation(principal.employeeId, () => this.regenerateEmployeeCode(principal))
  }

  private async regenerateEmployeeCode(principal: EnterprisePrincipal): Promise<EmployeeWecomBindingView> {
    const account = await this.ctx.enterpriseDirectory.getEmployeeChannelAccount(CHANNEL_ID, principal.employeeId)
    if (account === undefined) throw new EnterpriseDirectoryError('not-found', 'employee WeCom bot is not configured')
    if (account.state !== 'pending') throw new EnterpriseDirectoryError('invalid-state', 'employee WeCom bot is already verified')
    this.issueChallenge(principal.employeeId)
    return this.bindingView(principal)
  }

  /**
   * Retry the authenticated employee's current bot connection.
   * @param principal - active employee resolved from a trusted Web session.
   * @returns current credential-free status after the attempt.
   */
  retry(
    principal: EnterprisePrincipal,
  ): Promise<EmployeeWecomBindingView> {
    return this.accountOperation(principal.employeeId, () => this.retryEmployeeBot(principal))
  }

  private async retryEmployeeBot(principal: EnterprisePrincipal): Promise<EmployeeWecomBindingView> {
    const managed = this.runtimes.get(principal.employeeId)
    if (managed === undefined) throw new EnterpriseDirectoryError('not-found', 'employee WeCom bot is not configured')
    await this.startManaged(managed)
    return this.bindingView(principal)
  }

  /**
   * Stop and remove the authenticated employee's bot and stored secret.
   * @param principal - active employee resolved from a trusted Web session.
   */
  unbind(
    principal: EnterprisePrincipal,
  ): Promise<void> {
    return this.accountOperation(principal.employeeId, () => this.unbindEmployeeBot(principal))
  }

  private async unbindEmployeeBot(principal: EnterprisePrincipal): Promise<void> {
    const managed = this.runtimes.get(principal.employeeId)
    await managed?.runtime?.stop()
    const removed = await this.ctx.enterpriseDirectory.removeEmployeeChannelAccount(CHANNEL_ID, principal.employeeId)
    this.runtimes.delete(principal.employeeId)
    this.challenges.delete(principal.employeeId)
    if (removed !== undefined) await this.ctx.credentials.unset(removed.credentialRef)
  }

  private async acceptFrame(runtime: WecomBotRuntime, frame: WecomMessageFrame): Promise<void> {
    const body = frame.body
    if (body === undefined || body.aibotid !== runtime.spec.botId) return
    if (body.chattype !== 'single') {
      await this.immediateReply(runtime, frame, GROUP_UNSUPPORTED_REPLY)
      return
    }
    if (body.msgtype !== 'text') {
      await this.immediateReply(runtime, frame, MESSAGE_UNSUPPORTED_REPLY)
      return
    }
    const text = (body as TextMessage).text.content
    if (text.trim().length === 0) {
      await this.immediateReply(runtime, frame, EMPTY_MESSAGE_REPLY)
      return
    }
    if (Buffer.byteLength(text) > this.spec.maxInboundTextBytes) {
      await this.immediateReply(runtime, frame, MESSAGE_TOO_LARGE_REPLY)
      return
    }
    const managed = this.runtimes.get(runtime.spec.id)
    /* v8 ignore next -- callbacks can race only with runtime replacement or disposal. */
    if (managed === undefined || managed.runtime !== runtime) return
    const subject = wecomIdentitySubject(this.spec.identityProviderId, runtime.spec.botId, body.from.userid)
    if (managed.account.state === 'pending') {
      const challenge = this.challengeFor(managed.account.employeeId)
      if (challenge === undefined || text.trim() !== `绑定 ${challenge.code}`) {
        await this.immediateReply(runtime, frame, BINDING_PENDING_REPLY)
        return
      }
      managed.account = await this.ctx.enterpriseDirectory.activateEmployeeChannelAccount({
        employeeId: managed.account.employeeId,
        channelId: CHANNEL_ID,
        channelAccountId: managed.account.channelAccountId,
        subject,
      })
      this.challenges.delete(managed.account.employeeId)
      await this.immediateReply(runtime, frame, BINDING_VERIFIED_REPLY)
      return
    }
    if (managed.account.subject?.providerId !== subject.providerId
      || managed.account.subject.subjectId !== subject.subjectId) {
      await this.immediateReply(runtime, frame, EMPLOYEE_UNBOUND_REPLY)
      return
    }
    const sender = identitySubjectId(body.from.userid)
    const key = receiptKey(runtime.spec, body.msgid)
    const accepted = await this.ctx.enterpriseDirectory.acceptInboundReceipt({
      ...key,
      senderSubjectId: sender,
      promptText: text,
    })
    const taskKey = JSON.stringify([key.channelAccountId, key.inboundMessageId])
    const existing = this.receiptTasks.get(taskKey)
    const streamId = runtime.createStreamId()
    let streamStarted = false
    try {
      await runtime.replyStream(frame, streamId, THINKING_REPLY, false)
      streamStarted = true
    } catch {
      // Final delivery falls back to an active private message.
    }
    if (accepted.receipt.state === 'replied') {
      await this.deliver(runtime, accepted.receipt, streamStarted ? { frame, streamId } : undefined)
      return
    }
    if (existing !== undefined) {
      await existing
      const terminal = await this.ctx.enterpriseDirectory.getInboundReceipt(key)
      if (terminal === undefined) throw new EnterpriseDirectoryError('invalid-state', `inbound receipt "${key.inboundMessageId}" disappeared`)
      await this.deliver(runtime, terminal, streamStarted ? { frame, streamId } : undefined)
      return
    }
    const task = this.enqueueConversation(runtime, accepted.receipt, async () => {
      const terminal = await this.processReceipt(runtime, accepted.receipt)
      await this.deliver(runtime, terminal, streamStarted ? { frame, streamId } : undefined)
    }).finally(() => {
      if (this.receiptTasks.get(taskKey) === task) this.receiptTasks.delete(taskKey)
    })
    this.receiptTasks.set(taskKey, task)
    await task
  }

  private enqueueConversation(runtime: WecomBotRuntime, receipt: InboundReceiptRecord, operation: () => Promise<void>): Promise<void> {
    const queueKey = JSON.stringify([runtime.spec.botId, receipt.senderSubjectId])
    const previous = this.conversationQueues.get(queueKey) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(operation).finally(() => {
      if (this.conversationQueues.get(queueKey) === current) this.conversationQueues.delete(queueKey)
    })
    this.conversationQueues.set(queueKey, current)
    return current
  }

  private async processReceipt(runtime: WecomBotRuntime, initial: InboundReceiptRecord): Promise<InboundReceiptRecord> {
    let receipt = await this.ctx.enterpriseDirectory.getInboundReceipt(initial)
    if (receipt === undefined) throw new EnterpriseDirectoryError('invalid-state', `inbound receipt "${initial.inboundMessageId}" disappeared`)
    if (receipt.state === 'completed' || receipt.state === 'failed' || receipt.state === 'replied') return receipt
    try {
      const subject = wecomIdentitySubject(this.spec.identityProviderId, runtime.spec.botId, receipt.senderSubjectId)
      const principal = await this.ctx.enterpriseDirectory.resolvePrincipal(subject)
      if (principal === undefined) {
        return await this.ctx.enterpriseDirectory.failInboundReceipt({
          ...receipt,
          failureCode: 'unbound-employee',
          replyText: EMPLOYEE_UNBOUND_REPLY,
        })
      }
      const account = await this.ctx.enterpriseDirectory.getChannelAccount(
        CHANNEL_ID,
        enterpriseChannelAccountId(runtime.spec.botId),
      )
      if (account === undefined || account.state !== 'active' || account.employeeId !== principal.employeeId
        || account.subject?.providerId !== subject.providerId || account.subject.subjectId !== subject.subjectId) {
        throw new EnterpriseDirectoryError('ownership-mismatch', 'WeCom sender disagrees with the employee-owned bot binding')
      }
      if (receipt.state === 'accepted') {
        const conversation = await this.resolveConversation(runtime, receipt, principal)
        receipt = await this.ctx.enterpriseDirectory.routeInboundReceipt({
          ...receipt,
          employeeId: principal.employeeId,
          sessionId: conversation.sessionId,
          userMessageId: MessageId(randomUUID()),
        })
      } else if (receipt.employeeId !== principal.employeeId) {
        throw new EnterpriseDirectoryError('ownership-mismatch', 'inbound receipt employee disagrees with the authenticated WeCom binding')
      }
      if (receipt.sessionId === undefined || receipt.userMessageId === undefined) {
        throw new EnterpriseDirectoryError('invalid-state', 'processing inbound receipt has no Session or user message identity')
      }
      const timeout = AbortSignal.timeout(this.spec.replyTimeoutMs)
      const signal = AbortSignal.any([this.shutdown.signal, timeout])
      let result: EnterpriseTurnResult
      try {
        result = await this.ctx.enterpriseConversations.runTurn(principal, receipt.sessionId, {
          userMessageId: receipt.userMessageId,
          text: receipt.promptText,
          signal,
        })
      } catch (error: unknown) {
        if (this.shutdown.signal.aborted) throw error
        if (timeout.aborted) {
          await this.ctx.enterpriseConversations.cancel(principal, receipt.sessionId)
          return await this.ctx.enterpriseDirectory.failInboundReceipt({
            ...receipt,
            failureCode: 'turn-timeout',
            replyText: TURN_FAILED_REPLY,
          })
        }
        throw error
      }
      if ((result.reason.kind === 'completed' || result.reason.kind === 'max-tokens')
        && result.replyText !== undefined) {
        return await this.ctx.enterpriseDirectory.completeInboundReceipt({ ...receipt, replyText: result.replyText })
      }
      return await this.ctx.enterpriseDirectory.failInboundReceipt({
        ...receipt,
        failureCode: result.replyText === undefined ? 'empty-reply' : `turn-${result.reason.kind}`,
        replyText: result.replyText === undefined ? EMPTY_REPLY : TURN_FAILED_REPLY,
      })
    } catch (error: unknown) {
      if (this.shutdown.signal.aborted) throw error
      const failure = error instanceof EnterpriseDirectoryError
        && (error.code === 'disabled' || error.code === 'not-found' || error.code === 'ownership-mismatch')
        ? { code: 'assistant-unavailable', reply: ASSISTANT_UNAVAILABLE_REPLY }
        : { code: 'processing-failed', reply: TURN_FAILED_REPLY }
      return await this.ctx.enterpriseDirectory.failInboundReceipt({
        ...receipt,
        failureCode: failure.code,
        replyText: failure.reply,
      })
    }
  }

  private resolveConversation(
    runtime: WecomBotRuntime,
    receipt: InboundReceiptRecord,
    principal: NonNullable<Awaited<ReturnType<Context['enterpriseDirectory']['resolvePrincipal']>>>,
  ): Promise<EnterpriseConversation> {
    return this.ctx.enterpriseConversations.resolveChannelConversation(principal, {
      assistantProfileId: assistantProfileId(runtime.spec.assistantProfileId),
      channelId: CHANNEL_ID,
      channelAccountId: enterpriseChannelAccountId(runtime.spec.botId),
      channelConversationId: enterpriseChannelConversationId(receipt.senderSubjectId),
    })
  }

  private async deliver(
    runtime: WecomBotRuntime,
    receipt: InboundReceiptRecord,
    stream?: { readonly frame: WecomMessageFrame; readonly streamId: string },
  ): Promise<void> {
    if ((receipt.state !== 'completed' && receipt.state !== 'failed' && receipt.state !== 'replied')
      || receipt.replyText === undefined) {
      throw new EnterpriseDirectoryError('invalid-state', `inbound receipt "${receipt.inboundMessageId}" is not ready for delivery`)
    }
    const chunks = splitUtf8(receipt.replyText, this.spec.maxReplyBytes)
    const firstChunk = chunks[0]
    if (firstChunk === undefined) throw new EnterpriseDirectoryError('invalid-state', 'terminal inbound receipt has an empty reply')
    let offset = 0
    if (stream !== undefined) {
      try {
        await runtime.replyStream(stream.frame, stream.streamId, firstChunk, true)
        offset = 1
      } catch {
        // Active private delivery below remains retryable through the receipt.
      }
    }
    for (const chunk of chunks.slice(offset)) await runtime.sendMarkdown(receipt.senderSubjectId, chunk)
    if (receipt.state !== 'replied') await this.ctx.enterpriseDirectory.markInboundReceiptReplied(receipt)
  }

  private async immediateReply(runtime: WecomBotRuntime, frame: WecomMessageFrame, text: string): Promise<void> {
    const streamId = runtime.createStreamId()
    await runtime.replyStream(frame, streamId, text, true)
  }

  private async recoverBot(runtime: WecomBotRuntime): Promise<void> {
    const pending = await this.ctx.enterpriseDirectory.listPendingInboundReceipts(
      CHANNEL_ID,
      enterpriseChannelAccountId(runtime.spec.botId),
    )
    await Promise.all(pending.map(async (receipt) => {
      const taskKey = JSON.stringify([receipt.channelAccountId, receipt.inboundMessageId])
      if (this.receiptTasks.has(taskKey)) return
      const task = this.enqueueConversation(runtime, receipt, async () => {
        const terminal = await this.processReceipt(runtime, receipt)
        await this.deliver(runtime, terminal)
      }).finally(() => {
        if (this.receiptTasks.get(taskKey) === task) this.receiptTasks.delete(taskKey)
      })
      this.receiptTasks.set(taskKey, task)
      await task
    }))
  }
}

export default EnterpriseWecomChannels
