# dsh-enterprise-auth-ums

English | [中文](README.zh.md)

UMS provider for `ctx.enterpriseAuth`. It submits `grant_type=password`, maps the stable response `data.id` to an `EnterpriseIdentitySubject`, and retains the access token only inside the returned logout capability. The UMS client secret is resolved from `ctx.credentials` for each login.

Configuration requires `clientId` and one UMS address form. A gateway deployment supplies `baseURL`; the provider derives `/ums-service/oauth/token` and `/ums-service/oauth/logout`. A direct-node deployment supplies both complete `tokenEndpoint` and `logoutEndpoint` URLs. The complete pair takes precedence when `baseURL` is also present, so changing deployment topology requires configuration only.

Gateway:

```yaml
baseURL: http://ums-gateway.example:8435
```

Direct node:

```yaml
tokenEndpoint: http://ums-node.example:10020/oauth/token
logoutEndpoint: http://ums-node.example:10020/oauth/logout
```

`baseURL`, `tokenEndpoint`, and `logoutEndpoint` accept only single-line absolute HTTP or HTTPS URLs. The complete endpoints must be configured together; an invalid address configuration rejects plugin loading. The provider sends `clientId` as the documented `sysCode`. `providerId` defaults to `ums`, `clientSecretRef` defaults to `UMS_CLIENT_SECRET`, and `timeoutMs` defaults to 10000.

Nonzero UMS `err_code` and `err_msg` values are preserved on `EnterpriseAuthenticationError`. Network failures and malformed success payloads use stable Harness classifications. Passwords, client secrets, and access tokens never appear in diagnostics.

## Model Experience

None, as UMS credentials and tokens remain in the Host authentication provider.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The provider implements only UMS password login and logout; token refresh and OA login are not exposed.
- UMS error-code interpretation remains provider-owned text until the deployment supplies a stable code table.
