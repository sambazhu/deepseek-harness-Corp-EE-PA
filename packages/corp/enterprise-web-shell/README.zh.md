# dsh-enterprise-web-shell

[English](README.md) | 中文

浏览器插件在原 frame 的 `shell.overlay` slot 中显示经过认证的员工姓名、可用的一级与二级部门标签、`/corp/extensions` 与 `/corp/wecom` 链接，以及 POST 退出表单。它使用同源凭据读取 `/corp/auth/session`，登录不存在或响应无效时不渲染内容。服务端响应包含员工身份与展示资料，不包含 UMS token 或凭据。

## 模型体验

无，因为身份条只属于浏览器展示，永远不会进入 Session。

#### 对 KV Cache 的影响

无。

## 已知限制与暂缓事项

- 身份条只展示一级和二级层级；目录保留完整的根到叶部门路径，供后续管理视图使用。
