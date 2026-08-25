# dsh-enterprise-auth-ums

English | [中文](README.zh.md)

UMS provider for `ctx.enterpriseAuth`. It submits `grant_type=password`, maps the stable response `data.id` to an `EnterpriseIdentitySubject`, and retains the access token only inside provider runtime for personnel lookup, department-tree lookup, and logout. The UMS client secret is resolved from `ctx.credentials` for each login; tokens never enter the directory or browser.

Configuration requires `clientId` and one UMS authentication address form. A gateway deployment supplies `baseURL`; the provider derives token, logout, personnel-page, and root department-tree URLs under `/ums-service`. A direct-node deployment supplies both complete `tokenEndpoint` and `logoutEndpoint` URLs and may add the complete `userEndpoint` and `departmentTreeEndpoint` pair. Complete pairs take precedence over `baseURL`. Literal Config values take precedence over the launch-environment snapshot; omitted values resolve from `DSH_UMS_BASE_URL`, `DSH_UMS_TOKEN_ENDPOINT`, `DSH_UMS_LOGOUT_ENDPOINT`, `DSH_UMS_USER_ENDPOINT`, and `DSH_UMS_DEPARTMENT_TREE_ENDPOINT` respectively.

Gateway:

```yaml
baseURL: http://ums-gateway.example:8435
```

Direct node:

```yaml
tokenEndpoint: http://ums-node.example:10020/oauth/token
logoutEndpoint: http://ums-node.example:10020/oauth/logout
userEndpoint: http://ums-node.example:10020/sys/user/v1/page
departmentTreeEndpoint: http://ums-node.example:10020/sys/dept/v1/list/tree/0
```

Every endpoint accepts only a single-line absolute HTTP or HTTPS URL. Each complete endpoint pair must be configured together; an invalid address configuration rejects plugin loading. The provider sends `clientId` as the documented `sysCode`. `providerId` defaults to `ums`, `clientSecretRef` defaults to `UMS_CLIENT_SECRET`, `timeoutMs` defaults to 10000, and `profilePageSize` defaults to 100.

After authentication, configured profile endpoints query personnel by account, select the record whose `id` exactly equals the authenticated `data.id`, and resolve its department in the root tree. A successful query returns a normalized root-to-leaf `departmentPath`. A personnel or department lookup failure is logged without credentials and omits the new snapshot, allowing authentication to continue so an existing directory profile remains unchanged.

Nonzero UMS `err_code` and `err_msg` values are preserved on `EnterpriseAuthenticationError`. Network failures and malformed success payloads use stable Harness classifications. Passwords, client secrets, and access tokens never appear in diagnostics.

## Model Experience

None, as UMS credentials and tokens remain in the Host authentication provider.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The provider implements UMS password login, employee-profile lookup, and logout; token refresh and OA login are not exposed.
- UMS error-code interpretation remains provider-owned text until the deployment supplies a stable code table.
