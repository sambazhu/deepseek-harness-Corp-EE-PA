/**
 * Employee extension catalog and immutable installation orchestration.
 * @module @deepseek-ai/dsh-employee-extension-market
 */

import { createHash, randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf, type LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { apply as applyMcpClient } from '@deepseek-ai/dsh-mcp-client'
import type {} from '@deepseek-ai/dsh-agent-presets'
import { createScope, type Scope, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-tools'
import {
  EnterpriseDirectoryError,
  type EmployeeAssistantRecord,
  type EmployeeExtensionInstallation,
  type EmployeeExtensionRevisionRecord,
} from '@deepseek-ai/dsh-enterprise-directory'
import {
  employeeAssistantId,
  employeeExtensionInstallId,
  employeeExtensionRevisionId,
  enterpriseExtensionCatalogId,
  type EmployeeAssistantId,
  type EmployeeExtensionInstallId,
  type EmployeeExtensionRevisionId,
  type EnterpriseExtensionCatalogId,
  type EnterprisePrincipal,
} from '@deepseek-ai/dsh-enterprise-identity'

/** Enterprise catalog entry kind. */
export type EnterpriseExtensionKind = 'mcp' | 'skill'

/** Supported or rejected runtime compatibility for one catalog record. */
export type EnterpriseExtensionCompatibility =
  | { readonly compatible: true }
  | { readonly compatible: false; readonly reason: string }

/** Common employee-visible catalog metadata. */
export interface EnterpriseExtensionCatalogRecord {
  /** Catalog collection containing the record. */
  readonly kind: EnterpriseExtensionKind
  /** Provider-issued catalog identity. */
  readonly id: EnterpriseExtensionCatalogId
  /** Employee-visible name. */
  readonly name: string
  /** Provider version selected by a new install or upgrade. */
  readonly version: string
  /** Optional employee-visible description. */
  readonly description?: string
  /** Optional catalog classification. */
  readonly category?: string
  /** Optional nested catalog classification. */
  readonly subcategory?: string
  /** Search and classification tags. */
  readonly tags: readonly string[]
  /** Whether the catalog currently permits new installs. */
  readonly active: boolean
  /** Harness runtime support or the exact incompatibility reason. */
  readonly compatibility: EnterpriseExtensionCompatibility
}

/** Employee request naming only an approved catalog record. */
export interface InstallEmployeeExtensionInput {
  /** Employee-owned assistant whose future Sessions receive the extension. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Catalog collection selected in the employee market UI. */
  readonly kind: EnterpriseExtensionKind
  /** Exact provider-issued record id; runtime fields are always re-read server-side. */
  readonly catalogId: EnterpriseExtensionCatalogId
}

/** Employee request naming one already-installed item. */
export interface RemoveEmployeeExtensionInput {
  /** Employee-owned assistant whose future Sessions lose the extension. */
  readonly employeeAssistantId: EmployeeAssistantId
  /** Stable installation identity returned by the service. */
  readonly installId: EmployeeExtensionInstallId
}

/** Employee extension market plugin configuration. */
export interface Config {
  /** Base URL of the approved catalog; omitted resolves `DSH_CORP_EXTENSION_MARKET_BASE_URL`. */
  readonly baseURL?: string
  /** Optional credential reference sent as `X-API-Key` to catalog reads. */
  readonly apiKeyRef?: string
  /** Complete catalog request deadline in milliseconds. */
  readonly requestTimeoutMs?: number
  /** Maximum accepted response body size in bytes. */
  readonly maxResponseBytes?: number
  /** Per-call deadline for MCP tools composed from installed revisions. */
  readonly mcpToolCallTimeoutMs?: number
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  baseURL: z.string(),
  apiKeyRef: z.string(),
  requestTimeoutMs: z.number().min(1).max(300_000).default(10_000),
  maxResponseBytes: z.number().step(1).min(1).max(64 * 1024 * 1024).default(16 * 1024 * 1024),
  mcpToolCallTimeoutMs: z.number().step(1).min(1).max(300_000).default(60_000),
})

interface ResolvedSpec {
  readonly baseURL: URL
  readonly apiKeyRef?: CredentialRef
  readonly requestTimeoutMs: number
  readonly maxResponseBytes: number
  readonly mcpToolCallTimeoutMs: number
}

interface MountedRevisionScope {
  readonly key: ScopeKey
  readonly scope: Scope
  references: number
}

interface RevisionScopeEntry {
  readonly promise: Promise<MountedRevisionScope>
}

interface CatalogBase {
  readonly id: EnterpriseExtensionCatalogId
  readonly name: string
  readonly version: string
  readonly description?: string
  readonly category?: string
  readonly subcategory?: string
  readonly tags: readonly string[]
  readonly active: boolean
}

interface McpCatalogDetail extends CatalogBase {
  readonly kind: 'mcp'
  readonly transport: string
  readonly authType: string
  readonly url: string
}

interface SkillCatalogDetail extends CatalogBase {
  readonly kind: 'skill'
  readonly body: string
  readonly attachmentCount: number
  readonly scriptCount: number
}

type CatalogDetail = McpCatalogDetail | SkillCatalogDetail

const CATALOG_TEXT_MAX = 2_000
const SKILL_BODY_MAX_BYTES = 1_048_576

/** Catalog operation failure with a stable employee/API classification. */
export class EmployeeExtensionMarketError extends Error {
  /**
   * @param code - stable failure classification.
   * @param message - actionable diagnostic without credentials.
   * @param options - optional underlying network or parser failure.
   */
  constructor(
    readonly code: 'catalog-unavailable' | 'catalog-not-found' | 'incompatible' | 'ownership-mismatch',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'EmployeeExtensionMarketError'
  }
}

function requiredText(value: unknown, field: string, maxLength = CATALOG_TEXT_MAX): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || value.trim() !== value || /[\r\n\u2028\u2029]/u.test(value)) {
    throw new TypeError(`${field} must be a trimmed, non-empty, single-line string of at most ${String(maxLength)} characters`)
  }
  return value
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && value.trim().length === 0) return undefined
  return requiredText(value, field)
}

function recordObject(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`${field} must be an object`)
  return value as Record<string, unknown>
}

function stringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`)
  return Object.freeze(value.map((entry, index) => requiredText(entry, `${field}[${String(index)}]`, 200)))
}

function baseRecord(value: Record<string, unknown>): CatalogBase {
  if (typeof value.is_active !== 'boolean') throw new TypeError('catalog is_active must be a boolean')
  const description = optionalText(value.description, 'catalog description')
  const category = optionalText(value.category, 'catalog category')
  const subcategory = optionalText(value.subcategory, 'catalog subcategory')
  return {
    id: enterpriseExtensionCatalogId(requiredText(value.id, 'catalog id', 512)),
    name: requiredText(value.name, 'catalog name', 200),
    version: requiredText(value.version ?? '1.0.0', 'catalog version', 100),
    ...(description === undefined ? {} : { description }),
    ...(category === undefined ? {} : { category }),
    ...(subcategory === undefined ? {} : { subcategory }),
    tags: stringArray(value.tags ?? [], 'catalog tags'),
    active: value.is_active,
  }
}

function parseDetail(kind: EnterpriseExtensionKind, value: unknown): CatalogDetail {
  const source = recordObject(value, `${kind} catalog record`)
  const base = baseRecord(source)
  if (kind === 'mcp') {
    return Object.freeze({
      ...base,
      kind,
      transport: requiredText(source.transport_type ?? 'http', 'MCP transport', 100),
      authType: requiredText(source.auth_type ?? 'none', 'MCP auth type', 100),
      url: requiredText(source.server_url, 'MCP server URL', 2_048),
    })
  }
  if (typeof source.body !== 'string') throw new TypeError('Skill body must be a string')
  const references = Array.isArray(source.references) ? source.references : []
  const attachmentCount = references.filter(entry => recordObject(entry, 'Skill reference').type === 'attachment').length
  const scripts = Array.isArray(source.scripts) ? source.scripts : []
  return Object.freeze({ ...base, kind, body: source.body, attachmentCount, scriptCount: scripts.length })
}

function mcpUrl(value: string): string | undefined {
  try {
    const parsed = new URL(value)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username !== '' || parsed.password !== '') return undefined
    return parsed.href
  } catch {
    return undefined
  }
}

function compatibility(detail: CatalogDetail): EnterpriseExtensionCompatibility {
  if (!detail.active) return Object.freeze({ compatible: false, reason: 'This catalog record is inactive.' })
  if (detail.kind === 'mcp') {
    if (detail.transport !== 'http') {
      return Object.freeze({ compatible: false, reason: `MCP transport "${detail.transport}" is not supported by the employee runtime.` })
    }
    if (detail.authType !== 'none') {
      return Object.freeze({ compatible: false, reason: `MCP authentication type "${detail.authType}" is not supported yet.` })
    }
    if (mcpUrl(detail.url) === undefined) {
      return Object.freeze({ compatible: false, reason: 'MCP server URL is not an absolute HTTP or HTTPS endpoint without embedded credentials.' })
    }
    return Object.freeze({ compatible: true })
  }
  if (detail.attachmentCount !== 0 || detail.scriptCount !== 0) {
    return Object.freeze({ compatible: false, reason: 'Skill attachments and scripts require managed materialization support.' })
  }
  if (detail.body.length === 0 || Buffer.byteLength(detail.body, 'utf8') > SKILL_BODY_MAX_BYTES) {
    return Object.freeze({ compatible: false, reason: `Skill body must be non-empty and at most ${String(SKILL_BODY_MAX_BYTES)} bytes.` })
  }
  return Object.freeze({ compatible: true })
}

function catalogRecord(detail: CatalogDetail): EnterpriseExtensionCatalogRecord {
  return Object.freeze({
    kind: detail.kind,
    id: detail.id,
    name: detail.name,
    version: detail.version,
    ...(detail.description === undefined ? {} : { description: detail.description }),
    ...(detail.category === undefined ? {} : { category: detail.category }),
    ...(detail.subcategory === undefined ? {} : { subcategory: detail.subcategory }),
    tags: detail.tags,
    active: detail.active,
    compatibility: compatibility(detail),
  })
}

function toleratedText(value: unknown, field: string, maxLength = CATALOG_TEXT_MAX): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && value.trim().length === 0) return undefined
  try {
    return requiredText(value, field, maxLength)
  } catch (_error: unknown) {
    return undefined
  }
}

function malformedCatalogRecord(kind: EnterpriseExtensionKind, value: unknown): EnterpriseExtensionCatalogRecord | undefined {
  let source: Record<string, unknown>
  try {
    source = recordObject(value, `${kind} catalog record`)
  } catch (_error: unknown) {
    return undefined
  }
  const id = toleratedText(source.id, 'catalog id', 512)
  const name = toleratedText(source.name, 'catalog name', 200)
  if (id === undefined || name === undefined) return undefined
  const version = toleratedText(source.version, 'catalog version', 100) ?? 'unknown'
  const description = toleratedText(source.description, 'catalog description')
  const category = toleratedText(source.category, 'catalog category')
  const subcategory = toleratedText(source.subcategory, 'catalog subcategory')
  const tags = Array.isArray(source.tags)
    ? source.tags.flatMap((entry, index) => {
      const tag = toleratedText(entry, `catalog tags[${String(index)}]`, 200)
      return tag === undefined ? [] : [tag]
    })
    : []
  return Object.freeze({
    kind,
    id: enterpriseExtensionCatalogId(id),
    name,
    version,
    ...(description === undefined ? {} : { description }),
    ...(category === undefined ? {} : { category }),
    ...(subcategory === undefined ? {} : { subcategory }),
    tags: Object.freeze(tags),
    active: source.is_active !== false,
    compatibility: Object.freeze({ compatible: false, reason: 'This catalog record is malformed and cannot be installed.' }),
  })
}

async function readResponseBytes(response: Response, limit: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel()
    throw new EmployeeExtensionMarketError('catalog-unavailable', `enterprise extension market response exceeds ${String(limit)} bytes`)
  }
  if (response.body === null) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > limit) {
        await reader.cancel()
        throw new EmployeeExtensionMarketError('catalog-unavailable', `enterprise extension market response exceeds ${String(limit)} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Resolve and validate deployment configuration before the first catalog request.
 * @param config - explicit plugin configuration, which takes precedence over the launch environment.
 * @param environment - immutable startup environment used for the default market URL.
 * @returns validated runtime settings with a normalized catalog URL.
 */
export function resolveSpec(config: Config, environment?: LaunchEnvironmentSnapshot): ResolvedSpec {
  const configuredBaseURL = config.baseURL ?? environment?.get('DSH_CORP_EXTENSION_MARKET_BASE_URL')?.value
  if (configuredBaseURL === undefined || configuredBaseURL.length === 0) {
    throw new TypeError('employee extension market requires baseURL or DSH_CORP_EXTENSION_MARKET_BASE_URL')
  }
  let baseURL: URL
  try {
    baseURL = new URL(configuredBaseURL)
  } catch {
    throw new TypeError('employee extension market baseURL must be an absolute http or https URL')
  }
  if ((baseURL.protocol !== 'http:' && baseURL.protocol !== 'https:') || baseURL.username !== '' || baseURL.password !== '') {
    throw new TypeError('employee extension market baseURL must be an absolute http or https URL without embedded credentials')
  }
  if (baseURL.search !== '' || baseURL.hash !== '') throw new TypeError('employee extension market baseURL must not contain a query or fragment')
  const normalized = new URL(baseURL.href.endsWith('/') ? baseURL.href : `${baseURL.href}/`)
  return Object.freeze({
    baseURL: normalized,
    ...(config.apiKeyRef === undefined ? {} : { apiKeyRef: credentialRef(config.apiKeyRef) }),
    requestTimeoutMs: config.requestTimeoutMs ?? 10_000,
    maxResponseBytes: config.maxResponseBytes ?? 16 * 1024 * 1024,
    mcpToolCallTimeoutMs: config.mcpToolCallTimeoutMs ?? 60_000,
  })
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    employeeExtensionMarket: EmployeeExtensionMarket
  }
}

/** Approved catalog reader and employee-owned immutable revision publisher. */
export class EmployeeExtensionMarket extends Service {
  static inject = ['agentPresets', 'credentials', 'enterpriseDirectory', 'skills', 'tools']
  static Config = Config
  private readonly spec: ResolvedSpec
  private readonly selfCtx: Context
  private readonly revisionScopes = new Map<string, RevisionScopeEntry>()

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'employeeExtensionMarket')
    this.selfCtx = ctx
    this.spec = resolveSpec(config, launchEnvironmentOf(ctx))
  }

  private async request(path: string): Promise<unknown> {
    const headers = new Headers({ Accept: 'application/json' })
    if (this.spec.apiKeyRef !== undefined) {
      const resolved = await this.ctx.credentials.resolve(this.spec.apiKeyRef)
      if (resolved === undefined) throw new EmployeeExtensionMarketError('catalog-unavailable', 'enterprise extension market API credential is not configured')
      headers.set('X-API-Key', resolved.value)
    }
    let response: Response
    try {
      response = await fetch(new URL(path, this.spec.baseURL), {
        headers,
        signal: AbortSignal.timeout(this.spec.requestTimeoutMs),
      })
    } catch (error: unknown) {
      throw new EmployeeExtensionMarketError('catalog-unavailable', 'enterprise extension market request failed', { cause: error })
    }
    if (response.status === 404) throw new EmployeeExtensionMarketError('catalog-not-found', 'enterprise extension catalog record was not found')
    if (!response.ok) throw new EmployeeExtensionMarketError('catalog-unavailable', `enterprise extension market returned HTTP ${String(response.status)}`)
    const bytes = await readResponseBytes(response, this.spec.maxResponseBytes)
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
    } catch (error: unknown) {
      throw new EmployeeExtensionMarketError('catalog-unavailable', 'enterprise extension market returned invalid UTF-8 JSON', { cause: error })
    }
  }

  private async detail(kind: EnterpriseExtensionKind, id: EnterpriseExtensionCatalogId): Promise<CatalogDetail> {
    try {
      return parseDetail(kind, await this.request(`api/v1/${kind === 'mcp' ? 'mcps' : 'skills'}/${encodeURIComponent(id)}`))
    } catch (error: unknown) {
      if (error instanceof EmployeeExtensionMarketError) throw error
      throw new EmployeeExtensionMarketError('catalog-unavailable', 'enterprise extension market returned an invalid catalog record', { cause: error })
    }
  }

  private async ownedAssistant(principal: EnterprisePrincipal, id: EmployeeAssistantId): Promise<EmployeeAssistantRecord> {
    const assistant = await this.ctx.enterpriseDirectory.getEmployeeAssistant(id)
    if (assistant === undefined) throw new EnterpriseDirectoryError('not-found', `employee assistant "${id}" was not found`)
    if (assistant.employeeId !== principal.employeeId) {
      throw new EmployeeExtensionMarketError('ownership-mismatch', 'employee assistant is not owned by the authenticated employee')
    }
    if (assistant.status !== 'active') throw new EnterpriseDirectoryError('disabled', `employee assistant "${id}" is disabled`)
    return assistant
  }

  /**
   * List employee-visible records from one approved catalog collection.
   * @param kind - MCP or Skill collection.
   * @returns catalog metadata with explicit runtime compatibility.
   */
  async listCatalog(kind: EnterpriseExtensionKind): Promise<EnterpriseExtensionCatalogRecord[]> {
    const value = await this.request(`api/v1/${kind === 'mcp' ? 'mcps' : 'skills'}?limit=1000`)
    if (!Array.isArray(value)) throw new EmployeeExtensionMarketError('catalog-unavailable', 'enterprise extension market list response must be an array')
    const records: EnterpriseExtensionCatalogRecord[] = []
    for (const [index, entry] of value.entries()) {
      try {
        records.push(catalogRecord(parseDetail(kind, entry)))
      } catch (_error: unknown) {
        const fallback = malformedCatalogRecord(kind, entry)
        this.ctx.logger.warn(
          `enterprise extension market contained invalid ${kind} catalog runtime fields at list index ${String(index)}`,
        )
        if (fallback !== undefined) records.push(fallback)
      }
    }
    return records
  }

  /**
   * Install or upgrade one approved record for future Sessions. The browser
   * supplies no URL, command, transport, body, or runtime argument.
   * @param principal - authenticated active employee.
   * @param input - owned assignment and catalog identity.
   * @returns newly published immutable revision.
   */
  async install(principal: EnterprisePrincipal, input: InstallEmployeeExtensionInput): Promise<EmployeeExtensionRevisionRecord> {
    const assistant = await this.ownedAssistant(principal, employeeAssistantId(input.employeeAssistantId))
    const detail = await this.detail(input.kind, enterpriseExtensionCatalogId(input.catalogId))
    const support = compatibility(detail)
    if (!support.compatible) throw new EmployeeExtensionMarketError('incompatible', support.reason)
    const current = assistant.extensionRevisionId === undefined
      ? undefined
      : await this.ctx.enterpriseDirectory.getEmployeeExtensionRevision(assistant.extensionRevisionId)
    if (assistant.extensionRevisionId !== undefined && current === undefined) {
      throw new EnterpriseDirectoryError('invalid-state', `employee extension revision "${assistant.extensionRevisionId}" was not found`)
    }
    const existing = current?.installations.find(item => item.kind === input.kind && item.catalogId === input.catalogId)
    const installation = this.snapshot(detail, existing?.id ?? employeeExtensionInstallId(randomUUID()))
    const installations = [...current?.installations ?? []].filter(item => item.id !== installation.id)
    installations.push(installation)
    return await this.ctx.enterpriseDirectory.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      ...(assistant.extensionRevisionId === undefined ? {} : { expectedCurrentRevisionId: assistant.extensionRevisionId }),
      installations,
    })
  }

  /**
   * Remove one owned installation from future Sessions while retaining every
   * earlier immutable revision for existing Session recovery.
   * @param principal - authenticated active employee.
   * @param input - owned assignment and installation identity.
   * @returns newly published immutable revision.
   */
  async remove(principal: EnterprisePrincipal, input: RemoveEmployeeExtensionInput): Promise<EmployeeExtensionRevisionRecord> {
    const assistant = await this.ownedAssistant(principal, employeeAssistantId(input.employeeAssistantId))
    if (assistant.extensionRevisionId === undefined) throw new EnterpriseDirectoryError('not-found', 'employee extension installation was not found')
    const current = await this.ctx.enterpriseDirectory.getEmployeeExtensionRevision(assistant.extensionRevisionId)
    if (current === undefined) throw new EnterpriseDirectoryError('invalid-state', `employee extension revision "${assistant.extensionRevisionId}" was not found`)
    const installId = employeeExtensionInstallId(input.installId)
    const installations = current.installations.filter(item => item.id !== installId)
    if (installations.length === current.installations.length) throw new EnterpriseDirectoryError('not-found', `employee extension installation "${installId}" was not found`)
    return await this.ctx.enterpriseDirectory.createEmployeeExtensionRevision({
      employeeAssistantId: assistant.id,
      expectedCurrentRevisionId: current.id,
      installations,
    })
  }

  /**
   * Read the authenticated employee's current installed snapshot.
   * @param principal - authenticated active employee.
   * @param assistantId - employee-owned assistant assignment.
   * @returns current installation list, or an empty list before the first revision.
   */
  async listInstalled(principal: EnterprisePrincipal, assistantId: EmployeeAssistantId): Promise<readonly EmployeeExtensionInstallation[]> {
    const assistant = await this.ownedAssistant(principal, employeeAssistantId(assistantId))
    if (assistant.extensionRevisionId === undefined) return Object.freeze([])
    const revision = await this.ctx.enterpriseDirectory.getEmployeeExtensionRevision(
      employeeExtensionRevisionId(assistant.extensionRevisionId),
    )
    if (revision === undefined) throw new EnterpriseDirectoryError('invalid-state', `employee extension revision "${assistant.extensionRevisionId}" was not found`)
    return revision.installations
  }

  /**
   * Compose the ownership-recorded revision between one unpublished Agent and
   * its preset. The standing revision scope is shared by every live Session on
   * that exact immutable snapshot.
   * @param agentCtx - unpublished Agent scope from the factory setup callback.
   * @param revisionId - immutable revision recorded in Session ownership.
   * @param agentPreset - ownership-recorded preset id.
   * @returns after every Skill registration and MCP initial connection is ready.
   */
  async mountRevision(agentCtx: Context, revisionId: EmployeeExtensionRevisionId, agentPreset: string): Promise<void> {
    const presets = this.ctx.agentPresets
    const presetKey = await presets.standingKeyFor(agentPreset)
    const { entry, mounted } = await this.ensureRevisionScope(revisionId, presetKey)
    try {
      await presets.mount(agentCtx, agentPreset, { parent: mounted.key })
    } catch (error: unknown) {
      if (mounted.references === 0 && this.revisionScopes.get(revisionId) === entry) {
        this.revisionScopes.delete(revisionId)
        await mounted.scope.dispose()
      }
      throw error
    }
    mounted.references += 1
    agentCtx.effect(() => {
      return async () => {
        mounted.references -= 1
        if (mounted.references !== 0 || this.revisionScopes.get(revisionId) !== entry) return
        this.revisionScopes.delete(revisionId)
        await mounted.scope.dispose()
      }
    }, 'employee-extension-market.revision')
  }

  private async ensureRevisionScope(
    revisionId: EmployeeExtensionRevisionId,
    presetKey: ScopeKey,
  ): Promise<{ readonly entry: RevisionScopeEntry; readonly mounted: MountedRevisionScope }> {
    const existing = this.revisionScopes.get(revisionId)
    if (existing !== undefined) return { entry: existing, mounted: await existing.promise }
    const promise = this.createRevisionScope(revisionId, presetKey).catch((error: unknown) => {
      this.revisionScopes.delete(revisionId)
      throw error
    })
    const entry: RevisionScopeEntry = { promise }
    this.revisionScopes.set(revisionId, entry)
    return { entry, mounted: await promise }
  }

  private async createRevisionScope(
    revisionId: EmployeeExtensionRevisionId,
    presetKey: ScopeKey,
  ): Promise<MountedRevisionScope> {
    const revision = await this.ctx.enterpriseDirectory.getEmployeeExtensionRevision(revisionId)
    if (revision === undefined) throw new EnterpriseDirectoryError('not-found', `employee extension revision "${revisionId}" was not found`)
    const key: ScopeKey = { employeeExtensionRevisionId: revision.id }
    const scope = createScope(this.selfCtx, key, { parent: presetKey })
    try {
      const skills = scope.ctx.skills
      for (const installation of revision.installations) {
        if (installation.kind === 'skill') {
          skills.register({
            name: installation.skillName,
            description: installation.description,
            source: 'enterprise-market',
            provider: 'employee-extension-market',
            content: installation.body,
          })
          continue
        }
        const headers: Record<string, string> = {}
        for (const [name, ref] of Object.entries(installation.headers)) {
          const resolved = await this.ctx.credentials.resolve(ref)
          if (resolved === undefined) {
            throw new EmployeeExtensionMarketError('incompatible', `credential for installed MCP "${installation.name}" is not configured`)
          }
          headers[name] = resolved.value
        }
        await applyMcpClient(scope.ctx, {
          transport: 'streamable-http',
          serverName: installation.serverName,
          url: installation.url,
          headers,
          toolCallTimeoutMs: this.spec.mcpToolCallTimeoutMs,
          failOnStartupError: true,
        })
      }
      return { key, scope, references: 0 }
    } catch (error: unknown) {
      await scope.dispose()
      throw error
    }
  }

  private snapshot(detail: CatalogDetail, id: EmployeeExtensionInstallId): EmployeeExtensionInstallation {
    if (detail.kind === 'mcp') {
      const digest = createHash('sha256').update(detail.id).digest('hex').slice(0, 12)
      return Object.freeze({
        id,
        kind: 'mcp',
        catalogId: detail.id,
        name: detail.name,
        version: detail.version,
        serverName: `market_${digest}`,
        url: new URL(detail.url).href,
        headers: Object.freeze({}),
      })
    }
    return Object.freeze({
      id,
      kind: 'skill',
      catalogId: detail.id,
      name: detail.name,
      version: detail.version,
      skillName: `market-${createHash('sha256').update(detail.id).digest('hex').slice(0, 12)}`,
      description: detail.description ?? detail.name,
      body: detail.body,
    })
  }
}

export default EmployeeExtensionMarket
