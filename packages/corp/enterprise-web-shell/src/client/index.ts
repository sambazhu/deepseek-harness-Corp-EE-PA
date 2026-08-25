/** Corporate identity controls for the standard Harness Web shell. */

import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { EnterpriseIdentityBanner } from './EnterpriseIdentityBanner.tsx'

/** Corporate Web shell dictionary keys. */
export type EnterpriseWebShellKey = 'greeting' | 'greetingPrimary' | 'greetingPrimarySecondary' | 'extensionMarket' | 'wecom' | 'logout'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Corporate identity banner and account actions. */
    'enterprise.web': EnterpriseWebShellKey
  }
}

const NS = 'enterprise.web'
const zh = {
  greeting: '{name} 员工，欢迎您',
  greetingPrimary: '{name} 员工，{primary} 一级部门，欢迎您',
  greetingPrimarySecondary: '{name} 员工，{primary} 一级部门，{secondary} 二级部门，欢迎您',
  extensionMarket: 'MCP/Skills 市场',
  wecom: '企微机器人',
  logout: '退出',
} satisfies Record<EnterpriseWebShellKey, string>
const en = {
  greeting: 'Welcome, {name}',
  greetingPrimary: 'Welcome, {name} — {primary}',
  greetingPrimarySecondary: 'Welcome, {name} — {primary} / {secondary}',
  extensionMarket: 'MCP/Skills market',
  wecom: 'WeCom bot',
  logout: 'Sign out',
} satisfies Record<EnterpriseWebShellKey, string>

/** Required client services. */
export const inject = ['locale', 'slots']

/** Register the employee identity banner in the frame-wide overlay. @param ctx - client root context. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'enterprise-web-shell: dictionaries')
  ctx.slots.inject('shell.overlay', function* () {
    yield ctx.slots.register({
      name: 'shell.overlay',
      id: 'enterprise-identity',
      order: 100,
      locale: NS,
    }, EnterpriseIdentityBanner)
  })
}
