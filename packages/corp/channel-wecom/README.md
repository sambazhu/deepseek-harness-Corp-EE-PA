# dsh-channel-wecom

English | [中文](README.zh.md)

`ctx.enterpriseWecomChannels` connects employee-owned WeCom AI Bots through the official `@wecom/aibot-node-sdk`. Each employee may bind at most one bot to the WeCom channel. The first release accepts private text messages only, verifies the bot-scoped `(botId, from.userid)` identity, selects the employee's assignment for the administrator-configured `assistantProfileId`, and delegates all Agent work to `ctx.enterpriseConversations`.

Each `(botId, userid)` has one durable channel conversation and one Harness Session. The SQLite directory admits `(botId, msgid)` before authorization, reserves a stable Harness `MessageId` before Agent admission, and commits the final text before sending it to WeCom. Concurrent messages from the same bot/user pair run FIFO. Repeated frames reuse the original receipt and final reply without creating another user message or model turn.

```yaml
- id: channel-wecom
  name: '@deepseek-ai/dsh-channel-wecom'
  config:
    assistantProfileId: 00000000-0000-4000-8000-000000000001
```

An authenticated employee registers a Bot ID and secret through `ctx.enterpriseWecomChannels.bind()`. The directory first creates a `pending` account, and the employee must send the displayed one-time `绑定 <code>` command to that bot in private chat. Only that provider-side proof binds `[botId, userid]` to the employee and activates normal messages. Verified bot ids retain their first employee owner after unbind, preventing reassignment from exposing an old channel conversation; an unverified pending claim does not reserve permanent ownership.

The secret is stored behind a generated `ctx.credentials` reference and is never placed in status output, Web responses, or SDK logs. One employee's failed or missing credential marks only that bot failed; other employee connections continue. The assistant profile and employee assignment must already exist. The adapter never provisions an employee from an incoming message. `listStatuses()` reports employee and bot ids, binding and connection state, last authentication time, and a credential-free failure classification.

## Model Experience

### WeCom private text

#### What the model sees

The exact accepted private-chat text becomes an ordinary `UserMessage`. WeCom bot ids, userids, message ids, receipt state, employee identity, and progress text stay outside model-visible content.

#### Token effect

One ordinary user message is added for each unique admitted `msgid`; duplicate deliveries add no model tokens.

#### KV Cache effect

The adapter adds no prompt prefix and therefore does not invalidate the KV cache itself.

## Known Limitations and Deferred Work

- Group chats, attachments, quoted-message projection, voice input, commands, and explicit new-conversation rotation are not supported. Unsupported frames are rejected before identity or Session resolution.
- A restart recovers accepted, processing, completed, and failed receipts. Outbound delivery is at least once: a process failure after WeCom accepts a reply but before SQLite records `replied` can resend the same final text.
- Accepted prompt text and final reply text remain in the corporate database because they are required for crash recovery. Retention and administrative purge policy are deferred.
- Secret replacement uses unbind followed by a new binding. The official service permits only one active long connection for the same bot, so deployments must not run the same bot id in two processes.
- A failed employee connection is retryable from the authenticated Web binding page. Later connection loss uses the SDK reconnect policy and preserves pending receipts.
