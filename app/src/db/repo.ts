import { uuidv7 } from '../lib/uuid'
import { buildVoidCommand, type QueuedCommand } from '../lib/voidBill'
import { enqueueOutboxEntry } from './outbox'
import type { DeviceInfo, OutboxEntry, OutboxOp, PosDB, Row } from './schema'
import { LWW_META_COLUMNS, defaultOp, dexieKey, parentRefs, rowKey, rowRef, tableByName } from './tables'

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
    if (t.readOnly || op === 'command') {
      throw new Error(`${t.name} is written by the server only (use a command)`)
    }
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

  const lww = prepared.some((p) => p.t.lww)

  await db.transaction('rw', [...tables, db.outbox, ...(lww ? [db.meta] : [])], async () => {
    const deviceId = lww ? (((await db.meta.get('device'))?.value as DeviceInfo | undefined)?.id ?? null) : null
    for (const p of prepared) {
      const { t, op, key } = p
      const local = db.table(t.name)
      let row = p.row
      if (t.lww) {
        // An insert has no current row: stampLww then gives no base and no changed columns
        const current = op === 'insert' ? undefined : ((await local.get(dexieKey(t, row))) as Row | undefined)
        row = stampLww(row, current, ctx.actorId, deviceId)
      }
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
      await enqueueOutboxEntry(db, entry)
    }
  })
}

/**
 * Edit metadata for orders / order_lines (0005: the newest edit by tablet time wins).
 * updated_at is always later than the version this tablet saw, even with a slow clock, and
 * changed_cols lists what the user actually changed, so the server logs only real losses.
 */
export function stampLww(row: Row, current: Row | undefined, actorId: string, deviceId: string | null, now = Date.now()): Row {
  const base = typeof current?.updated_at === 'string' ? current.updated_at : null
  const baseMs = base ? Date.parse(base) : Number.NaN
  const at = Number.isFinite(baseMs) ? Math.max(now, baseMs + 1) : now
  const changed = current
    ? Object.keys(row).filter(
        (k) => k !== 'id' && !LWW_META_COLUMNS.includes(k) && JSON.stringify(row[k]) !== JSON.stringify(current[k]),
      )
    : []
  return {
    ...row,
    updated_at: new Date(at).toISOString(),
    base_updated_at: base,
    updated_by: actorId,
    updated_device_id: deviceId,
    changed_cols: changed,
  }
}

/**
 * Queues one command (0007) in one Dexie transaction with its changes on this tablet
 * (BILL_LIFECYCLE 5.3): the changed rows are written without outbox entries of their own, the
 * command is kept in `commands`, and pull leaves the changed rows alone until it is sent.
 */
export async function queueCommand(db: PosDB, ctx: WriteCtx, q: QueuedCommand): Promise<void> {
  const t = tableByName('commands')
  const effectTables = [...new Set(q.effects.map((e) => e.table))]
  const touches = q.effects.map((e) => rowRef(e.table, rowKey(tableByName(e.table), e.row)))
  // The command waits for any refused row it points at: its bill, line, and the payments it refunds
  const parents = [
    ...parentRefs(t, q.cmd),
    ...(q.cmd.order_line_id ? [rowRef('order_lines', String(q.cmd.order_line_id))] : []),
    ...(q.parents ?? []),
    ...(Array.isArray(q.cmd.refunds) ? (q.cmd.refunds as Row[]) : []).map((r) => rowRef('payments', String(r.payment_id))),
  ]
  await db.transaction('rw', [db.outbox, db.table(t.name), ...effectTables.map((n) => db.table(n))], async () => {
    for (const e of q.effects) await db.table(e.table).put(e.row)
    await db.table(t.name).put({ ...q.cmd, status: 'pending' })
    await db.outbox.add({
      table: t.name,
      key: rowKey(t, q.cmd),
      op: 'command',
      row: q.cmd,
      parents: [...new Set(parents)],
      touches,
      undo: q.undo,
      actor_id: ctx.actorId,
      created_at: new Date().toISOString(),
      tries: 0,
      status: 'pending',
      next_try_at: 0,
    })
  })
}

/**
 * Voids a paid bill (void_bill command, BILL_LIFECYCLE 5.2). The server refuses it unless the
 * user is owner/cashier; it refunds every payment it has, also ones this tablet has not seen.
 */
export async function voidPaidBill(
  db: PosDB,
  ctx: WriteCtx,
  orderId: string,
  reason: string,
  promptpayRefundMethod: 'promptpay' | 'cash' = 'promptpay',
): Promise<void> {
  const order = (await db.table('orders').get(orderId)) as Row | undefined
  if (!order) throw new Error(`orders: row ${orderId} is not on this device`)
  if (
    await db.outbox
      .filter((e) => e.op === 'command' && e.row.type === 'void_bill' && e.row.order_id === orderId && e.status === 'pending')
      .count()
  ) {
    throw new Error('this bill already has a command waiting to be sent')
  }
  const payments = (await db.table('payments').where('order_id').equals(orderId).toArray()) as Row[]
  const deviceId = ((await db.meta.get('device'))?.value as DeviceInfo | undefined)?.id ?? null
  await queueCommand(
    db,
    ctx,
    buildVoidCommand({ order, payments, reason, actorId: ctx.actorId, deviceId, promptpayRefundMethod }),
  )
}

/**
 * Rows are never hard deleted: other devices only learn about a removal through deleted_at.
 * Bills and order lines are never deleted at all (BILL_LIFECYCLE Q2): cancel the bill or void the line.
 */
export async function softDelete(db: PosDB, ctx: WriteCtx, tableName: string, row: Row): Promise<void> {
  if (tableName === 'orders' || tableName === 'order_lines') {
    throw new Error(`${tableName} are never deleted: cancel the bill or void the line instead`)
  }
  const now = new Date().toISOString()
  await saveRow(db, ctx, tableName, { ...row, deleted_at: now, updated_at: now })
}
