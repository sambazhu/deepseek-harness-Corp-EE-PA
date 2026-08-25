/** Real Loader composition of the UMS provider, directory, Web session, guards, and login page. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import CredentialProvider, {
  type CredentialInfo,
  type CredentialRef,
  type ResolvedCredential,
} from '@deepseek-ai/dsh-credentials'
import UmsEnterpriseAuthenticationProvider from '@deepseek-ai/dsh-enterprise-auth-ums'
import SqliteEnterpriseDirectory from '@deepseek-ai/dsh-enterprise-directory-sqlite'
import EnterpriseWebSessionService from '@deepseek-ai/dsh-enterprise-web-auth'
import WebServer from '@deepseek-ai/dsh-host-webserver'

class FixtureCredentials extends CredentialProvider {
  override resolve(_ref: CredentialRef): Promise<ResolvedCredential> {
    return Promise.resolve({ value: 'fixture-client-secret', source: 'fixture' })
  }

  override describe(_ref: CredentialRef): Promise<CredentialInfo> {
    return Promise.resolve({ configured: true, source: 'fixture', writable: false })
  }

  override set(): Promise<void> { return Promise.reject(new Error('read-only fixture')) }
  override unset(): Promise<void> { return Promise.reject(new Error('read-only fixture')) }
}

let root: string | undefined
let context: Context | undefined
let umsServer: Server | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (umsServer !== undefined) await new Promise<void>((resolve) => { umsServer?.close(() => { resolve() }) })
  umsServer = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function mockUms(): Promise<string> {
  umsServer = createServer((req, res) => {
    const handle = async (): Promise<void> => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
      const pathname = new URL(req.url ?? '/', 'http://x').pathname
      res.writeHead(200, { 'content-type': 'application/json' })
      if (pathname.endsWith('/logout')) {
        res.end(JSON.stringify({ err_code: 0, err_msg: '成功', data: '退出成功' }))
      } else if (pathname.endsWith('/sys/user/v1/page')) {
        res.end(JSON.stringify({
          err_code: 0,
          err_msg: '成功',
          data: {
            records: [{
              id: '1382279592932413440',
              name: 'Employee U',
              deptId: 'dept-secondary',
              deptName: 'Technology',
            }],
          },
        }))
      } else if (pathname.endsWith('/sys/dept/v1/list/tree/0')) {
        res.end(JSON.stringify({
          err_code: 0,
          err_msg: '成功',
          data: [{
            id: 'dept-primary',
            name: 'Head Office',
            deptLevel: 1,
            children: [{ id: 'dept-secondary', name: 'Technology', deptLevel: 2, children: [] }],
          }],
        }))
      } else {
        res.end(JSON.stringify({
          err_code: 0,
          err_msg: '成功',
          data: {
            access_token: `token-for-${body.get('username') ?? 'unknown'}`,
            expires_in: 3600,
            id: '1382279592932413440',
            userAccount: body.get('username'),
            name: 'Employee U',
          },
        }))
      }
    }
    handle().catch((error: unknown) => { res.destroy(error instanceof Error ? error : new Error(String(error))) })
  })
  await new Promise<void>((resolve) => { umsServer?.listen(0, '127.0.0.1', resolve) })
  return `http://127.0.0.1:${String((umsServer.address() as AddressInfo).port)}`
}

async function boot(): Promise<{ ctx: Context; baseURL: string }> {
  root = await mkdtemp(join(tmpdir(), 'dsh-enterprise-web-auth-'))
  const gateway = await mockUms()
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    '- id: webserver',
    "  name: '@deepseek-ai/dsh-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    '- id: directory',
    "  name: '@deepseek-ai/dsh-enterprise-directory-sqlite'",
    '  config:',
    "    path: ':memory:'",
    "    tenantRoot: '/data/dsh/tenants'",
    '- id: credentials',
    "  name: 'fixture-credentials'",
    '- id: ums',
    "  name: '@deepseek-ai/dsh-enterprise-auth-ums'",
    '  config:',
    `    baseURL: ${JSON.stringify(gateway)}`,
    "    clientId: 'dsh-client'",
    "    clientSecretRef: 'UMS_TEST_SECRET'",
    '    timeoutMs: 2000',
    '- id: web-auth',
    "  name: '@deepseek-ai/dsh-enterprise-web-auth'",
    '  config:',
    '    provisionUnknownEmployees: true',
    '    sessionMaxAgeSeconds: 600',
    '    secureCookie: false',
    '',
  ].join('\n'))

  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-host-webserver', WebServer],
    ['@deepseek-ai/dsh-enterprise-directory-sqlite', SqliteEnterpriseDirectory],
    ['fixture-credentials', FixtureCredentials],
    ['@deepseek-ai/dsh-enterprise-auth-ums', UmsEnterpriseAuthenticationProvider],
    ['@deepseek-ai/dsh-enterprise-web-auth', EnterpriseWebSessionService],
  ])
  context.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof context.loader.internal>
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  context.effect(() => context!.webServer.registerFallback((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><body><main>Employee assistant</main></body></html>')
  }), 'test.frontend')
  return { ctx: context, baseURL: `http://127.0.0.1:${String(context.webServer.port)}` }
}

describe('assembled enterprise Web authentication', () => {
  it('authenticates through real HTTP seams and publishes one durable employee binding', { timeout: 60_000 }, async () => {
    const { baseURL } = await boot()
    const login = await fetch(`${baseURL}/corp/auth/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: 'employee-u', password: 'ad-password' }),
    })
    expect(login.status).toBe(303)
    const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
    const session = await fetch(`${baseURL}/corp/auth/session`, { headers: { cookie: cookie! } })
    expect(session.status).toBe(200)
    await expect(session.json()).resolves.toMatchObject({
      authenticated: true,
      roles: ['employee'],
      departmentPath: [
        { id: 'dept-primary', name: 'Head Office', level: 1 },
        { id: 'dept-secondary', name: 'Technology', level: 2 },
      ],
    })
  })

  it('renders and submits the login form in a real browser', { timeout: 60_000 }, async () => {
    const { ctx, baseURL } = await boot()
    const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
    const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
    try {
      const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } })
      await page.goto(baseURL)
      await expect(page.locator('main').ariaSnapshot()).resolves.toMatchInlineSnapshot(`
        "- main:
          - paragraph: DEEPSEEK HARNESS
          - heading \"登录企业员工助理\" [level=1]
          - paragraph: 请使用企业 AD 账号登录。账号密码仅用于本次 UMS 认证。
          - text: AD 账号
          - textbox \"AD 账号\"
          - text: AD 密码
          - textbox \"AD 密码\"
          - button \"登录\""
      `)
      await page.getByLabel('AD 账号').fill('employee-browser')
      await page.getByLabel('AD 密码').fill('ad-password')
      await page.getByRole('button', { name: '登录' }).click()
      await page.waitForURL(baseURL + '/')
      const session = await page.evaluate(async () => {
        const response = await fetch('/corp/auth/session')
        return { status: response.status, body: await response.json() as unknown }
      })
      expect(session).toMatchObject({ status: 200, body: { authenticated: true, roles: ['employee'] } })
      const employeeId = (session.body as {
        employeeId: Parameters<typeof ctx.enterpriseDirectory.setEmployeeStatus>[0]
      }).employeeId
      await ctx.enterpriseDirectory.setEmployeeStatus(employeeId, 'disabled')
      const revoked = await page.evaluate(async () => {
        const response = await fetch('/corp/auth/session')
        return { status: response.status, body: await response.json() as unknown }
      })
      expect(revoked).toEqual({ status: 401, body: { authenticated: false } })
      await page.goto(baseURL)
      await expect(page.getByRole('heading', { name: '登录企业员工助理' }).isVisible()).resolves.toBe(true)
    } finally {
      await browser.close()
    }
  })
})
