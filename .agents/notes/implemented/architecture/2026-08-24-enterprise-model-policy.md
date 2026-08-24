# Agent Note: administrator-owned enterprise model policy

Status: implemented

English | [中文](2026-08-24-enterprise-model-policy.zh.md)

## Problem

Corporate Session ownership records a `ModelPolicyId`, but the first WeCom live deployment still needed an entry-point-specific waterfall to select a provider and model. That makes Web and WeCom behavior depend on composition order and leaves employee settings able to influence an administrator-owned choice.

## Decision

Add `corp/enterprise-model-policy` as the static provider for `ctx.enterpriseModelPolicies`. Deployment configuration maps each validated policy id to a provider, model, and optional reasoning effort. Duplicate or malformed policies fail during plugin construction; an unknown recorded id fails before Agent creation.

`ctx.enterpriseConversations` is the only Consumer. It resolves the policy snapshotted in `SessionOwnershipRecord`, passes the selection into Agent creation, and installs the existing request-level model selection listener inside unpublished setup. Web and WeCom therefore use the same route without changing `agent-loop` or reading process-global employee settings.

Policy ids are operationally immutable. A deployment introduces a new id and assigns it to future assistant profiles when a routing change must not affect cold resume of existing Sessions. Provider credentials remain in administrator-owned credential configuration and never enter directory records or model-visible messages.

## Alternatives considered

**Keep an entry-point default-model bridge.** Rejected because every channel would need to reproduce the same implicit listener and ordering requirements.

**Read the personal Models setting.** Rejected because employees must not control corporate provider endpoints, credentials, or route selection.

**Store provider and model directly in Session ownership.** Rejected because `ModelPolicyId` already supplies the stable administrator abstraction and avoids duplicating provider-specific configuration in the directory.

## Consequences

Corporate Agent creation and cold resume fail closed when an assigned policy is absent. The first provider is static deployment configuration; an audited administrator mutation surface and policy rollout workflow remain later control-plane work.

## Testing

Provider tests cover exact resolution, detached results, duplicates, malformed values, and unknown ids. Conversation tests verify that create and resume pass the configured provider/model selection to the Agent factory before publication.

## Related

[The centralized corporate employee assistant proposal](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md) owns administrator model authority and the durable profile and Session-ownership model.
