# WeCom employee channel snapshot

English | [中文](README.zh.md)

This keyless example boots the production WeCom channel and SQLite corporate directory through the real Cordis Loader. A local WebSocket server implements the official AI Bot frame exchange, while the fixture conversation Consumer returns deterministic assistant text. The snapshot pins the employee-visible progress and final reply without a WeCom bot secret or model credential.

Run only this scenario from the repository root:

```sh
pnpm run test:snapshot -t "snapshots assembled WeCom employee replies"
```

The fixture proves Loader exports, official SDK authentication and acknowledgements, channel configuration, directory persistence, and reply presentation. Package tests separately cover duplicate `msgid`, FIFO admission, final-reply replay, and rejection before Agent admission. Real WeCom authentication, model execution, reconnect, restart, and tenant isolation remain Linux live-validation responsibilities.
