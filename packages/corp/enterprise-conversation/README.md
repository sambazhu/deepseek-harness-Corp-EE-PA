# dsh-enterprise-conversation

English | [中文](README.zh.md)

`ctx.enterpriseConversations` is the only corporate service allowed to create, resume, prompt, cancel, or list employee Sessions. Every method accepts a trusted `EnterprisePrincipal`, resolves authoritative directory ownership, and rejects cross-employee ids before touching an Agent or persisted Session.

Creation resolves the ownership-recorded model policy through `ctx.enterpriseModelPolicies`, reserves ownership, mounts the recorded preset with that provider/model selection in unpublished Agent setup, and commits the reservation at the synchronous publication point. Channel resolution atomically reserves the external-conversation binding with Session ownership. `runTurn()` admits a caller-selected durable `MessageId`, correlates the complete logged turn to that exact input, and reuses committed or pending work after retry. Resume requires active ownership and rejects any disagreement between the ownership workspace/preset and the persisted Session header. Service teardown drains the Agent handles it created.

## Model Experience

### Employee prompt

#### What the model sees

The exact employee-supplied text becomes an ordinary `UserMessage`. Corporate identity, roles, ownership, model-policy ids, and workspace authority remain outside model-visible content.

#### Token effect

One ordinary user message is added for each accepted prompt; the service adds no other model context.

#### KV Cache effect

The service adds no prompt prefix and therefore does not invalidate the KV cache itself.

## Known Limitations and Deferred Work

- The first API accepts text follow-ups and returns the last assistant text from the selected completed turn. Channel adapters own attachments, formatting, delivery, and retry policy.
- A recorded extension revision is mounted before Agent publication. A missing revision or unavailable extension runtime fails setup and rolls back the ownership reservation.
