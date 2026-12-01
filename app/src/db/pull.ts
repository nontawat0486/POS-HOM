import Dexie from 'dexie'
import type { Remote, RemoteError } from './remote'
import type { PosDB, Row } from './schema'
import { SYNC_TABLES, rowKey, type SyncTable } from './tables'

/**
 * Each pull re-reads a little before the cursor: a transaction that commits late can carry a
 * synced_at older than rows already seen. Applying a row twice is harmless (put by primary key).
 */
export const PULL_OVERLAP_MS = 30_000
export const PULL_PAGE_SIZE = 500

export type PullResult = { ok: true; rows: number } | RemoteError

export async function pullTable(
  db: PosDB,
  remote: Remote,
  t: SyncTable,
  pageSize: number = PULL_PAGE_SIZE,
): Promise<PullResult> {
  const cursor = (await db.sync_state.get(t.name))?.cursor ?? null
  const since = cursor ? new Date(Date.parse(cursor) - PULL_OVERLAP_MS).toISOString() : null
  const local = db.table(t.name)

  let newest = cursor
  // lww tables (0005): oldest synced_at of a server row held back because of a queued local change
  let heldBack: string | null = null
  let applied = 0
  for (let offset = 0; ; offset += pageSize) {
    const page = await remote.fetchChanged(t, since, offset, pageSize)
    if (!page.ok) return page

    await db.transaction('rw', local, db.outbox, async () => {
      // A row with an unsent local change is newer than what the server has: keep the local copy.
      // Only pending changes pin the lww cursor; failed entries wait for owner review without
      // holding the cursor back forever (discarding a failed entry rewinds the cursor instead).
      const queued = await db.outbox
        .where('[table+key]')
        .between([t.name, Dexie.minKey], [t.name, Dexie.maxKey])
        .toArray()
      const dirty = new Set(queued.map((e) => e.key))
      const pendingKeys = new Set(queued.filter((e) => e.status === 'pending').map((e) => e.key))
      // Rows changed on this tablet by a command still waiting to be sent (BILL_LIFECYCLE 5.3)
      const prefix = `${t.name}|`
      await db.outbox
        .filter((e) => e.op === 'command' && e.status === 'pending')
        .each((e) => {
          for (const ref of e.touches ?? []) {
            if (!ref.startsWith(prefix)) continue
            const key = ref.slice(prefix.length)
            dirty.add(key)
            pendingKeys.add(key)
          }
        })
      const fresh = page.rows.filter((r) => !dirty.has(rowKey(t, r)))
      await local.bulkPut(fresh)
      applied += fresh.length
      if (t.lww) {
        for (const r of page.rows) {
          const s = (r as Row).synced_at
          if (typeof s !== 'string' || !pendingKeys.has(rowKey(t, r))) continue
          if (heldBack === null || Date.parse(s) < Date.parse(heldBack)) heldBack = s
        }
      }
    })

    for (const r of page.rows) {
      const s = (r as Row).synced_at
      if (typeof s === 'string' && (newest === null || Date.parse(s) > Date.parse(newest))) newest = s
    }
    if (page.rows.length < pageSize) break
  }

  // On an lww table the server may skip the queued change because it is older (0005). The row the
  // server kept must still reach this tablet, so the cursor stays at the first row held back and
  // the next pull reads it again (after the push has cleared the queue).
  if (heldBack !== null && (newest === null || Date.parse(heldBack) < Date.parse(newest))) newest = heldBack

  // Saved only after every page arrived, so a failure half-way repeats the whole range next time
  if (newest !== cursor) await db.sync_state.put({ table: t.name, cursor: newest })
  return { ok: true, rows: applied }
}

export async function pullAll(db: PosDB, remote: Remote): Promise<PullResult> {
  let rows = 0
  for (const t of SYNC_TABLES) {
    if (t.pull === false) continue
    const res = await pullTable(db, remote, t)
    if (!res.ok) return res
    rows += res.rows
  }
  return { ok: true, rows }
}
