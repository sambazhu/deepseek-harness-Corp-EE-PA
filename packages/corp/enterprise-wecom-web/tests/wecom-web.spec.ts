import { afterEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { employeeId, enterpriseChannelAccountId } from '@deepseek-ai/dsh-enterprise-identity'
import { renderWecomBindingPage } from '../src/page.ts'
import { application, post, principal } from './fixture.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function rawForm(baseURL: string, contentLength: number | undefined, body: string): Promise<{ status: number; body: string }> {
  const url = new URL('/corp/wecom/bind', baseURL)
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: 'POST',
      headers: {
        cookie: 'fixture=session',
        'content-type': 'application/x-www-form-urlencoded',
        ...(contentLength === undefined ? { 'transfer-encoding': 'chunked' } : { 'content-length': String(contentLength) }),
      },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => {
        chunks.push(chunk as Buffer)
      })
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}

describe('employee WeCom Web binding flow', () => {
  it('requires the authenticated employee and keeps the secret out of rendered responses', async () => {
    const { ctx, baseURL, channels } = await application()
    contexts.push(ctx)
    const anonymous = await fetch(`${baseURL}/corp/wecom`)
    expect(anonymous.status).toBe(401)
    await expect(anonymous.json()).resolves.toEqual({ error: 'authentication-required' })

    const initial = await fetch(`${baseURL}/corp/wecom`, { headers: { cookie: 'fixture=session' } })
    expect(initial.status).toBe(200)
    expect(await initial.text()).toContain('绑定个人企业微信机器人')

    const secret = 'employee-private-secret'
    const bound = await fetch(`${baseURL}/corp/wecom/bind`, post(new URLSearchParams({
      botId: 'employee-bot',
      secret,
    })))
    expect(bound.status).toBe(303)
    expect(bound.headers.get('location')).toBe('/corp/wecom')
    expect(channels.calls).toEqual([`bind:${principal.employeeId}:employee-bot:${secret}`])

    const pending = await fetch(`${baseURL}/corp/wecom`, { headers: { cookie: 'fixture=session' } })
    const pendingHtml = await pending.text()
    expect(pendingHtml).toContain('绑定 12345678')
    expect(pendingHtml).not.toContain(secret)
  })

  it('routes retry, code regeneration, and unbind only to the current employee', async () => {
    const { ctx, baseURL, channels } = await application()
    contexts.push(ctx)
    for (const action of ['retry', 'code', 'unbind'] as const) {
      const response = await fetch(`${baseURL}/corp/wecom/${action}`, post())
      expect(response.status).toBe(303)
    }
    expect(channels.calls).toEqual([
      `retry:${principal.employeeId}`,
      `code:${principal.employeeId}`,
      `unbind:${principal.employeeId}`,
    ])
    expect((await fetch(`${baseURL}/corp/wecom/unbind`, { headers: { cookie: 'fixture=session' } })).status).toBe(405)
    expect((await fetch(`${baseURL}/corp/wecom`, { method: 'POST', headers: { cookie: 'fixture=session' } })).status).toBe(405)
    const head = await fetch(`${baseURL}/corp/wecom`, { method: 'HEAD', headers: { cookie: 'fixture=session' } })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect((await fetch(`${baseURL}/corp/wecom/retry`, { method: 'POST' })).status).toBe(401)
  })

  it('rejects malformed bind forms without echoing submitted secrets', async () => {
    const { ctx, baseURL, channels } = await application()
    contexts.push(ctx)
    const response = await fetch(`${baseURL}/corp/wecom/bind`, {
      method: 'POST',
      headers: { cookie: 'fixture=session', 'content-type': 'application/json' },
      body: JSON.stringify({ secret: 'must-not-echo' }),
    })
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain('must-not-echo')
    expect(channels.calls).toEqual([])
  })

  it('rejects missing and oversized form values and normalizes non-Error operation failures', async () => {
    const { ctx, baseURL, channels } = await application()
    contexts.push(ctx)
    const missing = await fetch(`${baseURL}/corp/wecom/bind`, post(new URLSearchParams()))
    expect(missing.status).toBe(400)

    const declaredBody = `botId=bot&secret=${'x'.repeat(20_000)}`
    const declared = await rawForm(baseURL, Buffer.byteLength(declaredBody), declaredBody)
    expect(declared.status).toBe(400)
    const streamed = await rawForm(baseURL, undefined, `botId=bot&secret=${'x'.repeat(17_000)}`)
    expect(streamed.status).toBe(400)

    vi.spyOn(channels, 'retry').mockRejectedValueOnce('fixture non-error')
    const nonError = await fetch(`${baseURL}/corp/wecom/retry`, post())
    expect(nonError.status).toBe(400)
    expect(await nonError.text()).toContain('企业微信机器人操作失败。')
  })

  it('renders active failure controls and escapes provider diagnostics', () => {
    const html = renderWecomBindingPage({
      status: {
        employeeId: employeeId('22222222-2222-4222-8222-222222222222'),
        botId: enterpriseChannelAccountId('bot-<active>'),
        bindingState: 'active',
        state: 'failed',
        lastError: 'failed <unsafe>',
      },
    }, 'operation <failed>')
    expect(html).toContain('身份状态：</strong>已绑定')
    expect(html).toContain('重试连接')
    expect(html).not.toContain('重新生成验证码')
    expect(html).toContain('bot-&lt;active&gt;')
    expect(html).toContain('failed &lt;unsafe&gt;')
    expect(html).toContain('operation &lt;failed&gt;')
  })
})
