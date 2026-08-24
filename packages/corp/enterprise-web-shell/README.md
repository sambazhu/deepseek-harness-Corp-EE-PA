# dsh-enterprise-web-shell

English | [中文](README.zh.md)

The browser plugin occupies the standard frame's `shell.overlay` slot with the authenticated employee name, a link to `/corp/wecom`, and a POST logout form. It reads `/corp/auth/session` with same-origin credentials and renders nothing when the login is absent or the response is invalid. The server response contains employee identity and roles but no UMS token or credential.

## Model Experience

None, as the banner is browser presentation and never enters a Session.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The first banner shows the UMS login display name or the opaque `employeeId`; department labels require the directory-enrichment phase.
