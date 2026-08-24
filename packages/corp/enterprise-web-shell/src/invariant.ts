/** Package invariant companion for `@deepseek-ai/dsh-enterprise-web-shell`. @module @deepseek-ai/dsh-enterprise-web-shell/invariant */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-enterprise-web-shell'
/** Cordis companion plugin name. */
export const name = 'enterprise-web-shell-invariant'
/** Service required by this companion. */
export const inject = ['invariants']
/** No runtime invariant: browser slot occupancy is verified by the client composition test. */
const install: InvariantInstaller = () => {}
/** Register this package's invariant companion. @param ctx - invariant context. @returns the registration disposer. */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
