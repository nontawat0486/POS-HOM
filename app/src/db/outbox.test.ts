import { describe, expect, it } from 'vitest'
import { FakeRemote, NETWORK_DOWN, freshDb } from '../test/fakeRemote'
import { MAX_BACKOFF_MS, backoffMs, clearBackoff, pushOutbox, retryFailed } from './outbox'
import { saveRow, softDelete } from './repo'

const ctx = { actorId: 'user-a' }
const order = (id: string, extra: object = {}) => ({ id, store_id: 's1', bill_no: `A-261113-${id}`, ...extra })

describe('saveRow', () => {
  it('stores the row and its outbox entry together', async () => {
    const db = freshDb()
    await saveRow(db, ctx, 'orders', order('0001'))
    expect(await db.table('orders').get('0001')).toMatchObject({ bill_no: 'A-261113-0001' })
    const [entry] = await db.outbox.toArray()
    expect(entry).toMatchObject({ table: 'orders', key: '0001', op: 'upsert', actor_id: 'user-a', status: 'pending', tries: 0 })
  })

  it('uses insert for append-only tables and refuses to change them', async () => {
    const db = freshDb()
    await saveRow(db, ctx, 'payments', { id: 'p1', amount: 100 })
    expect((await db.outbox.toArray())[0]?.op).toBe('insert')

    await expect(saveRow(db, ctx, 'payments', { id: 'p1', amount: 999 })).rejects.toThrow()
    await expect(saveRow(db, ctx, 'payments', { id: 'p1', amount: 999 }, 'upsert')).rejects.toThrow(/append-only/)
    expect(await db.table('payments').get('p1')).toMatchObject({ amount: 100 })
    expect(await db.outbox.count()).toBe(1)
  })

  it('queues nothing when the local write fails', async () => {
    const db = freshDb()
    await expect(saveRow(db, ctx, 'stores', { id: 'missing', name: 'x' })).rejects.toThrow(/not on this device/)
    expect(await db.outbox.count()).toBe(0)
  })

  it('patches tables that only allow update', async () => {
    const db = freshDb()
    await db.stores.put({ id: 's1', name: 'old', promptpay_id: null, promptpay_kind: null, vat_registered: false, created_at: '' })
    await saveRow(db, ctx, 'stores', { id: 's1', name: 'new' })
    expect(await db.stores.get('s1')).toMatchObject({ name: 'new', vat_registered: false })
    expect((await db.outbox.toArray())[0]).toMatchObject({ op: 'update', row: { id: 's1', name: 'new' } })
  })

  it('handles compound primary keys', async () => {
    const db = freshDb()
    await saveRow(db, ctx, 'item_modifier_groups', { menu_item_id: 'm1', group_id: 'g1', store_id: 's1' })
    expect((await db.outbox.toArray())[0]?.key).toBe('m1|g1')
    expect(await db.table('item_modifier_groups').get(['m1', 'g1'])).toBeTruthy()
  })

  it('soft deletes instead of removing', async () => {
    const db = freshDb()
    await saveRow(db, ctx, 'devices', { id: 'd1', code: 'A' })
    await softDelete(db, ctx, 'devices', { id: 'd1', code: 'A' })
    const row = await db.table('devices').get('d1')
    expect(row.deleted_at).toEqual(expect.any(String))
    expect(await db.outbox.count()).toBe(2)
  })
})

describe('pushOutbox: order', () => {
  it('sends entries in the order they were written, across tables and users', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await saveRow(db, { actorId: 'server-1' }, 'orders', order('0001'))
    await saveRow(db, { actorId: 'server-1' }, 'order_lines', { id: 'l1', order_id: '0001' })
    await saveRow(db, { actorId: 'cashier-1' }, 'payments', { id: 'p1', order_id: '0001', amount: 55 })
    await saveRow(db, { actorId: 'cashier-1' }, 'orders', order('0001', { status: 'paid' }))

    const res = await pushOutbox(db, remote)

    expect(res).toEqual({ sent: 4, failed: 0 })
    expect(remote.calls.map((c) => [c.table, c.actorId, c.op])).toEqual([
      ['orders', 'server-1', 'upsert'],
      ['order_lines', 'server-1', 'upsert'],
      ['payments', 'cashier-1', 'insert'],
      ['orders', 'cashier-1', 'upsert'],
    ])
    expect(await db.outbox.count()).toBe(0)
    expect(remote.rows('orders')).toEqual([order('0001', { status: 'paid' })])
  })
})

describe('pushOutbox: retry', () => {
  it('stops at the first network failure and keeps everything queued', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = () => NETWORK_DOWN
    await saveRow(db, ctx, 'orders', order('0001'))
    await saveRow(db, ctx, 'orders', order('0002'))

    const res = await pushOutbox(db, remote, 1_000)

    expect(res.stopped).toMatchObject({ kind: 'network', actorId: 'user-a' })
    expect(remote.calls).toHaveLength(1) // 0002 must not jump ahead of 0001
    const entries = await db.outbox.toArray()
    expect(entries.map((e) => e.status)).toEqual(['pending', 'pending'])
    expect(entries[0]).toMatchObject({ tries: 1, next_try_at: 1_000 + backoffMs(1), last_error: 'Failed to fetch' })
    expect(entries[1]).toMatchObject({ tries: 0 })
  })

  it('waits for the backoff, then resumes and drains the queue', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = (_c, n) => (n === 1 ? NETWORK_DOWN : undefined)
    await saveRow(db, ctx, 'orders', order('0001'))
    await saveRow(db, ctx, 'orders', order('0002'))

    await pushOutbox(db, remote, 1_000)
    const early = await pushOutbox(db, remote, 1_000 + backoffMs(1) - 1)
    expect(early).toEqual({ sent: 0, failed: 0, stopped: { kind: 'waiting' } })
    expect(remote.calls).toHaveLength(1)

    const later = await pushOutbox(db, remote, 1_000 + backoffMs(1))
    expect(later).toEqual({ sent: 2, failed: 0 })
    expect(remote.rows('orders').map((r) => r.id)).toEqual(['0001', '0002'])
  })

  it('backs off exponentially up to a cap', () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([2_000, 4_000, 8_000, 16_000])
    expect(backoffMs(50)).toBe(MAX_BACKOFF_MS)
  })

  it('counts tries across passes', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = () => NETWORK_DOWN
    await saveRow(db, ctx, 'orders', order('0001'))
    let now = 0
    for (let i = 0; i < 3; i++) {
      await pushOutbox(db, remote, now)
      now += backoffMs(i + 1)
    }
    expect((await db.outbox.toArray())[0]?.tries).toBe(3)
  })

  it('treats a thrown error like a network failure', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = () => {
      throw new Error('boom')
    }
    await saveRow(db, ctx, 'orders', order('0001'))
    const res = await pushOutbox(db, remote)
    expect(res.stopped).toMatchObject({ kind: 'network', message: 'boom' })
    expect(await db.outbox.count()).toBe(1)
  })

  it('stops for an expired session and names the user, then continues after clearBackoff', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    let loggedIn = false
    remote.beforeWrite = () => (loggedIn ? undefined : { ok: false, kind: 'auth', message: 'session expired' })
    await saveRow(db, { actorId: 'server-1' }, 'orders', order('0001'))
    await saveRow(db, { actorId: 'cashier-1' }, 'payments', { id: 'p1', order_id: '0001' })

    const res = await pushOutbox(db, remote, 0)
    expect(res.stopped).toEqual({ kind: 'auth', actorId: 'server-1', message: 'session expired' })
    expect(remote.calls).toHaveLength(1) // the payment waits: its order is not on the server yet

    loggedIn = true
    await clearBackoff(db)
    expect(await pushOutbox(db, remote, 0)).toEqual({ sent: 2, failed: 0 })
  })
})

describe('pushOutbox: rejected rows', () => {
  it('marks a refused row as failed, keeps it, and carries on', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = (c) =>
      c.row.id === '0002' ? { ok: false, kind: 'rejected', message: '42501: only owner/cashier can change a discount' } : undefined
    await saveRow(db, ctx, 'orders', order('0001'))
    await saveRow(db, ctx, 'orders', order('0002'))
    await saveRow(db, ctx, 'orders', order('0003'))

    const res = await pushOutbox(db, remote)

    expect(res).toEqual({ sent: 2, failed: 1 })
    const left = await db.outbox.toArray()
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ key: '0002', status: 'failed', last_error: expect.stringContaining('42501') })
    // The local row is kept so nothing the user entered is lost
    expect(await db.table('orders').get('0002')).toBeTruthy()
  })

  it('does not resend failed rows until asked', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    let refuse = true
    remote.beforeWrite = () => (refuse ? { ok: false, kind: 'rejected', message: 'nope' } : undefined)
    await saveRow(db, ctx, 'orders', order('0001'))

    await pushOutbox(db, remote)
    await pushOutbox(db, remote)
    expect(remote.calls).toHaveLength(1)

    refuse = false
    await retryFailed(db)
    expect(await pushOutbox(db, remote)).toEqual({ sent: 1, failed: 0 })
    expect(await db.outbox.count()).toBe(0)
  })
})

describe('pushOutbox: idempotent', () => {
  it('resending after a lost response leaves one row on the server', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    // The server applied the write but the tablet never got the answer
    remote.afterWrite = (_c, n) => (n === 1 ? NETWORK_DOWN : undefined)
    await saveRow(db, ctx, 'orders', order('0001'))

    await pushOutbox(db, remote, 0)
    expect(remote.rows('orders')).toHaveLength(1)
    expect(await db.outbox.count()).toBe(1)

    await pushOutbox(db, remote, backoffMs(1))
    expect(remote.calls).toHaveLength(2)
    expect(remote.rows('orders')).toEqual([order('0001')])
    expect(await db.outbox.count()).toBe(0)
  })

  it('resending an append-only row does not duplicate or overwrite it', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.afterWrite = (_c, n) => (n === 1 ? NETWORK_DOWN : undefined)
    await saveRow(db, ctx, 'stock_movements', { id: 'm1', type: 'sale', qty: -18 })

    await pushOutbox(db, remote, 0)
    await pushOutbox(db, remote, backoffMs(1))

    expect(remote.calls.map((c) => c.op)).toEqual(['insert', 'insert'])
    expect(remote.rows('stock_movements')).toEqual([{ id: 'm1', type: 'sale', qty: -18 }])
  })

  it('two changes to one row arrive in order and the last one wins', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await saveRow(db, ctx, 'order_lines', { id: 'l1', status: 'new' })
    await saveRow(db, ctx, 'order_lines', { id: 'l1', status: 'sent' })
    await pushOutbox(db, remote)
    expect(remote.rows('order_lines')).toEqual([{ id: 'l1', status: 'sent' }])
  })

  it('does nothing on an empty queue', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 0 })
    expect(remote.calls).toHaveLength(0)
  })
})
