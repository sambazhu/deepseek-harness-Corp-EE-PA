import { describe, expect, it } from 'vitest'
import {
  employeeId,
  enterpriseIdentitySubject,
  identityProviderId,
  identitySubjectId,
  modelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'

describe('enterprise identity values', () => {
  it('keeps internal UUID identities separate from external bindings', () => {
    expect(employeeId('ed83b194-3855-4ff2-b14a-0b305963ca9b')).toBe('ed83b194-3855-4ff2-b14a-0b305963ca9b')
    expect(enterpriseIdentitySubject('corp-oidc', '00u-employee-42')).toEqual({
      providerId: 'corp-oidc',
      subjectId: '00u-employee-42',
    })
    expect(() => employeeId('wecom-user-name')).toThrow(/must be a UUID/)
  })

  it('rejects ambiguous or unbounded binding values', () => {
    expect(() => identityProviderId('OIDC')).toThrow(/must match/)
    expect(() => identitySubjectId(' employee ')).toThrow(/must be trimmed/)
    expect(() => identitySubjectId('')).toThrow(/non-empty/)
    expect(() => modelPolicyId('')).toThrow(/must match/)
  })
})
