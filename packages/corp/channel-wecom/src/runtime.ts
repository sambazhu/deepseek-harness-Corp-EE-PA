/** Official WeCom SDK lifecycle wrapper with credential-free status reporting. */

import {
  generateReqId,
  WSAuthFailureError,
  WSClient,
  WSReconnectExhaustedError,
} from '@wecom/aibot-node-sdk'
import type { BaseMessage, SendMsgBody, WsFrame, WSClientOptions } from '@wecom/aibot-node-sdk'
import type { WecomConnectionState } from './types.ts'

const ignoreSDKLog = (): void => {}

/** Fully validated runtime values for one configured bot. */
export interface WecomBotSpec {
  readonly id: string
  readonly botId: string
  readonly secretRef: string
  readonly assistantProfileId: string
  readonly wsUrl?: string
}

/** SDK tuning resolved once at plugin load. */
export interface WecomRuntimeOptions {
  readonly connectTimeoutMs: number
  readonly reconnectIntervalMs: number
  readonly maxReconnectAttempts: number
  readonly maxAuthFailureAttempts: number
  readonly heartbeatIntervalMs: number
  readonly requestTimeoutMs: number
}

/** Validated inbound SDK frame used by the channel processor. */
export type WecomMessageFrame = WsFrame<BaseMessage>

/** Runtime callbacks owned by the channel service. */
export interface WecomRuntimeCallbacks {
  /** Process one authenticated inbound message frame. */
  readonly onMessage: (frame: WecomMessageFrame) => void
  /** Recover durable receipts whenever authentication becomes available. */
  readonly onAuthenticated: () => void
}

/** Credential-free transport-only status for one SDK client. */
export interface WecomRuntimeStatus {
  /** Current connection lifecycle state. */
  readonly state: WecomConnectionState
  /** Last successful authentication time in Unix epoch milliseconds. */
  readonly connectedAt?: number
  /** Stable failure classification without SDK payloads or credentials. */
  readonly lastError?: string
}

/** One live official-SDK connection and its quiescent stop boundary. */
export class WecomBotRuntime {
  private client: WSClient | undefined
  private state: WecomConnectionState = 'stopped'
  private connectedAt: number | undefined
  private lastError: string | undefined

  /**
   * @param spec - validated bot identity and profile assignment.
   * @param options - validated SDK timing and retry settings.
   * @param callbacks - channel-owned message and recovery dispatch.
   */
  constructor(
    readonly spec: WecomBotSpec,
    private readonly options: WecomRuntimeOptions,
    private readonly callbacks: WecomRuntimeCallbacks,
  ) {}

  /** Credential-free current status. */
  get status(): WecomRuntimeStatus {
    return Object.freeze({
      state: this.state,
      ...(this.connectedAt === undefined ? {} : { connectedAt: this.connectedAt }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    })
  }

  /**
   * Connect and wait for authenticated readiness.
   * @param secret - bot secret resolved for this connection attempt.
   * @param signal - plugin-lifecycle cancellation.
   */
  async start(secret: string, signal: AbortSignal): Promise<void> {
    await this.stop()
    signal.throwIfAborted()
    this.state = 'connecting'
    this.lastError = undefined
    const logger: NonNullable<WSClientOptions['logger']> = {
      debug: ignoreSDKLog,
      info: ignoreSDKLog,
      warn: ignoreSDKLog,
      error: ignoreSDKLog,
    }
    const client = new WSClient({
      botId: this.spec.botId,
      secret,
      logger,
      reconnectInterval: this.options.reconnectIntervalMs,
      maxReconnectAttempts: this.options.maxReconnectAttempts,
      maxAuthFailureAttempts: this.options.maxAuthFailureAttempts,
      heartbeatInterval: this.options.heartbeatIntervalMs,
      requestTimeout: this.options.requestTimeoutMs,
      ...(this.spec.wsUrl === undefined ? {} : { wsUrl: this.spec.wsUrl }),
    })
    this.client = client
    const ready = Promise.withResolvers<void>()
    let authenticated = false
    const onAuthenticated = (): void => {
      if (this.client !== client || signal.aborted) return
      authenticated = true
      this.state = 'connected'
      this.connectedAt = Date.now()
      this.lastError = undefined
      ready.resolve()
      this.callbacks.onAuthenticated()
    }
    const onDisconnected = (): void => {
      if (this.client !== client) return
      this.state = 'connecting'
    }
    const onReconnecting = (): void => {
      if (this.client !== client) return
      this.state = 'connecting'
    }
    const onError = (error: Error): void => {
      if (this.client !== client) return
      const terminal = error instanceof WSAuthFailureError || error instanceof WSReconnectExhaustedError
      this.lastError = terminal ? error.name : 'connection-error'
      if (!terminal) return
      this.state = 'failed'
      if (!authenticated) ready.reject(error)
    }
    const onMessage = (frame: WecomMessageFrame): void => {
      if (this.client === client && !signal.aborted) this.callbacks.onMessage(frame)
    }
    client.on('authenticated', onAuthenticated)
    client.on('disconnected', onDisconnected)
    client.on('reconnecting', onReconnecting)
    client.on('error', onError)
    client.on('message', onMessage)

    const timeout = setTimeout(() => {
      ready.reject(new Error(`WeCom bot "${this.spec.id}" authentication timed out`))
    }, this.options.connectTimeoutMs)
    const onAbort = (): void => {
      ready.reject(signal.reason instanceof Error ? signal.reason : new Error(`WeCom bot "${this.spec.id}" startup aborted`))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      client.connect()
      await ready.promise
    } catch (error: unknown) {
      this.client = undefined
      client.removeAllListeners()
      client.disconnect()
      this.state = signal.aborted ? 'stopped' : 'failed'
      this.lastError = signal.aborted ? undefined : error instanceof Error ? error.name : 'connection-failed'
      throw error
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', onAbort)
    }
  }

  /**
   * Start or finalize one reply stream against the inbound frame request id.
   * @param frame - exact inbound frame being answered.
   * @param streamId - stable stream identity across updates.
   * @param content - Markdown content.
   * @param finish - whether this update closes the provider stream.
   * @returns the provider acknowledgement frame.
   */
  replyStream(frame: WecomMessageFrame, streamId: string, content: string, finish: boolean): Promise<WsFrame> {
    const client = this.connectedClient()
    return client.replyStream(frame, streamId, content, finish)
  }

  /**
   * Mint an SDK-compatible stream identity.
   * @returns a fresh SDK request id.
   */
  createStreamId(): string {
    return generateReqId('stream')
  }

  /**
   * Send one active Markdown message to a private conversation.
   * @param conversationId - provider-local private conversation identity.
   * @param content - bounded Markdown content.
   * @returns the provider acknowledgement frame.
   */
  sendMarkdown(conversationId: string, content: string): Promise<WsFrame> {
    const body: SendMsgBody = { msgtype: 'markdown', markdown: { content } }
    return this.connectedClient().sendMessage(conversationId, body)
  }

  /** Disconnect the SDK client and remove every callback before returning. */
  stop(): Promise<void> {
    const client = this.client
    this.client = undefined
    try {
      client?.removeAllListeners()
      client?.disconnect()
    } finally {
      this.state = 'stopped'
    }
    return Promise.resolve()
  }

  private connectedClient(): WSClient {
    if (this.client === undefined || this.state !== 'connected') {
      throw new Error(`WeCom bot "${this.spec.id}" is not connected`)
    }
    return this.client
  }
}
