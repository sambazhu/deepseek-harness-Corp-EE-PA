import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { modelPolicyId } from '@deepseek-ai/dsh-enterprise-identity'
import EnterpriseModelPolicies from '@deepseek-ai/dsh-enterprise-model-policy'

const fibers: Array<Awaited<ReturnType<Context['plugin']>>> = []

afterEach(async () => {
  await Promise.all(fibers.splice(0).map(fiber => fiber.dispose()))
})

describe('enterprise model policies', () => {
  it('resolves detached administrator selections by immutable policy id', async () => {
    const ctx = new Context()
    const fiber = ctx.plugin(EnterpriseModelPolicies, {
      policies: [
        { id: 'default', provider: 'corp-gateway', model: 'deepseek-v4-pro', reasoningEffort: 'high' },
        { id: 'fast', provider: 'corp-gateway', model: 'deepseek-v4-flash' },
      ],
    })
    fibers.push(fiber)
    await fiber
    const first = ctx.enterpriseModelPolicies.resolve(modelPolicyId('default'))
    expect(first).toEqual({ provider: 'corp-gateway', model: 'deepseek-v4-pro', reasoningEffort: 'high' })
    first.provider = 'tampered'
    expect(ctx.enterpriseModelPolicies.resolve(modelPolicyId('default'))).toEqual({
      provider: 'corp-gateway', model: 'deepseek-v4-pro', reasoningEffort: 'high',
    })
    expect(ctx.enterpriseModelPolicies.resolve(modelPolicyId('fast'))).toEqual({
      provider: 'corp-gateway', model: 'deepseek-v4-flash',
    })
    expect(() => ctx.enterpriseModelPolicies.resolve(modelPolicyId('missing'))).toThrow('is not configured')
  })

  it.each([
    [{ policies: [] }, 'requires at least one policy'],
    [{ policies: [{ id: 'default', provider: 'p', model: 'm' }, { id: 'default', provider: 'p', model: 'm2' }] }, 'duplicate'],
    [{ policies: [{ id: 'default', provider: ' p', model: 'm' }] }, 'provider must be trimmed'],
    [{ policies: [{ id: 'default', provider: 'p', model: 'm\nnext' }] }, 'model must be trimmed'],
    [{ policies: [{ id: 'default', provider: 'p', model: 'm', reasoningEffort: ' high' }] }, 'reasoningEffort must be trimmed'],
  ])('rejects invalid deployment policy configuration', (config, message) => {
    expect(() => new EnterpriseModelPolicies(new Context(), config)).toThrow(message)
  })
})
