import { afterEach, describe, expect, it, vi } from 'vitest'
import { WelcomeNoticeStore, type WelcomeNoticeStorage } from '../src/client/welcome-store.ts'
import { WELCOME_NOTICE_STORAGE_KEY, WELCOME_NOTICE_VERSION } from '../src/onboarding-copy.ts'

afterEach(() => { vi.unstubAllGlobals() })

function memoryStorage(initial?: string): WelcomeNoticeStorage & {
  getItem: ReturnType<typeof vi.fn>
  setItem: ReturnType<typeof vi.fn>
} {
  let value = initial
  return {
    getItem: vi.fn(() => value ?? null),
    setItem: vi.fn((_key: string, next: string) => { value = next }),
  }
}

describe('WelcomeNoticeStore', () => {
  it('acknowledges only the exact current browser-local copy version', async () => {
    for (const [version, acknowledged] of [
      [undefined, false],
      ['older-copy', false],
      [WELCOME_NOTICE_VERSION, true],
    ] as const) {
      const controller = new WelcomeNoticeStore(memoryStorage(version))
      await controller.load()
      expect(controller.store.getSnapshot()).toEqual({ status: 'ready', acknowledged })
    }
  })

  it('persists the owner version and a new controller reads it', async () => {
    const storage = memoryStorage()
    const controller = new WelcomeNoticeStore(storage)
    await controller.load()
    await expect(controller.acknowledge()).resolves.toBe(true)
    expect(storage.setItem).toHaveBeenCalledWith(WELCOME_NOTICE_STORAGE_KEY, WELCOME_NOTICE_VERSION)
    expect(controller.store.getSnapshot()).toEqual({ status: 'ready', acknowledged: true })

    const reloaded = new WelcomeNoticeStore(storage)
    await reloaded.load()
    expect(reloaded.store.getSnapshot()).toEqual({ status: 'ready', acknowledged: true })
  })

  it('falls back to process memory when browser storage is absent or fails', async () => {
    const absent = new WelcomeNoticeStore(undefined)
    await absent.load()
    await absent.acknowledge()
    await absent.load()
    expect(absent.store.getSnapshot()).toEqual({ status: 'ready', acknowledged: true })

    const failed = new WelcomeNoticeStore({
      getItem: vi.fn(() => { throw new Error('storage blocked') }),
      setItem: vi.fn(() => { throw new Error('storage blocked') }),
    })
    await failed.load()
    expect(failed.store.getSnapshot()).toEqual({ status: 'ready', acknowledged: false })
    await expect(failed.acknowledge()).resolves.toBe(true)
    expect(failed.store.getSnapshot()).toEqual({ status: 'ready', acknowledged: true })
  })

  it('uses browser localStorage by default and tolerates a denied global getter', async () => {
    const storage = memoryStorage(WELCOME_NOTICE_VERSION)
    vi.stubGlobal('localStorage', storage)
    const stored = new WelcomeNoticeStore()
    await stored.load()
    expect(stored.store.getSnapshot().acknowledged).toBe(true)

    vi.unstubAllGlobals()
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => { throw new Error('storage denied') },
    })
    try {
      const denied = new WelcomeNoticeStore()
      await denied.load()
      expect(denied.store.getSnapshot()).toEqual({ status: 'ready', acknowledged: false })
    } finally {
      if (descriptor === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
      else Object.defineProperty(globalThis, 'localStorage', descriptor)
    }
  })
})
