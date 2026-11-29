import Dexie, { type Table } from 'dexie'

export type Row = Record<string, unknown>
export type Role = 'owner' | 'cashier' | 'server'

/**
 * upsert: insert or overwrite by primary key (most tables)
 * insert: insert, ignore if the id already exists (append-only tables; safe to resend)
 * update: patch an existing row by primary key (tables the client may not insert into)
 */
export type OutboxOp = 'upsert' | 'insert' | 'update'

export interface OutboxEntry {
  seq?: number
  table: string
  /** Primary key of the row, joined with "|" */
  key: string
  op: OutboxOp
  row: Row
  /** The user who made the change; the row is pushed with this user's session */
  actor_id: string
  created_at: string
  tries: number
  status: 'pending' | 'failed'
  /** Epoch ms; the entry is not sent before this time */
  next_try_at: number
  last_error?: string
}

export interface SyncState {
  table: string
  /** Highest synced_at seen for this table */
  cursor: string | null
}

export interface MetaEntry {
  key: string
  value: unknown
}

/** A user who has logged in on this tablet. The session itself is kept by supabase-js. */
export interface LocalUser {
  user_id: string
  store_id: string
  display_name: string
  role: Role
  pin_salt: string | null
  pin_hash: string | null
}

export interface Profile {
  user_id: string
  store_id: string
  display_name: string
  role: Role
  active: boolean
  created_at: string
  updated_at: string
  synced_at?: string
}

export interface Device {
  id: string
  store_id: string
  code: string
  name: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
  synced_at?: string
}

export interface Store {
  id: string
  name: string
  promptpay_id: string | null
  promptpay_kind: 'phone' | 'national_id' | 'ewallet' | null
  vat_registered: boolean
  created_at: string
  synced_at?: string
}

/** The device this tablet was registered as (stored in meta under "device") */
export interface DeviceInfo {
  id: string
  code: string
  name: string | null
}

export class PosDB extends Dexie {
  // Local-only tables
  outbox!: Table<OutboxEntry, number>
  sync_state!: Table<SyncState, string>
  meta!: Table<MetaEntry, string>
  local_users!: Table<LocalUser, string>
  // Mirrors of server tables used so far (the rest are reached with db.table(name))
  stores!: Table<Store, string>
  profiles!: Table<Profile, string>
  devices!: Table<Device, string>

  constructor(name = 'pos') {
    super(name)
    this.version(1).stores({
      outbox: '++seq, status, [table+key]',
      sync_state: 'table',
      meta: 'key',
      local_users: 'user_id',

      stores: 'id',
      profiles: 'user_id',
      devices: 'id, code',
      categories: 'id, sort_order',
      stock_items: 'id, barcode',
      menu_items: 'id, category_id',
      item_variants: 'id, menu_item_id',
      modifier_groups: 'id',
      modifiers: 'id, group_id',
      item_modifier_groups: '[menu_item_id+group_id], group_id',
      promotions: 'id',
      recipes: 'id, menu_item_id, stock_item_id',
      modifier_effects: 'id, modifier_id',
      suppliers: 'id',
      purchases: 'id, purchased_on',
      purchase_lines: 'id, purchase_id, stock_item_id',
      stocktakes: 'id, taken_on',
      stocktake_lines: 'id, stocktake_id',
      stock_movements: 'id, stock_item_id, [ref_table+ref_id]',
      dining_tables: 'id, sort_order',
      cash_shifts: 'id, opened_at',
      orders: 'id, status, table_id, bill_no, opened_at',
      order_lines: 'id, order_id, status',
      order_line_modifiers: 'id, order_line_id',
      payments: 'id, order_id',
      print_jobs: 'id, order_id, status',
      audit_log: 'id, created_at',
    })
  }
}
