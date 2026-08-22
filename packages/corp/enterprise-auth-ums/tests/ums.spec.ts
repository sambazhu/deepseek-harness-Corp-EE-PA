import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import CredentialProvider, {
  type CredentialInfo,
  type CredentialRef,
  type ResolvedCredential,
} from '@deepseek-ai/dsh-credentials'
import UmsEnterpriseAuthenticationProvider from '@deepseek-ai/dsh-enterprise-auth-ums'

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

interface MockUms {
  readonly baseURL: string
  readonly requests: URLSearchParams[]
  readonly server: Server
}

async function ums(responses: unknown[]): Promise<MockUms> {
  const requests: URLSearchParams[] = []
  const server = createServer((req, res) => {
    const handle = async (): Promise<void> => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      requests.push(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))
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
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => { server.close(() => { resolve() }) })))
})

async function provider(baseURL: string, secret?: string): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemoryCredentials, secret)
  await ctx.plugin(UmsEnterpriseAuthenticationProvider, {
    baseURL,
    clientId: 'dsh-client',
    clientSecretRef: 'UMS_TEST_SECRET',
    timeoutMs: 2_000,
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
      { err_code: 0, err_msg: '成功', data: '退出成功' },
    ])
    servers.push(mock.server)
    const ctx = await provider(mock.baseURL, 'client-secret')

    const grant = await ctx.enterpriseAuth.authenticatePassword({ username: 'employee-u', password: 'ad-password' })
    expect(grant.subject).toEqual({ providerId: 'ums', subjectId: '1382279592932413440' })
    expect(grant).toMatchObject({ account: 'employee-u', displayName: 'Employee U' })
    expect(mock.requests[0]?.get('grant_type')).toBe('password')
    expect(mock.requests[0]?.get('client_id')).toBe('dsh-client')
    expect(mock.requests[0]?.get('sysCode')).toBe('dsh-client')
    expect(mock.requests[0]?.get('client_secret')).toBe('client-secret')
    expect(mock.requests[0]?.get('password')).toBe('ad-password')

    await grant.logout()
    expect(mock.requests[1]?.get('access_token')).toBe('provider-token')
  })

  it('preserves provider error codes and rejects malformed success responses', async () => {
    const mock = await ums([
      { err_code: 41001, err_msg: '账号或密码错误' },
      { err_code: 0, err_msg: '成功', data: { access_token: 'missing-id', expires_in: 3600 } },
    ])
    servers.push(mock.server)
    const ctx = await provider(mock.baseURL, 'client-secret')

    await expect(ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'bad' }))
      .rejects.toMatchObject({ code: 'provider-rejected', providerCode: 41001, providerMessage: '账号或密码错误' })
    await expect(ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'good' }))
      .rejects.toMatchObject({ code: 'invalid-response' })
  })

  it('fails before the network when the client-secret reference is absent', async () => {
    const mock = await ums([])
    servers.push(mock.server)
    const ctx = await provider(mock.baseURL)

    await expect(ctx.enterpriseAuth.authenticatePassword({ username: 'u', password: 'p' }))
      .rejects.toMatchObject({ code: 'credentials-unavailable' })
    expect(mock.requests).toEqual([])
  })
})
