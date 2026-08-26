# Agent Note: Employee extension market uses immutable Session-pinned revisions

Status: implemented

English | [中文](2026-08-25-employee-extension-market.zh.md)

## Problem

The centralized corporate assistant lets every employee install MCP services and Skills from one approved internal market. A browser-supplied URL, command, body, or path would bypass that source restriction. Mutating one process-global extension set would also change running and resumed Sessions underneath their history, collide when employees install the same MCP server, and keep obsolete MCP connections alive after upgrades.

The broader [centralized corporate employee assistant](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md) proposal names immutable extension revisions and the `agent → revision → preset → global` scope chain. This note owns the shipped first runtime for that part of the proposal.

## Decision

`@deepseek-ai/dsh-employee-extension-market` reads only the deployment-configured local `/api/v1/mcps` and `/api/v1/skills` inventories. An employee request contains an owned assistant id, kind, and catalog record id. The service re-reads the record and snapshots every accepted runtime field; browser requests never supply an endpoint, transport, Skill body, executable, argument, or filesystem path. A catalog outage, inactive record, malformed response, or unsupported runtime fails before durable state changes.

Catalog lists treat blank optional presentation text as absent. A malformed list record with a valid id and name remains visible as incompatible; a record without usable identity is skipped with a value-free warning, so one bad row cannot remove unrelated installable entries. Installation and upgrade always re-read and strictly validate the selected detail, so list containment never admits malformed runtime fields into an immutable revision.

`@deepseek-ai/dsh-enterprise-extension-market-web` exposes the authenticated `/corp/extensions` page. It resolves the employee's assignment from the administrator-selected assistant Profile, renders only presentation metadata and compatibility, and submits opaque catalog or installation ids. MCP endpoints, headers, credential values, Skill bodies, and executable data are absent from HTML. The standard corporate Web shell links the page, and the market provider resolves `DSH_CORP_EXTENSION_MARKET_BASE_URL` from the immutable startup environment snapshot.

The directory SQLite schema version 5 stores a complete immutable `employee_extension_revisions` snapshot and ordered `employee_extension_installations`. Publishing uses compare-and-swap against `employee_assistants.extension_revision_id`; concurrent install, upgrade, or removal cannot silently replace another result. An upgrade preserves the installation id but snapshots the newly read catalog version. Session reservation copies the selected revision id into `session_ownership`, so an existing Web or WeCom Session keeps its original composition across cold resume while later Sessions receive the new revision.

## Runtime composition

`EnterpriseConversationService` is still the sole Agent Consumer. Before Agent publication it installs the administrator model selection, then either mounts the preset directly or asks the market to mount the ownership-recorded revision. Missing runtime support or a missing revision fails setup, rolls back ownership publication, and never produces an unconfined Agent.

One standing revision scope sits between the Agent and its preset. The [layered Skill registry](../../implemented/architecture/2026-08-09-layered-skill-registry.md) registers body-only catalog Skills in that scope, and the existing MCP client registers discovered tools there. Agents on the same revision share one layer and its MCP connections. The layer is reference-counted by live Agent scopes: disposing the last Agent removes every registration and closes its MCP clients. Subagents inherit the parent Agent's immediate revision-and-preset composition rather than resolving the employee's current revision again.

MCP `serverName` and Skill names are stable hashes of the catalog id, not employee-controlled names. The [MCP client](2026-07-07-mcp-client-plugin.md) reserves a `serverName` per registration layer: duplicates in one layer still fail loud, while separate employee revision scopes may carry the same public names without seeing each other's tools.

## Supported catalog records

The first runtime accepts active, unauthenticated `http` MCP records whose `server_url` is an absolute HTTP or HTTPS URL without embedded credentials. The market's `http` transport maps to the MCP client's Streamable HTTP transport. It accepts active, non-empty body-only Skills up to 1 MiB with no attachments or scripts. Unsupported records remain employee-visible with an exact compatibility reason and have no install action.

Authenticated MCP records, legacy SSE, command-string stdio, Skill attachments, and Skill scripts are deliberately not interpreted. Their market metadata is insufficient to establish managed credential fields, structured executable arguments, artifact integrity, and sandbox policy. Adding one of those runtimes requires a separate accepted representation and validation path; it must not weaken the catalog-id-only browser request.

## Alternatives considered

**Mutate one employee's live Agent scopes when installations change.** Rejected because current turns and later cold resume would disagree about the tools and instructions attached to the same Session history. Session ownership pins one immutable revision instead.

**Install market records as process-global MCP and Skill plugins.** Rejected because every employee would see the same registrations, duplicate server namespaces would collide, and uninstallation could remove another employee's capability. Revision scopes make visibility and lifecycle explicit.

**Trust complete runtime configuration from the browser after checking a catalog id.** Rejected because a modified request could replace the endpoint, command, Skill content, or path after approval. The server re-reads and validates the source record for every publication.

**Copy Skill bodies into employee workspaces.** Rejected for body-only records because it adds mutable filesystem state that can drift from the revision. The immutable database snapshot registers directly in the scoped Skill registry. Managed files remain necessary before attachments or scripts can be admitted.

**Keep one standing scope for every historical revision until Host restart.** Rejected because every upgrade could retain idle MCP connections indefinitely. Live-Agent reference counting preserves sharing without retaining unused revisions.

## Consequences

- Install, upgrade, and remove operations affect future Sessions only. Starting a new conversation is the explicit adoption point; existing Web and WeCom conversations remain reproducible.
- SQLite version 5 is intentionally incompatible with earlier pre-release corporate databases under the repository's no-migration stance. Deployment validation uses a fresh directory database or an explicitly reprovisioned one.
- The internal market remains the admission authority, but Harness compatibility is narrower than catalog visibility. Operators can add records without code changes; unsupported runtime kinds remain non-installable until their representation is designed.
- A revision can fail Agent setup when an accepted MCP endpoint is unavailable. `failOnStartupError` preserves fail-closed composition rather than silently starting a Session without an installed tool.
- The active proposal remains useful for authenticated MCP credentials, managed Skill artifacts, health projection, and the administrator console; this implemented note does not supersede those later phases.
