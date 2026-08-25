/** SQLite provider for the corporate employee directory. @module @deepseek-ai/dsh-enterprise-directory-sqlite */

import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { MessageId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import {
  assistantProfileId,
  employeeAssistantId,
  employeeExtensionInstallId,
  employeeExtensionRevisionId,
  employeeId,
  enterpriseDepartmentId,
  enterpriseChannelAccountId,
  enterpriseChannelConversationId,
  enterpriseChannelId,
  enterpriseIdentitySubject,
  enterpriseInboundMessageId,
  enterpriseExtensionCatalogId,
  identitySubjectId,
  identityProviderId,
  modelPolicyId,
  type EnterprisePrincipal,
  type EnterpriseRole,
} from '@deepseek-ai/dsh-enterprise-identity'
import EnterpriseDirectory, {
  EnterpriseDirectoryError,
  type ActivateEmployeeChannelAccountInput,
  type AssignEmployeeAssistantInput,
  type AcceptInboundReceiptInput,
  type AcceptInboundReceiptResult,
  type AssistantProfileRecord,
  type BindIdentityInput,
  type ChannelConversationBindingRecord,
  type ChannelConversationResolution,
  type CompleteInboundReceiptInput,
  type CreateAssistantProfileInput,
  type CreateEmployeeInput,
  type CreateEmployeeExtensionRevisionInput,
  type CreateEmployeeChannelAccountInput,
  type EmployeeAssistantRecord,
  type EmployeeChannelAccountRecord,
  type EmployeeChannelAccountState,
  type EmployeeRecord,
  type EmployeeExtensionInstallation,
  type EmployeeExtensionRevisionRecord,
  type EmployeeProfileRecord,
  type EnterpriseRecordStatus,
  type FailInboundReceiptInput,
  type InboundReceiptKey,
  type InboundReceiptRecord,
  type InboundReceiptState,
  type ReserveChannelConversationInput,
  type ReserveSessionOwnershipInput,
  type ResolveOrProvisionPrincipalInput,
  type RouteInboundReceiptInput,
  type SessionOwnershipRecord,
  type SessionOwnershipReservation,
  type SyncEmployeeProfileInput,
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

interface EmployeeProfileRow extends EmployeeRow {
  readonly profile_display_name: string | null
  readonly profile_email: string | null
  readonly profile_department_id: string | null
  readonly profile_department_name: string | null
  readonly profile_department_path_json: string | null
  readonly profile_source_provider_id: string | null
  readonly profile_synced_at: number | null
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

interface ExtensionRevisionRow {
  readonly id: string
  readonly employee_assistant_id: string
  readonly employee_id: string
  readonly parent_revision_id: string | null
  readonly created_at: number
}

interface ExtensionInstallationRow {
  readonly revision_id: string
  readonly install_id: string
  readonly kind: string
  readonly catalog_id: string
  readonly name: string
  readonly version: string
  readonly config_json: string
  readonly ordinal: number
}

interface ActiveAssistantRow extends AssistantRow {
  readonly employee_status: string
  readonly profile_status: string
  readonly agent_preset: string
  readonly model_policy_id: string
}

interface EmployeeChannelAccountRow {
  readonly channel_id: string
  readonly employee_id: string
  readonly channel_account_id: string
  readonly credential_ref: string
  readonly state: string
  readonly identity_provider_id: string | null
  readonly identity_subject_id: string | null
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

interface ChannelConversationRow {
  readonly channel_id: string
  readonly channel_account_id: string
  readonly channel_conversation_id: string
  readonly reservation_id: string
  readonly state: string
  readonly employee_assistant_id: string
  readonly employee_id: string
  readonly session_id: string
  readonly created_at: number
  readonly activated_at: number | null
}

interface InboundReceiptRow {
  readonly channel_id: string
  readonly channel_account_id: string
  readonly inbound_message_id: string
  readonly sender_subject_id: string
  readonly prompt_text: string
  readonly state: string
  readonly employee_id: string | null
  readonly session_id: string | null
  readonly user_message_id: string | null
  readonly reply_text: string | null
  readonly failure_code: string | null
  readonly created_at: number
  readonly updated_at: number
}

const DISPLAY_NAME_MAX_LENGTH = 200
const EMAIL_MAX_LENGTH = 320
const DEPARTMENT_PATH_MAX_LENGTH = 32
const PRESET_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u
const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/u
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const HTTP_HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u
const EXTENSION_VERSION_MAX_LENGTH = 100
const EXTENSION_BODY_MAX_BYTES = 1_048_576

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

function ensurePrivateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory()) {
    throw new EnterpriseDirectoryError('invalid-state', `employee workspace path "${path}" must be a real directory`)
  }
  chmodSync(path, 0o700)
}

function provisionWorkspace(tenantRoot: string, employee: string): string {
  const employeeRoot = join(tenantRoot, employee)
  const workspace = join(employeeRoot, 'workspace')
  try {
    mkdirSync(tenantRoot, { recursive: true, mode: 0o700 })
    const rootStat = lstatSync(tenantRoot)
    if (!rootStat.isDirectory()) {
      throw new EnterpriseDirectoryError('invalid-state', `enterprise directory tenantRoot "${tenantRoot}" must be a real directory`)
    }
    ensurePrivateDirectory(employeeRoot)
    ensurePrivateDirectory(workspace)
    return workspace
  } catch (error: unknown) {
    throw new EnterpriseDirectoryError(
      'invalid-state',
      `employee workspace "${workspace}" could not be provisioned: ${String(error)}`,
    )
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

function optionalProfileText(value: string | undefined, field: string, maxLength: number): string | undefined {
  if (value === undefined) return undefined
  if (value.length === 0 || value.length > maxLength || value.trim() !== value) {
    throw new TypeError(`${field} must be trimmed, non-empty, and at most ${String(maxLength)} characters`)
  }
  return value
}

function profileSnapshot(input: SyncEmployeeProfileInput['profile']): SyncEmployeeProfileInput['profile'] {
  const displayName = optionalProfileText(input.displayName, 'employee profile displayName', DISPLAY_NAME_MAX_LENGTH)
  const email = optionalProfileText(input.email, 'employee profile email', EMAIL_MAX_LENGTH)
  const departmentName = optionalProfileText(input.departmentName, 'employee profile departmentName', DISPLAY_NAME_MAX_LENGTH)
  if ((input.departmentId === undefined) !== (departmentName === undefined)) {
    throw new TypeError('employee profile departmentId and departmentName must be configured together')
  }
  if (input.departmentPath.length > DEPARTMENT_PATH_MAX_LENGTH) {
    throw new TypeError(`employee profile departmentPath must contain at most ${String(DEPARTMENT_PATH_MAX_LENGTH)} departments`)
  }
  const departmentPath = Object.freeze(input.departmentPath.map((department) => {
    const name = validateDisplayName(department.name, 'employee profile department name')
    if (!Number.isInteger(department.level) || department.level <= 0) {
      throw new TypeError('employee profile department level must be a positive integer')
    }
    return Object.freeze({ id: enterpriseDepartmentId(department.id), name, level: department.level })
  }))
  return Object.freeze({
    ...(displayName === undefined ? {} : { displayName }),
    ...(email === undefined ? {} : { email }),
    ...(input.departmentId === undefined ? {} : { departmentId: enterpriseDepartmentId(input.departmentId) }),
    ...(departmentName === undefined ? {} : { departmentName }),
    departmentPath,
  })
}

function employeeProfileRecord(row: EmployeeProfileRow): EmployeeProfileRecord {
  const parsed = row.profile_department_path_json === null
    ? []
    : JSON.parse(row.profile_department_path_json) as unknown
  /* v8 ignore next -- the owned STRICT table admits only JSON arrays. */
  if (!Array.isArray(parsed)) throw new Error(`employee "${row.id}" has an invalid durable department path`)
  const displayName = row.profile_display_name ?? row.display_name
  const profile = profileSnapshot({
    ...(displayName === null ? {} : { displayName }),
    ...(row.profile_email === null ? {} : { email: row.profile_email }),
    ...(row.profile_department_id === null ? {} : { departmentId: enterpriseDepartmentId(row.profile_department_id) }),
    ...(row.profile_department_name === null ? {} : { departmentName: row.profile_department_name }),
    departmentPath: parsed as SyncEmployeeProfileInput['profile']['departmentPath'],
  })
  return Object.freeze({
    employeeId: employeeId(row.id),
    ...profile,
    ...(row.profile_source_provider_id === null ? {} : { sourceProviderId: identityProviderId(row.profile_source_provider_id) }),
    ...(row.profile_synced_at === null ? {} : { syncedAt: row.profile_synced_at }),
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

function extensionText(value: string, field: string, maxLength: number): string {
  if (value.length === 0 || value.length > maxLength || value.trim() !== value || /[\r\n\u2028\u2029]/u.test(value)) {
    throw new TypeError(`${field} must be trimmed, non-empty, single-line, and at most ${String(maxLength)} characters`)
  }
  return value
}

function extensionUrl(value: string): string {
  const singleLine = extensionText(value, 'employee MCP url', 2_048)
  let parsed: URL
  try {
    parsed = new URL(singleLine)
  } catch {
    throw new TypeError('employee MCP url must be an absolute http or https URL')
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username !== '' || parsed.password !== '') {
    throw new TypeError('employee MCP url must be an absolute http or https URL without embedded credentials')
  }
  return parsed.href
}

function extensionInstallation(input: EmployeeExtensionInstallation): EmployeeExtensionInstallation {
  const base = {
    id: employeeExtensionInstallId(input.id),
    catalogId: enterpriseExtensionCatalogId(input.catalogId),
    name: extensionText(input.name, 'employee extension name', DISPLAY_NAME_MAX_LENGTH),
    version: extensionText(input.version, 'employee extension version', EXTENSION_VERSION_MAX_LENGTH),
  }
  if (input.kind === 'mcp') {
    if (!MCP_SERVER_NAME.test(input.serverName)) {
      throw new TypeError(`employee MCP serverName "${input.serverName}" must match ${String(MCP_SERVER_NAME)}`)
    }
    const headers: Record<string, ReturnType<typeof credentialRef>> = {}
    for (const [name, ref] of Object.entries(input.headers)) {
      if (!HTTP_HEADER_NAME.test(name)) throw new TypeError(`employee MCP header name "${name}" is invalid`)
      headers[name] = credentialRef(ref)
    }
    return Object.freeze({ ...base, kind: 'mcp', serverName: input.serverName, url: extensionUrl(input.url), headers: Object.freeze(headers) })
  }
  if (Buffer.byteLength(input.body, 'utf8') > EXTENSION_BODY_MAX_BYTES) {
    throw new TypeError(`employee Skill body must be at most ${String(EXTENSION_BODY_MAX_BYTES)} bytes`)
  }
  if (!SKILL_NAME.test(input.skillName)) {
    throw new TypeError(`employee Skill skillName "${input.skillName}" must match ${String(SKILL_NAME)}`)
  }
  return Object.freeze({
    ...base,
    kind: 'skill',
    skillName: input.skillName,
    description: extensionText(input.description, 'employee Skill description', 2_000),
    body: input.body,
  })
}

function installationConfig(installation: EmployeeExtensionInstallation): string {
  return installation.kind === 'mcp'
    ? JSON.stringify({ serverName: installation.serverName, url: installation.url, headers: installation.headers })
    : JSON.stringify({ skillName: installation.skillName, description: installation.description, body: installation.body })
}

function installationRecord(row: ExtensionInstallationRow): EmployeeExtensionInstallation {
  const parsed = JSON.parse(row.config_json) as Record<string, unknown>
  const base = {
    id: employeeExtensionInstallId(row.install_id),
    catalogId: enterpriseExtensionCatalogId(row.catalog_id),
    name: row.name,
    version: row.version,
  }
  if (row.kind === 'mcp') {
    return extensionInstallation({
      ...base,
      kind: 'mcp',
      serverName: parsed.serverName as string,
      url: parsed.url as string,
      headers: parsed.headers as Record<string, ReturnType<typeof credentialRef>>,
    })
  }
  /* v8 ignore next -- After the MCP return, the SQLite kind CHECK leaves only skill. */
  if (row.kind === 'skill') {
    return extensionInstallation({
      ...base,
      kind: 'skill',
      skillName: parsed.skillName as string,
      description: parsed.description as string,
      body: parsed.body as string,
    })
  }
  /* v8 ignore next -- The SQLite kind CHECK rejects every other durable value. */
  throw new Error(`invalid durable employee extension kind "${row.kind}"`)
}

function extensionRevisionRecord(
  row: ExtensionRevisionRow,
  installations: readonly ExtensionInstallationRow[],
): EmployeeExtensionRevisionRecord {
  return Object.freeze({
    id: employeeExtensionRevisionId(row.id),
    employeeAssistantId: employeeAssistantId(row.employee_assistant_id),
    employeeId: employeeId(row.employee_id),
    ...(row.parent_revision_id === null ? {} : { parentRevisionId: employeeExtensionRevisionId(row.parent_revision_id) }),
    installations: Object.freeze(installations.map(installationRecord)),
    createdAt: row.created_at,
  })
}

function activeAssistant(db: DatabaseSync, assistant: ReturnType<typeof employeeAssistantId>): ActiveAssistantRow {
  const source = one<ActiveAssistantRow>(db.prepare(`
    SELECT a.*, e.status AS employee_status, p.status AS profile_status,
           p.agent_preset, p.model_policy_id
    FROM employee_assistants a
    JOIN employees e ON e.id = a.employee_id
    JOIN assistant_profiles p ON p.id = a.profile_id
    WHERE a.id = ?
  `), assistant)
  if (source === undefined) throw new EnterpriseDirectoryError('not-found', `employee assistant "${assistant}" was not found`)
  if (source.status !== 'active' || source.employee_status !== 'active' || source.profile_status !== 'active') {
    throw new EnterpriseDirectoryError('disabled', `employee assistant "${assistant}" is disabled by its assignment, employee, or profile`)
  }
  return source
}

function employeeChannelAccountState(value: string): EmployeeChannelAccountState {
  /* v8 ignore next -- the owned STRICT table CHECK admits only these two literals. */
  if (value === 'pending' || value === 'active') return value
  /* v8 ignore next -- reachable only after bypassing the provider-owned schema. */
  throw new Error(`invalid durable employee channel account state "${value}"`)
}

function employeeChannelAccountRecord(row: EmployeeChannelAccountRow): EmployeeChannelAccountRecord {
  const state = employeeChannelAccountState(row.state)
  /* v8 ignore next -- the owned table CHECK requires both subject columns for active rows. */
  if (state === 'active' && (row.identity_provider_id === null || row.identity_subject_id === null)) {
    /* v8 ignore next -- reports external corruption when SQLite constraints were bypassed. */
    throw new Error(`active employee channel account "${row.channel_id}/${row.channel_account_id}" has no identity subject`)
  }
  return Object.freeze({
    channelId: enterpriseChannelId(row.channel_id),
    employeeId: employeeId(row.employee_id),
    channelAccountId: enterpriseChannelAccountId(row.channel_account_id),
    credentialRef: credentialRef(row.credential_ref),
    state,
    ...(row.identity_provider_id === null || row.identity_subject_id === null
      ? {}
      : { subject: enterpriseIdentitySubject(row.identity_provider_id, row.identity_subject_id) }),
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

function channelConversationRecord(row: ChannelConversationRow): ChannelConversationBindingRecord {
  /* v8 ignore next 3 -- reserveChannelConversation checks this row is active before converting it. */
  if (row.state !== 'active' || row.activated_at === null) {
    throw new Error(`channel conversation "${row.channel_id}/${row.channel_account_id}/${row.channel_conversation_id}" is not active`)
  }
  return Object.freeze({
    channelId: enterpriseChannelId(row.channel_id),
    channelAccountId: enterpriseChannelAccountId(row.channel_account_id),
    channelConversationId: enterpriseChannelConversationId(row.channel_conversation_id),
    employeeAssistantId: employeeAssistantId(row.employee_assistant_id),
    employeeId: employeeId(row.employee_id),
    sessionId: SessionId(row.session_id),
    createdAt: row.created_at,
    activatedAt: row.activated_at,
  })
}

function inboundReceiptState(value: string): InboundReceiptState {
  if (value === 'accepted' || value === 'processing' || value === 'completed'
    || value === 'failed' || value === 'replied') return value
  throw new Error(`invalid durable inbound receipt state "${value}"`)
}

function inboundReceiptRecord(row: InboundReceiptRow): InboundReceiptRecord {
  return Object.freeze({
    channelId: enterpriseChannelId(row.channel_id),
    channelAccountId: enterpriseChannelAccountId(row.channel_account_id),
    inboundMessageId: enterpriseInboundMessageId(row.inbound_message_id),
    senderSubjectId: identitySubjectId(row.sender_subject_id),
    promptText: row.prompt_text,
    state: inboundReceiptState(row.state),
    ...(row.employee_id === null ? {} : { employeeId: employeeId(row.employee_id) }),
    ...(row.session_id === null ? {} : { sessionId: SessionId(row.session_id) }),
    ...(row.user_message_id === null ? {} : { userMessageId: MessageId(row.user_message_id) }),
    ...(row.reply_text === null ? {} : { replyText: row.reply_text }),
    ...(row.failure_code === null ? {} : { failureCode: row.failure_code }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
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
      /* v8 ignore start -- rollback failure requires a second SQLite or storage fault while preserving the operation failure. */
      } catch {
        // Preserve the operation failure.
      }
      /* v8 ignore stop */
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
    /* v8 ignore next -- the owned schema has no delete trigger and this connection just updated the same primary key. */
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

  override async getEmployeeProfile(id: ReturnType<typeof employeeId>): Promise<EmployeeProfileRecord | undefined> {
    await this.operationBoundary()
    const row = one<EmployeeProfileRow>(this.database().prepare(`
      SELECT e.*,
             p.display_name AS profile_display_name,
             p.email AS profile_email,
             p.department_id AS profile_department_id,
             p.department_name AS profile_department_name,
             p.department_path_json AS profile_department_path_json,
             p.source_provider_id AS profile_source_provider_id,
             p.synced_at AS profile_synced_at
      FROM employees e
      LEFT JOIN employee_profiles p ON p.employee_id = e.id
      WHERE e.id = ?
    `), id)
    return row === undefined ? undefined : employeeProfileRecord(row)
  }

  override async syncEmployeeProfile(input: SyncEmployeeProfileInput): Promise<EmployeeProfileRecord> {
    await this.operationBoundary()
    const profile = profileSnapshot(input.profile)
    const now = Date.now()
    this.transaction((db) => {
      const employee = one<EmployeeRow>(db.prepare('SELECT * FROM employees WHERE id = ?'), input.employeeId)
      if (employee === undefined) throw new EnterpriseDirectoryError('not-found', `employee "${input.employeeId}" was not found`)
      if (employee.status !== 'active') throw new EnterpriseDirectoryError('disabled', `employee "${input.employeeId}" is disabled`)
      const binding = one<{ employee_id: string }>(db.prepare(
        'SELECT employee_id FROM identity_bindings WHERE provider_id = ? AND subject_id = ?',
      ), input.subject.providerId, input.subject.subjectId)
      if (binding?.employee_id !== input.employeeId) {
        throw new EnterpriseDirectoryError('ownership-mismatch', 'employee profile subject does not belong to the employee')
      }
      db.prepare(`
        INSERT INTO employee_profiles VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(employee_id) DO UPDATE SET
          display_name = excluded.display_name,
          email = excluded.email,
          department_id = excluded.department_id,
          department_name = excluded.department_name,
          department_path_json = excluded.department_path_json,
          source_provider_id = excluded.source_provider_id,
          synced_at = excluded.synced_at
      `).run(
        input.employeeId,
        profile.displayName ?? null,
        profile.email ?? null,
        profile.departmentId ?? null,
        profile.departmentName ?? null,
        JSON.stringify(profile.departmentPath),
        input.subject.providerId,
        now,
      )
    })
    const persisted = await this.getEmployeeProfile(input.employeeId)
    /* v8 ignore next -- the transaction just verified and updated this employee without a delete trigger. */
    if (persisted === undefined) throw new EnterpriseDirectoryError('invalid-state', `employee "${input.employeeId}" disappeared after profile synchronization`)
    return persisted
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
      const workspace = provisionWorkspace(this.spec.tenantRoot, input.employeeId)
      if (existing !== undefined) {
        if (existing.workspace !== workspace) {
          throw new EnterpriseDirectoryError('invalid-state', `employee assistant "${existing.id}" has a workspace outside the configured tenantRoot`)
        }
        return assistantRecord(existing)
      }
      const now = Date.now()
      const id = employeeAssistantId(randomUUID())
      db.prepare('INSERT INTO employee_assistants VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, input.employeeId, input.profileId, workspace, null, 'active', now, now)
      return Object.freeze({ id, employeeId: input.employeeId, profileId: input.profileId, workspace, status: 'active' as const, createdAt: now, updatedAt: now })
    })
    return record
  }

  override async getEmployeeAssistant(id: ReturnType<typeof employeeAssistantId>): Promise<EmployeeAssistantRecord | undefined> {
    await this.operationBoundary()
    const row = one<AssistantRow>(this.database().prepare('SELECT * FROM employee_assistants WHERE id = ?'), id)
    return row === undefined ? undefined : assistantRecord(row)
  }

  override async findEmployeeAssistant(
    employee: ReturnType<typeof employeeId>,
    profile: ReturnType<typeof assistantProfileId>,
  ): Promise<EmployeeAssistantRecord | undefined> {
    await this.operationBoundary()
    const row = one<AssistantRow>(this.database().prepare(
      'SELECT * FROM employee_assistants WHERE employee_id = ? AND profile_id = ?',
    ), employee, profile)
    return row === undefined ? undefined : assistantRecord(row)
  }

  override async createEmployeeExtensionRevision(
    input: CreateEmployeeExtensionRevisionInput,
  ): Promise<EmployeeExtensionRevisionRecord> {
    await this.operationBoundary()
    const installations = Object.freeze(input.installations.map(extensionInstallation))
    const installIds = new Set<string>()
    const catalogKeys = new Set<string>()
    for (const installation of installations) {
      if (installIds.has(installation.id)) throw new EnterpriseDirectoryError('conflict', `duplicate employee extension installation "${installation.id}"`)
      installIds.add(installation.id)
      const catalogKey = `${installation.kind}\0${installation.catalogId}`
      if (catalogKeys.has(catalogKey)) throw new EnterpriseDirectoryError('conflict', `duplicate ${installation.kind} catalog installation "${installation.catalogId}"`)
      catalogKeys.add(catalogKey)
    }
    return this.transaction((db) => {
      const assistant = activeAssistant(db, input.employeeAssistantId)
      const expected = input.expectedCurrentRevisionId ?? null
      if (assistant.extension_revision_id !== expected) {
        throw new EnterpriseDirectoryError('conflict', `employee assistant "${input.employeeAssistantId}" extension revision changed concurrently`)
      }
      const id = employeeExtensionRevisionId(randomUUID())
      const now = Date.now()
      db.prepare('INSERT INTO employee_extension_revisions VALUES (?, ?, ?, ?, ?)')
        .run(id, assistant.id, assistant.employee_id, expected, now)
      const insert = db.prepare('INSERT INTO employee_extension_installations VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      installations.forEach((installation, ordinal) => {
        insert.run(
          id,
          installation.id,
          installation.kind,
          installation.catalogId,
          installation.name,
          installation.version,
          installationConfig(installation),
          ordinal,
        )
      })
      const changed = db.prepare(`
        UPDATE employee_assistants
        SET extension_revision_id = ?, updated_at = ?
        WHERE id = ? AND extension_revision_id IS ?
      `).run(id, now, assistant.id, expected)
      /* v8 ignore next -- The IMMEDIATE transaction prevents this connection's validated pointer from changing before the update. */
      if (changed.changes !== 1) {
        throw new EnterpriseDirectoryError('conflict', `employee assistant "${input.employeeAssistantId}" extension revision changed concurrently`)
      }
      return Object.freeze({
        id,
        employeeAssistantId: employeeAssistantId(assistant.id),
        employeeId: employeeId(assistant.employee_id),
        ...(expected === null ? {} : { parentRevisionId: employeeExtensionRevisionId(expected) }),
        installations,
        createdAt: now,
      })
    })
  }

  override async getEmployeeExtensionRevision(
    id: ReturnType<typeof employeeExtensionRevisionId>,
  ): Promise<EmployeeExtensionRevisionRecord | undefined> {
    await this.operationBoundary()
    const db = this.database()
    const row = one<ExtensionRevisionRow>(db.prepare('SELECT * FROM employee_extension_revisions WHERE id = ?'), id)
    if (row === undefined) return undefined
    const installations = all<ExtensionInstallationRow>(db.prepare(`
      SELECT * FROM employee_extension_installations WHERE revision_id = ? ORDER BY ordinal
    `), id)
    return extensionRevisionRecord(row, installations)
  }

  override async createEmployeeChannelAccount(input: CreateEmployeeChannelAccountInput): Promise<EmployeeChannelAccountRecord> {
    await this.operationBoundary()
    return this.transaction((db) => {
      const employee = one<EmployeeRow>(db.prepare('SELECT * FROM employees WHERE id = ?'), input.employeeId)
      if (employee === undefined) throw new EnterpriseDirectoryError('not-found', `employee "${input.employeeId}" was not found`)
      if (employee.status !== 'active') throw new EnterpriseDirectoryError('disabled', `employee "${input.employeeId}" is disabled`)
      const owned = one<EmployeeChannelAccountRow>(db.prepare(
        'SELECT * FROM employee_channel_accounts WHERE channel_id = ? AND employee_id = ?',
      ), input.channelId, input.employeeId)
      if (owned !== undefined) throw new EnterpriseDirectoryError('conflict', `employee already has a ${input.channelId} channel account`)
      const account = one<EmployeeChannelAccountRow>(db.prepare(
        'SELECT * FROM employee_channel_accounts WHERE channel_id = ? AND channel_account_id = ?',
      ), input.channelId, input.channelAccountId)
      if (account !== undefined) throw new EnterpriseDirectoryError('conflict', 'external channel account is already bound to another employee')
      const historicalOwner = one<{ employee_id: string }>(db.prepare(
        'SELECT employee_id FROM channel_account_owners WHERE channel_id = ? AND channel_account_id = ?',
      ), input.channelId, input.channelAccountId)
      if (historicalOwner !== undefined && historicalOwner.employee_id !== input.employeeId) {
        throw new EnterpriseDirectoryError('conflict', 'external channel account is owned by another employee')
      }
      const ref = one<EmployeeChannelAccountRow>(db.prepare(
        'SELECT * FROM employee_channel_accounts WHERE credential_ref = ?',
      ), input.credentialRef)
      if (ref !== undefined) throw new EnterpriseDirectoryError('conflict', 'channel credential reference is already in use')
      const now = Date.now()
      db.prepare('INSERT INTO employee_channel_accounts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.channelId, input.employeeId, input.channelAccountId, input.credentialRef, 'pending', null, null, now, now)
      const inserted = one<EmployeeChannelAccountRow>(db.prepare(
        'SELECT * FROM employee_channel_accounts WHERE channel_id = ? AND employee_id = ?',
      ), input.channelId, input.employeeId)
      /* v8 ignore next -- the insert and read share one immediate transaction on the owned schema. */
      if (inserted === undefined) throw new EnterpriseDirectoryError('invalid-state', 'employee channel account disappeared after creation')
      return employeeChannelAccountRecord(inserted)
    })
  }

  override async activateEmployeeChannelAccount(input: ActivateEmployeeChannelAccountInput): Promise<EmployeeChannelAccountRecord> {
    await this.operationBoundary()
    return this.transaction((db) => {
      const statement = db.prepare('SELECT * FROM employee_channel_accounts WHERE channel_id = ? AND employee_id = ?')
      const current = one<EmployeeChannelAccountRow>(statement, input.channelId, input.employeeId)
      if (current === undefined) throw new EnterpriseDirectoryError('not-found', 'employee channel account was not found')
      if (current.channel_account_id !== input.channelAccountId) {
        throw new EnterpriseDirectoryError('ownership-mismatch', 'channel account disagrees with the authenticated employee binding')
      }
      if (current.state === 'active') {
        if (current.identity_provider_id !== input.subject.providerId || current.identity_subject_id !== input.subject.subjectId) {
          throw new EnterpriseDirectoryError('conflict', 'employee channel account is already verified by another provider identity')
        }
        return employeeChannelAccountRecord(current)
      }
      const historicalOwner = one<{ employee_id: string }>(db.prepare(
        'SELECT employee_id FROM channel_account_owners WHERE channel_id = ? AND channel_account_id = ?',
      ), input.channelId, input.channelAccountId)
      /* v8 ignore next -- create rejects this owner mismatch before a pending row can reach activation. */
      if (historicalOwner !== undefined && historicalOwner.employee_id !== input.employeeId) {
        /* v8 ignore next -- defensive against an out-of-band database rewrite between operations. */
        throw new EnterpriseDirectoryError('conflict', 'external channel account is owned by another employee')
      }
      const existing = one<{ employee_id: string }>(db.prepare(
        'SELECT employee_id FROM identity_bindings WHERE provider_id = ? AND subject_id = ?',
      ), input.subject.providerId, input.subject.subjectId)
      if (existing !== undefined && existing.employee_id !== input.employeeId) {
        throw new EnterpriseDirectoryError('conflict', 'external identity is already bound to another employee')
      }
      const now = Date.now()
      if (historicalOwner === undefined) {
        db.prepare('INSERT INTO channel_account_owners VALUES (?, ?, ?, ?)')
          .run(input.channelId, input.channelAccountId, input.employeeId, now)
      }
      if (existing === undefined) {
        db.prepare('INSERT INTO identity_bindings VALUES (?, ?, ?, ?)')
          .run(input.subject.providerId, input.subject.subjectId, input.employeeId, now)
      }
      db.prepare(`
        UPDATE employee_channel_accounts
        SET state = 'active', identity_provider_id = ?, identity_subject_id = ?, updated_at = ?
        WHERE channel_id = ? AND employee_id = ? AND state = 'pending'
      `).run(input.subject.providerId, input.subject.subjectId, now, input.channelId, input.employeeId)
      const updated = one<EmployeeChannelAccountRow>(statement, input.channelId, input.employeeId)
      /* v8 ignore next -- the update and read share one immediate transaction on the owned schema. */
      if (updated === undefined) throw new EnterpriseDirectoryError('invalid-state', 'employee channel account disappeared after activation')
      return employeeChannelAccountRecord(updated)
    })
  }

  override async getEmployeeChannelAccount(
    channel: ReturnType<typeof enterpriseChannelId>,
    employee: ReturnType<typeof employeeId>,
  ): Promise<EmployeeChannelAccountRecord | undefined> {
    await this.operationBoundary()
    const row = one<EmployeeChannelAccountRow>(this.database().prepare(
      'SELECT * FROM employee_channel_accounts WHERE channel_id = ? AND employee_id = ?',
    ), channel, employee)
    return row === undefined ? undefined : employeeChannelAccountRecord(row)
  }

  override async getChannelAccount(
    channel: ReturnType<typeof enterpriseChannelId>,
    account: ReturnType<typeof enterpriseChannelAccountId>,
  ): Promise<EmployeeChannelAccountRecord | undefined> {
    await this.operationBoundary()
    const row = one<EmployeeChannelAccountRow>(this.database().prepare(
      'SELECT * FROM employee_channel_accounts WHERE channel_id = ? AND channel_account_id = ?',
    ), channel, account)
    return row === undefined ? undefined : employeeChannelAccountRecord(row)
  }

  override async listEmployeeChannelAccounts(
    channel: ReturnType<typeof enterpriseChannelId>,
  ): Promise<EmployeeChannelAccountRecord[]> {
    await this.operationBoundary()
    return all<EmployeeChannelAccountRow>(this.database().prepare(`
      SELECT * FROM employee_channel_accounts
      WHERE channel_id = ?
      ORDER BY created_at, employee_id
    `), channel).map(employeeChannelAccountRecord)
  }

  override async removeEmployeeChannelAccount(
    channel: ReturnType<typeof enterpriseChannelId>,
    employee: ReturnType<typeof employeeId>,
  ): Promise<EmployeeChannelAccountRecord | undefined> {
    await this.operationBoundary()
    return this.transaction((db) => {
      const current = one<EmployeeChannelAccountRow>(db.prepare(
        'SELECT * FROM employee_channel_accounts WHERE channel_id = ? AND employee_id = ?',
      ), channel, employee)
      if (current === undefined) return undefined
      db.prepare('DELETE FROM employee_channel_accounts WHERE channel_id = ? AND employee_id = ?')
        .run(channel, employee)
      return employeeChannelAccountRecord(current)
    })
  }

  override async reserveSessionOwnership(input: ReserveSessionOwnershipInput): Promise<SessionOwnershipReservation> {
    await this.operationBoundary()
    const reservationId = randomUUID()
    const row = this.transaction((db) => {
      const source = activeAssistant(db, input.employeeAssistantId)
      const now = Date.now()
      db.prepare('INSERT INTO session_ownership VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.sessionId, reservationId, 'provisioning', source.id, source.employee_id, input.channelId, source.workspace, source.agent_preset, source.model_policy_id, source.extension_revision_id, now, null)
      const inserted = one<OwnershipRow>(db.prepare('SELECT * FROM session_ownership WHERE session_id = ?'), input.sessionId)
      /* v8 ignore next -- the insert and select share one immediate transaction on the owned schema. */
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

  override async reserveChannelConversation(input: ReserveChannelConversationInput): Promise<ChannelConversationResolution> {
    await this.operationBoundary()
    const reservationId = randomUUID()
    const result = this.transaction((db) => {
      const existing = one<ChannelConversationRow>(db.prepare(`
        SELECT * FROM channel_conversation_bindings
        WHERE channel_id = ? AND channel_account_id = ? AND channel_conversation_id = ?
      `), input.channelId, input.channelAccountId, input.channelConversationId)
      if (existing !== undefined) {
        if (existing.state !== 'active' || existing.activated_at === null) {
          throw new EnterpriseDirectoryError('conflict', 'channel conversation is already being provisioned')
        }
        const binding = channelConversationRecord(existing)
        const requested = one<AssistantRow>(db.prepare('SELECT * FROM employee_assistants WHERE id = ?'), input.employeeAssistantId)
        if (requested === undefined) throw new EnterpriseDirectoryError('not-found', `employee assistant "${input.employeeAssistantId}" was not found`)
        if (binding.employeeId !== requested.employee_id || binding.employeeAssistantId !== input.employeeAssistantId) {
          throw new EnterpriseDirectoryError('ownership-mismatch', 'channel conversation is bound to another employee assistant')
        }
        return { kind: 'existing' as const, binding }
      }

      const source = activeAssistant(db, input.employeeAssistantId)
      const now = Date.now()
      db.prepare('INSERT INTO session_ownership VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.sessionId, reservationId, 'provisioning', source.id, source.employee_id, input.channelId, source.workspace, source.agent_preset, source.model_policy_id, source.extension_revision_id, now, null)
      db.prepare('INSERT INTO channel_conversation_bindings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.channelId, input.channelAccountId, input.channelConversationId, reservationId, 'provisioning', source.id, source.employee_id, input.sessionId, now, null)
      const ownership = one<OwnershipRow>(db.prepare('SELECT * FROM session_ownership WHERE session_id = ?'), input.sessionId)
      const binding = one<ChannelConversationRow>(db.prepare(`
        SELECT * FROM channel_conversation_bindings
        WHERE channel_id = ? AND channel_account_id = ? AND channel_conversation_id = ?
      `), input.channelId, input.channelAccountId, input.channelConversationId)
      /* v8 ignore next 3 -- both rows were inserted in this immediate transaction and the owned schema has no delete triggers. */
      if (ownership === undefined || binding === undefined) {
        throw new EnterpriseDirectoryError('invalid-state', 'channel conversation reservation disappeared after insertion')
      }
      return { kind: 'reserved' as const, ownership, binding }
    })
    if (result.kind === 'existing') return result

    let rolledBack = false
    const ownership = pendingOwnership(result.ownership)
    const binding = Object.freeze({
      channelId: enterpriseChannelId(result.binding.channel_id),
      channelAccountId: enterpriseChannelAccountId(result.binding.channel_account_id),
      channelConversationId: enterpriseChannelConversationId(result.binding.channel_conversation_id),
      employeeAssistantId: employeeAssistantId(result.binding.employee_assistant_id),
      employeeId: employeeId(result.binding.employee_id),
      sessionId: SessionId(result.binding.session_id),
      createdAt: result.binding.created_at,
    })
    return Object.freeze({
      kind: 'reserved' as const,
      binding,
      ownership,
      commit: () => {
        if (rolledBack) throw new EnterpriseDirectoryError('invalid-state', `channel conversation reservation "${input.sessionId}" was already rolled back`)
        this.transaction((db) => {
          const activatedAt = Date.now()
          const ownershipUpdate = db.prepare("UPDATE session_ownership SET state = 'active', activated_at = ? WHERE session_id = ? AND reservation_id = ? AND state = 'provisioning'")
            .run(activatedAt, input.sessionId, reservationId)
          const bindingUpdate = db.prepare("UPDATE channel_conversation_bindings SET state = 'active', activated_at = ? WHERE session_id = ? AND reservation_id = ? AND state = 'provisioning'")
            .run(activatedAt, input.sessionId, reservationId)
          if (ownershipUpdate.changes !== 1 || bindingUpdate.changes !== 1) {
            throw new EnterpriseDirectoryError('invalid-state', `channel conversation reservation "${input.sessionId}" is no longer pending`)
          }
        })
      },
      rollback: () => {
        if (rolledBack) return
        rolledBack = true
        this.transaction((db) => {
          db.prepare('DELETE FROM channel_conversation_bindings WHERE session_id = ? AND reservation_id = ?')
            .run(input.sessionId, reservationId)
          db.prepare('DELETE FROM session_ownership WHERE session_id = ? AND reservation_id = ?')
            .run(input.sessionId, reservationId)
        })
      },
    })
  }

  override async acceptInboundReceipt(input: AcceptInboundReceiptInput): Promise<AcceptInboundReceiptResult> {
    await this.operationBoundary()
    return this.transaction((db) => {
      const statement = db.prepare(`
        SELECT * FROM inbound_receipts
        WHERE channel_id = ? AND channel_account_id = ? AND inbound_message_id = ?
      `)
      const existing = one<InboundReceiptRow>(statement, input.channelId, input.channelAccountId, input.inboundMessageId)
      if (existing !== undefined) {
        if (existing.sender_subject_id !== input.senderSubjectId || existing.prompt_text !== input.promptText) {
          throw new EnterpriseDirectoryError('conflict', 'inbound message identity was replayed with different sender or text')
        }
        return Object.freeze({ created: false, receipt: inboundReceiptRecord(existing) })
      }
      const now = Date.now()
      db.prepare('INSERT INTO inbound_receipts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.channelId, input.channelAccountId, input.inboundMessageId, input.senderSubjectId, input.promptText, 'accepted', null, null, null, null, null, now, now)
      const inserted = one<InboundReceiptRow>(statement, input.channelId, input.channelAccountId, input.inboundMessageId)
      /* v8 ignore next -- the insert and select share one immediate transaction on the owned schema. */
      if (inserted === undefined) throw new EnterpriseDirectoryError('invalid-state', 'inbound receipt disappeared after admission')
      return Object.freeze({ created: true, receipt: inboundReceiptRecord(inserted) })
    })
  }

  private receiptRow(db: DatabaseSync, key: InboundReceiptKey): InboundReceiptRow {
    const row = one<InboundReceiptRow>(db.prepare(`
      SELECT * FROM inbound_receipts
      WHERE channel_id = ? AND channel_account_id = ? AND inbound_message_id = ?
    `), key.channelId, key.channelAccountId, key.inboundMessageId)
    if (row === undefined) throw new EnterpriseDirectoryError('not-found', `inbound receipt "${key.inboundMessageId}" was not found`)
    return row
  }

  override async routeInboundReceipt(input: RouteInboundReceiptInput): Promise<InboundReceiptRecord> {
    await this.operationBoundary()
    return this.transaction((db) => {
      const current = this.receiptRow(db, input)
      if (current.state === 'processing' || current.state === 'completed' || current.state === 'replied') {
        if (current.employee_id !== input.employeeId || current.session_id !== input.sessionId
          || current.user_message_id !== input.userMessageId) {
          throw new EnterpriseDirectoryError('conflict', 'inbound receipt is already routed to different identities')
        }
        return inboundReceiptRecord(current)
      }
      if (current.state !== 'accepted') throw new EnterpriseDirectoryError('invalid-state', `inbound receipt "${input.inboundMessageId}" cannot be routed from ${current.state}`)
      db.prepare(`
        UPDATE inbound_receipts
        SET state = 'processing', employee_id = ?, session_id = ?, user_message_id = ?, updated_at = ?
        WHERE channel_id = ? AND channel_account_id = ? AND inbound_message_id = ? AND state = 'accepted'
      `).run(input.employeeId, input.sessionId, input.userMessageId, Date.now(), input.channelId, input.channelAccountId, input.inboundMessageId)
      return inboundReceiptRecord(this.receiptRow(db, input))
    })
  }

  override async completeInboundReceipt(input: CompleteInboundReceiptInput): Promise<InboundReceiptRecord> {
    await this.operationBoundary()
    return this.transaction((db) => {
      const current = this.receiptRow(db, input)
      if (current.state === 'completed' || current.state === 'replied') {
        if (current.reply_text !== input.replyText || current.failure_code !== null) {
          throw new EnterpriseDirectoryError('conflict', 'inbound receipt already has a different terminal reply')
        }
        return inboundReceiptRecord(current)
      }
      if (current.state !== 'processing') throw new EnterpriseDirectoryError('invalid-state', `inbound receipt "${input.inboundMessageId}" cannot complete from ${current.state}`)
      db.prepare(`
        UPDATE inbound_receipts SET state = 'completed', reply_text = ?, updated_at = ?
        WHERE channel_id = ? AND channel_account_id = ? AND inbound_message_id = ? AND state = 'processing'
      `).run(input.replyText, Date.now(), input.channelId, input.channelAccountId, input.inboundMessageId)
      return inboundReceiptRecord(this.receiptRow(db, input))
    })
  }

  override async failInboundReceipt(input: FailInboundReceiptInput): Promise<InboundReceiptRecord> {
    await this.operationBoundary()
    return this.transaction((db) => {
      const current = this.receiptRow(db, input)
      if (current.state === 'failed' || current.state === 'replied') {
        if (current.reply_text !== input.replyText || current.failure_code !== input.failureCode) {
          throw new EnterpriseDirectoryError('conflict', 'inbound receipt already has a different terminal failure')
        }
        return inboundReceiptRecord(current)
      }
      if (current.state !== 'accepted' && current.state !== 'processing') {
        throw new EnterpriseDirectoryError('invalid-state', `inbound receipt "${input.inboundMessageId}" cannot fail from ${current.state}`)
      }
      db.prepare(`
        UPDATE inbound_receipts SET state = 'failed', reply_text = ?, failure_code = ?, updated_at = ?
        WHERE channel_id = ? AND channel_account_id = ? AND inbound_message_id = ? AND state IN ('accepted', 'processing')
      `).run(input.replyText, input.failureCode, Date.now(), input.channelId, input.channelAccountId, input.inboundMessageId)
      return inboundReceiptRecord(this.receiptRow(db, input))
    })
  }

  override async markInboundReceiptReplied(key: InboundReceiptKey): Promise<InboundReceiptRecord> {
    await this.operationBoundary()
    return this.transaction((db) => {
      const current = this.receiptRow(db, key)
      if (current.state === 'replied') return inboundReceiptRecord(current)
      if (current.state !== 'completed' && current.state !== 'failed') {
        throw new EnterpriseDirectoryError('invalid-state', `inbound receipt "${key.inboundMessageId}" cannot be marked replied from ${current.state}`)
      }
      db.prepare(`
        UPDATE inbound_receipts SET state = 'replied', updated_at = ?
        WHERE channel_id = ? AND channel_account_id = ? AND inbound_message_id = ? AND state IN ('completed', 'failed')
      `).run(Date.now(), key.channelId, key.channelAccountId, key.inboundMessageId)
      return inboundReceiptRecord(this.receiptRow(db, key))
    })
  }

  override async getInboundReceipt(key: InboundReceiptKey): Promise<InboundReceiptRecord | undefined> {
    await this.operationBoundary()
    const row = one<InboundReceiptRow>(this.database().prepare(`
      SELECT * FROM inbound_receipts
      WHERE channel_id = ? AND channel_account_id = ? AND inbound_message_id = ?
    `), key.channelId, key.channelAccountId, key.inboundMessageId)
    return row === undefined ? undefined : inboundReceiptRecord(row)
  }

  /**
   * List every durable receipt that still requires processing or delivery.
   * @param channel - exact channel adapter id.
   * @param account - exact provider account id.
   * @returns receipts ordered by admission time and provider message id.
   */
  override async listPendingInboundReceipts(
    channel: ReturnType<typeof enterpriseChannelId>,
    account: ReturnType<typeof enterpriseChannelAccountId>,
  ): Promise<InboundReceiptRecord[]> {
    await this.operationBoundary()
    return all<InboundReceiptRow>(this.database().prepare(`
      SELECT * FROM inbound_receipts
      WHERE channel_id = ? AND channel_account_id = ? AND state != 'replied'
      ORDER BY created_at, inbound_message_id
    `), channel, account).map(inboundReceiptRecord)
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
