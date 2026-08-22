# dsh-enterprise-auth-ums

English | [中文](README.zh.md)

UMS provider for `ctx.enterpriseAuth`. It submits `grant_type=password` to `/ums-service/oauth/token`, maps the stable response `data.id` to an `EnterpriseIdentitySubject`, and retains the access token only inside the returned logout capability. The UMS client secret is resolved from `ctx.credentials` for each login.

Configuration requires the gateway `baseURL` and `clientId`; the provider sends that client id as the documented `sysCode`. `providerId` defaults to `ums`, `clientSecretRef` defaults to `UMS_CLIENT_SECRET`, and `timeoutMs` defaults to 10000. Deployment chooses the UAT or PROD gateway without rebuilding the package.

Nonzero UMS `err_code` and `err_msg` values are preserved on `EnterpriseAuthenticationError`. Network failures and malformed success payloads use stable Harness classifications. Passwords, client secrets, and access tokens never appear in diagnostics.

## Model Experience

None, as UMS credentials and tokens remain in the Host authentication provider.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The provider implements only UMS password login and logout; token refresh and OA login are not exposed.
- UMS error-code interpretation remains provider-owned text until the deployment supplies a stable code table.
