import { describe, expect, it } from 'vitest'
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
