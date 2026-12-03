import { describe, expect, it } from 'vitest'
import { cancelBill, db as coreDb, payBill, session, setOrderDiscount, voidBill, voidOrderLine } from '../core'
import { pushOutbox } from '../db/outbox'
import { pullAll, pullTable } from '../db/pull'
import { saveRow } from '../db/repo'
import type { Row } from '../db/schema'
import { tableByName } from '../db/tables'
import { refusedReason } from '../features/review/review'
import {
  describeLine,
  hasAttachedSweetnessGroup,
  loadOrdersSnapshot,
  voidRefundStatusText,
  type Payment,
} from '../features/orders/ordersData'
import { FakeRemote, freshDb } from '../test/fakeRemote'
import { seedPreview } from '../dev/preview'
import {
  buildCancelBillCommand,
  buildPayBillCommand,
  buildSetDiscountCommand,
  buildVoidLineCommand,
  calcCashVarianceSatang,
  calcOrderTotalsSatang,
  calcShiftSummary,
  cancelBillInDb,
  payBillInDb,
  sendLinesToKitchenInDb,
  setDiscountInDb,
  voidLineInDb,
} from './orderCommands'
import { calcCashChangeSatang, paymentProvider } from './paymentProvider'

const S = 's1'
const DEV = 'dev-a'
const CASHIER = 'u-cash'
const SERVER = 'u-srv'

describe('orderCommands & shift/payment math', () => {
  it('computes order totals and cash change in integer satang without float drift', () => {
    const lines: Row[] = [
      { id: 'l1', order_id: 'o1', qty: 2, unit_price: 55.25, status: 'sent', deleted_at: null },
      { id: 'l2', order_id: 'o1', qty: 1, unit_price: 39.5, status: 'new', deleted_at: null },
      { id: 'l3', order_id: 'o1', qty: 1, unit_price: 100, status: 'voided', deleted_at: null },
    ]
    const t = calcOrderTotalsSatang(lines, 10)
    expect(t.subtotalSatang).toBe(15000)
    expect(t.discountSatang).toBe(1000)
    expect(t.netTotalSatang).toBe(14000)
    expect(t.newLines).toHaveLength(1)

    expect(calcCashChangeSatang(14000, 50000)).toBe(36000)
    expect(calcCashChangeSatang(14000, 10000)).toBe(-4000)
    expect(paymentProvider.kind).toBe('manual')
    expect(paymentProvider.confirmCash(14000, 20000)).toEqual({ method: 'cash', amountSatang: 14000, tenderedSatang: 20000 })
  })

  it('builds pay_bill (split cash + promptpay), updates Dexie optimistically, and rolls back on refusal', async () => {
    const db = freshDb()
    const order: Row = { id: 'o1', store_id: S, bill_no: 'A-261202-0001', status: 'open', discount_total: 10, total: 140 }
    const lines: Row[] = [{ id: 'l1', order_id: 'o1', menu_item_id: 'm1', qty: 2, unit_price: 75, status: 'sent', deleted_at: null }]
    await db.table('orders').put(order)
    await db.table('order_lines').bulkPut(lines)
    await db.meta.put({ key: 'device', value: { id: DEV, code: 'A', name: 'A' } })

    await payBillInDb(db, { actorId: CASHIER }, 'o1', [
      { method: 'cash', amountSatang: 4000, tenderedSatang: 10000 },
      { method: 'promptpay', amountSatang: 10000, promptpayRef: 'REF01' },
    ])

    expect(((await db.table('orders').get('o1')) as Row).status).toBe('paid')
    expect(await db.table('payments').where('order_id').equals('o1').count()).toBe(2)

    // Refused by server (e.g. total_mismatch): rolls back order to open and removes local payments
    const remote = new FakeRemote()
    remote.beforeWrite = () => ({ ok: false, kind: 'rejected', message: '55000: total_mismatch: bill A-261202-0001' })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 1 })
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('open')
    expect(await db.table('payments').where('order_id').equals('o1').count()).toBe(0)
  })

  it('holds pay_bill behind failed set_discount on the same order and rolls both back', async () => {
    const db = freshDb()
    const order: Row = { id: 'o1', store_id: S, bill_no: 'A-261202-0001', status: 'open', discount_total: 0, total: 100 }
    const lines: Row[] = [{ id: 'l1', order_id: 'o1', menu_item_id: 'm1', qty: 1, unit_price: 100, status: 'sent', deleted_at: null }]
    await db.table('orders').put(order)
    await db.table('order_lines').bulkPut(lines)

    await setDiscountInDb(db, { actorId: SERVER }, 'o1', 2000, 'ลอง')
    expect(((await db.table('orders').get('o1')) as Row).discount_total).toBe(20)
    await payBillInDb(db, { actorId: CASHIER }, 'o1', [{ method: 'cash', amountSatang: 8000, tenderedSatang: 10000 }])
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('paid')

    const remote = new FakeRemote()
    remote.beforeWrite = (c) => (c.row.type === 'set_discount' ? { ok: false, kind: 'rejected', message: '42501: only owner/cashier' } : undefined)
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 2 })
    expect(remote.calls).toHaveLength(1)
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('open')
    expect(((await db.table('orders').get('o1')) as Row).discount_total).toBe(0)
    expect(await db.table('payments').where('order_id').equals('o1').count()).toBe(0)
  })

  it('sendLinesToKitchen writes order_lines + sale stock_movements in one batch, and void_line settles against server movement_ids', async () => {
    const db = freshDb()
    await db.table('orders').put({ id: 'o1', store_id: S, bill_no: 'A-261202-0001', status: 'open', discount_total: 0, total: 55 })
    await db.table('menu_items').put({ id: 'm1', store_id: S, name: 'ลาเต้', kind: 'made', retail_stock_item_id: null, base_price: 55 })
    await db.table('stock_items').put({ id: 's-bean', store_id: S, name: 'เมล็ด', unit: 'g', avg_cost: 0.8 })
    await db.table('recipes').put({ id: 'r1', store_id: S, menu_item_id: 'm1', variant_id: null, stock_item_id: 's-bean', qty: 18 })
    await db.table('order_lines').put({ id: 'l1', store_id: S, order_id: 'o1', menu_item_id: 'm1', qty: 2, unit_price: 55, status: 'new' })

    const sent = await sendLinesToKitchenInDb(db, { actorId: SERVER }, 'o1')
    expect(sent).toBe(1)
    expect(((await db.table('order_lines').get('l1')) as Row).status).toBe('sent')
    const sales = (await db.table('stock_movements').toArray()) as Row[]
    expect(sales).toHaveLength(1)
    expect(sales[0]).toMatchObject({ type: 'sale', qty: -36, ref_table: 'order_lines', ref_id: 'l1' })
    const jobs = (await db.table('print_jobs').toArray()) as Row[]
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ kind: 'kitchen_ticket', station: 'kitchen', order_id: 'o1', status: 'pending' })

    // Offline void_line optimistically returns +36; server actually already moved line to 'preparing' -> returns movement_ids: []
    await voidLineInDb(db, { actorId: CASHIER }, 'o1', 'l1', 'เปลี่ยนใจ')
    expect(((await db.table('order_lines').get('l1')) as Row).status).toBe('voided')
    expect(await db.table('stock_movements').count()).toBe(2)

    const remote = new FakeRemote()
    remote.commandResult = (cmd) => (cmd.type === 'void_line' ? { order_id: 'o1', order_line_id: 'l1', movement_ids: [] } : undefined)
    expect(await pushOutbox(db, remote)).toEqual({ sent: 4, failed: 0 })
    // Settle dropped the optimistic local sale_return because server returned movement_ids: []
    expect(await db.table('stock_movements').count()).toBe(1)
    expect(((await db.table('stock_movements').toArray())[0] as Row).type).toBe('sale')
  })

  it('cancels unpaid open bill, returning stock only for sent lines and restoring on refusal', async () => {
    const db = freshDb()
    await db.table('orders').put({ id: 'o1', store_id: S, bill_no: 'A-261202-0001', status: 'open', discount_total: 0, total: 110 })
    await db.table('order_lines').bulkPut([
      { id: 'l1', store_id: S, order_id: 'o1', menu_item_id: 'm1', qty: 1, unit_price: 55, status: 'sent' },
      { id: 'l2', store_id: S, order_id: 'o1', menu_item_id: 'm1', qty: 1, unit_price: 55, status: 'preparing' },
    ])
    await db.table('stock_movements').put({ id: 'sm1', store_id: S, stock_item_id: 's-bean', type: 'sale', qty: -18, ref_table: 'order_lines', ref_id: 'l1' })

    await cancelBillInDb(db, { actorId: CASHIER }, 'o1', 'ลูกค้ากลับก่อน')
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('cancelled')
    expect(((await db.table('order_lines').get('l1')) as Row).status).toBe('voided')
    expect(((await db.table('order_lines').get('l2')) as Row).status).toBe('voided')
    expect(await db.table('stock_movements').filter((m) => m.type === 'sale_return').count()).toBe(1)

    const remote = new FakeRemote()
    remote.beforeWrite = () => ({ ok: false, kind: 'rejected', message: '55000: cancel_has_payment' })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 1 })
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('open')
    expect(((await db.table('order_lines').get('l1')) as Row).status).toBe('sent')
    expect(await db.table('stock_movements').filter((m) => m.type === 'sale_return').count()).toBe(0)
  })

  it('validates command builders against invalid states', () => {
    const openOrder: Row = { id: 'o1', store_id: S, status: 'open', discount_total: 0 }
    const sentLine: Row = { id: 'l1', order_id: 'o1', qty: 1, unit_price: 50, status: 'sent' }
    expect(() => buildPayBillCommand({ order: { ...openOrder, status: 'paid' }, lines: [sentLine], payments: [], actorId: CASHIER, deviceId: DEV })).toThrow()
    expect(() => buildPayBillCommand({ order: openOrder, lines: [sentLine], payments: [{ method: 'cash', amountSatang: 3000 }], actorId: CASHIER, deviceId: DEV })).toThrow()
    expect(() => buildCancelBillCommand({ order: openOrder, lines: [sentLine], payments: [{ order_id: 'o1', kind: 'payment', amount: 50 }], saleMovements: [], reason: 'ยกเลิก', actorId: CASHIER, deviceId: DEV })).toThrow()
    expect(() => buildVoidLineCommand({ order: openOrder, line: sentLine, saleMovements: [], reason: '  ', actorId: CASHIER, deviceId: DEV })).toThrow()
    expect(() => buildSetDiscountCommand({ order: openOrder, lines: [sentLine], discountSatang: 6000, reason: 'ลด', actorId: CASHIER, deviceId: DEV })).toThrow()
    expect(() => buildSetDiscountCommand({ order: openOrder, lines: [sentLine], discountSatang: 1000, reason: '  ', actorId: CASHIER, deviceId: DEV })).toThrow()
  })

  it('summarizes shift sales, refunds (ก3), and cash variance in integer satang', () => {
    const shift: Row = { id: 'sh1', opening_cash: 2000, opened_at: '2026-12-02T07:00:00Z', closed_at: null }
    const orders: Row[] = [
      { id: 'o1', shift_id: 'sh1' },
      { id: 'o2', shift_id: 'sh1' },
      { id: 'o-prev', shift_id: 'sh0' },
    ]
    const payments: Row[] = [
      { id: 'p1', order_id: 'o1', method: 'cash', amount: 345.5, kind: 'payment', created_at: '2026-12-02T08:00:00Z' },
      { id: 'p2', order_id: 'o2', method: 'promptpay', amount: 289.5, kind: 'payment', created_at: '2026-12-02T09:00:00Z' },
      // Cash refund from an earlier shift executed during THIS shift deducts from this drawer (ก3)
      { id: 'r1', order_id: 'o-prev', method: 'cash', amount: -120, kind: 'refund', created_at: '2026-12-02T10:00:00Z' },
      // Payment from an earlier shift is ignored
      { id: 'p0', order_id: 'o-prev', method: 'cash', amount: 500, kind: 'payment', created_at: '2026-12-01T10:00:00Z' },
    ]

    const s = calcShiftSummary(shift, orders, payments)
    expect(s.openingCashSatang).toBe(200000)
    expect(s.cashSalesSatang).toBe(34550)
    expect(s.cashRefundSatang).toBe(-12000)
    expect(s.expectedCashSatang).toBe(222550)
    expect(s.promptpaySalesSatang).toBe(28950)
    expect(s.netTotalSalesSatang).toBe(51500)

    expect(calcCashVarianceSatang(s.expectedCashSatang, 222550)).toBe(0)
    expect(calcCashVarianceSatang(s.expectedCashSatang, 225050)).toBe(2500)
    expect(calcCashVarianceSatang(s.expectedCashSatang, 220050)).toBe(-2500)
  })

  it('keeps local command touches untouched during pull until push succeeds', async () => {
    const db = freshDb()
    await saveRow(db, { actorId: SERVER }, 'orders', { id: 'o1', store_id: S, bill_no: 'A-1', status: 'open', discount_total: 0, total: 50 })
    await saveRow(db, { actorId: SERVER }, 'order_lines', { id: 'l1', store_id: S, order_id: 'o1', menu_item_id: 'm1', qty: 1, unit_price: 50, status: 'sent' })
    const remote = new FakeRemote()
    expect(await pushOutbox(db, remote)).toEqual({ sent: 2, failed: 0 })

    await setDiscountInDb(db, { actorId: CASHIER }, 'o1', 1000, 'ลูกค้าประจำ')
    remote.seed(tableByName('orders'), [{ id: 'o1', store_id: S, bill_no: 'A-1', status: 'open', discount_total: 0, total: 50, synced_at: '2026-12-02T11:00:00Z' }])
    await pullTable(db, remote, tableByName('orders'))
    expect(((await db.table('orders').get('o1')) as Row).discount_total).toBe(10)
  })

  it('seeds Step 4 preview fixtures (T1-T6, PromptPay, open shift, open & paid orders)', async () => {
    const db = freshDb()
    await seedPreview(db)
    const store = await db.stores.get('preview-store')
    expect(store).toMatchObject({ promptpay_id: '0812345678', promptpay_kind: 'phone' })
    const tables = (await db.table('dining_tables').orderBy('sort_order').toArray()) as Row[]
    expect(tables.map((t) => t.name)).toEqual(['T1', 'T2', 'T3', 'T4', 'T5', 'T6'])
    const shift = await db.table('cash_shifts').get('preview-shift1')
    expect(shift).toMatchObject({ opening_cash: 2000, closed_at: null })
    const orders = (await db.table('orders').toArray()) as Row[]
    expect(orders.some((o) => o.id === 'preview-o5' && o.status === 'open')).toBe(true)
    expect(orders.some((o) => o.id === 'preview-o8' && o.status === 'paid')).toBe(true)
    expect(orders.some((o) => o.id === 'preview-o9' && o.status === 'paid')).toBe(true)
  })

  it('prevents double sale_return across void_line -> pushOutbox -> pullAll', async () => {
    const db = freshDb()
    await db.table('orders').put({ id: 'o1', store_id: S, bill_no: 'A-1', status: 'open', discount_total: 0, total: 55 })
    await db.table('menu_items').put({ id: 'm1', store_id: S, name: 'ลาเต้', kind: 'made', retail_stock_item_id: null, base_price: 55 })
    await db.table('stock_items').put({ id: 's-bean', store_id: S, name: 'เมล็ด', unit: 'g', avg_cost: null })
    await db.table('recipes').put({ id: 'r1', store_id: S, menu_item_id: 'm1', variant_id: null, stock_item_id: 's-bean', qty: 18 })
    await db.table('stock_movements').put({ id: 'sm-init', store_id: S, stock_item_id: 's-bean', type: 'purchase', qty: 100, synced_at: '2026-12-02T09:00:00Z' })
    await db.table('order_lines').put({ id: 'l1', store_id: S, order_id: 'o1', menu_item_id: 'm1', qty: 1, unit_price: 55, status: 'new' })

    await sendLinesToKitchenInDb(db, { actorId: SERVER }, 'o1')
    const saleMov = (await db.table('stock_movements').filter((m) => m.type === 'sale').toArray())[0] as Row
    expect(saleMov.unit_cost).toBeNull()

    await voidLineInDb(db, { actorId: CASHIER }, 'o1', 'l1', 'ลูกค้าเปลี่ยนใจ')
    const retMov = (await db.table('stock_movements').filter((m) => m.type === 'sale_return').toArray())[0] as Row
    expect(retMov.qty).toBe(18)

    const remote = new FakeRemote()
    remote.seed(tableByName('stock_movements'), [
      { id: 'sm-init', store_id: S, stock_item_id: 's-bean', type: 'purchase', qty: 100, synced_at: '2026-12-02T09:00:00Z' },
    ])
    remote.commandResult = (cmd) => {
      if (cmd.type !== 'void_line') return undefined
      const pairs = (cmd.return_movements as { sale_id: string; return_id: string }[]) ?? []
      const retIds = pairs.map((p) => p.return_id)
      // Server inserts sale_return with the client-supplied return_id and returns it on pull
      remote.seed(tableByName('stock_movements'), [
        { id: retIds[0]!, store_id: S, stock_item_id: 's-bean', type: 'sale_return', qty: 18, ref_table: 'order_lines', ref_id: 'l1', synced_at: '2026-12-02T10:05:00Z' },
      ])
      return { order_id: 'o1', order_line_id: 'l1', movement_ids: retIds }
    }

    expect(await pushOutbox(db, remote)).toEqual({ sent: 4, failed: 0 })
    expect(await pullAll(db, remote)).toMatchObject({ ok: true })
    const movements = (await db.table('stock_movements').toArray()) as Row[]
    const onHand = movements.reduce((sum, m) => sum + Number(m.qty), 0)
    expect(onHand).toBe(100)
    expect(movements.filter((m) => m.type === 'sale_return')).toHaveLength(1)
  })

  it('rejects pay_bill when unsent new lines remain and translates Step 4 error codes', () => {
    const openOrder: Row = { id: 'o1', store_id: S, status: 'open', discount_total: 0 }
    const newLine: Row = { id: 'l1', order_id: 'o1', qty: 1, unit_price: 50, status: 'new' }
    expect(() =>
      buildPayBillCommand({
        order: openOrder,
        lines: [newLine],
        payments: [{ method: 'cash', amountSatang: 5000 }],
        actorId: CASHIER,
        deviceId: DEV,
      }),
    ).toThrow('ยังไม่ส่งเข้าครัว')

    expect(refusedReason('55000: unsent_lines: bill A-1 still has unsent items').text).toContain('ยังไม่ส่งเข้าครัว')
    expect(refusedReason('55000: cancel_has_payment: bill A-1').text).toContain('ยกเลิกไม่ได้')
    expect(refusedReason('55000: void_needs_reason:').text).toContain('ใส่เหตุผล')
    expect(refusedReason('55000: bill_locked:').text).toContain('ปิดไปแล้ว')
    expect(refusedReason('55000: bill_not_found:').text).toContain('ไม่พบบิล')
  })

  it('enforces client-side manager role guard in core.ts for server vs cashier', async () => {
    await coreDb.local_users.put({
      user_id: SERVER,
      store_id: S,
      display_name: 'เสิร์ฟ',
      role: 'server',
      pin_salt: null,
      pin_hash: null,
    })
    await coreDb.table('orders').put({ id: 'o-guard', store_id: S, bill_no: 'A-G1', status: 'open', discount_total: 0, total: 50 })
    await coreDb.table('order_lines').bulkPut([
      { id: 'l-new', store_id: S, order_id: 'o-guard', menu_item_id: 'm1', qty: 1, unit_price: 50, status: 'new' },
      { id: 'l-sent', store_id: S, order_id: 'o-guard', menu_item_id: 'm1', qty: 1, unit_price: 50, status: 'sent' },
    ])
    session.set(SERVER)

    await expect(payBill('o-guard', [{ method: 'cash', amountSatang: 5000 }])).rejects.toThrow('ไม่มีสิทธิ์')
    await expect(cancelBill('o-guard', 'ยกเลิก')).rejects.toThrow('ไม่มีสิทธิ์')
    await expect(setOrderDiscount('o-guard', 1000, 'ลด')).rejects.toThrow('ไม่มีสิทธิ์')
    await expect(voidBill('o-guard', 'คืน')).rejects.toThrow('ไม่มีสิทธิ์')
    await expect(voidOrderLine('o-guard', 'l-sent', 'ผิด')).rejects.toThrow('ไม่มีสิทธิ์')
    // Server CAN void an unsent 'new' line (Q5)
    await expect(voidOrderLine('o-guard', 'l-new', '')).resolves.toBeUndefined()
    session.set(null)
  })

  it('hides fallback sweetness when sweetness modifier group attached, deduplicates sweetness display, and separates PromptPay void copy', async () => {
    const db = freshDb()
    await seedPreview(db)
    const snap = await loadOrdersSnapshot(db)

    expect(hasAttachedSweetnessGroup('preview-m2', snap.menu)).toBe(true)
    expect(hasAttachedSweetnessGroup('preview-m1', snap.menu)).toBe(false)

    const l5 = snap.lines.find((l) => l.id === 'preview-l5')!
    expect(describeLine(l5, snap.lineModifiers, snap.menu).subtitle).toBe('นมโอ๊ต (+฿10), หวานน้อย')
    // Even if a line carries both legacy sweetness string and the same modifier, describeLine deduplicates it
    expect(describeLine({ ...l5, sweetness: 'หวานน้อย' }, snap.lineModifiers, snap.menu).subtitle).toBe(
      'นมโอ๊ต (+฿10), หวานน้อย',
    )

    const ppRefund: Payment = {
      id: 'r1',
      store_id: S,
      order_id: 'o1',
      method: 'promptpay',
      amount: -120,
      kind: 'refund',
      created_at: '2026-12-02T10:00:00Z',
    }
    const cashRefund: Payment = { ...ppRefund, id: 'r2', method: 'cash' }

    const ppPendingText = voidRefundStatusText([ppRefund], true)
    expect(ppPendingText).toContain('PromptPay')
    expect(ppPendingText).not.toContain('หักยอดเงินสดในกะนี้')
    expect(voidRefundStatusText([ppRefund], false)).toContain('ไม่กระทบเงินสดในลิ้นชัก')
    expect(voidRefundStatusText([cashRefund], true)).toContain('หักยอดเงินสดในกะนี้ทันที')
    expect(voidRefundStatusText([cashRefund, ppRefund], true)).toContain('PromptPay')
  })

  it('sendLinesToKitchenInDb enqueues kitchen & bar print_jobs in same batch respecting kds_config modes and none category', async () => {
    const db = freshDb()
    await db.stores.put({
      id: S,
      name: 'หอมพริบพรี',
      promptpay_id: null,
      promptpay_kind: null,
      vat_registered: false,
      kds_config: {
        kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: 9100 },
        bar: { mode: 'kds', printer_host: '', printer_port: 9100 },
        receipt: { enabled: true, printer_host: '', printer_port: 9100 },
      },
      created_at: '2026-12-03T00:00:00Z',
    })
    await db.table('categories').bulkPut([
      { id: 'c-food', store_id: S, name: 'อาหาร', station: 'kitchen' },
      { id: 'c-bar', store_id: S, name: 'เครื่องดื่ม', station: 'bar' },
      { id: 'c-none', store_id: S, name: 'ของแถม', station: 'none' },
    ])
    await db.table('menu_items').bulkPut([
      { id: 'm-food', store_id: S, category_id: 'c-food', name: 'ข้าวผัด', kind: 'made', retail_stock_item_id: null, base_price: 60 },
      { id: 'm-bar', store_id: S, category_id: 'c-bar', name: 'ชาไทย', kind: 'made', retail_stock_item_id: null, base_price: 50 },
      { id: 'm-none', store_id: S, category_id: 'c-none', name: 'น้ำเปล่าขวด', kind: 'made', retail_stock_item_id: null, base_price: 15 },
    ])
    await db.table('orders').put({ id: 'o-kds', store_id: S, bill_no: 'A-261203-0010', channel: 'dine_in', status: 'open', discount_total: 0, total: 125 })
    await db.table('order_lines').bulkPut([
      { id: 'l-food', store_id: S, order_id: 'o-kds', menu_item_id: 'm-food', qty: 1, unit_price: 60, status: 'new' },
      { id: 'l-bar', store_id: S, order_id: 'o-kds', menu_item_id: 'm-bar', qty: 1, unit_price: 50, status: 'new' },
      { id: 'l-none', store_id: S, order_id: 'o-kds', menu_item_id: 'm-none', qty: 1, unit_price: 15, status: 'new' },
    ])

    const count = await sendLinesToKitchenInDb(db, { actorId: SERVER }, 'o-kds')
    expect(count).toBe(3)

    // Only kitchen job enqueued because bar mode='kds' and none category never prints
    const jobs = (await db.table('print_jobs').toArray()) as Row[]
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ kind: 'kitchen_ticket', station: 'kitchen', order_id: 'o-kds' })
    const outbox = await db.outbox.toArray()
    expect(outbox.every((e) => e.batch && e.batch === outbox[0]?.batch)).toBe(true)

    // Switch bar to 'print' and send another bar item -> enqueues bar_ticket
    await db.stores.update(S, {
      kds_config: {
        kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: 9100 },
        bar: { mode: 'print', printer_host: '192.168.1.51', printer_port: 9100 },
        receipt: { enabled: true, printer_host: '', printer_port: 9100 },
      },
    })
    await db.table('order_lines').put({ id: 'l-bar2', store_id: S, order_id: 'o-kds', menu_item_id: 'm-bar', qty: 2, unit_price: 50, status: 'new' })
    await sendLinesToKitchenInDb(db, { actorId: SERVER }, 'o-kds')
    const jobsAfter = (await db.table('print_jobs').toArray()) as Row[]
    expect(jobsAfter).toHaveLength(2)
    expect(jobsAfter.some((j) => j.kind === 'bar_ticket' && j.station === 'bar')).toBe(true)
  })
})
