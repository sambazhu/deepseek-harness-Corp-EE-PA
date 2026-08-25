/** UMS password authentication provider. @module @deepseek-ai/dsh-enterprise-auth-ums */

import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import EnterpriseAuthenticationProvider, {
  EnterpriseAuthenticationError,
  type EnterpriseAuthenticationGrant,
  type EnterprisePasswordCredentials,
} from '@deepseek-ai/dsh-enterprise-auth'
import {
  enterpriseDepartmentId,
  enterpriseIdentitySubject,
  type EnterpriseDepartment,
  type EnterpriseEmployeeProfile,
  type IdentityProviderId,
} from '@deepseek-ai/dsh-enterprise-identity'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { z as wire } from 'zod'

/** UMS provider configuration. */
export interface Config {
  /** UMS gateway origin used to derive standard endpoints; omitted resolves `DSH_UMS_BASE_URL`. */
  baseURL?: string
  /** Complete password-token URL; omitted resolves `DSH_UMS_TOKEN_ENDPOINT`. */
  tokenEndpoint?: string
  /** Complete logout URL; omitted resolves `DSH_UMS_LOGOUT_ENDPOINT`. */
  logoutEndpoint?: string
  /** Complete personnel-query URL; omitted resolves `DSH_UMS_USER_ENDPOINT`. */
  userEndpoint?: string
  /** Complete root department-tree URL; omitted resolves `DSH_UMS_DEPARTMENT_TREE_ENDPOINT`. */
  departmentTreeEndpoint?: string
  /** Stable deployment-local identity provider id. */
  providerId?: string
  /** UMS application client id. */
  clientId: string
  /** Credential reference resolving the UMS client secret. */
  clientSecretRef?: string
  /** Complete UMS request deadline in milliseconds. */
  timeoutMs?: number
  /** Maximum personnel records requested while resolving the authenticated stable id. */
  profilePageSize?: number
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  baseURL: z.string(),
  tokenEndpoint: z.string(),
  logoutEndpoint: z.string(),
  userEndpoint: z.string(),
  departmentTreeEndpoint: z.string(),
  providerId: z.string().default('ums'),
  clientId: z.string().required(),
  clientSecretRef: z.string().default('UMS_CLIENT_SECRET'),
  timeoutMs: z.natural().min(1).default(10_000),
  profilePageSize: z.natural().min(1).max(1_000).default(100),
})

interface ProfileSpec {
  readonly userURL: string
  readonly departmentTreeURL: string
  readonly pageSize: number
}

interface ResolvedSpec {
  readonly tokenURL: string
  readonly logoutURL: string
  readonly providerId: IdentityProviderId
  readonly clientId: string
  readonly clientSecretRef: CredentialRef
  readonly timeoutMs: number
  readonly profile?: ProfileSpec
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

const userRecordSchema = wire.object({
  id: wire.string().trim().min(1).max(512),
  name: wire.string().trim().min(1).max(200).optional().nullable(),
  email: wire.string().trim().min(1).max(320).optional().nullable(),
  deptId: wire.string().trim().min(1).max(512).optional().nullable(),
  deptName: wire.string().trim().min(1).max(200).optional().nullable(),
})

const userPageSchema = wire.object({
  records: wire.array(userRecordSchema),
})

interface DepartmentData {
  readonly id: string
  readonly name: string
  readonly deptLevel: number
  readonly children: readonly DepartmentData[]
}

const departmentSchema: wire.ZodType<DepartmentData> = wire.lazy(() => wire.object({
  id: wire.string().trim().min(1).max(512),
  name: wire.string().trim().min(1).max(200),
  deptLevel: wire.number().int().positive(),
  children: wire.array(departmentSchema).default([]),
}))

const departmentTreeSchema = wire.array(departmentSchema)

type URLField = 'baseURL' | 'tokenEndpoint' | 'logoutEndpoint' | 'userEndpoint' | 'departmentTreeEndpoint'

const ENDPOINT_ENVIRONMENT = {
  baseURL: 'DSH_UMS_BASE_URL',
  tokenEndpoint: 'DSH_UMS_TOKEN_ENDPOINT',
  logoutEndpoint: 'DSH_UMS_LOGOUT_ENDPOINT',
  userEndpoint: 'DSH_UMS_USER_ENDPOINT',
  departmentTreeEndpoint: 'DSH_UMS_DEPARTMENT_TREE_ENDPOINT',
} as const satisfies Record<URLField, string>

function resolveEndpointEnvironment(ctx: Context, config: Config): Config {
  const environment = launchEnvironmentOf(ctx)
  const endpoint = (field: URLField): string | undefined => {
    const value = environment.get(ENDPOINT_ENVIRONMENT[field])?.value
    return value === undefined || value.length === 0 ? undefined : value
  }
  const {
    baseURL: configuredBaseURL,
    tokenEndpoint: configuredTokenEndpoint,
    logoutEndpoint: configuredLogoutEndpoint,
    userEndpoint: configuredUserEndpoint,
    departmentTreeEndpoint: configuredDepartmentTreeEndpoint,
    ...rest
  } = config
  const baseURL = configuredBaseURL ?? endpoint('baseURL')
  const tokenEndpoint = configuredTokenEndpoint ?? endpoint('tokenEndpoint')
  const logoutEndpoint = configuredLogoutEndpoint ?? endpoint('logoutEndpoint')
  const userEndpoint = configuredUserEndpoint ?? endpoint('userEndpoint')
  const departmentTreeEndpoint = configuredDepartmentTreeEndpoint ?? endpoint('departmentTreeEndpoint')
  return {
    ...rest,
    ...(baseURL === undefined ? {} : { baseURL }),
    ...(tokenEndpoint === undefined ? {} : { tokenEndpoint }),
    ...(logoutEndpoint === undefined ? {} : { logoutEndpoint }),
    ...(userEndpoint === undefined ? {} : { userEndpoint }),
    ...(departmentTreeEndpoint === undefined ? {} : { departmentTreeEndpoint }),
  }
}

function parseHttpURL(value: string, field: URLField): URL {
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
  const userURL = config.userEndpoint === undefined
    ? undefined
    : parseHttpURL(config.userEndpoint, 'userEndpoint').href
  const departmentTreeURL = config.departmentTreeEndpoint === undefined
    ? undefined
    : parseHttpURL(config.departmentTreeEndpoint, 'departmentTreeEndpoint').href
  if ((tokenURL === undefined) !== (logoutURL === undefined)) {
    throw new TypeError('UMS tokenEndpoint and logoutEndpoint must be configured together')
  }
  if ((userURL === undefined) !== (departmentTreeURL === undefined)) {
    throw new TypeError('UMS userEndpoint and departmentTreeEndpoint must be configured together')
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
  const profile = userURL !== undefined && departmentTreeURL !== undefined
    ? Object.freeze({ userURL, departmentTreeURL, pageSize: config.profilePageSize ?? 100 })
    : baseURL === undefined
      ? undefined
      : Object.freeze({
        userURL: derivedEndpoint(baseURL, '/ums-service/sys/user/v1/page'),
        departmentTreeURL: derivedEndpoint(baseURL, '/ums-service/sys/dept/v1/list/tree/0'),
        pageSize: config.profilePageSize ?? 100,
      })
  return Object.freeze({
    tokenURL: resolvedTokenURL,
    logoutURL: resolvedLogoutURL,
    providerId: provider,
    clientId: config.clientId,
    clientSecretRef: credentialRef(config.clientSecretRef ?? 'UMS_CLIENT_SECRET'),
    timeoutMs: config.timeoutMs ?? 10_000,
    ...(profile === undefined ? {} : { profile }),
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
    this.spec = resolveSpec(resolveEndpointEnvironment(ctx, config))
  }

  private async postForm(url: string, body: URLSearchParams): Promise<unknown> {
    return this.requestJSON(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body,
    })
  }

  private async requestJSON(url: string, init: RequestInit): Promise<unknown> {
    let response: Response
    try {
      response = await fetch(url, {
        ...init,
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

  private async fetchProfile(
    accessToken: string,
    stableId: string,
    account: string,
    loginDisplayName: string | null | undefined,
  ): Promise<EnterpriseEmployeeProfile | undefined> {
    const spec = this.spec.profile
    if (spec === undefined) return undefined
    try {
      const authorization = `Bearer ${accessToken}`
      const userEnvelope = this.parseEnvelope(await this.requestJSON(spec.userURL, {
        method: 'POST',
        headers: { accept: 'application/json', authorization, 'content-type': 'application/json' },
        body: JSON.stringify({
          userName: account,
          userStatus: 0,
          deptIdList: [],
          pageSize: spec.pageSize,
          pageNumber: 0,
        }),
      }))
      if (String(userEnvelope.err_code) !== '0') {
        throw new EnterpriseAuthenticationError(
          'provider-unavailable',
          `UMS personnel query failed: ${userEnvelope.err_msg}`,
          userEnvelope.err_code,
          userEnvelope.err_msg,
        )
      }
      const page = userPageSchema.safeParse(userEnvelope.data)
      if (!page.success) throw new EnterpriseAuthenticationError('invalid-response', 'UMS personnel response is missing records')
      const employee = page.data.records.find(record => record.id === stableId)
      if (employee === undefined) {
        throw new EnterpriseAuthenticationError('invalid-response', 'UMS personnel response does not contain the authenticated stable user id')
      }

      let departmentPath: readonly EnterpriseDepartment[] = Object.freeze([])
      if (employee.deptId != null) {
        const treeEnvelope = this.parseEnvelope(await this.requestJSON(spec.departmentTreeURL, {
          method: 'GET',
          headers: { accept: 'application/json', authorization },
        }))
        if (String(treeEnvelope.err_code) !== '0') {
          throw new EnterpriseAuthenticationError(
            'provider-unavailable',
            `UMS department query failed: ${treeEnvelope.err_msg}`,
            treeEnvelope.err_code,
            treeEnvelope.err_msg,
          )
        }
        const tree = departmentTreeSchema.safeParse(treeEnvelope.data)
        if (!tree.success) throw new EnterpriseAuthenticationError('invalid-response', 'UMS department response is not a valid tree')
        const found = findDepartmentPath(tree.data, employee.deptId)
        if (found === undefined) {
          throw new EnterpriseAuthenticationError('invalid-response', 'UMS department tree does not contain the employee department')
        }
        departmentPath = Object.freeze(found.map(department => Object.freeze({
          id: enterpriseDepartmentId(department.id),
          name: department.name,
          level: department.deptLevel,
        })))
      }

      const displayName = employee.name ?? loginDisplayName ?? undefined
      return Object.freeze({
        ...(displayName === undefined ? {} : { displayName }),
        ...(employee.email == null ? {} : { email: employee.email }),
        ...(employee.deptId == null ? {} : { departmentId: enterpriseDepartmentId(employee.deptId) }),
        ...(employee.deptName == null ? {} : { departmentName: employee.deptName }),
        departmentPath,
      })
    } catch (error: unknown) {
      /* v8 ignore next -- every provider and wire failure above is normalized; programmer faults must escape. */
      if (!(error instanceof EnterpriseAuthenticationError)) throw error
      this.ctx.logger.warn(error)
      return undefined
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
    const profile = await this.fetchProfile(
      data.access_token,
      data.id,
      data.userAccount ?? credentials.username,
      data.name,
    )
    return Object.freeze({
      subject,
      ...(data.userAccount == null ? {} : { account: data.userAccount }),
      ...(data.name == null ? {} : { displayName: data.name }),
      ...(profile === undefined ? {} : { profile }),
      expiresAt: Date.now() + data.expires_in * 1000,
      logout: () => this.logout(data.access_token),
    })
  }
}

function findDepartmentPath(
  departments: readonly DepartmentData[],
  targetId: string,
  ancestors: readonly DepartmentData[] = [],
): DepartmentData[] | undefined {
  for (const department of departments) {
    const path = [...ancestors, department]
    if (department.id === targetId) return path
    const nested = findDepartmentPath(department.children, targetId, path)
    if (nested !== undefined) return nested
  }
  return undefined
}

export default UmsEnterpriseAuthenticationProvider
