import type { OutboxOp, PosDB, Row } from './schema'
import { defaultOp, dexieKey, rowKey, tableByName } from './tables'

export interface WriteCtx {
  /** The unlocked user making the change */
  actorId: string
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
  const t = tableByName(tableName)
  const useOp = op ?? defaultOp(t)
  if (t.appendOnly && useOp !== 'insert') {
    throw new Error(`${t.name} is append-only: add a reversing row instead of changing one`)
  }
  const key = rowKey(t, row)
  const local = db.table(t.name)

  await db.transaction('rw', local, db.outbox, async () => {
    if (useOp === 'insert') {
      await local.add(row)
    } else if (useOp === 'update') {
      const current = (await local.get(dexieKey(t, row))) as Row | undefined
      if (!current) throw new Error(`${t.name}: row ${key} is not on this device`)
      await local.put({ ...current, ...row })
    } else {
      await local.put(row)
    }
    await db.outbox.add({
      table: t.name,
      key,
      op: useOp,
      row,
      actor_id: ctx.actorId,
      created_at: new Date().toISOString(),
      tries: 0,
      status: 'pending',
      next_try_at: 0,
    })
  })
}

/** Rows are never hard deleted: other devices only learn about a removal through deleted_at */
export async function softDelete(db: PosDB, ctx: WriteCtx, tableName: string, row: Row): Promise<void> {
  const now = new Date().toISOString()
  await saveRow(db, ctx, tableName, { ...row, deleted_at: now, updated_at: now })
}
