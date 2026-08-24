# dsh-enterprise-model-policy

English | [中文](README.zh.md)

`ctx.enterpriseModelPolicies` resolves administrator-owned model-policy ids to immutable provider, model, and optional reasoning-effort selections. `ctx.enterpriseConversations` resolves the policy snapshotted in Session ownership before creating or resuming an Agent, so Web and WeCom use the same administrator route without relying on employee settings or an entry-point waterfall.

```yaml
- id: enterprise-model-policy
  name: '@deepseek-ai/dsh-enterprise-model-policy'
  config:
    policies:
      - id: corporate-default
        provider: bailian-compatible
        model: deepseek-v4-flash-0731
        reasoningEffort: max
```

Policy ids are deployment identities. A duplicate, malformed, or unknown id fails before Agent creation. Employees cannot mutate this service or supply provider credentials.

## Model Experience

Indirectly, through administrator-owned provider and model selection applied before request assembly.

#### KV Cache effect

The service contributes no tokens or stable prefix; cache behavior belongs to the selected model adapter.

## Known Limitations and Deferred Work

- Policies are static deployment configuration. An administrator Web mutation and audited policy rollout are later control-plane work.
- Existing Sessions retain the policy id recorded at creation. Introduce a new id when a route change must not alter cold-resume behavior.
