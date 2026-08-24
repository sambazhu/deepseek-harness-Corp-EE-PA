# Agent Note: Browser-local welcome acknowledgement

Status: implemented

English | [中文](2026-08-24-browser-local-welcome-acknowledgement.zh.md)

## Problem

The centralized employee workbench denies deployment settings mutations, but the mandatory internal-testing notice attempted to record Continue through `settings.mutate`. The write refusal left the modal open and the application root inert, so an authenticated employee could not reach an otherwise authorized workbench. A deployment-wide acknowledgement also cannot represent individual browsers when many employees share one Harness home.

## Decision

`ui-settings-models` stores the exact acknowledged copy version under `dsh.ui-onboarding.welcomeNoticeVersion` in browser `localStorage`. Only Continue writes it. Loading compares exact equality, so a materially revised `WELCOME_NOTICE_VERSION` presents the notice once again for that browser profile.

A storage read or write failure falls back to the welcome store's process memory. Continue therefore always transfers onboarding ownership and removes the inert modal for the current page, while a later reload may present the notice again. This is presentation state, not authentication, authorization, consent, or deployment configuration.

The Host `ui-onboarding` settings registration and its unused package dependencies are absent. Employee settings and credential methods retain their blanket administrator-managed refusal; the fix adds no namespace exception and no employee-controlled server write.

## Alternatives considered

**Allow employee writes to the `ui-onboarding` namespace.** Rejected because the settings document belongs to the deployment. The exception would weaken a simple authorization rule, and one employee's write would suppress the notice for every employee using the same Harness home.

**Persist acknowledgement per employee in the enterprise directory.** Rejected because the notice is browser presentation state with no server-side authorization consequence. A directory field and migration would add durable identity data for a fact that only controls local modal display.

**Keep acknowledgement process-local for every browser.** Rejected because ordinary reloads would repeatedly interrupt the user even when browser storage is available. Process memory remains only the failure fallback.

## Consequences

Loopback, remote, and enterprise browsers use one acknowledgement rule. Focused store and component tests cover exact-version reads, explicit writes, unavailable storage, refused storage, modal release, and pre-acknowledged loading. Browser scenarios seed local storage only when the welcome notice is outside their scope; onboarding scenarios prove that observation alone does not persist, Continue survives reload, and an older version presents the notice again.

The acknowledgement follows the browser origin and profile rather than `$DSH_HOME` or `employeeId`. Shared browser profiles share the display decision. A settings document that still contains the removed `ui-onboarding` section is an unsupported pre-release format and must be removed before that document can load.
