import { useEffect, useRef } from 'react'
import type { PosDB } from '../db/schema'

export const IDLE_LOCK_META_KEY = 'idle_lock_minutes'
export const IDLE_LOCK_OPTIONS = [5, 10, 15, 30, 0] as const
export type IdleLockMinutes = (typeof IDLE_LOCK_OPTIONS)[number]
export const DEFAULT_IDLE_LOCK_MINUTES: IdleLockMinutes = 10

export const IDLE_ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const

export function normalizeIdleLockMinutes(raw: unknown): IdleLockMinutes {
  return IDLE_LOCK_OPTIONS.includes(raw as IdleLockMinutes) ? (raw as IdleLockMinutes) : DEFAULT_IDLE_LOCK_MINUTES
}

export function formatIdleLockOption(minutes: IdleLockMinutes): string {
  return minutes === 0 ? 'ปิด' : `${minutes} นาที`
}

export function formatIdleLockLabel(minutes: IdleLockMinutes): string {
  return `ล็อกอัตโนมัติ: ${formatIdleLockOption(minutes)}`
}

export async function getIdleLockMinutes(db: PosDB): Promise<IdleLockMinutes> {
  const row = await db.meta.get(IDLE_LOCK_META_KEY)
  return normalizeIdleLockMinutes(row?.value)
}

export async function setIdleLockMinutes(db: PosDB, minutes: IdleLockMinutes): Promise<void> {
  await db.meta.put({ key: IDLE_LOCK_META_KEY, value: normalizeIdleLockMinutes(minutes) })
}

export interface IdleMonitorTarget {
  addEventListener: (type: string, listener: () => void, options?: AddEventListenerOptions) => void
  removeEventListener: (type: string, listener: () => void, options?: AddEventListenerOptions) => void
}

export interface IdleMonitorOptions {
  timeoutMs: number
  onTimeout: () => void
  disabled?: boolean
  target?: IdleMonitorTarget | null
  throttleMs?: number
  now?: () => number
}

export interface IdleMonitor {
  start: () => void
  stop: () => void
  recordActivity: () => void
  isActive: () => boolean
}

/**
 * Headless inactivity timer listening to touch, pointer, keyboard, and wheel activity.
 * Throttles timer rescheduling to avoid churn on rapid scroll/touch events while keeping exact deadlines.
 */
export function createIdleMonitor(options: IdleMonitorOptions): IdleMonitor {
  const throttleMs = options.throttleMs ?? 1_000
  const clock = options.now ?? (() => Date.now())
  const target: IdleMonitorTarget | null =
    options.target !== undefined ? options.target : typeof window !== 'undefined' ? window : null

  let active = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastActivityAt = 0
  let lastResetAt = 0

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function schedule(delayMs: number): void {
    clearTimer()
    timer = setTimeout(checkTimeout, Math.max(0, delayMs))
  }

  function checkTimeout(): void {
    if (!active) return
    const elapsed = clock() - lastActivityAt
    const remaining = options.timeoutMs - elapsed
    if (remaining > 0) {
      lastResetAt = clock()
      schedule(remaining)
      return
    }
    stop()
    options.onTimeout()
  }

  function recordActivity(): void {
    if (!active) return
    const ts = clock()
    lastActivityAt = ts
    if (ts - lastResetAt >= throttleMs) {
      lastResetAt = ts
      schedule(options.timeoutMs)
    }
  }

  function start(): void {
    if (active || options.disabled || options.timeoutMs <= 0) return
    active = true
    lastActivityAt = clock()
    lastResetAt = lastActivityAt
    if (target) {
      for (const evt of IDLE_ACTIVITY_EVENTS) {
        target.addEventListener(evt, recordActivity, { passive: true })
      }
    }
    schedule(options.timeoutMs)
  }

  function stop(): void {
    if (!active && timer === null) return
    active = false
    clearTimer()
    if (target) {
      for (const evt of IDLE_ACTIVITY_EVENTS) {
        target.removeEventListener(evt, recordActivity, { passive: true })
      }
    }
  }

  return {
    start,
    stop,
    recordActivity,
    isActive: () => active,
  }
}

/** Auto-locks the tablet after inactivity unless disabled (e.g. when viewing KDS) or set to 0. */
export function useIdleLock(options: { minutes: IdleLockMinutes; disabled?: boolean; onLock: () => void }): void {
  const onLockRef = useRef(options.onLock)
  onLockRef.current = options.onLock

  useEffect(() => {
    const monitor = createIdleMonitor({
      timeoutMs: options.minutes * 60_000,
      disabled: options.disabled,
      onTimeout: () => onLockRef.current(),
    })
    monitor.start()
    return () => monitor.stop()
  }, [options.minutes, options.disabled])
}
