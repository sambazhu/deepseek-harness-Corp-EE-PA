# Agent Note: Corporate fork upstream integration

Status: implemented

English | [中文](2026-08-20-corporate-fork-upstream-integration.zh.md)

## Problem

The corporate fork adds deployment and provider behavior while the official repository is in technical preview and changes quickly. Putting those changes on the official mirror makes every upstream refresh a two-sided integration. Stacking unrelated customizations makes one feature's conflicts, tests, and history propagate into every later feature. Deploying a moving integration branch also makes a Linux result impossible to tie to one reproducible source revision.

## Decision

The fork separates official tracking, customization, integration, and live verification.

- `upstream/master` is the official source. `origin/master` contains no corporate commits and advances only by fast-forward from it.
- Each `feat/*` branch owns one independent customization. A dependency between feature branches exists only when the code requires it and uses the repository's official stacked-PR workflow.
- `corp/integration` merges the selected feature heads and owns fork-specific process records. Product code is not developed directly on it.
- Upstream changes are assessed before integration. Each feature is refreshed and verified independently, then `corp/integration` is rebuilt or merge-forwarded from those reviewed heads.
- Linux live validation deploys an exact integration commit OID. A `corp-verified-*` tag identifies that OID only after the recorded live checks pass.

The repeatable commands, stopping conditions, evidence record, and default cadence live in the [`dsh-sync-corporate-fork` skill](../../../skills/dsh-sync-corporate-fork/SKILL.md). The default cadence fetches and reports upstream changes daily, refreshes the mirror for each release candidate or at least weekly, integrates only after manual semantic review, and deploys only a fixed candidate OID.

Published feature history may use merge-forward or rebase under the [repository history decision](2026-08-02-native-github-stacks-and-optional-rebases.md). A rewritten remote feature uses an exact lease; `origin/master` is never rewritten to repair divergence.

## Verification

Every mirror refresh proves that the old `origin/master` is an ancestor of the selected `upstream/master` and verifies the pushed OID. Every feature refresh records its old and new base, conflicts, semantic compatibility findings, and relevant local checks. `corp/integration` runs the checks selected for the combined diff through the [pre-push workflow](../../../skills/dsh-pre-push-checks/SKILL.md).

Linux validation records the exact OID and sanitized environment facts, exercises startup, upgrade, real provider paths, persistence, concurrent use, tenant isolation, resource ceilings, failure behavior, and rollback, and leaves a failed candidate untagged.

## Alternatives considered

**Merge corporate changes into `origin/master`.** Rejected because the official mirror would diverge and every upstream refresh would mix source tracking with product integration.

**Accumulate unrelated work on the newest feature branch.** Rejected because a provider change and a deployment-hardening change then share conflict resolution, review scope, and publication history without a code dependency.

**Automatically merge every upstream update into `corp/integration`.** Rejected because a clean textual merge cannot establish compatibility with renamed packages, changed extension points, persistence changes, or deployment assumptions.

**Deploy the current integration branch head.** Rejected because a moving ref cannot prove which source revision produced a Linux result or provide a stable rollback target.

## Consequences

The fork maintains more refs and performs feature-level review before assembling a candidate. In return, the official mirror stays fast-forwardable, unrelated conflicts remain isolated, each customization has a reviewable diff, and every live result and rollback target names immutable source content.
