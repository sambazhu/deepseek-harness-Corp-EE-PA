# dsh-enterprise-web-workbench

English | [中文](README.zh.md)

`ctx.enterpriseWebWorkbench` exposes the standard Harness Web UI through an employee-scoped `ApiProxy`. It resolves the opaque corporate login cookie through `ctx.enterpriseWebSessions`, rechecks the active directory principal, and derives every Session operation from durable corporate ownership. One request-scope registration covers ordinary HTTP API methods, API Gateway interceptors, and both WebSocket event streams.

New Web conversations use the configured administrator-owned `assistantProfileId` and are created through `ctx.enterpriseConversations` with `channelId=web`. The workbench synthesizes one employee workspace and lists the employee's Web and WeCom Sessions. WeCom histories are readable, while every mutation and interaction response is rejected. Subagent descendants inherit the owning root Session's employee and channel access.

Host filesystem operations, settings and credential writes, model discovery, preset authoring, workspace mutation, Session forking, archiving, and API Gateway Remote endpoints are unavailable to employees. The standard UI receives empty administrator configuration catalogs and one assigned preset; Host checks remain authoritative when a client ignores its disabled controls.

## Config

- `assistantProfileId` — required UUID of the administrator-owned profile assigned to employees using this Web workbench.

## Model Experience

Indirectly, through the assigned corporate preset and model policy used for Web prompts; this package adds no model-visible content.

#### KV Cache effect

None; employee identity, ownership, and channel metadata remain Host authorization state.

## Known Limitations and Deferred Work

- Session search delegates to the existing bounded search and then removes unauthorized rows, so `hasMore` remains the underlying global refinement hint.
- API Gateway Remote endpoints are denied until each endpoint has an employee-resource policy.
- Department display data is owned by a later UMS directory-enrichment provider.
