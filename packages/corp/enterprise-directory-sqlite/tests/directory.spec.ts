import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import {
  enterpriseChannelId,
  enterpriseIdentitySubject,
  modelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'
import SqliteEnterpriseDirectory from '@deepseek-ai/dsh-enterprise-directory-sqlite'

const fibers: Array<Awaited<ReturnType<Context['plugin']>>> = []

async function directory() {
  const ctx = new Context()
  const fiber = ctx.plugin(SqliteEnterpriseDirectory, {
    path: ':memory:',
    tenantRoot: '/data/dsh/tenants',
  })
  fibers.push(fiber)
  await fiber
  return ctx.enterpriseDirectory
}

afterEach(async () => {
  await Promise.all(fibers.splice(0).map(async (fiber) => {
    await fiber.dispose()
  }))
})

describe('SQLite enterprise directory', () => {
  it('resolves only bound active employees and refuses rebinding', async () => {
    const store = await directory()
    const first = await store.createEmployee({ displayName: 'Employee A' })
    const second = await store.createEmployee({ roles: ['administrator'] })
    const subject = enterpriseIdentitySubject('corp-oidc', 'subject-a')

    expect(await store.resolvePrincipal(subject)).toBeUndefined()
    await store.bindIdentity({ employeeId: first.id, subject })
    await store.bindIdentity({ employeeId: first.id, subject })
    await expect(store.bindIdentity({ employeeId: second.id, subject })).rejects.toMatchObject({ code: 'conflict' })
    expect(await store.resolvePrincipal(subject)).toEqual({
      employeeId: first.id,
      subject,
      roles: ['employee'],
    })

    await store.setEmployeeStatus(first.id, 'disabled')
    await expect(store.resolvePrincipal(subject)).rejects.toMatchObject({ code: 'disabled' })
  })

  it('atomically provisions an unknown authenticated subject and reuses its employee', async () => {
    const store = await directory()
    const subject = enterpriseIdentitySubject('ums', '1382279592932413440')
    const first = await store.resolveOrProvisionPrincipal({ subject, displayName: 'Employee U' })
    const second = await store.resolveOrProvisionPrincipal({ subject, displayName: 'Ignored Rename' })

    expect(second).toEqual(first)
    await store.setEmployeeStatus(first.employeeId, 'disabled')
    await expect(store.resolveOrProvisionPrincipal({ subject })).rejects.toMatchObject({ code: 'disabled' })
  })

  it('derives the canonical workspace and snapshots composition in ownership', async () => {
    const store = await directory()
    const employee = await store.createEmployee()
    const profile = await store.createAssistantProfile({
      displayName: 'Corporate Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default-finance'),
    })
    const assistant = await store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
    expect(assistant.workspace).toBe(`/data/dsh/tenants/${employee.id}/workspace`)
    expect(await store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })).toEqual(assistant)

    const sessionId = SessionId('session-a')
    const reservation = await store.reserveSessionOwnership({
      sessionId,
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    expect(await store.getSessionOwnership(sessionId)).toBeUndefined()
    reservation.commit()
    expect(await store.getSessionOwnership(sessionId)).toMatchObject({
      sessionId,
      employeeAssistantId: assistant.id,
      employeeId: employee.id,
      channelId: 'web',
      workspace: assistant.workspace,
      agentPreset: 'standard',
      modelPolicyId: 'default-finance',
    })

    reservation.rollback()
    expect(await store.getSessionOwnership(sessionId)).toBeUndefined()
  })

  it('removes safe interrupted reservations and rejects persisted ambiguous ones', async () => {
    const store = await directory()
    const employee = await store.createEmployee()
    const profile = await store.createAssistantProfile({
      displayName: 'Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default'),
    })
    const assistant = await store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
    const safe = SessionId('safe-pending')
    await store.reserveSessionOwnership({ sessionId: safe, employeeAssistantId: assistant.id, channelId: enterpriseChannelId('web') })
    await expect(store.reconcileSessionOwnership([])).resolves.toBeUndefined()

    const ambiguous = SessionId('persisted-pending')
    await store.reserveSessionOwnership({ sessionId: ambiguous, employeeAssistantId: assistant.id, channelId: enterpriseChannelId('wecom') })
    await expect(store.reconcileSessionOwnership([ambiguous])).rejects.toMatchObject({ code: 'reconciliation-required' })
  })
})
