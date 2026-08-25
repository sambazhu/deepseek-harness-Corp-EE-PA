# corp/ — 集中式企业员工助理

[English](README.md) | 中文

企业控制平面包把员工身份和 Host 授权保留在上游 Session 格式与 Agent loop 之外。渠道适配器先把已认证外部身份解析为内部 principal，再使用会话服务，不直接驱动 Agent 或 Session 持久化。

可部署的 [`corporate` profile 组合包](../bundle/corporate-employee/README.md)把这些包与标准 Web 应用组装在一起，并负责完整的安装依赖闭包。

| 包 | 职责 | ctx key |
|---|---|---|
| [`enterprise-identity/`](enterprise-identity/README.md) | 不透明内部 id、外部身份元组和可信 principal 值 | — |
| [`enterprise-auth/`](enterprise-auth/README.md) | 企业密码认证服务定义 | `enterpriseAuth` |
| [`enterprise-auth-ums/`](enterprise-auth-ums/README.md) | UMS 密码模式认证 provider | `enterpriseAuth` |
| [`enterprise-directory/`](enterprise-directory/README.md) | 员工目录与权威 Session 所有权服务定义 | `enterpriseDirectory` |
| [`enterprise-directory-sqlite/`](enterprise-directory-sqlite/README.md) | 独立单调 schema SQLite 目录 provider | `enterpriseDirectory` |
| [`employee-extension-market/`](employee-extension-market/README.md) | 企业准入 MCP/Skill 目录与员工不可变安装修订 | `employeeExtensionMarket` |
| [`enterprise-extension-market-web/`](enterprise-extension-market-web/README.md) | 经过认证的员工 MCP/Skill 市场操作页 | `employeeExtensionMarketWeb` |
| [`enterprise-model-policy/`](enterprise-model-policy/README.md) | 管理员模型策略解析 provider | `enterpriseModelPolicies` |
| [`enterprise-conversation/`](enterprise-conversation/README.md) | 经授权的企业 Agent 与 Session 生命周期 Consumer | `enterpriseConversations` |
| [`channel-wecom/`](channel-wecom/README.md) | 企业微信智能机器人私聊传输、持久回执与 FIFO 路由 | `enterpriseWecomChannels` |
| [`enterprise-web-auth/`](enterprise-web-auth/README.md) | 服务端企业 Web 登录 Session 与请求守卫 | `enterpriseWebSessions` |
| [`enterprise-web-workbench/`](enterprise-web-workbench/README.md) | 面向员工的标准 Web 工作台授权门面 | `enterpriseWebWorkbench` |
| [`enterprise-web-shell/`](enterprise-web-shell/README.md) | 标准 Web shell 中的员工身份、企微绑定与退出控件 | — |
| [`enterprise-wecom-web/`](enterprise-wecom-web/README.md) | 员工自助企微机器人绑定页面 | `enterpriseWecomWeb` |
