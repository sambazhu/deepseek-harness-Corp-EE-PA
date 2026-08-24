# dsh-enterprise-web-workbench

[English](README.md) | 中文

`ctx.enterpriseWebWorkbench` 通过员工范围的 `ApiProxy` 暴露 Harness 原 Web 界面。它经 `ctx.enterpriseWebSessions` 解析不透明企业登录 cookie，重新检查目录 principal 仍为 active，并从持久化企业归属派生每项 Session 操作。一次请求 scope 注册同时覆盖普通 HTTP API 方法、API Gateway interceptor 和两条 WebSocket 事件流。

Web 新会话使用配置的管理员 `assistantProfileId`，并通过 `ctx.enterpriseConversations` 以 `channelId=web` 创建。工作台合成一个员工工作区，并列出该员工的 Web 与企微 Session。企微历史可以读取，但所有变更与交互应答都会被拒绝。Subagent 后代继承其根 Session 的员工和渠道访问属性。

员工不能使用 Host 文件操作、设置和凭据写入、模型发现、preset 编写、工作区变更、Session 分叉和归档以及 API Gateway Remote 端点。原界面收到空的管理员配置目录和唯一获分配 preset；即使客户端忽略禁用控件，Host 检查仍是权限权威。

## 配置

- `assistantProfileId` — 必填，分配给本 Web 工作台员工的管理员 profile UUID。

## 模型体验

间接影响来自 Web 提示词使用的企业 preset 与模型策略；该包不增加模型可见内容。

#### 对 KV Cache 的影响

无；员工身份、归属和渠道元数据始终属于 Host 授权状态。

## 已知限制与暂缓事项

- Session 搜索先委托现有的有界搜索再删除未授权行，因此 `hasMore` 仍是底层全局范围的细化提示。
- 在每个 API Gateway Remote 端点具有员工资源策略前，这些端点全部拒绝。
- 部门展示数据由后续 UMS 目录补全 provider 负责。
