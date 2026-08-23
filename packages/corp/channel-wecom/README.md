# dsh-channel-wecom

English | [中文](README.zh.md)

`ctx.enterpriseWecomChannels` connects one or more administrator-configured WeCom AI Bots through the official `@wecom/aibot-node-sdk`. The first release accepts private text messages only. It derives the external identity from `(botId, from.userid)`, resolves an existing active employee binding, selects that employee's assignment for the bot's `assistantProfileId`, and delegates all Agent work to `ctx.enterpriseConversations`.

Each `(botId, userid)` has one durable channel conversation and one Harness Session. The SQLite directory admits `(botId, msgid)` before authorization, reserves a stable Harness `MessageId` before Agent admission, and commits the final text before sending it to WeCom. Concurrent messages from the same bot/user pair run FIFO. Repeated frames reuse the original receipt and final reply without creating another user message or model turn.

```yaml
- id: channel-wecom
  name: '@deepseek-ai/dsh-channel-wecom'
  config:
    bots:
      - id: employee-assistant
        botId: ww00000000000000
        secretRef: WECOM_EMPLOYEE_ASSISTANT_SECRET
        assistantProfileId: 00000000-0000-4000-8000-000000000001
```

The bot secret is resolved from `ctx.credentials` at connection startup and is never placed in status output or SDK logs. Every configured `assistantProfileId` and every employee assignment must already exist. WeCom identities are administrator-bound; this adapter never provisions an employee from an incoming message. `listStatuses()` reports only the deployment-local bot name, lifecycle state, last authentication time, and a credential-free failure classification.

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
- Bot secret rotation requires reconnecting or restarting the plugin. The official service permits only one active long connection for the same bot, so deployments must not run the same bot id in two processes.
- Startup fails when a configured bot cannot authenticate before `connectTimeoutMs`. Later connection loss uses the SDK reconnect policy and preserves pending receipts.
