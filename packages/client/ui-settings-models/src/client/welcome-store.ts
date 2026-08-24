/** Browser-local acknowledgement for the product welcome notice. */

import type { SnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'
import { WELCOME_NOTICE_STORAGE_KEY, WELCOME_NOTICE_VERSION } from '../onboarding-copy.ts'

/** State rendered by the welcome step. */
export interface WelcomeNoticeState {
  status: 'idle' | 'ready'
  acknowledged: boolean
}

/** Minimal browser storage face used by the acknowledgement controller. */
export interface WelcomeNoticeStorage {
  /** @param key - browser-local item key. @returns the stored value, or null when absent. */
  getItem(key: string): string | null
  /** @param key - browser-local item key. @param value - value to persist. */
  setItem(key: string, value: string): void
}

/** Resolve localStorage without making non-browser or storage-disabled clients fail to boot. */
function resolveBrowserStorage(): WelcomeNoticeStorage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    // Browsers may deny storage for opaque or policy-restricted origins.
    return undefined
  }
}

/** Coordinates browser-local acknowledgement with a process-local fallback. */
export class WelcomeNoticeStore {
  /** uSES-safe state source shared by the registered welcome step. */
  readonly store: SnapshotStore<WelcomeNoticeState> = createSnapshotStore<WelcomeNoticeState>({
    status: 'idle', acknowledged: false,
  })

  private localAcknowledged = false

  /** @param storage - browser storage; tests may supply an isolated implementation. */
  constructor(private readonly storage: WelcomeNoticeStorage | undefined = resolveBrowserStorage()) {}

  /**
   * Read the exact acknowledged copy version.
   * @returns settlement after the current answer is published.
   */
  load(): Promise<void> {
    let acknowledged = this.localAcknowledged
    if (!acknowledged && this.storage !== undefined) {
      try {
        acknowledged = this.storage.getItem(WELCOME_NOTICE_STORAGE_KEY) === WELCOME_NOTICE_VERSION
      } catch {
        // A storage read failure leaves this browser process unacknowledged.
      }
    }
    this.store.set({ status: 'ready', acknowledged })
    return Promise.resolve()
  }

  /**
   * Acknowledge this copy in the browser profile, falling back to this process
   * when browser storage is unavailable.
   * @returns true after the visible notice can close.
   */
  acknowledge(): Promise<true> {
    this.localAcknowledged = true
    if (this.storage !== undefined) {
      try {
        this.storage.setItem(WELCOME_NOTICE_STORAGE_KEY, WELCOME_NOTICE_VERSION)
      } catch {
        // Quota and privacy failures only make acknowledgement process-local.
      }
    }
    this.store.set({ status: 'ready', acknowledged: true })
    return Promise.resolve(true)
  }
}
