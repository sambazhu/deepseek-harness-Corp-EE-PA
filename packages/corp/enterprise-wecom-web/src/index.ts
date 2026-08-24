/** Authenticated employee Web flow for personal WeCom AI Bot binding. @module @deepseek-ai/dsh-enterprise-wecom-web */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import type { EmployeeWecomBindingView } from '@deepseek-ai/dsh-channel-wecom'
import type { EnterprisePrincipal } from '@deepseek-ai/dsh-enterprise-directory'
import type {} from '@deepseek-ai/dsh-enterprise-web-auth'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { renderWecomBindingPage } from './page.ts'

const PAGE_PATH = '/corp/wecom'
const BIND_PATH = '/corp/wecom/bind'
const RETRY_PATH = '/corp/wecom/retry'
const CODE_PATH = '/corp/wecom/code'
const UNBIND_PATH = '/corp/wecom/unbind'
const MAX_FORM_BYTES = 16 * 1024

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  if (req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
    throw new TypeError('request must use application/x-www-form-urlencoded')
  }
  const declared = Number(req.headers['content-length'] ?? 0)
  if (Number.isFinite(declared) && declared > MAX_FORM_BYTES) throw new RangeError('request is too large')
  const chunks: Buffer[] = []
  let received = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    received += buffer.byteLength
    if (received > MAX_FORM_BYTES) throw new RangeError('request is too large')
    chunks.push(buffer)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

function html(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  })
  res.end(body)
}

function redirect(res: ServerResponse): void {
  res.writeHead(303, { location: PAGE_PATH, 'cache-control': 'no-store' })
  res.end()
}

/** Server-rendered employee self-service Web Consumer for the WeCom channel. */
export class EnterpriseWecomWeb extends Service {
  static inject = ['enterpriseWebSessions', 'enterpriseWecomChannels', 'webServer']

  constructor(ctx: Context) {
    super(ctx, 'enterpriseWecomWeb')
  }

  private async principal(req: IncomingMessage, res: ServerResponse): Promise<EnterprisePrincipal | undefined> {
    const principal = await this.ctx.enterpriseWebSessions.resolve(req.headers.cookie)
    if (principal !== undefined) return principal
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ error: 'authentication-required' }))
    return undefined
  }

  private async view(principal: EnterprisePrincipal): Promise<EmployeeWecomBindingView> {
    return this.ctx.enterpriseWecomChannels.bindingView(principal)
  }

  private async page(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }
    const principal = await this.principal(req, res)
    if (principal === undefined) return
    const body = req.method === 'HEAD' ? '' : renderWecomBindingPage(await this.view(principal))
    html(res, 200, body)
  }

  private async action(
    req: IncomingMessage,
    res: ServerResponse,
    operation: (principal: EnterprisePrincipal) => Promise<void>,
  ): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    const principal = await this.principal(req, res)
    if (principal === undefined) return
    try {
      await operation(principal)
      redirect(res)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '企业微信机器人操作失败。'
      html(res, 400, renderWecomBindingPage(await this.view(principal), message))
    }
  }

  *[Service.init](): Generator<() => void, void, void> {
    yield this.ctx.webServer.register({ kind: 'exact', path: PAGE_PATH, handler: (req, res) => this.page(req, res) })
    yield this.ctx.webServer.register({
      kind: 'exact', path: BIND_PATH, handler: (req, res) => this.action(req, res, async (principal) => {
        const form = await readForm(req)
        await this.ctx.enterpriseWecomChannels.bind(principal, {
          botId: form.get('botId')?.trim() ?? '',
          secret: form.get('secret') ?? '',
        })
      }),
    })
    yield this.ctx.webServer.register({
      kind: 'exact', path: RETRY_PATH,
      handler: (req, res) => this.action(req, res, async (principal) => {
        await this.ctx.enterpriseWecomChannels.retry(principal)
      }),
    })
    yield this.ctx.webServer.register({
      kind: 'exact', path: CODE_PATH,
      handler: (req, res) => this.action(req, res, async (principal) => {
        await this.ctx.enterpriseWecomChannels.regenerateVerificationCode(principal)
      }),
    })
    yield this.ctx.webServer.register({
      kind: 'exact', path: UNBIND_PATH,
      handler: (req, res) => this.action(req, res, principal => this.ctx.enterpriseWecomChannels.unbind(principal)),
    })
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterpriseWecomWeb: EnterpriseWecomWeb
  }
}

export default EnterpriseWecomWeb
