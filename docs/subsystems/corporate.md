# Corporate Control Plane

English | [中文](corporate.zh.md)

The corporate control plane keeps employee authentication, authorization, and enterprise composition outside the Harness Session format and Agent loop. Trusted Web and WeCom adapters resolve authenticated external subjects to an internal `employeeId`, then invoke `ctx.enterpriseConversations`; they do not drive Agents or Session persistence directly.

Source: [`packages/corp`](../../packages/corp)

## Identity

`EmployeeId`, `AssistantProfileId`, and `EmployeeAssistantId` are opaque UUID-backed identifiers. `EnterpriseChannelId` and `ModelPolicyId` are validated deployment-local symbolic identifiers. `EnterpriseIdentitySubject` contains the exact configured provider and subject tuple supplied by a trusted adapter. The UMS provider uses the stable login response `data.id` as its subject; account names and display metadata never grant authority. Directory resolution returns an immutable `EnterprisePrincipal` with directory-owned roles.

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

The SQLite provider derives each workspace as `<tenantRoot>/<employeeId>/workspace`. The directory rejects disabled employees, profiles, and assignments before it reserves a Session.

## Ownership publication and recovery

Conversation creation reserves a `provisioning` ownership row before unpublished Agent setup. The setup mounts the recorded preset, and its synchronous publication commit changes that exact reservation to `active`. A setup or publication failure removes that reservation. Startup removes pending reservations without a durable Session and fails for a pending reservation whose Session already exists, requiring operator reconciliation instead of guessing ownership.

## Authorized conversations

Every create, resume, prompt, cancel, and list operation accepts an `EnterprisePrincipal` and checks active ownership before reading or driving a Session. Resume also requires the durable Session header's workspace and preset to equal the ownership snapshot. Web and WeCom use distinct channel ids, so their conversations remain separate while sharing the same employee assistant assignment.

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
```

Types: [SessionId](core.md)

Source: [`packages/corp/enterprise-directory/src/index.ts:210`](../../packages/corp/enterprise-directory/src/index.ts)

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
<!-- END GENERATED cordis-surface -->
