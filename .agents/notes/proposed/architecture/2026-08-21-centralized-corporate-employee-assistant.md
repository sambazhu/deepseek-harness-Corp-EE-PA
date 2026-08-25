# Agent Note: Centralized corporate employee assistant

Status: proposed

English | [中文](2026-08-21-centralized-corporate-employee-assistant.zh.md)

## Problem

The corporate deployment needs one centrally operated Harness to serve many employees through an authenticated Web application and WeCom AI bots. An employee needs the same administrator-assigned assistant composition, workspace, skills, and MCP installations in both channels, while each channel keeps separate conversations. Administrators own model providers and credentials and need an operational view of employee assistants.

The current Web Host, API Proxy, settings, credentials, workspaces, and persistence assume one trusted local user. Agent scopes and presets control registration visibility but are not authorization boundaries. The existing [tenant sandbox hardening](../../implemented/feature/2026-08-19-sandbox-tenant-hardening.md) confines spawned commands but explicitly leaves Host settings, credentials, sessions, and other process services shared. Exposing the API Proxy or mounting employee plugins globally would therefore allow one employee's requests or extensions to reach another employee's Host data even when every shell command is confined correctly.

ACP and the SDK server do not supply the required product lifecycle. ACP sessions belong to one automation connection, and the SDK server has process-wide initialization and no per-session preset composition. The corporate runtime needs durable employee ownership, channel message deduplication, cold Session resume, and administrator policy before either channel drives an Agent.

## Proposal

Add a corporate control plane in dedicated `packages/corp/` plugins. Web and WeCom become channel adapters over one employee conversation service; neither adapter drives `ctx.agents`, `ctx.sessions`, the API Proxy, MCP plugins, or filesystem skill roots directly. Corporate packages reuse the existing Agent, Session, preset, tool, skill, MCP, settings, credentials, workspace, and sandbox extension points without changing `agent-loop`.

The first deployment is one Linux Host process with SQLite-backed corporate state. Its identifiers and ownership records do not assume one process, so a later multi-process deployment can add leases without changing channel or employee identities. High availability, WeCom group chat, arbitrary employee-provided extension sources, and Web writes to WeCom conversations are outside the first implementation.

## Product identities

| Object | Identity and responsibility |
|---|---|
| `Employee` | One opaque branded `employeeId`, lifecycle status, and non-authoritative display metadata. External account identifiers never become paths or Session ids. |
| `IdentityBinding` | A unique binding from the stable UMS login `data.id` or WeCom bot/user tuple to one `employeeId`. |
| `AssistantProfile` | An administrator-owned product profile that selects one Harness preset, one model policy, tool policy, and channel presentation. |
| `EmployeeChannelAccount` | One employee-owned WeCom AI bot and credential reference. Each employee may hold at most one account per channel; provider-side verification activates its identity binding. |
| `EmployeeAssistant` | One employee's assignment to an `AssistantProfile`, with the employee workspace and active extension revision. It is a logical aggregate, not a permanently running Agent process. |
| `ConversationBinding` | A channel-local conversation mapped to one Harness `SessionId`. Web may create several bindings; WeCom private chat has one current binding that can be rotated by an explicit new-conversation action. |
| `SessionOwnership` | The authoritative mapping from `SessionId` to `EmployeeAssistant`, channel, workspace, preset, and extension revision. Every Session read, mutation, attachment, export, resume, and administrative action checks it. |
| `InboundReceipt` | A durable WeCom `(botId, msgid)` deduplication record with admission, Session, Message, and reply state. |
| `EmployeeExtensionRevision` | An immutable set of installed enterprise-catalog skill and MCP versions plus employee credential references. |

Web and WeCom identities converge on `employeeId` but keep separate `ConversationBinding` rows. They share the same `EmployeeAssistant`, workspace, profile, model policy, and extension revision. The first WeCom adapter accepts employee private chats only and rejects group traffic before Session lookup or creation.

## Capability and package topology

The corporate code uses the repository's Service Definition / Service Provider / Consumer pattern:

- `corp/enterprise-identity` defines opaque internal ids, external identity tuples, and authenticated principal values. `corp/enterprise-auth` defines the authentication seam, `corp/enterprise-auth-ums` implements the UMS password grant, and `corp/enterprise-web-auth` owns opaque server-side browser sessions and request guards. The WeCom adapter resolves the bot/user tuple through the same directory.
- `corp/enterprise-directory` defines employee, non-authoritative employee-profile, identity-binding, assistant-assignment, employee-channel-account, and Session-ownership operations; `corp/enterprise-directory-sqlite` provides them from a separate corporate database and grows conversation bindings, inbound receipts, extension revisions, and administrative roles with their delivery phases.
- `corp/enterprise-conversation` is the only Agent Consumer allowed to create, resume, prompt, cancel, or list employee Sessions. `corp/enterprise-web-workbench` derives an employee API view from the server-side Web Session, applies the same ownership check to HTTP, Typert interceptors, and WebSocket event streams, and delegates Web creation to the enterprise conversation service. `corp/enterprise-web-shell` adds employee identity, WeCom binding, and logout controls to the standard Web UI.
- `corp/channel-wecom` owns the official [WeCom AI bot long-connection SDK](https://github.com/WecomTeam/aibot-node-sdk), employee bot verification, connection health, frame acknowledgement, deduplication admission, reply transport, and channel-specific errors. `corp/enterprise-wecom-web` owns the authenticated employee binding page.
- `corp/employee-extension-market` projects the enterprise MCP and skill catalogs, manages employee installations and credentials, and composes an immutable extension revision into an Agent setup.
- `corp/enterprise-admin` projects directory and live Agent/Session state for administrators and owns disable, stop, and assignment actions.
- `bundle/corp-employee-assistant` assembles the corporate providers and Web surfaces while leaving model adapters, AgentLoop, Session persistence, and sandbox implementations replaceable.

The corporate conversation provider calls `ctx.agents.create()` or `ctx.agents.resume()` only after reserving `SessionOwnership`. The Agent creation `setup` callback mounts the recorded preset and employee extension revision before publication. Its synchronous setup commit finalizes the ownership reservation at the same publication point; failure removes the reservation and publishes neither an employee Session nor a partially composed Agent. Resume requires an existing ownership row before reading the persisted Session.

Corporate ownership remains outside `SessionHeader`. `employeeId` is hosting authority rather than model-visible conversation metadata, and adding it to the core header would change the Session format for every upstream deployment. `SessionOwnership` stores the preset and extension revision needed to reproduce the employee composition and rejects a disagreement with the persisted `agentPreset`.

## Scope and authorization

The target registration chain is `agent/session → employee extension revision → assistant preset → corporate global`. The existing scope parent mechanism can supply inherited tools and prompt sections, but only scope-aware registries participate. Every Host data operation still enforces `SessionOwnership` or employee resource ownership explicitly; a scoped Cordis context never proves authorization.

The canonical workspace is `/data/dsh/tenants/<employeeId>/workspace`, where the opaque id satisfies the hardened tenant-id pattern. Web and WeCom share this workspace. Spawned commands continue through the existing hardened bwrap profile, while Host-side Session, attachment, credential, skill, MCP, and administrative APIs receive separate ownership checks.

The Web gateway submits the employee's account and password directly to the configured UMS deployment. It uses the permanently stable login response `data.id`, which matches the personnel-query id, as the external subject and atomically creates the first internal employee binding when configured. The UMS access token remains provider-local and is used for personnel lookup, department-tree lookup, and logout; token refresh and OA browser login are deferred. A successful profile lookup refreshes a non-authoritative directory snapshot only when the selected personnel `id` exactly equals the authenticated subject. Failure keeps the previous snapshot and does not reject an otherwise valid login. UMS exposes both prefixed gateway endpoints and unprefixed direct-node endpoints in the enterprise network, so deployments can select either a gateway base URL or complete authentication and profile endpoint pairs without code or proxy changes. UMS errors retain their original code and message until a stable mapping is supplied. The detailed synchronization decision is recorded in [UMS employee and department profile synchronization](../../implemented/feature/2026-08-24-ums-employee-directory-profile.md).

The Web gateway never trusts an employee id, workspace path, Session id, or role supplied without server-side resolution. Its process-local opaque cookie session gates HTTP and upgrade dispatch and rechecks active employee state on every request. The Connection layer lets one deployment plugin select an `ApiProxy` view for each HTTP, Typert-interceptor, and WebSocket request. The enterprise workbench uses that extension point to filter Sessions, search, workspaces, attachments, exports, and events, while denying employee access to Host files, settings, credentials, and model configuration. Existing local Models and credentials administration surfaces become administrator-only; an employee uses only the assigned `AssistantProfile` preset and model policy.

## Conversation routing

An authenticated employee registers one personal bot through Web. The directory reserves that employee's unique WeCom account before its secret is written. The account remains pending until the employee sends a short-lived one-time command to the bot in private chat; only that provider-side proof binds `[botId, from.userid]` to the UMS-authenticated `employeeId`. A bot id keeps its original employee owner after unbind, preventing historical conversation transfer. The adapter then admits private-chat text only and inserts `InboundReceipt` before prompting. A duplicate completed frame reuses the recorded reply state, a duplicate running frame observes the original work, and neither path creates another user message or model turn.

`EnterpriseConversationService` resolves the employee assignment and current WeCom conversation, creates or resumes the owned Session, and inserts the message into the Agent inbox. One conversation admits turns in FIFO order. The adapter may publish channel progress, but the durable committed `assistant/message` is the reply authority; reconnect and retry never turn uncommitted provider chunks into a second answer.

Web requests follow the same conversation service with an SSO principal. Web Sessions and the current WeCom Session are separate by default, so simultaneous channel input cannot interleave one transcript. The employee's Web Session list projects owned Sessions from both channels; a WeCom Session is history-readable in Web but cannot be prompted, cancelled, renamed, forked, archived, or used to answer an interaction. Web input always enters a `channelId=web` Session.

## Enterprise extension catalogs

The first deployment configures [the internal Agent Skill and MCP platform](http://192.10.50.172:8089/) as its market base URL; no package hard-codes the address. The platform's registry-market endpoints are candidate pools. The corporate runtime treats only active records in the local `/api/v1/mcps` and `/api/v1/skills` inventories as the enterprise catalogs employees may install without per-installation approval. Importing a registry candidate into those inventories remains an administrator or market-operator action.

An employee install request carries only the catalog record id and required secret values. The server re-reads the record, verifies that it is active and supported, stores secret values through employee credential references, snapshots the selected catalog version and runtime configuration, and creates a new `EmployeeExtensionRevision`. Browser requests cannot provide an MCP URL, command, transport, skill path, or executable argument. Removing or disabling an installation also creates a revision; existing Sessions retain their recorded revision until an explicit upgrade or a new conversation.

The runtime may execute every transport admitted by the enterprise catalog for which a Harness adapter exists. An unsupported catalog transport remains visible with a compatibility reason and cannot produce a partial installation. The market is the source restriction, not a per-employee approval queue.

MCP instances use an internal qualified identity derived from `employeeId`, catalog id, and installation id so employees can install the same named server without the current process-wide `serverName` collision. Only that employee's scope receives its projected `mcp__<serverName>__<tool>` names. Employee MCP secrets and personal WeCom bot secrets live in employee-owned credential records; administrator model credentials use a separate store and access policy.

Skills follow the same catalog rule. The provider materializes a selected version under a managed employee root, mounts `dsh-skill-filesystem` with default roots disabled, and never treats arbitrary project, Harness-home, or user-home files as employee catalog content. Skill attachments and scripts are part of the catalog version snapshot.

If the market is unavailable, new installs and updates fail without changing the active revision. Already materialized revisions remain usable until a locally recorded disable or revocation blocks them. A catalog synchronization job records availability, version, and health for the administrator projection.

## Model and administrator control planes

Administrators configure model providers, provider credentials, model catalogs, and profile-level model policy. Employees do not write provider endpoints or model credentials. Request-level LLM resolution remains the existing mechanism, but its corporate provider resolves administrator configuration for the assigned profile rather than the process-global personal settings document.

The administrator projection reports each employee assistant's enabled state, assigned profile and Bot, last activity, live/idle/running/queued/failed state, active Session count, current run duration, sandbox failure, installed extension revision, MCP health, and catalog synchronization health. Viewing conversation content is a separate audited permission rather than a consequence of viewing runtime status. Administrative actions may disable an employee assistant, stop an owned live Session, change an assignment for future Sessions, disable an extension, or rotate a WeCom binding.

## Persistence and deployment

The first provider uses a separate monotonic-schema SQLite database under the corporate deployment state root. It does not add corporate tables to the upstream Session persistence schema. Corporate writes use explicit provisioning states so a crash leaves a recoverable reservation rather than an apparently owned Session; startup reconciliation compares reservations, persisted Sessions, and live Agents before accepting traffic.

The deployment configuration names the enterprise SSO provider, market base URL and service credential reference, tenant root, corporate database, administrator role mapping, WeCom channel profile, presets, model policies, and hardening profile. Employee bot credentials enter only through the authenticated binding flow. Raw IP addresses and credentials remain deployment values. The process runs under the already verified dedicated Linux account and hardened bwrap/systemd configuration.

## Delivery branches and phases

Development follows the [corporate fork integration decision](../../implemented/process/2026-08-20-corporate-fork-upstream-integration.md): product code is never developed on `corp/integration`, and each live validation names an exact integration OID.

1. `feat/corp-platform-foundation` adds branded corporate identities, the SQLite directory, ownership reservations, conversation service, and non-Web service tests.
2. `feat/corp-web-ums-password-auth` adds UMS password authentication, stable subject binding, and guarded server-side Web login sessions. `feat/corp-web-workbench-authz` then adds the employee-owned standard Web workbench, cross-channel Session list, employee API authorization, and administrator-managed settings and model surfaces.
3. `feat/wecom-channel` adds one or more private-chat Bot connections, durable receipts, queueing, replies, reconnect handling, and channel diagnostics.
4. `feat/employee-extension-market` adds the internal MCP and skill catalogs, employee installations, credential references, versioned scope composition, and health projection.
5. `feat/corp-admin-console` adds employee, assignment, Agent status, Session status, extension health, and operator actions without depending on conversation-content access.

The Web, WeCom, extension, and admin branches share the reviewed foundation and remain sibling features where their code permits. A real source dependency uses the repository's official stacked-PR workflow. `corp/integration` merges only reviewed feature heads and receives no direct product implementation.

## Alternatives considered

**Expose the existing Web API Proxy to both channels.** Rejected because its Session, workspace, settings, credentials, attachment, and event projections assume one trusted local user and do not establish employee ownership.

**Use ACP or the SDK server as the enterprise gateway.** Rejected because ACP binds fresh Sessions to an automation connection, while the SDK server initializes process-wide Agent options and omits per-Session preset composition. Wrapping either would still require the corporate directory, authorization, deduplication, and resume service proposed here.

**Run one Host process per employee.** Rejected for the first deployment because it multiplies plugin trees, model connections, bot routing, upgrades, memory, and operational state. Dedicated processes remain a future isolation or scale option; the opaque identities and directory records do not prevent it.

**Use one preset or Cordis patch per employee.** Rejected because presets are trusted executable composition, mounted as standing process scopes, and are not an employee authorization or extension-installation model. Employees select catalog entries; administrators own profiles and composition code.

**Put `employeeId` in `SessionHeader`.** Rejected because employee ownership is Host authorization, not conversation history, and changing the header creates upstream Session-format churn. The corporate directory can reject missing or inconsistent ownership before Session resume.

**Share one Session implicitly between Web and WeCom.** Rejected because simultaneous prompts would interleave channel ordering and reply expectations. Both channels share the employee assistant and workspace while retaining explicit conversation histories.

**Let employees submit arbitrary MCP URLs, commands, or skill files.** Rejected because the accepted product rule grants self-service installation from the enterprise catalogs, not authority to define new extension sources. The internal market is the admission boundary.

**Support WeCom group chat in the first phase.** Rejected because a group has several speakers and cannot inherit one employee's personal workspace, credentials, or extension grants. Group assistants require a separate group identity and authorization decision.

## Acceptance criteria

- One employee reaches the same `EmployeeAssistant`, workspace, profile, model policy, MCP installations, and skills through enterprise-authenticated Web and bound WeCom private chat, while the two channels create separate Sessions by default; the Web list can read WeCom history but cannot write to a WeCom Session.
- Two employees cannot list, search, read, export, resume, prompt, cancel, attach to, or administer each other's Sessions, workspaces, attachments, credentials, extension revisions, or runtime events through Web, WeCom, cold persistence, or guessed identifiers.
- Duplicate and replayed WeCom frames produce one durable user message and one model turn; reconnect and Host restart preserve the receipt, conversation binding, queued work, and final reply state.
- WeCom group traffic, an unverified or mismatched sender, a disabled employee, a failed bot, and an inconsistent Session ownership record fail before Agent creation or command execution. Web authentication status reports a disabled employee as unauthenticated instead of exposing a directory failure.
- Employees can install, disable, upgrade, and remove every active compatible record from the enterprise `/api/v1/mcps` and `/api/v1/skills` inventories without per-installation approval, but cannot install a registry candidate, inactive record, arbitrary URL, command, path, or unsupported transport.
- Two employees can install the same MCP name concurrently without tool-name collision or cross-employee tool visibility; employee MCP and bot secrets and administrator model credentials never cross their stores or model-visible arguments.
- Administrators can observe the defined employee-assistant status and health fields and perform scoped stop, disable, assignment, and binding actions; status access alone does not reveal conversation content.
- Model provider configuration and credentials are writable only through administrator-authorized operations, and employee UI cannot expose or mutate the existing personal Models configuration plane.
- Unit and integration tests cover identity binding, ownership enforcement, reservation rollback, deduplication races, extension revision composition, catalog failures, and restart reconciliation. Product-visible Web, WeCom, authorization, and extension failures have assembled keyless snapshots; GUI changes include browser e2e coverage and the required real-flow GIF.
- Exact-OID Linux validation covers two employees, two Bots, both channels, concurrent turns, duplicate delivery, reconnect, restart, MCP and skill installation, cross-tenant probes, credential canaries, bwrap/systemd ceilings, administrator actions, and zero residual processes or scopes before a `corp-verified-*` tag is created.

## Risks

The largest risk is an unwrapped Host API or global plugin that bypasses corporate ownership; scope filtering and sandbox success do not compensate for that omission. The implementation must inventory every Session-derived read and mutation, including search, export, attachments, subagents, queues, settings, and event streams.

The enterprise catalog becomes an authority source. A mistaken import can grant every employee a powerful MCP or skill, and an active MCP can call services outside the command sandbox. Market governance, transport support, catalog revocation, and runtime health therefore remain administrator responsibilities even though employee installation needs no approval.

Versioned extension revisions increase storage and lifecycle work, but mutable in-place installations would make resumed Sessions run with tools and instructions different from those under which their history was produced. Revision retention and garbage collection need an explicit policy before implementation.

One shared Host concentrates availability and process-level impact. The current sandbox limits confined commands, not in-process channel adapters or MCP network effects. The first release accepts that operational concentration and requires fail-closed authorization, bounded queues, timeouts, connection health, and exact-OID Linux validation; multi-process scheduling remains separate work.
