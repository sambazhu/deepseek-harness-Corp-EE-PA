# Agent Note: Sandbox deployment hardening — per-tenant bwrap cells on a shared host

Status: implemented

English | [中文](2026-08-19-sandbox-tenant-hardening.zh.md)

## Problem

One harness process on one Linux host can serve several tenants — one workspace each, sessions keyed by cwd — but the [sandbox decision](2026-07-06-sandbox.md) deliberately scoped `SandboxMode` to file effects. Everything outside that vocabulary stays ambient, and under multi-tenancy each ambient dimension is a cross-tenant channel: `read-only` grants reads across the whole host filesystem, so tenant A's confined command reads tenant B's workspace by path; the sandbox shares the host network namespace, so a confined command can open the loopback port of the harness's own web API; the child inherits the provider process environment, host credentials included; and nothing bounds memory, CPU, or processes per tenant. That note left network restriction open ("a separate `network_mode`, or merged into `sandbox_mode`"); serving tenants from one process forces the question without justifying a mode-vocabulary change — an agent's own web tools still need the network, so network posture is a deployment fact, not a per-call policy lever.

## Decision

Ship deployment hardening as an opt-in `hardening` config on [`dsh-sandbox-local`](../../../../packages/sandbox/sandbox-local/README.md), keyed by `tenantRoot`. The seam, `SandboxPolicy`, `ConfinedArgv`, and every consumer stay untouched: tenant identity rides the policy's existing `workspaceRoot` (the first path segment between the tenant root and the workspace root must match `tenantIdPattern`), and the provider expresses the rest through the argv it already returns.

### How a deployment uses it

```yaml
- id: sandbox
  name: '@deepseek-ai/dsh-sandbox-local'
  config:
    hardening:
      tenantRoot: /data/dsh/tenants            # the on/off switch; mask + routing anchor
      tenantIdPattern: '^[A-Za-z0-9_-]+$'      # tenant ids are single path segments
      maskPaths: [/var/lib/dsh]                # e.g. the harness home (settings, credentials, sessions)
      unshareNet: true                         # default under hardening
      envWhitelist: [PATH, LANG, LC_ALL, TZ, TERM]
      envValues: {}
      systemdRun: { user: true, memoryMax: 2G, memorySwapMax: '0', cpuQuota: '200%', tasksMax: '512' }
```

With no `hardening` section — or a section where every field is a default — the provider behaves byte-identically to before. `tenantRoot` is the anchor field: present means hardened, absent with non-default siblings fails construction ("hardening requires tenantRoot"). The anchor is load-bearing because the vendored schemastery materializes a missing nested `z.object` with its inner defaults applied, so an optional-object switch cannot distinguish "unconfigured" from "configured empty"; the one field without a default can.

### What the hardened profile guarantees

The bwrap base (`--ro-bind / /`, `--dev`, `--proc`, `--die-with-parent`) is preserved so a confined shell still sees a working system. Every hardened confinement additionally uses strict `--unshare-user` and `--unshare-pid`, drops every capability, and mounts procfs for the new PID namespace. The full production probe rejects a host that cannot provide these namespaces. On top of it, per confinement:

- **Tenant masking** — the tenant root becomes an empty tmpfs, then `--remount-ro`, with only the caller's own workspace re-bound under it: sibling tenants are not merely unwritable, they are absent from the mount namespace. The private PID namespace prevents host processes from reintroducing the host mount namespace through `/proc/<pid>/root`, and the user namespace plus the explicit capability drop removes the privileged-caller bypass. Each `maskPaths` entry gets the same empty read-only tmpfs pair (settings, credentials, and sessions live in the harness home outside any tenant, so masking is the only way a confined command loses them).
- **Network removal** — `--unshare-net` eliminates the namespace: no loopback, no DNS, no abstract unix sockets. A confined command cannot reach the host's own services; the agent's own web tools run in-process in the provider, unaffected.
- **Environment floor** — `--clearenv`, then explicit `--setenv` pairs: the `envWhitelist` names copied from the provider process at construction, the fixed `envValues` pairs, and the provider-owned triple `HOME` = workspace root, `USER` = tenant id, `TMPDIR` = `/tmp`. `HOME`, `USER`, and `TMPDIR` are rejected in the configurable fields — they ARE the per-tenant identity. `--clearenv` must precede every `--setenv`; bwrap additionally re-injects `PWD` = cwd after the clear, which is the workspace and harmless.
- **Resource ceilings** — when any finite `systemdRun` quota is set, bwrap runs inside a transient `systemd-run --quiet --scope --collect` unit `dsh-bwrap-<tenant>-<pid>-<counter>`, with independently configured `MemoryMax`/`MemorySwapMax`/`CPUQuota`/`TasksMax` properties. Before bwrap starts, an in-scope guard reads the corresponding cgroup v2 controller files and refuses execution if a configured controller is absent, unreadable, or still unlimited. `MemoryMax` does not include swap; a strict deployment sets `memorySwapMax: '0'`. No timeout property: deadlines belong to the executors' timeout ladder, and double ownership would race.

### The mount order is part of the contract

The workspace re-bind comes AFTER `--tmpfs <tenantRoot>` but BEFORE `--remount-ro <tenantRoot>`. bwrap creates each bind destination inside the still-writable tmpfs; remounting first kills every confinement with "Can't mkdir parents … Read-only file system" before the command starts. The Phase A selftest initially produced six cascading failures and six vacuous passes under exactly this ordering mistake — the failure mode is total, not partial, which is why the profile builder pins the order in code and the exact-array unit tests pin the builder.

### Fail-closed and routing errors

Under hardening the Linux chain collapses to `['bwrap']`: Landlock cannot express network-namespace removal, environment replacement, or path masking, so a fallback would silently drop the guarantees hardening exists to make. The selection probe runs the full production prefix — the systemd scope and cgroup readback included — over a synthetic tenant, so a host that cannot start the hardened profile fails closed at selection. Every later scope repeats the readback before its runner starts. Scope-start failures (`systemd-run: `, `failed to start transient`, `failed to create scope`, `failed to connect to bus`) and `dsh-systemd-scope-check: ` failures join the wrap's `runnerFailureRules` only while quota is active. A workspace outside the tenant root, or a tenant id failing the pattern, throws a plain `Error` at `confine()`: a configuration or policy-routing defect the operator must fix, distinct from `SandboxUnavailableError`'s "no usable backend on this host". Non-Linux platforms reject hardening at construction.

## Alternatives considered

- **Network as a `network_mode` or a merged sandbox-mode knob** — rejected: the mode vocabulary is the per-call policy lever consumers reason about, and one deployment wants one network posture for every call; an agent's in-process web tools would also ignore it, splitting the claim. Provider-level hardening states the deployment fact without touching the consumer contract.
- **A separate hardened provider package** — rejected: it would displace `sandbox-local` from its own Service Definition slot (two providers for one seam) and re-adjudicate the runner chain per deployment; extending the existing rung keeps probing, caching, and fail-closed ownership in one place.
- **Keep Landlock as fallback under hardening** — rejected: every hardening guarantee except file effects is inexpressible, so the fallback would report a confined-looking argv with the tenant boundary silently absent; fail-closed is the honest degradation.
- **A minimal `/usr`-only mount table** — rejected: breaks interactive PTY shells (`terminal-bash`) that need a working system view; `--ro-bind / /` plus targeted masking gives the same protection for the paths that matter and a working system for everything else.
- **`setpriv --reuid` uid switch inside the wrapper** — deferred: composing a per-tenant host uid with `workspace-write` ownership and ACL semantics remains unsolved. Strict user/PID namespaces close host-proc traversal without changing workspace ownership; production still runs the harness itself under one dedicated non-root account.
- **Document non-root plus Yama as the tenant boundary** — rejected: the deployment uses both, but a configuration-dependent ptrace rule cannot implement the package's namespace-absence guarantee. The bwrap profile itself prevents host-process traversal and its production probe fails closed when the required namespaces are unavailable.
- **Treat accepted systemd properties as proof of quotas** — rejected: a user manager may accept `CPUQuota` while its parent does not delegate the CPU controller, leaving no `cpu.max` and no enforcement signal. The transient scope reads the kernel files before starting tenant code.
- **Tenant identity as a new `SandboxPolicy` field** — rejected: the workspace root already encodes it (`tenantRoot/<tenant>/workspace` is the deployment's own layout); a parallel field could disagree with the root the file-effect policy already enforces.
- **Compose per-tenant environment at `confine()` from the spawn env** — rejected: `confine()` cannot see the spawn environment (the bash/subprocess layer composes it later); the provider's own `process.env` is the faithful source for whitelist copies, and `DSH_*` fact variables are deliberately excluded — they point outside the workspace.

## Consequences

Bought: a one-process multi-tenant host where a confined command cannot read sibling workspaces, cannot reach any network endpoint (the harness's own API included), sees an environment reduced to an explicit whitelist plus tenant identity, and runs under per-tenant resource ceilings — with zero changes to the seam, the mode vocabulary, consumers, or the un-hardened default composition.

Costs and accepted limits: hardening is Linux-and-bwrap only, and the collapsed chain has no fallback — availability concentrates on the one runner (deliberate; the guarantees are why). Strict user and PID namespaces can make hardened bwrap unavailable on hosts that disable them. The world stays bind-mounted read-only, so a confined command still READS the host outside masked paths — hardening masks channels, it does not blind the filesystem. The harness process itself is unconfined and runs as a dedicated non-root account; settings, storages, and credentials remain process-level, so the tenant boundary governs only what confined commands reach. Quota requires cgroup v2 and a usable systemd manager; `systemdRun.user: true` also requires a per-user manager with every configured controller delegated, while the system manager requires explicit authorization. Each scope adds one shell guard before its runner. No configured quota means hardening runs without ceilings and the systemd dialect rules stay dormant. bwrap's re-injected `PWD` and the provider-owned env triple are the only environment facts beyond the configured whitelist.

## Testing

Unit tests pin the exact hardened argv (including strict user/PID namespaces, the capability drop, and mask/rebind/remount order), the validation matrix (uncompilable patterns, relative or missing paths, provider-owned env names, overlapping env sets, multi-line or unlimited quotas), the anchor-field on/off switch, tenant-routing errors, non-Linux rejection, the collapsed chain's fail-closed verdict, the systemd prefix composition with unique unit counters, and rejection before runner execution when a controller file is absent. Real-bwrap e2e proves sibling-tenant invisibility through direct paths and `/proc/1/root`, loopback unreachability against a live listener (with an unconfined control), environment canaries (host secret absent, whitelisted name kept, `HOME`/`USER` tenant identity), mask-path emptiness, workspace-write inside/outside behavior, and the cgroup `MemoryMax`/`MemorySwapMax`/`CPUQuota`/`TasksMax` values. The `hardened-sandbox-runner-failure` snapshot in [`examples/acp-agent`](../../../../examples/acp-agent/README.md) boots the assembled app with the real hardened provider and a quota-carrying scope whose PATH-shadowed fixture runner refuses to start, pinning the model-visible foreground `SANDBOX_UNAVAILABLE` detail and background sandbox marker. Its child-only platform preload supplies the Linux identity required by bwrap hardening, so the same fixture replays on macOS and Linux. The Phase A deployment selftest (`/data/dsh/scripts`) runs the same profile through the standalone wrapper on the target host.

## Related

[The sandbox decision](2026-07-06-sandbox.md) owns the seam, modes, and the file-effect vocabulary this hardening extends; its deferred network question is answered here.
