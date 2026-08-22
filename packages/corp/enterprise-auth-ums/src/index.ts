/** UMS password authentication provider. @module @deepseek-ai/dsh-enterprise-auth-ums */

import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import EnterpriseAuthenticationProvider, {
  EnterpriseAuthenticationError,
  type EnterpriseAuthenticationGrant,
  type EnterprisePasswordCredentials,
} from '@deepseek-ai/dsh-enterprise-auth'
import { enterpriseIdentitySubject, type IdentityProviderId } from '@deepseek-ai/dsh-enterprise-identity'
import { z as wire } from 'zod'

/** UMS provider configuration. */
export interface Config {
  /** UMS gateway origin used to derive the standard gateway endpoints. */
  baseURL?: string
  /** Complete UMS password-token URL; configure together with `logoutEndpoint`. */
  tokenEndpoint?: string
  /** Complete UMS logout URL; configure together with `tokenEndpoint`. */
  logoutEndpoint?: string
  /** Stable deployment-local identity provider id. */
  providerId?: string
  /** UMS application client id. */
  clientId: string
  /** Credential reference resolving the UMS client secret. */
  clientSecretRef?: string
  /** Complete UMS request deadline in milliseconds. */
  timeoutMs?: number
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  baseURL: z.string(),
  tokenEndpoint: z.string(),
  logoutEndpoint: z.string(),
  providerId: z.string().default('ums'),
  clientId: z.string().required(),
  clientSecretRef: z.string().default('UMS_CLIENT_SECRET'),
  timeoutMs: z.natural().min(1).default(10_000),
})

interface ResolvedSpec {
  readonly tokenURL: string
  readonly logoutURL: string
  readonly providerId: IdentityProviderId
  readonly clientId: string
  readonly clientSecretRef: CredentialRef
  readonly timeoutMs: number
}

const envelopeSchema = wire.object({
  err_code: wire.union([wire.string(), wire.number()]),
  err_msg: wire.string(),
  data: wire.unknown().optional(),
})

const loginDataSchema = wire.object({
  access_token: wire.string().min(1),
  expires_in: wire.number().int().positive(),
  id: wire.string().trim().min(1),
  userAccount: wire.string().optional().nullable(),
  name: wire.string().optional().nullable(),
})

function parseHttpURL(value: string, field: 'baseURL' | 'tokenEndpoint' | 'logoutEndpoint'): URL {
  if (/[\r\n\u2028\u2029]/u.test(value)) {
    throw new TypeError(`UMS ${field} must be a single-line absolute URL`)
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TypeError(`UMS ${field} must be a single-line absolute URL`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError(`UMS ${field} must use http or https`)
  }
  return url
}

function derivedEndpoint(baseURL: URL, path: string): string {
  const base = new URL(baseURL)
  base.pathname = `${base.pathname.replace(/\/$/u, '')}${path}`
  base.search = ''
  base.hash = ''
  return base.href
}

function resolveSpec(config: Config): ResolvedSpec {
  const baseURL = config.baseURL === undefined ? undefined : parseHttpURL(config.baseURL, 'baseURL')
  const tokenURL = config.tokenEndpoint === undefined
    ? undefined
    : parseHttpURL(config.tokenEndpoint, 'tokenEndpoint').href
  const logoutURL = config.logoutEndpoint === undefined
    ? undefined
    : parseHttpURL(config.logoutEndpoint, 'logoutEndpoint').href
  if ((tokenURL === undefined) !== (logoutURL === undefined)) {
    throw new TypeError('UMS tokenEndpoint and logoutEndpoint must be configured together')
  }
  let resolvedTokenURL: string
  let resolvedLogoutURL: string
  if (tokenURL !== undefined && logoutURL !== undefined) {
    resolvedTokenURL = tokenURL
    resolvedLogoutURL = logoutURL
  } else if (baseURL !== undefined) {
    resolvedTokenURL = derivedEndpoint(baseURL, '/ums-service/oauth/token')
    resolvedLogoutURL = derivedEndpoint(baseURL, '/ums-service/oauth/logout')
  } else {
    throw new TypeError('UMS configuration requires baseURL or both tokenEndpoint and logoutEndpoint')
  }
  const provider = enterpriseIdentitySubject(config.providerId ?? 'ums', 'validation').providerId
  return Object.freeze({
    tokenURL: resolvedTokenURL,
    logoutURL: resolvedLogoutURL,
    providerId: provider,
    clientId: config.clientId,
    clientSecretRef: credentialRef(config.clientSecretRef ?? 'UMS_CLIENT_SECRET'),
    timeoutMs: config.timeoutMs ?? 10_000,
  })
}

function providerRejected(code: string | number, message: string): EnterpriseAuthenticationError {
  return new EnterpriseAuthenticationError(
    'provider-rejected',
    `UMS rejected authentication: ${message}`,
    code,
    message,
  )
}

/** UMS implementation of `ctx.enterpriseAuth`. */
export class UmsEnterpriseAuthenticationProvider extends EnterpriseAuthenticationProvider {
  static inject = ['credentials']
  private readonly spec: ResolvedSpec

  constructor(ctx: Context, public config: Config) {
    super(ctx)
    this.spec = resolveSpec(config)
  }

  private async postForm(url: string, body: URLSearchParams): Promise<unknown> {
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(this.spec.timeoutMs),
      })
    } catch (error: unknown) {
      throw new EnterpriseAuthenticationError(
        'provider-unavailable',
        `UMS request failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    try {
      return await response.json()
    } catch {
      throw new EnterpriseAuthenticationError('invalid-response', `UMS returned HTTP ${String(response.status)} with a non-JSON body`)
    }
  }

  private parseEnvelope(payload: unknown): wire.infer<typeof envelopeSchema> {
    const parsed = envelopeSchema.safeParse(payload)
    if (!parsed.success) {
      throw new EnterpriseAuthenticationError('invalid-response', 'UMS response is missing err_code or err_msg')
    }
    return parsed.data
  }

  private async logout(accessToken: string): Promise<void> {
    const envelope = this.parseEnvelope(await this.postForm(
      this.spec.logoutURL,
      new URLSearchParams({ access_token: accessToken }),
    ))
    if (String(envelope.err_code) !== '0') throw providerRejected(envelope.err_code, envelope.err_msg)
  }

  override async authenticatePassword(credentials: EnterprisePasswordCredentials): Promise<EnterpriseAuthenticationGrant> {
    const secret = await this.ctx.credentials.resolve(this.spec.clientSecretRef)
    if (secret === undefined) {
      throw new EnterpriseAuthenticationError(
        'credentials-unavailable',
        `UMS client secret reference "${this.spec.clientSecretRef}" is not configured`,
      )
    }
    const envelope = this.parseEnvelope(await this.postForm(
      this.spec.tokenURL,
      new URLSearchParams({
        client_id: this.spec.clientId,
        client_secret: secret.value,
        grant_type: 'password',
        username: credentials.username,
        password: credentials.password,
        sysCode: this.spec.clientId,
      }),
    ))
    if (String(envelope.err_code) !== '0') throw providerRejected(envelope.err_code, envelope.err_msg)
    const parsed = loginDataSchema.safeParse(envelope.data)
    if (!parsed.success) {
      throw new EnterpriseAuthenticationError('invalid-response', 'UMS successful response is missing access_token, expires_in, or stable user id')
    }
    const data = parsed.data
    const subject = enterpriseIdentitySubject(this.spec.providerId, data.id)
    return Object.freeze({
      subject,
      ...(data.userAccount == null ? {} : { account: data.userAccount }),
      ...(data.name == null ? {} : { displayName: data.name }),
      expiresAt: Date.now() + data.expires_in * 1000,
      logout: () => this.logout(data.access_token),
    })
  }
}

export default UmsEnterpriseAuthenticationProvider
