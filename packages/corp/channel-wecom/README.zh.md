# dsh-channel-wecom

[English](README.md) | 中文

`ctx.enterpriseWecomChannels` 通过官方 `@wecom/aibot-node-sdk` 连接员工拥有的企业微信 AI 机器人。每名员工在企微渠道最多绑定一个机器人。首个版本只接受私聊文本消息，校验 bot 作用域的 `(botId, from.userid)` 身份，选择该员工与管理员配置的 `assistantProfileId` 对应的助理分配，并把所有 Agent 操作委托给 `ctx.enterpriseConversations`。

每个 `(botId, userid)` 具有一个持久化渠道会话和一个 Harness Session。SQLite 目录在授权前准入 `(botId, msgid)`，在 Agent 准入前预留稳定的 Harness `MessageId`，并在发送到企业微信前提交最终文本。同一 bot/用户二元组的并发消息按 FIFO 执行。重复帧复用原始回执和最终回复，不会再创建用户消息或模型轮次。

```yaml
- id: channel-wecom
  name: '@deepseek-ai/dsh-channel-wecom'
  config:
    assistantProfileId: 00000000-0000-4000-8000-000000000001
```

已登录员工通过 `ctx.enterpriseWecomChannels.bind()` 登记 Bot ID 和 secret。目录先创建 `pending` 账号，员工必须在企业微信私聊该机器人并发送页面显示的一次性 `绑定 <code>` 命令。只有这项 provider 侧证明才会把 `[botId, userid]` 绑定到该员工，并启用普通消息。验证成功的 bot id 在解除绑定后仍保留其首位员工所有者，避免把旧渠道会话暴露给其他员工；未验证的 pending 登记不会占用永久所有权。

Secret 存放在生成的 `ctx.credentials` 引用后面，绝不写入状态输出、Web 响应或 SDK 日志。某名员工的凭据缺失或连接失败只会把该机器人标记为失败，不影响其他员工连接。助理 profile 和员工分配必须已经存在。本适配器绝不会根据入站消息创建员工。`listStatuses()` 只报告员工与 bot id、绑定和连接状态、最近认证时间以及不含凭据的失败分类。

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
- 替换 secret 需要解除绑定后重新绑定。官方服务对同一机器人只允许一条有效长连接，因此部署不能在两个进程中运行相同 bot id。
- 员工连接失败后可从已认证 Web 绑定页重试。连接后的中断使用 SDK 重连策略，并保留待处理回执。
