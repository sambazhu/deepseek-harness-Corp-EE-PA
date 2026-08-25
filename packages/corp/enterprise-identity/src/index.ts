/**
 * Corporate identity values shared by trusted channel adapters and enterprise
 * services. External account identifiers are bindings, never employee ids.
 * @module @deepseek-ai/dsh-enterprise-identity
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Stable internal employee identity. */
export type EmployeeId = Branded<'EmployeeId'>
/** Stable administrator-owned assistant-profile identity. */
export type AssistantProfileId = Branded<'AssistantProfileId'>
/** Stable identity of one employee's assigned assistant. */
export type EmployeeAssistantId = Branded<'EmployeeAssistantId'>
/** Stable identifier for one configured authentication source. */
export type IdentityProviderId = Branded<'IdentityProviderId'>
/** Provider-local authenticated subject value. */
export type IdentitySubjectId = Branded<'IdentitySubjectId'>
/** Stable channel adapter identifier. */
export type EnterpriseChannelId = Branded<'EnterpriseChannelId'>
/** Stable external account handled by one channel adapter, such as a WeCom bot. */
export type EnterpriseChannelAccountId = Branded<'EnterpriseChannelAccountId'>
/** Provider-local conversation identity handled by one channel account. */
export type EnterpriseChannelConversationId = Branded<'EnterpriseChannelConversationId'>
/** Provider-local inbound message identity used for durable deduplication. */
export type EnterpriseInboundMessageId = Branded<'EnterpriseInboundMessageId'>
/** Administrator-owned model-policy identifier. */
export type ModelPolicyId = Branded<'ModelPolicyId'>
/** Immutable employee-extension revision identity. */
export type EmployeeExtensionRevisionId = Branded<'EmployeeExtensionRevisionId'>
/** Stable identity of one employee-installed catalog entry across revisions. */
export type EmployeeExtensionInstallId = Branded<'EmployeeExtensionInstallId'>
/** Provider-local record identity from the configured enterprise extension catalog. */
export type EnterpriseExtensionCatalogId = Branded<'EnterpriseExtensionCatalogId'>
/** Provider-local department identity retained only as display metadata. */
export type EnterpriseDepartmentId = Branded<'EnterpriseDepartmentId'>

/** Corporate authorization role carried by an authenticated principal. */
export type EnterpriseRole = 'employee' | 'administrator'

/** One authenticated external identity before directory resolution. */
export interface EnterpriseIdentitySubject {
  /** Configured identity-source identifier, such as `corp-oidc` or `wecom`. */
  readonly providerId: IdentityProviderId
  /** Source-local stable subject, opaque outside the provider. */
  readonly subjectId: IdentitySubjectId
}

/** Trusted internal subject returned after resolving an active employee binding. */
export interface EnterprisePrincipal {
  /** Active employee authorized by the binding. */
  readonly employeeId: EmployeeId
  /** Exact external identity that was resolved. */
  readonly subject: EnterpriseIdentitySubject
  /** Directory-owned authorization roles. */
  readonly roles: readonly EnterpriseRole[]
}

/** One department in the authenticated employee's root-to-leaf organization path. */
export interface EnterpriseDepartment {
  /** Provider-local department identity. */
  readonly id: EnterpriseDepartmentId
  /** Non-authoritative department label. */
  readonly name: string
  /** Positive provider-defined hierarchy level. */
  readonly level: number
}

/** Non-authoritative employee metadata supplied by an identity provider. */
export interface EnterpriseEmployeeProfile {
  /** Employee label for browser presentation. */
  readonly displayName?: string
  /** Employee email address for administrative presentation. */
  readonly email?: string
  /** Leaf department identity, when the provider assigned one. */
  readonly departmentId?: EnterpriseDepartmentId
  /** Leaf department label, when the provider assigned one. */
  readonly departmentName?: string
  /** Root-to-leaf department path used only for presentation. */
  readonly departmentPath: readonly EnterpriseDepartment[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const SYMBOLIC_ID = /^[a-z][a-z0-9-]{0,63}$/u
const SUBJECT_MAX_LENGTH = 512
const CHANNEL_EXTERNAL_ID_MAX_LENGTH = 512

function uuidId<B extends string>(kind: string, value: string): Branded<B> {
  if (!UUID.test(value)) throw new TypeError(`${kind} "${value}" must be a UUID`)
  return value as Branded<B>
}

function symbolicId<B extends string>(kind: string, value: string): Branded<B> {
  if (!SYMBOLIC_ID.test(value)) {
    throw new TypeError(`${kind} "${value}" must match ${String(SYMBOLIC_ID)}`)
  }
  return value as Branded<B>
}

/**
 * Validate and brand an internal employee id.
 * @param value - UUID minted by the corporate directory.
 * @returns the branded employee id.
 */
export function employeeId(value: string): EmployeeId {
  return uuidId<'EmployeeId'>('employee id', value)
}

/**
 * Validate and brand an assistant-profile id.
 * @param value - UUID minted by the corporate directory.
 * @returns the branded profile id.
 */
export function assistantProfileId(value: string): AssistantProfileId {
  return uuidId<'AssistantProfileId'>('assistant profile id', value)
}

/**
 * Validate and brand an employee-assistant id.
 * @param value - UUID minted by the corporate directory.
 * @returns the branded assignment id.
 */
export function employeeAssistantId(value: string): EmployeeAssistantId {
  return uuidId<'EmployeeAssistantId'>('employee assistant id', value)
}

/**
 * Validate and brand an identity-provider id.
 * @param value - deployment-local symbolic provider name.
 * @returns the branded provider id.
 */
export function identityProviderId(value: string): IdentityProviderId {
  return symbolicId<'IdentityProviderId'>('identity provider id', value)
}

/**
 * Validate and brand a provider-local subject.
 * @param value - non-empty provider subject.
 * @returns the branded subject.
 */
export function identitySubjectId(value: string): IdentitySubjectId {
  if (value.length === 0 || value.length > SUBJECT_MAX_LENGTH || value.trim() !== value) {
    throw new TypeError(`identity subject must be trimmed, non-empty, and at most ${SUBJECT_MAX_LENGTH} characters`)
  }
  return value as IdentitySubjectId
}

/**
 * Create one validated external identity tuple.
 * @param provider - configured identity-source identifier.
 * @param subject - source-local authenticated subject.
 * @returns the immutable identity tuple.
 */
export function enterpriseIdentitySubject(provider: string, subject: string): EnterpriseIdentitySubject {
  return Object.freeze({
    providerId: identityProviderId(provider),
    subjectId: identitySubjectId(subject),
  })
}

/**
 * Validate and brand a channel id.
 * @param value - symbolic channel name such as `web` or `wecom`.
 * @returns the branded channel id.
 */
export function enterpriseChannelId(value: string): EnterpriseChannelId {
  return symbolicId<'EnterpriseChannelId'>('enterprise channel id', value)
}

function channelExternalId<B extends string>(kind: string, value: string): Branded<B> {
  if (value.length === 0 || value.length > CHANNEL_EXTERNAL_ID_MAX_LENGTH || value.trim() !== value) {
    throw new TypeError(`${kind} must be trimmed, non-empty, and at most ${CHANNEL_EXTERNAL_ID_MAX_LENGTH} characters`)
  }
  return value as Branded<B>
}

/**
 * Validate and brand one channel account identity.
 * @param value - provider-issued account identity.
 * @returns the branded account identity.
 */
export function enterpriseChannelAccountId(value: string): EnterpriseChannelAccountId {
  return channelExternalId<'EnterpriseChannelAccountId'>('enterprise channel account id', value)
}

/**
 * Validate and brand one provider-local conversation identity.
 * @param value - provider-issued conversation identity.
 * @returns the branded conversation identity.
 */
export function enterpriseChannelConversationId(value: string): EnterpriseChannelConversationId {
  return channelExternalId<'EnterpriseChannelConversationId'>('enterprise channel conversation id', value)
}

/**
 * Validate and brand one provider-local inbound message identity.
 * @param value - provider-issued message identity.
 * @returns the branded inbound message identity.
 */
export function enterpriseInboundMessageId(value: string): EnterpriseInboundMessageId {
  return channelExternalId<'EnterpriseInboundMessageId'>('enterprise inbound message id', value)
}

/**
 * Validate and brand one provider-local department identity.
 * @param value - provider-issued department identity.
 * @returns the branded department identity.
 */
export function enterpriseDepartmentId(value: string): EnterpriseDepartmentId {
  return channelExternalId<'EnterpriseDepartmentId'>('enterprise department id', value)
}

/**
 * Validate and brand a model-policy id.
 * @param value - administrator-owned symbolic policy name.
 * @returns the branded model-policy id.
 */
export function modelPolicyId(value: string): ModelPolicyId {
  return symbolicId<'ModelPolicyId'>('model policy id', value)
}

/**
 * Validate and brand an employee-extension revision id.
 * @param value - immutable revision UUID.
 * @returns the branded extension revision id.
 */
export function employeeExtensionRevisionId(value: string): EmployeeExtensionRevisionId {
  return uuidId<'EmployeeExtensionRevisionId'>('employee extension revision id', value)
}

/**
 * Validate and brand an employee-extension installation id.
 * @param value - installation UUID minted by the employee extension service.
 * @returns the branded installation id.
 */
export function employeeExtensionInstallId(value: string): EmployeeExtensionInstallId {
  return uuidId<'EmployeeExtensionInstallId'>('employee extension install id', value)
}

/**
 * Validate and brand one enterprise-catalog record identity.
 * @param value - provider-issued opaque catalog identity.
 * @returns the branded catalog identity.
 */
export function enterpriseExtensionCatalogId(value: string): EnterpriseExtensionCatalogId {
  return channelExternalId<'EnterpriseExtensionCatalogId'>('enterprise extension catalog id', value)
}
