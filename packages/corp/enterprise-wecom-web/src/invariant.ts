/** Package invariant companion for `@deepseek-ai/dsh-enterprise-wecom-web`. @module @deepseek-ai/dsh-enterprise-wecom-web/invariant */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-enterprise-wecom-web'
/** Cordis companion plugin name. */
export const name = 'enterprise-wecom-web-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']
/** No runtime invariant: every operation resolves its principal and the channel rechecks durable ownership. */
const install: InvariantInstaller = () => {}
/** Register this package's invariant companion. @param ctx - invariant context. @returns the registration disposer. */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
