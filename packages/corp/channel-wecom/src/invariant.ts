/** Package invariant companion for `@deepseek-ai/dsh-channel-wecom`. @module @deepseek-ai/dsh-channel-wecom/invariant */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-channel-wecom'
/** Cordis companion plugin name. */
export const name = 'channel-wecom-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']
/** No runtime invariant: every accepted frame is checked against its configured bot and durable receipt transitions. */
const install: InvariantInstaller = () => {}
/** Register this package's invariant companion. @param ctx - invariant context. @returns the registration disposer. */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
