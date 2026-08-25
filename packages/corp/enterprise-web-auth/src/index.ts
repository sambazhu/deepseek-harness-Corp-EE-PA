/** UMS-authenticated Web session and login routes. @module @deepseek-ai/dsh-enterprise-web-auth */

import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  EnterpriseAuthenticationError,
  type EnterpriseAuthenticationGrant,
} from '@deepseek-ai/dsh-enterprise-auth'
import {
  EnterpriseDirectoryError,
  type EmployeeProfileRecord,
  type EnterprisePrincipal,
} from '@deepseek-ai/dsh-enterprise-directory'
import type { EnterpriseIdentitySubject } from '@deepseek-ai/dsh-enterprise-identity'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { renderLoginPage } from './page.ts'

const COOKIE_NAME = 'dsh_corp_session'
const LOGIN_PAGE_PATH = '/corp/login'
const LOGIN_ACTION_PATH = '/corp/auth/login'
const LOGOUT_PATH = '/corp/auth/logout'
const SESSION_PATH = '/corp/auth/session'
const MAX_LOGIN_BODY_BYTES = 16 * 1024

/** Enterprise Web authentication configuration. */
export interface Config {
  /** Whether a first successful UMS login atomically provisions an employee. */
  provisionUnknownEmployees?: boolean
  /** Maximum local Web login lifetime in seconds, also capped by the UMS grant. */
  sessionMaxAgeSeconds?: number
  /** Whether the browser cookie carries the Secure attribute. */
  secureCookie?: boolean
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  provisionUnknownEmployees: z.boolean().default(true),
  sessionMaxAgeSeconds: z.natural().min(60).default(28_800),
  secureCookie: z.boolean().default(false),
})

interface WebSessionRecord {
  readonly subject: EnterpriseIdentitySubject
  readonly grant: EnterpriseAuthenticationGrant
  readonly expiresAt: number
}

/** Authenticated employee information exposed to the corporate Web shell. */
export interface EnterpriseWebSessionDescription {
  /** Active directory principal resolved for this request. */
  readonly principal: EnterprisePrincipal
  /** Non-authoritative profile read from the directory for browser presentation. */
  readonly profile: EmployeeProfileRecord
}

function cookieValue(header: string | undefined): string | undefined {
  if (header === undefined) return undefined
  for (const item of header.split(';')) {
    const [name, ...rest] = item.trim().split('=')
    if (name === COOKIE_NAME) return rest.join('=') || undefined
  }
  return undefined
}

function sessionCookie(value: string, maxAge: number, secure: boolean): string {
  return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(maxAge)}${secure ? '; Secure' : ''}`
}

function clearCookie(secure: boolean): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`
}

function isStaticPath(pathname: string): boolean {
  return pathname.startsWith('/assets/')
    || pathname.startsWith('/plugins/')
    || pathname === '/favicon.ico'
    || pathname === '/manifest.webmanifest'
}

async function readLoginBody(req: IncomingMessage): Promise<URLSearchParams> {
  const contentType = req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType !== 'application/x-www-form-urlencoded') {
    throw new TypeError('login request must use application/x-www-form-urlencoded')
  }
  const declared = Number(req.headers['content-length'] ?? 0)
  if (Number.isFinite(declared) && declared > MAX_LOGIN_BODY_BYTES) throw new RangeError('login request is too large')
  const chunks: Buffer[] = []
  let received = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    received += buffer.byteLength
    if (received > MAX_LOGIN_BODY_BYTES) throw new RangeError('login request is too large')
    chunks.push(buffer)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

function loginFailure(error: unknown): string {
  if (error instanceof EnterpriseAuthenticationError) {
    if (error.code === 'provider-rejected' && error.providerCode !== undefined) {
      return `登录失败（${String(error.providerCode)}）：${error.providerMessage ?? error.message}`
    }
    return error.message
  }
  if (error instanceof EnterpriseDirectoryError) return error.message
  return '登录服务暂时不可用，请稍后重试。'
}

function html(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  })
  res.end(body)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterpriseWebSessions: EnterpriseWebSessionService
  }
}

/** In-memory Web login sessions backed by UMS grants and directory principals. */
export class EnterpriseWebSessionService extends Service {
  static inject = ['enterpriseAuth', 'enterpriseDirectory', 'webServer']
  private readonly sessions = new Map<string, WebSessionRecord>()
  private readonly provisionUnknownEmployees: boolean
  private readonly sessionMaxAgeSeconds: number
  private readonly secureCookie: boolean

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'enterpriseWebSessions')
    this.provisionUnknownEmployees = config.provisionUnknownEmployees ?? true
    this.sessionMaxAgeSeconds = config.sessionMaxAgeSeconds ?? 28_800
    this.secureCookie = config.secureCookie ?? false
  }

  private async end(id: string): Promise<boolean> {
    const record = this.sessions.get(id)
    if (record === undefined) return false
    this.sessions.delete(id)
    try {
      await record.grant.logout()
    } catch (error: unknown) {
      this.ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
    }
    return true
  }

  /**
   * Resolve a browser cookie to a currently active directory principal.
   * @param cookieHeader - raw Cookie header from the request.
   * @returns the active principal, or `undefined` for an absent or expired login.
   * @throws {@link EnterpriseDirectoryError} when the bound employee is disabled.
   */
  async resolve(cookieHeader: string | undefined): Promise<EnterprisePrincipal | undefined> {
    const id = cookieValue(cookieHeader)
    if (id === undefined) return undefined
    const record = this.sessions.get(id)
    if (record === undefined) return undefined
    if (Date.now() >= record.expiresAt) {
      await this.end(id)
      return undefined
    }
    try {
      return await this.ctx.enterpriseDirectory.resolvePrincipal(record.subject)
    } catch (error: unknown) {
      await this.end(id)
      throw error
    }
  }

  /**
   * Resolve one browser login and its persisted employee profile.
   * @param cookieHeader - raw Cookie header from the request.
   * @returns the active principal and persisted profile, or `undefined` when unauthenticated.
   */
  async describe(cookieHeader: string | undefined): Promise<EnterpriseWebSessionDescription | undefined> {
    const id = cookieValue(cookieHeader)
    if (id === undefined) return undefined
    const record = this.sessions.get(id)
    if (record === undefined) return undefined
    const principal = await this.resolve(cookieHeader)
    if (principal === undefined) return undefined
    const persisted = await this.ctx.enterpriseDirectory.getEmployeeProfile(principal.employeeId)
    if (persisted === undefined) {
      throw new EnterpriseDirectoryError('invalid-state', `employee "${principal.employeeId}" has no directory record`)
    }
    return Object.freeze({
      principal,
      profile: persisted.displayName !== undefined || record.grant.displayName === undefined
        ? persisted
        : Object.freeze({ ...persisted, displayName: record.grant.displayName }),
    })
  }

  private async resolveForRequest(cookieHeader: string | undefined): Promise<EnterprisePrincipal | undefined> {
    try {
      return await this.resolve(cookieHeader)
    } catch (error: unknown) {
      if (error instanceof EnterpriseDirectoryError && error.code === 'disabled') return undefined
      throw error
    }
  }

  private async describeForRequest(cookieHeader: string | undefined): Promise<EnterpriseWebSessionDescription | undefined> {
    try {
      return await this.describe(cookieHeader)
    } catch (error: unknown) {
      if (error instanceof EnterpriseDirectoryError && error.code === 'disabled') return undefined
      throw error
    }
  }

  private async principalFor(grant: EnterpriseAuthenticationGrant): Promise<EnterprisePrincipal> {
    let principal: EnterprisePrincipal
    if (this.provisionUnknownEmployees) {
      principal = await this.ctx.enterpriseDirectory.resolveOrProvisionPrincipal({
        subject: grant.subject,
        ...(grant.displayName === undefined ? {} : { displayName: grant.displayName }),
      })
    } else {
      const resolved = await this.ctx.enterpriseDirectory.resolvePrincipal(grant.subject)
      if (resolved === undefined) {
        throw new EnterpriseDirectoryError('not-found', 'authenticated UMS identity is not bound to an employee')
      }
      principal = resolved
    }
    if (grant.profile !== undefined) {
      await this.ctx.enterpriseDirectory.syncEmployeeProfile({
        employeeId: principal.employeeId,
        subject: grant.subject,
        profile: grant.profile,
      })
    }
    return principal
  }

  private async handleLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    let grant: EnterpriseAuthenticationGrant | undefined
    try {
      const body = await readLoginBody(req)
      const username = body.get('username')?.trim() ?? ''
      const password = body.get('password') ?? ''
      if (username.length === 0 || password.length === 0) throw new TypeError('AD 账号和密码不能为空。')
      grant = await this.ctx.enterpriseAuth.authenticatePassword({ username, password })
      await this.principalFor(grant)
      const id = randomBytes(32).toString('base64url')
      const expiresAt = Math.min(grant.expiresAt, Date.now() + this.sessionMaxAgeSeconds * 1000)
      const maxAge = Math.max(1, Math.floor((expiresAt - Date.now()) / 1000))
      this.sessions.set(id, Object.freeze({ subject: grant.subject, grant, expiresAt }))
      res.writeHead(303, { location: '/', 'set-cookie': sessionCookie(id, maxAge, this.secureCookie), 'cache-control': 'no-store' })
      res.end()
    } catch (error: unknown) {
      if (grant !== undefined) {
        try {
          await grant.logout()
        } catch (logoutError: unknown) {
          this.ctx.logger.warn(logoutError instanceof Error ? logoutError : new Error(String(logoutError)))
        }
      }
      html(res, error instanceof TypeError ? 400 : 401, renderLoginPage(loginFailure(error)))
    }
  }

  private async handleLogout(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    const id = cookieValue(req.headers.cookie)
    if (id !== undefined) await this.end(id)
    res.writeHead(303, { location: LOGIN_PAGE_PATH, 'set-cookie': clearCookie(this.secureCookie), 'cache-control': 'no-store' })
    res.end()
  }

  private async requestGuard(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    /* v8 ignore next -- node:http always sets url on server requests. */
    const pathname = new URL(req.url ?? '/', 'http://x').pathname
    if (
      pathname === LOGIN_PAGE_PATH
      || pathname === LOGIN_ACTION_PATH
      || pathname === LOGOUT_PATH
      || pathname === SESSION_PATH
      || isStaticPath(pathname)
    ) return true
    let principal: EnterprisePrincipal | undefined
    try {
      principal = await this.resolveForRequest(req.headers.cookie)
    } catch {
      principal = undefined
    }
    if (principal !== undefined) return true
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ error: 'authentication-required' }))
      return false
    }
    res.writeHead(303, { location: LOGIN_PAGE_PATH, 'cache-control': 'no-store' })
    res.end()
    return false
  }

  *[Service.init](): Generator<() => void | Promise<void>, void, void> {
    yield this.ctx.webServer.registerGuard((req, res) => this.requestGuard(req, res))
    yield this.ctx.webServer.registerUpgradeGuard(async req => (await this.resolveForRequest(req.headers.cookie)) !== undefined)
    yield this.ctx.webServer.register({
      kind: 'exact', path: LOGIN_PAGE_PATH, handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { allow: 'GET, HEAD' })
          res.end()
          return
        }
        if (await this.resolveForRequest(req.headers.cookie) !== undefined) {
          res.writeHead(303, { location: '/', 'cache-control': 'no-store' })
          res.end()
          return
        }
        html(res, 200, req.method === 'HEAD' ? '' : renderLoginPage())
      },
    })
    yield this.ctx.webServer.register({ kind: 'exact', path: LOGIN_ACTION_PATH, handler: (req, res) => this.handleLogin(req, res) })
    yield this.ctx.webServer.register({ kind: 'exact', path: LOGOUT_PATH, handler: (req, res) => this.handleLogout(req, res) })
    yield this.ctx.webServer.register({
      kind: 'exact', path: SESSION_PATH, handler: async (req, res) => {
        if (req.method !== 'GET') {
          res.writeHead(405, { allow: 'GET' })
          res.end()
          return
        }
        const description = await this.describeForRequest(req.headers.cookie)
        res.writeHead(description === undefined ? 401 : 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(description === undefined
          ? { authenticated: false }
          : {
            authenticated: true,
            employeeId: description.principal.employeeId,
            roles: description.principal.roles,
            ...(description.profile.displayName === undefined ? {} : { displayName: description.profile.displayName }),
            departmentPath: description.profile.departmentPath,
          }))
      },
    })
    yield async () => {
      await Promise.all([...this.sessions.keys()].map(id => this.end(id)))
    }
  }
}

export default EnterpriseWebSessionService
