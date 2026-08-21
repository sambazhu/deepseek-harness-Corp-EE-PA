---
name: dsh-sync-corporate-fork
description: Use when syncing this corporate fork from the official deepseek-harness upstream, comparing an upstream release, refreshing independent enterprise feature branches or corp/integration, or preparing an exact-SHA Linux live-validation candidate. Do not use for vendor/ source synchronization.
---

# Sync the corporate fork

Keep the official mirror easy to update while containing enterprise conflict resolution and deployment risk. The [corporate fork integration decision](../../notes/implemented/process/2026-08-20-corporate-fork-upstream-integration.md) owns the branch policy; this skill owns the repeatable procedure.

## Preserve the branch roles

- `upstream/master` is the official source.
- `origin/master` contains no enterprise commits and moves only by fast-forward from `upstream/master`.
- Each `feat/*` branch contains one independent customization unless a real code dependency requires an official GitHub PR stack.
- `corp/integration` assembles the selected feature branches and corporate process records. Product changes enter it through feature merges.
- Linux validation uses an exact commit OID. Create a `corp-verified-*` tag only after that OID passes the recorded live checks.

Do not infer permission to push, rewrite a remote branch, create a tag, or change a deployment. Obtain the authority required by the current request before each external mutation.

## Refresh the official mirror

1. Require a clean worktree. Record the current OIDs of `origin/master`, every affected feature branch, and `corp/integration` before changing refs.
2. Fetch `origin` and `upstream` with pruning and fetch upstream tags.
3. Require `git merge-base --is-ancestor origin/master upstream/master`. If this fails, stop: the mirror diverged and must not be overwritten or merged automatically.
4. Review `origin/master..upstream/master` by first-parent merges, release tags, changed top-level areas, package moves, schema or durable-format changes, Agent Notes, and deployment/security changes.
5. Fast-forward local `master` to `upstream/master`. Run the selected evidence from [`dsh-pre-push-checks`](../dsh-pre-push-checks/SKILL.md), then push `master` normally and verify the live OID.

Fetch and comparison may run more often than integration. A practical default for a technical-preview upstream is a daily change report and a mirror refresh for each release candidate or at least weekly.

## Refresh customizations independently

Update each feature in an isolated worktree or temporary branch before touching its published ref. Compare the feature against both its old base and the new `origin/master`; inspect semantic changes even when Git reports no textual conflict.

Use merge-forward for shared or reviewed branches when retaining the completed conflict-resolution checkpoint matters. Rebase is acceptable for an independently owned branch when compact history is worth the rewrite; record the live remote OID first and publish only with the exact `--force-with-lease=<branch>:<oid>` required by [`dsh-pre-push-checks`](../dsh-pre-push-checks/SKILL.md). Never use raw `--force`.

Resolve generated catalogs and bilingual pairing records from their owning sources and generators. Do not carry an unrelated feature's generated entries into another feature merely to settle a conflict. Run `git range-diff` or an equivalent old-versus-new patch comparison after a rebase or reconstruction.

For each feature, record:

- the old and new base OIDs;
- textual conflicts and their resolution;
- upstream behavior that replaces or invalidates customization;
- changed configuration, persistence, security, and deployment assumptions;
- checks run and any evidence still pending.

## Assemble and publish the candidate

Merge only refreshed feature heads into `corp/integration`, preserving feature identity with merge commits. Re-run the change-scope report against the live `origin/master`, then select combined evidence through [`dsh-pre-push-checks`](../dsh-pre-push-checks/SKILL.md). A successful merge command is not verification.

Stop publication when a remote OID moved, a conflict lacks an owning-source resolution, a required check fails, or the combined behavior remains ambiguous. Keep the last verified integration OID available while repairing a candidate.

## Validate on Linux

Deploy the exact candidate OID, not a moving branch name. Record the OID, upstream release, Node and pnpm versions, deployment profile, relevant host isolation capabilities, and sanitized check results. Exercise startup and upgrade, real provider paths, persistence and restart, concurrent employees, cross-tenant file/process/environment/credential isolation, resource ceilings, failure behavior, and rollback.

When the candidate changes Linux sandboxing or multi-tenant hardening, run the repository's focused live suite exactly as `pnpm run test:e2e packages/sandbox/sandbox-local/tests/bwrap.e2e.ts` and require every case to execute rather than skip. Do not insert `--` before the file path: the current script would pass it through to Vitest and lose the intended single-file selection.

A failed live check leaves the candidate untagged and `corp/integration` available for repair. After every required live check passes, create and push a `corp-verified-<date>.<sequence>` tag at the tested OID and verify the remote tag target.
