import { describe, expect, it } from 'vitest'
import {
  db as coreDb,
  recordPurchase,
  recordStocktake,
  recordWasteOrAdjust,
  saveExpiryAlertDays,
  saveSupplier,
  session,
} from '../core'
import { pushOutbox } from '../db/outbox'
import type { Row, Store } from '../db/schema'
import { FakeRemote, freshDb } from '../test/fakeRemote'
import {
  computeStockLevels,
  computeWeightedAvgCost,
  recordPurchaseInDb,
  recordStocktakeInDb,
  recordWasteOrAdjustInDb,
  saveExpiryAlertDaysInDb,
  saveSupplierInDb,
  type StockItemLike,
  type StockMovementLike,
} from './stockOps'

const S = '01900000-0000-7000-8000-000000000001'
const OWNER = '01900000-0000-7000-8000-000000000011'
const CASHIER = '01900000-0000-7000-8000-000000000012'
const SERVER = '01900000-0000-7000-8000-000000000013'
const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

async function seedStoreAndStaff(db = freshDb()) {
  const now = '2026-12-04T08:00:00Z'
  const store: Store = {
    id: S,
    name: 'หอมพริบพรี',
    promptpay_id: null,
    promptpay_kind: null,
    vat_registered: false,
    expiry_alert_days: 7,
    created_at: now,
  }
  await db.stores.put(store)
  await db.local_users.bulkPut([
    { user_id: OWNER, store_id: S, display_name: 'สมชาย', role: 'owner', pin_salt: null, pin_hash: null },
    { user_id: CASHIER, store_id: S, display_name: 'น้อย', role: 'cashier', pin_salt: null, pin_hash: null },
    { user_id: SERVER, store_id: S, display_name: 'สมศรี', role: 'server', pin_salt: null, pin_hash: null },
  ])
  await db.table('stock_items').bulkPut([
    {
      id: 'si-bean',
      store_id: S,
      name: 'เมล็ดกาแฟ',
      unit: 'g',
      barcode: null,
      reorder_point: 500,
      avg_cost: 0.8,
      track_expiry: false,
      active: true,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    },
    {
      id: 'si-cake',
      store_id: S,
      name: 'ชีสเค้ก',
      unit: 'ชิ้น',
      barcode: '8850001112223',
      reorder_point: 4,
      avg_cost: 35,
      track_expiry: true,
      active: true,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    },
    {
      id: 'si-milk',
      store_id: S,
      name: 'นมสด',
      unit: 'ml',
      barcode: null,
      reorder_point: 1000,
      avg_cost: 10,
      track_expiry: true,
      active: true,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    },
  ])
  return db
}

describe('computeWeightedAvgCost', () => {
  it('resets avg_cost on zero or negative starting qty and rounds weighted avg to 4 decimals', () => {
    expect(computeWeightedAvgCost(0, 10, 5, 24.5)).toBe(24.5)
    expect(computeWeightedAvgCost(-3, 50, 10, 40)).toBe(40)
    // (5 * 24.5000 + 10 * 30.0000) / 15 = 28.166666... -> 28.1667
    expect(computeWeightedAvgCost(5, 24.5, 10, 30)).toBe(28.1667)
    // Half-up rounding tie at 5th decimal
    expect(computeWeightedAvgCost(1, 1.0, 1, 1.0001)).toBe(1.0001)
    // Zero-cost bonus batch
    expect(computeWeightedAvgCost(15, 28.1667, 5, 0)).toBe(21.125)
    // Large quantities stay exact without float drift
    expect(computeWeightedAvgCost(100_000, 12.3456, 50_000, 15.6789)).toBe(13.4567)
    expect(() => computeWeightedAvgCost(1, 1, 1, -0.01)).toThrow()
  })
})

describe('computeStockLevels', () => {
  it('computes qty from movements, low-stock flags, and FIFO active-batch expiry status', () => {
    const items: StockItemLike[] = [
      { id: 'i-exp', reorder_point: 5, track_expiry: true, active: true, deleted_at: null },
      { id: 'i-soon', reorder_point: 2, track_expiry: true, active: true, deleted_at: null },
      { id: 'i-ok', reorder_point: 0, track_expiry: true, active: true, deleted_at: null },
      { id: 'i-off', reorder_point: 100, track_expiry: true, active: false, deleted_at: null },
      { id: 'i-del', reorder_point: 10, track_expiry: false, active: true, deleted_at: '2026-12-01T00:00:00Z' },
    ]
    const movements: StockMovementLike[] = [
      // i-exp: old batch 10 (expired Dec 1) completely sold out -> new batch Dec 20 active; wait another item tests expired!
      { id: 'm1', stock_item_id: 'i-exp', type: 'purchase', qty: 10, expires_on: '2026-12-01', created_at: '2026-11-25T08:00:00Z' },
      { id: 'm2', stock_item_id: 'i-exp', type: 'sale', qty: -10, created_at: '2026-11-28T10:00:00Z' },
      { id: 'm3', stock_item_id: 'i-exp', type: 'purchase', qty: 5, expires_on: '2026-12-20', created_at: '2026-12-01T08:00:00Z' },
      // i-soon: 10 bought Dec 3, sold 8 -> 2 remaining at reorder_point=2, expires Dec 11 (7 days from Dec 4 -> 'soon')
      { id: 'm4', stock_item_id: 'i-soon', type: 'purchase', qty: 10, expires_on: '2026-12-11', created_at: '2026-12-01T09:00:00Z' },
      { id: 'm5', stock_item_id: 'i-soon', type: 'sale', qty: -8, created_at: '2026-12-02T09:00:00Z' },
      // i-ok: 2 batches where first (Dec 2) still has 1 left -> nearestExpiry = Dec 2 ('expired')!
      { id: 'm6', stock_item_id: 'i-ok', type: 'purchase', qty: 5, expires_on: '2026-12-02', created_at: '2026-11-29T08:00:00Z' },
      { id: 'm7', stock_item_id: 'i-ok', type: 'purchase', qty: 5, expires_on: '2026-12-30', created_at: '2026-12-01T08:00:00Z' },
      { id: 'm8', stock_item_id: 'i-ok', type: 'waste', qty: -4, created_at: '2026-12-02T08:00:00Z' },
      // i-off: inactive -> isLowStock must stay false even though qty 0 <= 100
      { id: 'm9', stock_item_id: 'i-off', type: 'purchase', qty: 2, expires_on: '2026-12-04', created_at: '2026-12-01T08:00:00Z' },
      { id: 'm10', stock_item_id: 'i-off', type: 'sale', qty: -2, created_at: '2026-12-02T08:00:00Z' },
    ]

    const levels = computeStockLevels(items, movements, 7, '2026-12-04')
    expect(levels.map((l) => l.stockItemId)).toEqual(['i-exp', 'i-soon', 'i-ok', 'i-off'])

    expect(levels[0]).toMatchObject({
      qty: 5,
      isLowStock: true,
      nearestExpiry: '2026-12-20',
      expiryStatus: 'ok',
      daysUntilExpiry: 16,
    })
    expect(levels[1]).toMatchObject({
      qty: 2,
      isLowStock: true,
      nearestExpiry: '2026-12-11',
      expiryStatus: 'soon',
      daysUntilExpiry: 7,
    })
    expect(levels[2]).toMatchObject({
      qty: 6,
      isLowStock: false, // reorder_point is 0
      nearestExpiry: '2026-12-02',
      expiryStatus: 'expired',
      daysUntilExpiry: -2,
    })
    expect(levels[3]).toMatchObject({
      qty: 0,
      isLowStock: false, // inactive item
      nearestExpiry: null,
      expiryStatus: null,
    })
  })
})

describe('recordPurchaseInDb', () => {
  it('writes purchase batch atomically, updates local avg_cost without stock_items outbox, and syncs cleanly as cashier', async () => {
    const db = await seedStoreAndStaff()
    await db.table('stock_movements').put({
      id: 'sm-prev',
      store_id: S,
      stock_item_id: 'si-cake',
      type: 'purchase',
      qty: 2,
      unit_cost: 35,
      created_by: OWNER,
      created_at: '2026-12-01T00:00:00Z',
    })
    await db.table('suppliers').put({
      id: 'sup-1',
      store_id: S,
      name: 'เบเกอรี่เฮาส์',
      phone: '0812345678',
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
      deleted_at: null,
    })

    // Server role is rejected
    await expect(
      recordPurchaseInDb(db, { actorId: SERVER }, {
        purchasedOn: '2026-12-04',
        lines: [{ stockItemId: 'si-cake', qty: 4, unitCost: 40 }],
      }),
    ).rejects.toThrow('ไม่มีสิทธิ์')

    // Cashier records purchase with 2 lines (one for si-cake with expiry, one for si-milk starting at 0 qty)
    const res = await recordPurchaseInDb(db, { actorId: CASHIER }, {
      supplierId: 'sup-1',
      purchasedOn: '2026-12-04',
      note: 'ส่งเช้ารอบแรก',
      lines: [
        { stockItemId: 'si-cake', qty: 4, unitCost: 41, expiresOn: '2026-12-10' },
        { stockItemId: 'si-milk', qty: 1000, unitCost: 0.045, expiresOn: '2026-12-09' },
      ],
    })

    expect(res.purchase.id).toMatch(UUID_V7_RE)
    expect(res.lines).toHaveLength(2)
    expect(res.movements).toHaveLength(2)
    expect(res.movements[0]).toMatchObject({
      type: 'purchase',
      qty: 4,
      unit_cost: 41,
      expires_on: '2026-12-10',
      ref_table: 'purchase_lines',
      ref_id: res.lines[0]?.id,
    })

    // Local stock_items.avg_cost updated: si-cake = (2*35 + 4*41)/6 = 39; si-milk = reset from 0 -> 0.045
    const cake = (await db.table('stock_items').get('si-cake')) as Row
    const milk = (await db.table('stock_items').get('si-milk')) as Row
    expect(cake.avg_cost).toBe(39)
    expect(milk.avg_cost).toBe(0.045)

    // Outbox has ONLY purchases -> purchase_lines -> stock_movements in one batch, NEVER stock_items
    const outbox = await db.outbox.toArray()
    expect(outbox.map((e) => e.table)).toEqual([
      'purchases',
      'purchase_lines',
      'purchase_lines',
      'stock_movements',
      'stock_movements',
    ])
    expect(new Set(outbox.map((e) => e.batch)).size).toBe(1)
    expect(outbox.some((e) => e.table === 'stock_items')).toBe(false)

    // Simulate Supabase RLS refusing stock_items writes by cashier -> pushOutbox still succeeds 100%
    const remote = new FakeRemote()
    remote.beforeWrite = (call) =>
      call.actorId === CASHIER && call.table === 'stock_items'
        ? { ok: false, kind: 'rejected', message: '42501: row-level security' }
        : undefined
    expect(await pushOutbox(db, remote)).toEqual({ sent: 5, failed: 0 })
    expect(remote.rows('purchases')).toHaveLength(1)
    expect(remote.rows('purchase_lines')).toHaveLength(2)
    expect(remote.rows('stock_movements')).toHaveLength(2)
  })

  it('validates dates, supplier, qty, and unitCost', async () => {
    const db = await seedStoreAndStaff()
    await expect(
      recordPurchaseInDb(db, { actorId: OWNER }, { purchasedOn: '2026-02-30', lines: [{ stockItemId: 'si-bean', qty: 1, unitCost: 1 }] }),
    ).rejects.toThrow('วันที่ซื้อเข้า')
    await expect(
      recordPurchaseInDb(db, { actorId: OWNER }, { supplierId: 'missing-sup', purchasedOn: '2026-12-04', lines: [{ stockItemId: 'si-bean', qty: 1, unitCost: 1 }] }),
    ).rejects.toThrow('ผู้ขาย')
    await expect(
      recordPurchaseInDb(db, { actorId: OWNER }, { purchasedOn: '2026-12-04', lines: [{ stockItemId: 'si-bean', qty: 0, unitCost: 1 }] }),
    ).rejects.toThrow('มากกว่า 0')
    await expect(
      recordPurchaseInDb(db, { actorId: OWNER }, { purchasedOn: '2026-12-04', lines: [{ stockItemId: 'si-bean', qty: 1, unitCost: -1 }] }),
    ).rejects.toThrow('ไม่ติดลบ')
  })
})

describe('recordStocktakeInDb & recordWasteOrAdjustInDb', () => {
  it('writes stocktake + lines + non-zero movements + audit_log in one batch (skipping 0 diff movement)', async () => {
    const db = await seedStoreAndStaff()
    await db.table('stock_movements').bulkPut([
      { id: 'm-bean', store_id: S, stock_item_id: 'si-bean', type: 'purchase', qty: 1000, created_at: '2026-12-01T00:00:00Z' },
      { id: 'm-cake', store_id: S, stock_item_id: 'si-cake', type: 'purchase', qty: 5, created_at: '2026-12-01T00:00:00Z' },
    ])

    await expect(
      recordStocktakeInDb(db, { actorId: SERVER }, { takenOn: '2026-12-04', lines: [{ stockItemId: 'si-bean', countedQty: 950 }] }),
    ).rejects.toThrow('ไม่มีสิทธิ์')

    const res = await recordStocktakeInDb(db, { actorId: CASHIER }, {
      takenOn: '2026-12-04',
      lines: [
        { stockItemId: 'si-bean', countedQty: 920 }, // diff = -80
        { stockItemId: 'si-cake', countedQty: 5 },  // diff = 0 -> no stock_movement
      ],
    })

    expect(res.lines).toHaveLength(2)
    expect(res.lines[0]).toMatchObject({ stock_item_id: 'si-bean', system_qty: 1000, counted_qty: 920 })
    expect(res.lines[1]).toMatchObject({ stock_item_id: 'si-cake', system_qty: 5, counted_qty: 5 })
    expect(res.movements).toHaveLength(1)
    expect(res.movements[0]).toMatchObject({
      type: 'stocktake',
      stock_item_id: 'si-bean',
      qty: -80,
      ref_table: 'stocktake_lines',
      ref_id: res.lines[0]?.id,
    })
    expect(res.auditLog).toMatchObject({
      action: 'stocktake',
      ref_table: 'stocktakes',
      ref_id: res.stocktake.id,
      actor_id: CASHIER,
    })

    const outbox = await db.outbox.toArray()
    expect(outbox.map((e) => e.table)).toEqual([
      'stocktakes',
      'stocktake_lines',
      'stocktake_lines',
      'stock_movements',
      'audit_log',
    ])
    expect(new Set(outbox.map((e) => e.batch)).size).toBe(1)
  })

  it('records waste (forcing negative qty) and adjust (non-zero signed qty) with required reason & audit_log', async () => {
    const db = await seedStoreAndStaff()

    await expect(
      recordWasteOrAdjustInDb(db, { actorId: SERVER }, { type: 'waste', stockItemId: 'si-cake', qty: 1, reason: 'ตกพื้น' }),
    ).rejects.toThrow('ไม่มีสิทธิ์')
    await expect(
      recordWasteOrAdjustInDb(db, { actorId: CASHIER }, { type: 'waste', stockItemId: 'si-cake', qty: 1, reason: '   ' }),
    ).rejects.toThrow('เหตุผล')
    await expect(
      recordWasteOrAdjustInDb(db, { actorId: CASHIER }, { type: 'adjust', stockItemId: 'si-cake', qty: 0, reason: 'ไม่เปลี่ยน' }),
    ).rejects.toThrow('ไม่เป็น 0')

    // Waste with positive input +2 -> forced to -2
    const waste = await recordWasteOrAdjustInDb(db, { actorId: CASHIER }, {
      type: 'waste',
      stockItemId: 'si-cake',
      qty: 2,
      reason: 'เค้กหมดอายุ',
    })
    expect(waste.movement).toMatchObject({ type: 'waste', qty: -2, reason: 'เค้กหมดอายุ', unit_cost: 35 })
    expect(waste.auditLog).toMatchObject({
      action: 'stock_waste',
      ref_table: 'stock_movements',
      ref_id: waste.movement.id,
      amount: 70,
      reason: 'เค้กหมดอายุ',
      actor_id: CASHIER,
    })

    // Adjust positive +3
    const adj = await recordWasteOrAdjustInDb(db, { actorId: OWNER }, {
      type: 'adjust',
      stockItemId: 'si-bean',
      qty: 100,
      reason: 'พบถุงกาแฟสำรอง',
    })
    expect(adj.movement).toMatchObject({ type: 'adjust', qty: 100, reason: 'พบถุงกาแฟสำรอง' })
    expect(adj.auditLog).toMatchObject({ action: 'stock_adjust', actor_id: OWNER })

    const outbox = await db.outbox.toArray()
    expect(outbox.map((e) => e.table)).toEqual(['stock_movements', 'audit_log', 'stock_movements', 'audit_log'])
  })
})

describe('owner-only settings & core.ts guards', () => {
  it('restricts expiry_alert_days (1-90) and suppliers to owner only and verifies core.ts session guards', async () => {
    const db = await seedStoreAndStaff()

    await expect(saveExpiryAlertDaysInDb(db, { actorId: CASHIER }, 14)).rejects.toThrow('เจ้าของร้าน')
    await expect(saveExpiryAlertDaysInDb(db, { actorId: OWNER }, 0)).rejects.toThrow('1 ถึง 90')
    await expect(saveExpiryAlertDaysInDb(db, { actorId: OWNER }, 91)).rejects.toThrow('1 ถึง 90')
    await expect(saveExpiryAlertDaysInDb(db, { actorId: OWNER }, 7.5)).rejects.toThrow('1 ถึง 90')

    const updatedStore = await saveExpiryAlertDaysInDb(db, { actorId: OWNER }, 14)
    expect(updatedStore.expiry_alert_days).toBe(14)
    expect((await db.stores.get(S))?.expiry_alert_days).toBe(14)

    await expect(saveSupplierInDb(db, { actorId: CASHIER }, { name: 'ร้านเอ' })).rejects.toThrow('เจ้าของร้าน')
    const sup = await saveSupplierInDb(db, { actorId: OWNER }, { name: '  ร้านเอ  ', phone: '0891112222' })
    expect(sup).toMatchObject({ name: 'ร้านเอ', phone: '0891112222', store_id: S })
    await expect(saveSupplierInDb(db, { actorId: OWNER }, { name: 'ร้านเอ' })).rejects.toThrow('มีผู้ขายชื่อนี้อยู่แล้ว')

    // core.ts wrappers + session guards
    await seedStoreAndStaff(coreDb)
    session.set(SERVER)
    await expect(recordPurchase({ purchasedOn: '2026-12-04', lines: [{ stockItemId: 'si-bean', qty: 1, unitCost: 1 }] })).rejects.toThrow('ไม่มีสิทธิ์')
    await expect(recordStocktake({ takenOn: '2026-12-04', lines: [{ stockItemId: 'si-bean', countedQty: 1 }] })).rejects.toThrow('ไม่มีสิทธิ์')
    await expect(recordWasteOrAdjust({ type: 'waste', stockItemId: 'si-bean', qty: 1, reason: 'หก' })).rejects.toThrow('ไม่มีสิทธิ์')

    session.set(CASHIER)
    await expect(saveExpiryAlertDays(10)).rejects.toThrow('เจ้าของร้าน')
    await expect(saveSupplier({ name: 'ร้านบี' })).rejects.toThrow('เจ้าของร้าน')
    await expect(recordWasteOrAdjust({ type: 'waste', stockItemId: 'si-cake', qty: 1, reason: 'ตกพื้น' })).resolves.toMatchObject({
      movement: { type: 'waste', qty: -1 },
    })

    session.set(OWNER)
    await expect(saveExpiryAlertDays(10)).resolves.toMatchObject({ expiry_alert_days: 10 })
    await expect(saveSupplier({ name: 'ร้านบี' })).resolves.toMatchObject({ name: 'ร้านบี' })
    session.set(null)
  })
})
