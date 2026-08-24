import { request } from 'node:http'
import { connect } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import EnterpriseAuthenticationProvider, {
  EnterpriseAuthenticationError,
  type EnterpriseAuthenticationGrant,
  type EnterprisePasswordCredentials,
} from '@deepseek-ai/dsh-enterprise-auth'
import { EnterpriseDirectoryError } from '@deepseek-ai/dsh-enterprise-directory'
import SqliteEnterpriseDirectory from '@deepseek-ai/dsh-enterprise-directory-sqlite'
import { enterpriseDepartmentId, enterpriseIdentitySubject } from '@deepseek-ai/dsh-enterprise-identity'
import EnterpriseWebSessionService, { type Config } from '@deepseek-ai/dsh-enterprise-web-auth'
import WebServer from '@deepseek-ai/dsh-host-webserver'

class FakeEnterpriseAuth extends EnterpriseAuthenticationProvider {
  logoutCount = 0

  override authenticatePassword(credentials: EnterprisePasswordCredentials): Promise<EnterpriseAuthenticationGrant> {
    if (credentials.password === 'bad') {
      throw new EnterpriseAuthenticationError('provider-rejected', 'UMS rejected authentication', 41001, '账号或密码错误')
    }
    if (credentials.password === 'bad-without-message') {
      throw new EnterpriseAuthenticationError('provider-rejected', 'UMS fallback message', 41002)
    }
    if (credentials.password === 'unavailable') {
      throw new EnterpriseAuthenticationError('provider-unavailable', 'UMS unavailable')
    }
    if (credentials.password === 'unknown-error') throw new Error('unexpected authentication failure')
    const expiresAt = credentials.password === 'expired' ? Date.now() - 1 : Date.now() + 3_600_000
    return Promise.resolve(Object.freeze({
      subject: enterpriseIdentitySubject('ums', '1382279592932413440'),
      account: credentials.username,
      ...(credentials.password === 'no-display' ? {} : { displayName: 'Employee U' }),
      ...(credentials.password !== 'profile' ? {} : {
        profile: {
          displayName: 'Employee Profile',
          email: 'employee@example.test',
          departmentId: enterpriseDepartmentId('dept-secondary'),
          departmentName: 'Technology',
          departmentPath: [
            { id: enterpriseDepartmentId('dept-primary'), name: 'Head Office', level: 1 },
            { id: enterpriseDepartmentId('dept-secondary'), name: 'Technology', level: 2 },
          ],
        },
      }),
      expiresAt,
      logout: async () => {
        this.logoutCount += 1
        if (credentials.password === 'logout-error') throw new Error('logout failed')
        if (credentials.password === 'logout-string') throw 'logout failed'
      },
    }))
  }
}

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function application(config: Config = {
  provisionUnknownEmployees: true,
  sessionMaxAgeSeconds: 600,
  secureCookie: false,
}): Promise<{ ctx: Context; baseURL: string; auth: FakeEnterpriseAuth }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(SqliteEnterpriseDirectory, { path: ':memory:', tenantRoot: '/data/dsh/tenants' })
  await ctx.plugin(FakeEnterpriseAuth)
  await ctx.plugin(EnterpriseWebSessionService, config)
  return { ctx, baseURL: `http://127.0.0.1:${String(ctx.webServer.port)}`, auth: ctx.enterpriseAuth as FakeEnterpriseAuth }
}

async function rawLogin(baseURL: string, chunks: readonly string[], headers: Record<string, string>): Promise<number> {
  const url = new URL('/corp/auth/login', baseURL)
  return new Promise<number>((resolve, reject) => {
    const req = request(url, { method: 'POST', headers }, (res) => {
      res.resume()
      res.on('end', () => { resolve(res.statusCode ?? 0) })
    })
    req.on('error', reject)
    for (const chunk of chunks) req.write(chunk)
    req.end()
  })
}

async function upgrade(baseURL: string, cookie?: string): Promise<string> {
  const url = new URL(baseURL)
  return new Promise<string>((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname)
    let response = ''
    socket.setEncoding('utf8')
    socket.on('error', reject)
    socket.on('data', (chunk) => { response += chunk.toString() })
    socket.on('close', () => { resolve(response) })
    socket.on('connect', () => {
      socket.write([
        'GET /corp-probe HTTP/1.1',
        `Host: ${url.host}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        ...(cookie === undefined ? [] : [`Cookie: ${cookie}`]),
        '',
        '',
      ].join('\r\n'))
    })
  })
}

function form(username: string, password: string): RequestInit {
  return {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }),
  }
}

describe('enterprise Web authentication', () => {
  it('gates pages and API, provisions one employee, and ends both sessions on logout', async () => {
    const { ctx, baseURL, auth } = await application()
    const anonymousPage = await fetch(`${baseURL}/`, { redirect: 'manual' })
    expect(anonymousPage.status).toBe(303)
    expect(anonymousPage.headers.get('location')).toBe('/corp/login')
    const anonymousApi = await fetch(`${baseURL}/api/session.list`)
    expect(anonymousApi.status).toBe(401)
    await expect(anonymousApi.json()).resolves.toEqual({ error: 'authentication-required' })
    const extensionLikeApi = await fetch(`${baseURL}/api/session.json`)
    expect(extensionLikeApi.status).toBe(401)
    for (const path of ['/assets/app.js', '/plugins/example.js', '/favicon.ico', '/manifest.webmanifest']) {
      expect((await fetch(baseURL + path)).status).toBe(404)
    }

    const page = await fetch(`${baseURL}/corp/login`)
    expect(await page.text()).toContain('登录企业员工助理')
    const head = await fetch(`${baseURL}/corp/login`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect((await fetch(`${baseURL}/corp/login`, { method: 'POST' })).status).toBe(405)
    expect((await fetch(`${baseURL}/corp/auth/login`)).status).toBe(405)
    expect((await fetch(`${baseURL}/corp/auth/logout`)).status).toBe(405)
    expect((await fetch(`${baseURL}/corp/auth/session`, { method: 'POST' })).status).toBe(405)
    const firstLogin = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    expect(firstLogin.status).toBe(303)
    const firstCookie = firstLogin.headers.get('set-cookie')?.split(';', 1)[0]
    expect(firstCookie).toMatch(/^dsh_corp_session=/u)
    const firstSession = await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: firstCookie! } })
    const first = await firstSession.json() as {
      authenticated: boolean
      employeeId: string
      displayName?: string
      departmentPath: unknown[]
    }
    expect(first.authenticated).toBe(true)
    expect(first.displayName).toBe('Employee U')
    expect(first.departmentPath).toEqual([])
    const activePage = await fetch(`${baseURL}/corp/login`, { redirect: 'manual', headers: { cookie: firstCookie! } })
    expect(activePage.status).toBe(303)
    expect(activePage.headers.get('location')).toBe('/')
    expect((await fetch(`${baseURL}/`, { headers: { cookie: firstCookie! } })).status).toBe(404)

    let upgraded = 0
    ctx.effect(() => ctx.webServer.registerUpgrade({
      path: '/corp-probe',
      handler: (_req, socket) => {
        upgraded += 1
        socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: close\r\n\r\n')
      },
    }))
    expect(await upgrade(baseURL)).toBe('')
    expect(await upgrade(baseURL, firstCookie)).toContain('101 Switching Protocols')
    expect(upgraded).toBe(1)

    const secondLogin = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const secondCookie = secondLogin.headers.get('set-cookie')?.split(';', 1)[0]
    const secondSession = await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: secondCookie! } })
    const second = await secondSession.json() as { authenticated: boolean; employeeId: string }
    expect(second.employeeId).toBe(first.employeeId)

    const logout = await fetch(`${baseURL}/corp/auth/logout`, { method: 'POST', redirect: 'manual', headers: { cookie: firstCookie! } })
    expect(logout.status).toBe(303)
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0')
    expect(auth.logoutCount).toBe(1)
    const ended = await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: firstCookie! } })
    expect(ended.status).toBe(401)
    expect((await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: 'other=x; dsh_corp_session=' } })).status).toBe(401)
    expect((await fetch(`${baseURL}/corp/auth/logout`, { method: 'POST', headers: { cookie: 'other=x' } })).status).toBe(200)
    expect((await fetch(`${baseURL}/corp/auth/logout`, {
      method: 'POST',
      headers: { cookie: 'dsh_corp_session=missing' },
    })).status).toBe(200)
  })

  it('persists a complete provider profile and retains it when a later grant has no enrichment', async () => {
    const { ctx, baseURL } = await application()
    const login = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'profile'))
    const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
    const response = await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: cookie! } })
    const session = await response.json() as {
      employeeId: Parameters<typeof ctx.enterpriseDirectory.getEmployeeProfile>[0]
      displayName?: string
      departmentPath: unknown[]
    }
    await expect(ctx.enterpriseDirectory.getEmployeeProfile(session.employeeId)).resolves.toMatchObject({
      displayName: 'Employee Profile',
      email: 'employee@example.test',
      departmentName: 'Technology',
      sourceProviderId: 'ums',
    })
    expect(session).toMatchObject({
      displayName: 'Employee Profile',
      departmentPath: [
        { id: 'dept-primary', name: 'Head Office', level: 1 },
        { id: 'dept-secondary', name: 'Technology', level: 2 },
      ],
    })

    const later = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const laterCookie = later.headers.get('set-cookie')?.split(';', 1)[0]
    await expect(fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: laterCookie! } })
      .then(next => next.json())).resolves.toMatchObject({
      displayName: 'Employee Profile',
      departmentPath: [
        { id: 'dept-primary', name: 'Head Office', level: 1 },
        { id: 'dept-secondary', name: 'Technology', level: 2 },
      ],
    })
  })

  it('rejects an authenticated cookie when its directory record disappears', async () => {
    const { ctx, baseURL } = await application()
    const login = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
    vi.spyOn(ctx.enterpriseDirectory, 'getEmployeeProfile').mockResolvedValueOnce(undefined)
    await expect(ctx.enterpriseWebSessions.describe(cookie)).rejects.toMatchObject({ code: 'invalid-state' })
  })

  it('renders the original UMS code and message without echoing credentials', async () => {
    const { baseURL } = await application()
    const response = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'bad'))
    const body = await response.text()
    expect(response.status).toBe(401)
    expect(body).toContain('登录失败（41001）：账号或密码错误')
    expect(body).not.toContain('employee-u')
    expect(body).not.toContain('value="bad"')
  })

  it('rechecks disabled employees before guarded access', async () => {
    const { ctx, baseURL, auth } = await application()
    const login = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
    const apiLogin = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const apiCookie = apiLogin.headers.get('set-cookie')?.split(';', 1)[0]
    const session = await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: cookie! } })
    const principal = await session.json() as { employeeId: Parameters<typeof ctx.enterpriseDirectory.setEmployeeStatus>[0] }
    await ctx.enterpriseDirectory.setEmployeeStatus(principal.employeeId, 'disabled')

    const revokedSession = await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: cookie! } })
    expect(revokedSession.status).toBe(401)
    await expect(revokedSession.json()).resolves.toEqual({ authenticated: false })
    const rejectedApi = await fetch(`${baseURL}/api/session.list`, { headers: { cookie: apiCookie! } })
    expect(rejectedApi.status).toBe(401)
    expect(auth.logoutCount).toBe(2)
  })

  it('rejects malformed login requests and preserves each safe failure dialect', async () => {
    const { baseURL } = await application()
    const wrongType = await fetch(`${baseURL}/corp/auth/login`, { method: 'POST', body: '{}' })
    expect(wrongType.status).toBe(400)
    expect((await fetch(`${baseURL}/corp/auth/login`, form('', 'good'))).status).toBe(400)
    expect((await fetch(`${baseURL}/corp/auth/login`, form('employee-u', ''))).status).toBe(400)
    expect((await fetch(`${baseURL}/corp/auth/login`, {
      ...form('employee-u', 'good'),
      body: new URLSearchParams({ password: 'good' }),
    })).status).toBe(400)
    expect((await fetch(`${baseURL}/corp/auth/login`, {
      ...form('employee-u', 'good'),
      body: new URLSearchParams({ username: 'employee-u' }),
    })).status).toBe(400)

    const tooLarge = 'x'.repeat(16 * 1024 + 1)
    expect((await fetch(`${baseURL}/corp/auth/login`, form('employee-u', tooLarge))).status).toBe(401)
    expect(await rawLogin(baseURL, [tooLarge], {
      'content-type': 'application/x-www-form-urlencoded',
      'transfer-encoding': 'chunked',
    })).toBe(401)

    const withoutMessage = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'bad-without-message'))
    expect(await withoutMessage.text()).toContain('登录失败（41002）：UMS fallback message')
    const unavailable = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'unavailable'))
    expect(await unavailable.text()).toContain('UMS unavailable')
    const unknown = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'unknown-error'))
    expect(await unknown.text()).toContain('登录服务暂时不可用，请稍后重试。')
  })

  it('supports strict bindings, default config, expiry, secure cookies, and logout failures', async () => {
    const defaultApp = await application({})
    const expired = await fetch(`${defaultApp.baseURL}/corp/auth/login`, form('employee-u', 'expired'))
    const expiredCookie = expired.headers.get('set-cookie')?.split(';', 1)[0]
    expect(expired.headers.get('set-cookie')).toContain('Max-Age=1')
    expect((await fetch(`${defaultApp.baseURL}/corp/auth/session`, {
      headers: { cookie: expiredCookie! },
    })).status).toBe(401)
    const noDisplayLogin = await fetch(`${defaultApp.baseURL}/corp/auth/login`, form('employee-u', 'no-display'))
    expect(noDisplayLogin.status).toBe(303)
    const noDisplayCookie = noDisplayLogin.headers.get('set-cookie')?.split(';', 1)[0]
    await expect(fetch(`${defaultApp.baseURL}/corp/auth/session`, { headers: { cookie: noDisplayCookie! } })
      .then(response => response.json())).resolves.toMatchObject({ displayName: 'Employee U', departmentPath: [] })

    const strict = await application({ provisionUnknownEmployees: false, sessionMaxAgeSeconds: 600, secureCookie: false })
    const employee = await strict.ctx.enterpriseDirectory.createEmployee()
    await strict.ctx.enterpriseDirectory.bindIdentity({
      employeeId: employee.id,
      subject: enterpriseIdentitySubject('ums', '1382279592932413440'),
    })
    const strictDisplayLogin = await fetch(`${strict.baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const strictDisplayCookie = strictDisplayLogin.headers.get('set-cookie')?.split(';', 1)[0]
    await expect(fetch(`${strict.baseURL}/corp/auth/session`, { headers: { cookie: strictDisplayCookie! } })
      .then(response => response.json())).resolves.toMatchObject({ displayName: 'Employee U', departmentPath: [] })
    const strictNoDisplayLogin = await fetch(`${strict.baseURL}/corp/auth/login`, form('employee-u', 'no-display'))
    expect(strictNoDisplayLogin.status).toBe(303)
    const strictNoDisplayCookie = strictNoDisplayLogin.headers.get('set-cookie')?.split(';', 1)[0]
    await expect(fetch(`${strict.baseURL}/corp/auth/session`, { headers: { cookie: strictNoDisplayCookie! } })
      .then(response => response.json())).resolves.not.toHaveProperty('displayName')

    const unbound = await application({ provisionUnknownEmployees: false, sessionMaxAgeSeconds: 600, secureCookie: false })
    const unboundLogin = await fetch(`${unbound.baseURL}/corp/auth/login`, form('employee-u', 'good'))
    expect(unboundLogin.status).toBe(401)
    expect(await unboundLogin.text()).toContain('is not bound to an employee')

    for (const password of ['logout-error', 'logout-string']) {
      const failedLogout = await fetch(`${unbound.baseURL}/corp/auth/login`, form('employee-u', password))
      expect(failedLogout.status).toBe(401)
    }

    const secure = await application({ provisionUnknownEmployees: true, sessionMaxAgeSeconds: 600, secureCookie: true })
    for (const password of ['logout-error', 'logout-string']) {
      const login = await fetch(`${secure.baseURL}/corp/auth/login`, form('employee-u', password))
      const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
      expect(login.headers.get('set-cookie')).toContain('Secure')
      const logout = await fetch(`${secure.baseURL}/corp/auth/logout`, {
        method: 'POST',
        redirect: 'manual',
        headers: { cookie: cookie! },
      })
      expect(logout.headers.get('set-cookie')).toContain('Secure')
    }
  })

  it('fails closed on unexpected directory errors without relabeling the session endpoint', async () => {
    const { ctx, baseURL } = await application()
    const login = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
    vi.spyOn(ctx.enterpriseDirectory, 'resolvePrincipal').mockRejectedValueOnce(new Error('directory unavailable'))
    expect((await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: cookie! } })).status).toBe(400)

    const secondLogin = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const secondCookie = secondLogin.headers.get('set-cookie')?.split(';', 1)[0]
    vi.spyOn(ctx.enterpriseDirectory, 'resolvePrincipal').mockRejectedValueOnce(new Error('directory unavailable'))
    expect((await fetch(`${baseURL}/api/session.list`, { headers: { cookie: secondCookie! } })).status).toBe(401)

    const thirdLogin = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const thirdCookie = thirdLogin.headers.get('set-cookie')?.split(';', 1)[0]
    vi.spyOn(ctx.enterpriseDirectory, 'resolvePrincipal').mockRejectedValueOnce(
      new EnterpriseDirectoryError('not-found', 'directory record disappeared'),
    )
    expect((await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: thirdCookie! } })).status).toBe(400)

    const fourthLogin = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    const fourthCookie = fourthLogin.headers.get('set-cookie')?.split(';', 1)[0]
    vi.spyOn(ctx.enterpriseDirectory, 'resolvePrincipal').mockRejectedValueOnce(
      new EnterpriseDirectoryError('not-found', 'directory record disappeared'),
    )
    expect((await fetch(`${baseURL}/api/session.list`, { headers: { cookie: fourthCookie! } })).status).toBe(401)
  })
})
