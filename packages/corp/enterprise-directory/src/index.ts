/**
 * Service Definition for the corporate employee directory and Session
 * ownership authority (`ctx.enterpriseDirectory`).
 * @module @deepseek-ai/dsh-enterprise-directory
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {
  AssistantProfileId,
  EmployeeAssistantId,
  EmployeeExtensionInstallId,
  EmployeeExtensionRevisionId,
  EmployeeId,
  EnterpriseChannelAccountId,
  EnterpriseChannelConversationId,
  EnterpriseChannelId,
  EnterpriseIdentitySubject,
  EnterpriseInboundMessageId,
  EnterpriseExtensionCatalogId,
  EnterpriseEmployeeProfile,
  EnterprisePrincipal,
  EnterpriseRole,
  IdentitySubjectId,
  ModelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'

export type {
  AssistantProfileId,
  EmployeeAssistantId,
  EmployeeExtensionInstallId,
  EmployeeExtensionRevisionId,
  EmployeeId,
  EnterpriseChannelAccountId,
  EnterpriseChannelConversationId,
  EnterpriseChannelId,
  EnterpriseIdentitySubject,
  EnterpriseInboundMessageId,
  EnterpriseExtensionCatalogId,
  EnterpriseEmployeeProfile,
  EnterprisePrincipal,
  EnterpriseRole,
  IdentitySubjectId,
  ModelPolicyId,
} from '@deepseek-ai/dsh-enterprise-identity'

/** Lifecycle state shared by employees, profiles, and assignments. */
export type EnterpriseRecordStatus = 'active' | 'disabled'

/** Verification state for one employee-owned external channel account. */
export type EmployeeChannelAccountState = 'pending' | 'active'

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

/** Persisted non-authoritative profile for one employee. */
export interface EmployeeProfileRecord extends EnterpriseEmployeeProfile {
  /** Employee whose profile is described. */
  readonly employeeId: EmployeeId
  /** Identity provider that supplied the last complete organization snapshot. */
  readonly sourceProviderId?: EnterpriseIdentitySubject['providerId']
  /** Last successful complete organization synchronization time. */
  readonly syncedAt?: number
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

/** Catalog extension kinds that one immutable employee revision can contain. */
export type EmployeeExtensionKind = 'mcp' | 'skill'

/** Shared immutable identity and presentation fields for one installed catalog entry. */
export interface EmployeeExtensionInstallationBase {
  /** Stable installation identity preserved across upgrades. */
  readonly id: EmployeeExtensionInstallId
  /** Catalog record selected by the authenticated employee. */
  readonly catalogId: EnterpriseExtensionCatalogId
  /** Catalog name snapshotted when this revision was created. */
  readonly name: string
  /** Catalog version snapshotted when this revision was created. */
  readonly version: string
}

/** Streamable HTTP MCP configuration snapshotted from the enterprise catalog. */
export interface EmployeeMcpExtensionInstallation extends EmployeeExtensionInstallationBase {
  /** Selects MCP runtime composition. */
  readonly kind: 'mcp'
  /** Stable model-facing server namespace derived from the catalog record. */
  readonly serverName: string
  /** Catalog-approved Streamable HTTP endpoint. */
  readonly url: string
  /** Employee-owned credential references resolved only while composing this installation. */
  readonly headers: Readonly<Record<string, CredentialRef>>
}

/** Body-only Skill configuration snapshotted from the enterprise catalog. */
export interface EmployeeSkillExtensionInstallation extends EmployeeExtensionInstallationBase {
  /** Selects Skill runtime composition. */
  readonly kind: 'skill'
  /** Stable kebab-case runtime identity derived from the catalog record. */
  readonly skillName: string
  /** Catalog description used by the scoped Skill registry. */
  readonly description: string
  /** Exact catalog Markdown retained by this immutable revision. */
  readonly body: string
}

/** One immutable installed extension entry. */
export type EmployeeExtensionInstallation =
  | EmployeeMcpExtensionInstallation
  | EmployeeSkillExtensionInstallation

/** Immutable extension composition selected for one employee assistant. */
export interface EmployeeExtensionRevisionRecord {
  /** Revision identity snapshotted into new Session ownership. */
  readonly id: EmployeeExtensionRevisionId
  /** Employee assistant whose current pointer once selected this revision. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Owning employee denormalized for authorization. */
  readonly employeeId: EmployeeId
  /** Revision this complete snapshot replaced, absent for the first revision. */
  readonly parentRevisionId?: EmployeeExtensionRevisionId
  /** Complete immutable installation set. */
  readonly installations: readonly EmployeeExtensionInstallation[]
  /** Creation time in Unix epoch milliseconds. */
  readonly createdAt: number
}

/** One employee-owned external channel account with a credential reference. */
export interface EmployeeChannelAccountRecord {
  /** Channel adapter that owns the account. */
  readonly channelId: EnterpriseChannelId
  /** Employee allowed to configure and use the account. */
  readonly employeeId: EmployeeId
  /** Provider account identity, such as a WeCom bot id. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider secret reference; the directory never resolves its value. */
  readonly credentialRef: CredentialRef
  /** Whether the account still requires proof from its provider-side user. */
  readonly state: EmployeeChannelAccountState
  /** Verified external user identity when the account is active. */
  readonly subject?: EnterpriseIdentitySubject
  /** Creation time in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Last durable update time in Unix epoch milliseconds. */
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

/** Input for persisting one authenticated provider's complete employee profile snapshot. */
export interface SyncEmployeeProfileInput {
  /** Employee resolved from the authenticated subject. */
  readonly employeeId: EmployeeId
  /** Exact authenticated subject whose binding authorizes this profile update. */
  readonly subject: EnterpriseIdentitySubject
  /** Non-authoritative provider profile; it never changes roles or ownership. */
  readonly profile: EnterpriseEmployeeProfile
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
}

/** Compare-and-swap input for publishing one complete immutable extension revision. */
export interface CreateEmployeeExtensionRevisionInput {
  /** Employee assistant whose future Sessions select the new revision. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Exact current revision expected by the caller; absent requires no current revision. */
  readonly expectedCurrentRevisionId?: EmployeeExtensionRevisionId
  /** Complete replacement installation snapshot. */
  readonly installations: readonly EmployeeExtensionInstallation[]
}

/** Input for registering one pending employee-owned channel account. */
export interface CreateEmployeeChannelAccountInput {
  /** Authenticated employee who owns the account. */
  readonly employeeId: EmployeeId
  /** Channel adapter that owns the account. */
  readonly channelId: EnterpriseChannelId
  /** Provider account identity. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Credential reference written by the channel Consumer. */
  readonly credentialRef: CredentialRef
}

/** Input for activating a pending account with provider-side identity proof. */
export interface ActivateEmployeeChannelAccountInput {
  /** Authenticated employee who owns the pending account. */
  readonly employeeId: EmployeeId
  /** Channel adapter that owns the account. */
  readonly channelId: EnterpriseChannelId
  /** Exact account being verified. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider-authenticated user identity proved through the channel. */
  readonly subject: EnterpriseIdentitySubject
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

/** Active mapping from one external channel conversation to an owned Harness Session. */
export interface ChannelConversationBindingRecord {
  /** Channel adapter owning the mapping. */
  readonly channelId: EnterpriseChannelId
  /** Configured channel account, such as one WeCom bot. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider-local private conversation identity. */
  readonly channelConversationId: EnterpriseChannelConversationId
  /** Employee assistant whose composition the Session uses. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Employee authorized for the external conversation. */
  readonly employeeId: EmployeeId
  /** Harness Session selected for the external conversation. */
  readonly sessionId: SessionId
  /** Reservation creation time in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Activation time in Unix epoch milliseconds. */
  readonly activatedAt: number
}

/** Input that atomically reserves channel binding and Session ownership. */
export interface ReserveChannelConversationInput {
  /** Caller-minted Harness Session identity. */
  readonly sessionId: SessionId
  /** Employee assistant selected from the authenticated employee and bot profile. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Channel adapter owning the external conversation. */
  readonly channelId: EnterpriseChannelId
  /** Configured channel account. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider-local conversation identity. */
  readonly channelConversationId: EnterpriseChannelConversationId
}

/** Existing channel mapping or one unpublished reservation committed with Agent publication. */
export type ChannelConversationResolution =
  | {
    readonly kind: 'existing'
    readonly binding: ChannelConversationBindingRecord
  }
  | {
    readonly kind: 'reserved'
    readonly binding: Omit<ChannelConversationBindingRecord, 'activatedAt'>
    readonly ownership: Omit<SessionOwnershipRecord, 'activatedAt'>
    /** Atomically activate the exact binding and Session ownership reservation. */
    commit(): void
    /** Remove the exact reservation, including a committed pair during publication rollback. */
    rollback(): void
  }

/** Durable processing state for one accepted channel message. */
export type InboundReceiptState = 'accepted' | 'processing' | 'completed' | 'failed' | 'replied'

/** Durable channel-message admission, routing, and reply state. */
export interface InboundReceiptRecord {
  /** Channel adapter that accepted the message. */
  readonly channelId: EnterpriseChannelId
  /** Configured channel account that received the message. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider-local message identity. */
  readonly inboundMessageId: EnterpriseInboundMessageId
  /** Provider-local sender identity used to recover direct delivery. */
  readonly senderSubjectId: IdentitySubjectId
  /** Exact accepted text, retained so admission can survive a process restart. */
  readonly promptText: string
  /** Current processing state. */
  readonly state: InboundReceiptState
  /** Resolved employee after authorization succeeds. */
  readonly employeeId?: EmployeeId
  /** Routed Session after conversation resolution succeeds. */
  readonly sessionId?: SessionId
  /** Stable user-message identity selected before Agent admission. */
  readonly userMessageId?: MessageId
  /** Committed final reply text for delivery or replay recovery. */
  readonly replyText?: string
  /** Stable channel failure classification when processing failed. */
  readonly failureCode?: string
  /** Admission time in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Last durable transition time in Unix epoch milliseconds. */
  readonly updatedAt: number
}

/** Input for admitting one provider message before employee routing. */
export interface AcceptInboundReceiptInput {
  /** Channel adapter accepting the provider message. */
  readonly channelId: EnterpriseChannelId
  /** Configured account that received the provider message. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider message identity used as the idempotency key. */
  readonly inboundMessageId: EnterpriseInboundMessageId
  /** Provider-local sender retained for authorization and reply recovery. */
  readonly senderSubjectId: IdentitySubjectId
  /** Exact accepted employee text retained until receipt cleanup. */
  readonly promptText: string
}

/** Result of idempotently accepting one provider message. */
export interface AcceptInboundReceiptResult {
  /** Whether this operation inserted the durable receipt. */
  readonly created: boolean
  /** Current durable state for the exact provider message. */
  readonly receipt: InboundReceiptRecord
}

/** Route attached to an accepted receipt before its exact message is queued. */
export interface RouteInboundReceiptInput {
  /** Channel adapter that owns the receipt. */
  readonly channelId: EnterpriseChannelId
  /** Configured account that owns the receipt. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider message identity selecting the receipt. */
  readonly inboundMessageId: EnterpriseInboundMessageId
  /** Active employee authorized from the sender binding. */
  readonly employeeId: EmployeeId
  /** Durable channel conversation selected for this message. */
  readonly sessionId: SessionId
  /** Stable Harness input identity reserved before Agent admission. */
  readonly userMessageId: MessageId
}

/** Completed reply attached to a processing receipt. */
export interface CompleteInboundReceiptInput {
  /** Channel adapter that owns the receipt. */
  readonly channelId: EnterpriseChannelId
  /** Configured account that owns the receipt. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider message identity selecting the receipt. */
  readonly inboundMessageId: EnterpriseInboundMessageId
  /** Exact final employee-visible text committed before delivery. */
  readonly replyText: string
}

/** Terminal failure attached to an accepted or processing receipt. */
export interface FailInboundReceiptInput extends CompleteInboundReceiptInput {
  /** Stable channel failure classification without sensitive payloads. */
  readonly failureCode: string
}

/** Exact durable key shared by every receipt transition. */
export interface InboundReceiptKey {
  /** Channel adapter that owns the receipt. */
  readonly channelId: EnterpriseChannelId
  /** Configured account that owns the receipt. */
  readonly channelAccountId: EnterpriseChannelAccountId
  /** Provider message identity selecting the receipt. */
  readonly inboundMessageId: EnterpriseInboundMessageId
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
   * Read one employee's persisted display profile.
   * @param id - internal employee identity.
   * @returns the profile, or `undefined` when the employee does not exist.
   */
  abstract getEmployeeProfile(id: EmployeeId): Promise<EmployeeProfileRecord | undefined>

  /**
   * Replace display metadata from an authenticated subject after verifying its binding.
   * This operation never changes employee status, roles, assignments, or ownership.
   * @param input - resolved employee, exact subject, and complete provider snapshot.
   * @returns the persisted profile.
   */
  abstract syncEmployeeProfile(input: SyncEmployeeProfileInput): Promise<EmployeeProfileRecord>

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
   * Find one employee's assignment for an administrator-owned profile.
   * @param employee - authenticated employee identity.
   * @param profile - bot-selected assistant profile.
   * @returns the assignment, or `undefined` when the employee has not been assigned that profile.
   */
  abstract findEmployeeAssistant(employee: EmployeeId, profile: AssistantProfileId): Promise<EmployeeAssistantRecord | undefined>

  /**
   * Atomically publish one complete immutable extension revision and move the
   * employee assistant's pointer when its current revision still matches the
   * caller's expected value.
   * @param input - assignment, compare-and-swap expectation, and complete snapshot.
   * @returns the newly published immutable revision.
   */
  abstract createEmployeeExtensionRevision(input: CreateEmployeeExtensionRevisionInput): Promise<EmployeeExtensionRevisionRecord>

  /**
   * Read one immutable extension revision by id.
   * @param id - revision identity recorded by an assignment or Session ownership.
   * @returns the revision, or `undefined` when absent.
   */
  abstract getEmployeeExtensionRevision(id: EmployeeExtensionRevisionId): Promise<EmployeeExtensionRevisionRecord | undefined>

  /**
   * Register one pending channel account for an authenticated employee. Each
   * employee may own at most one account per channel, and an external account
   * may belong to only one employee.
   * @param input - employee, channel, account, and secret reference.
   * @returns the pending durable account.
   */
  abstract createEmployeeChannelAccount(input: CreateEmployeeChannelAccountInput): Promise<EmployeeChannelAccountRecord>

  /**
   * Bind provider-side user proof and activate the exact pending account in one transaction.
   * @param input - pending account owner and provider-authenticated subject.
   * @returns the active durable account.
   */
  abstract activateEmployeeChannelAccount(input: ActivateEmployeeChannelAccountInput): Promise<EmployeeChannelAccountRecord>

  /**
   * Read one employee's account for a channel.
   * @param channel - owning channel adapter.
   * @param employee - authenticated employee owner.
   * @returns the account, or `undefined` when the employee has not configured one.
   */
  abstract getEmployeeChannelAccount(channel: EnterpriseChannelId, employee: EmployeeId): Promise<EmployeeChannelAccountRecord | undefined>

  /**
   * Read one provider account for channel-side routing.
   * @param channel - owning channel adapter.
   * @param account - provider account identity.
   * @returns the account, or `undefined` when it is not configured.
   */
  abstract getChannelAccount(
    channel: EnterpriseChannelId,
    account: EnterpriseChannelAccountId,
  ): Promise<EmployeeChannelAccountRecord | undefined>

  /**
   * List all configured accounts for one channel during runtime recovery.
   * @param channel - owning channel adapter.
   * @returns accounts ordered by creation time and employee id.
   */
  abstract listEmployeeChannelAccounts(channel: EnterpriseChannelId): Promise<EmployeeChannelAccountRecord[]>

  /**
   * Remove one employee-owned account. A previously activated account keeps
   * its historical owner so old conversations cannot be exposed by transfer.
   * @param channel - owning channel adapter.
   * @param employee - authenticated employee owner.
   * @returns the removed account, or `undefined` when absent.
   */
  abstract removeEmployeeChannelAccount(
    channel: EnterpriseChannelId,
    employee: EmployeeId,
  ): Promise<EmployeeChannelAccountRecord | undefined>

  /**
   * Prepare authoritative Session ownership before Agent creation.
   * @param input - Session, assignment, and channel identities.
   * @returns a capability for the exact pending reservation.
   */
  abstract reserveSessionOwnership(input: ReserveSessionOwnershipInput): Promise<SessionOwnershipReservation>

  /**
   * Return an active external-conversation mapping or reserve it together with
   * authoritative Session ownership. A conflicting provisioning row rejects
   * instead of exposing an unpublished Session.
   * @param input - exact channel key, assignment, and new Session identity.
   * @returns an existing active mapping or a paired publication reservation.
   */
  abstract reserveChannelConversation(input: ReserveChannelConversationInput): Promise<ChannelConversationResolution>

  /**
   * Idempotently admit one provider message before employee routing.
   * @param input - exact provider key, sender, and text.
   * @returns whether the receipt was inserted and its current durable state.
   */
  abstract acceptInboundReceipt(input: AcceptInboundReceiptInput): Promise<AcceptInboundReceiptResult>

  /**
   * Attach authorized employee, Session, and stable user-message identities.
   * Repeating the exact transition is idempotent; disagreement rejects.
   * @param input - receipt key and resolved route.
   * @returns the processing receipt.
   */
  abstract routeInboundReceipt(input: RouteInboundReceiptInput): Promise<InboundReceiptRecord>

  /**
   * Record the committed reply before channel delivery.
   * @param input - receipt key and exact reply text.
   * @returns the completed receipt.
   */
  abstract completeInboundReceipt(input: CompleteInboundReceiptInput): Promise<InboundReceiptRecord>

  /**
   * Record a terminal processing failure before channel delivery.
   * @param input - receipt key, stable failure code, and user-facing reply.
   * @returns the failed receipt.
   */
  abstract failInboundReceipt(input: FailInboundReceiptInput): Promise<InboundReceiptRecord>

  /**
   * Mark a completed or failed receipt delivered. Repeating the transition is idempotent.
   * @param key - exact durable receipt key.
   * @returns the replied receipt.
   */
  abstract markInboundReceiptReplied(key: InboundReceiptKey): Promise<InboundReceiptRecord>

  /**
   * Read one receipt by its complete provider key.
   * @param key - exact durable receipt key.
   * @returns the receipt, or `undefined` when it was never admitted.
   */
  abstract getInboundReceipt(key: InboundReceiptKey): Promise<InboundReceiptRecord | undefined>

  /**
   * List accepted work and terminal replies still awaiting delivery for one channel account.
   * @param channelId - owning channel adapter.
   * @param accountId - configured channel account.
   * @returns unreplied receipts oldest first.
   */
  abstract listPendingInboundReceipts(
    channelId: EnterpriseChannelId,
    accountId: EnterpriseChannelAccountId,
  ): Promise<InboundReceiptRecord[]>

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
