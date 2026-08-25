/**
 * Package invariant companion for `@deepseek-ai/dsh-enterprise-extension-market-web`.
 * @module @deepseek-ai/dsh-enterprise-extension-market-web/invariant
 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-enterprise-extension-market-web'
/** Cordis companion plugin name. */
export const name = 'enterprise-extension-market-web-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']
/** No runtime invariant: authentication and assignment ownership are checked for every request. */
const install: InvariantInstaller = () => {}
/** Register this package's invariant companion. @param ctx - invariant context. @returns the registration disposer. */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
