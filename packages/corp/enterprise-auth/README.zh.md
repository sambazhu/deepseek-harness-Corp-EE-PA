# dsh-enterprise-auth

[English](README.md) | 中文

企业认证 Service Definition（`ctx.enterpriseAuth`）。可信渠道提交仅用于本次操作的凭据，获得已认证外部主体、可选的非权威员工资料以及退出能力。Provider token 保留在 grant 实现内部，不进入浏览器载荷、Harness Session 事件或模型输入。

`authenticatePassword()` 通过 `EnterpriseAuthenticationError` 区分提供方拒绝、提供方不可用、无效响应和部署凭据缺失。提供方拒绝可以携带原始提供方错误码和消息，使渠道在管理员提供稳定映射前保留 UMS 诊断。

## Model Experience

无，因为员工会话必须在认证完成后再授权或创建。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 首个 Consumer 使用密码认证。以后可以增加重定向式单点登录操作，而不改变 `employeeId` 或身份绑定。
- Grant 是进程拥有的能力；持久 Web 登录会话需要自行定义重启行为。
