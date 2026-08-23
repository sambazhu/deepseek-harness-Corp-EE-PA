/** SQLite provider for the corporate employee directory. @module @deepseek-ai/dsh-enterprise-directory-sqlite */

import { randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { SessionId } from '@deepseek-ai/dsh-session'
import {
  assistantProfileId,
  employeeAssistantId,
  employeeExtensionRevisionId,
  employeeId,
  enterpriseChannelId,
  enterpriseIdentitySubject,
  modelPolicyId,
  type EnterprisePrincipal,
  type EnterpriseRole,
} from '@deepseek-ai/dsh-enterprise-identity'
import EnterpriseDirectory, {
  EnterpriseDirectoryError,
  type AssignEmployeeAssistantInput,
  type AssistantProfileRecord,
  type BindIdentityInput,
  type CreateAssistantProfileInput,
  type CreateEmployeeInput,
  type EmployeeAssistantRecord,
  type EmployeeRecord,
  type EnterpriseRecordStatus,
  type ReserveSessionOwnershipInput,
  type ResolveOrProvisionPrincipalInput,
  type SessionOwnershipRecord,
  type SessionOwnershipReservation,
} from '@deepseek-ai/dsh-enterprise-directory'
import { openDirectoryDatabase, type JournalMode } from './schema.ts'

export { ENTERPRISE_DIRECTORY_APPLICATION_ID, ENTERPRISE_DIRECTORY_SCHEMA_VERSION, type JournalMode } from './schema.ts'

/** SQLite directory plugin configuration. */
export interface Config {
  /** Separate corporate-control-plane database path, or `:memory:` for tests. */
  path: string
  /** Absolute root whose `<employeeId>/workspace` descendants are assigned. */
  tenantRoot: string
  /** Durable SQLite journal mode. */
  journalMode?: JournalMode
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  path: z.string().required(),
  tenantRoot: z.string().required(),
  journalMode: z.union(['wal', 'delete', 'truncate', 'persist'] as const).default('wal'),
})

interface ResolvedSpec {
  readonly path: string
  readonly tenantRoot: string
  readonly journalMode: JournalMode
}

interface EmployeeRow {
  readonly id: string
  readonly status: string
  readonly display_name: string | null
  readonly roles_json: string
  readonly created_at: number
  readonly updated_at: number
}

interface ProfileRow {
  readonly id: string
  readonly display_name: string
  readonly agent_preset: string
  readonly model_policy_id: string
  readonly status: string
  readonly created_at: number
  readonly updated_at: number
}

interface AssistantRow {
  readonly id: string
  readonly employee_id: string
  readonly profile_id: string
  readonly workspace: string
  readonly extension_revision_id: string | null
  readonly status: string
  readonly created_at: number
  readonly updated_at: number
}

interface OwnershipRow {
  readonly session_id: string
  readonly reservation_id: string
  readonly state: string
  readonly employee_assistant_id: string
  readonly employee_id: string
  readonly channel_id: string
  readonly workspace: string
  readonly agent_preset: string
  readonly model_policy_id: string
  readonly extension_revision_id: string | null
  readonly created_at: number
  readonly activated_at: number | null
}

const DISPLAY_NAME_MAX_LENGTH = 200
const PRESET_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

/**
 * Resolve and validate configuration before opening the provider.
 * @param config - plugin configuration.
 * @returns canonical runtime values.
 */
export function resolveSpec(config: Config): ResolvedSpec {
  if (!isAbsolute(config.tenantRoot)) throw new TypeError('enterprise directory tenantRoot must be absolute')
  return {
    path: config.path === ':memory:' ? config.path : resolve(config.path),
    tenantRoot: resolve(config.tenantRoot),
    journalMode: config.journalMode ?? 'wal',
  }
}

function validateDisplayName(value: string, field: string): string {
  if (value.length === 0 || value.length > DISPLAY_NAME_MAX_LENGTH || value.trim() !== value) {
    throw new TypeError(`${field} must be trimmed, non-empty, and at most ${DISPLAY_NAME_MAX_LENGTH} characters`)
  }
  return value
}

function validatePreset(value: string): string {
  if (!PRESET_ID.test(value)) throw new TypeError(`agent preset "${value}" must match ${String(PRESET_ID)}`)
  return value
}

function normalizeRoles(values: readonly unknown[] | undefined): EnterpriseRole[] {
  const roles = new Set<EnterpriseRole>(['employee'])
  for (const role of values ?? []) {
    if (role !== 'employee' && role !== 'administrator') throw new TypeError(`unknown enterprise role "${String(role)}"`)
    roles.add(role)
  }
  return [...roles].sort()
}

function status(value: string): EnterpriseRecordStatus {
  if (value === 'active' || value === 'disabled') return value
  throw new Error(`invalid durable enterprise record status "${value}"`)
}

function employeeRecord(row: EmployeeRow): EmployeeRecord {
  const roles = JSON.parse(row.roles_json) as unknown
  if (!Array.isArray(roles)) throw new Error(`employee "${row.id}" has invalid durable roles`)
  const normalized = normalizeRoles(roles)
  return Object.freeze({
    id: employeeId(row.id),
    status: status(row.status),
    ...(row.display_name === null ? {} : { displayName: row.display_name }),
    roles: Object.freeze(normalized),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
}

function profileRecord(row: ProfileRow): AssistantProfileRecord {
  return Object.freeze({
    id: assistantProfileId(row.id),
    displayName: row.display_name,
    agentPreset: row.agent_preset,
    modelPolicyId: modelPolicyId(row.model_policy_id),
    status: status(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
}

function assistantRecord(row: AssistantRow): EmployeeAssistantRecord {
  return Object.freeze({
    id: employeeAssistantId(row.id),
    employeeId: employeeId(row.employee_id),
    profileId: assistantProfileId(row.profile_id),
    workspace: row.workspace,
    ...(row.extension_revision_id === null ? {} : { extensionRevisionId: employeeExtensionRevisionId(row.extension_revision_id) }),
    status: status(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
}

function pendingOwnership(row: OwnershipRow): Omit<SessionOwnershipRecord, 'activatedAt'> {
  return Object.freeze({
    sessionId: SessionId(row.session_id),
    employeeAssistantId: employeeAssistantId(row.employee_assistant_id),
    employeeId: employeeId(row.employee_id),
    channelId: enterpriseChannelId(row.channel_id),
    workspace: row.workspace,
    agentPreset: row.agent_preset,
    modelPolicyId: modelPolicyId(row.model_policy_id),
    ...(row.extension_revision_id === null ? {} : { extensionRevisionId: employeeExtensionRevisionId(row.extension_revision_id) }),
    createdAt: row.created_at,
  })
}

function ownershipRecord(row: OwnershipRow): SessionOwnershipRecord {
  if (row.state !== 'active' || row.activated_at === null) {
    throw new Error(`Session ownership "${row.session_id}" is not active`)
  }
  return Object.freeze({ ...pendingOwnership(row), activatedAt: row.activated_at })
}

function one<T>(statement: StatementSync & { readonly __row?: T }, ...values: SQLInputValue[]): T | undefined {
  return statement.get(...values) as T | undefined
}

function all<T>(statement: StatementSync, ...values: SQLInputValue[]): T[] {
  return statement.all(...values) as T[]
}

/** SQLite-backed corporate directory provider. */
export class SqliteEnterpriseDirectory extends EnterpriseDirectory {
  private readonly spec: ResolvedSpec
  private db: DatabaseSync | undefined

  constructor(ctx: Context, public config: Config) {
    super(ctx)
    this.spec = resolveSpec(config)
  }

  async* [Service.init](): AsyncGenerator<() => void, void, void> {
    this.db = await openDirectoryDatabase(this.spec.path, this.spec.journalMode)
    yield () => {
      this.db?.close()
      this.db = undefined
    }
  }

  private database(): DatabaseSync {
    if (this.db === undefined) throw new EnterpriseDirectoryError('invalid-state', 'enterprise directory is not ready')
    return this.db
  }

  private transaction<T>(operation: (db: DatabaseSync) => T): T {
    const db = this.database()
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation(db)
      db.exec('COMMIT')
      return result
    } catch (error: unknown) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // Preserve the operation failure.
      }
      throw error
    }
  }

  /** Preserve the asynchronous Service API before entering synchronous SQLite work. */
  private operationBoundary(): Promise<void> {
    return Promise.resolve()
  }

  override async createEmployee(input: CreateEmployeeInput = {}): Promise<EmployeeRecord> {
    await this.operationBoundary()
    const now = Date.now()
    const id = employeeId(randomUUID())
    const displayName = input.displayName === undefined ? undefined : validateDisplayName(input.displayName, 'employee displayName')
    const roles = normalizeRoles(input.roles)
    this.database().prepare('INSERT INTO employees VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, 'active', displayName ?? null, JSON.stringify(roles), now, now)
    return Object.freeze({ id, status: 'active', ...(displayName === undefined ? {} : { displayName }), roles: Object.freeze(roles), createdAt: now, updatedAt: now })
  }

  override async setEmployeeStatus(id: ReturnType<typeof employeeId>, status: EnterpriseRecordStatus): Promise<EmployeeRecord> {
    await this.operationBoundary()
    const now = Date.now()
    const result = this.database().prepare('UPDATE employees SET status = ?, updated_at = ? WHERE id = ?').run(status, now, id)
    if (result.changes !== 1) throw new EnterpriseDirectoryError('not-found', `employee "${id}" was not found`)
    const row = one<EmployeeRow>(this.database().prepare('SELECT * FROM employees WHERE id = ?'), id)
    if (row === undefined) throw new EnterpriseDirectoryError('invalid-state', `employee "${id}" disappeared after update`)
    return employeeRecord(row)
  }

  override async bindIdentity(input: BindIdentityInput): Promise<void> {
    await this.operationBoundary()
    this.transaction((db) => {
      const employee = one<EmployeeRow>(db.prepare('SELECT * FROM employees WHERE id = ?'), input.employeeId)
      if (employee === undefined) throw new EnterpriseDirectoryError('not-found', `employee "${input.employeeId}" was not found`)
      const existing = one<{ employee_id: string }>(db.prepare('SELECT employee_id FROM identity_bindings WHERE provider_id = ? AND subject_id = ?'), input.subject.providerId, input.subject.subjectId)
      if (existing !== undefined) {
        if (existing.employee_id !== input.employeeId) throw new EnterpriseDirectoryError('conflict', 'external identity is already bound to another employee')
        return
      }
      db.prepare('INSERT INTO identity_bindings VALUES (?, ?, ?, ?)').run(input.subject.providerId, input.subject.subjectId, input.employeeId, Date.now())
    })
  }

  override async resolvePrincipal(subject: Parameters<EnterpriseDirectory['resolvePrincipal']>[0]): Promise<EnterprisePrincipal | undefined> {
    await this.operationBoundary()
    const row = one<EmployeeRow>(this.database().prepare(`
      SELECT e.* FROM identity_bindings b
      JOIN employees e ON e.id = b.employee_id
      WHERE b.provider_id = ? AND b.subject_id = ?
    `), subject.providerId, subject.subjectId)
    if (row === undefined) return undefined
    const employee = employeeRecord(row)
    if (employee.status !== 'active') throw new EnterpriseDirectoryError('disabled', `employee "${employee.id}" is disabled`)
    return Object.freeze({
      employeeId: employee.id,
      subject: enterpriseIdentitySubject(subject.providerId, subject.subjectId),
      roles: employee.roles,
    })
  }

  override async resolveOrProvisionPrincipal(input: ResolveOrProvisionPrincipalInput): Promise<EnterprisePrincipal> {
    await this.operationBoundary()
    return this.transaction((db) => {
      const existing = one<EmployeeRow>(db.prepare(`
        SELECT e.* FROM identity_bindings b
        JOIN employees e ON e.id = b.employee_id
        WHERE b.provider_id = ? AND b.subject_id = ?
      `), input.subject.providerId, input.subject.subjectId)
      if (existing !== undefined) {
        const record = employeeRecord(existing)
        if (record.status !== 'active') {
          throw new EnterpriseDirectoryError('disabled', `employee "${record.id}" is disabled`)
        }
        return Object.freeze({
          employeeId: record.id,
          subject: enterpriseIdentitySubject(input.subject.providerId, input.subject.subjectId),
          roles: record.roles,
        })
      }

      const now = Date.now()
      const id = employeeId(randomUUID())
      const displayName = input.displayName === undefined
        ? undefined
        : validateDisplayName(input.displayName, 'employee displayName')
      const roles = normalizeRoles(undefined)
      db.prepare('INSERT INTO employees VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, 'active', displayName ?? null, JSON.stringify(roles), now, now)
      db.prepare('INSERT INTO identity_bindings VALUES (?, ?, ?, ?)')
        .run(input.subject.providerId, input.subject.subjectId, id, now)
      return Object.freeze({
        employeeId: id,
        subject: enterpriseIdentitySubject(input.subject.providerId, input.subject.subjectId),
        roles: Object.freeze(roles),
      })
    })
  }

  override async createAssistantProfile(input: CreateAssistantProfileInput): Promise<AssistantProfileRecord> {
    await this.operationBoundary()
    const now = Date.now()
    const id = assistantProfileId(randomUUID())
    const displayName = validateDisplayName(input.displayName, 'assistant profile displayName')
    const agentPreset = validatePreset(input.agentPreset)
    this.database().prepare('INSERT INTO assistant_profiles VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, displayName, agentPreset, input.modelPolicyId, 'active', now, now)
    return Object.freeze({ id, displayName, agentPreset, modelPolicyId: input.modelPolicyId, status: 'active', createdAt: now, updatedAt: now })
  }

  override async getAssistantProfile(id: ReturnType<typeof assistantProfileId>): Promise<AssistantProfileRecord | undefined> {
    await this.operationBoundary()
    const row = one<ProfileRow>(this.database().prepare('SELECT * FROM assistant_profiles WHERE id = ?'), id)
    return row === undefined ? undefined : profileRecord(row)
  }

  override async assignEmployeeAssistant(input: AssignEmployeeAssistantInput): Promise<EmployeeAssistantRecord> {
    await this.operationBoundary()
    const record = this.transaction((db) => {
      const employee = one<EmployeeRow>(db.prepare('SELECT * FROM employees WHERE id = ?'), input.employeeId)
      if (employee === undefined) throw new EnterpriseDirectoryError('not-found', `employee "${input.employeeId}" was not found`)
      if (employee.status !== 'active') throw new EnterpriseDirectoryError('disabled', `employee "${input.employeeId}" is disabled`)
      const profile = one<ProfileRow>(db.prepare('SELECT * FROM assistant_profiles WHERE id = ?'), input.profileId)
      if (profile === undefined) throw new EnterpriseDirectoryError('not-found', `assistant profile "${input.profileId}" was not found`)
      if (profile.status !== 'active') throw new EnterpriseDirectoryError('disabled', `assistant profile "${input.profileId}" is disabled`)
      const existing = one<AssistantRow>(db.prepare('SELECT * FROM employee_assistants WHERE employee_id = ? AND profile_id = ?'), input.employeeId, input.profileId)
      if (existing !== undefined) return assistantRecord(existing)
      const now = Date.now()
      const id = employeeAssistantId(randomUUID())
      const workspace = join(this.spec.tenantRoot, input.employeeId, 'workspace')
      db.prepare('INSERT INTO employee_assistants VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, input.employeeId, input.profileId, workspace, input.extensionRevisionId ?? null, 'active', now, now)
      return Object.freeze({ id, employeeId: input.employeeId, profileId: input.profileId, workspace, ...(input.extensionRevisionId === undefined ? {} : { extensionRevisionId: input.extensionRevisionId }), status: 'active' as const, createdAt: now, updatedAt: now })
    })
    return record
  }

  override async getEmployeeAssistant(id: ReturnType<typeof employeeAssistantId>): Promise<EmployeeAssistantRecord | undefined> {
    await this.operationBoundary()
    const row = one<AssistantRow>(this.database().prepare('SELECT * FROM employee_assistants WHERE id = ?'), id)
    return row === undefined ? undefined : assistantRecord(row)
  }

  override async reserveSessionOwnership(input: ReserveSessionOwnershipInput): Promise<SessionOwnershipReservation> {
    await this.operationBoundary()
    const reservationId = randomUUID()
    const row = this.transaction((db) => {
      const source = one<AssistantRow & { employee_status: string; profile_status: string; agent_preset: string; model_policy_id: string }>(db.prepare(`
        SELECT a.*, e.status AS employee_status, p.status AS profile_status,
               p.agent_preset, p.model_policy_id
        FROM employee_assistants a
        JOIN employees e ON e.id = a.employee_id
        JOIN assistant_profiles p ON p.id = a.profile_id
        WHERE a.id = ?
      `), input.employeeAssistantId)
      if (source === undefined) throw new EnterpriseDirectoryError('not-found', `employee assistant "${input.employeeAssistantId}" was not found`)
      if (source.status !== 'active' || source.employee_status !== 'active' || source.profile_status !== 'active') {
        throw new EnterpriseDirectoryError('disabled', `employee assistant "${input.employeeAssistantId}" is disabled by its assignment, employee, or profile`)
      }
      const now = Date.now()
      db.prepare('INSERT INTO session_ownership VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.sessionId, reservationId, 'provisioning', source.id, source.employee_id, input.channelId, source.workspace, source.agent_preset, source.model_policy_id, source.extension_revision_id, now, null)
      const inserted = one<OwnershipRow>(db.prepare('SELECT * FROM session_ownership WHERE session_id = ?'), input.sessionId)
      if (inserted === undefined) throw new EnterpriseDirectoryError('invalid-state', `Session ownership "${input.sessionId}" disappeared after reservation`)
      return inserted
    })
    let rolledBack = false
    const ownership = pendingOwnership(row)
    return Object.freeze({
      ownership,
      commit: () => {
        if (rolledBack) throw new EnterpriseDirectoryError('invalid-state', `Session ownership reservation "${input.sessionId}" was already rolled back`)
        const result = this.database().prepare("UPDATE session_ownership SET state = 'active', activated_at = ? WHERE session_id = ? AND reservation_id = ? AND state = 'provisioning'")
          .run(Date.now(), input.sessionId, reservationId)
        if (result.changes !== 1) throw new EnterpriseDirectoryError('invalid-state', `Session ownership reservation "${input.sessionId}" is no longer pending`)
      },
      rollback: () => {
        if (rolledBack) return
        rolledBack = true
        this.database().prepare('DELETE FROM session_ownership WHERE session_id = ? AND reservation_id = ?').run(input.sessionId, reservationId)
      },
    })
  }

  override async getSessionOwnership(id: SessionId): Promise<SessionOwnershipRecord | undefined> {
    await this.operationBoundary()
    const row = one<OwnershipRow>(this.database().prepare("SELECT * FROM session_ownership WHERE session_id = ? AND state = 'active'"), id)
    return row === undefined ? undefined : ownershipRecord(row)
  }

  override async listSessionOwnership(employee: ReturnType<typeof employeeId>): Promise<SessionOwnershipRecord[]> {
    await this.operationBoundary()
    const rows = all<OwnershipRow>(this.database().prepare("SELECT * FROM session_ownership WHERE employee_id = ? AND state = 'active' ORDER BY created_at DESC, session_id"), employee)
    return rows.map(ownershipRecord)
  }

  override async reconcileSessionOwnership(persisted: readonly SessionId[]): Promise<void> {
    await this.operationBoundary()
    const rows = all<{ session_id: string }>(this.database().prepare("SELECT session_id FROM session_ownership WHERE state = 'provisioning'"))
    const persistedIds = new Set<string>(persisted)
    const inconsistent = rows.find(row => persistedIds.has(row.session_id))
    if (inconsistent !== undefined) {
      throw new EnterpriseDirectoryError('reconciliation-required', `pending Session ownership "${inconsistent.session_id}" already has durable Session data`)
    }
    this.database().prepare("DELETE FROM session_ownership WHERE state = 'provisioning'").run()
  }
}

export default SqliteEnterpriseDirectory
