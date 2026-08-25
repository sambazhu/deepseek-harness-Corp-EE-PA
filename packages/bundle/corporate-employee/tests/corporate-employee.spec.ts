import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as yaml from 'js-yaml'
import { Context, Service } from '@deepseek-ai/cordis'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import ConsoleExporter from '@deepseek-ai/cordis-plugin-logger-console'
import {
  composeEntries,
  healProfilesModuleFallback,
  loadProfile,
  resolveProfileDir,
} from '@deepseek-ai/dsh-app-boot'
import EnterpriseWebSessionService from '@deepseek-ai/dsh-enterprise-web-auth'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function packageRoot(): string {
  return fileURLToPath(new URL('..', import.meta.url))
}

class FixtureEnterpriseAuth extends Service {
  constructor(ctx: Context) { super(ctx, 'enterpriseAuth') }
}

class FixtureEnterpriseDirectory extends Service {
  constructor(ctx: Context) { super(ctx, 'enterpriseDirectory') }
}

class FixtureWebServer extends Service {
  constructor(ctx: Context) { super(ctx, 'webServer') }
  register(_route: unknown): () => void { return () => {} }
  registerGuard(_guard: unknown): () => void { return () => {} }
  registerUpgradeGuard(_guard: unknown): () => void { return () => {} }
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
    expect(rows.find(row => row.id === 'enterprise-web-auth')).toMatchObject({
      name: '@deepseek-ai/dsh-enterprise-web-auth',
      config: {},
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

  it('activates the composed enterprise Web authentication row through the real Loader', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-corporate-loader-'))
    roots.push(home)
    const installAnchor = fileURLToPath(new URL('../../../../apps/cli/package.json', import.meta.url))
    healProfilesModuleFallback(installAnchor, home)
    const profile = loadProfile('test', 'corporate', installAnchor, home)
    const row = composeEntries(profile.layers.map(layer => layer.patches))
      .find(candidate => candidate.id === 'enterprise-web-auth')
    if (row === undefined) throw new Error('corporate profile must mount enterprise Web authentication')
    const config = row.config as unknown
    if (typeof config !== 'object' || config === null || Array.isArray(config)) {
      throw new TypeError('enterprise Web authentication config must be a mapping')
    }

    const ctx = new Context()
    await ctx.plugin(FixtureEnterpriseAuth)
    await ctx.plugin(FixtureEnterpriseDirectory)
    await ctx.plugin(FixtureWebServer)
    await ctx.plugin(Loader)
    ctx.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (specifier !== '@deepseek-ai/dsh-enterprise-web-auth') {
          throw new Error(`unexpected Loader import: ${specifier}`)
        }
        return EnterpriseWebSessionService
      },
    } as unknown as NonNullable<typeof ctx.loader.internal>
    try {
      await ctx.loader.create({ name: row.name, config })
      await ctx.loader.await()
      expect(ctx.enterpriseWebSessions).toBeInstanceOf(EnterpriseWebSessionService)
    } finally {
      await ctx.fiber.dispose()
    }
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
