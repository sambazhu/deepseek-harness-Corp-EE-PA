import { EventEmitter } from 'node:events'
import { WSAuthFailureError, WSClient, WSReconnectExhaustedError } from '@wecom/aibot-node-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WecomBotRuntime, type WecomMessageFrame, type WecomRuntimeOptions } from '../src/runtime.ts'
import { callback, fixtureServer, waitFor, type FixtureServer } from './fixture.ts'

const options: WecomRuntimeOptions = {
  connectTimeoutMs: 2_000,
  reconnectIntervalMs: 1,
  maxReconnectAttempts: 1,
  maxAuthFailureAttempts: 1,
  heartbeatIntervalMs: 60_000,
  requestTimeoutMs: 2_000,
}

let wire: FixtureServer | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  if (wire === undefined) return
  for (const connection of wire.connections) connection.terminate()
  await new Promise<void>(resolve => wire?.server.close(() => { resolve() }))
  wire = undefined
})

function runtimeFor(url: string | undefined, callbacks: {
  readonly onMessage?: (frame: WecomMessageFrame) => void
  readonly onAuthenticated?: () => void
} = {}): WecomBotRuntime {
  return new WecomBotRuntime({
    id: 'employee-assistant',
    botId: 'bot-a',
    secretRef: 'WECOM_BOT_SECRET',
    assistantProfileId: '00000000-0000-4000-8000-000000000001',
    ...(url === undefined ? {} : { wsUrl: url }),
  }, options, {
    onMessage: callbacks.onMessage ?? (() => {}),
    onAuthenticated: callbacks.onAuthenticated ?? (() => {}),
  })
}

function clientOf(runtime: WecomBotRuntime): EventEmitter {
  const client = (runtime as unknown as { readonly client?: EventEmitter }).client
  if (client === undefined) throw new Error('runtime client is unavailable')
  return client
}

describe('WeCom SDK runtime', () => {
  it('connects, reports status, receives callbacks, and sends both reply forms', async () => {
    wire = await fixtureServer()
    const received = Promise.withResolvers<WecomMessageFrame>()
    let authenticated = 0
    const runtime = runtimeFor(wire.url, {
      onMessage: (frame) => { received.resolve(frame) },
      onAuthenticated: () => { authenticated += 1 },
    })
    expect(runtime.status).toEqual({ id: 'employee-assistant', state: 'stopped' })
    expect(() => runtime.sendMarkdown('user-a', 'before start')).toThrow('is not connected')

    await runtime.start('fixture-secret', new AbortController().signal)
    expect(authenticated).toBe(1)
    expect(runtime.status).toMatchObject({ id: 'employee-assistant', state: 'connected' })
    expect(typeof runtime.status.connectedAt).toBe('number')
    wire.connections[0]?.send(callback('callback-runtime', 'message-runtime'))
    const frame = await received.promise
    const streamId = runtime.createStreamId()
    expect(streamId).toMatch(/^stream_/u)
    await runtime.replyStream(frame, streamId, 'reply', true)
    await runtime.sendMarkdown('user-a', 'active')
    expect(wire.sent.map(item => item.cmd)).toEqual(['aibot_respond_msg', 'aibot_send_msg'])

    await runtime.stop()
    expect(runtime.status).toMatchObject({ id: 'employee-assistant', state: 'stopped' })
    expect(typeof runtime.status.connectedAt).toBe('number')
  })

  it('tracks disconnection, reconnection, transient error, and terminal error states', async () => {
    wire = await fixtureServer()
    const runtime = runtimeFor(wire.url)
    await runtime.start('fixture-secret', new AbortController().signal)
    const client = clientOf(runtime)

    client.emit('disconnected')
    expect(runtime.status.state).toBe('connecting')
    client.emit('reconnecting')
    expect(runtime.status.state).toBe('connecting')
    client.emit('error', new Error('transient'))
    expect(runtime.status).toMatchObject({ state: 'connecting', lastError: 'connection-error' })
    client.emit('authenticated')
    expect(runtime.status).toMatchObject({ state: 'connected' })
    client.emit('error', new WSReconnectExhaustedError(1))
    expect(runtime.status).toMatchObject({ state: 'failed', lastError: 'WSReconnectExhaustedError' })
    await runtime.stop()
  })

  it('ignores callbacks from a replaced client and messages after lifecycle abort', async () => {
    wire = await fixtureServer()
    let messages = 0
    const controller = new AbortController()
    const runtime = runtimeFor(wire.url, { onMessage: () => { messages += 1 } })
    await runtime.start('fixture-secret', controller.signal)
    const holder = runtime as unknown as { client?: EventEmitter }
    const client = clientOf(runtime)
    holder.client = new EventEmitter()
    client.emit('authenticated')
    client.emit('disconnected')
    client.emit('reconnecting')
    client.emit('error', new Error('stale'))
    holder.client = client

    controller.abort()
    wire.connections[0]?.send(callback('callback-aborted', 'message-aborted'))
    await new Promise<void>(resolve => setTimeout(resolve, 10))
    expect(messages).toBe(0)
    await runtime.stop()
  })

  it('rejects startup on terminal authentication failure', async () => {
    wire = await fixtureServer({ acknowledgeAuth: false })
    const runtime = runtimeFor(wire.url)
    const starting = runtime.start('bad-secret', new AbortController().signal)
    await waitFor(() => wire?.auth.length === 1)
    clientOf(runtime).emit('error', new WSAuthFailureError(1))
    await expect(starting).rejects.toBeInstanceOf(WSAuthFailureError)
    expect(runtime.status).toEqual({
      id: 'employee-assistant',
      state: 'failed',
      lastError: 'WSAuthFailureError',
    })
  })

  it('rejects startup at the authentication deadline', async () => {
    wire = await fixtureServer({ acknowledgeAuth: false })
    const runtime = new WecomBotRuntime({
      id: 'employee-assistant',
      botId: 'bot-a',
      secretRef: 'WECOM_BOT_SECRET',
      assistantProfileId: '00000000-0000-4000-8000-000000000001',
      wsUrl: wire.url,
    }, { ...options, connectTimeoutMs: 10 }, { onMessage: () => {}, onAuthenticated: () => {} })
    await expect(runtime.start('fixture-secret', new AbortController().signal)).rejects.toThrow('authentication timed out')
    expect(runtime.status).toMatchObject({ state: 'failed', lastError: 'Error' })
  })

  it.each([
    [new Error('stop requested'), 'stop requested'],
    ['stop requested', 'startup aborted'],
  ])('rejects pending startup when its lifecycle is aborted', async (reason, message) => {
    wire = await fixtureServer({ acknowledgeAuth: false })
    const runtime = runtimeFor(wire.url)
    const controller = new AbortController()
    const starting = runtime.start('fixture-secret', controller.signal)
    await waitFor(() => wire?.auth.length === 1)
    controller.abort(reason)
    await expect(starting).rejects.toThrow(message)
    expect(runtime.status).toEqual({ id: 'employee-assistant', state: 'stopped' })
  })

  it('honors an already aborted lifecycle before creating a client', async () => {
    const runtime = runtimeFor(undefined)
    const controller = new AbortController()
    controller.abort(new Error('already stopped'))
    await expect(runtime.start('fixture-secret', controller.signal)).rejects.toThrow('already stopped')
    expect(runtime.status).toEqual({ id: 'employee-assistant', state: 'stopped' })
  })

  it('normalizes a non-Error synchronous SDK connection failure', async () => {
    vi.spyOn(WSClient.prototype, 'connect').mockImplementation(() => { throw 'fixture failure' })
    const runtime = runtimeFor(undefined)
    await expect(runtime.start('fixture-secret', new AbortController().signal)).rejects.toBe('fixture failure')
    expect(runtime.status).toEqual({
      id: 'employee-assistant',
      state: 'failed',
      lastError: 'connection-failed',
    })
  })
})
