# 企微员工渠道快照

[English](README.md) | 中文

该无密钥示例通过真实 Cordis Loader 启动生产企微渠道和 SQLite 企业目录。本地 WebSocket server 实现官方智能机器人帧交换，夹具会话 Consumer 返回确定性的助理文本。快照无需企微机器人 secret 或模型凭据，即可钉住 pending 验证、绑定成功、进度回复、最终回复和完整员工部门资料。

在仓库根目录只运行该场景：

```sh
pnpm run test:snapshot -t "snapshots assembled (WeCom employee|corporate employee department profile)"
```

该夹具证明 Loader 导出、官方 SDK 认证与确认、员工绑定验证、渠道配置、目录资料持久化和回复展示。包测试另行覆盖重复 `msgid`、FIFO 准入、最终回复重放、资料授权、UMS 标准化、浏览器欢迎语和 Agent 准入前拒绝。真实 UMS 与企微认证、浏览器展示、模型执行、重连、重启和租户隔离仍属于 Linux 活体验证职责。
