import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import CredentialProvider, {
  type CredentialInfo,
  type CredentialRef,
  type ResolvedCredential,
} from '@deepseek-ai/dsh-credentials'
import UmsEnterpriseAuthenticationProvider, { type Config } from '@deepseek-ai/dsh-enterprise-auth-ums'
import { createLaunchEnvironmentSnapshot, DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment'

class MemoryCredentials extends CredentialProvider {
  constructor(ctx: Context, private value?: string) {
    super(ctx)
  }

  override resolve(_ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    return Promise.resolve(this.value === undefined ? undefined : { value: this.value, source: 'test' })
  }

  override describe(_ref: CredentialRef): Promise<CredentialInfo> {
    return Promise.resolve({ configured: this.value !== undefined, writable: true })
  }

  override set(_ref: CredentialRef, value: string): Promise<void> {
    this.value = value
    return Promise.resolve()
  }

  override unset(_ref: CredentialRef): Promise<void> {
    this.value = undefined
    return Promise.resolve()
  }
}

interface MockRequest {
  readonly method: string
  readonly path: string
  readonly form: URLSearchParams
  readonly json?: unknown
  readonly authorization?: string
}

interface MockUms {
  readonly baseURL: string
  readonly requests: MockRequest[]
  readonly server: Server
}

async function ums(responses: unknown[]): Promise<MockUms> {
  const requests: MockRequest[] = []
  const server = createServer((req, res) => {
    const handle = async (): Promise<void> => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      requests.push({
        method: req.method ?? '',
        path: req.url ?? '',
        form: new URLSearchParams(Buffer.concat(chunks).toString('utf8')),
        ...(req.headers['content-type'] === 'application/json'
          ? { json: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown }
          : {}),
        ...(req.headers.authorization === undefined ? {} : { authorization: req.headers.authorization }),
      })
      const body = responses.shift()
      if (typeof body === 'string') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end(body)
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    handle().catch((error: unknown) => { res.destroy(error instanceof Error ? error : new Error(String(error))) })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as AddressInfo).port
  return { baseURL: `http://127.0.0.1:${String(port)}`, requests, server }
}

const contexts: Context[] = []
const servers: Server[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => { server.close(() => { resolve() }) })))
})

async function provider(
  endpoints: Pick<Config, 'baseURL' | 'tokenEndpoint' | 'logoutEndpoint' | 'userEndpoint' | 'departmentTreeEndpoint'>,
  secret?: string,
  options: Pick<Config, 'providerId' | 'clientSecretRef' | 'timeoutMs' | 'profilePageSize'> = {
    clientSecretRef: 'UMS_TEST_SECRET',
    timeoutMs: 2_000,
  },
  environment: Readonly<Record<string, string>> = {},
): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([
    { source: 'process', values: environment },
  ]))
  await ctx.plugin(MemoryCredentials, secret)
  await ctx.plugin(UmsEnterpriseAuthenticationProvider, {
    ...endpoints,
    ...options,
    clientId: 'dsh-client',
  })
  return ctx
}

describe('UMS enterprise authentication provider', () => {
  it('maps the stable UMS id and contains the access token behind logout', async () => {
    const mock = await ums([
      {
        err_code: 0,
        err_msg: '成功',
        data: {
          access_token: 'provider-token',
          expires_in: 3600,
          id: '1382279592932413440',
          userAccount: 'employee-u',
          name: 'Employee U',
        },
      },
      {
        err_code: 0,
        err_msg: '成功',
        data: {
          records: [{
            id: '1382279592932413440',
            name: 'Employee U',
            email: 'employee-u@example.test',
            deptId: 'dept-leaf',
            deptName: 'Research',
          }],
        },
      },
      {
        err_code: 0,
        err_msg: '成功',
        data: [{
          id: 'dept-primary',
          name: 'Head Office',
          deptLevel: 1,
          children: [{
            id: 'dept-unrelated',
            name: 'Unrelated',
            deptLevel: 2,
            children: [],
          }, {
            id: 'dept-secondary',
            name: 'Technology',
            deptLevel: 2,
            children: [{ id: 'dept-leaf', name: 'Research', deptLevel: 3, children: [] }],
          }],
        }],
      },
      { err_code: 0, err_msg: '成功', data: '退出成功' },
    ])
    servers.push(mock.server)
    const ctx = await provider({ baseURL: mock.baseURL }, 'client-secret')

    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'employee-u', password: 'ad-password' })
    expect(grant.subject).toEqual({ providerId: 'ums', subjectId: '1382279592932413440' })
    expect(grant).toMatchObject({ account: 'employee-u', displayName: 'Employee U' })
    expect(grant.profile).toEqual({
      displayName: 'Employee U',
      email: 'employee-u@example.test',
      departmentId: 'dept-leaf',
      departmentName: 'Research',
      departmentPath: [
        { id: 'dept-primary', name: 'Head Office', level: 1 },
        { id: 'dept-secondary', name: 'Technology', level: 2 },
        { id: 'dept-leaf', name: 'Research', level: 3 },
      ],
    })
    expect(mock.requests[0]?.path).toBe('/ums-service/oauth/token')
    expect(mock.requests[0]?.form.get('grant_type')).toBe('password')
    expect(mock.requests[0]?.form.get('client_id')).toBe('dsh-client')
    expect(mock.requests[0]?.form.get('sysCode')).toBe('dsh-client')
    expect(mock.requests[0]?.form.get('client_secret')).toBe('client-secret')
    expect(mock.requests[0]?.form.get('password')).toBe('ad-password')

    expect(mock.requests[1]).toMatchObject({
      method: 'POST',
      path: '/ums-service/sys/user/v1/page',
      authorization: 'Bearer provider-token',
      json: { userName: 'employee-u', userStatus: 0, deptIdList: [], pageSize: 100, pageNumber: 0 },
    })
    expect(mock.requests[2]).toMatchObject({
      method: 'GET',
      path: '/ums-service/sys/dept/v1/list/tree/0',
      authorization: 'Bearer provider-token',
    })

    await grant.logout()
    expect(mock.requests[3]?.path).toBe('/ums-service/oauth/logout')
    expect(mock.requests[3]?.form.get('access_token')).toBe('provider-token')
  })

  it('uses a complete endpoint pair instead of the configured gateway base URL', async () => {
    const gateway = await ums([])
    const direct = await ums([
      {
        err_code: 0,
        err_msg: '成功',
        data: { access_token: 'direct-token', expires_in: 60, id: 'direct-user' },
      },
      { err_code: 0, err_msg: '成功', data: { records: [{ id: 'direct-user', name: 'Direct User' }] } },
      { err_code: 0, err_msg: '成功' },
    ])
    servers.push(gateway.server, direct.server)
    const ctx = await provider({
      baseURL: `${gateway.baseURL}/gateway-root?discarded=yes#fragment`,
      tokenEndpoint: `${direct.baseURL}/oauth/token`,
      logoutEndpoint: `${direct.baseURL}/oauth/logout`,
      userEndpoint: `${direct.baseURL}/sys/user/v1/page`,
      departmentTreeEndpoint: `${direct.baseURL}/sys/dept/v1/list/tree/0`,
    }, 'client-secret', undefined, { DSH_UMS_BASE_URL: gateway.baseURL })

    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' })
    await grant.logout()

    expect(gateway.requests).toEqual([])
    expect(direct.requests.map(request => request.path)).toEqual([
      '/oauth/token', '/sys/user/v1/page', '/oauth/logout',
    ])
    expect(direct.requests[1]?.json).toMatchObject({ userName: 'u' })
  })

  it('resolves omitted endpoints through the launch environment snapshot', async () => {
    const mock = await ums([
      {
        err_code: 0,
        err_msg: '成功',
        data: { access_token: 'environment-token', expires_in: 60, id: 'environment-user' },
      },
      { err_code: 0, err_msg: '成功', data: { records: [{ id: 'environment-user', name: 'Environment User' }] } },
      { err_code: 0, err_msg: '成功' },
    ])
    servers.push(mock.server)
    const ctx = await provider({}, 'client-secret', undefined, { DSH_UMS_BASE_URL: mock.baseURL })

    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' })
    await grant.logout()

    expect(mock.requests.map(request => request.path)).toEqual([
      '/ums-service/oauth/token',
      '/ums-service/sys/user/v1/page',
      '/ums-service/oauth/logout',
    ])
  })

  it('loads a direct-node endpoint pair without a gateway base URL', async () => {
    const direct = await ums([
      {
        err_code: 0,
        err_msg: '成功',
        data: { access_token: 'direct-only-token', expires_in: 60, id: 'direct-only-user' },
      },
      { err_code: 0, err_msg: '成功' },
    ])
    servers.push(direct.server)
    const ctx = await provider({
      tokenEndpoint: `${direct.baseURL}/oauth/token`,
      logoutEndpoint: `${direct.baseURL}/oauth/logout`,
    }, 'client-secret')

    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' })
    await grant.logout()

    expect(direct.requests.map(request => request.path)).toEqual(['/oauth/token', '/oauth/logout'])
  })

  it.each([
    [{}, 'UMS configuration requires baseURL or both tokenEndpoint and logoutEndpoint'],
    [{ tokenEndpoint: 'https://ums.test/oauth/token' }, 'UMS tokenEndpoint and logoutEndpoint must be configured together'],
    [{ logoutEndpoint: 'https://ums.test/oauth/logout' }, 'UMS tokenEndpoint and logoutEndpoint must be configured together'],
    [{ userEndpoint: 'https://ums.test/sys/user/v1/page' }, 'UMS userEndpoint and departmentTreeEndpoint must be configured together'],
    [{ departmentTreeEndpoint: 'https://ums.test/sys/dept/v1/list/tree/0' }, 'UMS userEndpoint and departmentTreeEndpoint must be configured together'],
    [{ baseURL: 'not a URL' }, 'UMS baseURL must be a single-line absolute URL'],
    [{ baseURL: 'ftp://ums.test' }, 'UMS baseURL must use http or https'],
    [{
      tokenEndpoint: 'https://ums.test/oauth/token\n',
      logoutEndpoint: 'https://ums.test/oauth/logout',
    }, 'UMS tokenEndpoint must be a single-line absolute URL'],
    [{
      tokenEndpoint: 'https://ums.test/oauth/token',
      logoutEndpoint: 'file:///tmp/logout',
    }, 'UMS logoutEndpoint must use http or https'],
    [{
      tokenEndpoint: 'https://ums.test/oauth/token',
      logoutEndpoint: 'https://ums.test/oauth/logout',
      userEndpoint: 'https://ums.test/sys/user/v1/page\n',
      departmentTreeEndpoint: 'https://ums.test/sys/dept/v1/list/tree/0',
    }, 'UMS userEndpoint must be a single-line absolute URL'],
  ] as const)('rejects invalid endpoint configuration %#', async (endpoints, message) => {
    await expect(provider(endpoints)).rejects.toThrow(message)
  })

  it('preserves provider error codes and rejects malformed success responses', async () => {
    const mock = await ums([
      { err_code: 41001, err_msg: '账号或密码错误' },
      { err_code: 0, err_msg: '成功', data: { access_token: 'missing-id', expires_in: 3600 } },
    ])
    servers.push(mock.server)
    const ctx = await provider({
      tokenEndpoint: `${mock.baseURL}/oauth/token`,
      logoutEndpoint: `${mock.baseURL}/oauth/logout`,
    }, 'client-secret')

    await expect(ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'bad' }))
      .rejects.toMatchObject({ code: 'provider-rejected', providerCode: 41001, providerMessage: '账号或密码错误' })
    await expect(ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'good' }))
      .rejects.toMatchObject({ code: 'invalid-response' })
  })

  it('classifies transport, JSON, envelope, and logout failures', async () => {
    const transport = await provider({ baseURL: 'https://ums.test' }, 'client-secret', {})
    vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('network down'))
      .mockRejectedValueOnce('non-error rejection')
    await expect(transport.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' }))
      .rejects.toMatchObject({ code: 'provider-unavailable', message: 'UMS request failed: network down' })
    await expect(transport.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' }))
      .rejects.toMatchObject({ code: 'provider-unavailable', message: 'UMS request failed: non-error rejection' })
    vi.restoreAllMocks()

    const mock = await ums([
      'not JSON',
      { unexpected: true },
      {
        err_code: 0,
        err_msg: '成功',
        data: { access_token: 'logout-token', expires_in: 60, id: 'logout-user' },
      },
      { err_code: '41002', err_msg: '退出失败' },
    ])
    servers.push(mock.server)
    const ctx = await provider({
      tokenEndpoint: `${mock.baseURL}/oauth/token`,
      logoutEndpoint: `${mock.baseURL}/oauth/logout`,
    }, 'client-secret')
    await expect(ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' }))
      .rejects.toMatchObject({ code: 'invalid-response', message: 'UMS returned HTTP 200 with a non-JSON body' })
    await expect(ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' }))
      .rejects.toMatchObject({ code: 'invalid-response', message: 'UMS response is missing err_code or err_msg' })
    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' })
    await expect(grant.logout()).rejects.toMatchObject({
      code: 'provider-rejected',
      providerCode: '41002',
      providerMessage: '退出失败',
    })
  })

  it('keeps authentication usable when optional profile enrichment fails', async () => {
    const mock = await ums([
      {
        err_code: 0,
        err_msg: '成功',
        data: {
          access_token: 'profile-failure-token',
          expires_in: 60,
          id: 'profile-failure-user',
          name: 'Fallback Name',
        },
      },
      { err_code: 0, err_msg: '成功', data: { records: [{ id: 'other-user', name: 'Wrong User' }] } },
      { err_code: 0, err_msg: '成功' },
    ])
    servers.push(mock.server)
    const ctx = await provider({ baseURL: mock.baseURL }, 'client-secret', { profilePageSize: 25 })

    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'fallback', password: 'p' })
    expect(grant).toMatchObject({ displayName: 'Fallback Name' })
    expect(grant).not.toHaveProperty('profile')
    expect(mock.requests[1]?.json).toMatchObject({ pageSize: 25 })
    await grant.logout()
  })

  it.each([
    ['personnel rejection', { err_code: 41003, err_msg: '人员查询失败' }],
    ['malformed personnel response', { err_code: 0, err_msg: '成功', data: {} }],
  ])('omits profile data after %s', async (_name, profileResponse) => {
    const mock = await ums([
      { err_code: 0, err_msg: '成功', data: { access_token: 'profile-token', expires_in: 60, id: 'stable-user' } },
      profileResponse,
      { err_code: 0, err_msg: '成功' },
    ])
    servers.push(mock.server)
    const ctx = await provider({ baseURL: mock.baseURL }, 'client-secret')
    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'employee', password: 'p' })
    expect(grant).not.toHaveProperty('profile')
    await grant.logout()
  })

  it.each([
    ['department rejection', { err_code: 41004, err_msg: '部门查询失败' }],
    ['malformed department tree', { err_code: 0, err_msg: '成功', data: {} }],
    ['missing department', { err_code: 0, err_msg: '成功', data: [] }],
  ])('omits profile data after %s', async (_name, treeResponse) => {
    const mock = await ums([
      { err_code: 0, err_msg: '成功', data: { access_token: 'profile-token', expires_in: 60, id: 'stable-user' } },
      { err_code: 0, err_msg: '成功', data: { records: [{ id: 'stable-user', deptId: 'missing', deptName: 'Missing' }] } },
      treeResponse,
      { err_code: 0, err_msg: '成功' },
    ])
    servers.push(mock.server)
    const ctx = await provider({ baseURL: mock.baseURL }, 'client-secret')
    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'employee', password: 'p' })
    expect(grant).not.toHaveProperty('profile')
    await grant.logout()
  })

  it('uses the login label when personnel metadata omits optional fields', async () => {
    const mock = await ums([
      {
        err_code: 0,
        err_msg: '成功',
        data: { access_token: 'profile-token', expires_in: 60, id: 'stable-user', name: 'Login Label' },
      },
      { err_code: 0, err_msg: '成功', data: { records: [{ id: 'stable-user', name: null, email: null, deptId: null, deptName: null }] } },
      { err_code: 0, err_msg: '成功' },
    ])
    servers.push(mock.server)
    const ctx = await provider({ baseURL: mock.baseURL }, 'client-secret')
    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'employee', password: 'p' })
    expect(grant.profile).toEqual({ displayName: 'Login Label', departmentPath: [] })
    await grant.logout()
  })

  it('returns an empty presentation snapshot when UMS supplies no optional labels', async () => {
    const mock = await ums([
      { err_code: 0, err_msg: '成功', data: { access_token: 'profile-token', expires_in: 60, id: 'stable-user' } },
      { err_code: 0, err_msg: '成功', data: { records: [{ id: 'stable-user', name: null }] } },
      { err_code: 0, err_msg: '成功' },
    ])
    servers.push(mock.server)
    const ctx = await provider({ baseURL: mock.baseURL }, 'client-secret')
    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'employee', password: 'p' })
    expect(grant.profile).toEqual({ departmentPath: [] })
    await grant.logout()
  })

  it('fails before the network when the client-secret reference is absent', async () => {
    const mock = await ums([])
    servers.push(mock.server)
    const ctx = await provider({ baseURL: mock.baseURL })

    await expect(ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' }))
      .rejects.toMatchObject({ code: 'credentials-unavailable' })
    expect(mock.requests).toEqual([])
  })
})
