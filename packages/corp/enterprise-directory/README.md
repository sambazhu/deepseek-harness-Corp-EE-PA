# dsh-enterprise-directory

English | [中文](README.zh.md)

Service Definition for `ctx.enterpriseDirectory`. It owns employee lifecycle, external identity bindings, administrator profiles, employee-assistant assignments, canonical workspaces, authoritative Session ownership, channel conversation bindings, and inbound delivery receipts.

Agent creation reserves ownership before unpublished setup. The returned capability commits synchronously at the Agent publication point or removes the exact reservation during rollback. Resume, prompt, list, cancel, inspect, export, and later attachment operations must resolve active ownership before touching Session data.

## Model Experience

None, as directory records are Host authorization and composition data, not prompt content.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- Bot configuration remains deployment-owned. Extension inventory and administrative audit events join this seam in their delivery phases.
- Profile model-policy ids are stored now; applying those policies to LLM resolution belongs to the corporate model-control provider.
