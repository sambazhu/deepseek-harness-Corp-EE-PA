# 企业控制平面

[English](corporate.md) | 中文

企业控制平面把员工授权和企业组合信息保留在 Harness Session 格式与 Agent loop 之外。可信 Web 和企微适配器把已认证的外部 subject 解析为内部 `employeeId`，随后调用 `ctx.enterpriseConversations`；适配器不直接驱动 Agent 或 Session 持久化。

源码：[`packages/corp`](../../packages/corp)

## 身份

`EmployeeId`、`AssistantProfileId` 和 `EmployeeAssistantId` 是以 UUID 为底层值的不透明标识。`EnterpriseChannelId` 和 `ModelPolicyId` 是经过校验的部署内符号标识。`EnterpriseIdentitySubject` 包含可信适配器提供的精确已配置 provider 与 subject 二元组；OIDC provider id 标识其已配置 issuer。目录解析返回不可变的 `EnterprisePrincipal`，其中的角色由目录负责。展示元数据不授予权限。

## 目录记录

| 记录 | 用途 |
|---|---|
| `EmployeeRecord` | 内部员工生命周期与角色。 |
| `AssistantProfileRecord` | 管理员维护的 preset 与模型策略选择。 |
| `EmployeeAssistantRecord` | 员工分配记录，包含规范工作区和可选扩展修订。 |
| `SessionOwnershipRecord` | 单个 Session 的权威员工、渠道、工作区、preset、模型策略和扩展快照。 |

SQLite provider 将每个工作区派生为 `<tenantRoot>/<employeeId>/workspace`。目录在预留 Session 前拒绝已停用的员工、配置和分配记录。

## 所有权发布与恢复

会话创建在未发布 Agent setup 前预留一条 `provisioning` 所有权记录。setup 挂载记录的 preset，其同步发布提交把该精确预留改为 `active`。setup 或发布失败会删除该预留。启动时删除没有持久 Session 的待提交预留；如果待提交预留已经存在 Session，则启动失败并要求运维协调，不猜测所有权状态。

## 授权会话

每个创建、恢复、提示、取消和列举操作都接收 `EnterprisePrincipal`，并在读取或驱动 Session 前检查有效所有权。恢复还要求持久 Session header 的工作区和 preset 与所有权快照一致。Web 与企微使用不同渠道 id，因此两端会话保持分离，同时共享同一员工助理分配。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — this section is byte-identical in both language sides of the page. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxenterpriseconversations--enterpriseconversationservice"></a>

### `ctx.enterpriseConversations` — `EnterpriseConversationService`

The sole corporate Consumer of Agent creation, resume, prompt, cancellation, and employee Session listing. Every public operation accepts a principal produced by trusted identity resolution and rechecks durable ownership.

```ts cordis-catalog
/**
 * Create and publish a new employee Session after reserving its ownership.
 * @param principal - authenticated active employee.
 * @param input - assigned assistant and source channel.
 * @returns the new Session identity and committed ownership.
 */
async create(principal: EnterprisePrincipal, input: CreateEnterpriseConversationInput): Promise<EnterpriseConversation>

/**
 * Resume an employee-owned Session when cold, or return its live identity.
 * @param principal - authenticated active employee.
 * @param id - owned Session identity.
 * @returns the Session identity and ownership snapshot.
 */
async resume(principal: EnterprisePrincipal, id: SessionId): Promise<EnterpriseConversation>

/**
 * Queue one ordinary employee message on an authorized Session.
 * @param principal - authenticated active employee.
 * @param id - owned Session identity.
 * @param text - non-empty user text from the channel adapter.
 * @returns the accepted message identity.
 */
async prompt(principal: EnterprisePrincipal, id: SessionId, text: string): Promise<EnterprisePromptAcceptance>

/**
 * Cancel the active turn of an authorized live Session without resuming a cold one.
 * @param principal - authenticated active employee.
 * @param id - owned Session identity.
 * @returns whether a live Agent was present.
 */
async cancel(principal: EnterprisePrincipal, id: SessionId): Promise<boolean>

/**
 * List only the authenticated employee's Sessions.
 * @param principal - authenticated active employee.
 * @returns ownership records newest first.
 */
list(principal: EnterprisePrincipal): Promise<SessionOwnershipRecord[]>
```

Types: [SessionId](core.md)

Source: [`packages/corp/enterprise-conversation/src/index.ts:55`](../../packages/corp/enterprise-conversation/src/index.ts)

<a id="ctxenterprisedirectory--enterprisedirectory-abstract-seam"></a>

### `ctx.enterpriseDirectory` — `EnterpriseDirectory` (abstract seam)

Corporate directory and Session-ownership Service Definition. Administrative Consumers govern mutation authority; trusted channel Consumers use only principal resolution and ownership operations.

```ts cordis-catalog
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
```

Types: [SessionId](core.md)

Source: [`packages/corp/enterprise-directory/src/index.ts:202`](../../packages/corp/enterprise-directory/src/index.ts)
<!-- END GENERATED cordis-surface -->
