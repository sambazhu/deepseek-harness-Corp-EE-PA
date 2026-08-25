# corp/ — centralized corporate employee assistant

English | [中文](README.zh.md)

Corporate control-plane packages keep employee identity and Host authorization outside the upstream Session format and Agent loop. Channel adapters resolve an authenticated external subject to an internal principal, then use the conversation service instead of driving Agents or Session persistence directly.

The deployable [`corporate` profile bundle](../bundle/corporate-employee/README.md) composes these packages with the standard Web application and owns their installation dependency closure.

| Package | Role | ctx key |
|---|---|---|
| [`enterprise-identity/`](enterprise-identity/README.md) | Opaque internal ids, external identity tuples, and trusted principal values | — |
| [`enterprise-auth/`](enterprise-auth/README.md) | Enterprise password authentication Service Definition | `enterpriseAuth` |
| [`enterprise-auth-ums/`](enterprise-auth-ums/README.md) | UMS password-grant authentication provider | `enterpriseAuth` |
| [`enterprise-directory/`](enterprise-directory/README.md) | Employee directory and authoritative Session-ownership Service Definition | `enterpriseDirectory` |
| [`enterprise-directory-sqlite/`](enterprise-directory-sqlite/README.md) | Separate monotonic-schema SQLite directory provider | `enterpriseDirectory` |
| [`employee-extension-market/`](employee-extension-market/README.md) | Approved MCP/Skill catalog and immutable employee installation revisions | `employeeExtensionMarket` |
| [`enterprise-extension-market-web/`](enterprise-extension-market-web/README.md) | Authenticated employee MCP/Skill market controls | `employeeExtensionMarketWeb` |
| [`enterprise-model-policy/`](enterprise-model-policy/README.md) | Administrator model-policy resolver | `enterpriseModelPolicies` |
| [`enterprise-conversation/`](enterprise-conversation/README.md) | Authorized corporate Agent and Session lifecycle Consumer | `enterpriseConversations` |
| [`channel-wecom/`](channel-wecom/README.md) | WeCom AI Bot private-chat transport, durable receipts, and FIFO routing | `enterpriseWecomChannels` |
| [`enterprise-web-auth/`](enterprise-web-auth/README.md) | Server-side corporate Web login sessions and request guards | `enterpriseWebSessions` |
| [`enterprise-web-workbench/`](enterprise-web-workbench/README.md) | Employee-scoped authorization facade for the standard Web workbench | `enterpriseWebWorkbench` |
| [`enterprise-web-shell/`](enterprise-web-shell/README.md) | Employee identity, WeCom binding, and logout controls in the standard Web shell | — |
| [`enterprise-wecom-web/`](enterprise-wecom-web/README.md) | Employee self-service WeCom bot binding page | `enterpriseWecomWeb` |
