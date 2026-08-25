import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { SessionId } from '@deepseek-ai/dsh-session'
import { MessageId } from '@deepseek-ai/dsh-llm'
import {
  enterpriseChannelAccountId,
  enterpriseChannelConversationId,
  enterpriseChannelId,
  enterpriseIdentitySubject,
  enterpriseInboundMessageId,
  assistantProfileId,
  employeeAssistantId,
  employeeExtensionInstallId,
  employeeExtensionRevisionId,
  enterpriseExtensionCatalogId,
  enterpriseDepartmentId,
  employeeId,
  identitySubjectId,
  modelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'
import SqliteEnterpriseDirectory, { resolveSpec } from '@deepseek-ai/dsh-enterprise-directory-sqlite'

const fibers: Array<Awaited<ReturnType<Context['plugin']>>> = []
const roots: string[] = []
const tenantRoots = new WeakMap<object, string>()

async function directory() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-enterprise-directory-'))
  const tenantRoot = join(root, 'tenants')
  roots.push(root)
  const ctx = new Context()
  const fiber = ctx.plugin(SqliteEnterpriseDirectory, {
    path: ':memory:',
    tenantRoot,
  })
  fibers.push(fiber)
  await fiber
  const store = ctx.enterpriseDirectory
  tenantRoots.set(store, tenantRoot)
  return store
}

function tenantRoot(store: Awaited<ReturnType<typeof directory>>): string {
  const root = tenantRoots.get(store)
  if (root === undefined) throw new Error('test directory has no tenant root')
  return root
}

function database(store: Awaited<ReturnType<typeof directory>>): DatabaseSync {
  return (store as unknown as { db: DatabaseSync }).db
}

async function assignment(store: Awaited<ReturnType<typeof directory>>, suffix = '') {
  const employee = await store.createEmployee()
  const profile = await store.createAssistantProfile({
    displayName: `Assistant${suffix}`,
    agentPreset: 'standard',
    modelPolicyId: modelPolicyId('default'),
  })
  const assistant = await store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
  return { employee, profile, assistant }
}

afterEach(async () => {
  await Promise.all(fibers.splice(0).map(async (fiber) => {
    await fiber.dispose()
  }))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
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
    await expect(store.resolveOrProvisionPrincipal({ subject: enterpriseIdentitySubject('ums', 'no-display-name') }))
      .resolves.toMatchObject({ roles: ['employee'] })
  })

  it('persists authenticated employee profiles without changing authorization', async () => {
    const store = await directory()
    const subject = enterpriseIdentitySubject('ums', 'stable-profile-user')
    const principal = await store.resolveOrProvisionPrincipal({ subject, displayName: 'Provisioned Name' })
    await expect(store.getEmployeeProfile(principal.employeeId)).resolves.toEqual({
      employeeId: principal.employeeId,
      displayName: 'Provisioned Name',
      departmentPath: [],
    })
    const withoutDisplay = await store.resolveOrProvisionPrincipal({
      subject: enterpriseIdentitySubject('ums', 'profile-without-display'),
    })
    await expect(store.getEmployeeProfile(withoutDisplay.employeeId)).resolves.toEqual({
      employeeId: withoutDisplay.employeeId,
      departmentPath: [],
    })
    await expect(store.syncEmployeeProfile({
      employeeId: principal.employeeId,
      subject,
      profile: { departmentPath: [] },
    })).resolves.toMatchObject({ employeeId: principal.employeeId, sourceProviderId: 'ums', departmentPath: [] })

    const synced = await store.syncEmployeeProfile({
      employeeId: principal.employeeId,
      subject,
      profile: {
        displayName: 'Employee U',
        email: 'employee-u@example.test',
        departmentId: enterpriseDepartmentId('dept-leaf'),
        departmentName: 'Research',
        departmentPath: [
          { id: enterpriseDepartmentId('dept-primary'), name: 'Head Office', level: 1 },
          { id: enterpriseDepartmentId('dept-secondary'), name: 'Technology', level: 2 },
          { id: enterpriseDepartmentId('dept-leaf'), name: 'Research', level: 3 },
        ],
      },
    })
    expect(synced).toMatchObject({
      employeeId: principal.employeeId,
      displayName: 'Employee U',
      email: 'employee-u@example.test',
      departmentId: 'dept-leaf',
      departmentName: 'Research',
      sourceProviderId: 'ums',
    })
    expect(synced.departmentPath).toHaveLength(3)
    expect(synced.syncedAt).toEqual(expect.any(Number))
    await expect(store.resolvePrincipal(subject)).resolves.toEqual(principal)
    await expect(store.getEmployeeProfile(principal.employeeId)).resolves.toEqual(synced)

    await expect(store.syncEmployeeProfile({
      employeeId: principal.employeeId,
      subject: enterpriseIdentitySubject('ums', 'unbound-user'),
      profile: { departmentPath: [] },
    })).rejects.toMatchObject({ code: 'ownership-mismatch' })
    await expect(store.syncEmployeeProfile({
      employeeId: employeeId('00000000-0000-4000-8000-000000000099'),
      subject,
      profile: { departmentPath: [] },
    })).rejects.toMatchObject({ code: 'not-found' })
    await expect(store.getEmployeeProfile(employeeId('00000000-0000-4000-8000-000000000099'))).resolves.toBeUndefined()

    await store.setEmployeeStatus(principal.employeeId, 'disabled')
    await expect(store.syncEmployeeProfile({
      employeeId: principal.employeeId,
      subject,
      profile: { departmentPath: [] },
    })).rejects.toMatchObject({ code: 'disabled' })
  })

  it('rejects invalid employee profile metadata before persistence', async () => {
    const store = await directory()
    const subject = enterpriseIdentitySubject('ums', 'invalid-profile-user')
    const principal = await store.resolveOrProvisionPrincipal({ subject })
    const profile = (value: Parameters<typeof store.syncEmployeeProfile>[0]['profile']) => store.syncEmployeeProfile({
      employeeId: principal.employeeId,
      subject,
      profile: value,
    })

    await expect(profile({ displayName: ' Employee ', departmentPath: [] })).rejects.toThrow(/profile displayName must be trimmed/)
    await expect(profile({ email: 'x'.repeat(321), departmentPath: [] })).rejects.toThrow(/profile email.*at most 320/)
    await expect(profile({ departmentId: enterpriseDepartmentId('dept-only'), departmentPath: [] }))
      .rejects.toThrow(/departmentId and departmentName must be configured together/)
    await expect(profile({ departmentName: 'Name only', departmentPath: [] }))
      .rejects.toThrow(/departmentId and departmentName must be configured together/)
    await expect(profile({
      departmentPath: Array.from({ length: 33 }, (_, index) => ({
        id: enterpriseDepartmentId(`dept-${String(index)}`), name: `Department ${String(index)}`, level: index + 1,
      })),
    })).rejects.toThrow(/departmentPath must contain at most 32/)
    await expect(profile({
      departmentPath: [{ id: enterpriseDepartmentId('dept'), name: '', level: 1 }],
    })).rejects.toThrow(/department name must be trimmed/)
    await expect(profile({
      departmentPath: [{ id: enterpriseDepartmentId('dept'), name: 'Department', level: 0 }],
    })).rejects.toThrow(/department level must be a positive integer/)
  })

  it('owns one channel account per employee and activates provider identity proof atomically', async () => {
    const store = await directory()
    const first = await store.createEmployee()
    const second = await store.createEmployee()
    const channelId = enterpriseChannelId('wecom')
    const accountId = enterpriseChannelAccountId('bot-a')
    const pending = await store.createEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: accountId,
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_A'),
    })
    expect(pending).toMatchObject({ employeeId: first.id, channelAccountId: accountId, state: 'pending' })
    expect(await store.getEmployeeChannelAccount(channelId, first.id)).toEqual(pending)
    expect(await store.getChannelAccount(channelId, accountId)).toEqual(pending)
    await expect(store.listEmployeeChannelAccounts(channelId)).resolves.toEqual([pending])
    await expect(store.createEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: enterpriseChannelAccountId('bot-b'),
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_B'),
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(store.createEmployeeChannelAccount({
      employeeId: employeeId('00000000-0000-4000-8000-000000000099'),
      channelId,
      channelAccountId: enterpriseChannelAccountId('missing-employee-bot'),
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_MISSING'),
    })).rejects.toMatchObject({ code: 'not-found' })
    const disabled = await store.createEmployee()
    await store.setEmployeeStatus(disabled.id, 'disabled')
    await expect(store.createEmployeeChannelAccount({
      employeeId: disabled.id,
      channelId,
      channelAccountId: enterpriseChannelAccountId('disabled-employee-bot'),
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_DISABLED'),
    })).rejects.toMatchObject({ code: 'disabled' })
    await expect(store.createEmployeeChannelAccount({
      employeeId: second.id,
      channelId,
      channelAccountId: accountId,
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_C'),
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(store.createEmployeeChannelAccount({
      employeeId: second.id,
      channelId: enterpriseChannelId('other-channel'),
      channelAccountId: enterpriseChannelAccountId('other-bot'),
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_A'),
    })).rejects.toMatchObject({ code: 'conflict' })

    await expect(store.removeEmployeeChannelAccount(channelId, first.id)).resolves.toEqual(pending)
    const secondPending = await store.createEmployeeChannelAccount({
      employeeId: second.id,
      channelId,
      channelAccountId: accountId,
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_C'),
    })
    expect(secondPending).toMatchObject({ employeeId: second.id, state: 'pending' })
    await store.removeEmployeeChannelAccount(channelId, second.id)
    await store.createEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: accountId,
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_A'),
    })

    await expect(store.activateEmployeeChannelAccount({
      employeeId: second.id,
      channelId,
      channelAccountId: accountId,
      subject: enterpriseIdentitySubject('wecom', '["bot-a","missing-account"]'),
    })).rejects.toMatchObject({ code: 'not-found' })
    await expect(store.activateEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: enterpriseChannelAccountId('wrong-bot'),
      subject: enterpriseIdentitySubject('wecom', '["bot-a","wrong-account"]'),
    })).rejects.toMatchObject({ code: 'ownership-mismatch' })
    const conflictingSubject = enterpriseIdentitySubject('wecom', '["bot-a","conflicting-user"]')
    await store.bindIdentity({ employeeId: second.id, subject: conflictingSubject })
    await expect(store.activateEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: accountId,
      subject: conflictingSubject,
    })).rejects.toMatchObject({ code: 'conflict' })

    const subject = enterpriseIdentitySubject('wecom', '["bot-a","user-a"]')
    const active = await store.activateEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: accountId,
      subject,
    })
    expect(active).toMatchObject({ state: 'active', subject })
    await expect(store.activateEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: accountId,
      subject,
    })).resolves.toEqual(active)
    await expect(store.activateEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: accountId,
      subject: enterpriseIdentitySubject('wecom', '["bot-a","other-user"]'),
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(store.resolvePrincipal(subject)).resolves.toMatchObject({ employeeId: first.id })

    await expect(store.removeEmployeeChannelAccount(channelId, first.id)).resolves.toEqual(active)
    await store.createEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: accountId,
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_A_REBOUND'),
    })
    await expect(store.activateEmployeeChannelAccount({
      employeeId: first.id,
      channelId,
      channelAccountId: accountId,
      subject,
    })).resolves.toMatchObject({ state: 'active', subject })
    await expect(store.removeEmployeeChannelAccount(channelId, first.id)).resolves.toMatchObject({ state: 'active' })
    await expect(store.removeEmployeeChannelAccount(channelId, first.id)).resolves.toBeUndefined()
    await expect(store.getEmployeeChannelAccount(channelId, first.id)).resolves.toBeUndefined()
    await expect(store.getChannelAccount(channelId, enterpriseChannelAccountId('missing-bot'))).resolves.toBeUndefined()
    await expect(store.createEmployeeChannelAccount({
      employeeId: second.id,
      channelId,
      channelAccountId: accountId,
      credentialRef: credentialRef('DSH_WECOM_BOT_SECRET_C'),
    })).rejects.toMatchObject({ code: 'conflict' })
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
    expect(assistant.workspace).toBe(join(tenantRoot(store), employee.id, 'workspace'))
    if (process.platform !== 'win32') expect(statSync(assistant.workspace).mode & 0o777).toBe(0o700)
    rmSync(assistant.workspace, { recursive: true })
    expect(await store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })).toEqual(assistant)
    expect(statSync(assistant.workspace).isDirectory()).toBe(true)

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

  it('refuses link-shaped or non-directory workspace paths before publishing an assignment', async () => {
    const rootStore = await directory()
    const rootProfile = await rootStore.createAssistantProfile({
      displayName: 'Root Link Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default'),
    })
    const rootEmployee = await rootStore.createEmployee()
    const rootTarget = mkdtempSync(join(tmpdir(), 'dsh-enterprise-tenant-target-'))
    roots.push(rootTarget)
    symlinkSync(rootTarget, tenantRoot(rootStore), process.platform === 'win32' ? 'junction' : 'dir')
    const rootAssignment = rootStore.assignEmployeeAssistant({ employeeId: rootEmployee.id, profileId: rootProfile.id })
    await expect(rootAssignment).rejects.toMatchObject({ code: 'invalid-state' })
    await expect(rootAssignment).rejects.toThrow('tenantRoot')
    await expect(rootStore.findEmployeeAssistant(rootEmployee.id, rootProfile.id)).resolves.toBeUndefined()

    const store = await directory()
    const profile = await store.createAssistantProfile({
      displayName: 'Corporate Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default'),
    })
    const linkedEmployee = await store.createEmployee()
    const linkedTarget = mkdtempSync(join(tmpdir(), 'dsh-enterprise-workspace-target-'))
    roots.push(linkedTarget)
    mkdirSync(tenantRoot(store), { recursive: true })
    symlinkSync(linkedTarget, join(tenantRoot(store), linkedEmployee.id), process.platform === 'win32' ? 'junction' : 'dir')
    const linkedAssignment = store.assignEmployeeAssistant({ employeeId: linkedEmployee.id, profileId: profile.id })
    await expect(linkedAssignment).rejects.toMatchObject({ code: 'invalid-state' })
    await expect(linkedAssignment).rejects.toThrow('must be a real directory')
    await expect(store.findEmployeeAssistant(linkedEmployee.id, profile.id)).resolves.toBeUndefined()

    const fileEmployee = await store.createEmployee()
    const employeeRoot = join(tenantRoot(store), fileEmployee.id)
    mkdirSync(employeeRoot, { recursive: true })
    writeFileSync(join(employeeRoot, 'workspace'), 'not a directory')
    const fileAssignment = store.assignEmployeeAssistant({ employeeId: fileEmployee.id, profileId: profile.id })
    await expect(fileAssignment).rejects.toMatchObject({ code: 'invalid-state' })
    await expect(fileAssignment).rejects.toThrow('could not be provisioned')
    await expect(store.findEmployeeAssistant(fileEmployee.id, profile.id)).resolves.toBeUndefined()
  })

  it('rejects a persisted assignment outside the configured tenant root', async () => {
    const store = await directory()
    const { employee, profile, assistant } = await assignment(store)
    database(store).prepare('UPDATE employee_assistants SET workspace = ? WHERE id = ?')
      .run(join(tmpdir(), 'other-tenant', employee.id, 'workspace'), assistant.id)

    const reassignment = store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
    await expect(reassignment).rejects.toMatchObject({ code: 'invalid-state' })
    await expect(reassignment).rejects.toThrow('outside the configured tenantRoot')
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

  it('commits channel binding and Session ownership as one reservation', async () => {
    const store = await directory()
    const employee = await store.createEmployee()
    const profile = await store.createAssistantProfile({
      displayName: 'WeCom Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default'),
    })
    const assistant = await store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
    expect(await store.findEmployeeAssistant(employee.id, profile.id)).toEqual(assistant)
    const input = {
      sessionId: SessionId('wecom-session'),
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    }
    const reserved = await store.reserveChannelConversation(input)
    expect(reserved.kind).toBe('reserved')
    expect(await store.getSessionOwnership(input.sessionId)).toBeUndefined()
    if (reserved.kind !== 'reserved') throw new Error('expected a new channel reservation')
    reserved.commit()
    expect(await store.getSessionOwnership(input.sessionId)).toMatchObject({
      sessionId: input.sessionId,
      employeeId: employee.id,
      employeeAssistantId: assistant.id,
      channelId: 'wecom',
    })

    const existing = await store.reserveChannelConversation({ ...input, sessionId: SessionId('unused-session') })
    expect(existing).toMatchObject({
      kind: 'existing',
      binding: {
        sessionId: input.sessionId,
        channelAccountId: 'bot-a',
        channelConversationId: 'user-a',
      },
    })
    reserved.rollback()
    expect(await store.getSessionOwnership(input.sessionId)).toBeUndefined()
    const afterRollback = await store.reserveChannelConversation({ ...input, sessionId: SessionId('replacement-session') })
    expect(afterRollback.kind).toBe('reserved')
  })

  it('deduplicates inbound receipts and enforces durable transition identities', async () => {
    const store = await directory()
    const employee = await store.createEmployee()
    const profile = await store.createAssistantProfile({
      displayName: 'WeCom Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default'),
    })
    const assistant = await store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
    const conversation = await store.reserveChannelConversation({
      sessionId: SessionId('receipt-session'),
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    })
    if (conversation.kind !== 'reserved') throw new Error('expected a new channel reservation')
    conversation.commit()
    const key = {
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('message-a'),
    }
    const accepted = await store.acceptInboundReceipt({
      ...key,
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'hello',
    })
    expect(accepted).toMatchObject({ created: true, receipt: { state: 'accepted', promptText: 'hello' } })
    await expect(store.acceptInboundReceipt({
      ...key,
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'tampered',
    })).rejects.toMatchObject({ code: 'conflict' })
    const duplicate = await store.acceptInboundReceipt({
      ...key,
      senderSubjectId: identitySubjectId('user-a'),
      promptText: 'hello',
    })
    expect(duplicate.created).toBe(false)

    const route = {
      ...key,
      employeeId: employee.id,
      sessionId: conversation.binding.sessionId,
      userMessageId: MessageId('user-message-a'),
    }
    await expect(store.routeInboundReceipt(route)).resolves.toMatchObject({ state: 'processing', ...route })
    await expect(store.routeInboundReceipt({ ...route, userMessageId: MessageId('other-message') }))
      .rejects.toMatchObject({ code: 'conflict' })
    await expect(store.completeInboundReceipt({ ...key, replyText: 'answer' }))
      .resolves.toMatchObject({ state: 'completed', replyText: 'answer' })
    expect(await store.listPendingInboundReceipts(key.channelId, key.channelAccountId)).toHaveLength(1)
    await expect(store.markInboundReceiptReplied(key)).resolves.toMatchObject({ state: 'replied' })
    await expect(store.markInboundReceiptReplied(key)).resolves.toMatchObject({ state: 'replied' })
    await expect(store.listPendingInboundReceipts(key.channelId, key.channelAccountId)).resolves.toEqual([])
  })

  it('validates configuration, display values, roles, presets, and public lookup misses', async () => {
    expect(() => resolveSpec({ path: ':memory:', tenantRoot: 'relative' })).toThrow(/tenantRoot must be absolute/)
    const spec = resolveSpec({ path: './directory.sqlite', tenantRoot: '/data/../data/dsh', journalMode: 'delete' })
    expect(spec.path).toMatch(/directory\.sqlite$/u)
    expect(spec).toMatchObject({
      tenantRoot: '/data/dsh',
      journalMode: 'delete',
    })
    const store = await directory()
    await expect(store.createEmployee({ displayName: '' })).rejects.toThrow(/displayName must be trimmed/)
    await expect(store.createEmployee({ displayName: ' Employee ' })).rejects.toThrow(/displayName must be trimmed/)
    await expect(store.createEmployee({ displayName: 'x'.repeat(201) })).rejects.toThrow(/at most 200/)
    await expect(store.createEmployee({ roles: ['auditor'] as never })).rejects.toThrow(/unknown enterprise role/)
    await expect(store.createAssistantProfile({ displayName: '', agentPreset: 'standard', modelPolicyId: modelPolicyId('default') }))
      .rejects.toThrow(/displayName must be trimmed/)
    await expect(store.createAssistantProfile({ displayName: 'Assistant', agentPreset: 'bad preset', modelPolicyId: modelPolicyId('default') }))
      .rejects.toThrow(/agent preset/)
    await expect(store.setEmployeeStatus(employeeId('00000000-0000-4000-8000-000000000001'), 'disabled'))
      .rejects.toMatchObject({ code: 'not-found' })
    await expect(store.bindIdentity({
      employeeId: employeeId('00000000-0000-4000-8000-000000000001'),
      subject: enterpriseIdentitySubject('ums', 'missing'),
    })).rejects.toMatchObject({ code: 'not-found' })
    await expect(store.getAssistantProfile(assistantProfileId('00000000-0000-4000-8000-000000000002'))).resolves.toBeUndefined()
    await expect(store.getEmployeeAssistant(employeeAssistantId('00000000-0000-4000-8000-000000000003'))).resolves.toBeUndefined()
    await expect(store.findEmployeeAssistant(
      employeeId('00000000-0000-4000-8000-000000000001'),
      assistantProfileId('00000000-0000-4000-8000-000000000002'),
    )).resolves.toBeUndefined()
  })

  it('publishes immutable extension revisions and snapshots them into new Sessions', async () => {
    const store = await directory()
    const employee = await store.createEmployee()
    const profile = await store.createAssistantProfile({
      displayName: 'Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default'),
    })
    expect(await store.getAssistantProfile(profile.id)).toEqual(profile)
    const assistant = await store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
    const first = await store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [
        {
          id: employeeExtensionInstallId('00000000-0000-4000-8000-000000000004'),
          kind: 'mcp',
          catalogId: enterpriseExtensionCatalogId('market-mcp'),
          name: 'Knowledge MCP',
          version: '1.0.0',
          serverName: 'knowledge',
          url: 'http://mcp.internal.example/service',
          headers: { Authorization: credentialRef('DSH_EMPLOYEE_MCP_KEY') },
        },
        {
          id: employeeExtensionInstallId('00000000-0000-4000-8000-000000000005'),
          kind: 'skill',
          catalogId: enterpriseExtensionCatalogId('market-skill'),
          name: 'Research Skill',
          version: '2.0.0',
          skillName: 'market-research',
          description: 'Research internal sources',
          body: '# Research\n\nUse approved sources.',
        },
      ],
    })
    expect(await store.getEmployeeAssistant(assistant.id)).toMatchObject({ extensionRevisionId: first.id })
    await expect(store.getEmployeeExtensionRevision(first.id)).resolves.toEqual(first)
    const second = await store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      expectedCurrentRevisionId: first.id,
      installations: first.installations.slice(1),
    })
    expect(second).toMatchObject({ parentRevisionId: first.id })
    await expect(store.getEmployeeExtensionRevision(second.id)).resolves.toEqual(second)
    await expect(store.getEmployeeExtensionRevision(first.id)).resolves.toEqual(first)
    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      expectedCurrentRevisionId: first.id,
      installations: [],
    })).rejects.toMatchObject({ code: 'conflict' })
    const reservation = await store.reserveSessionOwnership({
      sessionId: SessionId('revision-session'),
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    expect(reservation.ownership).toMatchObject({ extensionRevisionId: second.id })
    reservation.commit()
    await expect(store.listSessionOwnership(employee.id)).resolves.toEqual([
      expect.objectContaining({ sessionId: 'revision-session', extensionRevisionId: second.id }),
    ])

    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      expectedCurrentRevisionId: second.id,
      installations: [first.installations[0]!, first.installations[0]!],
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      expectedCurrentRevisionId: second.id,
      installations: [
        first.installations[1]!,
        { ...first.installations[1]!, id: employeeExtensionInstallId('00000000-0000-4000-8000-000000000012') },
      ],
    })).rejects.toMatchObject({ code: 'conflict' })
    await expect(store.getEmployeeExtensionRevision(employeeExtensionRevisionId('00000000-0000-4000-8000-000000000006')))
      .resolves.toBeUndefined()

  })

  it('rejects invalid assignment sources and extension snapshots', async () => {
    const store = await directory()
    const employee = await store.createEmployee()
    const profile = await store.createAssistantProfile({
      displayName: 'Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default'),
    })
    const assistant = await store.assignEmployeeAssistant({ employeeId: employee.id, profileId: profile.id })
    const base = {
      id: employeeExtensionInstallId('00000000-0000-4000-8000-000000000007'),
      kind: 'mcp' as const,
      catalogId: enterpriseExtensionCatalogId('market-mcp'),
      name: 'Knowledge MCP',
      version: '1.0.0',
      serverName: 'knowledge',
      url: 'http://mcp.internal.example/service',
      headers: {},
    }
    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{ ...base, url: 'ftp://mcp.internal.example/service' }],
    })).rejects.toThrow(/absolute http or https URL/)
    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{ ...base, url: 'relative' }],
    })).rejects.toThrow(/absolute http or https URL/)
    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{ ...base, name: '' }],
    })).rejects.toThrow(/must be trimmed, non-empty/)
    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{ ...base, serverName: 'bad server' }],
    })).rejects.toThrow(/serverName/)
    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{ ...base, headers: { 'Bad Header': credentialRef('BAD_HEADER') } }],
    })).rejects.toThrow(/header name/)
    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{
        id: employeeExtensionInstallId('00000000-0000-4000-8000-000000000010'),
        kind: 'skill',
        catalogId: enterpriseExtensionCatalogId('bad-skill-name'),
        name: 'Bad Skill Name',
        version: '1',
        skillName: 'Bad Skill Name',
        description: 'Invalid runtime name',
        body: '# Invalid',
      }],
    })).rejects.toThrow(/skillName/)
    await expect(store.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      installations: [{
        id: employeeExtensionInstallId('00000000-0000-4000-8000-000000000011'),
        kind: 'skill',
        catalogId: enterpriseExtensionCatalogId('oversize-skill'),
        name: 'Oversize Skill',
        version: '1',
        skillName: 'oversize-skill',
        description: 'Oversize runtime body',
        body: 'x'.repeat(1_048_577),
      }],
    })).rejects.toThrow(/at most 1048576 bytes/)

    await expect(store.assignEmployeeAssistant({
      employeeId: employeeId('00000000-0000-4000-8000-000000000008'),
      profileId: profile.id,
    })).rejects.toMatchObject({ code: 'not-found' })
    const second = await store.createEmployee()
    await expect(store.assignEmployeeAssistant({
      employeeId: second.id,
      profileId: assistantProfileId('00000000-0000-4000-8000-000000000009'),
    })).rejects.toMatchObject({ code: 'not-found' })
    await store.setEmployeeStatus(second.id, 'disabled')
    await expect(store.assignEmployeeAssistant({ employeeId: second.id, profileId: profile.id }))
      .rejects.toMatchObject({ code: 'disabled' })

    database(store).prepare("UPDATE assistant_profiles SET status = 'disabled' WHERE id = ?").run(profile.id)
    const third = await store.createEmployee()
    await expect(store.assignEmployeeAssistant({ employeeId: third.id, profileId: profile.id }))
      .rejects.toMatchObject({ code: 'disabled' })
  })

  it('enforces Session and channel reservation state changes', async () => {
    const store = await directory()
    const { assistant } = await assignment(store)
    const missing = employeeAssistantId('00000000-0000-4000-8000-000000000007')
    await expect(store.reserveSessionOwnership({
      sessionId: SessionId('missing-assistant'),
      employeeAssistantId: missing,
      channelId: enterpriseChannelId('web'),
    })).rejects.toMatchObject({ code: 'not-found' })
    await expect(store.reserveChannelConversation({
      sessionId: SessionId('missing-channel-assistant'),
      employeeAssistantId: missing,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('missing-user'),
    })).rejects.toMatchObject({ code: 'not-found' })

    const rolledBack = await store.reserveSessionOwnership({
      sessionId: SessionId('rolled-back'),
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    rolledBack.rollback()
    rolledBack.rollback()
    expect(() => { rolledBack.commit() }).toThrow(/already rolled back/)

    const committed = await store.reserveSessionOwnership({
      sessionId: SessionId('committed-twice'),
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })
    committed.commit()
    expect(() => { committed.commit() }).toThrow(/no longer pending/)

    database(store).prepare("UPDATE employee_assistants SET status = 'disabled' WHERE id = ?").run(assistant.id)
    await expect(store.reserveSessionOwnership({
      sessionId: SessionId('disabled-assignment'),
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('web'),
    })).rejects.toMatchObject({ code: 'disabled' })
    await expect(store.reserveChannelConversation({
      sessionId: SessionId('disabled-channel-assignment'),
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('disabled-user'),
    })).rejects.toMatchObject({ code: 'disabled' })
  })

  it('rejects competing channel reservations and makes commit and rollback single-shot', async () => {
    const store = await directory()
    const first = await assignment(store, ' A')
    const second = await assignment(store, ' B')
    const base = {
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    }
    const pending = await store.reserveChannelConversation({ ...base, sessionId: SessionId('pending'), employeeAssistantId: first.assistant.id })
    await expect(store.reserveChannelConversation({ ...base, sessionId: SessionId('contender'), employeeAssistantId: first.assistant.id }))
      .rejects.toMatchObject({ code: 'conflict' })
    if (pending.kind !== 'reserved') throw new Error('expected pending reservation')
    pending.commit()
    expect(() => { pending.commit() }).toThrow(/no longer pending/)

    await expect(store.reserveChannelConversation({ ...base, sessionId: SessionId('other-owner'), employeeAssistantId: second.assistant.id }))
      .rejects.toMatchObject({ code: 'ownership-mismatch' })
    await expect(store.reserveChannelConversation({
      ...base,
      sessionId: SessionId('missing-requested'),
      employeeAssistantId: employeeAssistantId('00000000-0000-4000-8000-000000000008'),
    })).rejects.toMatchObject({ code: 'not-found' })

    const other = await store.reserveChannelConversation({
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-b'),
      sessionId: SessionId('rolled-back-channel'),
      employeeAssistantId: first.assistant.id,
    })
    if (other.kind !== 'reserved') throw new Error('expected new reservation')
    other.rollback()
    other.rollback()
    expect(() => { other.commit() }).toThrow(/already rolled back/)
  })

  it('enforces every receipt terminal and replay transition', async () => {
    const store = await directory()
    const { employee, assistant } = await assignment(store)
    const conversation = await store.reserveChannelConversation({
      sessionId: SessionId('receipt-transitions'),
      employeeAssistantId: assistant.id,
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      channelConversationId: enterpriseChannelConversationId('user-a'),
    })
    if (conversation.kind !== 'reserved') throw new Error('expected channel reservation')
    conversation.commit()
    const key = {
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('transition-a'),
    }
    const missing = { ...key, inboundMessageId: enterpriseInboundMessageId('missing') }
    await expect(store.getInboundReceipt(missing)).resolves.toBeUndefined()
    await expect(store.routeInboundReceipt({
      ...missing,
      employeeId: employee.id,
      sessionId: conversation.binding.sessionId,
      userMessageId: MessageId('missing'),
    })).rejects.toMatchObject({ code: 'not-found' })
    await store.acceptInboundReceipt({ ...key, senderSubjectId: identitySubjectId('user-a'), promptText: 'hello' })
    await expect(store.completeInboundReceipt({ ...key, replyText: 'too soon' })).rejects.toMatchObject({ code: 'invalid-state' })
    await expect(store.markInboundReceiptReplied(key)).rejects.toMatchObject({ code: 'invalid-state' })
    const route = {
      ...key,
      employeeId: employee.id,
      sessionId: conversation.binding.sessionId,
      userMessageId: MessageId('message-a'),
    }
    await store.routeInboundReceipt(route)
    await expect(store.routeInboundReceipt(route)).resolves.toMatchObject({ state: 'processing' })
    await store.completeInboundReceipt({ ...key, replyText: 'answer' })
    await expect(store.completeInboundReceipt({ ...key, replyText: 'answer' })).resolves.toMatchObject({ state: 'completed' })
    await expect(store.completeInboundReceipt({ ...key, replyText: 'different' })).rejects.toMatchObject({ code: 'conflict' })
    await expect(store.failInboundReceipt({ ...key, replyText: 'failed', failureCode: 'late' }))
      .rejects.toMatchObject({ code: 'invalid-state' })

    const failedKey = { ...key, inboundMessageId: enterpriseInboundMessageId('transition-failed') }
    await store.acceptInboundReceipt({ ...failedKey, senderSubjectId: identitySubjectId('user-a'), promptText: 'fail' })
    await store.failInboundReceipt({ ...failedKey, replyText: 'unable', failureCode: 'provider-error' })
    await expect(store.failInboundReceipt({ ...failedKey, replyText: 'unable', failureCode: 'provider-error' }))
      .resolves.toMatchObject({ state: 'failed' })
    await expect(store.failInboundReceipt({ ...failedKey, replyText: 'different', failureCode: 'provider-error' }))
      .rejects.toMatchObject({ code: 'conflict' })
    await expect(store.routeInboundReceipt({ ...route, ...failedKey })).rejects.toMatchObject({ code: 'invalid-state' })
    await store.markInboundReceiptReplied(failedKey)
    await expect(store.failInboundReceipt({ ...failedKey, replyText: 'unable', failureCode: 'provider-error' }))
      .resolves.toMatchObject({ state: 'replied' })
    expect(await store.getInboundReceipt(failedKey)).toMatchObject({ state: 'replied', failureCode: 'provider-error' })
  })

  it('rejects corrupted durable values instead of normalizing them', async () => {
    const store = await directory()
    const employee = await store.createEmployee()
    const subject = enterpriseIdentitySubject('ums', 'corrupt-user')
    await store.bindIdentity({ employeeId: employee.id, subject })
    const db = database(store)
    db.exec('PRAGMA ignore_check_constraints = ON')
    db.prepare("UPDATE employees SET roles_json = '{}' WHERE id = ?").run(employee.id)
    await expect(store.resolvePrincipal(subject)).rejects.toThrow(/invalid durable roles/)
    db.prepare("UPDATE employees SET roles_json = '[\"auditor\"]' WHERE id = ?").run(employee.id)
    await expect(store.resolvePrincipal(subject)).rejects.toThrow(/unknown enterprise role/)
    db.prepare("UPDATE employees SET roles_json = '[\"employee\"]', status = 'corrupt' WHERE id = ?").run(employee.id)
    await expect(store.resolvePrincipal(subject)).rejects.toThrow(/invalid durable enterprise record status/)

    const receiptKey = {
      channelId: enterpriseChannelId('wecom'),
      channelAccountId: enterpriseChannelAccountId('bot-a'),
      inboundMessageId: enterpriseInboundMessageId('corrupt-receipt'),
    }
    await store.acceptInboundReceipt({ ...receiptKey, senderSubjectId: identitySubjectId('user-a'), promptText: 'hello' })
    db.prepare("UPDATE inbound_receipts SET state = 'corrupt' WHERE inbound_message_id = ?").run(receiptKey.inboundMessageId)
    await expect(store.getInboundReceipt(receiptKey)).rejects.toThrow(/invalid durable inbound receipt state/)

    const validEmployee = await store.createEmployee()
    const validProfile = await store.createAssistantProfile({
      displayName: 'Valid Assistant',
      agentPreset: 'standard',
      modelPolicyId: modelPolicyId('default'),
    })
    const validAssistant = await store.assignEmployeeAssistant({ employeeId: validEmployee.id, profileId: validProfile.id })
    const reservation = await store.reserveSessionOwnership({
      sessionId: SessionId('corrupt-ownership'),
      employeeAssistantId: validAssistant.id,
      channelId: enterpriseChannelId('web'),
    })
    reservation.commit()
    db.prepare('UPDATE session_ownership SET activated_at = NULL WHERE session_id = ?').run('corrupt-ownership')
    await expect(store.getSessionOwnership(SessionId('corrupt-ownership'))).rejects.toThrow(/is not active/)
  })

  it('fails closed before the SQLite service has initialized', async () => {
    const provider = new SqliteEnterpriseDirectory(new Context(), {
      path: ':memory:',
      tenantRoot: '/data/dsh/tenants',
    })
    await expect(provider.createEmployee()).rejects.toMatchObject({ code: 'invalid-state' })
  })
})
