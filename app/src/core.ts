// App-wide singletons: the local database, the sync engine and the active user.
import { softDelete as softDeleteRow, saveRow, saveRows, voidPaidBill, type BatchItem } from './db/repo'
import {
  advanceKdsLineInDb,
  enqueueTestPrintInDb,
  markTicketReadyInDb,
  saveStationSettingsInDb,
} from './features/kds/kds'
import {
  cancelBillInDb,
  payBillInDb,
  sendLinesToKitchenInDb,
  setDiscountInDb,
  voidLineInDb,
  type PaymentEntryInput,
} from './lib/orderCommands'
import {
  recordPurchaseInDb,
  recordStocktakeInDb,
  recordWasteOrAdjustInDb,
  saveExpiryAlertDaysInDb,
  saveSupplierInDb,
  type RecordPurchaseInput,
  type RecordPurchaseResult,
  type RecordStocktakeInput,
  type RecordStocktakeResult,
  type RecordWasteOrAdjustInput,
  type RecordWasteOrAdjustResult,
  type SaveSupplierInput,
} from './lib/stockOps'
import {
  PosDB,
  type CategoryStation,
  type KdsConfig,
  type KdsStation,
  type OutboxOp,
  type Row,
  type Store,
} from './db/schema'
import { createSupabaseRemote } from './db/supabaseRemote'
import { SyncEngine } from './db/syncEngine'
import { clientFor, isConfigured } from './features/auth/clients'
import { previewDbName } from './dev/preview'

// The dev server can open a separate sample database (src/dev/preview.ts); the app always uses "pos"
export const db = new PosDB(previewDbName() ?? 'pos')

// ----- Active user (in memory only: a reload always returns to the lock screen) -----
let activeUserId: string | null = null
let activeStoreId: string | null = null
const listeners = new Set<() => void>()

export const session = {
  get: (): string | null => activeUserId,
  subscribe: (fn: () => void): (() => void) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },
  set(userId: string | null): void {
    activeUserId = userId
    if (!userId) {
      activeStoreId = null
      engine.refreshRealtime()
      for (const fn of listeners) fn()
      return
    }
    for (const fn of listeners) fn()
    engine.kick()
    void Promise.all([db.profiles.get(userId), db.local_users.get(userId)])
      .then(([p, u]) => {
        if (activeUserId !== userId) return
        activeStoreId = p?.store_id ?? u?.store_id ?? null
        engine.refreshRealtime()
      })
      .catch(() => undefined)
  },
}

// ----- Sync -----
const remote = createSupabaseRemote({
  clientFor: (userId) => (isConfigured ? clientFor(userId) : null),
  pullUserId: () => activeUserId,
})

export const engine = new SyncEngine(db, remote, {
  isOnline: () => navigator.onLine,
  canPull: () => activeUserId !== null,
  pullUserId: () => activeUserId,
  storeId: () => activeStoreId,
})

// ----- Writes -----
/** Save a synced row as the active user. UI code writes through this, never to Supabase. */
export async function write(table: string, row: Row, op?: OutboxOp): Promise<void> {
  if (!activeUserId) throw new Error('no active user')
  await saveRow(db, { actorId: activeUserId }, table, row, op)
  engine.kick()
}

/**
 * Save several rows as the active user: all of them or none (one Dexie transaction).
 * Outbox order follows `items`, so list a parent row before the rows that need it.
 */
export async function writeBatch(items: BatchItem[]): Promise<void> {
  if (!activeUserId) throw new Error('no active user')
  await saveRows(db, { actorId: activeUserId }, items)
  engine.kick()
}

/** Client-side role guard before queueing manager-only commands (server enforces via RLS/run_command). */
async function requireManager(action: string): Promise<string> {
  if (!activeUserId) throw new Error('no active user')
  const [p, u] = await Promise.all([db.profiles.get(activeUserId), db.local_users.get(activeUserId)])
  const role = p?.role ?? u?.role
  if (role !== 'owner' && role !== 'cashier') {
    throw new Error(`ผู้ใช้นี้ไม่มีสิทธิ์ทำรายการนี้ (${action})`)
  }
  return activeUserId
}

/** Void a paid bill as the active user: one void_bill command (see lib/voidBill.ts) */
export async function voidBill(orderId: string, reason: string, promptpayRefund: 'promptpay' | 'cash' = 'promptpay'): Promise<void> {
  const actorId = await requireManager('void_bill')
  await voidPaidBill(db, { actorId }, orderId, reason, promptpayRefund)
  engine.kick()
}

export async function payBill(orderId: string, payments: readonly PaymentEntryInput[]): Promise<void> {
  const actorId = await requireManager('pay_bill')
  await payBillInDb(db, { actorId }, orderId, payments)
  engine.kick()
}

export async function cancelBill(orderId: string, reason: string): Promise<void> {
  const actorId = await requireManager('cancel_bill')
  await cancelBillInDb(db, { actorId }, orderId, reason)
  engine.kick()
}

export async function voidOrderLine(orderId: string, lineId: string, reason: string): Promise<void> {
  if (!activeUserId) throw new Error('no active user')
  const line = (await db.table('order_lines').get(lineId)) as Row | undefined
  if (line && line.status !== 'new') await requireManager('void_line')
  await voidLineInDb(db, { actorId: activeUserId }, orderId, lineId, reason)
  engine.kick()
}

export async function setOrderDiscount(orderId: string, discountSatang: number, reason: string): Promise<void> {
  const actorId = await requireManager('set_discount')
  await setDiscountInDb(db, { actorId }, orderId, discountSatang, reason)
  engine.kick()
}

export async function sendToKitchen(orderId: string): Promise<number> {
  if (!activeUserId) throw new Error('no active user')
  const count = await sendLinesToKitchenInDb(db, { actorId: activeUserId }, orderId)
  if (count > 0) engine.kick()
  return count
}

async function requireOwner(action: string): Promise<string> {
  if (!activeUserId) throw new Error('no active user')
  const [p, u] = await Promise.all([db.profiles.get(activeUserId), db.local_users.get(activeUserId)])
  const role = p?.role ?? u?.role
  if (role !== 'owner') {
    throw new Error(`เฉพาะเจ้าของร้านเท่านั้น (${action})`)
  }
  return activeUserId
}

export async function advanceKdsLine(lineId: string): Promise<'preparing' | 'ready' | null> {
  if (!activeUserId) throw new Error('no active user')
  const next = await advanceKdsLineInDb(db, { actorId: activeUserId }, lineId)
  if (next) engine.kick()
  return next
}

export async function markTicketReady(orderId: string, station: KdsStation): Promise<number> {
  if (!activeUserId) throw new Error('no active user')
  const count = await markTicketReadyInDb(db, { actorId: activeUserId }, orderId, station)
  if (count > 0) engine.kick()
  return count
}

export async function saveStationSettings(input: {
  store: Store
  categories: readonly Row[]
  nextConfig: KdsConfig
  categoryStations: ReadonlyMap<string, CategoryStation>
}): Promise<void> {
  const actorId = await requireOwner('save_station_settings')
  await saveStationSettingsInDb(db, { actorId }, input)
  engine.kick()
}

export async function enqueueTestPrint(input: {
  storeId: string
  storeName: string
  station: KdsStation | 'receipt'
  printerHost: string
  printerPort: number
  actorName: string
}): Promise<Row> {
  const actorId = await requireOwner('test_print')
  const job = await enqueueTestPrintInDb(db, { actorId }, input)
  engine.kick()
  return job
}

export async function recordPurchase(input: RecordPurchaseInput): Promise<RecordPurchaseResult> {
  const actorId = await requireManager('record_purchase')
  const res = await recordPurchaseInDb(db, { actorId, ...(activeStoreId ? { storeId: activeStoreId } : {}) }, input)
  engine.kick()
  return res
}

export async function recordStocktake(input: RecordStocktakeInput): Promise<RecordStocktakeResult> {
  const actorId = await requireManager('record_stocktake')
  const res = await recordStocktakeInDb(db, { actorId, ...(activeStoreId ? { storeId: activeStoreId } : {}) }, input)
  engine.kick()
  return res
}

export async function recordWasteOrAdjust(input: RecordWasteOrAdjustInput): Promise<RecordWasteOrAdjustResult> {
  const actorId = await requireManager(input.type === 'waste' ? 'record_waste' : 'record_adjust')
  const res = await recordWasteOrAdjustInDb(db, { actorId, ...(activeStoreId ? { storeId: activeStoreId } : {}) }, input)
  engine.kick()
  return res
}

export async function saveExpiryAlertDays(days: number): Promise<Store> {
  const actorId = await requireOwner('save_expiry_alert_days')
  const store = await saveExpiryAlertDaysInDb(db, { actorId, ...(activeStoreId ? { storeId: activeStoreId } : {}) }, days)
  engine.kick()
  return store
}

export async function saveSupplier(input: SaveSupplierInput): Promise<Row> {
  const actorId = await requireOwner('save_supplier')
  const row = await saveSupplierInDb(db, { actorId, ...(activeStoreId ? { storeId: activeStoreId } : {}) }, input)
  engine.kick()
  return row
}

export async function softDelete(table: string, row: Row): Promise<void> {
  if (!activeUserId) throw new Error('no active user')
  await softDeleteRow(db, { actorId: activeUserId }, table, row)
  engine.kick()
}
