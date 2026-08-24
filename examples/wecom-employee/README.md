# WeCom employee channel snapshot

English | [中文](README.zh.md)

This keyless example boots the production WeCom channel and SQLite corporate directory through the real Cordis Loader. A local WebSocket server implements the official AI Bot frame exchange, while the fixture conversation Consumer returns deterministic assistant text. The snapshots pin pending verification, successful binding, progress, final replies, and a complete employee department profile without a WeCom bot secret or model credential.

Run only this scenario from the repository root:

```sh
pnpm run test:snapshot -t "snapshots assembled (WeCom employee|corporate employee department profile)"
```

The fixture proves Loader exports, official SDK authentication and acknowledgements, employee binding verification, channel configuration, directory profile persistence, and reply presentation. Package tests separately cover duplicate `msgid`, FIFO admission, final-reply replay, profile authorization, UMS normalization, browser greetings, and rejection before Agent admission. Real UMS and WeCom authentication, browser presentation, model execution, reconnect, restart, and tenant isolation remain Linux live-validation responsibilities.
