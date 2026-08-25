# dsh-enterprise-directory

English | [中文](README.zh.md)

Service Definition for `ctx.enterpriseDirectory`. It owns employee lifecycle, non-authoritative employee profiles, external identity bindings, administrator profiles, employee-assistant assignments, immutable extension revisions, employee-owned external channel accounts, canonical workspaces, authoritative Session ownership, channel conversation bindings, and inbound delivery receipts.

`syncEmployeeProfile()` verifies that the authenticated subject belongs to the target employee before replacing display metadata; it never changes status, roles, assignments, workspaces, or Session ownership. `getEmployeeProfile()` returns the persisted display name, email, leaf department, root-to-leaf department path, source provider, and synchronization time.

`createEmployeeExtensionRevision()` atomically publishes a complete immutable installation snapshot with compare-and-swap against the assignment's current revision. Session reservations copy that revision id into authoritative ownership, so later installs do not change existing Session composition. `getEmployeeExtensionRevision()` returns the complete runtime snapshot required for cold resume.

Agent creation reserves ownership before unpublished setup. The returned capability commits synchronously at the Agent publication point or removes the exact reservation during rollback. Resume, prompt, list, cancel, inspect, export, and later attachment operations must resolve active ownership before touching Session data.

## Model Experience

None, as directory records are Host authorization and composition data, not prompt content.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- Each employee may own at most one account per channel. An activated channel account id keeps a permanent first owner after unbind so historical conversations cannot be transferred; a removed pending account leaves no permanent claim.
- Administrative audit events join this seam in their delivery phase.
