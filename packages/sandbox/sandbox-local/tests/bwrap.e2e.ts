import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import { LocalSandboxProvider } from '@deepseek-ai/dsh-sandbox-local'
import type { Config } from '@deepseek-ai/dsh-sandbox-local'
import { bwrapProfileArgs } from '../src/profiles.ts'

/**
 * Keyless backend integration through `confine()` and a real bwrap process. With no rung forced,
 * a passing probe must select the first rung. Tests assert world effects, wrap shape, and that the
 * kernel denial matches the advertised dialect; consumer coverage lives in dsh-bash-sandbox.
 * Skips when bwrap or user namespaces are unavailable. HOME-based workspaces avoid bwrap's
 * ephemeral `/tmp`, so workspace-write actually proves the workspace-root rebind.
 */

const probe = spawnSync('bwrap', [...bwrapProfileArgs({ mode: 'read-only', workspaceRoot: '/' }), '--', 'true'], { timeout: 5_000, stdio: 'ignore' })
const bwrapUsable = probe.status === 0

let ctx: Context | undefined
const tempDirs: string[] = []
const tempFiles: string[] = []

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  for (const file of tempFiles.splice(0)) rmSync(file, { force: true })
})

async function tempDir(base: string): Promise<string> {
  const dir = await mkdtemp(join(base, 'dsh-bwrap-e2e-'))
  tempDirs.push(dir)
  return dir
}

async function provider(): Promise<LocalSandboxProvider> {
  ctx = new Context()
  await ctx.plugin(LocalSandboxProvider, {})
  return ctx.sandbox as LocalSandboxProvider
}

/** A provider with deployment hardening configured (the tenant-root layout is the caller's). */
async function hardenedProvider(hardening: NonNullable<Config['hardening']>): Promise<LocalSandboxProvider> {
  ctx = new Context()
  await ctx.plugin(LocalSandboxProvider, { hardening })
  return ctx.sandbox as LocalSandboxProvider
}

/** A fresh tenant-root layout; returns the root and one tenant's workspace path. */
async function tenantLayout(): Promise<{ tenants: string; wsA: string }> {
  const tenants = await tempDir(homedir())
  const wsA = join(tenants, 'tenant_a', 'workspace')
  await mkdir(wsA, { recursive: true })
  return { tenants, wsA }
}

/** Confine a shell command under `policy` and run it for real; returns the spawn result and the wrap's facts. */
function runConfined(sandbox: LocalSandboxProvider, command: string, policy: SandboxPolicy) {
  const confined = sandbox.confine(['bash', '-c', command], policy)
  const result = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { timeout: 30_000, encoding: 'utf8' })
  return { result, confined }
}

/**
 * The kernel's EROFS denial text as bash relays it, matched across host
 * locale dialects (English and Chinese observed) — the denial itself, not its
 * spelling, is the asserted behavior.
 */
const EROFS_DENIAL = /read-only file system|只读文件系统/u

describe.skipIf(!bwrapUsable)('sandbox-local: real bwrap confinement', () => {
  it('the passing probe selects the bwrap rung naturally — first in the ladder, full enforcement, EROFS dialect', async () => {
    const workdir = await tempDir(tmpdir())
    const sandbox = await provider()
    const confined = sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: workdir })
    expect(confined.argv[0]).toBe('bwrap')
    expect(confined.enforcement).toBe('full')
    expect(confined.denialSignatures).toEqual(['read-only file system'])
  })

  it('read-only denies a write — the file must NOT exist, and the kernel speaks the advertised dialect', async () => {
    const workdir = await tempDir(tmpdir())
    const sandbox = await provider()
    const { result } = runConfined(sandbox, `echo hi > ${workdir}/denied.txt`, { mode: 'read-only', workspaceRoot: workdir })
    expect(result.status).not.toBe(0)
    // The wrap's denialSignatures must be what the kernel actually prints.
    expect(result.stderr.toLowerCase()).toMatch(EROFS_DENIAL)
    expect(existsSync(join(workdir, 'denied.txt'))).toBe(false)
  })

  it('read-only keeps the tree readable/executable and the fresh /dev/null writable', async () => {
    const workdir = await tempDir(tmpdir())
    const sandbox = await provider()
    const { result } = runConfined(sandbox, 'ls / > /dev/null && echo dev-ok', { mode: 'read-only', workspaceRoot: workdir })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('dev-ok\n')
  })

  it('workspace-write lands a write inside the workspace root and still denies one beside it', async () => {
    const workdir = await tempDir(homedir())
    const outside = await tempDir(homedir())
    const sandbox = await provider()

    const inside = runConfined(sandbox, `printf bwrap-ok > ${workdir}/allowed.txt`, { mode: 'workspace-write', workspaceRoot: workdir })
    expect(inside.result.status).toBe(0)
    expect(readFileSync(join(workdir, 'allowed.txt'), 'utf8')).toBe('bwrap-ok')

    const denied = runConfined(sandbox, `echo hi > ${outside}/denied.txt`, { mode: 'workspace-write', workspaceRoot: workdir })
    expect(denied.result.status).not.toBe(0)
    expect(existsSync(join(outside, 'denied.txt'))).toBe(false)
  })

  it('workspace-write mounts an EPHEMERAL /tmp: the write succeeds inside, the host /tmp stays untouched', async () => {
    // The documented bwrap-profile difference: Landlock and Seatbelt grant
    // the HOST temp areas, bwrap swaps in a fresh tmpfs that dies with the
    // process — the strongest of the three temp semantics.
    const workdir = await tempDir(homedir())
    const target = `/tmp/dsh-bwrap-e2e-ephemeral-${process.pid}.txt`
    tempFiles.push(target)
    const sandbox = await provider()
    const { result } = runConfined(sandbox, `printf tmp-ok > ${target} && cat ${target}`, { mode: 'workspace-write', workspaceRoot: workdir })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('tmp-ok')
    expect(existsSync(target)).toBe(false)
  })
})

describe.skipIf(!bwrapUsable)('sandbox-local: hardened bwrap confinement', () => {
  // The quota cases wrap bwrap in a transient scope; hosts without a usable
  // systemd-run (containers without a booted manager) self-skip just the quota.
  const quotaUsable = spawnSync('systemd-run', ['--quiet', '--scope', '--collect', 'true'], { timeout: 5_000, stdio: 'ignore' }).status === 0

  it('masks sibling tenants: tenant A cannot even see tenant B workspace, and the host file is untouched', async () => {
    const { tenants, wsA } = await tenantLayout()
    const wsB = join(tenants, 'tenant_b', 'workspace')
    await mkdir(wsB, { recursive: true })
    writeFileSync(join(wsB, 'marker.txt'), 'tenant-b-secret')
    const sandbox = await hardenedProvider({ tenantRoot: tenants })
    const { result } = runConfined(sandbox, `cat ${join(wsB, 'marker.txt')}`, { mode: 'read-only', workspaceRoot: wsA })
    expect(result.status).not.toBe(0)
    expect(readFileSync(join(wsB, 'marker.txt'), 'utf8')).toBe('tenant-b-secret')
  })

  it('keeps sibling tenants unreachable through procfs process roots', async () => {
    const { tenants, wsA } = await tenantLayout()
    const wsB = join(tenants, 'tenant_b', 'workspace')
    await mkdir(wsB, { recursive: true })
    writeFileSync(join(wsB, 'marker.txt'), 'tenant-b-secret')
    const sandbox = await hardenedProvider({ tenantRoot: tenants })
    const { result } = runConfined(
      sandbox,
      `cat /proc/1/root${join(wsB, 'marker.txt')}`,
      { mode: 'read-only', workspaceRoot: wsA },
    )
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain('tenant-b-secret')
  })

  it('unshares the network: a LIVE host loopback listener is unreachable from the sandbox', async () => {
    // The live listener is the discriminator: without the namespace a
    // connection would succeed like the unconfined control.
    const server = createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      const control = spawnSync('bash', ['-c', `exec 3<>/dev/tcp/127.0.0.1/${port}`], { timeout: 10_000 })
      expect(control.status).toBe(0)
      const { tenants, wsA } = await tenantLayout()
      const sandbox = await hardenedProvider({ tenantRoot: tenants })
      const { result } = runConfined(sandbox, `exec 3<>/dev/tcp/127.0.0.1/${port}`, { mode: 'read-only', workspaceRoot: wsA })
      expect(result.status).not.toBe(0)
    } finally {
      await new Promise<void>(resolve => server.close(() => { resolve() }))
    }
  })

  it('clears the environment to the whitelist: host canary absent, whitelisted name and workspace HOME/USER present', async () => {
    process.env.DSH_E2E_CANARY = 'host-secret'
    process.env.DSH_E2E_WHITELISTED = 'kept'
    try {
      const { tenants, wsA } = await tenantLayout()
      const sandbox = await hardenedProvider({ tenantRoot: tenants, envWhitelist: ['DSH_E2E_WHITELISTED'] })
      const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: wsA }
      const canary = runConfined(sandbox, 'test -z "${DSH_E2E_CANARY:-}"', policy)
      expect(canary.result.status).toBe(0)
      const kept = runConfined(sandbox, 'test "${DSH_E2E_WHITELISTED:-}" = "kept"', policy)
      expect(kept.result.status).toBe(0)
      const home = runConfined(sandbox, `test "\${HOME:-}" = "${wsA}"`, policy)
      expect(home.result.status).toBe(0)
      const user = runConfined(sandbox, 'test "${USER:-}" = "tenant_a"', policy)
      expect(user.result.status).toBe(0)
    } finally {
      delete process.env.DSH_E2E_CANARY
      delete process.env.DSH_E2E_WHITELISTED
    }
  })

  it('masks configured host paths with an empty read-only tmpfs', async () => {
    const masked = await tempDir(homedir())
    writeFileSync(join(masked, 'secret.txt'), 'settings')
    const { tenants, wsA } = await tenantLayout()
    const sandbox = await hardenedProvider({ tenantRoot: tenants, maskPaths: [masked] })
    const { result } = runConfined(sandbox, `ls -A ${masked}`, { mode: 'read-only', workspaceRoot: wsA })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('')
    expect(readFileSync(join(masked, 'secret.txt'), 'utf8')).toBe('settings')
  })

  it('workspace-write still lands writes inside the workspace and denies EROFS outside it', async () => {
    const { tenants, wsA } = await tenantLayout()
    const outside = await tempDir(homedir())
    const sandbox = await hardenedProvider({ tenantRoot: tenants })
    const inside = runConfined(sandbox, `printf hard-ok > ${join(wsA, 'allowed.txt')}`, { mode: 'workspace-write', workspaceRoot: wsA })
    expect(inside.result.status).toBe(0)
    expect(readFileSync(join(wsA, 'allowed.txt'), 'utf8')).toBe('hard-ok')
    const denied = runConfined(sandbox, `echo hi > ${join(outside, 'denied.txt')}`, { mode: 'workspace-write', workspaceRoot: wsA })
    expect(denied.result.status).not.toBe(0)
    expect(denied.result.stderr.toLowerCase()).toMatch(EROFS_DENIAL)
    expect(existsSync(join(outside, 'denied.txt'))).toBe(false)
  })

  it.skipIf(!quotaUsable)('runs inside a per-tenant transient systemd scope with the configured ceilings', async () => {
    const { tenants, wsA } = await tenantLayout()
    const sandbox = await hardenedProvider({
      tenantRoot: tenants,
      systemdRun: { memoryMax: '256M', memorySwapMax: '0', cpuQuota: '100%', tasksMax: '64' },
    })
    const inspectLimits = String.raw`
      cgroup=$(awk -F: '$1 == "0" { print $3 }' /proc/self/cgroup)
      cat /proc/self/cgroup
      printf 'memory.max='
      cat "/sys/fs/cgroup$cgroup/memory.max"
      printf 'memory.swap.max='
      cat "/sys/fs/cgroup$cgroup/memory.swap.max"
      printf 'cpu.max='
      cat "/sys/fs/cgroup$cgroup/cpu.max"
      printf 'pids.max='
      cat "/sys/fs/cgroup$cgroup/pids.max"
    `
    const { result } = runConfined(sandbox, inspectLimits, { mode: 'read-only', workspaceRoot: wsA })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('dsh-bwrap-tenant_a')
    expect(result.stdout).toContain('memory.max=268435456')
    expect(result.stdout).toContain('memory.swap.max=0')
    expect(result.stdout).toContain('cpu.max=100000 100000')
    expect(result.stdout).toContain('pids.max=64')
  })
})
