# dsh-enterprise-directory-sqlite

English | [中文](README.zh.md)

SQLite provider for `ctx.enterpriseDirectory`. Schema version 5 owns a separate monotonic-schema database, validates its application identity before use, enables foreign keys and durable journaling, persists authenticated employee profile snapshots separately from authorization roles, atomically publishes immutable employee extension revisions, records one employee account per channel and permanent ownership after activation, atomically publishes channel bindings with Session ownership, and records inbound message processing through durable receipt transitions.

Assigning an assistant materializes `<tenantRoot>/<employeeId>/workspace` before the assignment row becomes visible. The tenant root, employee directory, and workspace must each be a real directory rather than a symbolic link or another file type; the employee directory and workspace are normalized to mode `0700`. Repeating an assignment repairs a missing canonical workspace, while a persisted assignment pointing outside the configured tenant root is rejected.

Startup reconciliation deletes only unpublished reservations with no materialized Session. If a pending reservation already has durable Session data, startup fails for operator reconciliation instead of guessing whether ownership committed.

## Model Experience

None, as the provider is a Host-only persistence implementation.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The pre-release schema has no migration path; any non-current version is rejected.
- The first provider is single-process. Its identifiers and compare-and-set rows leave room for leases when multi-process deployment is introduced.
