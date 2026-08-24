/** Administrator-owned corporate model policy resolver. @module @deepseek-ai/dsh-enterprise-model-policy */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { modelPolicyId, type ModelPolicyId } from '@deepseek-ai/dsh-enterprise-identity'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'

/** One administrator-configured immutable model policy. */
export interface EnterpriseModelPolicyConfig {
  /** Stable policy id referenced by assistant profiles. */
  readonly id: string
  /** Registered administrator-owned provider route. */
  readonly provider: string
  /** Provider-owned model id. */
  readonly model: string
  /** Optional adapter-owned reasoning effort. */
  readonly reasoningEffort?: string
}

/** Corporate model-policy plugin configuration. */
export interface Config {
  /** Complete deployment-owned policy directory. */
  readonly policies: EnterpriseModelPolicyConfig[]
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  policies: z.array(z.object({
    id: z.string().required(),
    provider: z.string().required(),
    model: z.string().required(),
    reasoningEffort: z.string(),
  })).default([]),
})

function requiredValue(value: string, field: string): string {
  if (value.length === 0 || value.trim() !== value || /[\r\n\u2028\u2029]/u.test(value)) {
    throw new TypeError(`enterprise model policy ${field} must be trimmed, non-empty, and single-line`)
  }
  return value
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterpriseModelPolicies: EnterpriseModelPolicies
  }
}

/** Static administrator policy provider consumed by corporate conversation entry points. */
export class EnterpriseModelPolicies extends Service {
  static Config = Config
  private readonly selections = new Map<ModelPolicyId, ModelSelection>()

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'enterpriseModelPolicies')
    if (config.policies.length === 0) throw new TypeError('enterprise model policy configuration requires at least one policy')
    for (const item of config.policies) {
      const id = modelPolicyId(item.id)
      if (this.selections.has(id)) throw new TypeError(`duplicate enterprise model policy "${id}"`)
      const reasoningEffort = item.reasoningEffort === undefined
        ? undefined
        : ReasoningEffortId(requiredValue(item.reasoningEffort, `"${id}" reasoningEffort`))
      this.selections.set(id, Object.freeze({
        provider: requiredValue(item.provider, `"${id}" provider`),
        model: requiredValue(item.model, `"${id}" model`),
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      }))
    }
  }

  /**
   * Resolve one profile-selected policy to a detached Agent model selection.
   * Policy ids are immutable deployment identities: change routing by creating
   * a new id and assigning it to future assistant profiles.
   * @param id - model policy snapshotted in corporate Session ownership.
   * @returns detached provider, model, and optional reasoning selection.
   */
  resolve(id: ModelPolicyId): ModelSelection {
    const selection = this.selections.get(id)
    if (selection === undefined) throw new Error(`enterprise model policy "${id}" is not configured`)
    return { ...selection }
  }
}

export default EnterpriseModelPolicies
