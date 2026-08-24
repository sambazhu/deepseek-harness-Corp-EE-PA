/** Public binding and status types for the enterprise WeCom channel. */

import type { EmployeeId, EnterpriseChannelAccountId } from '@deepseek-ai/dsh-enterprise-identity'

/** Employee request to register one personal WeCom AI Bot. */
export interface BindEmployeeWecomBotInput {
  /** Enterprise WeCom AI Bot id copied from the employee's bot setup. */
  readonly botId: string
  /** Bot secret accepted only by the credential write operation. */
  readonly secret: string
}

/** Observable connection state for one configured bot. */
export type WecomConnectionState = 'connecting' | 'connected' | 'failed' | 'stopped'

/** Credential-free operational status for one employee-owned bot. */
export interface WecomBotStatus {
  /** Employee that owns and may manage this bot. */
  readonly employeeId: EmployeeId
  /** Provider bot identity. */
  readonly botId: EnterpriseChannelAccountId
  /** Whether provider-side user verification is still pending. */
  readonly bindingState: 'pending' | 'active'
  /** Current connection lifecycle state. */
  readonly state: WecomConnectionState
  /** Last successful authentication time in Unix epoch milliseconds. */
  readonly connectedAt?: number
  /** Stable failure classification without SDK payloads or credentials. */
  readonly lastError?: string
}

/** Employee-only view used by the Web binding flow. */
export interface EmployeeWecomBindingView {
  /** Current bot status, absent before the employee registers a bot. */
  readonly status?: WecomBotStatus
  /** Short-lived code the employee must send to the pending bot. */
  readonly verificationCode?: string
  /** Absolute expiry of the current verification code. */
  readonly verificationExpiresAt?: number
}
