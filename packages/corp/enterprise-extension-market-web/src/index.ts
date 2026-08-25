/**
 * Authenticated employee Web controls for approved MCP and Skill installations.
 * @module @deepseek-ai/dsh-enterprise-extension-market-web
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  assistantProfileId,
  employeeExtensionInstallId,
  enterpriseExtensionCatalogId,
  type AssistantProfileId,
  type EmployeeAssistantId,
} from '@deepseek-ai/dsh-enterprise-identity'
import type { EnterprisePrincipal } from '@deepseek-ai/dsh-enterprise-directory'
import type {} from '@deepseek-ai/dsh-enterprise-web-auth'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { renderEmployeeExtensionMarketPage, type EmployeeExtensionMarketPageView } from './page.ts'

const PAGE_PATH = '/corp/extensions'
const INSTALL_PATH = '/corp/extensions/install'
const REMOVE_PATH = '/corp/extensions/remove'
const MAX_FORM_BYTES = 8 * 1024

/** Enterprise extension market Web configuration. */
export interface Config {
  /** Administrator-owned assistant profile whose assignment receives employee installations. */
  readonly assistantProfileId: string
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({ assistantProfileId: z.string().required() })

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  if (req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
    throw new TypeError('request must use application/x-www-form-urlencoded')
  }
  const declared = Number(req.headers['content-length'] ?? 0)
  if (declared > MAX_FORM_BYTES) throw new RangeError('request is too large')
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
    'content-security-policy': [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join('; '),
  })
  res.end(body)
}

function redirect(res: ServerResponse): void {
  res.writeHead(303, { location: PAGE_PATH, 'cache-control': 'no-store' })
  res.end()
}

/** Server-rendered employee self-service Consumer for the approved extension market. */
export class EnterpriseExtensionMarketWeb extends Service {
  static inject = ['employeeExtensionMarket', 'enterpriseDirectory', 'enterpriseWebSessions', 'webServer']
  static Config = Config
  private readonly profileId: AssistantProfileId

  constructor(ctx: Context, config: Config) {
    super(ctx, 'enterpriseExtensionMarketWeb')
    this.profileId = assistantProfileId(config.assistantProfileId)
  }

  private async principal(req: IncomingMessage, res: ServerResponse): Promise<EnterprisePrincipal | undefined> {
    const principal = await this.ctx.enterpriseWebSessions.resolve(req.headers.cookie)
    if (principal !== undefined) return principal
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ error: 'authentication-required' }))
    return undefined
  }

  private async view(principal: EnterprisePrincipal): Promise<EmployeeExtensionMarketPageView> {
    const assistant = await this.ctx.enterpriseDirectory.findEmployeeAssistant(principal.employeeId, this.profileId)
    if (assistant === undefined || assistant.status !== 'active') throw new Error('authenticated employee has no active extension-market assistant assignment')
    const [mcp, skill, installed] = await Promise.all([
      this.ctx.employeeExtensionMarket.listCatalog('mcp'),
      this.ctx.employeeExtensionMarket.listCatalog('skill'),
      this.ctx.employeeExtensionMarket.listInstalled(principal, assistant.id),
    ])
    return Object.freeze({ installed, catalog: Object.freeze([...mcp, ...skill]) })
  }

  private async page(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }
    const principal = await this.principal(req, res)
    if (principal === undefined) return
    try {
      const view = await this.view(principal)
      html(res, 200, req.method === 'HEAD' ? '' : renderEmployeeExtensionMarketPage(view))
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '企业扩展市场暂时不可用。'
      html(res, 503, renderEmployeeExtensionMarketPage({ installed: [], catalog: [] }, message))
    }
  }

  private async action(
    req: IncomingMessage,
    res: ServerResponse,
    operation: (principal: EnterprisePrincipal, form: URLSearchParams) => Promise<void>,
  ): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    const principal = await this.principal(req, res)
    if (principal === undefined) return
    try {
      const form = await readForm(req)
      await operation(principal, form)
      redirect(res)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '企业扩展操作失败。'
      html(res, 400, renderEmployeeExtensionMarketPage({ installed: [], catalog: [] }, message))
    }
  }

  private async assistantId(principal: EnterprisePrincipal): Promise<EmployeeAssistantId> {
    const assistant = await this.ctx.enterpriseDirectory.findEmployeeAssistant(principal.employeeId, this.profileId)
    if (assistant === undefined || assistant.status !== 'active') throw new Error('authenticated employee has no active extension-market assistant assignment')
    return assistant.id
  }

  *[Service.init](): Generator<() => void, void, void> {
    yield this.ctx.webServer.register({ kind: 'exact', path: PAGE_PATH, handler: (req, res) => this.page(req, res) })
    yield this.ctx.webServer.register({
      kind: 'exact', path: INSTALL_PATH, handler: (req, res) => this.action(req, res, async (principal, form) => {
        const kind = form.get('kind')
        if (kind !== 'mcp' && kind !== 'skill') throw new TypeError('extension kind must be mcp or skill')
        await this.ctx.employeeExtensionMarket.install(principal, {
          employeeAssistantId: await this.assistantId(principal),
          kind,
          catalogId: enterpriseExtensionCatalogId(form.get('catalogId')?.trim() ?? ''),
        })
      }),
    })
    yield this.ctx.webServer.register({
      kind: 'exact', path: REMOVE_PATH, handler: (req, res) => this.action(req, res, async (principal, form) => {
        await this.ctx.employeeExtensionMarket.remove(principal, {
          employeeAssistantId: await this.assistantId(principal),
          installId: employeeExtensionInstallId(form.get('installId')?.trim() ?? ''),
        })
      }),
    })
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    employeeExtensionMarketWeb: EnterpriseExtensionMarketWeb
  }
}

export default EnterpriseExtensionMarketWeb
