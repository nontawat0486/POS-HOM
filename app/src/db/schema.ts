import Dexie, { type Table, type Transaction } from 'dexie'
import { UNKNOWN, dexieKey, parentRefsOf, tableByName } from './tables'

export type Row = Record<string, unknown>
export type Role = 'owner' | 'cashier' | 'server'

/**
 * upsert: insert or overwrite by primary key (most tables)
 * insert: insert, ignore if the id already exists (append-only tables; safe to resend)
 * update: patch an existing row by primary key (tables the client may not insert into)
 * command: one server command (0007 run_command); `row` is the command, the server does every step
 */
export type OutboxOp = 'upsert' | 'insert' | 'update' | 'command'

/** Rows a queued command changed on this tablet before it was sent (BILL_LIFECYCLE 5.3) */
export interface CommandUndo {
  /** Rows as they were before the command: put back if the command does not go through */
  put: { table: string; row: Row }[]
  /** Rows the command added on this tablet: removed if it does not go through */
  del: { table: string; key: string }[]
}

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
  /** "table|key" of the rows this row points at, from the full local row at write time */
  parents?: string[]
  /** Shared by the entries of one saveRows() call with more than one row */
  batch?: string
  /** Set when the entry was never sent: it waits behind this refused entry (seq) */
  blocked_by?: number
  /**
   * Command only: "table|key" of the rows it changed on this tablet. Pull does not overwrite
   * them while the command waits to be sent, as for a row with its own queued change.
   */
  touches?: string[]
  /** Command only: how to take its changes back off this tablet; cleared once done */
  undo?: CommandUndo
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
  username: string | null
  first_name: string | null
  last_name: string | null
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

export type KdsStation = 'kitchen' | 'bar'
export type CategoryStation = KdsStation | 'none'
export type StationOutputMode = 'kds' | 'print' | 'both'

export interface StationPrinterConfig {
  mode: StationOutputMode
  printer_host: string
  printer_port: number
}

export interface ReceiptPrinterConfig {
  enabled: boolean
  printer_host: string
  printer_port: number
}

export interface KdsConfig {
  kitchen: StationPrinterConfig
  bar: StationPrinterConfig
  receipt: ReceiptPrinterConfig
}

export const DEFAULT_KDS_CONFIG: KdsConfig = {
  kitchen: { mode: 'both', printer_host: '', printer_port: 9100 },
  bar: { mode: 'both', printer_host: '', printer_port: 9100 },
  receipt: { enabled: true, printer_host: '', printer_port: 9100 },
}

function validPort(raw: unknown): number {
  const n = Number(raw)
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 9100
}

function normalizeStationPrinter(raw: unknown): StationPrinterConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const mode: StationOutputMode = obj.mode === 'kds' || obj.mode === 'print' || obj.mode === 'both' ? obj.mode : 'both'
  return {
    mode,
    printer_host: typeof obj.printer_host === 'string' ? obj.printer_host.trim() : '',
    printer_port: validPort(obj.printer_port),
  }
}

export function normalizeKdsConfig(raw: unknown): KdsConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const receiptObj = obj.receipt && typeof obj.receipt === 'object' ? (obj.receipt as Record<string, unknown>) : {}
  return {
    kitchen: normalizeStationPrinter(obj.kitchen),
    bar: normalizeStationPrinter(obj.bar),
    receipt: {
      enabled: typeof receiptObj.enabled === 'boolean' ? receiptObj.enabled : true,
      printer_host: typeof receiptObj.printer_host === 'string' ? receiptObj.printer_host.trim() : '',
      printer_port: validPort(receiptObj.printer_port),
    },
  }
}

export interface Store {
  id: string
  name: string
  promptpay_id: string | null
  promptpay_kind: 'phone' | 'national_id' | 'ewallet' | null
  vat_registered: boolean
  kds_config?: KdsConfig
  expiry_alert_days?: number
  created_at: string
  synced_at?: string
}

/**
 * One overwritten edit of a bill or order line (0005). Written by the server; the owner marks
 * it reviewed, or "reverted" after choosing the replaced value.
 */
export interface SyncConflict {
  id: string
  store_id: string
  table_name: 'orders' | 'order_lines'
  row_id: string
  order_id: string
  column_name: string
  winner_value: unknown
  loser_value: unknown
  winner_updated_at: string | null
  loser_updated_at: string | null
  winner_by: string | null
  loser_by: string | null
  winner_device_id: string | null
  loser_device_id: string | null
  winner_clock_skew_ms: number | null
  loser_clock_skew_ms: number | null
  detected_at: string
  status: 'open' | 'reviewed' | 'reverted'
  reviewed_by: string | null
  reviewed_at: string | null
  synced_at?: string
}

/** The device this tablet was registered as (stored in meta under "device") */
export interface DeviceInfo {
  id: string
  code: string
  name: string | null
}

/** Version 1 of the local schema. Later versions keep these tables and only add upgrades. */
export const STORES_V1: Record<string, string> = {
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
}

/**
 * Outbox entries queued before `parents` existed get it rebuilt as it was when each entry was
 * written. A status-only patch has no order_id, so for each reference column the value is the
 * last one set by this or an earlier queued entry of the same row. Failing that it is the local
 * row's value (pull never overwrites a row with queued entries), unless a later entry of the
 * same row changed that column (the row was moved): the old value is then gone, and the
 * reference is marked UNKNOWN ("orders|*") so the push holds the entry behind any earlier
 * failure in that table instead of guessing.
 */
export async function backfillParents(tx: Transaction): Promise<void> {
  const outbox = tx.table('outbox')
  const byRow = new Map<string, (OutboxEntry & { seq: number })[]>()
  // toArray is in seq order, so each group is too
  for (const e of (await outbox.toArray()) as OutboxEntry[]) {
    if (e.seq === undefined) continue
    const k = `${e.table}|${e.key}`
    byRow.set(k, [...(byRow.get(k) ?? []), { ...e, seq: e.seq }])
  }

  for (const group of byRow.values()) {
    const first = group[0]
    if (!first) continue
    let t
    try {
      t = tableByName(first.table)
    } catch {
      continue // unknown table: leave it to the payload fallback rather than block the upgrade
    }
    const local = (await tx.table(t.name).get(dexieKey(t, first.row))) as Row | undefined
    for (let i = 0; i < group.length; i++) {
      const e = group[i] as OutboxEntry & { seq: number }
      if (e.parents) continue
      const valueAt = (column: string): unknown => {
        for (let j = i; j >= 0; j--) {
          const row = (group[j] as OutboxEntry).row
          if (column in row) return row[column]
        }
        if (group.slice(i + 1).some((later) => column in later.row)) return UNKNOWN
        return local?.[column]
      }
      await outbox.update(e.seq, { parents: parentRefsOf(t, valueAt) })
    }
  }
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
  sync_conflicts!: Table<SyncConflict, string>

  constructor(name = 'pos') {
    super(name)
    this.version(1).stores(STORES_V1)
    // v2: same tables; outbox entries get `parents`
    this.version(2).stores(STORES_V1).upgrade(backfillParents)
    // v3: mirror of sync_conflicts (0005)
    this.version(3).stores({ ...STORES_V1, sync_conflicts: 'id, status, order_id' })
    // v4: mirror of voided_bills (0006)
    this.version(4).stores({ ...STORES_V1, sync_conflicts: 'id, status, order_id', voided_bills: 'id, order_id' })
    // v5: commands queued on this tablet (0007); never pulled
    this.version(5).stores({
      ...STORES_V1,
      sync_conflicts: 'id, status, order_id',
      voided_bills: 'id, order_id',
      commands: 'id, order_id',
    })
  }
}