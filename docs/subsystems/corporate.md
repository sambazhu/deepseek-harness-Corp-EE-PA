# Corporate Control Plane

English | [中文](corporate.zh.md)

The corporate control plane keeps employee authentication, authorization, and enterprise composition outside the Harness Session format and Agent loop. Trusted Web and WeCom adapters resolve authenticated external subjects to an internal `employeeId`, then invoke `ctx.enterpriseConversations`; they do not drive Agents or Session persistence directly.

Source: [`packages/corp`](../../packages/corp)

## Identity

`EmployeeId`, `AssistantProfileId`, and `EmployeeAssistantId` are opaque UUID-backed identifiers. `EnterpriseChannelId` and `ModelPolicyId` are validated deployment-local symbolic identifiers. Channel account, conversation, and inbound-message ids are bounded opaque values that never become internal employee ids. `EnterpriseIdentitySubject` contains the exact configured provider and subject tuple supplied by a trusted adapter. The UMS provider uses the stable login response `data.id` as its subject; the WeCom adapter uses the bot-scoped JSON tuple `[botId, userid]`. Account names and display metadata never grant authority. Directory resolution returns an immutable `EnterprisePrincipal` with directory-owned roles.

## Web authentication

`ctx.enterpriseAuth` separates enterprise authentication from the Web carrier. The UMS provider implements the documented password grant and logout calls, resolves its client secret through `ctx.credentials`, preserves provider error codes and messages, and never sends the UMS access token to the browser. A deployment selects gateway-derived or complete direct-node endpoints through configuration.

`ctx.enterpriseWebSessions` owns process-local opaque browser sessions and guards HTTP and upgrade dispatch before product routes run. A first successful UMS login atomically provisions the internal employee and identity binding when enabled; subsequent logins with the same UMS id resolve the same `employeeId`. Every guarded request rechecks that the directory principal remains active, and the authentication-status endpoint reports an absent, expired, or revoked login as HTTP 401.

This authentication slice does not make the existing personal `/api` employee-resource-aware. The corporate Web conversation gateway must replace those methods before the centralized deployment becomes a production multi-tenant endpoint.

## Directory records

| Record | Purpose |
|---|---|
| `EmployeeRecord` | Internal employee lifecycle and roles. |
| `AssistantProfileRecord` | Administrator-owned preset and model-policy selection. |
| `EmployeeAssistantRecord` | Employee assignment with canonical workspace and optional extension revision. |
| `SessionOwnershipRecord` | Authoritative employee, channel, workspace, preset, model-policy, and extension snapshot for one Session. |
| `ChannelConversationBindingRecord` | Atomic mapping from one channel account/conversation to its employee-owned Session. |
| `InboundReceiptRecord` | Durable provider-message admission, exact Harness input identity, terminal reply, and delivery state. |

The SQLite provider derives each workspace as `<tenantRoot>/<employeeId>/workspace`. The directory rejects disabled employees, profiles, and assignments before it reserves a Session.

## Ownership publication and recovery

Conversation creation reserves a `provisioning` ownership row before unpublished Agent setup. The setup mounts the recorded preset, and its synchronous publication commit changes that exact reservation to `active`. A setup or publication failure removes that reservation. Startup removes pending reservations without a durable Session and fails for a pending reservation whose Session already exists, requiring operator reconciliation instead of guessing ownership.

## Authorized conversations

Every create, resume, prompt, cancel, and list operation accepts an `EnterprisePrincipal` and checks active ownership before reading or driving a Session. Resume also requires the durable Session header's workspace and preset to equal the ownership snapshot. Web and WeCom use distinct channel ids, so their conversations remain separate while sharing the same employee assistant assignment. A channel binding and its Session ownership publish in one SQLite transaction; an unpublished Agent cannot leave either half active.

## WeCom private-chat channel

`ctx.enterpriseWecomChannels` runs one official AI Bot WebSocket client per configured bot. A bot selects an administrator-owned assistant profile and resolves its secret through `ctx.credentials`. Incoming private text is authorized through the pre-bound `(botId, userid)` subject; unknown or disabled employees never produce an Agent. Group and non-text frames receive fixed channel errors before directory conversation lookup.

The adapter inserts `(botId, msgid)` as a durable receipt before routing. It then resolves the employee's assignment, selects the bot/user channel Session, reserves one stable Harness `MessageId`, and waits for the complete logged turn selected by that exact input. Messages for the same bot/user pair execute FIFO. Duplicate in-flight or completed frames observe the original work and replay its final reply without adding another model turn.

Accepted, processing, completed, and failed receipts recover after reconnect or process restart. The committed receipt reply is authoritative for transport retry. Delivery is at least once because a process can stop after WeCom accepts a reply and before the SQLite `replied` transition commits. The first channel supports private text only and keeps one current Session per bot/user pair.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — this section is byte-identical in both language sides of the page. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxenterpriseauth--enterpriseauthenticationprovider-abstract-seam"></a>

### `ctx.enterpriseAuth` — `EnterpriseAuthenticationProvider` (abstract seam)

Corporate authentication Service Definition consumed by trusted channels.

```ts cordis-catalog
/**
 * Authenticate one provider account with a password.
 * @param credentials - operation-local username and password.
 * @returns a provider grant whose token remains hidden behind {@link EnterpriseAuthenticationGrant.logout}.
 */
abstract authenticatePassword(credentials: EnterprisePasswordCredentials): Promise<EnterpriseAuthenticationGrant>
```

Source: [`packages/corp/enterprise-auth/src/index.ts:65`](../../packages/corp/enterprise-auth/src/index.ts)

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
resolveChannelConversation(principal: EnterprisePrincipal, input: ResolveEnterpriseChannelConversationInput): Promise<EnterpriseConversation>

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

Source: [`packages/corp/enterprise-conversation/src/index.ts:143`](../../packages/corp/enterprise-conversation/src/index.ts)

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
abstract listPendingInboundReceipts(channelId: EnterpriseChannelId, accountId: EnterpriseChannelAccountId): Promise<InboundReceiptRecord[]>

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

Source: [`packages/corp/enterprise-directory/src/index.ts:368`](../../packages/corp/enterprise-directory/src/index.ts)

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
```

Source: [`packages/corp/enterprise-web-auth/src/index.ts:115`](../../packages/corp/enterprise-web-auth/src/index.ts)

<a id="ctxenterprisewecomchannels--enterprisewecomchannels"></a>

### `ctx.enterpriseWecomChannels` — `EnterpriseWecomChannels`

Multi-bot WeCom private-chat runtime over durable corporate routing.

```ts cordis-catalog
/**
 * Return credential-free status for every configured bot.
 * @returns immutable status snapshots in configuration order.
 */
listStatuses(): readonly WecomBotStatus[]
```

Source: [`packages/corp/channel-wecom/src/index.ts:236`](../../packages/corp/channel-wecom/src/index.ts)
<!-- END GENERATED cordis-surface -->
