import { describe, expect, it } from 'vitest'
import { FakeRemote, NETWORK_DOWN, freshDb } from '../test/fakeRemote'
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
  it('visits every sync table and has a Dexie store for each', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    expect(await pullAll(db, remote)).toEqual({ ok: true, rows: 0 })
    expect(remote.fetches.map((f) => f.table)).toEqual(SYNC_TABLES.map((t) => t.name))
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
