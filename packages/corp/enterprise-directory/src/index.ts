/**
 * Service Definition for the corporate employee directory and Session
 * ownership authority (`ctx.enterpriseDirectory`).
 * @module @deepseek-ai/dsh-enterprise-directory
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {
  AssistantProfileId,
  EmployeeAssistantId,
  EmployeeExtensionRevisionId,
  EmployeeId,
  EnterpriseChannelId,
  EnterpriseIdentitySubject,
  EnterprisePrincipal,
  EnterpriseRole,
  ModelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'

export type {
  AssistantProfileId,
  EmployeeAssistantId,
  EmployeeExtensionRevisionId,
  EmployeeId,
  EnterpriseChannelId,
  EnterpriseIdentitySubject,
  EnterprisePrincipal,
  EnterpriseRole,
  ModelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'

/** Lifecycle state shared by employees, profiles, and assignments. */
export type EnterpriseRecordStatus = 'active' | 'disabled'

/** One internal employee account. Display metadata never grants authority. */
export interface EmployeeRecord {
  /** Opaque internal identity. */
  readonly id: EmployeeId
  /** Whether identity resolution and assistant access are permitted. */
  readonly status: EnterpriseRecordStatus
  /** Non-authoritative UI label. */
  readonly displayName?: string
  /** Directory-owned authorization roles. */
  readonly roles: readonly EnterpriseRole[]
  /** Creation time in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Last administrative update time in Unix epoch milliseconds. */
  readonly updatedAt: number
}

/** Administrator-owned assistant composition shared across employee channels. */
export interface AssistantProfileRecord {
  /** Stable profile identity. */
  readonly id: AssistantProfileId
  /** Administrator-facing profile name. */
  readonly displayName: string
  /** Harness preset mounted for new Sessions. */
  readonly agentPreset: string
  /** Administrator model policy selected for new Sessions. */
  readonly modelPolicyId: ModelPolicyId
  /** Whether new Sessions may use this profile. */
  readonly status: EnterpriseRecordStatus
  /** Creation time in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Last administrative update time in Unix epoch milliseconds. */
  readonly updatedAt: number
}

/** One employee's assignment to an assistant profile and workspace. */
export interface EmployeeAssistantRecord {
  /** Stable assignment identity. */
  readonly id: EmployeeAssistantId
  /** Owning employee. */
  readonly employeeId: EmployeeId
  /** Assigned administrator profile. */
  readonly profileId: AssistantProfileId
  /** Canonical absolute employee workspace. */
  readonly workspace: string
  /** Active immutable employee-extension revision, when installed. */
  readonly extensionRevisionId?: EmployeeExtensionRevisionId
  /** Whether new or resumed conversations are permitted. */
  readonly status: EnterpriseRecordStatus
  /** Creation time in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Last administrative update time in Unix epoch milliseconds. */
  readonly updatedAt: number
}

/** Durable authority and composition snapshot for one Harness Session. */
export interface SessionOwnershipRecord {
  /** Owned Harness Session identity. */
  readonly sessionId: SessionId
  /** Employee assistant that created the Session. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Owning employee, denormalized for direct authorization. */
  readonly employeeId: EmployeeId
  /** Channel that created this conversation. */
  readonly channelId: EnterpriseChannelId
  /** Workspace recorded in the Session header. */
  readonly workspace: string
  /** Preset recorded in the Session header. */
  readonly agentPreset: string
  /** Model policy selected when the Session was created. */
  readonly modelPolicyId: ModelPolicyId
  /** Extension composition snapshot, when installed. */
  readonly extensionRevisionId?: EmployeeExtensionRevisionId
  /** Creation time in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Publication commit time in Unix epoch milliseconds. */
  readonly activatedAt: number
}

/** Input for provisioning an employee. */
export interface CreateEmployeeInput {
  /** Optional non-authoritative UI label. */
  readonly displayName?: string
  /** Initial roles; `employee` is always included. */
  readonly roles?: readonly EnterpriseRole[]
}

/** Input for binding one authenticated external subject. */
export interface BindIdentityInput {
  /** Employee that owns the external identity. */
  readonly employeeId: EmployeeId
  /** Exact external subject tuple. */
  readonly subject: EnterpriseIdentitySubject
}

/** Input for resolving an identity and atomically provisioning it when absent. */
export interface ResolveOrProvisionPrincipalInput {
  /** Exact authenticated external subject. */
  readonly subject: EnterpriseIdentitySubject
  /** Non-authoritative employee label used only for a newly provisioned record. */
  readonly displayName?: string
}

/** Input for creating an administrator-owned assistant profile. */
export interface CreateAssistantProfileInput {
  /** Administrator-facing profile name. */
  readonly displayName: string
  /** Existing Harness preset id. */
  readonly agentPreset: string
  /** Existing administrator model-policy id. */
  readonly modelPolicyId: ModelPolicyId
}

/** Input for assigning an assistant profile to an employee. */
export interface AssignEmployeeAssistantInput {
  /** Owning employee. */
  readonly employeeId: EmployeeId
  /** Administrator profile to assign. */
  readonly profileId: AssistantProfileId
  /** Active immutable employee-extension revision, when one exists. */
  readonly extensionRevisionId?: EmployeeExtensionRevisionId
}

/** Input for reserving ownership before unpublished Agent creation. */
export interface ReserveSessionOwnershipInput {
  /** Caller-minted Harness Session identity. */
  readonly sessionId: SessionId
  /** Employee assistant that will own the Session. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Channel creating the conversation. */
  readonly channelId: EnterpriseChannelId
}

/** Prepared ownership whose capability finalizes or removes the exact reservation. */
export interface SessionOwnershipReservation {
  /** Composition and authorization snapshot prepared for Agent creation. */
  readonly ownership: Omit<SessionOwnershipRecord, 'activatedAt'>
  /** Commit the exact still-pending reservation at Agent publication. */
  commit(): void
  /** Remove the exact still-pending reservation; a committed reservation is also removed during publication rollback. */
  rollback(): void
}

/** Stable error classifications produced by directory implementations. */
export type EnterpriseDirectoryErrorCode =
  | 'conflict'
  | 'disabled'
  | 'invalid-state'
  | 'not-found'
  | 'ownership-mismatch'
  | 'reconciliation-required'

/** Directory operation failure with a machine-readable classification. */
export class EnterpriseDirectoryError extends Error {
  /**
   * @param code - stable failure classification.
   * @param message - actionable diagnostic without credentials.
   */
  constructor(readonly code: EnterpriseDirectoryErrorCode, message: string) {
    super(message)
    this.name = 'EnterpriseDirectoryError'
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterpriseDirectory: EnterpriseDirectory
  }
}

/**
 * Corporate directory and Session-ownership Service Definition. Administrative
 * Consumers govern mutation authority; trusted channel Consumers use only
 * principal resolution and ownership operations.
 */
export abstract class EnterpriseDirectory extends Service {
  constructor(ctx: Context) {
    super(ctx, 'enterpriseDirectory')
  }

  /**
   * Provision one employee with a fresh opaque id.
   * @param input - display metadata and initial roles.
   * @returns the durable employee record.
   */
  abstract createEmployee(input?: CreateEmployeeInput): Promise<EmployeeRecord>

  /**
   * Change employee access state.
   * @param id - employee to update.
   * @param status - new lifecycle state.
   * @returns the updated record.
   */
  abstract setEmployeeStatus(id: EmployeeId, status: EnterpriseRecordStatus): Promise<EmployeeRecord>

  /**
   * Bind one external identity tuple to an employee.
   * @param input - binding owner and external subject.
   * @returns resolution after the durable write.
   */
  abstract bindIdentity(input: BindIdentityInput): Promise<void>

  /**
   * Resolve an authenticated external identity to an active internal principal.
   * @param subject - trusted source tuple supplied by a channel adapter.
   * @returns the active principal, or `undefined` when unbound.
   */
  abstract resolvePrincipal(subject: EnterpriseIdentitySubject): Promise<EnterprisePrincipal | undefined>

  /**
   * Resolve an authenticated identity or atomically create its employee and binding.
   * Existing disabled employees remain rejected and are never replaced.
   * @param input - authenticated subject and optional display label.
   * @returns the active principal after the durable transaction commits.
   */
  abstract resolveOrProvisionPrincipal(input: ResolveOrProvisionPrincipalInput): Promise<EnterprisePrincipal>

  /**
   * Create an administrator-owned assistant profile.
   * @param input - profile composition values.
   * @returns the durable profile.
   */
  abstract createAssistantProfile(input: CreateAssistantProfileInput): Promise<AssistantProfileRecord>

  /**
   * Read an assistant profile.
   * @param id - profile identity.
   * @returns the record, or `undefined` when absent.
   */
  abstract getAssistantProfile(id: AssistantProfileId): Promise<AssistantProfileRecord | undefined>

  /**
   * Assign a profile to an employee using the provider's canonical workspace policy.
   * @param input - employee, profile, and optional extension revision.
   * @returns the durable employee assistant.
   */
  abstract assignEmployeeAssistant(input: AssignEmployeeAssistantInput): Promise<EmployeeAssistantRecord>

  /**
   * Read an employee assistant assignment.
   * @param id - assignment identity.
   * @returns the record, or `undefined` when absent.
   */
  abstract getEmployeeAssistant(id: EmployeeAssistantId): Promise<EmployeeAssistantRecord | undefined>

  /**
   * Prepare authoritative Session ownership before Agent creation.
   * @param input - Session, assignment, and channel identities.
   * @returns a capability for the exact pending reservation.
   */
  abstract reserveSessionOwnership(input: ReserveSessionOwnershipInput): Promise<SessionOwnershipReservation>

  /**
   * Read active Session ownership.
   * @param id - Harness Session identity.
   * @returns the active record, or `undefined` for absent or pending ownership.
   */
  abstract getSessionOwnership(id: SessionId): Promise<SessionOwnershipRecord | undefined>

  /**
   * List one employee's active Session ownership records.
   * @param employee - owning employee.
   * @returns records ordered by creation time, newest first.
   */
  abstract listSessionOwnership(employee: EmployeeId): Promise<SessionOwnershipRecord[]>

  /**
   * Recover reservations left by an interrupted unpublished creation. A
   * pending row that already has durable Session data is inconsistent and
   * rejects startup instead of guessing ownership.
   * @param persisted - Session ids currently materialized by the Session backend.
   * @returns resolution after safe stale reservations are removed.
   */
  abstract reconcileSessionOwnership(persisted: readonly SessionId[]): Promise<void>
}

export default EnterpriseDirectory
