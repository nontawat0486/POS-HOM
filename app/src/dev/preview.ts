// Dev server only: sample data for checking the review screens before real users exist.
// Open http://localhost:5173/?db=pos-preview and unlock with PIN 1234
// (owner สมชาย, cashier น้อย, server สมศรี). Add &reset=1 to start over.
// The data lives in its own IndexedDB database ("pos-preview"), never in "pos". These sample
// users have no Supabase session, so nothing reaches the server; the status bar shows
// "ต้องเข้าสู่ระบบใหม่" for them, which is expected here.
import Dexie from 'dexie'
import type { PosDB, Row, SyncConflict } from '../db/schema'
import { hashPin } from '../lib/pinHash'

const PREFIX = 'pos-preview'

/** The preview database name from the URL, or null for the normal app */
export function previewDbName(): string | null {
  if (!import.meta.env.DEV || typeof location === 'undefined') return null
  const name = new URLSearchParams(location.search).get('db')
  return name && name.startsWith(PREFIX) ? name : null
}

export async function resetPreviewIfAsked(name: string): Promise<void> {
  if (new URLSearchParams(location.search).get('reset') === '1') await Dexie.delete(name)
}

const S = 'preview-store'
const U = { owner: 'preview-owner', cashier: 'preview-cashier', server: 'preview-server' }
const D = { a: 'preview-dev-a', b: 'preview-dev-b' }
const min = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

export async function seedPreview(db: PosDB): Promise<void> {
  if (await db.meta.get('preview_seeded')) return
  const pin = await hashPin('1234')
  const now = min(0)

  await db.transaction('rw', db.tables, async () => {
    await db.stores.put({ id: S, name: 'ร้านตัวอย่าง (preview)', promptpay_id: null, promptpay_kind: null, vat_registered: false, created_at: now })
    const people: [string, string, 'owner' | 'cashier' | 'server'][] = [
      [U.owner, 'สมชาย', 'owner'],
      [U.cashier, 'น้อย', 'cashier'],
      [U.server, 'สมศรี', 'server'],
    ]
    for (const [id, name, role] of people) {
      await db.local_users.put({ user_id: id, store_id: S, display_name: name, role, pin_salt: pin.salt, pin_hash: pin.hash })
      await db.profiles.put({ user_id: id, store_id: S, display_name: name, role, active: true, created_at: now, updated_at: now })
    }
    await db.devices.bulkPut([
      { id: D.a, store_id: S, code: 'A', name: 'แคชเชียร์', created_at: now, updated_at: now, deleted_at: null },
      { id: D.b, store_id: S, code: 'B', name: 'เสิร์ฟ', created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.meta.put({ key: 'device', value: { id: D.a, code: 'A', name: 'แคชเชียร์' } })
    await db.table('dining_tables').bulkPut([
      { id: 'preview-t5', store_id: S, name: '5', sort_order: 5 },
      { id: 'preview-t2', store_id: S, name: '2', sort_order: 2 },
    ])
    await db.table('menu_items').bulkPut([
      { id: 'preview-m1', store_id: S, name: 'ข้าวผัดกุ้ง' },
      { id: 'preview-m2', store_id: S, name: 'ลาเต้เย็น' },
    ])

    const orders: Row[] = [
      { id: 'preview-o1', store_id: S, bill_no: 'A-261129-0042', channel: 'dine_in', table_id: 'preview-t5', status: 'open', discount_total: 50, total: 400, updated_at: min(55), synced_at: min(55), updated_device_id: D.b, updated_by: U.server, changed_cols: ['discount_total'] },
      { id: 'preview-o2', store_id: S, bill_no: 'B-261129-0017', channel: 'takeaway', status: 'paid', discount_total: 0, total: 185, updated_at: min(150), synced_at: min(150) },
      { id: 'preview-o3', store_id: S, bill_no: 'A-261128-0007', channel: 'dine_in', table_id: 'preview-t5', status: 'paid', discount_total: 0, total: 120, updated_at: min(1500), synced_at: min(1500) },
      { id: 'preview-o4', store_id: S, bill_no: 'A-261129-0045', channel: 'dine_in', table_id: 'preview-t2', status: 'open', discount_total: 20, total: 180, updated_at: min(30), synced_at: min(30), updated_device_id: D.a, updated_by: U.cashier, changed_cols: ['discount_total'] },
    ]
    await db.table('orders').bulkPut(orders)
    await db.table('order_lines').bulkPut([
      { id: 'preview-l1', store_id: S, order_id: 'preview-o1', menu_item_id: 'preview-m1', qty: 2, unit_price: 200, status: 'new', updated_at: min(55), synced_at: min(55) },
      { id: 'preview-l2', store_id: S, order_id: 'preview-o1', menu_item_id: 'preview-m2', qty: 1, unit_price: 50, status: 'sent', updated_at: min(60), synced_at: min(60) },
      { id: 'preview-l3', store_id: S, order_id: 'preview-o2', menu_item_id: 'preview-m2', qty: 1, unit_price: 185, status: 'served', sweetness: 'หวานน้อย', updated_at: min(160), synced_at: min(160) },
      { id: 'preview-l4', store_id: S, order_id: 'preview-o4', menu_item_id: 'preview-m1', qty: 1, unit_price: 200, status: 'new', updated_at: min(32), synced_at: min(32) },
    ])

    const c = (over: Partial<SyncConflict> & Pick<SyncConflict, 'id' | 'row_id' | 'order_id' | 'column_name'>): SyncConflict => ({
      store_id: S,
      table_name: 'orders',
      winner_value: null,
      loser_value: null,
      winner_updated_at: min(55),
      loser_updated_at: min(58),
      winner_by: U.server,
      loser_by: U.cashier,
      winner_device_id: D.b,
      loser_device_id: D.a,
      winner_clock_skew_ms: 2_000,
      loser_clock_skew_ms: -1_000,
      detected_at: min(53),
      status: 'open',
      reviewed_by: null,
      reviewed_at: null,
      ...over,
    })
    await db.sync_conflicts.bulkPut([
      // Card 3: an open bill with a refused change: "ใช้ค่านี้แทน" is off until that is handled
      c({ id: 'preview-c6', row_id: 'preview-o4', order_id: 'preview-o4', column_name: 'discount_total', winner_value: 20, loser_value: 0, winner_updated_at: min(30), loser_updated_at: min(32), winner_by: U.cashier, loser_by: U.server, winner_device_id: D.a, loser_device_id: D.b, detected_at: min(28) }),
      // Card 1: an open bill, two fields; "ใช้ค่านี้แทน" works
      c({ id: 'preview-c1', row_id: 'preview-o1', order_id: 'preview-o1', column_name: 'discount_total', winner_value: 50, loser_value: 0 }),
      c({ id: 'preview-c2', table_name: 'order_lines', row_id: 'preview-l1', order_id: 'preview-o1', column_name: 'qty', winner_value: 2, loser_value: 3 }),
      // Card 2: a paid bill and a clock 8 minutes fast on tablet B: buttons off, clock warning
      c({ id: 'preview-c3', row_id: 'preview-o2', order_id: 'preview-o2', column_name: 'status', winner_value: 'paid', loser_value: 'cancelled', winner_updated_at: min(145), loser_updated_at: min(148), winner_by: U.cashier, loser_by: U.server, winner_device_id: D.a, loser_device_id: D.b, winner_clock_skew_ms: 0, loser_clock_skew_ms: 8 * 60_000, detected_at: min(140) }),
      c({ id: 'preview-c4', table_name: 'order_lines', row_id: 'preview-l3', order_id: 'preview-o2', column_name: 'sweetness', winner_value: 'หวานน้อย', loser_value: 'ไม่หวาน', winner_updated_at: min(146), loser_updated_at: min(149), winner_by: U.cashier, loser_by: U.server, winner_device_id: D.a, loser_device_id: D.b, loser_clock_skew_ms: 8 * 60_000, detected_at: min(140) }),
      // Already reviewed yesterday: shows under "ตรวจแล้ว"
      c({ id: 'preview-c5', row_id: 'preview-o3', order_id: 'preview-o3', column_name: 'customer_name', winner_value: 'คุณเอ', loser_value: null, status: 'reviewed', reviewed_by: U.owner, reviewed_at: min(1400), detected_at: min(1450) }),
    ])

    // "ส่งไม่ผ่าน": a refused discount on bill A-261129-0045 with three changes held behind it
    // (one by the owner, shown as "(คุณ)" when สมชาย is using the tablet), and a refused payment
    const entry = { tries: 0, next_try_at: 0, status: 'failed' as const, created_at: min(26) }
    const held = 'พักไว้ก่อน รอรายการด้านบนที่ส่งไม่ผ่าน'
    const r1 = await db.outbox.add({ ...entry, table: 'orders', key: 'preview-o4', op: 'upsert', row: { ...(orders[3] as Row), discount_total: 0, updated_device_id: D.b, updated_by: U.server }, actor_id: U.server, last_error: '42501: only owner/cashier can change a discount' })
    await db.outbox.add({ ...entry, created_at: min(25), table: 'order_lines', key: 'preview-l4', op: 'upsert', row: { id: 'preview-l4', order_id: 'preview-o4', qty: 1 }, actor_id: U.server, blocked_by: r1, last_error: held })
    await db.outbox.add({ ...entry, created_at: min(25), table: 'audit_log', key: 'preview-a1', op: 'insert', row: { id: 'preview-a1', ref_table: 'orders', ref_id: 'preview-o4' }, actor_id: U.server, blocked_by: r1, last_error: held })
    await db.outbox.add({ ...entry, created_at: min(5), table: 'orders', key: 'preview-o4', op: 'upsert', row: { ...(orders[3] as Row), discount_total: 10, changed_cols: ['discount_total'] }, actor_id: U.owner, blocked_by: r1, last_error: held })
    await db.outbox.add({ ...entry, created_at: min(150), table: 'payments', key: 'preview-p1', op: 'insert', row: { id: 'preview-p1', order_id: 'preview-o2', amount: 185, method: 'cash' }, actor_id: U.cashier, last_error: 'P0001: order is not open' })

    await db.meta.put({ key: 'preview_seeded', value: true })
  })
}
