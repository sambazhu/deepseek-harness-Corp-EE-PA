# dsh-enterprise-auth

English | [中文](README.zh.md)

Service Definition for corporate authentication (`ctx.enterpriseAuth`). A trusted channel submits operation-local credentials and receives an authenticated external subject, optional non-authoritative employee profile, and a logout capability. Provider tokens remain inside the grant implementation and never cross into browser payloads, Harness Session events, or model input.

`authenticatePassword()` distinguishes provider rejection, provider unavailability, invalid responses, and missing deployment credentials through `EnterpriseAuthenticationError`. A provider rejection may carry the original provider code and message so a channel can preserve the UMS diagnostic until an administrator supplies a stable mapping.

## Model Experience

None, as authentication completes before an employee conversation is authorized or created.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The first Consumer uses password authentication. Redirect-based SSO can add another provider operation without changing `employeeId` or identity bindings.
- Grants are process-owned capabilities; a durable Web login session must define its own restart behavior.
