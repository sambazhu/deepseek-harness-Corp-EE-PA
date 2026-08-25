# 企业控制平面

[English](corporate.md) | 中文

企业控制平面把员工认证、授权和企业组合信息保留在 Harness Session 格式与 Agent loop 之外。可信 Web 和企微适配器把已认证的外部 subject 解析为内部 `employeeId`，随后调用 `ctx.enterpriseConversations`；适配器不直接驱动 Agent 或 Session 持久化。

源码：[`packages/corp`](../../packages/corp)

## 身份

`EmployeeId`、`AssistantProfileId` 和 `EmployeeAssistantId` 是以 UUID 为底层值的不透明标识。`EnterpriseChannelId` 和 `ModelPolicyId` 是经过校验的部署内符号标识。渠道账号、会话、入站消息和部门 id 是有长度上限的不透明值，永远不会成为内部员工 id。`EnterpriseIdentitySubject` 包含可信适配器提供的精确已配置 provider 与 subject 二元组。UMS provider 使用登录响应中永久稳定的 `data.id` 作为 subject；企微适配器使用 bot 作用域的 JSON 二元组 `[botId, userid]`。账号、员工姓名、邮箱和部门路径都不授予权限。目录解析返回不可变的 `EnterprisePrincipal`，其中的角色由目录负责。

## Web 认证

`ctx.enterpriseAuth` 将企业认证与 Web 载体分离。UMS provider 实现文档规定的 password grant、人员查询、部门树查询和退出调用，通过 `ctx.credentials` 解析客户端密钥，保留上游错误码和错误消息，且不把 UMS access token 发送给目录或浏览器。部署通过配置选择网关派生端点，或完整的直连节点认证与资料端点对。人员记录的稳定 `id` 必须精确等于登录响应 `data.id`；账号文本只用于缩小查询范围。

`ctx.enterpriseWebSessions` 管理进程内不透明浏览器 Session，并在产品路由运行前守卫 HTTP 与 upgrade 分发。启用自动建档时，首次 UMS 登录会原子创建内部员工及身份绑定；以后使用同一 UMS id 登录均解析为同一个 `employeeId`。UMS 资料查询成功后，只有在验证精确 subject 绑定后才替换该员工的非权威目录快照；资料查询失败不会阻断认证，也不会清空上次成功快照。每次受守卫请求都会重新检查目录 principal 仍处于 active 状态；认证状态端点把不存在、过期或已撤销的登录报告为 HTTP 401。

`ctx.enterpriseWebWorkbench` 把原 Web 主界面保留为员工工作台，并为 HTTP、Typert interceptor 和 WebSocket 连接解析同一个经过认证的员工 API 视图。该视图只列出归属当前 `employeeId` 的 Session、搜索结果、工作区、附件、导出和事件；Host 文件、设置、凭据、模型配置和未明确开放的远程扩展 API 对员工不可用。

企业 `settings.yaml` 禁止包含 `ui-onboarding` section，因为当前构建不注册该 Host 设置 namespace；启动前必须删除该 section。欢迎声明确认状态以 `dsh.ui-onboarding.welcomeNoticeVersion` 保存在浏览器本地；浏览器存储不可用时，确认状态仅保留到当前页面生命周期结束，员工仍不会获得设置写入权限。

Web 新会话通过 `ctx.enterpriseConversations` 创建并记录 `channelId=web`，因此复用企业 profile、模型策略、workspace 和恢复检查。会话列表同时投影该员工的 Web 与企微 Session。企微 Session 在 Web 中可以读取历史，但输入、取消、重命名、分叉、归档和交互应答会被服务端拒绝；客户端的只读标记只负责呈现，不能替代服务端授权。

`dsh-enterprise-web-shell` 在原 Web frame 顶部显示目录中的员工姓名以及可用的一级、二级部门，并链接 MCP/Skills 市场、企微机器人绑定页和退出操作。浏览器获得展示姓名和部门路径，但不会获得员工邮箱、UMS token 或 provider 凭据。完整的根到叶部门路径保留在目录中，供后续管理视图使用。

## 目录记录

| 记录 | 用途 |
|---|---|
| `EmployeeRecord` | 内部员工生命周期与角色。 |
| `EmployeeProfileRecord` | 由已认证 provider 提供的最近一次成功员工资料与根到叶部门快照，不参与授权。 |
| `AssistantProfileRecord` | 管理员维护的 preset 与模型策略选择。 |
| `EmployeeAssistantRecord` | 员工分配记录，包含规范工作区和可选扩展修订。 |
| `EmployeeExtensionRevisionRecord` | 助理分配所选择的完整不可变 MCP 与 Skill 安装快照。 |
| `EmployeeChannelAccountRecord` | 每名员工在每个渠道的唯一外部账号，包含凭据引用和 provider 验证状态。 |
| `SessionOwnershipRecord` | 单个 Session 的权威员工、渠道、工作区、preset、模型策略和扩展快照。 |
| `ChannelConversationBindingRecord` | 从一个渠道账号/会话到员工归属 Session 的原子映射。 |
| `InboundReceiptRecord` | 持久化 provider 消息准入、精确 Harness 输入标识、终态回复和投递状态。 |

SQLite provider 会在发布助理分配前创建 `<tenantRoot>/<employeeId>/workspace`，规范私有目录权限，并拒绝路径中出现符号链接或非目录。重复执行分配会重建缺失的规范 workspace。目录在预留 Session 前拒绝已停用的员工、配置和分配记录。

## 所有权发布与恢复

会话创建在未发布 Agent setup 前预留一条 `provisioning` 所有权记录。setup 挂载记录的扩展 revision 与 preset，其同步发布提交把该精确预留改为 `active`。setup 或发布失败会删除该预留。启动时删除没有持久 Session 的待提交预留；如果待提交预留已经存在 Session，则启动失败并要求运维协调，不猜测所有权状态。

## 员工扩展市场

`ctx.employeeExtensionMarket` 只读取部署配置的本地 MCP 与 Skill 清单。安装请求携带认证员工的助理、类别和市场条目 ID；服务器重新读取条目，并通过与助理分配当前 revision 的 compare-and-swap 发布完整不可变 revision。`/corp/extensions` 页面只呈现展示元数据和兼容性，绝不返回 MCP 端点、请求头、凭据值、Skill 正文、命令或路径。

新 Session 所有权会快照助理选择的 revision。Agent setup 把该 revision scope 放在 Agent 与常驻 preset 之间；纯正文 Skill 与被接受的 Streamable HTTP MCP 工具只能经该链可见。变更前创建的 Web 与企微 Session 在冷恢复后继续使用记录的 revision。同一 revision 的存活 Agent 共享注册，最后一个 Agent 释放时关闭该层及其 MCP 连接。

第一版运行时接受 active、无认证的 `http` MCP 记录，以及 active、不超过 1 MiB 且不含附件或脚本的纯正文 Skill。其他记录仍显示兼容性原因，但不能安装。详细的持久语义与来源限制决策见[员工扩展市场使用 Session 固定的不可变 revision](../../.agents/notes/implemented/feature/2026-08-25-employee-extension-market.md)。

## 授权会话

每个创建、恢复、提示、取消和列举操作都接收 `EnterprisePrincipal`，并在读取或驱动 Session 前检查有效所有权。恢复还要求持久 Session header 的工作区和 preset 与所有权快照一致。Web 与企微使用不同渠道 id，因此两端会话保持分离，同时共享同一员工助理分配。渠道绑定与其 Session 所有权在一个 SQLite 事务中发布；未发布 Agent 不会留下任何一半处于 active 状态。

## 管理员模型策略

`ctx.enterpriseModelPolicies` 把助理 profile 中记录的 `ModelPolicyId` 解析为管理员配置的 provider、model 和可选 reasoning effort。`ctx.enterpriseConversations` 在创建 Agent 和冷恢复前应用该选择。员工 settings 和渠道入口不能替换路由；未知策略会在 Agent 或 Session 发布前失败。

## 企微私聊渠道

`ctx.enterpriseWecomChannels` 为目录中每个员工账号运行一个官方 AI Bot WebSocket 客户端。每名员工最多拥有一个企微机器人。部署为渠道选择一个管理员拥有的助理 profile，已登录员工则在 `/corp/wecom` 登记 Bot ID 和 secret。账号先保持 `pending`，直到员工在企业微信中私聊该机器人并发送页面显示的一次性 `绑定 <code>` 命令。这项 provider 侧证明才会把 `[botId, userid]` 绑定到 UMS 认证得到的同一 `employeeId`，任意首位消息发送者不能认领机器人。

Secret 通过 `ctx.credentials` 存放在账号专属引用后面，不会返回浏览器。验证成功后，bot id 在解除绑定后仍保留首位员工所有者，防止把旧外部会话转移给其他员工；删除 pending 账号不会产生永久占用。一名员工连接失败不会影响其他机器人。未知、不匹配或已停用的员工不会产生 Agent。群聊和非文本帧会在目录会话查询前收到固定渠道错误。

适配器在路由前把 `(botId, msgid)` 写为持久回执。随后解析员工分配，选择 bot/用户渠道 Session，预留一个稳定的 Harness `MessageId`，并等待由该精确输入选定的完整日志轮次。同一 bot/用户二元组的消息按 FIFO 执行。重复的运行中或已完成帧观察原任务并重放其最终回复，不新增模型轮次。

accepted、processing、completed 和 failed 回执会在重连或进程重启后恢复。已提交的回执回复是传输重试的权威值。投递为至少一次，因为进程可能在企微接受回复后、SQLite 提交 `replied` 状态前停止。首个渠道只支持私聊文本，并为每个 bot/用户二元组保留一个当前 Session。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — this section is byte-identical in both language sides of the page. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxemployeeextensionmarket--employeeextensionmarket"></a>

### `ctx.employeeExtensionMarket` — `EmployeeExtensionMarket`

Approved catalog reader and employee-owned immutable revision publisher.

```ts cordis-catalog
/**
 * List employee-visible records from one approved catalog collection.
 * @param kind - MCP or Skill collection.
 * @returns catalog metadata with explicit runtime compatibility.
 */
async listCatalog(kind: EnterpriseExtensionKind): Promise<EnterpriseExtensionCatalogRecord[]>

/**
 * Install or upgrade one approved record for future Sessions. The browser
 * supplies no URL, command, transport, body, or runtime argument.
 * @param principal - authenticated active employee.
 * @param input - owned assignment and catalog identity.
 * @returns newly published immutable revision.
 */
async install(principal: EnterprisePrincipal, input: InstallEmployeeExtensionInput): Promise<EmployeeExtensionRevisionRecord>

/**
 * Remove one owned installation from future Sessions while retaining every
 * earlier immutable revision for existing Session recovery.
 * @param principal - authenticated active employee.
 * @param input - owned assignment and installation identity.
 * @returns newly published immutable revision.
 */
async remove(principal: EnterprisePrincipal, input: RemoveEmployeeExtensionInput): Promise<EmployeeExtensionRevisionRecord>

/**
 * Read the authenticated employee's current installed snapshot.
 * @param principal - authenticated active employee.
 * @param assistantId - employee-owned assistant assignment.
 * @returns current installation list, or an empty list before the first revision.
 */
async listInstalled(principal: EnterprisePrincipal, assistantId: EmployeeAssistantId): Promise<readonly EmployeeExtensionInstallation[]>

/**
 * Compose the ownership-recorded revision between one unpublished Agent and
 * its preset. The standing revision scope is shared by every live Session on
 * that exact immutable snapshot.
 * @param agentCtx - unpublished Agent scope from the factory setup callback.
 * @param revisionId - immutable revision recorded in Session ownership.
 * @param agentPreset - ownership-recorded preset id.
 * @returns after every Skill registration and MCP initial connection is ready.
 */
async mountRevision(agentCtx: Context, revisionId: EmployeeExtensionRevisionId, agentPreset: string): Promise<void>
```

Source: [`packages/corp/employee-extension-market/src/index.ts:349`](../../packages/corp/employee-extension-market/src/index.ts)

<a id="ctxemployeeextensionmarketweb--enterpriseextensionmarketweb"></a>

### `ctx.employeeExtensionMarketWeb` — `EnterpriseExtensionMarketWeb`

Server-rendered employee self-service Consumer for the approved extension market.

Source: [`packages/corp/enterprise-extension-market-web/src/index.ts:73`](../../packages/corp/enterprise-extension-market-web/src/index.ts)

<a id="ctxenterpriseauth--enterpriseauthenticationprovider-abstract-seam"></a>

### `ctx.enterpriseAuth` — `EnterpriseAuthenticationProvider` (abstract seam)

Corporate authentication Service Definition consumed by trusted channels.

```ts cordis-catalog
/**
 * Authenticate one provider account with a password.
 * @param credentials - operation-local username and password.
 * @returns a provider grant whose provider credentials and access token remain internal.
 */
abstract authenticatePassword(credentials: EnterprisePasswordCredentials): Promise<EnterpriseAuthenticationGrant>
```

Source: [`packages/corp/enterprise-auth/src/index.ts:67`](../../packages/corp/enterprise-auth/src/index.ts)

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
 * Resolve or create one channel-local conversation under the authenticated
 * employee's assignment for the account-selected profile.
 * @param principal - authenticated active employee.
 * @param input - profile and exact external conversation identities.
 * @returns the active Session and ownership snapshot.
 */
resolveChannelConversation( principal: EnterprisePrincipal, input: ResolveEnterpriseChannelConversationInput, ): Promise<EnterpriseConversation>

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
 * Admit or recover one exact identified follow-up and wait for its whole
 * durable turn to close. Repeated calls share one live operation and never
 * append a second user message for the same pending or committed identity.
 * @param principal - authenticated active employee.
 * @param id - owned Session identity.
 * @param input - exact user-message identity, text, and optional cancellation.
 * @returns the selected turn's durable closing reason and final assistant text.
 */
runTurn(principal: EnterprisePrincipal, id: SessionId, input: RunEnterpriseTurnInput): Promise<EnterpriseTurnResult>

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

Source: [`packages/corp/enterprise-conversation/src/index.ts:147`](../../packages/corp/enterprise-conversation/src/index.ts)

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
abstract getChannelAccount( channel: EnterpriseChannelId, account: EnterpriseChannelAccountId, ): Promise<EmployeeChannelAccountRecord | undefined>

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
abstract removeEmployeeChannelAccount( channel: EnterpriseChannelId, employee: EmployeeId, ): Promise<EmployeeChannelAccountRecord | undefined>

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
abstract listPendingInboundReceipts( channelId: EnterpriseChannelId, accountId: EnterpriseChannelAccountId, ): Promise<InboundReceiptRecord[]>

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

Source: [`packages/corp/enterprise-directory/src/index.ts:510`](../../packages/corp/enterprise-directory/src/index.ts)

<a id="ctxenterprisemodelpolicies--enterprisemodelpolicies"></a>

### `ctx.enterpriseModelPolicies` — `EnterpriseModelPolicies`

Static administrator policy provider consumed by corporate conversation entry points.

```ts cordis-catalog
/**
 * Resolve one profile-selected policy to a detached Agent model selection.
 * Policy ids are immutable deployment identities: change routing by creating
 * a new id and assigning it to future assistant profiles.
 * @param id - model policy snapshotted in corporate Session ownership.
 * @returns detached provider, model, and optional reasoning selection.
 */
resolve(id: ModelPolicyId): ModelSelection
```

Types: [ModelSelection](core.md)

Source: [`packages/corp/enterprise-model-policy/src/index.ts:51`](../../packages/corp/enterprise-model-policy/src/index.ts)

<a id="ctxenterprisewebsessions--enterprisewebsessionservice"></a>

### `ctx.enterpriseWebSessions` — `EnterpriseWebSessionService`

In-memory Web login sessions backed by UMS grants and directory principals.

```ts cordis-catalog
/**
 * Resolve a browser cookie to a currently active directory principal.
 * @param cookieHeader - raw Cookie header from the request.
 * @returns the active principal, or `undefined` for an absent or expired login.
 * @throws {@link EnterpriseDirectoryError} when the bound employee is disabled.
 */
async resolve(cookieHeader: string | undefined): Promise<EnterprisePrincipal | undefined>

/**
 * Resolve one browser login and its persisted employee profile.
 * @param cookieHeader - raw Cookie header from the request.
 * @returns the active principal and persisted profile, or `undefined` when unauthenticated.
 */
async describe(cookieHeader: string | undefined): Promise<EnterpriseWebSessionDescription | undefined>
```

Source: [`packages/corp/enterprise-web-auth/src/index.ts:127`](../../packages/corp/enterprise-web-auth/src/index.ts)

<a id="ctxenterprisewebworkbench--enterprisewebworkbenchservice"></a>

### `ctx.enterpriseWebWorkbench` — `EnterpriseWebWorkbenchService`

Installs employee identity, ownership, and administrator-policy checks on the standard browser API.

Source: [`packages/corp/enterprise-web-workbench/src/index.ts:85`](../../packages/corp/enterprise-web-workbench/src/index.ts)

<a id="ctxenterprisewecomchannels--enterprisewecomchannels"></a>

### `ctx.enterpriseWecomChannels` — `EnterpriseWecomChannels`

Employee-owned WeCom private-chat runtime over durable corporate routing.

```ts cordis-catalog
/**
 * Return credential-free status for every employee-owned bot.
 * @returns immutable status snapshots in durable account order.
 */
listStatuses(): readonly WecomBotStatus[]

/**
 * Read the authenticated employee's bot and current verification challenge.
 * @param principal - active employee resolved from a trusted Web session.
 * @returns employee-only binding state without credential values.
 */
async bindingView(principal: EnterprisePrincipal): Promise<EmployeeWecomBindingView>

/**
 * Register one personal bot for the authenticated employee and start its connection.
 * @param principal - active employee resolved from a trusted Web session.
 * @param input - provider bot id and operation-local secret.
 * @returns pending binding with a short-lived provider-side verification code.
 */
bind( principal: EnterprisePrincipal, input: BindEmployeeWecomBotInput, ): Promise<EmployeeWecomBindingView>

/**
 * Mint a replacement verification code for the employee's pending bot.
 * @param principal - active employee resolved from a trusted Web session.
 * @returns refreshed employee-only binding state.
 */
regenerateVerificationCode( principal: EnterprisePrincipal, ): Promise<EmployeeWecomBindingView>

/**
 * Retry the authenticated employee's current bot connection.
 * @param principal - active employee resolved from a trusted Web session.
 * @returns current credential-free status after the attempt.
 */
retry( principal: EnterprisePrincipal, ): Promise<EmployeeWecomBindingView>

/**
 * Stop and remove the authenticated employee's bot and stored secret.
 * @param principal - active employee resolved from a trusted Web session.
 */
unbind( principal: EnterprisePrincipal, ): Promise<void>
```

Source: [`packages/corp/channel-wecom/src/index.ts:249`](../../packages/corp/channel-wecom/src/index.ts)

<a id="ctxenterprisewecomweb--enterprisewecomweb"></a>

### `ctx.enterpriseWecomWeb` — `EnterpriseWecomWeb`

Server-rendered employee self-service Web Consumer for the WeCom channel.

Source: [`packages/corp/enterprise-wecom-web/src/index.ts:50`](../../packages/corp/enterprise-wecom-web/src/index.ts)
<!-- END GENERATED cordis-surface -->
