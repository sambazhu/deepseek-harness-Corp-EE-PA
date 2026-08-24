# dsh-enterprise-web-auth

[English](README.md) | 中文

`ctx.enterpriseAuth` 与 `ctx.enterpriseDirectory` 的 Web Consumer。它在浏览器插件树启动前提供不依赖框架的 AD 登录页，把 UMS grant 保存在进程内，只向浏览器发送不透明的 HttpOnly SameSite Cookie，并在每个受保护请求上重新解析员工绑定和启用状态。退出操作先删除本地会话，再尝试调用 UMS logout。

`provisionUnknownEmployees` 默认为 `true`，首次登录时以原子事务创建内部员工及 UMS 身份绑定。Grant 携带完整员工资料时，Consumer 会验证该绑定并在发布浏览器 Session 前持久化快照。`sessionMaxAgeSeconds` 默认为 28800，并受 UMS grant 到期时间限制。`secureCookie` 为便于 UAT 直接使用 HTTP 而默认 `false`，生产 HTTPS 终止后必须启用。

HTTP guard 将未认证页面请求重定向到 `/corp/login`，并对 `/api` 返回 `authentication-required`。登录不存在、过期或被目录撤销时，`/corp/auth/session` 返回 HTTP 401 和 `authenticated: false`；认证成功的响应包含内部员工 id、角色、持久化显示姓名和部门路径，但绝不包含邮箱地址或 UMS token。静态前端和插件工件保持公开。upgrade 请求只有在当前登录有效时才进入 route 分发。

## Model Experience

无，因为下游企业会话 Consumer 发送模型输入前必须完成认证和员工状态检查。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 登录会话位于进程内，Host 重启后失效。
- 登录 Session 仍为进程内状态，不在水平扩展的 Host 进程之间共享。
- 在配置稳定映射前，UMS 错误使用原始错误码和消息展示。
