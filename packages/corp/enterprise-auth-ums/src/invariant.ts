/** Package invariant companion for `@deepseek-ai/dsh-enterprise-auth-ums`. @module @deepseek-ai/dsh-enterprise-auth-ums/invariant */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-enterprise-auth-ums'
/** Cordis companion plugin name. */
export const name = 'enterprise-auth-ums-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']
/** No runtime invariant: response validation and token containment are enforced per provider operation. */
const install: InvariantInstaller = () => {}
/** Register this package's invariant companion. @param ctx - invariant context. @returns the registration disposer. */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
