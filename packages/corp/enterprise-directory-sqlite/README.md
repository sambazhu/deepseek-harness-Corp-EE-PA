# dsh-enterprise-directory-sqlite

English | [中文](README.zh.md)

SQLite provider for `ctx.enterpriseDirectory`. Schema version 4 owns a separate monotonic-schema database, validates its application identity before use, enables foreign keys and durable journaling, persists authenticated employee profile snapshots separately from authorization roles, records one employee account per channel and permanent ownership after activation, derives each assignment workspace as `<tenantRoot>/<employeeId>/workspace`, atomically publishes channel bindings with Session ownership, and records inbound message processing through durable receipt transitions.

Startup reconciliation deletes only unpublished reservations with no materialized Session. If a pending reservation already has durable Session data, startup fails for operator reconciliation instead of guessing whether ownership committed.

## Model Experience

None, as the provider is a Host-only persistence implementation.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The pre-release schema has no migration path; any non-current version is rejected.
- The first provider is single-process. Its identifiers and compare-and-set rows leave room for leases when multi-process deployment is introduced.
