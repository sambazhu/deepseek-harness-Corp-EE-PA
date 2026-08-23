/** Enterprise WeCom private-chat channel over the official AI Bot WebSocket SDK. @module @deepseek-ai/dsh-channel-wecom */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { EnterpriseConversation, EnterpriseTurnResult } from '@deepseek-ai/dsh-enterprise-conversation'
import {
  EnterpriseDirectoryError,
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
} from '@deepseek-ai/dsh-enterprise-identity'
import { MessageId } from '@deepseek-ai/dsh-llm'
import type { TextMessage } from '@wecom/aibot-node-sdk'
import {
  WecomBotRuntime,
  type WecomBotSpec,
  type WecomMessageFrame,
  type WecomRuntimeOptions,
} from './runtime.ts'
import type { WecomBotConfig, WecomBotStatus } from './types.ts'

export type { WecomBotConfig, WecomBotStatus, WecomConnectionState } from './types.ts'
export { WecomBotRuntime } from './runtime.ts'

/** Enterprise WeCom channel plugin configuration. */
export interface Config {
  /** One or more bot connections; ids and remote bot ids must be unique. */
  readonly bots: readonly WecomBotConfig[]
  /** Identity-provider id owning encoded `(botId, userid)` subjects. */
  readonly identityProviderId?: string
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
const BOT_LOCAL_ID = /^[a-z][a-z0-9-]{0,63}$/u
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

const THINKING_REPLY = '正在思考中…'
const GROUP_UNSUPPORTED_REPLY = '企业员工助理暂不支持群聊，请在企业微信中与机器人私聊。'
const MESSAGE_UNSUPPORTED_REPLY = '企业员工助理当前仅支持私聊文本消息。'
const EMPTY_MESSAGE_REPLY = '请输入非空文本消息。'
const MESSAGE_TOO_LARGE_REPLY = '消息内容过长，请缩短后重试。'
const EMPLOYEE_UNBOUND_REPLY = '该企业微信账号尚未绑定企业员工助理，请联系管理员。'
const ASSISTANT_UNAVAILABLE_REPLY = '当前企业员工助理不可用，请联系管理员。'
const TURN_FAILED_REPLY = '消息处理失败，请稍后重试。'
const EMPTY_REPLY = '助理没有生成可发送的文本回复，请重试。'

/** Schemastery validator for {@link Config}. */
export const Config = z.object({
  bots: z.array(z.object({
    id: z.string().required(),
    botId: z.string().required(),
    secretRef: z.string().required(),
    assistantProfileId: z.string().required(),
    wsUrl: z.string(),
  })).default([]),
  identityProviderId: z.string().default('wecom'),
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
  readonly bots: readonly (WecomBotSpec & {
    readonly secretRefValue: CredentialRef
    readonly profileId: ReturnType<typeof assistantProfileId>
  })[]
  readonly identityProviderId: ReturnType<typeof identityProviderId>
  readonly runtime: WecomRuntimeOptions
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
  if (config.bots.length === 0) throw new TypeError('WeCom configuration requires at least one bot')
  const localIds = new Set<string>()
  const remoteIds = new Set<string>()
  const bots = config.bots.map((bot: WecomBotConfig) => {
    if (!BOT_LOCAL_ID.test(bot.id)) throw new TypeError(`WeCom bot id "${bot.id}" must match ${String(BOT_LOCAL_ID)}`)
    if (localIds.has(bot.id)) throw new TypeError(`duplicate WeCom bot id "${bot.id}"`)
    localIds.add(bot.id)
    const remoteBotId = requiredExternalId(bot.botId, 'botId')
    if (remoteIds.has(remoteBotId)) throw new TypeError('duplicate WeCom remote botId')
    remoteIds.add(remoteBotId)
    const wsUrl = websocketURL(bot.wsUrl)
    return Object.freeze({
      id: bot.id,
      botId: remoteBotId,
      secretRef: bot.secretRef,
      secretRefValue: credentialRef(bot.secretRef),
      assistantProfileId: bot.assistantProfileId,
      profileId: assistantProfileId(bot.assistantProfileId),
      ...(wsUrl === undefined ? {} : { wsUrl }),
    })
  })
  const maxReconnectAttempts = config.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS
  if (!Number.isSafeInteger(maxReconnectAttempts) || maxReconnectAttempts < 0) {
    throw new TypeError('WeCom maxReconnectAttempts must be a non-negative safe integer')
  }
  const maxReplyBytes = positiveSafeInteger(config.maxReplyBytes, DEFAULT_MAX_REPLY_BYTES, 'maxReplyBytes')
  if (maxReplyBytes > MAX_PROTOCOL_REPLY_BYTES) {
    throw new TypeError(`WeCom maxReplyBytes must not exceed ${MAX_PROTOCOL_REPLY_BYTES}`)
  }
  return Object.freeze({
    bots: Object.freeze(bots),
    identityProviderId: identityProviderId(config.identityProviderId ?? 'wecom'),
    runtime: Object.freeze({
      connectTimeoutMs: positiveSafeInteger(config.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS, 'connectTimeoutMs'),
      reconnectIntervalMs: positiveSafeInteger(config.reconnectIntervalMs, DEFAULT_RECONNECT_INTERVAL_MS, 'reconnectIntervalMs'),
      maxReconnectAttempts,
      maxAuthFailureAttempts: positiveSafeInteger(config.maxAuthFailureAttempts, DEFAULT_MAX_AUTH_FAILURE_ATTEMPTS, 'maxAuthFailureAttempts'),
      heartbeatIntervalMs: positiveSafeInteger(config.heartbeatIntervalMs, DEFAULT_HEARTBEAT_INTERVAL_MS, 'heartbeatIntervalMs'),
      requestTimeoutMs: positiveSafeInteger(config.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS, 'requestTimeoutMs'),
    }),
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

/** Multi-bot WeCom private-chat runtime over durable corporate routing. */
export class EnterpriseWecomChannels extends Service {
  static inject = ['credentials', 'enterpriseDirectory', 'enterpriseConversations']
  static Config = Config

  private readonly spec: ResolvedConfig
  private readonly shutdown = new AbortController()
  private readonly runtimes = new Map<string, WecomBotRuntime>()
  private readonly receiptTasks = new Map<string, Promise<void>>()
  private readonly conversationQueues = new Map<string, Promise<void>>()

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'enterpriseWecomChannels')
    this.spec = resolveConfig(config)
  }

  async* [Service.init](): AsyncGenerator<() => Promise<void>, void, void> {
    yield async () => {
      this.shutdown.abort(new Error('enterprise WeCom channel is stopping'))
      await Promise.all([...this.runtimes.values()].map(runtime => runtime.stop()))
      await Promise.allSettled([...this.receiptTasks.values(), ...this.conversationQueues.values()])
      this.runtimes.clear()
    }
    for (const bot of this.spec.bots) {
      const resolved = await this.ctx.credentials.resolve(bot.secretRefValue)
      if (resolved === undefined) throw new Error(`WeCom bot "${bot.id}" secret is not configured at ${bot.secretRef}`)
      const runtime = new WecomBotRuntime(bot, this.spec.runtime, {
        onMessage: (frame) => {
          void this.acceptFrame(runtime, frame).catch((error: unknown) => {
            this.ctx.logger.warn('WeCom bot "%s" failed to process an inbound frame', bot.id)
            this.ctx.logger.warn(error)
          })
        },
        onAuthenticated: () => {
          void this.recoverBot(runtime).catch((error: unknown) => {
            this.ctx.logger.warn('WeCom bot "%s" failed to recover pending receipts', bot.id)
            this.ctx.logger.warn(error)
          })
        },
      })
      this.runtimes.set(bot.id, runtime)
      await runtime.start(resolved.value, this.shutdown.signal)
    }
  }

  /**
   * Return credential-free status for every configured bot.
   * @returns immutable status snapshots in configuration order.
   */
  listStatuses(): readonly WecomBotStatus[] {
    return Object.freeze([...this.runtimes.values()].map(runtime => runtime.status))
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
