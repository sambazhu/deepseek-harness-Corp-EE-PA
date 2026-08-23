import { Context } from '@deepseek-ai/cordis'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InboundReceiptRecord } from '@deepseek-ai/dsh-enterprise-directory'
import {
  employeeId,
  enterpriseChannelAccountId,
  enterpriseChannelId,
  enterpriseIdentitySubject,
  enterpriseInboundMessageId,
  identitySubjectId,
} from '@deepseek-ai/dsh-enterprise-identity'
import EnterpriseWecomChannels, { wecomIdentitySubject, type Config } from '@deepseek-ai/dsh-channel-wecom'
import type { WecomBotRuntime, WecomMessageFrame } from '../src/runtime.ts'
import { callback, setupDirect, waitFor, type WecomHarness, type WireFrame } from './fixture.ts'

let active: WecomHarness | undefined

interface ChannelInternals {
  readonly runtimes: Map<string, WecomBotRuntime>
  readonly shutdown: AbortController
  readonly receiptTasks: Map<string, Promise<void>>
  readonly conversationQueues: Map<string, Promise<void>>
  enqueueConversation(runtime: WecomBotRuntime, receipt: InboundReceiptRecord, operation: () => Promise<void>): Promise<void>
  processReceipt(runtime: WecomBotRuntime, receipt: InboundReceiptRecord): Promise<InboundReceiptRecord>
  deliver(runtime: WecomBotRuntime, receipt: InboundReceiptRecord, stream?: {
    readonly frame: WecomMessageFrame
    readonly streamId: string
  }): Promise<void>
}

function internals(harness: WecomHarness): { readonly channel: ChannelInternals; readonly runtime: WecomBotRuntime } {
  const channel = harness.ctx.enterpriseWecomChannels as unknown as ChannelInternals
  const runtime = channel.runtimes.get('employee-assistant')
  if (runtime === undefined) throw new Error('fixture channel runtime is unavailable')
  return { channel, runtime }
}

function runtimeClient(runtime: WecomBotRuntime): EventEmitter {
  const client = (runtime as unknown as { readonly client?: EventEmitter }).client
  if (client === undefined) throw new Error('fixture SDK client is unavailable')
  return client
}

function streamOf(frame: WireFrame | undefined): { readonly content?: unknown; readonly finish?: unknown } | undefined {
  return frame?.body?.stream as { readonly content?: unknown; readonly finish?: unknown } | undefined
}

const unsupportedPrivateInputs: readonly (readonly [Record<string, unknown>, string])[] = [
  [{ msgtype: 'image' }, '企业员工助理当前仅支持私聊文本消息。'],
  [{ text: { content: '   ' } }, '请输入非空文本消息。'],
  [{ text: { content: 'too large' } }, '消息内容过长，请缩短后重试。'],
]

afterEach(async () => {
  await active?.dispose()
  active = undefined
})

describe('enterprise WeCom channel', () => {
  it('encodes bot-scoped employee subjects without treating userid as employeeId', () => {
    expect(wecomIdentitySubject('wecom', 'bot-a', 'user-a')).toEqual(enterpriseIdentitySubject(
      'wecom',
      '["bot-a","user-a"]',
    ))
    expect(wecomIdentitySubject('wecom', 'bot-b', 'user-a')).not.toEqual(
      wecomIdentitySubject('wecom', 'bot-a', 'user-a'),
    )
  })

  it('runs one FIFO employee turn and replays its final reply for a duplicate msgid', async () => {
    active = await setupDirect()
    const { ctx, socket, server, conversations } = active
    expect(server.auth[0]?.body).toMatchObject({ bot_id: 'bot-a', secret: 'fixture-secret' })
    socket.send(callback('callback-first', 'message-a'))
    await waitFor(() => server.sent.filter(frame => frame.cmd === 'aibot_respond_msg').length === 1)
    await conversations.entered.promise
    socket.send(callback('callback-duplicate', 'message-a'))
    await waitFor(() => server.sent.filter(frame => frame.cmd === 'aibot_respond_msg').length === 2)
    conversations.release.resolve(undefined)
    await waitFor(() => server.sent.filter(frame => frame.cmd === 'aibot_respond_msg'
      && streamOf(frame)?.finish === true).length === 2)

    const replies = server.sent.filter(frame => frame.cmd === 'aibot_respond_msg')
    expect(replies.map(frame => streamOf(frame))).toMatchObject([
      { content: '正在思考中…', finish: false },
      { content: '正在思考中…', finish: false },
      { content: 'answer:hello', finish: true },
      { content: 'answer:hello', finish: true },
    ])
    expect(conversations.runCalls).toBe(1)
    await expect(ctx.enterpriseDirectory.listPendingInboundReceipts(
      enterpriseChannelId('wecom'),
      enterpriseChannelAccountId('bot-a'),
    )).resolves.toEqual([])
  })

  it('rejects group messages before identity resolution or Agent admission', async () => {
    active = await setupDirect()
    const { socket, server, conversations } = active
    socket.send(callback('callback-group', 'message-group', { chattype: 'group', chatid: 'group-a' }))
    await waitFor(() => server.sent.length === 1)
    expect(streamOf(server.sent[0])).toMatchObject({
      content: '企业员工助理暂不支持群聊，请在企业微信中与机器人私聊。',
      finish: true,
    })
    expect(conversations.runCalls).toBe(0)
  })

  it.each(unsupportedPrivateInputs)('rejects unsupported private input before Agent admission', async (overrides, reply) => {
    active = await setupDirect({ channel: { maxInboundTextBytes: 5 } })
    const { socket, server, conversations } = active
    socket.send(callback(`callback-${String(reply.length)}`, `message-${String(reply.length)}`, overrides))
    await waitFor(() => server.sent.length === 1)
    expect(streamOf(server.sent[0])).toMatchObject({ content: reply, finish: true })
    expect(conversations.runCalls).toBe(0)
  })

  it('ignores frames for another bot', async () => {
    active = await setupDirect()
    active.socket.send(callback('callback-other', 'message-other', { aibotid: 'bot-b' }))
    await new Promise<void>(resolve => setTimeout(resolve, 20))
    expect(active.server.sent).toEqual([])
    expect(active.conversations.runCalls).toBe(0)
  })

  it.each([
    [{ bind: false }, '该企业微信账号尚未绑定企业员工助理，请联系管理员。'],
    [{ disabled: true }, '当前企业员工助理不可用，请联系管理员。'],
    [{ assign: false }, '当前企业员工助理不可用，请联系管理员。'],
  ])('fails closed when corporate routing is unavailable', async (options, reply) => {
    active = await setupDirect(options)
    active.socket.send(callback(`callback-${reply}`, `message-${reply}`))
    await waitFor(() => active?.server.sent.some(frame => streamOf(frame)?.finish === true) === true)
    const final = active.server.sent.find(frame => streamOf(frame)?.finish === true)
    expect(streamOf(final)).toMatchObject({ content: reply, finish: true })
    expect(active.conversations.runCalls).toBe(0)
  })

  it.each([
    [{ reason: { kind: 'interrupted' as const }, replyText: 'partial' }, '消息处理失败，请稍后重试。'],
    [{ reason: { kind: 'completed' as const }, omitReplyText: true }, '助理没有生成可发送的文本回复，请重试。'],
    [{ failure: new Error('fixture turn failure') }, '消息处理失败，请稍后重试。'],
  ])('turn failure becomes a durable user-facing reply', async (conversation, reply) => {
    active = await setupDirect({ conversation })
    active.socket.send(callback(`callback-${reply}`, `message-${reply}`))
    await active.conversations.entered.promise
    active.conversations.release.resolve(undefined)
    await waitFor(() => active?.server.sent.some(frame => streamOf(frame)?.finish === true) === true)
    const final = active.server.sent.find(frame => streamOf(frame)?.finish === true)
    expect(streamOf(final)).toMatchObject({ content: reply, finish: true })
  })

  it('cancels a turn at the configured reply deadline', async () => {
    active = await setupDirect({ channel: { replyTimeoutMs: 10 } })
    active.socket.send(callback('callback-timeout', 'message-timeout'))
    await waitFor(() => active?.server.sent.some(frame => streamOf(frame)?.finish === true) === true)
    const final = active.server.sent.find(frame => streamOf(frame)?.finish === true)
    expect(streamOf(final)).toMatchObject({ content: '消息处理失败，请稍后重试。', finish: true })
  })

  it('falls back to active delivery and splits replies at UTF-8 byte ceilings', async () => {
    active = await setupDirect({
      rejectResponseCount: 1,
      conversation: { replyText: 'abcdefghijk' },
      channel: { maxReplyBytes: 5 },
    })
    active.socket.send(callback('callback-chunks', 'message-chunks'))
    await active.conversations.entered.promise
    active.conversations.release.resolve(undefined)
    await waitFor(() => active?.server.sent.filter(frame => frame.cmd === 'aibot_send_msg').length === 3)
    expect(active.server.sent.filter(frame => frame.cmd === 'aibot_send_msg').map(frame => frame.body)).toEqual([
      { chatid: 'user-a', msgtype: 'markdown', markdown: { content: 'abcde' } },
      { chatid: 'user-a', msgtype: 'markdown', markdown: { content: 'fghij' } },
      { chatid: 'user-a', msgtype: 'markdown', markdown: { content: 'k' } },
    ])
  })

  it('replays an already replied receipt without another model turn', async () => {
    active = await setupDirect()
    active.socket.send(callback('callback-once', 'message-replied'))
    await active.conversations.entered.promise
    active.conversations.release.resolve(undefined)
    await waitFor(() => active?.server.sent.filter(frame => streamOf(frame)?.finish === true).length === 1)
    active.socket.send(callback('callback-again', 'message-replied'))
    await waitFor(() => active?.server.sent.filter(frame => streamOf(frame)?.finish === true).length === 2)
    expect(active.conversations.runCalls).toBe(1)
  })

  it('uses active delivery when replay progress cannot start', async () => {
    active = await setupDirect()
    active.socket.send(callback('callback-primary', 'message-active-replay'))
    await active.conversations.entered.promise
    active.conversations.release.resolve(undefined)
    await waitFor(() => active?.server.sent.some(frame => streamOf(frame)?.finish === true) === true)
    const { runtime } = internals(active)
    vi.spyOn(runtime, 'replyStream').mockRejectedValueOnce(new Error('fixture stream unavailable'))
    active.socket.send(callback('callback-replay', 'message-active-replay'))
    await waitFor(() => active?.server.sent.some(frame => frame.cmd === 'aibot_send_msg') === true)
    expect(active.conversations.runCalls).toBe(1)
  })

  it('fails closed if a concurrently awaited receipt disappears', async () => {
    active = await setupDirect()
    active.socket.send(callback('callback-primary', 'message-disappears'))
    await active.conversations.entered.promise
    active.socket.send(callback('callback-duplicate', 'message-disappears'))
    await waitFor(() => active?.server.sent.filter(frame => frame.cmd === 'aibot_respond_msg').length === 2)
    const get = vi.spyOn(active.ctx.enterpriseDirectory, 'getInboundReceipt').mockResolvedValueOnce(undefined)
    active.conversations.release.resolve(undefined)
    await waitFor(() => get.mock.calls.length === 1)
  })

  it('actively delivers a duplicate whose progress stream could not start', async () => {
    active = await setupDirect()
    active.socket.send(callback('callback-primary', 'message-active-concurrent'))
    await active.conversations.entered.promise
    const { runtime } = internals(active)
    const replyStream = vi.spyOn(runtime, 'replyStream').mockRejectedValueOnce(new Error('fixture duplicate stream unavailable'))
    active.socket.send(callback('callback-duplicate', 'message-active-concurrent'))
    await waitFor(() => replyStream.mock.calls.length === 1)
    active.conversations.release.resolve(undefined)
    await waitFor(() => active?.server.sent.some(frame => frame.cmd === 'aibot_send_msg') === true)
    expect(active.conversations.runCalls).toBe(1)
  })

  it('does not delete a receipt task replaced by a newer owner', async () => {
    active = await setupDirect()
    active.socket.send(callback('callback-replaced-task', 'message-replaced-task'))
    await active.conversations.entered.promise
    const { channel } = internals(active)
    channel.receiptTasks.set(JSON.stringify(['bot-a', 'message-replaced-task']), Promise.resolve())
    active.conversations.release.resolve(undefined)
    await waitFor(() => active?.server.sent.some(frame => streamOf(frame)?.finish === true) === true)
  })

  it('reports credential-free bot status', async () => {
    active = await setupDirect()
    const statuses = active.ctx.enterpriseWecomChannels.listStatuses()
    expect(statuses).toMatchObject([{ id: 'employee-assistant', state: 'connected' }])
    expect(typeof statuses[0]?.connectedAt).toBe('number')
  })

  it('refuses startup when a configured bot secret is absent', async () => {
    await expect(setupDirect({ missingSecret: true })).rejects.toThrow('secret is not configured')
  })

  it('logs unexpected inbound and recovery failures without unhandled rejection', async () => {
    active = await setupDirect()
    const accept = vi.spyOn(active.ctx.enterpriseDirectory, 'acceptInboundReceipt')
      .mockRejectedValueOnce(new Error('fixture admission failure'))
    active.socket.send(callback('callback-admission-failure', 'message-admission-failure'))
    await waitFor(() => accept.mock.calls.length === 1)

    const pending = vi.spyOn(active.ctx.enterpriseDirectory, 'listPendingInboundReceipts')
      .mockRejectedValueOnce(new Error('fixture recovery failure'))
    runtimeClient(internals(active).runtime).emit('authenticated')
    await waitFor(() => pending.mock.calls.length === 1)
  })

  it('recovers one admitted receipt after authentication and suppresses concurrent recovery', async () => {
    active = await setupDirect()
    const admitted = await active.ctx.enterpriseDirectory.acceptInboundReceipt({
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('message-recovery'),
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'recover me',
    })
    expect(admitted.created).toBe(true)
    const { channel, runtime } = internals(active)
    const client = runtimeClient(runtime)
    client.emit('authenticated')
    client.emit('authenticated')
    await active.conversations.entered.promise
    channel.receiptTasks.set(JSON.stringify(['bot-a', 'message-recovery']), Promise.resolve())
    active.conversations.release.resolve(undefined)
    await waitFor(() => active?.server.sent.some(frame => frame.cmd === 'aibot_send_msg') === true)
    expect(active.conversations.runCalls).toBe(1)
    await expect(active.ctx.enterpriseDirectory.listPendingInboundReceipts(
      enterpriseChannelId('wecom'),
      enterpriseChannelAccountId('bot-a'),
    )).resolves.toEqual([])

    await active.ctx.enterpriseDirectory.acceptInboundReceipt({
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('message-recovery-normal'),
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'recover normally',
    })
    client.emit('authenticated')
    await waitFor(() => active?.server.sent.filter(frame => frame.cmd === 'aibot_send_msg').length === 2)
  })

  it('pins defensive receipt-state failures at the channel boundary', async () => {
    active = await setupDirect()
    const { channel, runtime } = internals(active)
    const accepted = (await active.ctx.enterpriseDirectory.acceptInboundReceipt({
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('message-defensive'),
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'defensive',
    })).receipt
    await expect(channel.deliver(runtime, accepted)).rejects.toThrow('is not ready for delivery')
    await expect(channel.deliver(runtime, { ...accepted, state: 'failed', replyText: '' })).rejects.toThrow('empty reply')

    const get = vi.spyOn(active.ctx.enterpriseDirectory, 'getInboundReceipt').mockResolvedValueOnce(undefined)
    await expect(channel.processReceipt(runtime, accepted)).rejects.toThrow('disappeared')
    get.mockRestore()

    const failed = await active.ctx.enterpriseDirectory.failInboundReceipt({
      ...accepted,
      failureCode: 'fixture-terminal',
      replyText: 'terminal',
    })
    await expect(channel.processReceipt(runtime, failed)).resolves.toEqual(failed)
  })

  it.each(['mismatch', 'missing-route'] as const)('fails a corrupt processing receipt without Agent admission', async (kind) => {
    active = await setupDirect()
    const { channel, runtime } = internals(active)
    const accepted = (await active.ctx.enterpriseDirectory.acceptInboundReceipt({
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId(`message-${kind}`),
      senderSubjectId: identitySubjectId('user-a'),
      promptText: kind,
    })).receipt
    const principal = await active.ctx.enterpriseDirectory.resolvePrincipal(wecomIdentitySubject('wecom', 'bot-a', 'user-a'))
    if (principal === undefined) throw new Error('fixture principal is unavailable')
    const corrupt: InboundReceiptRecord = {
      ...accepted,
      state: 'processing',
      employeeId: kind === 'mismatch'
        ? employeeId('00000000-0000-4000-8000-000000000099')
        : principal.employeeId,
    }
    vi.spyOn(active.ctx.enterpriseDirectory, 'getInboundReceipt').mockResolvedValueOnce(corrupt)
    const failed = await channel.processReceipt(runtime, accepted)
    expect(failed).toMatchObject({
      state: 'failed',
      failureCode: kind === 'mismatch' ? 'assistant-unavailable' : 'processing-failed',
    })
    expect(active.conversations.runCalls).toBe(0)
  })

  it('propagates lifecycle shutdown through an in-flight Agent turn', async () => {
    active = await setupDirect()
    const { channel, runtime } = internals(active)
    const accepted = (await active.ctx.enterpriseDirectory.acceptInboundReceipt({
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('message-shutdown'),
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'shutdown',
    })).receipt
    const processing = channel.processReceipt(runtime, accepted)
    await active.conversations.entered.promise
    channel.shutdown.abort(new Error('fixture shutdown'))
    await expect(processing).rejects.toThrow('fixture shutdown')
  })

  it('continues a sender queue after the preceding operation rejects', async () => {
    active = await setupDirect()
    const { channel, runtime } = internals(active)
    const receipt = (await active.ctx.enterpriseDirectory.acceptInboundReceipt({
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('message-queue'),
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'queue',
    })).receipt
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const first = channel.enqueueConversation(runtime, receipt, async () => {
      entered.resolve(undefined)
      await release.promise
      throw new Error('fixture queue failure')
    })
    void first.catch(() => undefined)
    await entered.promise
    let secondRan = false
    const second = channel.enqueueConversation(runtime, receipt, () => {
      secondRan = true
      return Promise.resolve()
    })
    channel.conversationQueues.set(JSON.stringify(['bot-a', 'user-a']), Promise.resolve())
    release.resolve(undefined)
    await expect(first).rejects.toThrow('fixture queue failure')
    await second
    expect(secondRan).toBe(true)
  })
})

const validConfig = (override: Partial<Config> = {}): Config => ({
  bots: [{
    id: 'employee-assistant',
    botId: 'bot-a',
    secretRef: 'WECOM_BOT_SECRET',
    assistantProfileId: '00000000-0000-4000-8000-000000000001',
  }],
  ...override,
})

describe('enterprise WeCom channel configuration', () => {
  it.each([
    [validConfig({ bots: [] }), 'requires at least one bot'],
    [validConfig({ bots: [{ ...validConfig().bots[0]!, id: 'Invalid' }] }), 'must match'],
    [validConfig({ bots: [validConfig().bots[0]!, validConfig().bots[0]!] }), 'duplicate WeCom bot id'],
    [validConfig({ bots: [validConfig().bots[0]!, { ...validConfig().bots[0]!, id: 'second' }] }), 'duplicate WeCom remote botId'],
    [validConfig({ bots: [{ ...validConfig().bots[0]!, botId: ' bot-a' }] }), 'must be trimmed'],
    [validConfig({ bots: [{ ...validConfig().bots[0]!, botId: 'x'.repeat(513) }] }), 'at most 512'],
    [validConfig({ bots: [{ ...validConfig().bots[0]!, wsUrl: 'not a url' }] }), 'single-line absolute URL'],
    [validConfig({ bots: [{ ...validConfig().bots[0]!, wsUrl: 'ws://host\npath' }] }), 'single-line absolute URL'],
    [validConfig({ bots: [{ ...validConfig().bots[0]!, wsUrl: 'https://example.test' }] }), 'must use ws or wss'],
    [validConfig({ maxReconnectAttempts: -1 }), 'non-negative safe integer'],
    [validConfig({ maxReplyBytes: 20_481 }), 'must not exceed 20480'],
    [validConfig({ connectTimeoutMs: 0 }), 'connectTimeoutMs must be a positive safe integer'],
    [validConfig({ replyTimeoutMs: Number.POSITIVE_INFINITY }), 'replyTimeoutMs must be a positive safe integer'],
  ])('rejects invalid configuration at construction', (config, message) => {
    expect(() => new EnterpriseWecomChannels(new Context(), config)).toThrow(message)
  })

  it('accepts explicit SDK timing and secure WebSocket values', () => {
    expect(() => new EnterpriseWecomChannels(new Context(), validConfig({
      identityProviderId: 'wecom-corp',
      bots: [{ ...validConfig().bots[0]!, wsUrl: 'wss://example.test/socket' }],
      connectTimeoutMs: 1,
      replyTimeoutMs: 1,
      reconnectIntervalMs: 1,
      maxReconnectAttempts: 0,
      maxAuthFailureAttempts: 1,
      heartbeatIntervalMs: 1,
      requestTimeoutMs: 1,
      maxReplyBytes: 1,
      maxInboundTextBytes: 1,
    }))).not.toThrow()
  })
})
