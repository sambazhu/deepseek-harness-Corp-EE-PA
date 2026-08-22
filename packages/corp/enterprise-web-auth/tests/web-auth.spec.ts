import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import EnterpriseAuthenticationProvider, {
  EnterpriseAuthenticationError,
  type EnterpriseAuthenticationGrant,
  type EnterprisePasswordCredentials,
} from '@deepseek-ai/dsh-enterprise-auth'
import SqliteEnterpriseDirectory from '@deepseek-ai/dsh-enterprise-directory-sqlite'
import { enterpriseIdentitySubject } from '@deepseek-ai/dsh-enterprise-identity'
import EnterpriseWebSessionService from '@deepseek-ai/dsh-enterprise-web-auth'
import WebServer from '@deepseek-ai/dsh-host-webserver'

class FakeEnterpriseAuth extends EnterpriseAuthenticationProvider {
  logoutCount = 0

  override authenticatePassword(credentials: EnterprisePasswordCredentials): Promise<EnterpriseAuthenticationGrant> {
    if (credentials.password === 'bad') {
      throw new EnterpriseAuthenticationError('provider-rejected', 'UMS rejected authentication', 41001, '账号或密码错误')
    }
    return Promise.resolve(Object.freeze({
      subject: enterpriseIdentitySubject('ums', '1382279592932413440'),
      account: credentials.username,
      displayName: 'Employee U',
      expiresAt: Date.now() + 3_600_000,
      logout: async () => { this.logoutCount += 1 },
    }))
  }
}

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function application(): Promise<{ ctx: Context; baseURL: string; auth: FakeEnterpriseAuth }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(SqliteEnterpriseDirectory, { path: ':memory:', tenantRoot: '/data/dsh/tenants' })
  await ctx.plugin(FakeEnterpriseAuth)
  await ctx.plugin(EnterpriseWebSessionService, {
    provisionUnknownEmployees: true,
    sessionMaxAgeSeconds: 600,
    secureCookie: false,
  })
  return { ctx, baseURL: `http://127.0.0.1:${String(ctx.webServer.port)}`, auth: ctx.enterpriseAuth as FakeEnterpriseAuth }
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
    const { baseURL, auth } = await application()
    const anonymousPage = await fetch(`${baseURL}/`, { redirect: 'manual' })
    expect(anonymousPage.status).toBe(303)
    expect(anonymousPage.headers.get('location')).toBe('/corp/login')
    const anonymousApi = await fetch(`${baseURL}/api/session.list`)
    expect(anonymousApi.status).toBe(401)
    await expect(anonymousApi.json()).resolves.toEqual({ error: 'authentication-required' })
    const extensionLikeApi = await fetch(`${baseURL}/api/session.json`)
    expect(extensionLikeApi.status).toBe(401)

    const page = await fetch(`${baseURL}/corp/login`)
    expect(await page.text()).toContain('登录企业员工助理')
    const firstLogin = await fetch(`${baseURL}/corp/auth/login`, form('employee-u', 'good'))
    expect(firstLogin.status).toBe(303)
    const firstCookie = firstLogin.headers.get('set-cookie')?.split(';', 1)[0]
    expect(firstCookie).toMatch(/^dsh_corp_session=/u)
    const firstSession = await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: firstCookie! } })
    const first = await firstSession.json() as { authenticated: boolean; employeeId: string }
    expect(first.authenticated).toBe(true)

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
    const session = await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: cookie! } })
    const principal = await session.json() as { employeeId: Parameters<typeof ctx.enterpriseDirectory.setEmployeeStatus>[0] }
    await ctx.enterpriseDirectory.setEmployeeStatus(principal.employeeId, 'disabled')

    const rejected = await fetch(`${baseURL}/api/session.list`, { headers: { cookie: cookie! } })
    expect(rejected.status).toBe(401)
    expect(auth.logoutCount).toBe(1)
  })
})
