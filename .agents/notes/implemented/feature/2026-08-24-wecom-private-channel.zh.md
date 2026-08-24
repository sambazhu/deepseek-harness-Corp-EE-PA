# Agent Note：具备持久回执恢复的企微私聊渠道

Status: implemented

[English](2026-08-24-wecom-private-channel.md) | 中文

## 问题

集中式员工助理需要企业微信智能机器人的长连接，并把传输身份映射到 Web 认证使用的同一个内部 `employeeId`。Provider 回调可能重复，也可能在重连前后乱序，或者在准入后、Agent 轮次中、传输投递后中断。若把回调直接当作 `agent.followup()`，会产生重复模型轮次、在重启时丢失已接纳工作，并使传输代码绕过企业 Session 所有权服务。

首个渠道只支持员工私聊文本。群身份、附件、任意员工自动建档以及 Web/企微共享 Session 历史都需要独立的产品授权决策。

## 决策

增加 `corp/channel-wecom`，作为 `ctx.enterpriseDirectory` 与 `ctx.enterpriseConversations` 之上的 Consumer。它直接使用官方 `@wecom/aibot-node-sdk`，并为每个员工拥有的账号运行一个客户端。部署把渠道映射到管理员拥有的 `AssistantProfileId`；每名已认证员工最多通过 `corp/enterprise-wecom-web` 绑定一个机器人，其 secret 存放在生成的 `ctx.credentials` 引用后面。

创建账号会先以 `pending` 状态预留唯一的 `(channelId, employeeId)` 和 `(channelId, botId)` 记录，再写入 secret。员工获得短期有效的随机验证码，必须在企业微信中私聊已连接机器人并发送精确的 `绑定 <code>` 文本。只有这项 provider 侧证明才会把编码的 `[botId, from.userid]` subject 原子绑定到已认证员工并激活账号。永久 bot 所有者记录在解除绑定后继续保留，防止把存在历史会话的机器人重新分配给其他员工。适配器绝不创建员工，也不接受帧中的 `employeeId`。群聊、非文本、未验证和发送者不匹配的帧会在会话查询前被拒绝。

增加 `EnterpriseChannelAccountId`、`EnterpriseChannelConversationId` 和 `EnterpriseInboundMessageId`，作为有长度上限的不透明传输值。目录增加两种持久记录：

- `ChannelConversationBindingRecord` 把 `(channelId, accountId, conversationId)` 映射到一个员工归属 Session。其 provisioning 记录与 `SessionOwnershipRecord` 共用一个事务和一次发布提交，任何一方都不能脱离另一方进入 active。
- `InboundReceiptRecord` 以 `(channelId, accountId, inboundMessageId)` 为企微工作键，并按 `accepted → processing → completed|failed → replied` 转换。它保留重启恢复所需的发送者、已接纳文本、精确 Harness `MessageId`、路由和终态回复。

`EnterpriseConversationService.runTurn()` 接受回执选定的 `MessageId`，查找包含该精确用户消息的已提交轮次，或在冷恢复后重新接纳同一个待处理身份。它等待该轮次持久化的 `turn/end`，并返回最后一条助理文本。重复的实时调用共享一项操作；对已提交工作的重复调用读取相同结果。渠道按 `(botId, userid)` 串行执行，因此一个私聊会话按 FIFO 进入 Agent 轮次，且不与 Web 共用 Session。

适配器在处理时发送进度 stream，并在传输投递前提交最终文本。重复的运行中帧观察原任务；重复的已完成帧重放已记录最终文本。两者都可以应答各自的回调 request id，但都不新增用户消息或模型轮次。重连和启动会扫描已认证机器人下的全部未回复回执。出站投递为至少一次：如果进程在企微接受回复后、`replied` 提交前失败，相同文本可能再次发送。

SDK logger 被替换为不含凭据的空输出，因为其默认 debug 路径包含完整回调 body。公开状态只提供员工和 bot id、验证和连接状态、最近认证时间以及稳定失败分类。某名员工连接失败只影响该账号；连接后的断开使用 SDK 的有界重连策略。

## 考虑过的方案

**把 `dsh-im` 作为渠道运行时。** 不采用，因为它的 bot 本地工作区与 Session 所有权不符合企业目录。保留其中的运维模式——官方 SDK 生命周期、重连恢复、逐会话 FIFO、渐进回复和 mock WebSocket 测试——同时让企业授权和持久化保持权威。

**把 `userid` 作为 `employeeId`。** 不采用，因为外部 id 只在 provider 内有意义；已接受的身份模型要求 OIDC/UMS 与企微通过显式绑定汇聚。

**只在内存中保存去重状态。** 不采用，因为重连和进程重启会重新执行模型轮次或丢失已接纳消息。

**只确认已完成的重复回调，不返回最终回复。** 不采用，因为 provider 可能持续重试未应答回调。重放已提交文本在传输层幂等，即使投递本身仍为至少一次。

**把企微路由字段写入 `SessionHeader`。** 不采用，因为传输权限属于 Host 状态而非模型可见历史，修改核心格式会把企业关注点传播到上游 Session。

## 结果

一名员工通过私聊管理并进入自己的一个 bot/profile Session；另一名员工的机器人和 Web 使用不同绑定。重复帧只产生一条持久用户消息和一个模型轮次。已接纳工作、终态回复和精确路由通过企业 SQLite 数据库跨进程重启保留。

数据库 schema 现在为版本 3，并按预发布约定拒绝早期版本。回执中的提示词与回复文本会保留，直到实现保留期限与清理策略。替换 secret 需要解除绑定并重新进行 provider 侧验证。官方服务只允许同一机器人存在一条长连接，因此相同 bot id 不能在两个进程中同时运行。群聊、附件、引用、语音、命令和明确的会话轮换仍不支持。

## 测试

身份测试钉住传输 id 校验。SQLite 测试钉住账号唯一性、激活、永久 bot 所有权、绑定/所有权成对发布、回滚、active 复用、回执幂等、冲突重放拒绝、精确路由身份、终态转换和待恢复查询。会话测试钉住渠道 Session 复用、并发 `runTurn()` 共享、精确持久轮次选择和待处理消息恢复。渠道测试让官方 SDK 连接真实本地 WebSocket server 与真实 SQLite provider，证明 pending 验证、认证、进度/最终帧、FIFO 准入、重复 `msgid` 只运行一个模型轮次、两个回调 request id 都获得最终回复，以及群聊在 Agent 准入前被拒绝。Web 测试证明已认证员工路由、一次性验证码展示、操作方法和 secret 不回显。

Linux 活体验证必须补充真实企微认证、两个机器人、两名员工、运行中与已完成重复帧、强制重连、每个回执状态下的进程重启、停用/未绑定身份、FIFO 并发、跨租户探针和零残留进程。

## 相关记录

[集中式企业员工助理提案](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md)负责更广泛的 Web、扩展市场、管理员和部署设计。[企业 fork 集成决策](../process/2026-08-20-corporate-fork-upstream-integration.md)负责功能分支与精确 OID 验证策略。
