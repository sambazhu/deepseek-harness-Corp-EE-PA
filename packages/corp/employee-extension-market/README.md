# @deepseek-ai/dsh-employee-extension-market

English | [中文](README.zh.md)

Reads the deployment-configured enterprise MCP and Skill catalog and publishes immutable employee installation revisions through `ctx.enterpriseDirectory`. Employee requests identify an owned assistant, a collection, and a catalog record id; the service re-reads every runtime field from the catalog before installing or upgrading it. URLs, commands, transports, Skill bodies, and execution arguments never come from the browser request.

## Configuration

- `baseURL` is the optional absolute HTTP or HTTPS catalog base URL. It takes precedence over `DSH_CORP_EXTENSION_MARKET_BASE_URL` from the startup environment snapshot and must not contain credentials, a query, or a fragment. One source is required.
- `apiKeyRef` optionally resolves an `X-API-Key` value through `ctx.credentials`; the value is read for each request and is never returned by this service.
- `requestTimeoutMs` bounds the complete catalog request and defaults to 10000.
- `maxResponseBytes` bounds the accepted response body and defaults to 16777216.
- `mcpToolCallTimeoutMs` bounds each installed MCP tool call and defaults to 60000.

The provider reads only the approved local `/api/v1/mcps` and `/api/v1/skills` collections. Registry-market candidate endpoints are outside the employee installation path.

## Service API

- `listCatalog(kind)` returns employee-visible metadata for every identifiable local record, including inactive or incompatible records with an exact reason. Blank optional presentation text is omitted; a record with valid identity but malformed remaining fields stays visible as non-installable, while a record without usable identity is skipped and logged without field values.
- `install(principal, input)` verifies assistant ownership, re-reads the selected record, and atomically publishes a complete replacement revision. Reinstalling the same kind and catalog id preserves its installation id and snapshots the current catalog version.
- `remove(principal, input)` publishes a revision without the selected installation. Earlier revisions remain readable for existing Session recovery.
- `listInstalled(principal, assistantId)` returns only the authenticated employee's current immutable snapshot.
- `mountRevision(agentCtx, revisionId, agentPreset)` composes the recorded revision between an unpublished Agent and its standing preset. Live Agents on one revision share its Skill/MCP registrations; the last Agent disposal closes that layer and its MCP connections.

The SQLite directory uses compare-and-swap against the assignment's current revision. Concurrent writes never silently replace each other. Installation re-reads and strictly validates one detail record; a catalog outage or malformed detail fails before revision publication, so the existing installation set remains selected.

## Compatibility

The first runtime target accepts active, unauthenticated `http` MCP records whose endpoint is an absolute HTTP or HTTPS URL without embedded credentials. Legacy `sse`, command-string `stdio`, and authenticated MCP records remain visible but cannot be installed. Body-only Skills up to 1 MiB are installable; records with attachments or scripts remain visible until managed materialization is available.

## Model Experience

### Installed extension revision

#### What the model sees

Installed body-only Skills contribute stable scoped Skill instructions, and installed Streamable HTTP MCP records contribute their discovered `mcp__<serverName>__<tool>` schemas. Only Agents whose Session ownership names that revision can see them.

#### Token effect

Skill instructions add their body text to the stable Skill catalog, while each MCP tool contributes its discovered schema. Tool results add only when the model calls that tool.

#### KV Cache effect

Changing an assistant's active revision affects only later Sessions. Within one Session, the recorded revision keeps tool schemas and Skill instructions stable across cold resume.

## Known Limitations and Deferred Work

- Authenticated MCP records, structured stdio commands, legacy SSE, and managed Skill attachments remain incompatible; they cannot produce partial installations.
