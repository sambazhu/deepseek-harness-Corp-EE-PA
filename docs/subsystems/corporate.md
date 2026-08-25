# Corporate Control Plane

English | [中文](corporate.zh.md)

The corporate control plane keeps employee authentication, authorization, and enterprise composition outside the Harness Session format and Agent loop. Trusted Web and WeCom adapters resolve authenticated external subjects to an internal `employeeId`, then invoke `ctx.enterpriseConversations`; they do not drive Agents or Session persistence directly.

Source: [`packages/corp`](../../packages/corp)

## Identity

`EmployeeId`, `AssistantProfileId`, and `EmployeeAssistantId` are opaque UUID-backed identifiers. `EnterpriseChannelId` and `ModelPolicyId` are validated deployment-local symbolic identifiers. Channel account, conversation, inbound-message, and department ids are bounded opaque values that never become internal employee ids. `EnterpriseIdentitySubject` contains the exact configured provider and subject tuple supplied by a trusted adapter. The UMS provider uses the stable login response `data.id` as its subject; the WeCom adapter uses the bot-scoped JSON tuple `[botId, userid]`. Account names, employee labels, email, and department paths never grant authority. Directory resolution returns an immutable `EnterprisePrincipal` with directory-owned roles.

## Web authentication

`ctx.enterpriseAuth` separates enterprise authentication from the Web carrier. The UMS provider implements the documented password grant, personnel query, department-tree query, and logout calls, resolves its client secret through `ctx.credentials`, preserves provider error codes and messages, and never sends the UMS access token to the directory or browser. A deployment selects gateway-derived endpoints or complete direct-node authentication and profile endpoint pairs through configuration. Personnel selection requires its stable `id` to equal the authenticated login `data.id`; account text is only a query filter.

`ctx.enterpriseWebSessions` owns process-local opaque browser sessions and guards HTTP and upgrade dispatch before product routes run. A first successful UMS login atomically provisions the internal employee and identity binding when enabled; subsequent logins with the same UMS id resolve the same `employeeId`. A successful UMS profile query replaces that employee's non-authoritative directory snapshot only after the exact subject binding is verified. A profile-query failure does not block authentication or erase the last successful snapshot. Every guarded request rechecks that the directory principal remains active, and the authentication-status endpoint reports an absent, expired, or revoked login as HTTP 401.

`ctx.enterpriseWebWorkbench` retains the standard Web UI as the employee workbench and resolves one authenticated employee API view for HTTP, Typert-interceptor, and WebSocket connections. That view exposes only Sessions, search results, workspaces, attachments, exports, and events owned by the current `employeeId`; Host files, settings, credentials, model configuration, and remote extension APIs not explicitly admitted are unavailable to employees.

An enterprise `settings.yaml` must not contain a `ui-onboarding` section because this build does not register that Host settings namespace; remove the section before startup. Welcome-notice acknowledgement is browser-local under `dsh.ui-onboarding.welcomeNoticeVersion`, and unavailable browser storage limits acknowledgement to the current page lifetime without granting employees settings-write access.

New Web conversations are created through `ctx.enterpriseConversations` with `channelId=web`, so they reuse the corporate profile, model policy, workspace, and resume checks. The Session list projects both Web and WeCom Sessions owned by the employee. A WeCom Session is history-readable in Web, while prompt, cancel, rename, fork, archive, and interaction-response operations are rejected server-side; the client read-only marker is presentation and never substitutes for Host authorization.

`dsh-enterprise-web-shell` shows the directory employee name and available hierarchy levels one and two in the standard Web frame, then links the MCP/Skills market, WeCom bot binding, and logout. The browser receives the display name and department path but not employee email, UMS token, or provider credentials. The complete root-to-leaf path remains in the directory for later administrative views.

## Directory records

| Record | Purpose |
|---|---|
| `EmployeeRecord` | Internal employee lifecycle and roles. |
| `EmployeeProfileRecord` | Last successful non-authoritative employee and root-to-leaf department snapshot from an authenticated provider. |
| `AssistantProfileRecord` | Administrator-owned preset and model-policy selection. |
| `EmployeeAssistantRecord` | Employee assignment with canonical workspace and optional extension revision. |
| `EmployeeExtensionRevisionRecord` | Complete immutable MCP and Skill installation snapshot selected by an assistant assignment. |
| `EmployeeChannelAccountRecord` | One employee-owned external account per channel, including credential reference and provider-verification state. |
| `SessionOwnershipRecord` | Authoritative employee, channel, workspace, preset, model-policy, and extension snapshot for one Session. |
| `ChannelConversationBindingRecord` | Atomic mapping from one channel account/conversation to its employee-owned Session. |
| `InboundReceiptRecord` | Durable provider-message admission, exact Harness input identity, terminal reply, and delivery state. |

The SQLite provider creates each workspace as `<tenantRoot>/<employeeId>/workspace` before publishing its assistant assignment, normalizes private directory permissions, and rejects link-shaped or non-directory path components. Repeating an assignment recreates a missing canonical workspace. The directory rejects disabled employees, profiles, and assignments before it reserves a Session.

## Ownership publication and recovery

Conversation creation reserves a `provisioning` ownership row before unpublished Agent setup. The setup mounts the recorded extension revision and preset, and its synchronous publication commit changes that exact reservation to `active`. A setup or publication failure removes that reservation. Startup removes pending reservations without a durable Session and fails for a pending reservation whose Session already exists, requiring operator reconciliation instead of guessing ownership.

## Employee extension market

`ctx.employeeExtensionMarket` reads only the deployment-configured local MCP and Skill inventories. An install request carries the authenticated employee's assistant, a kind, and a catalog record id; the server re-reads the record and publishes a complete immutable revision with compare-and-swap against the assignment's current revision. The `/corp/extensions` page renders presentation metadata and compatibility but never returns MCP endpoints, headers, credential values, Skill bodies, commands, or paths.

New Session ownership snapshots the assistant's selected revision. Agent setup places that revision scope between the Agent and its standing preset; body-only Skills and accepted Streamable HTTP MCP tools are visible only through that chain. Web and WeCom Sessions created before a change retain their recorded revision across cold resume. Live Agents on one revision share its registrations, and the last Agent disposal closes the layer and its MCP connections.

The first runtime accepts active unauthenticated `http` MCP records and active body-only Skills no larger than 1 MiB without attachments or scripts. Other records remain visible with a compatibility reason and cannot be installed. The detailed durability and source-restriction decision is recorded in [Employee extension market uses immutable Session-pinned revisions](../../.agents/notes/implemented/feature/2026-08-25-employee-extension-market.md).

## Authorized conversations

Every create, resume, prompt, cancel, and list operation accepts an `EnterprisePrincipal` and checks active ownership before reading or driving a Session. Resume also requires the durable Session header's workspace and preset to equal the ownership snapshot. Web and WeCom use distinct channel ids, so their conversations remain separate while sharing the same employee assistant assignment. A channel binding and its Session ownership publish in one SQLite transaction; an unpublished Agent cannot leave either half active.

## Administrator model policy

`ctx.enterpriseModelPolicies` resolves the `ModelPolicyId` recorded in an assistant profile to an administrator-configured provider, model, and optional reasoning effort. `ctx.enterpriseConversations` applies that selection before Agent creation and cold resume. Employee settings and channel entry points cannot replace the route, and an unknown policy fails before an Agent or Session is published.

## WeCom private-chat channel

`ctx.enterpriseWecomChannels` runs one official AI Bot WebSocket client for each employee account stored by the directory. Each employee may own at most one WeCom bot. The deployment selects one administrator-owned assistant profile for the channel, while the authenticated employee registers a Bot ID and secret at `/corp/wecom`. The account remains `pending` until the employee sends the displayed one-time `绑定 <code>` command to that bot in private chat. That provider-side proof binds `[botId, userid]` to the same `employeeId` authenticated by UMS; an arbitrary first sender cannot claim the bot.

The secret is stored through `ctx.credentials` behind an account-specific reference and never returned to the browser. After verification, a bot id retains its first employee owner across unbind, so an old external conversation cannot be transferred to another employee; a removed pending account creates no permanent claim. One employee's connection failure is isolated from other bots. Unknown, mismatched, or disabled employees never produce an Agent. Group and non-text frames receive fixed channel errors before directory conversation lookup.

The adapter inserts `(botId, msgid)` as a durable receipt before routing. It then resolves the employee's assignment, selects the bot/user channel Session, reserves one stable Harness `MessageId`, and waits for the complete logged turn selected by that exact input. Messages for the same bot/user pair execute FIFO. Duplicate in-flight or completed frames observe the original work and replay its final reply without adding another model turn.

Accepted, processing, completed, and failed receipts recover after reconnect or process restart. The committed receipt reply is authoritative for transport retry. Delivery is at least once because a process can stop after WeCom accepts a reply and before the SQLite `replied` transition commits. The first channel supports private text only and keeps one current Session per bot/user pair.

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
