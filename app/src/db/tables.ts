import type { OutboxOp, Row } from './schema'

export interface SyncTable {
  name: string
  pk: string[]
  /** stock_movements, payments, audit_log: insert only, never changed */
  appendOnly?: boolean
  /** Explicit column list when the role cannot select every column */
  columns?: string
  /** How client writes reach the server; defaults to insert for append-only tables, else upsert */
  writeOp?: OutboxOp
  /**
   * Columns that point at another synced row (foreign keys, plus ref_table/ref_id pairs).
   * The push holds a row whose parent the server refused. store_id and auth.users are left out.
   */
  refs?: Ref[]
  /**
   * orders / order_lines (0005): the newest edit by tablet time wins on the server. Each write
   * carries updated_at, base_updated_at, updated_by, updated_device_id and changed_cols.
   */
  lww?: boolean
  /** Rows only the server writes (by a command); the tablet reads them and never queues one */
  readOnly?: boolean
  /** false: the tablet never pulls this table */
  pull?: false
}

/** Columns the tablet fills in on an lww table; they are never counted as a user's change */
export const LWW_META_COLUMNS = [
  'updated_at',
  'base_updated_at',
  'updated_by',
  'updated_device_id',
  'changed_cols',
  'synced_at',
  'created_at',
]

/** `column` holds the id of a row in `table`, or in the table named by the row's `tableColumn` */
export type Ref = { column: string; table: string } | { column: string; tableColumn: string }

const id = ['id']
const ref = (column: string, table: string): Ref => ({ column, table })
const polyRef: Ref = { column: 'ref_id', tableColumn: 'ref_table' }

/** Every server table the client mirrors. Must match supabase/migrations. */
export const SYNC_TABLES: SyncTable[] = [
  // The client has no insert policy on these two, so changes go up as patches
  { name: 'stores', pk: id, writeOp: 'update' },
  {
    name: 'profiles',
    pk: ['user_id'],
    writeOp: 'update',
    // pin_hash and the lockout columns are not readable
    columns: 'user_id,store_id,display_name,username,first_name,last_name,role,active,created_at,updated_at,synced_at',
  },
  { name: 'devices', pk: id },
  { name: 'categories', pk: id },
  { name: 'stock_items', pk: id },
  {
    name: 'menu_items',
    pk: id,
    refs: [ref('category_id', 'categories'), ref('retail_stock_item_id', 'stock_items')],
  },
  { name: 'item_variants', pk: id, refs: [ref('menu_item_id', 'menu_items')] },
  { name: 'modifier_groups', pk: id },
  { name: 'modifiers', pk: id, refs: [ref('group_id', 'modifier_groups')] },
  {
    name: 'item_modifier_groups',
    pk: ['menu_item_id', 'group_id'],
    refs: [ref('menu_item_id', 'menu_items'), ref('group_id', 'modifier_groups')],
  },
  { name: 'promotions', pk: id },
  {
    name: 'recipes',
    pk: id,
    refs: [ref('menu_item_id', 'menu_items'), ref('variant_id', 'item_variants'), ref('stock_item_id', 'stock_items')],
  },
  { name: 'modifier_effects', pk: id, refs: [ref('modifier_id', 'modifiers'), ref('stock_item_id', 'stock_items')] },
  { name: 'suppliers', pk: id },
  { name: 'purchases', pk: id, refs: [ref('supplier_id', 'suppliers')] },
  { name: 'purchase_lines', pk: id, refs: [ref('purchase_id', 'purchases'), ref('stock_item_id', 'stock_items')] },
  { name: 'stocktakes', pk: id },
  { name: 'stocktake_lines', pk: id, refs: [ref('stocktake_id', 'stocktakes'), ref('stock_item_id', 'stock_items')] },
  { name: 'stock_movements', pk: id, appendOnly: true, refs: [ref('stock_item_id', 'stock_items'), polyRef] },
  { name: 'dining_tables', pk: id },
  { name: 'cash_shifts', pk: id },
  {
    name: 'orders',
    pk: id,
    lww: true,
    refs: [ref('device_id', 'devices'), ref('table_id', 'dining_tables'), ref('shift_id', 'cash_shifts')],
  },
  {
    name: 'order_lines',
    pk: id,
    lww: true,
    refs: [ref('order_id', 'orders'), ref('menu_item_id', 'menu_items'), ref('variant_id', 'item_variants')],
  },
  { name: 'order_line_modifiers', pk: id, refs: [ref('order_line_id', 'order_lines'), ref('modifier_id', 'modifiers')] },
  // 0006: a refund is a new row (kind 'refund', negative amount) pointing at the payment it returns
  { name: 'payments', pk: id, appendOnly: true, refs: [ref('order_id', 'orders'), ref('refund_of', 'payments')] },
  // 0006: one copy of the whole bill per void, made by the void_bill command; owner/cashier read it
  { name: 'voided_bills', pk: id, appendOnly: true, readOnly: true, refs: [ref('order_id', 'orders'), ref('device_id', 'devices')] },
  // 0007: one server command per outbox entry (op 'command'); kept on this tablet until sent
  { name: 'commands', pk: id, writeOp: 'command', pull: false, refs: [ref('order_id', 'orders')] },
  { name: 'print_jobs', pk: id, writeOp: 'insert', refs: [ref('order_id', 'orders')] },
  { name: 'audit_log', pk: id, appendOnly: true, refs: [polyRef] },
  // 0005: written by a server trigger; the owner can only mark rows reviewed (status, reviewed_*)
  { name: 'sync_conflicts', pk: id, writeOp: 'update' },
]

const byName = new Map(SYNC_TABLES.map((t) => [t.name, t]))

export function tableByName(name: string): SyncTable {
  const t = byName.get(name)
  if (!t) throw new Error(`unknown sync table: ${name}`)
  return t
}

export function defaultOp(t: SyncTable): OutboxOp {
  return t.writeOp ?? (t.appendOnly ? 'insert' : 'upsert')
}

export function rowKey(t: SyncTable, row: Row): string {
  return t.pk
    .map((k) => {
      const v = row[k]
      if (v === undefined || v === null || v === '') throw new Error(`${t.name}: missing primary key "${k}"`)
      return String(v)
    })
    .join('|')
}

/** "table|key" of a row, the form used to match a row against the rows it points at */
export function rowRef(table: string, key: string): string {
  return `${table}|${key}`
}

/** "table|key" of every synced row this row points at (only references that are set) */
export function parentRefs(t: SyncTable, row: Row): string[] {
  return parentRefsOf(t, (column) => row[column])
}

/** Stands for a table or key that cannot be known; "orders|*" matches every orders row */
export const ANY = '*'
/** Returned by a column reader when the value at write time cannot be known */
export const UNKNOWN: unique symbol = Symbol('unknown')

/**
 * Like parentRefs, reading columns through `get`. An UNKNOWN id becomes "table|*", an UNKNOWN
 * target table "*|*", so the push holds the row behind any earlier failure that could be its parent.
 */
export function parentRefsOf(t: SyncTable, get: (column: string) => unknown): string[] {
  const out: string[] = []
  for (const r of t.refs ?? []) {
    const v = get(r.column)
    if (v === undefined || v === null || v === '') continue
    const target = 'table' in r ? r.table : get(r.tableColumn)
    const table = target === UNKNOWN ? ANY : typeof target === 'string' && target ? target : null
    if (table === null) continue
    // An unknown table makes the id meaningless on its own
    out.push(rowRef(table, v === UNKNOWN || table === ANY ? ANY : String(v)))
  }
  return [...new Set(out)]
}

/** Key in the shape Dexie expects: a scalar, or an array for a compound key */
export function dexieKey(t: SyncTable, row: Row): string | string[] {
  const parts = t.pk.map((k) => String(row[k]))
  return parts.length === 1 ? (parts[0] as string) : parts
}
