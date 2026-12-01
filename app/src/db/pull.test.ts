import { describe, expect, it } from 'vitest'
import { discardFailedGroup } from '../features/review/review'
import { FakeRemote, NETWORK_DOWN, freshDb } from '../test/fakeRemote'
import { pushOutbox } from './outbox'
import { PULL_OVERLAP_MS, pullAll, pullTable } from './pull'
import { saveRow } from './repo'
import { SYNC_TABLES, tableByName } from './tables'

const categories = tableByName('categories')
const at = (sec: number) => new Date(Date.UTC(2026, 10, 13, 5, 0, sec)).toISOString()

describe('pullTable', () => {
  it('copies server rows into Dexie and remembers the newest synced_at', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.seed(categories, [
      { id: 'c1', name: 'กาแฟ', synced_at: at(1) },
      { id: 'c2', name: 'อาหาร', synced_at: at(5) },
    ])

    expect(await pullTable(db, remote, categories)).toEqual({ ok: true, rows: 2 })
    expect(await db.table('categories').count()).toBe(2)
    expect((await db.sync_state.get('categories'))?.cursor).toBe(at(5))
  })

  it('asks only for rows after the cursor, minus the overlap', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.seed(categories, [{ id: 'c1', name: 'กาแฟ', synced_at: at(40) }])
    await pullTable(db, remote, categories)

    remote.seed(categories, [{ id: 'c2', name: 'ใหม่', synced_at: at(50) }])
    await pullTable(db, remote, categories)

    expect(remote.fetches[0]?.since).toBeNull()
    expect(remote.fetches[1]?.since).toBe(new Date(Date.parse(at(40)) - PULL_OVERLAP_MS).toISOString())
    expect(await db.table('categories').count()).toBe(2)
  })

  it('picks up a row that committed late with an older synced_at', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.seed(categories, [{ id: 'c1', name: 'a', synced_at: at(40) }])
    await pullTable(db, remote, categories)

    // Stamped before the cursor, but only visible now
    remote.seed(categories, [{ id: 'late', name: 'b', synced_at: at(35) }])
    await pullTable(db, remote, categories)

    expect(await db.table('categories').get('late')).toBeTruthy()
    expect((await db.sync_state.get('categories'))?.cursor).toBe(at(40))
  })

  it('reads every page', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.seed(
      categories,
      Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, name: `n${i}`, synced_at: at(i) })),
    )
    expect(await pullTable(db, remote, categories, 3)).toEqual({ ok: true, rows: 7 })
    expect(remote.fetches.map((f) => f.offset)).toEqual([0, 3, 6])
    expect((await db.sync_state.get('categories'))?.cursor).toBe(at(6))
  })

  it('does not overwrite a row that has an unsent local change', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await saveRow(db, { actorId: 'u1' }, 'categories', { id: 'c1', name: 'แก้ในเครื่อง' })
    remote.seed(categories, [
      { id: 'c1', name: 'ของเก่าบนเซิร์ฟเวอร์', synced_at: at(1) },
      { id: 'c2', name: 'อื่น', synced_at: at(2) },
    ])

    expect(await pullTable(db, remote, categories)).toEqual({ ok: true, rows: 1 })
    expect(await db.table('categories').get('c1')).toMatchObject({ name: 'แก้ในเครื่อง' })
    expect(await db.table('categories').get('c2')).toBeTruthy()
  })

  it('on an lww table, reads a held-back row again after the queued change is sent', async () => {
    // 0005: the server may skip the queued change because another tablet's edit is newer. The
    // tablet must still get that newer row, or it would keep showing its own losing value.
    const orders = tableByName('orders')
    const db = freshDb()
    const remote = new FakeRemote()
    remote.seed(orders, [{ id: 'o1', customer_name: 'เก่า', synced_at: at(10) }])
    await pullTable(db, remote, orders)
    await saveRow(db, { actorId: 'u1' }, 'orders', { id: 'o1', customer_name: 'ของเครื่องนี้' })

    remote.seed(orders, [
      { id: 'o1', customer_name: 'จากเครื่องอื่น', synced_at: at(20) },
      { id: 'o2', customer_name: 'บิลอื่น', synced_at: at(30) },
    ])
    await pullTable(db, remote, orders)
    expect((await db.table('orders').get('o1'))?.customer_name).toBe('ของเครื่องนี้')
    expect(await db.table('orders').get('o2')).toBeTruthy()
    expect((await db.sync_state.get('orders'))?.cursor).toBe(at(20))

    // The push went out and the server skipped it: the row on the server did not change
    await db.outbox.clear()
    await pullTable(db, remote, orders)
    expect((await db.table('orders').get('o1'))?.customer_name).toBe('จากเครื่องอื่น')
    expect((await db.sync_state.get('orders'))?.cursor).toBe(at(30))
  })

  it('on an lww table, a failed outbox entry keeps the local row without pinning the cursor', async () => {
    const orders = tableByName('orders')
    const db = freshDb()
    const remote = new FakeRemote()
    remote.seed(orders, [{ id: 'o1', customer_name: 'เดิม', synced_at: at(10) }])
    await pullTable(db, remote, orders)

    await saveRow(db, { actorId: 'u1' }, 'orders', { id: 'o1', customer_name: 'แก้แล้วไม่ผ่าน', synced_at: at(10) })
    remote.beforeWrite = () => ({ ok: false, kind: 'rejected', message: '42501: denied' })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 1 })

    remote.seed(orders, [
      { id: 'o1', customer_name: 'จากเครื่องอื่น', synced_at: at(20) },
      { id: 'o2', customer_name: 'บิลใหม่', synced_at: at(30) },
    ])
    await pullTable(db, remote, orders)

    // Refused edit stays on the tablet for owner review, while the cursor moves past it
    expect((await db.table('orders').get('o1'))?.customer_name).toBe('แก้แล้วไม่ผ่าน')
    expect((await db.table('orders').get('o2'))?.customer_name).toBe('บิลใหม่')
    expect((await db.sync_state.get('orders'))?.cursor).toBe(at(30))
  })

  it('dismissing a failed entry rewinds the cursor to synced_at so pull restores server truth', async () => {
    const orders = tableByName('orders')
    const db = freshDb()
    const remote = new FakeRemote()
    remote.seed(orders, [
      { id: 'o0', customer_name: 'เก่ามาก', synced_at: at(0) },
      { id: 'o1', customer_name: 'เดิม', synced_at: at(60) },
      { id: 'o2', customer_name: 'ถัดมา', synced_at: at(120) },
    ])
    await pullTable(db, remote, orders)

    await saveRow(db, { actorId: 'u1' }, 'orders', { id: 'o1', customer_name: 'แก้แล้วไม่ผ่าน', synced_at: at(60) })
    remote.beforeWrite = () => ({ ok: false, kind: 'rejected', message: '42501: denied' })
    await pushOutbox(db, remote)

    remote.seed(orders, [
      { id: 'o1', customer_name: 'ค่าบนเซิร์ฟเวอร์', synced_at: at(70) },
      { id: 'o3', customer_name: 'ล่าสุด', synced_at: at(150) },
    ])
    await pullTable(db, remote, orders)
    expect((await db.sync_state.get('orders'))?.cursor).toBe(at(150))

    await discardFailedGroup(db, { actorId: 'u-owner', storeId: 's1' }, 1)
    expect((await db.sync_state.get('orders'))?.cursor).toBe(at(60))

    await pullTable(db, remote, orders)
    expect(remote.fetches.at(-1)?.since).toBe(new Date(Date.parse(at(60)) - PULL_OVERLAP_MS).toISOString())
    expect((await db.table('orders').get('o1'))?.customer_name).toBe('ค่าบนเซิร์ฟเวอร์')
    expect((await db.sync_state.get('orders'))?.cursor).toBe(at(150))
  })

  it('on other tables, moves the cursor past a held-back row', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await saveRow(db, { actorId: 'u1' }, 'categories', { id: 'c1', name: 'แก้ในเครื่อง' })
    remote.seed(categories, [{ id: 'c1', name: 'server', synced_at: at(20) }])
    await pullTable(db, remote, categories)
    expect((await db.sync_state.get('categories'))?.cursor).toBe(at(20))
  })

  it('brings in soft-deleted rows so the UI can hide them', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.seed(categories, [{ id: 'c1', name: 'x', deleted_at: at(3), synced_at: at(3) }])
    await pullTable(db, remote, categories)
    expect(await db.table('categories').get('c1')).toMatchObject({ deleted_at: at(3) })
  })

  it('keeps the cursor when the fetch fails', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.seed(categories, [{ id: 'c1', name: 'x', synced_at: at(1) }])
    await pullTable(db, remote, categories)

    remote.fetchError = NETWORK_DOWN
    expect(await pullTable(db, remote, categories)).toEqual(NETWORK_DOWN)
    expect((await db.sync_state.get('categories'))?.cursor).toBe(at(1))
  })

  it('handles compound primary keys', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    const t = tableByName('item_modifier_groups')
    remote.seed(t, [{ menu_item_id: 'm1', group_id: 'g1', synced_at: at(1) }])
    await pullTable(db, remote, t)
    expect(await db.table('item_modifier_groups').get(['m1', 'g1'])).toBeTruthy()
  })
})

describe('pullAll', () => {
  it('visits every sync table except commands, and has a Dexie store for each', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    expect(await pullAll(db, remote)).toEqual({ ok: true, rows: 0 })
    expect(remote.fetches.map((f) => f.table)).toEqual(SYNC_TABLES.filter((t) => t.pull !== false).map((t) => t.name))
    expect(remote.fetches.some((f) => f.table === 'commands')).toBe(false)
    for (const t of SYNC_TABLES) expect(() => db.table(t.name)).not.toThrow()
  })

  it('stops at the first error', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.fetchError = NETWORK_DOWN
    expect(await pullAll(db, remote)).toEqual(NETWORK_DOWN)
    expect(remote.fetches).toHaveLength(1)
  })
})
