/** Server-rendered employee WeCom binding page. */

import type { EmployeeWecomBindingView } from '@deepseek-ai/dsh-channel-wecom'

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

/**
 * Render one authenticated employee's personal WeCom bot binding flow.
 * @param view - credential-free binding and challenge state.
 * @param error - optional operation failure safe for the employee.
 * @returns complete no-script HTML document.
 */
export function renderWecomBindingPage(view: EmployeeWecomBindingView, error?: string): string {
  const status = view.status
  const challenge = view.verificationCode
  const state = status === undefined
    ? `<form method="post" action="/corp/wecom/bind">
        <label>Bot ID<input name="botId" required autocomplete="off"></label>
        <label>Secret<input name="secret" type="password" required autocomplete="new-password"></label>
        <button type="submit">保存并连接</button>
      </form>`
    : `<section class="card">
        <p><strong>Bot ID：</strong>${escapeHtml(status.botId)}</p>
        <p><strong>身份状态：</strong>${status.bindingState === 'active' ? '已绑定' : '待验证'}</p>
        <p><strong>连接状态：</strong>${escapeHtml(status.state)}</p>
        ${status.lastError === undefined ? '' : `<p class="error">连接诊断：${escapeHtml(status.lastError)}</p>`}
        ${challenge === undefined ? '' : `<p>请在企业微信中私聊该机器人，发送：</p><code>绑定 ${escapeHtml(challenge)}</code>`}
        ${status.bindingState === 'pending' ? '<form method="post" action="/corp/wecom/code"><button type="submit">重新生成验证码</button></form>' : ''}
        ${status.state === 'failed' ? '<form method="post" action="/corp/wecom/retry"><button type="submit">重试连接</button></form>' : ''}
        <form method="post" action="/corp/wecom/unbind"><button class="danger" type="submit">解除绑定</button></form>
      </section>`
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>绑定企业微信机器人</title><style>
body{font-family:system-ui,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;color:#172033}h1{font-size:28px}.card,form{display:grid;gap:14px}label{display:grid;gap:6px}input{padding:10px;border:1px solid #aab3c2;border-radius:8px}button{width:max-content;padding:9px 16px;border:0;border-radius:8px;background:#1769e0;color:white;cursor:pointer}.danger{background:#b42318}code{display:block;width:max-content;padding:12px 16px;background:#eef3fb;border-radius:8px;font-size:18px}.error{color:#b42318}.steps{line-height:1.8}a{color:#1769e0}</style></head>
<body><p><a href="/">← 返回员工助理</a></p><h1>绑定个人企业微信机器人</h1>
<ol class="steps"><li>在企业微信中创建自己的 AI 机器人，取得 Bot ID 和 Secret。</li><li>在本页保存凭据，系统将建立官方长连接。</li><li>按页面提示私聊机器人并发送一次性验证码，完成员工身份绑定。</li></ol>
${error === undefined ? '' : `<p class="error">${escapeHtml(error)}</p>`}${state}
</body></html>`
}
