# dsh-enterprise-wecom-web

English | [中文](README.zh.md)

`ctx.enterpriseWecomWeb` provides the authenticated employee self-service page at `/corp/wecom`. An employee enters one personal WeCom AI Bot id and secret, then sends the displayed one-time `绑定 <code>` command to the bot in private chat. The page supports connection retry, code replacement, and unbind; it cannot inspect or manage another employee's account.

The service resolves every request through `ctx.enterpriseWebSessions` and delegates account state to `ctx.enterpriseWecomChannels`. Secrets are operation-local form values written through the credential provider and are never rendered back to the browser. The page uses server-rendered forms and works without browser JavaScript.

## Model Experience

None, as binding data and verification commands are Host authorization state and never enter an Agent Session.

#### KV Cache effect

The page contributes no model request content and therefore does not change cache prefixes.

## Known Limitations and Deferred Work

- The first page is reached directly at `/corp/wecom`; a corporate navigation shell will link it with later employee MCP and skill management pages.
- The secret replacement flow intentionally requires unbind and a new provider-side verification.
