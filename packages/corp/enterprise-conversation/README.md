# dsh-enterprise-conversation

English | [中文](README.zh.md)

`ctx.enterpriseConversations` is the only corporate service allowed to create, resume, prompt, cancel, or list employee Sessions. Every method accepts a trusted `EnterprisePrincipal`, resolves authoritative directory ownership, and rejects cross-employee ids before touching an Agent or persisted Session.

Creation reserves ownership first, mounts the ownership-recorded preset in unpublished Agent setup, and commits the reservation at the synchronous publication boundary. Resume requires active ownership and rejects any disagreement between the ownership workspace/preset and the persisted Session header. Service teardown drains the Agent handles it created.

## Model Experience

### Employee prompt

#### What the model sees

The exact employee-supplied text becomes an ordinary `UserMessage`. Corporate identity, roles, ownership, model-policy ids, and workspace authority remain outside model-visible content.

#### Token effect

One ordinary user message is added for each accepted prompt; the service adds no other model context.

#### KV Cache effect

The service adds no prompt prefix and therefore does not invalidate the KV cache itself.

## Known Limitations and Deferred Work

- The first API accepts text follow-ups. Channel-specific attachments, reply delivery, and per-message completion correlation arrive with the Web and WeCom adapters.
- Model-policy and extension-revision records are preserved in ownership; their runtime providers are delivered in later branches.
