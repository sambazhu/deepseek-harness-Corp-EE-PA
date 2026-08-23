# dsh-channel-wecom

[English](README.md) | 中文

`ctx.enterpriseWecomChannels` 通过官方 `@wecom/aibot-node-sdk` 连接一个或多个由管理员配置的企业微信智能机器人。首个版本只接受私聊文本消息。它从 `(botId, from.userid)` 派生外部身份，解析已有且有效的员工绑定，选择该员工与机器人 `assistantProfileId` 对应的助理分配，并把所有 Agent 操作委托给 `ctx.enterpriseConversations`。

每个 `(botId, userid)` 具有一个持久化渠道会话和一个 Harness Session。SQLite 目录在授权前准入 `(botId, msgid)`，在 Agent 准入前预留稳定的 Harness `MessageId`，并在发送到企业微信前提交最终文本。同一 bot/用户二元组的并发消息按 FIFO 执行。重复帧复用原始回执和最终回复，不会再创建用户消息或模型轮次。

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

机器人 secret 在连接启动时从 `ctx.credentials` 解析，绝不写入状态输出或 SDK 日志。每个配置的 `assistantProfileId` 及员工分配都必须已经存在。企业微信身份由管理员绑定；本适配器绝不会根据入站消息创建员工。`listStatuses()` 只报告部署内机器人名称、生命周期状态、最近认证时间和不含凭据的失败分类。

## 模型体验

### 企业微信私聊文本

#### 模型看到的内容

已接纳的私聊原文成为普通 `UserMessage`。企业微信 bot id、userid、消息 id、回执状态、员工身份和进度文本均不进入模型可见内容。

#### Token 影响

每个唯一准入的 `msgid` 新增一条普通用户消息；重复投递不增加模型 token。

#### KV Cache 影响

适配器不添加提示词前缀，因此自身不会使 KV cache 失效。

## 已知限制与后续工作

- 暂不支持群聊、附件、引用消息投影、语音输入、命令和明确的新会话轮换。不支持的帧会在身份或 Session 解析前被拒绝。
- 重启会恢复 accepted、processing、completed 和 failed 回执。出站投递为至少一次：如果进程在企业微信接受回复后、SQLite 记录 `replied` 前失败，相同最终文本可能再次发送。
- 已接纳的提示词和最终回复会保留在企业数据库中，以支持崩溃恢复。保留期限与管理员清理策略暂缓实现。
- 轮换机器人 secret 需要重新连接或重启插件。官方服务对同一机器人只允许一条有效长连接，因此部署不能在两个进程中运行相同 bot id。
- 配置的机器人未能在 `connectTimeoutMs` 内完成认证时，插件启动失败。启动后的连接中断使用 SDK 重连策略，并保留待处理回执。
