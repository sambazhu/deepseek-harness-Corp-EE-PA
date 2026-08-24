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
import { WecomBotRuntime, type WecomMessageFrame } from '../src/runtime.ts'
import { callback, setupDirect, waitFor, type WecomHarness, type WireFrame } from './fixture.ts'

let active: WecomHarness | undefined

interface ChannelInternals {
  readonly runtimes: Map<string, { readonly runtime?: WecomBotRuntime }>
  readonly shutdown: AbortController
  readonly accountOperations: Map<string, Promise<void>>
  readonly receiptTasks: Map<string, Promise<void>>
  readonly conversationQueues: Map<string, Promise<void>>
  runtimeSpec(account: NonNullable<Awaited<ReturnType<Context['enterpriseDirectory']['getEmployeeChannelAccount']>>>): { readonly wsUrl?: string }
  statusOf(managed: { readonly account: NonNullable<Awaited<ReturnType<Context['enterpriseDirectory']['getEmployeeChannelAccount']>>> }): { readonly state: string }
  enqueueConversation(runtime: WecomBotRuntime, receipt: InboundReceiptRecord, operation: () => Promise<void>): Promise<void>
  processReceipt(runtime: WecomBotRuntime, receipt: InboundReceiptRecord): Promise<InboundReceiptRecord>
  deliver(runtime: WecomBotRuntime, receipt: InboundReceiptRecord, stream?: {
    readonly frame: WecomMessageFrame
    readonly streamId: string
  }): Promise<void>
}

function internals(harness: WecomHarness): { readonly channel: ChannelInternals; readonly runtime: WecomBotRuntime } {
  const channel = harness.ctx.enterpriseWecomChannels as unknown as ChannelInternals
  const runtime = channel.runtimes.get(harness.principal.employeeId)?.runtime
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

  it('activates a pending personal bot only after the Web employee sends its short-lived code', async () => {
    active = await setupDirect({ bind: false })
    const pending = await active.ctx.enterpriseWecomChannels.regenerateVerificationCode(active.principal)
    expect(pending.status).toMatchObject({ bindingState: 'pending', state: 'connected' })
    expect(pending.verificationCode).toMatch(/^\d{8}$/u)

    active.socket.send(callback('callback-wrong-code', 'message-wrong-code', { text: { content: 'hello' } }))
    await waitFor(() => active?.server.sent.length === 1)
    expect(streamOf(active.server.sent[0])).toMatchObject({
      content: '请先在企业员工助理 Web 页面完成机器人验证。',
      finish: true,
    })
    expect(active.conversations.runCalls).toBe(0)

    active.socket.send(callback('callback-code', 'message-code', {
      text: { content: `绑定 ${pending.verificationCode!}` },
    }))
    await waitFor(() => active?.server.sent.length === 2)
    expect(streamOf(active.server.sent[1])).toMatchObject({
      content: '企业微信机器人绑定成功，现在可以开始使用员工助理。',
      finish: true,
    })
    await expect(active.ctx.enterpriseWecomChannels.bindingView(active.principal)).resolves.toMatchObject({
      status: { bindingState: 'active', state: 'connected' },
    })
  })

  it('unbinds and registers the authenticated employee bot through the writable credential seam', async () => {
    active = await setupDirect()
    await active.ctx.enterpriseWecomChannels.unbind(active.principal)
    await expect(active.ctx.enterpriseWecomChannels.bindingView(active.principal)).resolves.toEqual({})

    const pending = await active.ctx.enterpriseWecomChannels.bind(active.principal, {
      botId: 'bot-a',
      secret: 'replacement-secret',
    })
    expect(pending).toMatchObject({
      status: { employeeId: active.principal.employeeId, botId: 'bot-a', bindingState: 'pending', state: 'connected' },
    })
    expect(pending.verificationCode).toMatch(/^\d{8}$/u)
    await waitFor(() => active?.server.auth.length === 2)
    expect(active.server.auth[1]?.body).toMatchObject({ bot_id: 'bot-a', secret: 'replacement-secret' })

    const reboundSocket = active.server.connections[1]
    if (reboundSocket === undefined) throw new Error('replacement fixture WebSocket was not connected')
    reboundSocket.send(callback('callback-rebind', 'message-rebind', {
      text: { content: `绑定 ${pending.verificationCode!}` },
    }))
    await waitFor(() => active?.server.sent.some(frame => streamOf(frame)?.content === '企业微信机器人绑定成功，现在可以开始使用员工助理。') === true)
  })

  it('validates self-service input and rolls back a failed credential write', async () => {
    active = await setupDirect()
    await active.ctx.enterpriseWecomChannels.unbind(active.principal)
    await expect(active.ctx.enterpriseWecomChannels.bind(active.principal, { botId: '', secret: 'secret' }))
      .rejects.toThrow(/botId must be trimmed/)
    await expect(active.ctx.enterpriseWecomChannels.bind(active.principal, { botId: 'bot-a', secret: ' secret ' }))
      .rejects.toThrow(/secret must be trimmed/)

    const set = vi.spyOn(active.ctx.credentials, 'set').mockRejectedValueOnce(new Error('credential store unavailable'))
    await expect(active.ctx.enterpriseWecomChannels.bind(active.principal, { botId: 'bot-a', secret: 'secret' }))
      .rejects.toThrow('credential store unavailable')
    expect(set).toHaveBeenCalledOnce()
    await expect(active.ctx.enterpriseDirectory.getEmployeeChannelAccount(
      enterpriseChannelId('wecom'),
      active.principal.employeeId,
    )).resolves.toBeUndefined()
  })

  it('rejects binding when the employee has no active channel profile assignment', async () => {
    active = await setupDirect({ assign: false })
    await active.ctx.enterpriseWecomChannels.unbind(active.principal)
    await expect(active.ctx.enterpriseWecomChannels.bind(active.principal, { botId: 'bot-a', secret: 'secret' }))
      .rejects.toMatchObject({ code: 'not-found' })
  })

  it('expires verification challenges and rejects invalid lifecycle actions', async () => {
    active = await setupDirect({ bind: false })
    await expect(active.ctx.enterpriseWecomChannels.bindingView(active.principal)).resolves.not.toHaveProperty('verificationCode')
    const pending = await active.ctx.enterpriseWecomChannels.regenerateVerificationCode(active.principal)
    const now = vi.spyOn(Date, 'now').mockReturnValue(pending.verificationExpiresAt!)
    await expect(active.ctx.enterpriseWecomChannels.bindingView(active.principal)).resolves.not.toHaveProperty('verificationCode')
    now.mockRestore()

    active.socket.send(callback('callback-activate-before-errors', 'message-activate-before-errors', {
      text: { content: `绑定 ${(await active.ctx.enterpriseWecomChannels.regenerateVerificationCode(active.principal)).verificationCode!}` },
    }))
    await waitFor(() => active?.server.sent.length === 1)
    await expect(active.ctx.enterpriseWecomChannels.regenerateVerificationCode(active.principal))
      .rejects.toMatchObject({ code: 'invalid-state' })
    await active.ctx.enterpriseWecomChannels.unbind(active.principal)
    await expect(active.ctx.enterpriseWecomChannels.regenerateVerificationCode(active.principal))
      .rejects.toMatchObject({ code: 'not-found' })
    await expect(active.ctx.enterpriseWecomChannels.retry(active.principal))
      .rejects.toMatchObject({ code: 'not-found' })
    await expect(active.ctx.enterpriseWecomChannels.unbind(active.principal)).resolves.toBeUndefined()
  })

  it('fails closed if durable account state loses its in-process runtime owner', async () => {
    active = await setupDirect()
    const channel = active.ctx.enterpriseWecomChannels as unknown as ChannelInternals
    const managed = channel.runtimes.get(active.principal.employeeId)
    if (managed === undefined) throw new Error('fixture managed runtime is unavailable')
    channel.runtimes.delete(active.principal.employeeId)
    await expect(active.ctx.enterpriseWecomChannels.bindingView(active.principal))
      .rejects.toMatchObject({ code: 'invalid-state' })
    channel.runtimes.set(active.principal.employeeId, managed)
  })

  it('isolates unavailable credentials and retry failures to the employee bot status', async () => {
    active = await setupDirect()
    const account = await active.ctx.enterpriseDirectory.getEmployeeChannelAccount(
      enterpriseChannelId('wecom'),
      active.principal.employeeId,
    )
    if (account === undefined) throw new Error('fixture employee bot account is unavailable')
    await active.ctx.credentials.unset(account.credentialRef)
    await expect(active.ctx.enterpriseWecomChannels.retry(active.principal)).resolves.toMatchObject({
      status: { state: 'failed', lastError: 'credential-unavailable' },
    })

    await active.ctx.credentials.set(account.credentialRef, 'fixture-secret')
    const start = vi.spyOn(WecomBotRuntime.prototype, 'start').mockRejectedValueOnce(new Error('fixture retry failure'))
    await expect(active.ctx.enterpriseWecomChannels.retry(active.principal)).resolves.toMatchObject({
      status: { state: 'failed', lastError: 'Error' },
    })
    start.mockRejectedValueOnce('fixture non-error retry failure')
    await expect(active.ctx.enterpriseWecomChannels.retry(active.principal)).resolves.toMatchObject({
      status: { state: 'failed', lastError: 'connection-failed' },
    })

    await active.ctx.credentials.unset(account.credentialRef)
    await active.ctx.enterpriseWecomChannels.retry(active.principal)
    const disposed = active
    active = undefined
    await disposed.dispose()
  })

  it('serializes retry and unbind for one employee without leaving an orphan runtime', async () => {
    active = await setupDirect()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(WecomBotRuntime.prototype, 'start').mockImplementationOnce(async () => {
      entered.resolve(undefined)
      await release.promise
    })

    const retry = active.ctx.enterpriseWecomChannels.retry(active.principal)
    await entered.promise
    const unbind = active.ctx.enterpriseWecomChannels.unbind(active.principal)
    const channel = active.ctx.enterpriseWecomChannels as unknown as ChannelInternals
    expect(channel.accountOperations.has(active.principal.employeeId)).toBe(true)
    release.resolve(undefined)
    await retry
    await unbind

    await expect(active.ctx.enterpriseWecomChannels.bindingView(active.principal)).resolves.toEqual({})
    expect(active.ctx.enterpriseWecomChannels.listStatuses()).toEqual([])
    expect(channel.runtimes.has(active.principal.employeeId)).toBe(false)
  })

  it('rejects new account operations after channel shutdown begins', async () => {
    active = await setupDirect()
    const channel = active.ctx.enterpriseWecomChannels as unknown as ChannelInternals
    channel.shutdown.abort(new Error('fixture account shutdown'))
    await expect(active.ctx.enterpriseWecomChannels.retry(active.principal))
      .rejects.toMatchObject({ code: 'invalid-state' })
  })

  it('rejects a queued account operation when shutdown overtakes it', async () => {
    active = await setupDirect()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(WecomBotRuntime.prototype, 'start').mockImplementationOnce(async () => {
      entered.resolve(undefined)
      await release.promise
    })
    const retry = active.ctx.enterpriseWecomChannels.retry(active.principal)
    await entered.promise
    const queued = active.ctx.enterpriseWecomChannels.unbind(active.principal)
    const channel = active.ctx.enterpriseWecomChannels as unknown as ChannelInternals
    channel.shutdown.abort(new Error('fixture queued shutdown'))
    release.resolve(undefined)
    await retry
    await expect(queued).rejects.toMatchObject({ code: 'invalid-state' })
  })

  it('continues the employee account queue after a preceding operation rejects', async () => {
    active = await setupDirect()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(active.ctx.credentials, 'resolve').mockImplementationOnce(async () => {
      entered.resolve(undefined)
      await release.promise
      throw new Error('fixture credential read failure')
    })
    const retry = active.ctx.enterpriseWecomChannels.retry(active.principal)
    await entered.promise
    const unbind = active.ctx.enterpriseWecomChannels.unbind(active.principal)
    release.resolve(undefined)
    await expect(retry).rejects.toThrow('fixture credential read failure')
    await expect(unbind).resolves.toBeUndefined()
    await expect(active.ctx.enterpriseWecomChannels.bindingView(active.principal)).resolves.toEqual({})
  })

  it('rejects an active bot message from a different provider-side userid', async () => {
    active = await setupDirect()
    active.socket.send(callback('callback-other-user', 'message-other-user', { from: { userid: 'user-b' } }))
    await waitFor(() => active?.server.sent.length === 1)
    expect(streamOf(active.server.sent[0])).toMatchObject({
      content: '该企业微信账号尚未绑定企业员工助理，请联系管理员。',
      finish: true,
    })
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
    expect(statuses).toMatchObject([{
      employeeId: active.principal.employeeId,
      botId: 'bot-a',
      bindingState: 'active',
      state: 'connected',
    }])
    expect(typeof statuses[0]?.connectedAt).toBe('number')
    const account = await active.ctx.enterpriseDirectory.getEmployeeChannelAccount(
      enterpriseChannelId('wecom'),
      active.principal.employeeId,
    )
    if (account === undefined) throw new Error('fixture employee bot account is unavailable')
    const defaultChannel = new EnterpriseWecomChannels(new Context(), validConfig()) as unknown as ChannelInternals
    expect(defaultChannel.runtimeSpec(account)).not.toHaveProperty('wsUrl')
    expect(defaultChannel.statusOf({ account })).toMatchObject({ state: 'stopped' })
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

  it('fails accepted receipts when the verified employee or bot account disappears', async () => {
    active = await setupDirect()
    const { channel, runtime } = internals(active)
    const first = (await active.ctx.enterpriseDirectory.acceptInboundReceipt({
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('message-missing-principal'),
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'missing principal',
    })).receipt
    const resolve = vi.spyOn(active.ctx.enterpriseDirectory, 'resolvePrincipal').mockResolvedValueOnce(undefined)
    await expect(channel.processReceipt(runtime, first)).resolves.toMatchObject({
      state: 'failed',
      failureCode: 'unbound-employee',
    })
    resolve.mockRestore()

    const second = (await active.ctx.enterpriseDirectory.acceptInboundReceipt({
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('message-missing-account'),
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'missing account',
    })).receipt
    vi.spyOn(active.ctx.enterpriseDirectory, 'getChannelAccount').mockResolvedValueOnce(undefined)
    await expect(channel.processReceipt(runtime, second)).resolves.toMatchObject({
      state: 'failed',
      failureCode: 'assistant-unavailable',
    })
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
  assistantProfileId: '00000000-0000-4000-8000-000000000001',
  ...override,
})

describe('enterprise WeCom channel configuration', () => {
  it.each([
    [validConfig({ wsUrl: 'not a url' }), 'single-line absolute URL'],
    [validConfig({ wsUrl: 'ws://host\npath' }), 'single-line absolute URL'],
    [validConfig({ wsUrl: 'https://example.test' }), 'must use ws or wss'],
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
      wsUrl: 'wss://example.test/socket',
      bindingCodeTtlMs: 1,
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
