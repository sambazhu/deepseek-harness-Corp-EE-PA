# Agent Note: WeCom private-chat channel with durable receipt recovery

Status: implemented

English | [中文](2026-08-24-wecom-private-channel.zh.md)

## Problem

The centralized employee assistant needs a WeCom AI Bot long connection that maps transport identity to the same internal `employeeId` used by Web authentication. A provider callback can be duplicated, reordered around reconnect, or interrupted after admission, during an Agent turn, or after transport delivery. Treating a callback as a direct `agent.followup()` would create duplicate model turns, lose accepted work on restart, and let transport code bypass the corporate Session-ownership service.

The first channel supports employee private text only. Group identity, attachments, arbitrary employee provisioning, and shared Web/WeCom Session histories require separate product authorization decisions.

## Decision

Add `corp/channel-wecom` as a Consumer over `ctx.enterpriseDirectory` and `ctx.enterpriseConversations`. It uses the official `@wecom/aibot-node-sdk` directly and runs one client per configured bot. The deployment maps each bot to an administrator-owned `AssistantProfileId` and stores its secret as a `ctx.credentials` reference.

The trusted WeCom subject is the encoded tuple `[botId, from.userid]` under a configured identity-provider id. The directory must already bind that subject to an active employee and assign the bot profile to the employee. The adapter never creates an employee or accepts an `employeeId` from a frame. Group and non-text frames receive fixed replies before identity or conversation lookup.

Add `EnterpriseChannelAccountId`, `EnterpriseChannelConversationId`, and `EnterpriseInboundMessageId` as bounded opaque transport values. Add two durable directory records:

- `ChannelConversationBindingRecord` maps `(channelId, accountId, conversationId)` to one employee-owned Session. Its provisioning row and `SessionOwnershipRecord` share one transaction and one publication commit, so neither can become active without the other.
- `InboundReceiptRecord` keys WeCom work by `(channelId, accountId, inboundMessageId)` and moves through `accepted → processing → completed|failed → replied`. It retains the sender, accepted text, exact Harness `MessageId`, route, and terminal reply needed for restart recovery.

`EnterpriseConversationService.runTurn()` accepts the receipt-selected `MessageId`, finds a committed turn containing that exact user message, or re-admits the exact pending identity after cold resume. It waits for that turn's durable `turn/end` and returns its last assistant text. Repeated live calls share one operation; repeated committed calls read the same result. The channel serializes work per `(botId, userid)`, so one private conversation enters Agent turns FIFO without sharing a Session with Web.

The adapter sends a progress stream while processing and commits final text before transport delivery. A duplicate running frame observes the original task; a duplicate completed frame replays the recorded final text. Both can answer their callback request ids, but neither adds a user message or model turn. Reconnect and startup scan every unreplied receipt for the authenticated bot. Outbound delivery is at least once: a process failure after WeCom accepts a reply but before `replied` commits can resend the same text.

The SDK logger is replaced with credential-free sinks because its default debug path includes complete callback bodies. Public status exposes only the deployment-local bot name, connection state, last authentication time, and stable failure classification. Startup authentication is fail-fast; later disconnects use the SDK's bounded reconnect policy.

## Alternatives considered

**Adopt `dsh-im` as the channel runtime.** Rejected because its bot-local workspace and Session ownership do not match the corporate directory. Its operational patterns—official SDK lifecycle, reconnect recovery, per-conversation FIFO, progressive replies, and mock WebSocket tests—are retained while corporate authorization and persistence remain authoritative.

**Use `userid` as `employeeId`.** Rejected because external ids are provider-local and the accepted identity model requires OIDC/UMS and WeCom to converge through explicit bindings.

**Store deduplication only in memory.** Rejected because reconnect and process restart would re-run model turns or lose accepted messages.

**Acknowledge a completed duplicate without a final reply.** Rejected because the provider can keep retrying an unanswered callback. Replaying committed text is transport-idempotent even though delivery itself remains at least once.

**Put WeCom routing fields in `SessionHeader`.** Rejected because transport authority is Host state, not model-visible history, and changing the core format would spread corporate concerns into upstream Sessions.

## Consequences

One employee reaches one bot/profile Session through private chat, while another bot or Web uses a distinct binding. Duplicate frames produce one durable user message and one model turn. Accepted work, terminal replies, and the exact route survive process restart in the corporate SQLite database.

The database now uses schema version 2 and intentionally rejects version 1 during the pre-release period. Receipt prompt and reply text remain until a retention and purge policy is implemented. Secret rotation requires reconnecting the bot. The same bot id must not be active in two processes because the official service permits one long connection. Group chat, attachments, quotes, voice, commands, and explicit conversation rotation remain unsupported.

## Testing

Identity tests pin transport-id validation. SQLite tests pin paired binding/ownership publication, rollback, active reuse, receipt idempotency, conflicting replay rejection, exact routing identities, terminal transitions, and pending recovery queries. Conversation tests pin channel Session reuse, concurrent `runTurn()` sharing, exact durable turn selection, and pending-message recovery. The channel test runs the official SDK against a real local WebSocket server and the real SQLite provider; it proves authentication, progress/final frames, FIFO admission, one model turn for duplicate `msgid`, final-reply replay for both callback request ids, and group rejection before Agent admission.

Linux live validation must add real WeCom authentication, two bots, two employees, duplicate in-flight and completed frames, forced reconnect, process restart at every receipt state, disabled/unbound identities, FIFO concurrency, cross-tenant probes, and zero residual processes.

## Related

[The centralized corporate employee assistant proposal](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md) owns the broader Web, extension-market, administrator, and deployment design. [The corporate fork integration decision](../process/2026-08-20-corporate-fork-upstream-integration.md) owns feature-branch and exact-OID validation policy.
