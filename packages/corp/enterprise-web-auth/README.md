# dsh-enterprise-web-auth

English | [中文](README.zh.md)

Web Consumer for `ctx.enterpriseAuth` and `ctx.enterpriseDirectory`. It serves a framework-free AD login page before the browser plugin tree boots, stores UMS grants in process memory, sends only an opaque HttpOnly SameSite cookie to the browser, and re-resolves the employee binding and active status on every guarded request. Logout removes the local session before attempting UMS logout.

`provisionUnknownEmployees` defaults to `true` and atomically creates the internal employee plus UMS identity binding on first login. When the grant carries a complete employee profile, the Consumer verifies that binding and persists the snapshot before publishing the browser session. `sessionMaxAgeSeconds` defaults to 28800 and is capped by the UMS grant expiry. `secureCookie` defaults to `false` for direct UAT HTTP access and must be enabled behind production HTTPS termination.

The HTTP guard redirects unauthenticated page requests to `/corp/login` and returns `authentication-required` for `/api`. `/corp/auth/session` returns HTTP 401 with `authenticated: false` when the login is absent, expired, or revoked by the directory; an authenticated response includes the internal employee id, roles, persisted display name, and department path, but never the email address or UMS token. Static frontend and plugin artifacts remain public. Upgrade requests require a current login before route dispatch.

## Model Experience

None, as authentication and employee status checks complete before a downstream enterprise conversation Consumer may send model input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- Login sessions are process-local and become invalid after a Host restart.
- Login sessions remain process-local and are not shared between horizontally scaled Host processes.
- UMS errors are displayed using their original code and message until a stable mapping is configured.
