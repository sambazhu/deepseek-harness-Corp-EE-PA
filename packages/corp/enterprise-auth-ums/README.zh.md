# dsh-enterprise-auth-ums

[English](README.md) | 中文

`ctx.enterpriseAuth` 的 UMS Provider。它提交 `grant_type=password`，把稳定的响应字段 `data.id` 映射为 `EnterpriseIdentitySubject`，并把 access token 只保留在返回的退出能力内部。每次登录都从 `ctx.credentials` 解析 UMS client secret。

配置必须提供 `clientId` 和一种 UMS 地址形式。网关部署提供 `baseURL`，provider 从中派生 `/ums-service/oauth/token` 和 `/ums-service/oauth/logout`；直连节点部署同时提供完整的 `tokenEndpoint` 和 `logoutEndpoint` URL。`baseURL` 与完整端点对同时存在时以完整端点为准，因此切换部署拓扑只需修改配置。

网关：

```yaml
baseURL: http://ums-gateway.example:8435
```

直连节点：

```yaml
tokenEndpoint: http://ums-node.example:10020/oauth/token
logoutEndpoint: http://ums-node.example:10020/oauth/logout
```

`baseURL`、`tokenEndpoint` 和 `logoutEndpoint` 只接受单行的 HTTP 或 HTTPS 绝对 URL。两个完整端点必须同时配置；地址配置非法时插件拒绝装载。Provider 会按文档要求把 `clientId` 同时作为 `sysCode` 发送。`providerId` 默认为 `ums`，`clientSecretRef` 默认为 `UMS_CLIENT_SECRET`，`timeoutMs` 默认为 10000。

UMS 非零 `err_code` 和 `err_msg` 原样保留在 `EnterpriseAuthenticationError` 中。网络失败和格式错误的成功响应使用稳定的 Harness 分类。诊断信息绝不包含密码、client secret 或 access token。

## Model Experience

无，因为 UMS 凭据与 token 始终保留在 Host 认证 provider 中。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- Provider 只实现 UMS 密码登录和退出，不暴露 token 刷新或 OA 登录。
- UMS 错误码含义在部署提供稳定映射表前保留为提供方原始文本。
