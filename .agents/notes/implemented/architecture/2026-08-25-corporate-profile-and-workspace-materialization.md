# Agent Note: corporate profile composition and workspace materialization

Status: implemented

English | [中文](2026-08-25-corporate-profile-and-workspace-materialization.zh.md)

## Problem

The enterprise packages had only been mounted through deployment-specific patch overlays. That left the corporate browser plugin outside the selected profile's installation dependency closure, so the Web client could omit employee controls even though the Host plugin was present. Deployments also needed to add a logger exporter separately for runtime warnings. The directory recorded a canonical employee workspace path without creating it, so the first sandboxed command could fail before the sandbox runner started.

## Decision

Ship `@deepseek-ai/dsh-corporate-employee` as the third layer of a new installation-owned `corporate` profile after `dsh-base` and `dsh-web-app`. The bundle inserts the UMS, directory, model-policy, authorized-conversation, employee Web, and WeCom rows plus a console logger exporter. Its manifest directly declares every mounted Host and browser package, making the installation fallback an authoritative resolver closure for both planes. Deployment-varying endpoints, credential references, tenant root, assistant profile, and model selection remain Loader configuration values supplied by the launch environment or a higher patch layer.

The SQLite directory provider materializes `<tenantRoot>/<employeeId>/workspace` inside assistant assignment before publishing a new assignment row. The tenant root, employee directory, and workspace must be real directories rather than symbolic links or other file types. The employee directory and workspace are normalized to mode `0700`. Repeating an existing assignment recreates a missing canonical workspace, while a stored path outside the current tenant root fails closed. Filesystem failure aborts the surrounding database transaction, so no unusable assignment becomes visible.

## Alternatives considered

**Keep a deployment-only overlay.** Rejected because a patch row does not install its named package, and the browser roster resolves from the selected profile's dependency closure.

**Add all corporate packages to the generic Web bundle.** Rejected because personal Web deployments should not install or mount enterprise identity, directory, channel, and credential surfaces.

**Create the workspace lazily at first command execution.** Rejected because assignment publication would still promise an unusable workspace, failure would occur outside the directory transaction, and Web or channel entry points could observe different first-use behavior.

**Follow symbolic links and rely on path normalization.** Rejected because an administrator-selected tenant root is the filesystem authority boundary for employee assignments; link traversal would let mutable host paths redirect that authority after configuration.

## Consequences

`dsh --profile corporate` is the supported complete enterprise composition root. A clean installation resolves the employee browser plugin and emits corporate runtime warnings without validation-only bridges. Administrators still create assistant profiles and assignments before employee use; the future administration plane will own that lifecycle.

Workspace provisioning is idempotent and repairs deletion, but it does not migrate an assignment when `tenantRoot` changes. Operators must reconcile persisted assignments before switching roots. A filesystem failure can leave an empty private directory created before a later database failure, but cannot leave an assignment that points to a missing or redirected workspace.

## Testing

Directory tests cover initial creation, private modes, deletion repair, link-shaped tenant and employee roots, non-directory workspaces, and persisted paths outside the configured tenant root. Bundle tests inspect the complete inserted row set and dependency closure, then create a real `corporate` profile and resolve the employee browser package from its configuration anchor. Linux live validation owns the assembled UMS, Web, WeCom, sandbox, warning-output, and browser GIF evidence.

## Related

[Profile plugin bundles](2026-08-05-profile-plugin-bundles.md) owns the generic layer and resolver mechanism. [The centralized corporate employee assistant proposal](../../proposed/architecture/2026-08-21-centralized-corporate-employee-assistant.md) owns the remaining market and administration phases.
