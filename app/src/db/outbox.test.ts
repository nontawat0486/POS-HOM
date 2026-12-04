import Dexie from 'dexie'
import { describe, expect, it } from 'vitest'
import { PosDB, STORES_V1 } from './schema'
import { FakeRemote, NETWORK_DOWN, freshDb } from '../test/fakeRemote'
import { MAX_BACKOFF_MS, backoffMs, clearBackoff, enqueueOutboxEntry, HELD_MESSAGE, pushOutbox, retryFailed } from './outbox'
import { queueCommand, saveRow, saveRows, softDelete } from './repo'
import { SYNC_TABLES, UNKNOWN, parentRefs, parentRefsOf, tableByName } from './tables'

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
    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.row.deleted_at).toEqual(expect.any(String))
  })
})

describe('saveRows (batch)', () => {
  // "Send to kitchen": the line leaves "new" and its stock cut is written in the same step
  const sendToKitchen = [
    { table: 'order_lines', row: { id: 'l1', order_id: '0001', status: 'sent' } },
    { table: 'stock_movements', row: { id: 'm1', type: 'sale', qty: -18, ref_table: 'order_lines', ref_id: 'l1' } },
    { table: 'stock_movements', row: { id: 'm2', type: 'sale', qty: -1, ref_table: 'order_lines', ref_id: 'l1' } },
  ]

  it('stores every row and queues them in the order given, across tables', async () => {
    const db = freshDb()
    await saveRow(db, ctx, 'order_lines', { id: 'l1', order_id: '0001', status: 'new' })
    await saveRows(db, ctx, sendToKitchen)

    expect(await db.table('order_lines').get('l1')).toMatchObject({ status: 'sent' })
    expect(await db.table('stock_movements').count()).toBe(2)
    const entries = await db.outbox.toArray()
    expect(entries.map((e) => [e.table, e.key, e.op])).toEqual([
      ['order_lines', 'l1', 'upsert'],
      ['order_lines', 'l1', 'upsert'],
      ['stock_movements', 'm1', 'insert'],
      ['stock_movements', 'm2', 'insert'],
    ])
    // The three rows of the batch share one batch id; the single write before it has none
    const [single, ...batch] = entries
    expect(single?.batch).toBeUndefined()
    expect(new Set(batch.map((e) => e.batch)).size).toBe(1)
    expect(batch[0]?.batch).toEqual(expect.any(String))
    expect(batch.every((e) => e.actor_id === 'user-a' && e.status === 'pending')).toBe(true)
  })

  it('writes nothing when one row fails (all or nothing)', async () => {
    const db = freshDb()
    await saveRow(db, ctx, 'stock_movements', { id: 'm2', type: 'sale', qty: -1 })
    // m2 already exists: an append-only insert of the same id fails inside the transaction
    await expect(saveRows(db, ctx, sendToKitchen)).rejects.toThrow()

    expect(await db.table('order_lines').get('l1')).toBeUndefined()
    expect(await db.table('stock_movements').get('m1')).toBeUndefined()
    expect(await db.outbox.count()).toBe(1)
  })

  it('writes nothing when an update target is missing', async () => {
    const db = freshDb()
    await expect(
      saveRows(db, ctx, [
        { table: 'devices', row: { id: 'd1', code: 'A' } },
        { table: 'stores', row: { id: 'missing', name: 'x' } },
      ]),
    ).rejects.toThrow(/not on this device/)
    expect(await db.table('devices').get('d1')).toBeUndefined()
    expect(await db.outbox.count()).toBe(0)
  })

  it('refuses a change to an append-only row before writing anything', async () => {
    const db = freshDb()
    await expect(
      saveRows(db, ctx, [
        { table: 'order_lines', row: { id: 'l1', status: 'sent' } },
        { table: 'payments', row: { id: 'p1', amount: 1 }, op: 'upsert' },
      ]),
    ).rejects.toThrow(/append-only/)
    expect(await db.table('order_lines').get('l1')).toBeUndefined()
    expect(await db.outbox.count()).toBe(0)
  })

  it('refuses a row without a primary key before writing anything', async () => {
    const db = freshDb()
    await expect(
      saveRows(db, ctx, [
        { table: 'orders', row: order('0001') },
        { table: 'order_lines', row: { order_id: '0001' } },
      ]),
    ).rejects.toThrow(/missing primary key/)
    expect(await db.outbox.count()).toBe(0)
  })

  it('does nothing for an empty batch', async () => {
    const db = freshDb()
    await saveRows(db, ctx, [])
    expect(await db.outbox.count()).toBe(0)
  })

  it('is pushed in the order given', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await saveRows(db, ctx, [{ table: 'orders', row: order('0001') }, ...sendToKitchen])
    expect(await pushOutbox(db, remote)).toEqual({ sent: 4, failed: 0 })
    expect(remote.calls.map((c) => [c.table, c.row.id])).toEqual([
      ['orders', '0001'],
      ['order_lines', 'l1'],
      ['stock_movements', 'm1'],
      ['stock_movements', 'm2'],
    ])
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
    expect(remote.rows('orders')).toMatchObject([order('0001', { status: 'paid' })])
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

describe('pushOutbox: rows that depend on a refused row', () => {
  const refuse = (pred: (c: { table: string; row: Record<string, unknown> }) => boolean) => (c: { table: string; row: Record<string, unknown> }) =>
    pred(c) ? ({ ok: false, kind: 'rejected', message: '42501: refused' } as const) : undefined

  it('holds rows pointing at a refused row instead of sending them, and sends the rest', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = refuse((c) => c.table === 'orders' && c.row.id === '0001')
    await saveRow(db, ctx, 'orders', order('0001'))
    await saveRow(db, ctx, 'order_lines', { id: 'l1', order_id: '0001' })
    await saveRow(db, ctx, 'order_line_modifiers', { id: 'olm1', order_line_id: 'l1' }) // grandchild
    await saveRow(db, ctx, 'orders', order('0002')) // unrelated
    await saveRow(db, ctx, 'payments', { id: 'p1', order_id: '0001', amount: 55 })
    await saveRow(db, ctx, 'audit_log', { id: 'a1', action: 'discount', ref_table: 'orders', ref_id: '0001' })

    const res = await pushOutbox(db, remote)

    expect(res).toEqual({ sent: 1, failed: 5 })
    // Only the refused order and the unrelated one reached the server
    expect(remote.calls.map((c) => c.row.id)).toEqual(['0001', '0002'])
    const failed = await db.outbox.where('status').equals('failed').toArray()
    const rootSeq = failed[0]?.seq
    expect(failed.map((e) => [e.key, e.blocked_by])).toEqual([
      ['0001', undefined],
      ['l1', rootSeq],
      ['olm1', rootSeq],
      ['p1', rootSeq],
      ['a1', rootSeq],
    ])
    expect(failed[0]?.last_error).toContain('42501')
    expect(failed[1]?.last_error).toBe(HELD_MESSAGE)
  })

  it('holds later changes to the same row so an old version cannot overwrite a newer one', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    let refusing = true
    remote.beforeWrite = (_c, n) => (refusing && n === 1 ? { ok: false, kind: 'rejected', message: 'nope' } : undefined)
    await saveRow(db, ctx, 'order_lines', { id: 'l1', status: 'new', qty: 1 })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 1 })

    // A later edit while the earlier one is failed does not coalesce and is held behind it
    await saveRow(db, ctx, 'order_lines', { id: 'l1', status: 'new', qty: 2 })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 1 })
    expect(remote.calls).toHaveLength(1)

    refusing = false
    await retryFailed(db)
    expect(await pushOutbox(db, remote)).toEqual({ sent: 2, failed: 0 })
    expect(remote.rows('order_lines')).toMatchObject([{ id: 'l1', status: 'new', qty: 2 }])
  })

  it('holds the rest of a batch when one of its rows is refused', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = refuse((c) => c.table === 'order_lines')
    await saveRows(db, ctx, [
      { table: 'order_lines', row: { id: 'l1', order_id: '0001', status: 'sent' } },
      { table: 'stock_movements', row: { id: 'm1', type: 'sale', qty: -18, ref_table: 'order_lines', ref_id: 'l1' } },
      // No reference to l1, but part of the same step
      { table: 'print_jobs', row: { id: 'pj1', kind: 'kitchen_ticket', payload: {} } },
    ])

    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 3 })
    expect(remote.calls.map((c) => c.table)).toEqual(['order_lines'])
    expect(remote.rows('stock_movements')).toEqual([]) // no stock cut for a line the server did not accept
  })

  it('keeps holding across passes while the refused row is still failed', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = refuse((c) => c.row.id === '0001')
    await saveRow(db, ctx, 'orders', order('0001'))
    await pushOutbox(db, remote)

    // Written after the refusal, sent in a later pass
    await saveRow(db, ctx, 'payments', { id: 'p1', order_id: '0001', amount: 55 })
    await saveRow(db, ctx, 'orders', order('0002'))
    expect(await pushOutbox(db, remote)).toEqual({ sent: 1, failed: 1 })
    expect(remote.calls.map((c) => c.row.id)).toEqual(['0001', '0002'])
    const p1 = (await db.outbox.toArray()).find((e) => e.key === 'p1')
    expect(p1).toMatchObject({ status: 'failed', blocked_by: 1 })
  })

  it('retrying one refused row also releases the rows held behind it, in order', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    let refusing = true
    remote.beforeWrite = refuse((c) => refusing && (c.row.id === '0001' || c.row.id === '0009'))
    await saveRow(db, ctx, 'orders', order('0001'))
    await saveRow(db, ctx, 'payments', { id: 'p1', order_id: '0001', amount: 55 })
    await saveRow(db, ctx, 'orders', order('0009')) // a separate refusal that stays failed
    await pushOutbox(db, remote)
    const rootSeq = (await db.outbox.toArray()).find((e) => e.key === '0001')?.seq as number

    refusing = false
    await retryFailed(db, rootSeq)
    expect(await pushOutbox(db, remote)).toEqual({ sent: 2, failed: 0 })
    expect(remote.calls.slice(-2).map((c) => c.row.id)).toEqual(['0001', 'p1'])
    const left = await db.outbox.toArray()
    expect(left.map((e) => [e.key, e.status])).toEqual([['0009', 'failed']])
    expect(left[0]?.blocked_by).toBeUndefined()
  })

  it('holds a retried row again while its parent is still refused', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = refuse((c) => c.row.id === '0001')
    await saveRow(db, ctx, 'orders', order('0001'))
    await saveRow(db, ctx, 'payments', { id: 'p1', order_id: '0001', amount: 55 })
    await pushOutbox(db, remote)
    const p1 = (await db.outbox.toArray()).find((e) => e.key === 'p1')

    await db.outbox.update(p1?.seq as number, { status: 'pending', blocked_by: undefined })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 1 })
    expect(remote.calls).toHaveLength(1)
  })

  it('holds a patch whose payload leaves out the parent column (parent read from the full row)', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = refuse((c) => c.table === 'orders')
    await db.table('order_lines').put({ id: 'l1', order_id: '0001', status: 'new' })
    await saveRow(db, ctx, 'orders', order('0001', { discount_total: 10 }))
    await saveRow(db, ctx, 'order_lines', { id: 'l1', status: 'sent' }, 'update')

    expect((await db.outbox.toArray())[1]?.parents).toEqual(['orders|0001'])
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 2 })
    expect(remote.calls.map((c) => c.table)).toEqual(['orders'])
  })

  it('sees a retry pressed while a pass is sending, and never holds a row behind itself', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    let refusing = true
    await saveRow(db, ctx, 'orders', order('000A'))
    await saveRow(db, ctx, 'payments', { id: 'pA', order_id: '000A', amount: 55 })
    remote.beforeWrite = refuse((c) => refusing && c.row.id === '000A')
    await pushOutbox(db, remote) // A refused, its payment held

    refusing = false
    await saveRow(db, ctx, 'orders', order('000B'))
    // "Retry all" is pressed while B is on its way to the server
    remote.beforeWrite = (c) => {
      if (c.row.id === '000B') void retryFailed(db)
      return undefined
    }
    expect(await pushOutbox(db, remote)).toEqual({ sent: 3, failed: 0 })
    expect(remote.calls.slice(-3).map((c) => c.row.id)).toEqual(['000B', '000A', 'pA'])
    expect(await db.outbox.count()).toBe(0)
  })

  it('a retried old row is not held behind a row refused after it', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await db.table('devices').put({ id: 'd1', code: 'A' })
    let refusing = true
    remote.beforeWrite = refuse((c) => refusing)
    await saveRow(db, ctx, 'orders', order('0001', { device_id: 'd1' })) // seq 1
    await saveRow(db, ctx, 'devices', { id: 'd1', code: 'A', name: 'x' }) // seq 2, refused on its own
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 2 })
    expect((await db.outbox.get(2))?.blocked_by).toBeUndefined()

    refusing = false
    await retryFailed(db, 1)
    expect(await pushOutbox(db, remote)).toEqual({ sent: 1, failed: 0 })
    expect(remote.calls.at(-1)?.row.id).toBe('0001')
    expect((await db.outbox.toArray()).map((e) => [e.seq, e.status])).toEqual([[2, 'failed']])
  })

  it('upgrades a queue written before `parents` existed, so an old status patch still waits', async () => {
    const name = `legacy-${Date.now()}-${Math.random()}`
    // The version 1 database, as the previous code wrote it
    const v1 = new Dexie(name)
    v1.version(1).stores(STORES_V1)
    await v1.table('orders').put(order('0001'))
    await v1.table('order_lines').put({ id: 'l1', order_id: '0001', status: 'sent' })
    const base = { actor_id: 'user-a', created_at: '', tries: 0, status: 'pending', next_try_at: 0 }
    await v1.table('outbox').add({ ...base, table: 'orders', key: '0001', op: 'upsert', row: order('0001') })
    await v1.table('outbox').add({ ...base, table: 'order_lines', key: 'l1', op: 'update', row: { id: 'l1', status: 'sent' } })
    v1.close()

    const db = new PosDB(name)
    const remote = new FakeRemote()
    remote.seed(tableByName('order_lines'), [{ id: 'l1', order_id: '0001', status: 'new' }])
    let refusing = true
    remote.beforeWrite = refuse((c) => refusing && c.table === 'orders')

    expect((await db.outbox.get(2))?.parents).toEqual(['orders|0001'])
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 2 })
    expect(remote.rows('order_lines')).toEqual([{ id: 'l1', order_id: '0001', status: 'new' }])

    refusing = false
    await retryFailed(db)
    expect(await pushOutbox(db, remote)).toEqual({ sent: 2, failed: 0 })
    // The patch still carries only the changed columns
    expect(remote.calls.at(-1)).toMatchObject({ table: 'order_lines', op: 'update', row: { id: 'l1', status: 'sent' } })
    expect(remote.rows('order_lines')).toEqual([{ id: 'l1', order_id: '0001', status: 'sent' }])
  })

  it('upgrade: an old patch whose row moved to another bill later waits for any refused bill', async () => {
    const name = `legacy-move-${Date.now()}-${Math.random()}`
    const v1 = new Dexie(name)
    v1.version(1).stores(STORES_V1)
    // L was in bill A; status patch, then moved to B, all queued by the previous code
    await v1.table('orders').bulkPut([order('000A'), order('000B')])
    await v1.table('order_lines').put({ id: 'l1', order_id: '000B', status: 'sent' })
    const base = { actor_id: 'user-a', created_at: '', tries: 0, status: 'pending', next_try_at: 0 }
    await v1.table('outbox').add({ ...base, table: 'orders', key: '000A', op: 'upsert', row: order('000A', { discount_total: 5 }) })
    await v1.table('outbox').add({ ...base, table: 'order_lines', key: 'l1', op: 'update', row: { id: 'l1', status: 'sent' } })
    await v1.table('outbox').add({ ...base, table: 'order_lines', key: 'l1', op: 'update', row: { id: 'l1', order_id: '000B' } })
    v1.close()

    const db = new PosDB(name)
    const remote = new FakeRemote()
    remote.seed(tableByName('order_lines'), [{ id: 'l1', order_id: '000A', status: 'new' }])
    let refusing = true
    remote.beforeWrite = refuse((c) => refusing && c.table === 'orders')

    expect((await db.outbox.toArray()).map((e) => e.parents)).toEqual([[], ['orders|*'], ['orders|000B']])
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 3 })
    expect(remote.rows('order_lines')).toEqual([{ id: 'l1', order_id: '000A', status: 'new' }])

    refusing = false
    await retryFailed(db, 1)
    expect(await pushOutbox(db, remote)).toEqual({ sent: 3, failed: 0 })
    expect(remote.calls.slice(-2).map((c) => c.row)).toEqual([
      { id: 'l1', status: 'sent' },
      { id: 'l1', order_id: '000B' },
    ])
  })

  it('reads about one entry per check: a big refused batch', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = refuse((c) => c.row.id === 'l0')
    await saveRows(
      db,
      ctx,
      Array.from({ length: 201 }, (_, i) => ({ table: 'order_lines', row: { id: `l${i}`, status: 'sent' } })),
    )
    let reads = 0
    db.outbox.hook('reading', (e) => {
      reads++
      return e
    })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 201 })
    expect(reads).toBeLessThan(2_000)
  })

  it('reads about one entry per check: many edits of one row that all go through', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    for (let i = 0; i < 200; i++) {
      await saveRow(db, { actorId: i % 2 === 0 ? 'user-a' : 'user-b' }, 'orders', order('0001', { note: `edit ${i}` }))
    }
    let reads = 0
    db.outbox.hook('reading', (e) => {
      reads++
      return e
    })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 200, failed: 0 })
    expect(reads).toBeLessThan(2_000)
  })

  it('reads only the related entries, so holding many rows stays linear', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = refuse((c) => c.table === 'orders')
    await saveRow(db, ctx, 'orders', order('0001'))
    for (let i = 0; i < 200; i++) await saveRow(db, ctx, 'order_lines', { id: `l${i}`, order_id: '0001' })

    let reads = 0
    db.outbox.hook('reading', (e) => {
      reads++
      return e
    })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 201 })
    // A full scan of failed entries per head would read about 20,000 rows here
    expect(reads).toBeLessThan(2_000)
  })

  it('shows staff the held message in readable Thai', () => {
    // Typed here on purpose: comparing against the constant alone would not catch a file saved
    // in the wrong encoding (this happened once, see the pre-step4 report)
    expect(HELD_MESSAGE).toBe('พักไว้ก่อน รอรายการด้านบนที่ส่งไม่ผ่าน')
    expect(HELD_MESSAGE).toMatch(/^[฀-๿ ]+$/)
  })

  it('every reference points at a synced table', () => {
    const names = new Set(SYNC_TABLES.map((t) => t.name))
    for (const t of SYNC_TABLES) {
      for (const r of t.refs ?? []) if ('table' in r) expect(names.has(r.table), `${t.name}.${r.column}`).toBe(true)
    }
    expect(parentRefs(tableByName('stock_movements'), { stock_item_id: 's9', ref_table: 'order_lines', ref_id: 'l1' })).toEqual([
      'stock_items|s9',
      'order_lines|l1',
    ])
    expect(parentRefs(tableByName('orders'), { id: '0001', table_id: null })).toEqual([])
    const legacy = { ref_id: 'l1', ref_table: UNKNOWN } as Record<string, unknown>
    expect(parentRefsOf(tableByName('audit_log'), (c) => legacy[c])).toEqual(['*|*'])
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
    expect(remote.rows('orders')).toMatchObject([order('0001')])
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
    expect(remote.rows('order_lines')).toMatchObject([{ id: 'l1', status: 'sent' }])
  })

  it('does nothing on an empty queue', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 0 })
    expect(remote.calls).toHaveLength(0)
  })
})

describe('outbox coalescing', () => {
  it('coalesces repeated updates to the same row by the same actor with merged fields', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await db.stores.put({
      id: 's1',
      name: 'เดิม',
      promptpay_id: null,
      promptpay_kind: null,
      vat_registered: false,
      created_at: '',
    })

    await saveRow(db, ctx, 'stores', { id: 's1', name: 'ใหม่' })
    await saveRow(db, ctx, 'stores', { id: 's1', promptpay_id: '0812345678', promptpay_kind: 'phone' })

    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      table: 'stores',
      key: 's1',
      op: 'update',
      actor_id: 'user-a',
      status: 'pending',
      row: { id: 's1', name: 'ใหม่', promptpay_id: '0812345678', promptpay_kind: 'phone' },
    })

    remote.seed(tableByName('stores'), [{ id: 's1', name: 'เดิม', promptpay_id: null, promptpay_kind: null }])
    expect(await pushOutbox(db, remote)).toEqual({ sent: 1, failed: 0 })
    expect(remote.calls).toHaveLength(1)
    expect(remote.rows('stores')).toMatchObject([{ id: 's1', name: 'ใหม่', promptpay_id: '0812345678' }])
  })

  it('preserves base_updated_at and unions changed_cols on LWW rows across coalesced edits', async () => {
    const db = freshDb()
    const baseAt = '2026-12-01T10:00:00.000Z'
    await db.table('orders').put({
      id: 'o1',
      store_id: 's1',
      bill_no: 'A-261201-0001',
      status: 'open',
      discount_total: 0,
      customer_name: null,
      updated_at: baseAt,
    })

    await saveRow(db, ctx, 'orders', { id: 'o1', store_id: 's1', bill_no: 'A-261201-0001', status: 'open', discount_total: 10 })
    await saveRow(db, ctx, 'orders', {
      id: 'o1',
      store_id: 's1',
      bill_no: 'A-261201-0001',
      status: 'open',
      discount_total: 10,
      customer_name: 'ป้าแดง',
    })

    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.row).toMatchObject({
      base_updated_at: baseAt,
      discount_total: 10,
      customer_name: 'ป้าแดง',
      changed_cols: ['discount_total', 'customer_name'],
    })
  })

  it('coalesces insert + update into 1 insert with merged payload', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await saveRow(db, ctx, 'categories', { id: 'c1', store_id: 's1', name: 'กาแฟ', sort_order: 1 }, 'insert')
    await saveRow(db, ctx, 'categories', { id: 'c1', sort_order: 2 }, 'update')

    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      table: 'categories',
      key: 'c1',
      op: 'insert',
      row: { id: 'c1', store_id: 's1', name: 'กาแฟ', sort_order: 2 },
    })

    expect(await pushOutbox(db, remote)).toEqual({ sent: 1, failed: 0 })
    expect(remote.calls).toHaveLength(1)
    expect(remote.calls[0]?.op).toBe('insert')
    expect(remote.rows('categories')).toEqual([{ id: 'c1', store_id: 's1', name: 'กาแฟ', sort_order: 2 }])
  })

  it('does not coalesce edits from different actors', async () => {
    const db = freshDb()
    await saveRow(db, { actorId: 'user-a' }, 'orders', order('0001', { customer_name: 'A' }))
    await saveRow(db, { actorId: 'user-b' }, 'orders', order('0001', { customer_name: 'B' }))

    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(2)
    expect(entries.map((e) => e.actor_id)).toEqual(['user-a', 'user-b'])
  })

  it('does not coalesce into a failed entry', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = () => ({ ok: false, kind: 'rejected', message: '42501: nope' })
    await saveRow(db, ctx, 'orders', order('0001', { discount_total: 50 }))
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 1 })

    await saveRow(db, ctx, 'orders', order('0001', { discount_total: 0 }))
    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(2)
    expect(entries.map((e) => e.status)).toEqual(['failed', 'pending'])
  })

  it('never coalesces append-only or insert-only tables', async () => {
    const db = freshDb()
    const base = { actor_id: 'user-a', created_at: '', tries: 0, status: 'pending' as const, next_try_at: 0 }
    for (const table of ['stock_movements', 'payments', 'audit_log', 'print_jobs'] as const) {
      await enqueueOutboxEntry(db, { ...base, table, key: `${table}-1`, op: 'insert', row: { id: `${table}-1`, v: 1 } })
      await enqueueOutboxEntry(db, { ...base, table, key: `${table}-1`, op: 'insert', row: { id: `${table}-1`, v: 2 } })
    }
    const entries = await db.outbox.toArray()
    expect(entries).toHaveLength(8)
  })

  it('does not coalesce across an intervening command boundary or dependent row', async () => {
    const db = freshDb()
    await saveRow(db, ctx, 'orders', order('0001', { customer_name: 'ก่อนคำสั่ง' }))
    await queueCommand(db, ctx, {
      cmd: { id: 'cmd-1', type: 'set_discount', order_id: '0001', store_id: 's1', discount_total: 5, reason: 'ลด' },
      effects: [],
      undo: { put: [], del: [] },
    })
    await saveRow(db, ctx, 'orders', order('0001', { customer_name: 'หลังคำสั่ง' }))

    const entries = await db.outbox.toArray()
    expect(entries.map((e) => [e.table, e.op])).toEqual([
      ['orders', 'upsert'],
      ['commands', 'command'],
      ['orders', 'upsert'],
    ])

    // Dependent child row in between also prevents coalescing parent ahead of child
    const db2 = freshDb()
    await saveRow(db2, ctx, 'order_lines', { id: 'l1', order_id: '0001', status: 'new' })
    await saveRow(db2, ctx, 'order_line_modifiers', { id: 'olm1', order_line_id: 'l1' })
    await saveRow(db2, ctx, 'order_lines', { id: 'l1', order_id: '0001', status: 'sent' })
    expect((await db2.outbox.toArray()).map((e) => e.table)).toEqual([
      'order_lines',
      'order_line_modifiers',
      'order_lines',
    ])
  })

  it('does not coalesce a child row ahead of a newly inserted parent row it references', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await db.table('categories').put({ id: 'cat-old', store_id: 's1', name: 'เครื่องดื่ม', sort_order: 1 })
    await db.table('menu_items').put({ id: 'm1', store_id: 's1', category_id: 'cat-old', name: 'ลาเต้', price: 6000 })
    remote.seed(tableByName('categories'), [{ id: 'cat-old', store_id: 's1', name: 'เครื่องดื่ม', sort_order: 1 }])

    await saveRow(db, ctx, 'menu_items', { id: 'm1', store_id: 's1', category_id: 'cat-old', name: 'ลาเต้', price: 6500 })
    await saveRow(db, ctx, 'categories', { id: 'cat-new', store_id: 's1', name: 'เมนูพิเศษ', sort_order: 2 }, 'insert')
    await saveRow(db, ctx, 'menu_items', { id: 'm1', store_id: 's1', category_id: 'cat-new', name: 'ลาเต้', price: 7000 })

    const entries = await db.outbox.toArray()
    expect(entries.map((e) => [e.table, e.key, e.row.category_id])).toEqual([
      ['menu_items', 'm1', 'cat-old'],
      ['categories', 'cat-new', undefined],
      ['menu_items', 'm1', 'cat-new'],
    ])

    // Server enforces FK: menu_items referencing cat-new must not arrive before categories(cat-new)
    remote.beforeWrite = (c) => {
      if (c.table === 'menu_items' && c.row.category_id) {
        const exists = remote.rows('categories').some((cat) => cat.id === c.row.category_id)
        if (!exists) return { ok: false, kind: 'rejected', message: '23503: missing category_id' }
      }
      return undefined
    }
    expect(await pushOutbox(db, remote)).toEqual({ sent: 3, failed: 0 })
    expect(remote.calls.map((c) => [c.table, c.row.id])).toEqual([
      ['menu_items', 'm1'],
      ['categories', 'cat-new'],
      ['menu_items', 'm1'],
    ])
    expect(remote.rows('menu_items')).toMatchObject([{ id: 'm1', category_id: 'cat-new', price: 7000 }])
  })

  it('does not coalesce into an in-flight entry and never loses edits made during pushOutbox', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await saveRow(db, ctx, 'orders', order('0001', { customer_name: 'ครั้งที่ 1' }))

    let firstWriteStarted!: () => void
    const onFirstWriteStarted = new Promise<void>((resolve) => {
      firstWriteStarted = resolve
    })
    let resolveFirstWrite!: () => void
    const waitFirstWrite = new Promise<void>((resolve) => {
      resolveFirstWrite = resolve
    })

    const baseWrite = remote.write.bind(remote)
    let writes = 0
    remote.write = async (actorId, t, op, row) => {
      writes++
      if (writes === 1) {
        firstWriteStarted()
        await waitFirstWrite
      }
      return baseWrite(actorId, t, op, row)
    }
    // Pause right after entry 1 finishes so we can verify entry 2 stays pending in db.outbox
    remote.beforeWrite = (_c, n) => (n === 2 ? NETWORK_DOWN : undefined)

    const pushing = pushOutbox(db, remote, 1_000)
    await onFirstWriteStarted

    // Save a second edit to the same row by the same actor while remote.write is in flight
    await saveRow(db, ctx, 'orders', order('0001', { customer_name: 'ครั้งที่ 2' }))
    const queuedDuringFlight = await db.outbox.toArray()
    expect(queuedDuringFlight).toHaveLength(2)
    expect(queuedDuringFlight.map((e) => e.row.customer_name)).toEqual(['ครั้งที่ 1', 'ครั้งที่ 2'])

    resolveFirstWrite()
    const firstPass = await pushing
    expect(firstPass.sent).toBe(1)
    expect(firstPass.stopped?.kind).toBe('network')

    const remaining = await db.outbox.toArray()
    expect(remaining).toHaveLength(1)
    expect(remaining[0]).toMatchObject({
      table: 'orders',
      key: '0001',
      status: 'pending',
      row: expect.objectContaining({ customer_name: 'ครั้งที่ 2' }),
    })

    remote.beforeWrite = () => undefined
    expect(await pushOutbox(db, remote, 1_000 + backoffMs(1))).toEqual({ sent: 1, failed: 0 })
    expect(await db.outbox.count()).toBe(0)
    expect(remote.rows('orders')).toMatchObject([order('0001', { customer_name: 'ครั้งที่ 2' })])
  })

  it('does not delete an outbox entry if its payload changed while remote.write was in flight', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await saveRow(db, ctx, 'orders', order('0001', { customer_name: 'ก่อนส่ง' }))

    let firstStarted!: () => void
    const onFirstStarted = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    let releaseFirst!: () => void
    const waitFirst = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const baseWrite = remote.write.bind(remote)
    let writes = 0
    remote.write = async (actorId, t, op, row) => {
      writes++
      if (writes === 1) {
        firstStarted()
        await waitFirst
      }
      return baseWrite(actorId, t, op, row)
    }

    const pushing = pushOutbox(db, remote)
    await onFirstStarted

    // Simulate a mutation of the in-flight entry bypassing enqueueOutboxEntry
    await db.outbox.update(1, { row: order('0001', { customer_name: 'แก้ระหว่างส่ง' }) })
    releaseFirst()

    expect(await pushing).toEqual({ sent: 2, failed: 0 })
    expect(await db.outbox.count()).toBe(0)
    expect(remote.rows('orders')).toMatchObject([order('0001', { customer_name: 'แก้ระหว่างส่ง' })])
  })
})
