# `@deepseek-ai/dsh-corporate-employee`

English | [中文](README.zh.md)

The centralized corporate employee bundle follows [`dsh-base`](../base/README.md) and [`dsh-web-app`](../web-app/README.md). Its [`cordis.patch.yml`](cordis.patch.yml) inserts the UMS authentication provider, SQLite enterprise directory, administrator model policy, approved employee MCP/Skill market, authorized conversation service, employee-owned WeCom private channel, Web authentication and workbench facades, employee Web controls, and a console logger. Declaring these packages as bundle dependencies makes every Node and `dsh.client` browser entry resolvable from the profile directory through the maintained installation fallback.

The shipped `corporate` profile applies this bundle after the two standard Web layers. Set `DSH_CORP_TENANT_ROOT`, `DSH_CORP_ASSISTANT_PROFILE_ID`, `DSH_CORP_MODEL_POLICY_ID`, `DSH_CORP_MODEL_PROVIDER`, `DSH_CORP_MODEL`, `DSH_CORP_EXTENSION_MARKET_BASE_URL`, `DSH_UMS_CLIENT_ID`, and either `DSH_UMS_BASE_URL` or both complete authentication endpoint variables before boot. Complete UMS profile endpoint variables remain optional when a gateway base URL derives them. Store the client secret under the provider's default `UMS_CLIENT_SECRET` credential reference. `DSH_CORP_REASONING_EFFORT` is optional. A profile patch may select a market API credential reference, nonstandard UMS credential reference, or private WeCom WebSocket endpoint. The corporate database defaults to `enterprise-directory.sqlite` under the Harness home, while the tenant root remains an explicit deployment decision.

The administrator must create the referenced assistant profile, assign its model policy, and assign employees before their first conversation. Profile or home patch layers may replace complete row configs for deployment-specific timeouts, Web cookie policy, hardened sandbox limits, or direct-node UMS endpoints. Runtime degradation warnings and WeCom connection failures reach stdout through the mounted console exporter.

## Model Experience

Indirectly, through the inserted corporate conversation, extension-market, and channel rows: Web and WeCom use the administrator-selected model policy, assigned agent preset, and Session-pinned employee extension revision. This bundle contributes no prompt text or tool schema itself.

#### KV Cache effect

None directly; the assigned preset, model adapter, and conversation history own cache behavior.

## Known Limitations and Deferred Work

- **Assistant profiles and employee assignments are administrator-provisioned** — the future administration plane owns their lifecycle; the bundle intentionally does not infer policy or assignments from environment values.
- **A patch replaces a complete row config** — overriding a corporate row must restate every field the deployment retains.
