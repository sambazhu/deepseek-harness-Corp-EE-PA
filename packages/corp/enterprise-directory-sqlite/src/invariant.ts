/**
 * Package invariant companion for `@deepseek-ai/dsh-enterprise-directory-sqlite`.
 * @module @deepseek-ai/dsh-enterprise-directory-sqlite/invariant
 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-enterprise-directory-sqlite'
/** Cordis companion plugin name. */
export const name = 'enterprise-directory-sqlite-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']
/** No runtime invariant: schema ownership, foreign keys, and reservation transitions reject at the SQLite operation boundary. */
const install: InvariantInstaller = () => {}
/** Register this package's invariant companion. @param ctx - invariant context. @returns the registration disposer. */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
