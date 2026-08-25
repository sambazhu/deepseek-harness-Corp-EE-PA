// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { EnterpriseIdentityBanner } from '../src/client/EnterpriseIdentityBanner.tsx'
import { apply, inject } from '../src/client/index.ts'
import { apply as applyHost } from '../src/index.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t = (key: string, params?: Record<string, unknown>): string => {
  if (key === 'greeting') return `${String(params?.name)} 员工，欢迎您`
  if (key === 'greetingPrimary') return `${String(params?.name)} 员工，${String(params?.primary)} 一级部门，欢迎您`
  if (key === 'greetingPrimarySecondary') {
    return `${String(params?.name)} 员工，${String(params?.primary)} 一级部门，${String(params?.secondary)} 二级部门，欢迎您`
  }
  if (key === 'wecom') return '企微机器人'
  if (key === 'extensionMarket') return 'MCP/Skills 市场'
  return '退出'
}

describe('enterprise Web shell browser half', () => {
  it('declares the locale and shell-slot services it consumes', () => {
    expect(inject).toEqual(['locale', 'slots'])
    applyHost()
  })

  it('registers its dictionary and shell overlay occupant', () => {
    const registerLocale = vi.fn(() => vi.fn())
    const registerSlot = vi.fn(() => vi.fn())
    const ctx = {
      effect(installer: () => unknown) { return installer() },
      locale: { register: registerLocale },
      slots: {
        inject(name: string, installer: () => Generator) {
          expect(name).toBe('shell.overlay')
          for (const _effect of installer()) void _effect
        },
        register: registerSlot,
      },
    }
    apply(ctx as never)
    expect(registerLocale).toHaveBeenCalledWith('enterprise.web', {
      zh: {
        greeting: '{name} 员工，欢迎您',
        greetingPrimary: '{name} 员工，{primary} 一级部门，欢迎您',
        greetingPrimarySecondary: '{name} 员工，{primary} 一级部门，{secondary} 二级部门，欢迎您',
        extensionMarket: 'MCP/Skills 市场',
        wecom: '企微机器人',
        logout: '退出',
      },
      en: {
        greeting: 'Welcome, {name}',
        greetingPrimary: 'Welcome, {name} — {primary}',
        greetingPrimarySecondary: 'Welcome, {name} — {primary} / {secondary}',
        extensionMarket: 'MCP/Skills market',
        wecom: 'WeCom bot',
        logout: 'Sign out',
      },
    })
    expect(registerSlot).toHaveBeenCalledWith({
      name: 'shell.overlay', id: 'enterprise-identity', order: 100, locale: 'enterprise.web',
    }, EnterpriseIdentityBanner)
  })

  it('renders the authenticated employee and account actions without exposing a credential', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      authenticated: true,
      employeeId: 'employee-id',
      displayName: '朱春霖',
      roles: ['employee'],
      departmentPath: [
        { id: 'primary', name: '五矿证券', level: 1 },
        { id: 'secondary', name: '信息技术部', level: 2 },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    const view = render(<EnterpriseIdentityBanner t={t as never} />)
    await waitFor(() => { expect(view.getByText('朱春霖 员工，五矿证券 一级部门，信息技术部 二级部门，欢迎您')).toBeDefined() })
    expect(view.getByRole('link', { name: 'MCP/Skills 市场' }).getAttribute('href')).toBe('/corp/extensions')
    expect(view.getByRole('link', { name: '企微机器人' }).getAttribute('href')).toBe('/corp/wecom')
    const button = view.getByRole('button', { name: '退出' })
    expect(button.closest('form')?.getAttribute('action')).toBe('/corp/auth/logout')
    expect(button.closest('form')?.getAttribute('method')).toBe('post')
    expect(fetch).toHaveBeenCalledWith('/corp/auth/session', expect.objectContaining({ credentials: 'same-origin' }))
  })

  it('falls back to employeeId and renders nothing for invalid, failed, or unauthenticated responses', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: true, employeeId: 'employee-id', departmentPath: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: true, employeeId: 7 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: true, employeeId: 'employee-id', displayName: 7 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: true, employeeId: 'employee-id' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: true, employeeId: 'employee-id', departmentPath: [null] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        authenticated: true,
        employeeId: 'employee-id',
        departmentPath: [{ id: 'department', name: 'Department', level: 0 }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response('null', { status: 200 }))
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockRejectedValueOnce(new Error('offline'))
    vi.stubGlobal('fetch', fetch)

    const first = render(<EnterpriseIdentityBanner t={t as never} />)
    await waitFor(() => { expect(first.getByText('employee-id 员工，欢迎您')).toBeDefined() })
    first.unmount()
    for (let index = 0; index < 8; index += 1) {
      const view = render(<EnterpriseIdentityBanner t={t as never} />)
      await waitFor(() => { expect(fetch).toHaveBeenCalledTimes(index + 2) })
      expect(view.container.textContent).toBe('')
      view.unmount()
    }
  })

  it('renders a primary-only department without inventing a secondary label', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      authenticated: true,
      employeeId: 'employee-id',
      displayName: 'Employee U',
      departmentPath: [{ id: 'primary', name: 'Head Office', level: 1 }],
    }), { status: 200 })))
    const view = render(<EnterpriseIdentityBanner t={t as never} />)
    await waitFor(() => { expect(view.getByText('Employee U 员工，Head Office 一级部门，欢迎您')).toBeDefined() })
  })

  it('does not publish a response that settles after unmount', async () => {
    let settle: ((response: Response) => void) | undefined
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { settle = resolve })))
    const view = render(<EnterpriseIdentityBanner t={t as never} />)
    view.unmount()
    settle?.(new Response(JSON.stringify({ authenticated: true, employeeId: 'late' }), { status: 200 }))
    await Promise.resolve()
    expect(view.container.textContent).toBe('')
  })
})
