/**
 * Internal platform-profile builders for the local sandbox provider.
 *
 * @module @deepseek-ai/dsh-sandbox-local/profiles
 */

import { grantArgs as landlockGrantArgs } from '@deepseek-ai/node-addon-landlock-run'
import { writableRoots } from '@deepseek-ai/dsh-sandbox'
import type { SandboxPolicy } from '@deepseek-ai/dsh-sandbox'

/**
 * One hardened environment injection, resolved by the provider (host value or
 * fixed pair) before the profile is built — the profile builder stays a pure
 * function of its arguments.
 */
export interface BwrapHardeningEnv {
  /** Environment variable name (a validated `^[A-Za-z_][A-Za-z0-9_]*$` identifier). */
  name: string
  /** The exact value injected with `--setenv`. */
  value: string
}

/**
 * Deployment hardening for the bwrap rung, resolved and validated by the
 * provider: the per-tenant root whose siblings are masked, extra masked host
 * paths, network-namespace unsharing, and the exact `--setenv` pairs that
 * survive `--clearenv`.
 */
export interface BwrapHardening {
  /** Parent of every per-tenant workspace root; masked by an empty read-only tmpfs with only the caller's own workspace re-bound. */
  tenantRoot: string
  /** Extra host paths masked the same read-only-tmpfs way (e.g. the harness home holding settings, credentials, and sessions). */
  maskPaths: readonly string[]
  /** Whether `--unshare-net` removes the network namespace: no loopback, no DNS, no abstract unix sockets. */
  unshareNet: boolean
  /**
   * Every `--setenv` pair appended after `--clearenv`, in injection order
   * (later pairs win in bwrap; the provider rejects duplicate names).
   */
  env: readonly BwrapHardeningEnv[]
}

/**
 * Build the bwrap profile arguments for one file-effect policy.
 * @param policy - file-effect policy to express as bwrap mounts.
 * @param hardening - resolved deployment hardening; absent builds the un-hardened profile.
 * @returns profile arguments before the trailing separator and command argv.
 */
export function bwrapProfileArgs(policy: SandboxPolicy, hardening?: BwrapHardening): string[] {
  const args = ['--ro-bind', '/', '/']
  if (hardening === undefined) {
    args.push('--dev', '/dev', '--proc', '/proc', '--die-with-parent')
    if (policy.mode === 'workspace-write') {
      args.push('--tmpfs', '/tmp')
      args.push('--bind', policy.workspaceRoot, policy.workspaceRoot)
    }
    return args
  }
  args.push(
    '--unshare-user',
    '--unshare-pid',
    '--cap-drop', 'ALL',
    '--dev', '/dev',
    '--proc', '/proc',
    '--die-with-parent',
  )
  if (hardening.unshareNet) args.push('--unshare-net')
  // --clearenv must precede every --setenv: the pairs below are the whole
  // surviving environment, nothing leaks around them.
  args.push('--clearenv')
  for (const { name, value } of hardening.env) {
    args.push('--setenv', name, value)
  }
  args.push('--tmpfs', hardening.tenantRoot)
  for (const path of hardening.maskPaths) {
    args.push('--tmpfs', path, '--remount-ro', path)
  }
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp')
    args.push('--bind', policy.workspaceRoot, policy.workspaceRoot)
  } else {
    args.push('--ro-bind', policy.workspaceRoot, policy.workspaceRoot)
  }
  // The tenant-root remount comes AFTER the workspace re-bind: bwrap mkdirs
  // the bind destination inside the still-writable tmpfs, and the remount
  // leaves the workspace submount's own flags untouched. With the remount
  // first the profile dies with "Can't mkdir parents ... Read-only file
  // system" and every confinement fails.
  args.push('--remount-ro', hardening.tenantRoot)
  return args
}

/**
 * Build the Landlock launcher grants for one file-effect policy.
 * @param policy - file-effect policy to express as Landlock allow-list grants.
 * @returns launcher grant arguments before the trailing separator and command argv.
 */
export function landlockProfileArgs(policy: SandboxPolicy): string[] {
  const readWrite = ['/dev/null']
  if (policy.mode === 'workspace-write') {
    readWrite.push('/tmp', policy.workspaceRoot)
  }
  return landlockGrantArgs({ readOnly: ['/'], readWrite })
}

/** Quote one path as an SBPL string literal. */
function sbplString(path: string): string {
  return `"${path.replaceAll('\\', String.raw`\\`).replaceAll('"', String.raw`\"`)}"`
}

/**
 * Build the sandbox-exec arguments and SBPL profile for one policy. The
 * writable roots come from the shared {@link writableRoots} helper (canonical,
 * deduplicated) so the Seatbelt grant and the in-process fs fence
 * (`@deepseek-ai/dsh-fs-sandbox`) can never drift apart.
 * @param policy - file-effect policy to express as an SBPL profile.
 * @returns sandbox-exec arguments before the trailing separator and command argv.
 */
export function seatbeltProfileArgs(policy: SandboxPolicy): string[] {
  const forms = ['(version 1)', '(allow default)', '(deny file-write*)', `(allow file-write* (literal ${sbplString('/dev/null')}))`]
  const roots = writableRoots(policy)
  if (roots.length > 0) {
    forms.push(`(allow file-write* ${roots.map(root => `(subpath ${sbplString(root)})`).join(' ')})`)
  }
  return ['-p', forms.join(' ')]
}
