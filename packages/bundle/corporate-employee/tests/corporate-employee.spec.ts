import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as yaml from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import ConsoleExporter from '@deepseek-ai/cordis-plugin-logger-console'
import {
  composeEntries,
  healProfilesModuleFallback,
  loadProfile,
  resolveProfileDir,
} from '@deepseek-ai/dsh-app-boot'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function packageRoot(): string {
  return fileURLToPath(new URL('..', import.meta.url))
}

describe('corporate employee bundle', () => {
  it('declares one complete corporate patch and its resolver dependency closure', () => {
    const root = packageRoot()
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    const parsed = yaml.load(readFileSync(join(root, 'cordis.patch.yml'), 'utf8'), { schema: entryListSchema })
    if (!Array.isArray(parsed)) throw new TypeError('corporate employee patch must be a patch list')
    const rows = (parsed as Array<{ insert?: Array<{ id?: string; name?: string; config?: unknown }> }>).flatMap(
      patch => patch.insert ?? [],
    )
    expect(rows.map(row => row.id)).toEqual([
      'logger-console',
      'enterprise-directory',
      'enterprise-model-policy',
      'enterprise-auth',
      'enterprise-web-auth',
      'enterprise-conversations',
      'enterprise-wecom-channel',
      'enterprise-wecom-web',
      'enterprise-web-workbench',
      'enterprise-web-shell',
    ])
    for (const row of rows) expect(manifest.dependencies).toHaveProperty(String(row.name))
    expect(rows.find(row => row.id === 'enterprise-web-shell')?.name).toBe('@deepseek-ai/dsh-enterprise-web-shell')
    expect(rows.find(row => row.id === 'logger-console')).toMatchObject({
      name: '@deepseek-ai/cordis-plugin-logger-console',
      config: { levels: { default: 2 } },
    })
  })

  it('resolves the corporate browser plugin from a real profile configuration anchor', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-corporate-profile-'))
    roots.push(home)
    const installAnchor = fileURLToPath(new URL('../../../../apps/cli/package.json', import.meta.url))
    healProfilesModuleFallback(installAnchor, home)
    const profileDir = resolveProfileDir('corporate', home)
    const profile = loadProfile('test', 'corporate', installAnchor, home)
    const rows = composeEntries(profile.layers.map(layer => layer.patches))
    expect(rows.some(row => row.id === 'enterprise-web-shell')).toBe(true)
    const require = createRequire(pathToFileURL(join(profileDir, 'cordis.yml')).href)
    const manifest = JSON.parse(readFileSync(require.resolve('@deepseek-ai/dsh-enterprise-web-shell/package.json'), 'utf8')) as {
      dsh?: { client?: { platform?: string } }
    }
    expect(manifest.dsh?.client?.platform).toBe('web')
  })

  it('exports corporate runtime warnings to the process console', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    const ctx = new Context()
    const fiber = ctx.plugin(ConsoleExporter, { showTime: '', levels: { default: 2 } })
    await fiber
    try {
      ctx.logger('enterprise-auth-ums').warn('employee profile sync unavailable')
      expect(output).toHaveBeenCalledWith(expect.stringContaining('employee profile sync unavailable'))
    } finally {
      await fiber.dispose()
      output.mockRestore()
    }
  })
})
