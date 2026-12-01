// App-wide singletons: the local database, the sync engine and the active user.
import { softDelete as softDeleteRow, saveRow, saveRows, voidPaidBill, type BatchItem } from './db/repo'
import { PosDB, type OutboxOp, type Row } from './db/schema'
import { createSupabaseRemote } from './db/supabaseRemote'
import { SyncEngine } from './db/syncEngine'
import { clientFor, isConfigured } from './features/auth/clients'
import { previewDbName } from './dev/preview'

// The dev server can open a separate sample database (src/dev/preview.ts); the app always uses "pos"
export const db = new PosDB(previewDbName() ?? 'pos')

// ----- Active user (in memory only: a reload always returns to the lock screen) -----
let activeUserId: string | null = null
const listeners = new Set<() => void>()

export const session = {
  get: (): string | null => activeUserId,
  subscribe: (fn: () => void): (() => void) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },
  set(userId: string | null): void {
    activeUserId = userId
    for (const fn of listeners) fn()
    if (userId) engine.kick()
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

/** Void a paid bill as the active user: one void_bill command (see lib/voidBill.ts) */
export async function voidBill(orderId: string, reason: string, promptpayRefund: 'promptpay' | 'cash' = 'promptpay'): Promise<void> {
  if (!activeUserId) throw new Error('no active user')
  await voidPaidBill(db, { actorId: activeUserId }, orderId, reason, promptpayRefund)
  engine.kick()
}

export async function softDelete(table: string, row: Row): Promise<void> {
  if (!activeUserId) throw new Error('no active user')
  await softDeleteRow(db, { actorId: activeUserId }, table, row)
  engine.kick()
}
