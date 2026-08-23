/** Public configuration and status types for the enterprise WeCom channel. */

/** One administrator-configured WeCom AI Bot connection. */
export interface WecomBotConfig {
  /** Deployment-local symbolic name used only in status and diagnostics. */
  readonly id: string
  /** Enterprise WeCom AI Bot id used for WebSocket authentication. */
  readonly botId: string
  /** Credential reference resolving the bot secret. */
  readonly secretRef: string
  /** Administrator-owned assistant profile assigned to this bot. */
  readonly assistantProfileId: string
  /** Optional private-deployment WebSocket URL. */
  readonly wsUrl?: string
}

/** Observable connection state for one configured bot. */
export type WecomConnectionState = 'connecting' | 'connected' | 'failed' | 'stopped'

/** Credential-free operational status for one configured bot. */
export interface WecomBotStatus {
  /** Deployment-local bot name. */
  readonly id: string
  /** Current connection lifecycle state. */
  readonly state: WecomConnectionState
  /** Last successful authentication time in Unix epoch milliseconds. */
  readonly connectedAt?: number
  /** Stable failure classification without SDK payloads or credentials. */
  readonly lastError?: string
}
