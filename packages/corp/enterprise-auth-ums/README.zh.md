# dsh-enterprise-auth-ums

[English](README.md) | 中文

`ctx.enterpriseAuth` 的 UMS Provider。它提交 `grant_type=password`，把稳定的响应字段 `data.id` 映射为 `EnterpriseIdentitySubject`，并把 access token 只保留在 provider 运行时中，用于人员查询、部门树查询和退出。每次登录都从 `ctx.credentials` 解析 UMS client secret；token 不会进入目录或浏览器。

配置必须提供 `clientId` 和一种 UMS 认证地址形式。网关部署提供 `baseURL`，provider 从中派生 `/ums-service` 下的 token、logout、人员分页和根部门树 URL；直连节点部署同时提供完整的 `tokenEndpoint` 与 `logoutEndpoint` URL，并可增加完整的 `userEndpoint` 与 `departmentTreeEndpoint` 端点对。完整端点对优先于 `baseURL`。Config 字面值优先于启动环境快照；未提供的值分别从 `DSH_UMS_BASE_URL`、`DSH_UMS_TOKEN_ENDPOINT`、`DSH_UMS_LOGOUT_ENDPOINT`、`DSH_UMS_USER_ENDPOINT` 与 `DSH_UMS_DEPARTMENT_TREE_ENDPOINT` 解析。

网关：

```yaml
baseURL: http://ums-gateway.example:8435
```

直连节点：

```yaml
tokenEndpoint: http://ums-node.example:10020/oauth/token
logoutEndpoint: http://ums-node.example:10020/oauth/logout
userEndpoint: http://ums-node.example:10020/sys/user/v1/page
departmentTreeEndpoint: http://ums-node.example:10020/sys/dept/v1/list/tree/0
```

每个端点只接受单行的 HTTP 或 HTTPS 绝对 URL。每组完整端点必须成对配置；地址配置非法时插件拒绝装载。Provider 会按文档要求把 `clientId` 同时作为 `sysCode` 发送。`providerId` 默认为 `ums`，`clientSecretRef` 默认为 `UMS_CLIENT_SECRET`，`timeoutMs` 默认为 10000，`profilePageSize` 默认为 100。

认证完成后，已配置的资料端点按账号查询人员，精确选择 `id` 等于认证 `data.id` 的记录，再从根部门树解析该人员的部门。查询成功时返回标准化的根到叶 `departmentPath`。人员或部门查询失败时只记录不含凭据的诊断并省略新快照，认证仍可继续，因此已有目录资料保持不变。

UMS 非零 `err_code` 和 `err_msg` 原样保留在 `EnterpriseAuthenticationError` 中。网络失败和格式错误的成功响应使用稳定的 Harness 分类。诊断信息绝不包含密码、client secret 或 access token。

## Model Experience

无，因为 UMS 凭据与 token 始终保留在 Host 认证 provider 中。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- Provider 实现 UMS 密码登录、员工资料查询和退出，不暴露 token 刷新或 OA 登录。
- UMS 错误码含义在部署提供稳定映射表前保留为提供方原始文本。
