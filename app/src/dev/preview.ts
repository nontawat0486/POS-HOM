// Dev server only: sample data for checking the review screens before real users exist.
// Open http://localhost:5173/?db=pos-preview and unlock with PIN 1234
// (owner สมชาย, cashier น้อย, server สมศรี). Add &reset=1 to start over.
// The data lives in its own IndexedDB database ("pos-preview"), never in "pos". These sample
// users have no Supabase session, so nothing reaches the server; the status bar shows
// "ต้องเข้าสู่ระบบใหม่" for them, which is expected here.
import Dexie from 'dexie'
import { DEFAULT_KDS_CONFIG, type PosDB, type Row, type SyncConflict } from '../db/schema'
import { formatBillNo } from '../lib/billNo'
import { hashPin } from '../lib/pinHash'
import { localTodayIso } from '../lib/stockOps'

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
const dayOffsetIso = (days: number) => localTodayIso(new Date(Date.now() + days * 86_400_000))

export async function seedPreview(db: PosDB): Promise<void> {
  if (await db.meta.get('preview_seeded')) return
  const pin = await hashPin('1234')
  const now = min(0)

  await db.transaction('rw', db.tables, async () => {
    await db.stores.put({
      id: S,
      name: 'หอมพริบพรี',
      promptpay_id: '0812345678',
      promptpay_kind: 'phone',
      vat_registered: false,
      kds_config: DEFAULT_KDS_CONFIG,
      expiry_alert_days: 7,
      created_at: now,
    })
    const people: {
      id: string
      displayName: string
      username: string
      firstName: string
      lastName: string
      role: 'owner' | 'cashier' | 'server'
    }[] = [
      { id: U.owner, displayName: 'สมชาย', username: 'somchai', firstName: 'สมชาย', lastName: 'ใจดี', role: 'owner' },
      { id: U.cashier, displayName: 'น้อย', username: 'noi', firstName: 'น้อย', lastName: 'สุขใจ', role: 'cashier' },
      { id: U.server, displayName: 'สมศรี', username: 'somsri', firstName: 'สมศรี', lastName: 'มานะ', role: 'server' },
    ]
    for (const p of people) {
      await db.local_users.put({
        user_id: p.id,
        store_id: S,
        display_name: p.displayName,
        role: p.role,
        pin_salt: pin.salt,
        pin_hash: pin.hash,
      })
      await db.profiles.put({
        user_id: p.id,
        store_id: S,
        display_name: p.displayName,
        username: p.username,
        first_name: p.firstName,
        last_name: p.lastName,
        role: p.role,
        active: true,
        created_at: now,
        updated_at: now,
      })
    }
    await db.devices.bulkPut([
      { id: D.a, store_id: S, code: 'A', name: 'แคชเชียร์', created_at: now, updated_at: now, deleted_at: null },
      { id: D.b, store_id: S, code: 'B', name: 'เสิร์ฟ', created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.meta.put({ key: 'device', value: { id: D.a, code: 'A', name: 'แคชเชียร์' } })
    await db.table('dining_tables').bulkPut([
      { id: 'preview-t1', store_id: S, name: 'T1', sort_order: 1, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-t2', store_id: S, name: 'T2', sort_order: 2, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-t3', store_id: S, name: 'T3', sort_order: 3, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-t4', store_id: S, name: 'T4', sort_order: 4, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-t5', store_id: S, name: 'T5', sort_order: 5, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-t6', store_id: S, name: 'T6', sort_order: 6, active: true, created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('categories').bulkPut([
      { id: 'preview-cat1', store_id: S, name: 'กาแฟ', station: 'bar', sort_order: 1, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-cat2', store_id: S, name: 'อาหารจานเดียว', station: 'kitchen', sort_order: 2, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-cat3', store_id: S, name: 'เบเกอรี่', station: 'bar', sort_order: 3, active: true, created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('suppliers').bulkPut([
      { id: 'preview-sup1', store_id: S, name: 'แม็คโคร สาขาเพชรบุรี', phone: '032-401-234', created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-sup2', store_id: S, name: 'ร้านกาแฟคั่วสด เพชรบุรี', phone: '081-987-6543', created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('stock_items').bulkPut([
      { id: 'preview-s1', store_id: S, name: 'เมล็ดกาแฟคั่วกลาง', unit: 'g', barcode: '8851234000203', reorder_point: 500, avg_cost: 0.8, track_expiry: false, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-s2', store_id: S, name: 'นมสดพาสเจอร์ไรส์', unit: 'ml', barcode: '8851234000104', reorder_point: 2000, avg_cost: 0.06, track_expiry: true, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-s3', store_id: S, name: 'นมโอ๊ต', unit: 'ml', barcode: null, reorder_point: 1000, avg_cost: 0.1, track_expiry: false, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-s4', store_id: S, name: 'น้ำแข็ง', unit: 'g', barcode: null, reorder_point: 3000, avg_cost: 0.01, track_expiry: false, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-s5', store_id: S, name: 'ข้าวสวย', unit: 'g', barcode: null, reorder_point: 3000, avg_cost: 0.03, track_expiry: false, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-s6', store_id: S, name: 'กุ้งสด', unit: 'g', barcode: null, reorder_point: 1000, avg_cost: 0.3, track_expiry: true, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-s7', store_id: S, name: 'ชีสเค้ก (ชิ้น)', unit: 'ชิ้น', barcode: '8851234000302', reorder_point: 4, avg_cost: 35, track_expiry: true, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-s8', store_id: S, name: 'ผงมัทฉะ', unit: 'g', barcode: null, reorder_point: 300, avg_cost: 2.5, track_expiry: false, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-s9', store_id: S, name: 'น้ำดื่มหอมพริบพรี 600 มล.', unit: 'ขวด', barcode: '8851234000012', reorder_point: 12, avg_cost: 6, track_expiry: false, active: true, created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('menu_items').bulkPut([
      { id: 'preview-m1', store_id: S, category_id: 'preview-cat2', name: 'ข้าวผัดกุ้ง', kind: 'made', retail_stock_item_id: null, base_price: 65, active: true, sort_order: 1, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-m2', store_id: S, category_id: 'preview-cat1', name: 'ลาเต้เย็น', kind: 'made', retail_stock_item_id: null, base_price: 55, active: true, sort_order: 2, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-m3', store_id: S, category_id: 'preview-cat1', name: 'อเมริกาโน่', kind: 'made', retail_stock_item_id: null, base_price: 50, active: true, sort_order: 3, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-m4', store_id: S, category_id: 'preview-cat3', name: 'ชีสเค้ก', kind: 'retail', retail_stock_item_id: 'preview-s7', base_price: 85, active: true, sort_order: 4, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-m5', store_id: S, category_id: 'preview-cat2', name: 'กะเพราหมูสับ', kind: 'made', retail_stock_item_id: null, base_price: 60, active: true, sort_order: 5, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-m6', store_id: S, category_id: 'preview-cat1', name: 'มัทฉะลาเต้', kind: 'made', retail_stock_item_id: null, base_price: 70, active: false, sort_order: 6, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-m7', store_id: S, category_id: 'preview-cat1', name: 'น้ำดื่มหอมพริบพรี 600 มล.', kind: 'retail', retail_stock_item_id: 'preview-s9', base_price: 15, active: true, sort_order: 7, created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('item_variants').bulkPut([
      { id: 'preview-v1', store_id: S, menu_item_id: 'preview-m2', name: 'ปกติ', price_delta: 0, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-v2', store_id: S, menu_item_id: 'preview-m2', name: 'แก้วใหญ่', price_delta: 10, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-v3', store_id: S, menu_item_id: 'preview-m3', name: 'ร้อน', price_delta: 0, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-v4', store_id: S, menu_item_id: 'preview-m3', name: 'เย็น', price_delta: 5, active: true, created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('modifier_groups').bulkPut([
      { id: 'preview-g1', store_id: S, name: 'ชนิดนม', min_select: 0, max_select: 1, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-g2', store_id: S, name: 'ท็อปปิ้ง', min_select: 0, max_select: 3, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-g3', store_id: S, name: 'ความหวาน', min_select: 1, max_select: 1, created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('modifiers').bulkPut([
      { id: 'preview-mod1', store_id: S, group_id: 'preview-g1', name: 'นมโอ๊ต', price_delta: 10, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-mod2', store_id: S, group_id: 'preview-g2', name: 'เพิ่มช็อตกาแฟ', price_delta: 15, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-mod3', store_id: S, group_id: 'preview-g3', name: 'หวานปกติ', price_delta: 0, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-mod4', store_id: S, group_id: 'preview-g3', name: 'หวานน้อย', price_delta: 0, active: true, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-mod5', store_id: S, group_id: 'preview-g3', name: 'ไม่หวาน', price_delta: 0, active: true, created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('modifier_effects').bulkPut([
      { id: 'preview-ef1', store_id: S, modifier_id: 'preview-mod1', stock_item_id: 'preview-s2', qty: -150, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-ef2', store_id: S, modifier_id: 'preview-mod1', stock_item_id: 'preview-s3', qty: 150, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-ef3', store_id: S, modifier_id: 'preview-mod2', stock_item_id: 'preview-s1', qty: 9, created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('item_modifier_groups').bulkPut([
      { store_id: S, menu_item_id: 'preview-m2', group_id: 'preview-g1', created_at: now, updated_at: now, deleted_at: null },
      { store_id: S, menu_item_id: 'preview-m2', group_id: 'preview-g2', created_at: now, updated_at: now, deleted_at: null },
      { store_id: S, menu_item_id: 'preview-m2', group_id: 'preview-g3', created_at: now, updated_at: now, deleted_at: null },
      { store_id: S, menu_item_id: 'preview-m3', group_id: 'preview-g2', created_at: now, updated_at: now, deleted_at: null },
      { store_id: S, menu_item_id: 'preview-m3', group_id: 'preview-g3', created_at: now, updated_at: now, deleted_at: null },
    ])
    await db.table('recipes').bulkPut([
      { id: 'preview-r1', store_id: S, menu_item_id: 'preview-m1', variant_id: null, stock_item_id: 'preview-s5', qty: 200, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r2', store_id: S, menu_item_id: 'preview-m1', variant_id: null, stock_item_id: 'preview-s6', qty: 80, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r3', store_id: S, menu_item_id: 'preview-m2', variant_id: null, stock_item_id: 'preview-s1', qty: 18, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r4', store_id: S, menu_item_id: 'preview-m2', variant_id: null, stock_item_id: 'preview-s2', qty: 150, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r5', store_id: S, menu_item_id: 'preview-m2', variant_id: null, stock_item_id: 'preview-s4', qty: 100, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r6', store_id: S, menu_item_id: 'preview-m2', variant_id: 'preview-v2', stock_item_id: 'preview-s1', qty: 9, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r7', store_id: S, menu_item_id: 'preview-m2', variant_id: 'preview-v2', stock_item_id: 'preview-s2', qty: 50, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r8', store_id: S, menu_item_id: 'preview-m3', variant_id: null, stock_item_id: 'preview-s1', qty: 18, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r9', store_id: S, menu_item_id: 'preview-m3', variant_id: 'preview-v4', stock_item_id: 'preview-s4', qty: 100, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r10', store_id: S, menu_item_id: 'preview-m6', variant_id: null, stock_item_id: 'preview-s8', qty: 20, created_at: now, updated_at: now, deleted_at: null },
      { id: 'preview-r11', store_id: S, menu_item_id: 'preview-m6', variant_id: null, stock_item_id: 'preview-s2', qty: 150, created_at: now, updated_at: now, deleted_at: null },
    ])

    await db.table('cash_shifts').bulkPut([
      {
        id: 'preview-shift0',
        store_id: S,
        opened_by: U.owner,
        opened_at: min(360),
        opening_cash: 2000,
        closed_by: U.owner,
        closed_at: min(305),
        counted_cash: 2200,
        created_at: min(360),
        updated_at: min(305),
        deleted_at: null,
      },
      {
        id: 'preview-shift1',
        store_id: S,
        opened_by: U.cashier,
        opened_at: min(300),
        opening_cash: 2000,
        closed_by: null,
        closed_at: null,
        counted_cash: null,
        created_at: min(300),
        updated_at: min(300),
        deleted_at: null,
      },
    ])

    await db.table('stock_movements').bulkPut([
      { id: 'preview-sm-init1', store_id: S, stock_item_id: 'preview-s1', type: 'purchase', qty: 320, unit_cost: 0.8, created_by: U.owner, created_at: min(300) },
      { id: 'preview-sm-init2', store_id: S, stock_item_id: 'preview-s2', type: 'purchase', qty: 1500, unit_cost: 0.06, expires_on: dayOffsetIso(3), created_by: U.owner, created_at: min(300) },
      { id: 'preview-sm-init3', store_id: S, stock_item_id: 'preview-s3', type: 'purchase', qty: 2000, unit_cost: 0.1, created_by: U.owner, created_at: min(300) },
      { id: 'preview-sm-init4', store_id: S, stock_item_id: 'preview-s4', type: 'purchase', qty: 5000, unit_cost: 0.01, created_by: U.owner, created_at: min(300) },
      { id: 'preview-sm-init5', store_id: S, stock_item_id: 'preview-s5', type: 'purchase', qty: 5000, unit_cost: 0.03, created_by: U.owner, created_at: min(300) },
      { id: 'preview-sm-init6', store_id: S, stock_item_id: 'preview-s6', type: 'purchase', qty: 2000, unit_cost: 0.3, expires_on: dayOffsetIso(14), created_by: U.owner, created_at: min(300) },
      { id: 'preview-sm-init7', store_id: S, stock_item_id: 'preview-s7', type: 'purchase', qty: 12, unit_cost: 35, expires_on: dayOffsetIso(2), created_by: U.owner, created_at: min(300) },
      { id: 'preview-sm-init8', store_id: S, stock_item_id: 'preview-s8', type: 'purchase', qty: 500, unit_cost: 2.5, created_by: U.owner, created_at: min(300) },
      { id: 'preview-sm-init9', store_id: S, stock_item_id: 'preview-s9', type: 'purchase', qty: 36, unit_cost: 6, created_by: U.owner, created_at: min(300) },
      { id: 'preview-sm-l6', store_id: S, stock_item_id: 'preview-s7', type: 'sale', qty: -1, unit_cost: 35, ref_table: 'order_lines', ref_id: 'preview-l6', created_by: U.server, created_at: min(20) },
      // Step 7 sample waste & stocktake variance movements (today)
      { id: 'preview-sm-waste1', store_id: S, stock_item_id: 'preview-s2', type: 'waste', qty: -200, unit_cost: 0.06, reason: 'หมดอายุ', created_by: U.cashier, created_at: min(50) },
      { id: 'preview-sm-waste2', store_id: S, stock_item_id: 'preview-s6', type: 'waste', qty: -150, unit_cost: 0.3, reason: 'เสียคุณภาพ', created_by: U.owner, created_at: min(80) },
      { id: 'preview-sm-st1', store_id: S, stock_item_id: 'preview-s1', type: 'stocktake', qty: -25, unit_cost: 0.8, reason: 'นับสต็อกปิดร้าน', created_by: U.cashier, created_at: min(40) },
      { id: 'preview-sm-st2', store_id: S, stock_item_id: 'preview-s9', type: 'stocktake', qty: 2, unit_cost: 6, reason: 'นับสต็อกปิดร้าน', created_by: U.owner, created_at: min(40) },
    ])

    const bNo = (seq: number) => formatBillNo('A', seq)
    const orders: Row[] = [
      { id: 'preview-o1', store_id: S, bill_no: 'A-261129-0042', channel: 'dine_in', table_id: 'preview-t5', status: 'open', discount_total: 50, total: 400, opened_at: min(65), updated_at: min(55), synced_at: min(55), updated_device_id: D.b, updated_by: U.server, changed_cols: ['discount_total'] },
      { id: 'preview-o2', store_id: S, bill_no: 'B-261129-0017', channel: 'takeaway', status: 'paid', discount_total: 0, total: 185, opened_at: min(170), closed_at: min(150), updated_at: min(150), synced_at: min(150) },
      { id: 'preview-o3', store_id: S, bill_no: 'A-261128-0007', channel: 'dine_in', table_id: 'preview-t5', status: 'paid', discount_total: 0, total: 120, opened_at: min(1530), closed_at: min(1500), updated_at: min(1500), synced_at: min(1500) },
      { id: 'preview-o4', store_id: S, bill_no: 'A-261129-0045', channel: 'dine_in', table_id: 'preview-t2', status: 'open', discount_total: 20, total: 180, opened_at: min(40), updated_at: min(30), synced_at: min(30), updated_device_id: D.a, updated_by: U.cashier, changed_cols: ['discount_total'] },
      // Step 4 sample bills (today, inside preview-shift1)
      { id: 'preview-o5', store_id: S, device_id: D.a, bill_no: bNo(1), channel: 'dine_in', table_id: 'preview-t1', status: 'open', discount_total: 15, total: 255, shift_id: 'preview-shift1', opened_by: U.server, opened_at: min(25), updated_at: min(10), synced_at: min(10) },
      { id: 'preview-o6', store_id: S, device_id: D.a, bill_no: bNo(2), channel: 'takeaway', customer_name: 'คุณสมศรี', status: 'open', discount_total: 0, total: 105, shift_id: 'preview-shift1', opened_by: U.server, opened_at: min(12), updated_at: min(12), synced_at: min(12) },
      { id: 'preview-o7', store_id: S, device_id: D.a, bill_no: bNo(3), channel: 'preorder', customer_name: 'คุณมานะ', pickup_at: min(-90), status: 'open', discount_total: 0, total: 170, shift_id: 'preview-shift1', opened_by: U.cashier, opened_at: min(20), updated_at: min(20), synced_at: min(20) },
      { id: 'preview-o8', store_id: S, device_id: D.a, bill_no: bNo(4), channel: 'dine_in', table_id: 'preview-t3', status: 'paid', discount_total: 0, total: 150, shift_id: 'preview-shift1', opened_by: U.cashier, opened_at: min(90), closed_at: min(75), updated_at: min(75), synced_at: min(75) },
      { id: 'preview-o9', store_id: S, device_id: D.a, bill_no: bNo(5), channel: 'takeaway', customer_name: 'คุณวิชัย', status: 'paid', discount_total: 0, total: 120, shift_id: 'preview-shift1', opened_by: U.cashier, opened_at: min(60), closed_at: min(45), updated_at: min(45), synced_at: min(45) },
      // Step 5 sample KDS bills across kitchen & bar (16m, 11m, 3m) + recent done
      { id: 'preview-o10', store_id: S, device_id: D.a, bill_no: bNo(6), channel: 'dine_in', table_id: 'preview-t3', status: 'open', discount_total: 0, total: 190, shift_id: 'preview-shift1', opened_by: U.server, opened_at: min(17), updated_at: min(16), synced_at: min(16) },
      { id: 'preview-o11', store_id: S, device_id: D.a, bill_no: bNo(7), channel: 'takeaway', customer_name: 'คุณพลอย', status: 'open', discount_total: 0, total: 185, shift_id: 'preview-shift1', opened_by: U.server, opened_at: min(12), updated_at: min(11), synced_at: min(11) },
      { id: 'preview-o12', store_id: S, device_id: D.b, bill_no: formatBillNo('B', 1), channel: 'dine_in', table_id: 'preview-t4', status: 'open', discount_total: 0, total: 60, shift_id: 'preview-shift1', opened_by: U.server, opened_at: min(4), updated_at: min(3), synced_at: min(3) },
      { id: 'preview-o13', store_id: S, device_id: D.a, bill_no: bNo(8), channel: 'dine_in', table_id: 'preview-t6', status: 'paid', discount_total: 0, total: 185, shift_id: 'preview-shift1', opened_by: U.cashier, opened_at: min(18), closed_at: min(6), updated_at: min(6), synced_at: min(6) },
      // Step 7 sample paid & voided bills across morning (closed) & afternoon (open) shifts
      { id: 'preview-o14', store_id: S, device_id: D.a, bill_no: bNo(9), channel: 'dine_in', table_id: 'preview-t2', status: 'paid', discount_total: 0, total: 200, shift_id: 'preview-shift0', opened_by: U.owner, opened_at: min(345), closed_at: min(330), updated_at: min(330), synced_at: min(330) },
      { id: 'preview-o15', store_id: S, device_id: D.a, bill_no: bNo(10), channel: 'takeaway', customer_name: 'คุณอร', status: 'paid', discount_total: 20, total: 220, shift_id: 'preview-shift0', opened_by: U.owner, opened_at: min(325), closed_at: min(315), updated_at: min(315), synced_at: min(315) },
      { id: 'preview-o16', store_id: S, device_id: D.a, bill_no: bNo(11), channel: 'takeaway', customer_name: 'คุณบอย', status: 'paid', discount_total: 0, total: 180, shift_id: 'preview-shift1', opened_by: U.cashier, opened_at: min(42), closed_at: min(35), updated_at: min(35), synced_at: min(35) },
      { id: 'preview-o17', store_id: S, device_id: D.a, bill_no: bNo(12), channel: 'takeaway', customer_name: 'คุณเอก', status: 'voided', discount_total: 0, total: 140, shift_id: 'preview-shift1', opened_by: U.owner, opened_at: min(30), closed_at: min(28), updated_at: min(22), synced_at: min(22) },
    ]
    await db.table('orders').bulkPut(orders)
    await db.table('order_lines').bulkPut([
      { id: 'preview-l1', store_id: S, order_id: 'preview-o1', menu_item_id: 'preview-m1', qty: 2, unit_price: 200, status: 'new', updated_at: min(55), synced_at: min(55) },
      { id: 'preview-l2', store_id: S, order_id: 'preview-o1', menu_item_id: 'preview-m2', qty: 1, unit_price: 50, status: 'sent', updated_at: min(60), synced_at: min(60) },
      { id: 'preview-l3', store_id: S, order_id: 'preview-o2', menu_item_id: 'preview-m2', qty: 1, unit_price: 185, status: 'served', sweetness: 'หวานน้อย', updated_at: min(160), synced_at: min(160) },
      { id: 'preview-l4', store_id: S, order_id: 'preview-o4', menu_item_id: 'preview-m1', qty: 1, unit_price: 200, status: 'new', updated_at: min(32), synced_at: min(32) },
      // T1 open bill lines across statuses
      { id: 'preview-l5', store_id: S, order_id: 'preview-o5', menu_item_id: 'preview-m2', variant_id: 'preview-v1', qty: 1, unit_price: 65, status: 'new', created_at: min(10), updated_at: min(10), synced_at: min(10) },
      { id: 'preview-l6', store_id: S, order_id: 'preview-o5', menu_item_id: 'preview-m4', qty: 1, unit_price: 85, status: 'sent', sent_at: min(20), created_at: min(20), updated_at: min(20), synced_at: min(20) },
      { id: 'preview-l7', store_id: S, order_id: 'preview-o5', menu_item_id: 'preview-m1', qty: 1, unit_price: 65, note: 'ไม่ใส่ผักชี', status: 'preparing', sent_at: min(23), created_at: min(23), updated_at: min(18), synced_at: min(18) },
      { id: 'preview-l8', store_id: S, order_id: 'preview-o5', menu_item_id: 'preview-m3', variant_id: 'preview-v4', qty: 1, unit_price: 55, sweetness: 'หวานปกติ', status: 'ready', sent_at: min(24), created_at: min(24), updated_at: min(12), synced_at: min(12) },
      // Takeaway & Preorder open lines
      { id: 'preview-l9', store_id: S, order_id: 'preview-o6', menu_item_id: 'preview-m2', variant_id: 'preview-v1', qty: 1, unit_price: 55, sweetness: 'หวานปกติ', status: 'sent', sent_at: min(11), created_at: min(12), updated_at: min(11), synced_at: min(11) },
      { id: 'preview-l10', store_id: S, order_id: 'preview-o6', menu_item_id: 'preview-m3', variant_id: 'preview-v3', qty: 1, unit_price: 50, status: 'new', created_at: min(10), updated_at: min(10), synced_at: min(10) },
      { id: 'preview-l11', store_id: S, order_id: 'preview-o7', menu_item_id: 'preview-m4', qty: 2, unit_price: 85, status: 'new', created_at: min(20), updated_at: min(20), synced_at: min(20) },
      // Today paid bills lines
      { id: 'preview-l12', store_id: S, order_id: 'preview-o8', menu_item_id: 'preview-m1', qty: 1, unit_price: 65, status: 'served', sent_at: min(88), created_at: min(90), updated_at: min(76), synced_at: min(76) },
      { id: 'preview-l13', store_id: S, order_id: 'preview-o8', menu_item_id: 'preview-m4', qty: 1, unit_price: 85, status: 'served', sent_at: min(88), created_at: min(90), updated_at: min(76), synced_at: min(76) },
      { id: 'preview-l14', store_id: S, order_id: 'preview-o9', menu_item_id: 'preview-m2', variant_id: 'preview-v2', qty: 1, unit_price: 65, sweetness: 'หวานน้อย', status: 'served', sent_at: min(58), created_at: min(60), updated_at: min(46), synced_at: min(46) },
      { id: 'preview-l15', store_id: S, order_id: 'preview-o9', menu_item_id: 'preview-m2', variant_id: 'preview-v1', qty: 1, unit_price: 55, sweetness: 'หวานปกติ', status: 'served', sent_at: min(58), created_at: min(60), updated_at: min(46), synced_at: min(46) },
      // Step 5 KDS active lines (16m kitchen urgent, 11m bar warn, 3m kitchen normal) + recent done (<30m)
      { id: 'preview-l16', store_id: S, order_id: 'preview-o10', menu_item_id: 'preview-m1', qty: 2, unit_price: 65, spice: 'เผ็ดน้อย', note: 'ไข่ดาว', status: 'preparing', sent_at: min(16), created_at: min(17), updated_at: min(13), synced_at: min(13) },
      { id: 'preview-l17', store_id: S, order_id: 'preview-o10', menu_item_id: 'preview-m5', qty: 1, unit_price: 60, note: 'ไม่ใส่ถั่วฝักยาว', status: 'sent', sent_at: min(16), created_at: min(17), updated_at: min(16), synced_at: min(16) },
      { id: 'preview-l18', store_id: S, order_id: 'preview-o11', menu_item_id: 'preview-m2', variant_id: 'preview-v2', qty: 1, unit_price: 75, sweetness: 'หวานน้อย', status: 'preparing', sent_at: min(11), created_at: min(12), updated_at: min(9), synced_at: min(9) },
      { id: 'preview-l19', store_id: S, order_id: 'preview-o11', menu_item_id: 'preview-m3', variant_id: 'preview-v4', qty: 2, unit_price: 55, sweetness: 'ไม่หวาน', status: 'sent', sent_at: min(11), created_at: min(12), updated_at: min(11), synced_at: min(11) },
      { id: 'preview-l20', store_id: S, order_id: 'preview-o12', menu_item_id: 'preview-m5', qty: 1, unit_price: 60, spice: 'เผ็ดกลาง', status: 'sent', sent_at: min(3), created_at: min(4), updated_at: min(3), synced_at: min(3) },
      { id: 'preview-l21', store_id: S, order_id: 'preview-o13', menu_item_id: 'preview-m1', qty: 2, unit_price: 65, status: 'served', sent_at: min(15), created_at: min(18), updated_at: min(7), synced_at: min(7) },
      { id: 'preview-l22', store_id: S, order_id: 'preview-o13', menu_item_id: 'preview-m2', variant_id: 'preview-v1', qty: 1, unit_price: 55, sweetness: 'หวานน้อย', status: 'served', sent_at: min(14), created_at: min(18), updated_at: min(8), synced_at: min(8) },
      // Step 7 paid bills lines for menu profit rankings
      { id: 'preview-l23', store_id: S, order_id: 'preview-o14', menu_item_id: 'preview-m5', qty: 2, unit_price: 60, status: 'served', sent_at: min(340), created_at: min(345), updated_at: min(332), synced_at: min(332) },
      { id: 'preview-l24', store_id: S, order_id: 'preview-o14', menu_item_id: 'preview-m3', variant_id: 'preview-v3', qty: 1, unit_price: 50, status: 'served', sent_at: min(340), created_at: min(345), updated_at: min(332), synced_at: min(332) },
      { id: 'preview-l25', store_id: S, order_id: 'preview-o14', menu_item_id: 'preview-m7', qty: 2, unit_price: 15, status: 'served', sent_at: min(340), created_at: min(345), updated_at: min(332), synced_at: min(332) },
      { id: 'preview-l26', store_id: S, order_id: 'preview-o15', menu_item_id: 'preview-m4', qty: 2, unit_price: 85, status: 'served', sent_at: min(322), created_at: min(325), updated_at: min(316), synced_at: min(316) },
      { id: 'preview-l27', store_id: S, order_id: 'preview-o15', menu_item_id: 'preview-m3', variant_id: 'preview-v4', qty: 1, unit_price: 55, status: 'served', sent_at: min(322), created_at: min(325), updated_at: min(316), synced_at: min(316) },
      { id: 'preview-l28', store_id: S, order_id: 'preview-o15', menu_item_id: 'preview-m7', qty: 1, unit_price: 15, status: 'served', sent_at: min(322), created_at: min(325), updated_at: min(316), synced_at: min(316) },
      { id: 'preview-l29', store_id: S, order_id: 'preview-o16', menu_item_id: 'preview-m1', qty: 2, unit_price: 65, status: 'served', sent_at: min(40), created_at: min(42), updated_at: min(36), synced_at: min(36) },
      { id: 'preview-l30', store_id: S, order_id: 'preview-o16', menu_item_id: 'preview-m3', variant_id: 'preview-v3', qty: 1, unit_price: 50, status: 'served', sent_at: min(40), created_at: min(42), updated_at: min(36), synced_at: min(36) },
    ])
    await db.table('order_line_modifiers').bulkPut([
      { id: 'preview-olm1', store_id: S, order_line_id: 'preview-l5', modifier_id: 'preview-mod1', price_delta: 10, created_at: min(10), updated_at: min(10), deleted_at: null },
      { id: 'preview-olm2', store_id: S, order_line_id: 'preview-l5', modifier_id: 'preview-mod4', price_delta: 0, created_at: min(10), updated_at: min(10), deleted_at: null },
      { id: 'preview-olm3', store_id: S, order_line_id: 'preview-l18', modifier_id: 'preview-mod1', price_delta: 10, created_at: min(12), updated_at: min(12), deleted_at: null },
    ])
    await db.table('payments').bulkPut([
      { id: 'preview-pay-o8', store_id: S, order_id: 'preview-o8', method: 'cash', amount: 150, tendered: 200, kind: 'payment', confirmed_by: U.cashier, created_at: min(75), synced_at: min(75) },
      { id: 'preview-pay-o9', store_id: S, order_id: 'preview-o9', method: 'promptpay', amount: 120, promptpay_ref: 'PP1204', kind: 'payment', confirmed_by: U.cashier, created_at: min(45), synced_at: min(45) },
      { id: 'preview-pay-o13', store_id: S, order_id: 'preview-o13', method: 'cash', amount: 185, tendered: 200, kind: 'payment', confirmed_by: U.cashier, created_at: min(6), synced_at: min(6) },
      { id: 'preview-pay-o14', store_id: S, order_id: 'preview-o14', method: 'cash', amount: 200, tendered: 200, kind: 'payment', confirmed_by: U.owner, created_at: min(330), synced_at: min(330) },
      { id: 'preview-pay-o15', store_id: S, order_id: 'preview-o15', method: 'promptpay', amount: 220, promptpay_ref: 'PP-8841', kind: 'payment', confirmed_by: U.owner, created_at: min(315), synced_at: min(315) },
      { id: 'preview-pay-o16', store_id: S, order_id: 'preview-o16', method: 'promptpay', amount: 180, promptpay_ref: 'PP-3190', kind: 'payment', confirmed_by: U.cashier, created_at: min(35), synced_at: min(35) },
      { id: 'preview-pay-o17', store_id: S, order_id: 'preview-o17', method: 'promptpay', amount: 140, promptpay_ref: 'PP-5527', kind: 'payment', confirmed_by: U.owner, created_at: min(28), synced_at: min(28) },
      { id: 'preview-pay-o17-ref', store_id: S, order_id: 'preview-o17', method: 'promptpay', amount: -140, promptpay_ref: 'PP-5527', kind: 'refund', confirmed_by: U.owner, created_at: min(22), synced_at: min(22) },
    ])

    await db.table('audit_log').bulkPut([
      { id: 'preview-aud1', store_id: S, actor_id: U.owner, action: 'void_bill', ref_table: 'orders', ref_id: 'preview-o17', amount: 140, reason: 'ลูกค้าเปลี่ยนใจหลังโอนเงิน', created_at: min(22), synced_at: min(22) },
      { id: 'preview-aud2', store_id: S, actor_id: U.cashier, action: 'discount', ref_table: 'orders', ref_id: 'preview-o5', amount: 15, reason: 'ส่วนลดลูกค้าประจำ', created_at: min(24), synced_at: min(24) },
      { id: 'preview-aud3', store_id: S, actor_id: U.cashier, action: 'void_line', ref_table: 'order_lines', ref_id: 'preview-l15', amount: 55, reason: 'ลูกค้าขอลดจำนวนก่อนทำ', detail: { order_id: 'preview-o9' }, created_at: min(48), synced_at: min(48) },
      { id: 'preview-aud4', store_id: S, actor_id: U.owner, action: 'void_line', ref_table: 'order_lines', ref_id: 'preview-l12', amount: 65, reason: 'ทำผิดเมนู (บันทึกเป็นของเสีย)', detail: { order_id: 'preview-o8' }, created_at: min(78), synced_at: min(78) },
      { id: 'preview-aud5', store_id: S, actor_id: U.owner, action: 'discount', ref_table: 'orders', ref_id: 'preview-o15', amount: 20, reason: 'โปรโมชันเครื่องดื่มคู่ขนม', created_at: min(315), synced_at: min(315) },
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
