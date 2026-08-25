import { useEffect, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import css from './EnterpriseIdentityBanner.module.css'

interface AuthenticatedEmployee {
  readonly employeeId: string
  readonly displayName?: string
  readonly departmentPath: readonly AuthenticatedDepartment[]
}

interface AuthenticatedDepartment {
  readonly id: string
  readonly name: string
  readonly level: number
}

type BannerProps = PropsLocale<'enterprise.web'>

function authenticatedEmployee(value: unknown): AuthenticatedEmployee | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (record.authenticated !== true || typeof record.employeeId !== 'string') return undefined
  if (record.displayName !== undefined && typeof record.displayName !== 'string') return undefined
  if (!Array.isArray(record.departmentPath)) return undefined
  const departmentPath: AuthenticatedDepartment[] = []
  for (const value of record.departmentPath) {
    if (typeof value !== 'object' || value === null) return undefined
    const department = value as Record<string, unknown>
    if (typeof department.id !== 'string' || typeof department.name !== 'string'
      || typeof department.level !== 'number' || !Number.isInteger(department.level) || department.level <= 0) return undefined
    departmentPath.push({ id: department.id, name: department.name, level: department.level })
  }
  return {
    employeeId: record.employeeId,
    ...(record.displayName === undefined ? {} : { displayName: record.displayName }),
    departmentPath,
  }
}

/** Corporate employee greeting and account actions. */
export function EnterpriseIdentityBanner({ t }: BannerProps) {
  const [employee, setEmployee] = useState<AuthenticatedEmployee>()
  useEffect(() => {
    const abort = new AbortController()
    void fetch('/corp/auth/session', { signal: abort.signal, credentials: 'same-origin' })
      .then(async response => response.ok ? authenticatedEmployee(await response.json()) : undefined)
      .then((value) => { if (!abort.signal.aborted) setEmployee(value) })
      .catch((_error: unknown) => {
        // A failed presentation request leaves the banner absent; the Host authentication guard remains authoritative.
      })
    return () => { abort.abort() }
  }, [])
  if (employee === undefined) return null
  const name = employee.displayName ?? employee.employeeId
  const primary = employee.departmentPath.find(department => department.level === 1)?.name
  const secondary = employee.departmentPath.find(department => department.level === 2)?.name
  const greeting = primary === undefined
    ? t('greeting', { name })
    : secondary === undefined
      ? t('greetingPrimary', { name, primary })
      : t('greetingPrimarySecondary', { name, primary, secondary })
  return (
    <div className={css.banner} data-enterprise-identity-banner="">
      <span className={css.greeting}>{greeting}</span>
      <a className={css.link} href="/corp/extensions">{t('extensionMarket')}</a>
      <a className={css.link} href="/corp/wecom">{t('wecom')}</a>
      <form action="/corp/auth/logout" method="post">
        <button className={css.button} type="submit">{t('logout')}</button>
      </form>
    </div>
  )
}
