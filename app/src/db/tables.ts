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
}

const id = ['id']

/** Every server table the client mirrors. Must match supabase/migrations. */
export const SYNC_TABLES: SyncTable[] = [
  // The client has no insert policy on these two, so changes go up as patches
  { name: 'stores', pk: id, writeOp: 'update' },
  {
    name: 'profiles',
    pk: ['user_id'],
    writeOp: 'update',
    // pin_hash and the lockout columns are not readable
    columns: 'user_id,store_id,display_name,role,active,created_at,updated_at,synced_at',
  },
  { name: 'devices', pk: id },
  { name: 'categories', pk: id },
  { name: 'stock_items', pk: id },
  { name: 'menu_items', pk: id },
  { name: 'item_variants', pk: id },
  { name: 'modifier_groups', pk: id },
  { name: 'modifiers', pk: id },
  { name: 'item_modifier_groups', pk: ['menu_item_id', 'group_id'] },
  { name: 'promotions', pk: id },
  { name: 'recipes', pk: id },
  { name: 'modifier_effects', pk: id },
  { name: 'suppliers', pk: id },
  { name: 'purchases', pk: id },
  { name: 'purchase_lines', pk: id },
  { name: 'stocktakes', pk: id },
  { name: 'stocktake_lines', pk: id },
  { name: 'stock_movements', pk: id, appendOnly: true },
  { name: 'dining_tables', pk: id },
  { name: 'cash_shifts', pk: id },
  { name: 'orders', pk: id },
  { name: 'order_lines', pk: id },
  { name: 'order_line_modifiers', pk: id },
  { name: 'payments', pk: id, appendOnly: true },
  { name: 'print_jobs', pk: id },
  { name: 'audit_log', pk: id, appendOnly: true },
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

/** Key in the shape Dexie expects: a scalar, or an array for a compound key */
export function dexieKey(t: SyncTable, row: Row): string | string[] {
  const parts = t.pk.map((k) => String(row[k]))
  return parts.length === 1 ? (parts[0] as string) : parts
}
