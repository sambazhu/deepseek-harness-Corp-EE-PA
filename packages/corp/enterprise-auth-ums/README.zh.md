# dsh-enterprise-auth-ums

[English](README.md) | 中文

`ctx.enterpriseAuth` 的 UMS Provider。它向 `/ums-service/oauth/token` 提交 `grant_type=password`，把稳定的响应字段 `data.id` 映射为 `EnterpriseIdentitySubject`，并把 access token 只保留在返回的退出能力内部。每次登录都从 `ctx.credentials` 解析 UMS client secret。

配置必须提供网关 `baseURL` 和 `clientId`；provider 会按文档要求把该客户端 id 同时作为 `sysCode` 发送。`providerId` 默认为 `ums`，`clientSecretRef` 默认为 `UMS_CLIENT_SECRET`，`timeoutMs` 默认为 10000。部署无需重新构建包即可选择 UAT 或 PROD 网关。

UMS 非零 `err_code` 和 `err_msg` 原样保留在 `EnterpriseAuthenticationError` 中。网络失败和格式错误的成功响应使用稳定的 Harness 分类。诊断信息绝不包含密码、client secret 或 access token。

## Model Experience

无，因为 UMS 凭据与 token 始终保留在 Host 认证 provider 中。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- Provider 只实现 UMS 密码登录和退出，不暴露 token 刷新或 OA 登录。
- UMS 错误码含义在部署提供稳定映射表前保留为提供方原始文本。
