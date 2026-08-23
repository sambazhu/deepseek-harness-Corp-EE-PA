/** Framework-free UMS login page rendered before the Web client is authorized to boot. */

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Render the corporate login document.
 * @param error - optional credential-free provider diagnostic.
 * @returns complete HTML document.
 */
export function renderLoginPage(error?: string): string {
  const errorBlock = error === undefined
    ? ''
    : `<div class="error" role="alert">${escapeHtml(error)}</div>`
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>登录 · 企业员工助理</title>
  <style>
    :root { color-scheme: light; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f6f8; color: #17191d; }
    main { width: min(420px, calc(100vw - 32px)); padding: 36px; background: #fff; border: 1px solid #e2e4e8; border-radius: 16px; box-shadow: 0 16px 48px rgb(15 23 42 / 8%); }
    .brand { margin: 0 0 8px; font-size: 13px; font-weight: 700; letter-spacing: .12em; }
    h1 { margin: 0; font-size: 26px; line-height: 1.35; }
    .hint { margin: 10px 0 26px; color: #656b75; font-size: 14px; line-height: 1.6; }
    label { display: grid; gap: 8px; margin-top: 16px; font-size: 14px; font-weight: 600; }
    input { width: 100%; height: 44px; padding: 0 12px; border: 1px solid #cfd3da; border-radius: 8px; font: inherit; outline: none; }
    input:focus { border-color: #17191d; box-shadow: 0 0 0 3px rgb(23 25 29 / 10%); }
    button { width: 100%; height: 44px; margin-top: 24px; border: 0; border-radius: 8px; background: #17191d; color: #fff; font: inherit; font-weight: 650; cursor: pointer; }
    button:hover { background: #2b2e34; }
    .error { margin-top: 18px; padding: 11px 12px; border-radius: 8px; background: #fff1f0; color: #a82822; font-size: 13px; line-height: 1.5; }
  </style>
</head>
<body>
  <main>
    <p class="brand">DEEPSEEK HARNESS</p>
    <h1>登录企业员工助理</h1>
    <p class="hint">请使用企业 AD 账号登录。账号密码仅用于本次 UMS 认证。</p>
    <form method="post" action="/corp/auth/login">
      <label>AD 账号<input name="username" autocomplete="username" required autofocus></label>
      <label>AD 密码<input name="password" type="password" autocomplete="current-password" required></label>
      ${errorBlock}
      <button type="submit">登录</button>
    </form>
  </main>
</body>
</html>`
}
