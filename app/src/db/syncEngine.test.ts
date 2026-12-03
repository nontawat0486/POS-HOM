import { describe, expect, it, vi } from 'vitest'
import { resolveUserName } from '../hooks'
import { FakeRemote, freshDb } from '../test/fakeRemote'
import { saveRow } from './repo'
import { SyncEngine } from './syncEngine'

describe('SyncEngine auth actor reporting', () => {
  it('attaches pullUserId when pull fails with an auth error (e.g. preview or expired active session)', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.fetchError = { ok: false, kind: 'auth', message: 'session expired' }
    const engine = new SyncEngine(db, remote, {
      isOnline: () => true,
      canPull: () => true,
      pullUserId: () => 'preview-owner',
    })

    await engine.runOnce()

    expect(engine.getStatus().problem).toEqual({
      kind: 'auth',
      actorId: 'preview-owner',
      message: 'session expired',
    })
  })

  it('keeps the outbox entry actorId when push stops for another user auth error', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = () => ({ ok: false, kind: 'auth', message: 'session expired' })
    await saveRow(db, { actorId: 'u-other' }, 'categories', { id: 'c1', name: 'ชา' })
    const engine = new SyncEngine(db, remote, {
      isOnline: () => true,
      canPull: () => true,
      pullUserId: () => 'u-active',
    })

    await engine.runOnce()

    expect(engine.getStatus().problem).toEqual({
      kind: 'auth',
      actorId: 'u-other',
      message: 'session expired',
    })
  })
})

describe('resolveUserName', () => {
  it('prefers synced profile display_name, falls back to local_users, and ignores blanks', async () => {
    const db = freshDb()
    await db.local_users.bulkPut([
      { user_id: 'u1', store_id: 's1', display_name: 'สมชายเดิม', role: 'owner', pin_salt: null, pin_hash: null },
      { user_id: 'u2', store_id: 's1', display_name: 'น้อย', role: 'cashier', pin_salt: null, pin_hash: null },
      { user_id: 'u3', store_id: 's1', display_name: '   ', role: 'server', pin_salt: null, pin_hash: null },
      { user_id: 'u4', store_id: 's1', display_name: null as unknown as string, role: 'server', pin_salt: null, pin_hash: null },
    ])
    await db.profiles.put({
      user_id: 'u1',
      store_id: 's1',
      display_name: 'สมชาย',
      username: 'somchai',
      first_name: 'สมชาย',
      last_name: 'ใจดี',
      role: 'owner',
      active: true,
      created_at: '',
      updated_at: '',
    })

    expect(await resolveUserName(db, 'u1')).toBe('สมชาย')
    expect(await resolveUserName(db, 'u2')).toBe('น้อย')
    expect(await resolveUserName(db, 'u3')).toBeNull()
    expect(await resolveUserName(db, 'u4')).toBeNull()
    expect(await resolveUserName(db, 'missing')).toBeNull()
    expect(await resolveUserName(db, undefined)).toBeNull()
  })
})

describe('SyncEngine Realtime subscription & status', () => {
  it('subscribes scoped to store, debounces events (~300ms) into engine.kick(), tracks live/polling/offline, and unsubscribes on lock/dispose', async () => {
    vi.useFakeTimers()
    try {
      const db = freshDb()
      const remote = new FakeRemote()
      let online = true
      let unlocked = true
      let storeId: string | null = 'store-1'
      let userId: string | null = 'u-1'

      const engine = new SyncEngine(db, remote, {
        isOnline: () => online,
        canPull: () => unlocked,
        pullUserId: () => userId,
        storeId: () => storeId,
        intervalMs: 60_000,
        realtimeDebounceMs: 300,
      })

      const kickSpy = vi.spyOn(engine, 'kick')
      engine.start()
      await vi.advanceTimersByTimeAsync(10)

      expect(remote.realtimeSubs).toHaveLength(1)
      expect(remote.realtimeSubs[0]?.storeId).toBe('store-1')
      expect(remote.realtimeSubs[0]?.unsubscribed).toBe(false)
      expect(engine.getStatus().realtime).toBe('polling')

      // Channel connects -> status becomes 'live'
      remote.realtimeSubs[0]!.onStatus(true)
      expect(engine.getStatus().realtime).toBe('live')

      // Burst of 3 incoming events within 150ms debounces to a single kick() after ~300ms
      kickSpy.mockClear()
      remote.realtimeSubs[0]!.onEvent()
      await vi.advanceTimersByTimeAsync(100)
      remote.realtimeSubs[0]!.onEvent()
      await vi.advanceTimersByTimeAsync(100)
      remote.realtimeSubs[0]!.onEvent()
      expect(kickSpy).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(310)
      expect(kickSpy).toHaveBeenCalledTimes(1)

      // Channel drops while still online -> graceful fallback to 'polling'
      remote.realtimeSubs[0]!.onStatus(false)
      expect(engine.getStatus().realtime).toBe('polling')

      // Going offline -> unsubscribes and reports 'offline'
      online = false
      engine.refreshRealtime()
      expect(remote.realtimeSubs[0]?.unsubscribed).toBe(true)
      expect(engine.getStatus().realtime).toBe('offline')

      // Back online -> re-subscribes
      online = true
      engine.refreshRealtime()
      expect(remote.realtimeSubs).toHaveLength(2)
      remote.realtimeSubs[1]!.onStatus(true)
      expect(engine.getStatus().realtime).toBe('live')

      // Lock / logout -> unsubscribes cleanly
      unlocked = false
      userId = null
      storeId = null
      engine.refreshRealtime()
      expect(remote.realtimeSubs[1]?.unsubscribed).toBe(true)
      expect(engine.getStatus().realtime).toBe('polling')

      // Re-unlock with new user and stop() -> disposes cleanly
      unlocked = true
      userId = 'u-2'
      storeId = 'store-1'
      engine.refreshRealtime()
      expect(remote.realtimeSubs).toHaveLength(3)
      engine.stop()
      expect(remote.realtimeSubs[2]?.unsubscribed).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
