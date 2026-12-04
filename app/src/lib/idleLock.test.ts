import { afterEach, describe, expect, it, vi } from 'vitest'
import { freshDb } from '../test/fakeRemote'
import {
  DEFAULT_IDLE_LOCK_MINUTES,
  IDLE_ACTIVITY_EVENTS,
  createIdleMonitor,
  formatIdleLockLabel,
  getIdleLockMinutes,
  normalizeIdleLockMinutes,
  setIdleLockMinutes,
  type IdleMonitorTarget,
} from './idleLock'

function createFakeTarget(): IdleMonitorTarget & { emit: (type: string) => void; listenerCount: (type: string) => number } {
  const listeners = new Map<string, Set<() => void>>()
  return {
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set()
      set.add(fn)
      listeners.set(type, set)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    emit(type) {
      for (const fn of listeners.get(type) ?? []) fn()
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0
    },
  }
}

describe('idleLock', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stores and normalizes per-tablet idle timeout preference in db.meta (default 10)', async () => {
    const db = freshDb()
    expect(await getIdleLockMinutes(db)).toBe(DEFAULT_IDLE_LOCK_MINUTES)
    expect(DEFAULT_IDLE_LOCK_MINUTES).toBe(10)

    await setIdleLockMinutes(db, 15)
    expect(await getIdleLockMinutes(db)).toBe(15)

    await setIdleLockMinutes(db, 0)
    expect(await getIdleLockMinutes(db)).toBe(0)

    expect(normalizeIdleLockMinutes(999)).toBe(10)
    expect(normalizeIdleLockMinutes('bad')).toBe(10)
    expect(formatIdleLockLabel(10)).toBe('ล็อกอัตโนมัติ: 10 นาที')
    expect(formatIdleLockLabel(0)).toBe('ล็อกอัตโนมัติ: ปิด')
  })

  it('fires onTimeout once after inactivity', () => {
    vi.useFakeTimers()
    const target = createFakeTarget()
    const onTimeout = vi.fn()
    const monitor = createIdleMonitor({ timeoutMs: 10_000, onTimeout, target })

    monitor.start()
    expect(monitor.isActive()).toBe(true)

    vi.advanceTimersByTime(9_999)
    expect(onTimeout).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(monitor.isActive()).toBe(false)

    // Further time does not fire again
    vi.advanceTimersByTime(20_000)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it('resets the deadline on activity events and throttles rapid event churn', () => {
    vi.useFakeTimers()
    const target = createFakeTarget()
    const onTimeout = vi.fn()
    const monitor = createIdleMonitor({ timeoutMs: 10_000, throttleMs: 1_000, onTimeout, target })

    monitor.start()

    // Activity within throttle window (400ms) still extends exact deadline to 10_400ms
    vi.advanceTimersByTime(400)
    target.emit('wheel')
    vi.advanceTimersByTime(9_600) // t = 10_000
    expect(onTimeout).not.toHaveBeenCalled()

    // Activity past throttle window (at t = 10_200, pointerdown) resets full 10_000ms
    vi.advanceTimersByTime(200)
    target.emit('pointerdown')
    vi.advanceTimersByTime(9_999)
    expect(onTimeout).not.toHaveBeenCalled()

    // Activity on touchstart / keydown also resets
    target.emit('touchstart')
    vi.advanceTimersByTime(5_000)
    target.emit('keydown')
    vi.advanceTimersByTime(9_999)
    expect(onTimeout).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it('pauses completely when disabled (e.g. KDS) or when timeout is 0', () => {
    vi.useFakeTimers()
    const target = createFakeTarget()
    const onTimeout = vi.fn()

    const kdsMonitor = createIdleMonitor({ timeoutMs: 10_000, disabled: true, onTimeout, target })
    kdsMonitor.start()
    expect(kdsMonitor.isActive()).toBe(false)
    for (const evt of IDLE_ACTIVITY_EVENTS) expect(target.listenerCount(evt)).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(onTimeout).not.toHaveBeenCalled()

    const offMonitor = createIdleMonitor({ timeoutMs: 0, onTimeout, target })
    offMonitor.start()
    expect(offMonitor.isActive()).toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  it('cleans up all listeners and pending timers on stop()', () => {
    vi.useFakeTimers()
    const target = createFakeTarget()
    const onTimeout = vi.fn()
    const monitor = createIdleMonitor({ timeoutMs: 5_000, onTimeout, target })

    monitor.start()
    for (const evt of IDLE_ACTIVITY_EVENTS) expect(target.listenerCount(evt)).toBe(1)

    monitor.stop()
    expect(monitor.isActive()).toBe(false)
    for (const evt of IDLE_ACTIVITY_EVENTS) expect(target.listenerCount(evt)).toBe(0)

    vi.advanceTimersByTime(60_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })
})
