import { Context, Service } from '@deepseek-ai/cordis'
import type { EmployeeWecomBindingView } from '@deepseek-ai/dsh-channel-wecom'
import type { EnterprisePrincipal } from '@deepseek-ai/dsh-enterprise-directory'
import {
  employeeId,
  enterpriseChannelAccountId,
  enterpriseIdentitySubject,
} from '@deepseek-ai/dsh-enterprise-identity'
import EnterpriseWecomWeb from '@deepseek-ai/dsh-enterprise-wecom-web'
import WebServer from '@deepseek-ai/dsh-host-webserver'

/** Stable authenticated employee used by the Web composition fixture. */
export const principal: EnterprisePrincipal = Object.freeze({
  employeeId: employeeId('11111111-1111-4111-8111-111111111111'),
  subject: enterpriseIdentitySubject('ums', 'employee-web'),
  roles: Object.freeze(['employee'] as const),
})

class FixtureWebSessions extends Service {
  constructor(ctx: Context) { super(ctx, 'enterpriseWebSessions') }
  resolve(cookie: string | undefined): Promise<EnterprisePrincipal | undefined> {
    return Promise.resolve(cookie === 'fixture=session' ? principal : undefined)
  }
}

/** Credential-free channel facade recording employee-scoped Web operations. */
export class FixtureWecomChannels extends Service {
  readonly calls: string[] = []
  private view: EmployeeWecomBindingView = Object.freeze({})

  constructor(ctx: Context) { super(ctx, 'enterpriseWecomChannels') }

  bindingView(): Promise<EmployeeWecomBindingView> { return Promise.resolve(this.view) }

  bind(owner: EnterprisePrincipal, input: { readonly botId: string; readonly secret: string }): Promise<EmployeeWecomBindingView> {
    this.calls.push(`bind:${owner.employeeId}:${input.botId}:${input.secret}`)
    this.view = Object.freeze({
      status: Object.freeze({
        employeeId: owner.employeeId,
        botId: enterpriseChannelAccountId(input.botId),
        bindingState: 'pending',
        state: 'connected',
      }),
      verificationCode: '12345678',
      verificationExpiresAt: Date.now() + 60_000,
    })
    return Promise.resolve(this.view)
  }

  retry(owner: EnterprisePrincipal): Promise<EmployeeWecomBindingView> {
    this.calls.push(`retry:${owner.employeeId}`)
    return Promise.resolve(this.view)
  }

  regenerateVerificationCode(owner: EnterprisePrincipal): Promise<EmployeeWecomBindingView> {
    this.calls.push(`code:${owner.employeeId}`)
    return Promise.resolve(this.view)
  }

  unbind(owner: EnterprisePrincipal): Promise<void> {
    this.calls.push(`unbind:${owner.employeeId}`)
    this.view = Object.freeze({})
    return Promise.resolve()
  }
}

/** Boot the production Web plugin over real HTTP with trusted fixture dependencies. */
export async function application(): Promise<{
  readonly ctx: Context
  readonly baseURL: string
  readonly channels: FixtureWecomChannels
}> {
  const ctx = new Context()
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(FixtureWebSessions)
  await ctx.plugin(FixtureWecomChannels)
  await ctx.plugin(EnterpriseWecomWeb)
  return {
    ctx,
    baseURL: `http://127.0.0.1:${String(ctx.webServer.port)}`,
    channels: ctx.enterpriseWecomChannels as unknown as FixtureWecomChannels,
  }
}

/** Build one authenticated form request. */
export function post(body?: URLSearchParams): RequestInit {
  return {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: 'fixture=session',
      ...(body === undefined ? {} : { 'content-type': 'application/x-www-form-urlencoded' }),
    },
    ...(body === undefined ? {} : { body }),
  }
}
