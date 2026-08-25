import { describe, expect, it } from 'vitest'
import {
  employeeId,
  employeeExtensionRevisionId,
  employeeExtensionInstallId,
  enterpriseExtensionCatalogId,
  enterpriseDepartmentId,
  enterpriseChannelAccountId,
  enterpriseChannelConversationId,
  enterpriseIdentitySubject,
  enterpriseInboundMessageId,
  identityProviderId,
  identitySubjectId,
  modelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'

describe('enterprise identity values', () => {
  it('keeps internal UUID identities separate from external bindings', () => {
    const id = 'ed83b194-3855-4ff2-b14a-0b305963ca9b'
    expect(employeeId(id)).toBe(id)
    expect(employeeExtensionRevisionId(id)).toBe(id)
    expect(employeeExtensionInstallId(id)).toBe(id)
    expect(enterpriseExtensionCatalogId('catalog-entry')).toBe('catalog-entry')
    expect(enterpriseIdentitySubject('corp-oidc', '00u-employee-42')).toEqual({
      providerId: 'corp-oidc',
      subjectId: '00u-employee-42',
    })
    expect(() => employeeId('wecom-user-name')).toThrow(/must be a UUID/)
    expect(() => employeeExtensionRevisionId('not-a-revision')).toThrow(/must be a UUID/)
    expect(() => employeeExtensionInstallId('not-an-install')).toThrow(/must be a UUID/)
    expect(() => enterpriseExtensionCatalogId(' catalog-entry')).toThrow(/must be trimmed/)
  })

  it('rejects ambiguous or unbounded binding values', () => {
    expect(() => identityProviderId('OIDC')).toThrow(/must match/)
    expect(() => identitySubjectId(' employee ')).toThrow(/must be trimmed/)
    expect(() => identitySubjectId('')).toThrow(/non-empty/)
    expect(() => modelPolicyId('')).toThrow(/must match/)
  })

  it('keeps external channel identities opaque and bounded', () => {
    expect(enterpriseChannelAccountId('ww-bot-42')).toBe('ww-bot-42')
    expect(enterpriseChannelConversationId('employee-42')).toBe('employee-42')
    expect(enterpriseInboundMessageId('message-42')).toBe('message-42')
    expect(() => enterpriseChannelAccountId(' bot ')).toThrow(/must be trimmed/)
    expect(() => enterpriseChannelConversationId('')).toThrow(/non-empty/)
    expect(() => enterpriseInboundMessageId('x'.repeat(513))).toThrow(/at most 512/)
    expect(enterpriseDepartmentId('1534784211993628672')).toBe('1534784211993628672')
    expect(() => enterpriseDepartmentId(' department ')).toThrow(/must be trimmed/)
  })
})
