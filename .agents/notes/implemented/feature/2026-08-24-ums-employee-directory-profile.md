# Agent Note: UMS employee and department profile synchronization

Status: implemented

English | [中文](2026-08-24-ums-employee-directory-profile.zh.md)

## Problem

The enterprise Web workbench can authenticate an employee through UMS but initially retains only the login label. Its requested greeting needs reliable level-one and level-two department labels, and later administration needs the complete organization path. The UMS login response contains a stable user id and one leaf department label, while the personnel and department-tree endpoints contain the fuller presentation data.

Department metadata must not become authorization. A stale or malformed profile response cannot change `employeeId`, roles, identity bindings, assistant ownership, or workspace routing. Coupling successful authentication to both optional profile endpoints would also make a directory outage prevent employees from using an otherwise healthy login service.

## Decision

Extend the UMS provider grant with an optional normalized `EnterpriseEmployeeProfile`. After a successful password grant, the provider uses the access token internally to query the personnel page by account and then selects only the record whose `id` exactly equals the authenticated login `data.id`. When that record has a department, the provider queries the root department tree and constructs a root-to-leaf path of branded department ids, labels, and positive provider hierarchy levels. The token remains inside the provider and its logout closure; it never enters the grant profile, directory, browser, diagnostics, or model input.

A gateway `baseURL` derives the standard token, logout, personnel, and root-tree paths. Direct-node deployments may configure complete authentication and profile endpoint pairs. Each pair validates as single-line absolute HTTP or HTTPS URLs at plugin load, and complete endpoints take precedence over derived paths.

Add `getEmployeeProfile()` and `syncEmployeeProfile()` to `ctx.enterpriseDirectory`. The SQLite provider stores the last complete snapshot in a separate `employee_profiles` table. A write requires an active employee and the exact authenticated `(providerId, subjectId)` binding to that employee. Profile writes do not update the employee role, lifecycle, identity binding, assistant assignment, Session ownership, or workspace. The pre-release database schema advances to version 4 and rejects older databases instead of migrating them silently.

The Web authentication Consumer synchronizes a supplied snapshot after principal resolution and before publishing the browser login. If personnel lookup, tree lookup, provider response validation, or transport fails, the UMS provider logs a credential-free warning and omits the snapshot; authentication continues and the previous durable snapshot remains unchanged. A verified snapshot that is present but contains no optional values is still complete and replaces the previous profile.

The browser authentication-status response contains the display name and complete department path, but excludes email, provider ids, access tokens, and credentials. The employee banner renders hierarchy levels one and two when present and falls back to the employee label or opaque id. Organization metadata is not added to Session history or model context.

## Alternatives considered

**Use only the leaf department fields in the login response.** Rejected because they cannot reliably supply level-one and level-two labels or the full path needed by later administration.

**Query UMS on every browser request.** Rejected because it adds external latency and token dependence to the request guard, and discards the last known profile during a temporary UMS outage.

**Put department values in the principal or roles.** Rejected because those values are presentation metadata, while the principal is the authorization result owned by the corporate directory.

**Reject login when profile enrichment fails.** Rejected because optional organization data should not couple authentication availability to personnel and department-tree availability.

## Consequences

Every successful login can refresh employee presentation data without changing authorization. The workbench can show the requested first two department levels, and the future administrator view can read the complete path and synchronization timestamp from the corporate directory. A transient profile failure can leave display data stale until the next successful login; the absence of a new snapshot is therefore observable in provider warnings rather than represented as destructive empty data.

The first implementation synchronizes on login rather than running a background directory job. It does not refresh UMS tokens, expose email to employees, map department membership to roles, or add organization data to the model-visible prompt.

## Testing

Provider tests pin gateway and direct endpoint selection, bearer use, exact stable-id matching, recursive hierarchy resolution, optional-field normalization, every profile failure class, and token non-exposure. SQLite tests pin schema version 4, durable reload, subject ownership, disabled and missing employees, complete replacement, validation limits, and authorization invariance. Web tests pin synchronization order, last-good retention, employee response fields, and missing-directory rejection. Browser tests pin level-one/level-two greetings, fallbacks, malformed response rejection, and unchanged account actions.

Exact-OID Linux validation must use real UAT UMS and a real browser, verify the four wire paths without recording field values, inspect the durable profile and unchanged authorization records, exercise a profile-endpoint failure over an existing snapshot, and record the real login-to-workbench greeting as the required GUI GIF.

## Related

[The centralized corporate employee assistant proposal](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md) owns the broader channel, extension-market, administration, and deployment design. [The corporate fork integration decision](../process/2026-08-20-corporate-fork-upstream-integration.md) owns feature-branch and exact-OID validation policy.
