import { uuidv7 } from '../lib/uuid'
import type { OutboxEntry, OutboxOp, PosDB, Row } from './schema'
import { defaultOp, dexieKey, parentRefs, rowKey, tableByName } from './tables'

export interface WriteCtx {
  /** The unlocked user making the change */
  actorId: string
}

/** One row of a batch write */
export interface BatchItem {
  table: string
  row: Row
  op?: OutboxOp
}

/**
 * The only way the app writes synced data: the row and its outbox entry are stored in one
 * Dexie transaction, so a change can never exist locally without being queued for the server.
 */
export async function saveRow(
  db: PosDB,
  ctx: WriteCtx,
  tableName: string,
  row: Row,
  op?: OutboxOp,
): Promise<void> {
  await saveRows(db, ctx, [{ table: tableName, row, op }])
}

/**
 * Saves several rows (any tables) and their outbox entries in one Dexie transaction: either every
 * row is stored and queued, or nothing is. Outbox entries keep the order of `items`, so a parent
 * row listed first is also pushed first. Used e.g. for "send to kitchen" (order_lines + stock_movements).
 */
export async function saveRows(db: PosDB, ctx: WriteCtx, items: BatchItem[]): Promise<void> {
  if (items.length === 0) return

  // Check every item before touching the database, so a bad item cannot leave a partial write
  const prepared = items.map((it) => {
    const t = tableByName(it.table)
    const op = it.op ?? defaultOp(t)
    if (t.appendOnly && op !== 'insert') {
      throw new Error(`${t.name} is append-only: add a reversing row instead of changing one`)
    }
    return { t, op, row: it.row, key: rowKey(t, it.row) }
  })

  const tables = [...new Set(prepared.map((p) => p.t.name))].map((name) => db.table(name))
  // Entries of one multi-row batch share an id, so the push can hold the rest of a batch
  // when the server refuses one of its rows
  const batch = prepared.length > 1 ? uuidv7() : undefined
  const createdAt = new Date().toISOString()

  await db.transaction('rw', [...tables, db.outbox], async () => {
    for (const { t, op, row, key } of prepared) {
      const local = db.table(t.name)
      // The row as stored on this device; for a patch this includes columns the payload leaves out
      let stored = row
      if (op === 'insert') {
        await local.add(row)
      } else if (op === 'update') {
        const current = (await local.get(dexieKey(t, row))) as Row | undefined
        if (!current) throw new Error(`${t.name}: row ${key} is not on this device`)
        stored = { ...current, ...row }
        await local.put(stored)
      } else {
        await local.put(row)
      }
      const entry: OutboxEntry = {
        table: t.name,
        key,
        op,
        row,
        // Taken from the full row, so a patch without order_id still waits for a refused order
        parents: parentRefs(t, stored),
        actor_id: ctx.actorId,
        created_at: createdAt,
        tries: 0,
        status: 'pending',
        next_try_at: 0,
      }
      if (batch) entry.batch = batch
      await db.outbox.add(entry)
    }
  })
}

/** Rows are never hard deleted: other devices only learn about a removal through deleted_at */
export async function softDelete(db: PosDB, ctx: WriteCtx, tableName: string, row: Row): Promise<void> {
  const now = new Date().toISOString()
  await saveRow(db, ctx, tableName, { ...row, deleted_at: now, updated_at: now })
}
