# @deepseek-ai/dsh-sandbox-local

English | [中文](README.zh.md)

Local implementation of the [`dsh-sandbox`](../sandbox/) seam. It selects and caches one platform runner: Linux prefers a working `bwrap` then Landlock; macOS uses Seatbelt; Windows uses the ACL restricted-token runner. Multiple candidates are probed in order, while a sole candidate is selected directly.

The package root exports the default and named `LocalSandboxProvider` plugin and `Config`; platform profile builders stay internal.

Unsupported platforms and unusable runners fail closed with `SANDBOX_UNAVAILABLE`; execution never silently falls through unconfined. Each wrap carries structured runner-failure rules so consumers can distinguish a broken sandbox from a command failure. The [sandbox Agent Note](../../../.agents/notes/implemented/feature/2026-07-06-sandbox.md) owns selection rationale and profile differences.

Policy is per call; the provider stores only the mechanism and cached runner verdict. Each wrap reports enforcement completeness plus backend-specific denial signatures and runner-failure rules. Landlock requires exit 125 and a `landlock-run:` fatal line after excluding only the exact partial-enforcement notice; a notice with child exit 1, 2, or 125 remains a child outcome. Bubblewrap and Seatbelt remain signature-only because neither public contract reserves a launcher-failure status. Consumers spawn the returned argv directly, so a missing or unexecutable runner is an out-of-band spawn failure while a successfully launched child exit 126 or 127 remains ordinary. `runnerCommand` skips probes and requires one or more non-empty, single-line, case-insensitive `runnerFailureSignatures` entries for the custom runner's own fatal dialect. Because its mechanism is unknown, it carries both Linux denial dialects. `probeTimeoutMs` bounds functional probes. The [sandbox Agent Note](../../../.agents/notes/implemented/feature/2026-07-06-sandbox.md) owns selection and failure semantics.

The Seatbelt profile is allow-default with `(deny file-write*)` plus write allow-lists, so exactly the mode's promised file effects are governed: `read-only` grants the `/dev/null` literal alone; `workspace-write` adds the workspace root, `/tmp`, and the per-user darwin temp dir (`os.tmpdir()` — the platform's real temp area for mkstemp-family tools), every root canonicalized because Seatbelt matches resolved paths (`/tmp` IS `/private/tmp`). Apple marks the `sandbox-exec` CLI deprecated but ships it on every macOS; the functional probe is what fails closed if that ever changes.

Deployment hardening (Linux, opt-in via `hardening.tenantRoot`) extends the bwrap rung for multi-tenant hosts. Every confinement creates strict user and PID namespaces, drops every capability, mounts procfs for only the sandbox's PID namespace, unshares the network namespace unless `unshareNet: false` — no loopback, DNS, or abstract unix sockets, so the sandbox cannot reach the host's own services — clears the environment to the `envWhitelist` names copied from the provider process plus `envValues` pairs plus the provider-owned `HOME` (the workspace root), `USER` (the tenant id), and `TMPDIR` (`/tmp`), and masks the tenant root — sibling tenants become invisible even through `/proc/<pid>/root` — plus each `maskPaths` entry with an empty read-only tmpfs. The tenant id is the first path segment between the tenant root and the policy's workspace root and must match `tenantIdPattern`; a workspace outside the tenant root fails the call as a routing defect.

`systemdRun` ceilings wrap bwrap in a transient `systemd-run --scope` named `dsh-bwrap-<tenant>-…` and append the scope's failure dialect to the wrap's rules; `memoryMax` maps to `MemoryMax`, which does not limit swap, while `memorySwapMax` independently maps to `MemorySwapMax` (`'0'` disables swap for the scope). Each configured value must be finite. Before the runner starts, an in-scope guard reads the corresponding cgroup v2 `memory.max`, `memory.swap.max`, `cpu.max`, or `pids.max` file and refuses execution when the controller is missing, unreadable, or unlimited. Deadlines stay owned by the executors. A multi-tenant deployment runs the harness under a dedicated non-root OS account; `systemdRun.user: true` additionally requires a usable per-user manager with every configured controller delegated, while the system manager requires explicit authorization. Under hardening the chain is bwrap alone — Landlock cannot express these guarantees — and the bwrap probe runs the full production prefix, so a host that cannot start the hardened profile fails closed at selection. Setting any other hardening field without `tenantRoot` fails at construction.

The Windows rung keeps one deterministic write SID and standing ACE per workspace, but gives every live session/workspace pair a random private temp directory with a distinct SID and revocable ACE. Sessions sharing a workspace therefore share its intended write authority without inheriting one another's temp authority. A fresh provider always chooses a new temp path and SID, so crash residue cannot block or authorize a resumed session; agentless calls receive the same per-invocation isolation from the runner. A workspace equal to or containing the platform temp root fails before any ACL mutation because its inheritable workspace ACE would otherwise reach every private temp child.

[`@deepseek-ai/node-addon-landlock-run`](https://www.npmjs.com/package/@deepseek-ai/node-addon-landlock-run) supplies the platform launcher, functional probe, and CLI argument vocabulary. This provider owns only mode-to-grant mapping and runner selection. Keeping path resolution and probe parsing with the versioned binary prevents contract drift.

```yaml
- id: sandbox
  name: '@deepseek-ai/dsh-sandbox-local'
```

Consumers: [`@deepseek-ai/dsh-bash-sandbox`](../../shell/bash-sandbox/); see [the acp-agent example](../../../examples/acp-agent/) for the runnable default composition.

## Model Experience

Indirectly, through [`dsh-bash-sandbox`](../../shell/bash-sandbox/README.md) and [`dsh-tool-bash`](../../shell/tool-bash/README.md), which render this provider's enforcement and denial facts while the [`dsh-sandbox`](../sandbox/README.md) seam owns the `SANDBOX_UNAVAILABLE` text and runner selection and profiles stay outside context.

#### KV Cache effect

No direct invalidation; the named consumer owns any request-prefix changes.

## Known Limitations and Deferred Work

- **Windows ACL enforcement is partial** — the restricted token must retain Everyone for process initialization, so external objects granting Everyone write access remain writable; NTFS hard links also alias one file object across workspace and external paths. The provider reports `enforcement: 'partial'` rather than overstating that boundary as full.
- **Landlock may be partial** — older supported kernel ABIs confine only the access classes they expose, reported as `enforcement: 'partial'` rather than overstated as full.
- **Seatbelt depends on deprecated `sandbox-exec`** — macOS still ships it, but this provider cannot replace or probe that private policy engine if Apple removes it.
- **Runner selection is cached for the provider lifetime** — installing, removing, or repairing a runner requires reloading the plugin before selection changes.
- **`runnerCommand` is an operator assertion** — a configured custom runner skips functional probes and is assumed to implement the bwrap-compatible profile honestly; if it is itself a Bash script, its interpreter startup runs before that script applies confinement.
- **Hardening bounds confined commands only** — settings, storages, and credentials remain process-level and the harness itself runs outside the sandbox; the tenant boundary governs what a confined command can reach, and skills are read host-side by the tool consumer, so they need no in-sandbox mount.
