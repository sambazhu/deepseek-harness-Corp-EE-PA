/**
 * Service Definition for authenticating corporate identities without exposing
 * provider credentials or access tokens to channel adapters.
 * @module @deepseek-ai/dsh-enterprise-auth
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { EnterpriseEmployeeProfile, EnterpriseIdentitySubject } from '@deepseek-ai/dsh-enterprise-identity'

/** Password authentication input accepted from a trusted channel transport. */
export interface EnterprisePasswordCredentials {
  /** Provider account name. */
  readonly username: string
  /** Provider password used only for this authentication operation. */
  readonly password: string
}

/** Authenticated provider identity and provider-owned logout capability. */
export interface EnterpriseAuthenticationGrant {
  /** Stable external identity resolved by the provider. */
  readonly subject: EnterpriseIdentitySubject
  /** Non-authoritative account label. */
  readonly account?: string
  /** Non-authoritative employee display name. */
  readonly displayName?: string
  /** Optional non-authoritative employee profile resolved during authentication. */
  readonly profile?: EnterpriseEmployeeProfile
  /** Absolute Unix epoch milliseconds after which the grant is invalid. */
  readonly expiresAt: number
  /** End the provider login represented by this grant. */
  logout(): Promise<void>
}

/** Stable authentication failure classifications. */
export type EnterpriseAuthenticationErrorCode =
  | 'credentials-unavailable'
  | 'invalid-response'
  | 'provider-rejected'
  | 'provider-unavailable'

/** Authentication failure with optional unmodified provider diagnostics. */
export class EnterpriseAuthenticationError extends Error {
  /**
   * @param code - stable Harness failure classification.
   * @param message - credential-free diagnostic.
   * @param providerCode - provider result code, when one was returned.
   * @param providerMessage - provider result message, when one was returned.
   */
  constructor(
    readonly code: EnterpriseAuthenticationErrorCode,
    message: string,
    readonly providerCode?: string | number,
    readonly providerMessage?: string,
  ) {
    super(message)
    this.name = 'EnterpriseAuthenticationError'
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterpriseAuth: EnterpriseAuthenticationProvider
  }
}

/** Corporate authentication Service Definition consumed by trusted channels. */
export abstract class EnterpriseAuthenticationProvider extends Service {
  constructor(ctx: Context) {
    super(ctx, 'enterpriseAuth')
  }

  /**
   * Authenticate one provider account with a password.
   * @param credentials - operation-local username and password.
   * @returns a provider grant whose provider credentials and access token remain internal.
   */
  abstract authenticatePassword(credentials: EnterprisePasswordCredentials): Promise<EnterpriseAuthenticationGrant>
}

export default EnterpriseAuthenticationProvider
