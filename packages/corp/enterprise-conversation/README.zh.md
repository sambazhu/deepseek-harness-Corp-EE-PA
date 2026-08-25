# dsh-enterprise-conversation

[English](README.md) | 中文

`ctx.enterpriseConversations` 是企业部署中唯一可以创建、恢复、提示、取消或列举员工 Session 的服务。每个方法都接收可信 `EnterprisePrincipal`，解析目录中的权威所有权，并在接触 Agent 或持久化 Session 之前拒绝跨员工 id。

创建流程先通过 `ctx.enterpriseModelPolicies` 解析所有权记录的模型策略，再预留所有权，在未发布 Agent 的 setup 中挂载记录的 preset 和 provider/model 选择，并在同步发布点提交预留。渠道解析会把外部会话绑定和 Session 所有权作为一个事务预留。`runTurn()` 接纳调用方选定的持久 `MessageId`，把完整日志轮次与该输入精确关联，并在重试时复用已提交或待处理工作。恢复流程要求有效所有权，并拒绝所有权的工作区或 preset 与持久化 Session header 不一致的情况。服务停止时会排空自己创建的 Agent handle。

## 模型体验

### 员工提示

#### 模型看到的内容

员工提交的原始文本成为普通 `UserMessage`。企业身份、角色、所有权、模型策略 id 和工作区权限都不会成为模型可见内容。

#### Token 影响

每次接受提示都会新增一条普通用户消息；该服务不添加其他模型上下文。

#### KV Cache 影响

该服务不添加提示词前缀，因此自身不会使 KV cache 失效。

## 已知限制与后续工作

- 第一版 API 接受文本 follow-up，并返回所选已完成轮次的最后一条助理文本。渠道适配器负责附件、格式、投递和重试策略。
- Agent 发布前会挂载所有权记录中的扩展 revision。revision 缺失或扩展运行时不可用会使 setup 失败并回滚所有权预留。
