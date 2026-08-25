# dsh-enterprise-extension-market-web

English | [中文](README.zh.md)

`ctx.employeeExtensionMarketWeb` provides the authenticated employee self-service page at `/corp/extensions`. It lists the approved enterprise MCP and Skill catalog, shows the current immutable installation snapshot, and accepts install, upgrade, and remove actions for the administrator-selected assistant profile. The page sends only catalog and installation ids; the market service re-reads every runtime field from the internal catalog and rechecks assignment ownership.

The page is server-rendered and works without browser JavaScript. It never renders MCP endpoints, headers, credential values, Skill bodies, or executable data. Inactive and unsupported records remain visible with a reason but have no install action. A successful change affects future Sessions only; existing Sessions retain their ownership-recorded extension revision.

## Configuration

- `assistantProfileId` selects the administrator-owned assistant profile whose employee assignment receives extension revisions. It normally matches the profile configured for the enterprise Web workbench and WeCom channel.

## Model Experience

None, as the page only changes the revision selected for future Sessions while the employee extension market runtime owns model-visible Skill instructions and MCP tools.

#### KV Cache effect

The page contributes no model request content. A newly selected revision may change the stable tool catalog or Skill instructions of later Sessions.

## Known Limitations and Deferred Work

- The page has no search, pagination, category filter, or batch operation yet.
- Authenticated MCP records, legacy SSE, structured stdio commands, Skill attachments, and Skill scripts remain visible but cannot be installed until their managed runtimes are available.
