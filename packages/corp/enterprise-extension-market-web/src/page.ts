/** Server-rendered employee MCP and Skill market page. */

import type { EmployeeExtensionInstallation } from '@deepseek-ai/dsh-enterprise-directory'
import type { EnterpriseExtensionCatalogRecord } from '@deepseek-ai/dsh-employee-extension-market'

/** Credential-free data needed to render one employee's approved extension market. */
export interface EmployeeExtensionMarketPageView {
  /** Current immutable installation snapshot. */
  readonly installed: readonly EmployeeExtensionInstallation[]
  /** Employee-visible catalog records from both approved collections. */
  readonly catalog: readonly EnterpriseExtensionCatalogRecord[]
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function installedCard(installation: EmployeeExtensionInstallation): string {
  return `<article class="installed"><div><strong>${escapeHtml(installation.name)}</strong><span>${installation.kind.toUpperCase()} · ${escapeHtml(installation.version)}</span></div>
    <form method="post" action="/corp/extensions/remove"><input type="hidden" name="installId" value="${escapeHtml(installation.id)}"><button class="danger" type="submit">卸载</button></form></article>`
}

function catalogCard(record: EnterpriseExtensionCatalogRecord, installed: EmployeeExtensionInstallation | undefined): string {
  const blockedReason = record.compatibility.compatible ? '' : record.compatibility.reason
  const ready = record.active && record.compatibility.compatible
  const status = !record.active
    ? '<span class="badge muted">已停用</span>'
    : record.compatibility.compatible
      ? '<span class="badge ready">可安装</span>'
      : `<span class="badge blocked" title="${escapeHtml(blockedReason)}">暂不兼容</span>`
  const action = ready
    ? installed?.version === record.version
      ? '<button type="button" disabled>已安装</button>'
      : `<form method="post" action="/corp/extensions/install"><input type="hidden" name="kind" value="${record.kind}"><input type="hidden" name="catalogId" value="${escapeHtml(record.id)}"><button type="submit">${installed === undefined ? '安装' : `升级到 ${escapeHtml(record.version)}`}</button></form>`
    : `<p class="reason">${!record.active ? '市场已停止该条目的新安装。' : escapeHtml(blockedReason)}</p>`
  const tags = record.tags.length === 0 ? '' : `<p class="tags">${record.tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}</p>`
  return `<article class="catalog-card"><header><div><h3>${escapeHtml(record.name)}</h3><p class="meta">${record.kind.toUpperCase()} · ${escapeHtml(record.version)}</p></div>${status}</header>
    ${record.description === undefined ? '' : `<p>${escapeHtml(record.description)}</p>`}${tags}${action}</article>`
}

/**
 * Render one authenticated employee's approved extension market.
 * @param view - credential-free installed state and catalog metadata.
 * @param notice - optional operation result presented after a redirect-free failure.
 * @returns complete no-script HTML document.
 */
export function renderEmployeeExtensionMarketPage(view: EmployeeExtensionMarketPageView, notice?: string): string {
  const installedByCatalog = new Map(view.installed.map(item => [`${item.kind}\0${item.catalogId}`, item] as const))
  const sections = (['mcp', 'skill'] as const).map((kind) => {
    const cards = view.catalog.filter(item => item.kind === kind)
      .map(item => catalogCard(item, installedByCatalog.get(`${item.kind}\0${item.id}`))).join('')
    return `<section><h2>${kind === 'mcp' ? 'MCP 服务' : 'Skills'}</h2><div class="catalog-grid">${cards === '' ? '<p>市场暂无条目。</p>' : cards}</div></section>`
  }).join('')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MCP / Skills 市场</title><style>
:root{color-scheme:light}body{font-family:system-ui,sans-serif;max-width:1080px;margin:40px auto;padding:0 24px;color:#172033;background:#f7f9fc}a{color:#1769e0}h1{margin-bottom:8px}h2{margin-top:32px}.lead,.meta{color:#596579}.notice{padding:12px 14px;border-radius:8px;background:#fff2f0;color:#b42318}.installed-list{display:grid;gap:10px}.installed{display:flex;justify-content:space-between;align-items:center;padding:14px 16px;background:white;border:1px solid #dce2eb;border-radius:10px}.installed div{display:grid;gap:4px}.installed span{font-size:12px;color:#596579}.catalog-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}.catalog-card{display:flex;flex-direction:column;gap:10px;min-height:190px;padding:16px;background:white;border:1px solid #dce2eb;border-radius:12px}.catalog-card header{display:flex;justify-content:space-between;gap:12px}.catalog-card h3,.catalog-card p{margin:0}.badge{height:max-content;padding:4px 8px;border-radius:999px;font-size:12px;white-space:nowrap}.ready{background:#e8f7ee;color:#137333}.blocked{background:#fff3e0;color:#9a4d00}.muted{background:#edf0f4;color:#596579}.tags{display:flex;flex-wrap:wrap;gap:5px}.tags span{padding:3px 7px;border-radius:6px;background:#eef3fb;font-size:11px}.reason{color:#7b4d00;font-size:13px}button{width:max-content;padding:8px 14px;border:0;border-radius:8px;background:#1769e0;color:white;cursor:pointer}button:disabled{background:#aab3c2;cursor:default}.danger{background:#b42318}</style></head>
<body><p><a href="/">← 返回员工助理</a></p><h1>MCP / Skills 市场</h1><p class="lead">仅可安装企业内部市场已经审核并处于兼容状态的扩展。安装或卸载只影响之后创建的会话，已有会话继续使用创建时的版本。</p>
${notice === undefined ? '' : `<p class="notice">${escapeHtml(notice)}</p>`}<section><h2>当前已安装</h2><div class="installed-list">${view.installed.length === 0 ? '<p>尚未安装扩展。</p>' : view.installed.map(installedCard).join('')}</div></section>${sections}</body></html>`
}
