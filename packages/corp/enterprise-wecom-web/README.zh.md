# dsh-enterprise-wecom-web

[English](README.md) | 中文

`ctx.enterpriseWecomWeb` 在 `/corp/wecom` 提供经过认证的员工自助页面。员工输入一个个人企业微信 AI 机器人的 Bot ID 和 secret，再在企业微信中私聊该机器人并发送页面显示的一次性 `绑定 <code>` 命令。页面支持重试连接、重新生成验证码和解除绑定；不能查看或管理其他员工的账号。

服务通过 `ctx.enterpriseWebSessions` 解析每个请求，并把账号状态委托给 `ctx.enterpriseWecomChannels`。Secret 只是本次表单操作的值，经凭据 provider 写入，绝不会重新呈现给浏览器。页面使用服务端渲染表单，无需浏览器 JavaScript。

## 模型体验

无，因为绑定数据和验证命令属于 Host 授权状态，不会进入 Agent Session。

#### 对 KV Cache 的影响

该页面不向模型请求贡献内容，因此不会改变缓存前缀。

## 已知限制与后续工作

- 第一版页面通过 `/corp/wecom` 直接访问；后续企业导航外壳会把它与员工 MCP、skill 管理页面连接起来。
- 替换 secret 必须先解除绑定，再重新进行 provider 侧验证。
