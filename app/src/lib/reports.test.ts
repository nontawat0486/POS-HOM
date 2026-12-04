import { describe, expect, it } from 'vitest'
import type { Row } from '../db/schema'
import {
  computeMenuProfitReport,
  computeSalesReport,
  computeShiftReport,
  computeStaffAuditReport,
  computeStockReport,
  exportRowsToCsv,
  getDateRangePreset,
  toBangkokDateIso,
} from './reports'

const S = 'store-1'
const PROFILES: Row[] = [
  { user_id: 'u-owner', display_name: 'สมชาย' },
  { user_id: 'u-cashier', display_name: 'น้อย' },
  { user_id: 'u-server', display_name: 'สมศรี' },
]

describe('reports offline engine', () => {
  it('computes Bangkok date boundaries and presets accurately across UTC midnight & leap month', () => {
    expect(toBangkokDateIso('2026-12-03T16:59:59Z')).toBe('2026-12-03')
    expect(toBangkokDateIso('2026-12-03T17:00:00Z')).toBe('2026-12-04')

    const bangkokMorning = new Date('2026-12-03T18:00:00Z') // 2026-12-04 01:00+07
    expect(getDateRangePreset('today', bangkokMorning)).toEqual({ from: '2026-12-04', to: '2026-12-04' })
    expect(getDateRangePreset('yesterday', bangkokMorning)).toEqual({ from: '2026-12-03', to: '2026-12-03' })
    expect(getDateRangePreset('7d', bangkokMorning)).toEqual({ from: '2026-11-28', to: '2026-12-04' })
    expect(getDateRangePreset('month', bangkokMorning)).toEqual({ from: '2026-12-01', to: '2026-12-04' })

    const marchFirst = new Date('2026-03-01T03:00:00Z') // 2026-03-01 10:00+07
    expect(getDateRangePreset('yesterday', marchFirst)).toEqual({ from: '2026-02-28', to: '2026-02-28' })
  })

  it('computes daily sales, nets void refunds, excludes cancelled/open bills, and orders PromptPay ledger newest-first', () => {
    const orders: Row[] = [
      // Paid Dec 4 Bangkok (2026-12-03T18:00Z is Dec 4 01:00+07)
      {
        id: 'o1',
        store_id: S,
        bill_no: 'A-261204-0001',
        status: 'paid',
        discount_total: 20,
        total: 130,
        closed_at: '2026-12-03T18:00:00Z',
        deleted_at: null,
      },
      // Paid & voided same day Dec 4 (split cash 60 + promptpay 40 -> voided both)
      {
        id: 'o2',
        store_id: S,
        bill_no: 'A-261204-0002',
        status: 'voided',
        discount_total: 10,
        total: 100,
        closed_at: '2026-12-04T04:00:00Z',
        deleted_at: null,
      },
      // Paid Dec 3 (100 PromptPay), voided Dec 4 as cash (-100 cash)
      {
        id: 'o3',
        store_id: S,
        bill_no: 'A-261203-0009',
        status: 'voided',
        discount_total: 0,
        total: 100,
        closed_at: '2026-12-03T10:00:00Z',
        deleted_at: null,
      },
      // Cancelled & Open: must be excluded
      {
        id: 'o4',
        store_id: S,
        bill_no: 'A-261204-0003',
        status: 'cancelled',
        discount_total: 15,
        total: 85,
        closed_at: '2026-12-04T05:00:00Z',
        deleted_at: null,
      },
      {
        id: 'o5',
        store_id: S,
        bill_no: 'A-261204-0004',
        status: 'open',
        discount_total: 0,
        total: 55,
        opened_at: '2026-12-04T06:00:00Z',
        deleted_at: null,
      },
    ]

    const payments: Row[] = [
      { id: 'p1', order_id: 'o1', method: 'cash', amount: 50, kind: 'payment', confirmed_by: 'u-cashier', created_at: '2026-12-03T18:00:00Z' },
      { id: 'p2', order_id: 'o1', method: 'promptpay', amount: 80, promptpay_ref: 'PP001', kind: 'payment', confirmed_by: 'u-cashier', created_at: '2026-12-03T18:00:00Z' },
      { id: 'p3', order_id: 'o2', method: 'cash', amount: 60, kind: 'payment', confirmed_by: 'u-cashier', created_at: '2026-12-04T04:00:00Z' },
      { id: 'p4', order_id: 'o2', method: 'promptpay', amount: 40, promptpay_ref: 'PP002', kind: 'payment', confirmed_by: 'u-owner', created_at: '2026-12-04T04:00:00Z' },
      { id: 'r3', order_id: 'o2', method: 'cash', amount: -60, kind: 'refund', refund_of: 'p3', confirmed_by: 'u-owner', created_at: '2026-12-04T04:30:00Z' },
      { id: 'r4', order_id: 'o2', method: 'promptpay', amount: -40, kind: 'refund', refund_of: 'p4', confirmed_by: 'u-owner', created_at: '2026-12-04T04:30:00Z' },
      { id: 'p5', order_id: 'o3', method: 'promptpay', amount: 100, promptpay_ref: 'PP000', kind: 'payment', confirmed_by: 'u-cashier', created_at: '2026-12-03T10:00:00Z' },
      { id: 'r5', order_id: 'o3', method: 'cash', amount: -100, kind: 'refund', refund_of: 'p5', confirmed_by: 'u-owner', created_at: '2026-12-04T05:00:00Z' },
    ]

    const rep = computeSalesReport(orders, payments, PROFILES, { from: '2026-12-03', to: '2026-12-04' })
    expect(rep.kpis).toEqual({
      billCount: 1,
      grossSalesSatang: 36000, // payments(130 + 100 + 100 = 330) + discounts(20 + 10 = 30)
      discountTotalSatang: 3000,
      netSalesSatang: 13000, // 360 - 30 - 200 = 130
      cashNetSatang: -5000, // +50 +60 -60 -100
      promptpayNetSatang: 18000, // +80 +40 -40 +100
      voidRefundTotalSatang: 20000, // 60 + 40 + 100
      avgBillSatang: 13000,
    })

    expect(rep.dailyRows).toEqual([
      {
        saleDate: '2026-12-04',
        billCount: 1,
        grossSalesSatang: 26000, // 50+80+60+40 + discount 30
        discountTotalSatang: 3000,
        netSalesSatang: 3000, // cash(-50) + pp(80)
        cashNetSatang: -5000,
        promptpayNetSatang: 8000,
        voidRefundTotalSatang: 20000,
      },
      {
        saleDate: '2026-12-03',
        billCount: 0,
        grossSalesSatang: 10000,
        discountTotalSatang: 0,
        netSalesSatang: 10000,
        cashNetSatang: 0,
        promptpayNetSatang: 10000,
        voidRefundTotalSatang: 0,
      },
    ])

    expect(rep.promptpayLedger.map((r) => [r.billNo, r.amountSatang, r.isRefund, r.receivedByName])).toEqual([
      ['A-261204-0002', -4000, true, 'สมชาย'],
      ['A-261204-0002', 4000, false, 'สมชาย'],
      ['A-261204-0001', 8000, false, 'น้อย'],
      ['A-261203-0009', 10000, false, 'น้อย'],
    ])

    // Empty range guards avgBillSatang against division by zero
    const empty = computeSalesReport(orders, payments, PROFILES, { from: '2026-12-01', to: '2026-12-01' })
    expect(empty.kpis.billCount).toBe(0)
    expect(empty.kpis.avgBillSatang).toBe(0)
  })

  it('computes shift summaries matching ShiftCloseScreen math (opening + cashSales - cashRefunds = expected, counted - expected = diff)', () => {
    const shifts: Row[] = [
      {
        id: 'sh1',
        opened_by: 'u-cashier',
        opened_at: '2026-12-04T01:00:00Z', // 08:00 Bangkok
        opening_cash: 2000,
        closed_by: 'u-owner',
        closed_at: '2026-12-04T09:00:00Z',
        counted_cash: 2250.5,
        deleted_at: null,
      },
      {
        id: 'sh2',
        opened_by: 'u-owner',
        opened_at: '2026-12-04T10:00:00Z', // 17:00 Bangkok, still open
        opening_cash: 1500,
        closed_by: null,
        closed_at: null,
        counted_cash: null,
        deleted_at: null,
      },
    ]
    const orders: Row[] = [
      { id: 'o1', shift_id: 'sh1', status: 'paid', deleted_at: null },
      { id: 'o2', shift_id: 'sh1', status: 'paid', deleted_at: null },
      { id: 'o-prev', shift_id: 'sh0', status: 'voided', deleted_at: null },
    ]
    const payments: Row[] = [
      { id: 'p1', order_id: 'o1', method: 'cash', amount: 345.5, kind: 'payment', created_at: '2026-12-04T02:00:00Z' },
      { id: 'p2', order_id: 'o2', method: 'promptpay', amount: 289.5, kind: 'payment', created_at: '2026-12-04T03:00:00Z' },
      { id: 'r1', order_id: 'o-prev', method: 'cash', amount: -120, kind: 'refund', created_at: '2026-12-04T04:00:00Z' },
    ]

    const rep = computeShiftReport(shifts, orders, payments, PROFILES, { from: '2026-12-04', to: '2026-12-04' })
    expect(rep.rows).toHaveLength(2)
    expect(rep.rows[0]).toMatchObject({
      shiftId: 'sh2',
      openedByName: 'สมชาย',
      closedByName: null,
      openingCashSatang: 150000,
      expectedCashSatang: 150000,
      countedCashSatang: null,
      cashDiffSatang: null,
      billCount: 0,
    })
    expect(rep.rows[1]).toEqual({
      shiftId: 'sh1',
      openedAt: '2026-12-04T01:00:00Z',
      closedAt: '2026-12-04T09:00:00Z',
      openedByName: 'น้อย',
      closedByName: 'สมชาย',
      openingCashSatang: 200000,
      cashSalesSatang: 34550,
      cashRefundsSatang: 12000,
      promptpayNetSatang: 28950,
      expectedCashSatang: 222550,
      countedCashSatang: 225050,
      cashDiffSatang: 2500,
      billCount: 2,
    })
  })

  it('computes menu profit across made (base + variant + modifier_effects), retail, 0-revenue guard, and unsold items', () => {
    const categories: Row[] = [
      { id: 'c-coffee', name: 'กาแฟ' },
      { id: 'c-bakery', name: 'เบเกอรี่' },
    ]
    const stockItems: Row[] = [
      { id: 's-bean', name: 'เมล็ดกาแฟ', unit: 'g', avg_cost: 0.8 },
      { id: 's-milk', name: 'นมวัว', unit: 'ml', avg_cost: 0.05 },
      { id: 's-oat', name: 'นมโอ๊ต', unit: 'ml', avg_cost: 0.1 },
      { id: 's-ice', name: 'น้ำแข็ง', unit: 'g', avg_cost: 0.01 },
      { id: 's-cake', name: 'ชีสเค้ก', unit: 'ชิ้น', avg_cost: 35 },
    ]
    const menuItems: Row[] = [
      { id: 'm-latte', category_id: 'c-coffee', name: 'ลาเต้', kind: 'made', retail_stock_item_id: null, base_price: 55, active: true },
      { id: 'm-cake', category_id: 'c-bakery', name: 'ชีสเค้ก', kind: 'retail', retail_stock_item_id: 's-cake', base_price: 85, active: true },
      { id: 'm-free', category_id: null, name: 'น้ำเปล่าฟรี', kind: 'made', retail_stock_item_id: null, base_price: 0, active: true },
      { id: 'm-unsold', category_id: 'c-coffee', name: 'ชาเขียว', kind: 'made', retail_stock_item_id: null, base_price: 60, active: true },
    ]
    const recipes: Row[] = [
      { menu_item_id: 'm-latte', variant_id: null, stock_item_id: 's-bean', qty: 18 },
      { menu_item_id: 'm-latte', variant_id: null, stock_item_id: 's-milk', qty: 150 },
      { menu_item_id: 'm-latte', variant_id: 'v-iced', stock_item_id: 's-ice', qty: 100 }, // +1.00 baht
    ]
    const modifierEffects: Row[] = [
      { modifier_id: 'mod-oat', stock_item_id: 's-milk', qty: -150 },
      { modifier_id: 'mod-oat', stock_item_id: 's-oat', qty: 150 },
    ]
    const orders: Row[] = [
      { id: 'o-paid', status: 'paid', closed_at: '2026-12-04T05:00:00Z', deleted_at: null },
      { id: 'o-void', status: 'voided', closed_at: '2026-12-04T06:00:00Z', deleted_at: null },
    ]
    const lines: Row[] = [
      // Iced Latte + Oat milk x 2 @ 70 baht -> rev 140.00; cost per cup = 18*0.8 + 150*0.1 + 100*0.01 = 14.4 + 15 + 1 = 30.40 -> 60.80
      { id: 'l1', order_id: 'o-paid', menu_item_id: 'm-latte', variant_id: 'v-iced', qty: 2, unit_price: 70, status: 'served' },
      // Retail cake x 1 @ 85 baht -> rev 85.00; cost 35.00
      { id: 'l2', order_id: 'o-paid', menu_item_id: 'm-cake', variant_id: null, qty: 1, unit_price: 85, status: 'served' },
      // Zero-price promo line -> must not divide by zero
      { id: 'l3', order_id: 'o-paid', menu_item_id: 'm-free', variant_id: null, qty: 1, unit_price: 0, status: 'served' },
      // Voided line & voided order must be ignored
      { id: 'l4', order_id: 'o-paid', menu_item_id: 'm-cake', variant_id: null, qty: 5, unit_price: 85, status: 'voided' },
      { id: 'l5', order_id: 'o-void', menu_item_id: 'm-latte', variant_id: null, qty: 3, unit_price: 55, status: 'served' },
    ]
    const lineMods: Row[] = [
      { id: 'lm1', order_line_id: 'l1', modifier_id: 'mod-oat' },
    ]

    const rep = computeMenuProfitReport(
      orders,
      lines,
      lineMods,
      menuItems,
      categories,
      recipes,
      modifierEffects,
      stockItems,
      { from: '2026-12-04', to: '2026-12-04' },
    )

    expect(rep.rows).toEqual([
      {
        menuItemId: 'm-latte',
        menuName: 'ลาเต้',
        categoryName: 'กาแฟ',
        qtySold: 2,
        revenueSatang: 14000,
        estCostSatang: 6080,
        grossProfitSatang: 7920,
        marginPct: 56.6,
      },
      {
        menuItemId: 'm-cake',
        menuName: 'ชีสเค้ก',
        categoryName: 'เบเกอรี่',
        qtySold: 1,
        revenueSatang: 8500,
        estCostSatang: 3500,
        grossProfitSatang: 5000,
        marginPct: 58.8,
      },
      {
        menuItemId: 'm-free',
        menuName: 'น้ำเปล่าฟรี',
        categoryName: 'ไม่มีหมวดหมู่',
        qtySold: 1,
        revenueSatang: 0,
        estCostSatang: 0,
        grossProfitSatang: 0,
        marginPct: 0,
      },
    ])
    expect(rep.unsoldItems).toEqual([
      { menuItemId: 'm-unsold', menuName: 'ชาเขียว', categoryName: 'กาแฟ', basePriceSatang: 6000 },
    ])
    expect(rep.totals).toEqual({
      qtySold: 4,
      revenueSatang: 22500,
      estCostSatang: 9580,
      grossProfitSatang: 12920,
      marginPct: 57.4,
    })
  })

  it('computes stock valuation (all-time qty) and in-range waste & stocktake variance values', () => {
    const stockItems: Row[] = [
      { id: 's1', name: 'เมล็ดกาแฟ', unit: 'g', avg_cost: 0.8, deleted_at: null },
      { id: 's2', name: 'พุดดิ้ง', unit: 'ชิ้น', avg_cost: 40, deleted_at: null },
    ]
    const movements: Row[] = [
      // Prior day movements: affect currentQty, NOT waste/stocktake in Dec 4 range
      { id: 'm0', stock_item_id: 's1', type: 'purchase', qty: 1000, unit_cost: 0.8, created_at: '2026-12-01T05:00:00Z' },
      { id: 'm1', stock_item_id: 's1', type: 'waste', qty: -50, unit_cost: 0.8, reason: 'เก่า', created_at: '2026-12-02T05:00:00Z' },
      // Dec 4 movements
      { id: 'm2', stock_item_id: 's2', type: 'purchase', qty: 10, unit_cost: 40, created_at: '2026-12-04T02:00:00Z' },
      { id: 'm3', stock_item_id: 's2', type: 'waste', qty: -2, unit_cost: null, reason: 'หมดอายุ', created_by: 'u-cashier', created_at: '2026-12-04T04:00:00Z' },
      { id: 'm4', stock_item_id: 's2', type: 'stocktake', qty: -1, unit_cost: null, reason: 'หาย 1 ชิ้น', created_by: 'u-owner', created_at: '2026-12-04T09:00:00Z' },
      { id: 'm5', stock_item_id: 's1', type: 'stocktake', qty: 25, unit_cost: 0.8, reason: 'นับเกิน', created_by: 'u-owner', created_at: '2026-12-04T09:05:00Z' },
    ]

    const rep = computeStockReport(stockItems, movements, { from: '2026-12-04', to: '2026-12-04' })
    expect(rep.items).toEqual([
      {
        stockItemId: 's2',
        stockName: 'พุดดิ้ง',
        unit: 'ชิ้น',
        currentQty: 7,
        avgCostBaht: 40,
        stockValueSatang: 28000,
        wasteQty: 2,
        wasteValueSatang: 8000,
        stocktakeDiffQty: -1,
        stocktakeDiffValueSatang: -4000,
      },
      {
        stockItemId: 's1',
        stockName: 'เมล็ดกาแฟ',
        unit: 'g',
        currentQty: 975,
        avgCostBaht: 0.8,
        stockValueSatang: 78000,
        wasteQty: 0,
        wasteValueSatang: 0,
        stocktakeDiffQty: 25,
        stocktakeDiffValueSatang: 2000,
      },
    ])
    expect(rep.wasteEvents).toHaveLength(1)
    expect(rep.stocktakeEvents).toHaveLength(2)
    expect(rep.totals).toEqual({
      totalStockValueSatang: 106000,
      totalWasteValueSatang: 8000,
      netStocktakeDiffValueSatang: -2000,
    })
  })

  it('filters staff audit report to void/cancel/discount actions and aggregates per-staff counts', () => {
    const orders: Row[] = [
      { id: 'o1', bill_no: 'A-261204-0001' },
      { id: 'o2', bill_no: 'A-261204-0002' },
    ]
    const logs: Row[] = [
      { id: 'a1', action: 'discount', ref_table: 'orders', ref_id: 'o1', amount: 15, reason: 'ลูกค้าประจำ', actor_id: 'u-cashier', created_at: '2026-12-04T03:00:00Z', detail: {} },
      { id: 'a2', action: 'void_line', ref_table: 'order_lines', ref_id: 'l9', amount: 55, reason: 'ทำหก', actor_id: 'u-cashier', created_at: '2026-12-04T04:00:00Z', detail: { order_id: 'o1', waste: true } },
      { id: 'a3', action: 'cancel_bill', ref_table: 'orders', ref_id: 'o2', amount: 120, reason: 'เปิดผิดโต๊ะ', actor_id: 'u-owner', created_at: '2026-12-04T05:00:00Z', detail: {} },
      { id: 'a4', action: 'void_bill', ref_table: 'orders', ref_id: 'o1', amount: 100, reason: 'คิดเงินผิด', actor_id: 'u-owner', created_at: '2026-12-04T06:00:00Z', detail: {} },
      // Non-report audit actions must be filtered out
      { id: 'a5', action: 'shift_close', ref_table: 'cash_shifts', ref_id: 'sh1', amount: 0, reason: 'ปิดกะ', actor_id: 'u-cashier', created_at: '2026-12-04T07:00:00Z' },
      { id: 'a6', action: 'stock_waste', ref_table: 'stock_movements', ref_id: 'm3', amount: 80, reason: 'หมดอายุ', actor_id: 'u-cashier', created_at: '2026-12-04T07:30:00Z' },
    ]

    const rep = computeStaffAuditReport(logs, PROFILES, orders, { from: '2026-12-04', to: '2026-12-04' })
    expect(rep.totals).toEqual({
      totalEvents: 4,
      voidBillCount: 1,
      voidLineCount: 1,
      cancelBillCount: 1,
      discountCount: 1,
    })
    expect(rep.events.map((e) => [e.id, e.actorName, e.billNo])).toEqual([
      ['a4', 'สมชาย', 'A-261204-0001'],
      ['a3', 'สมชาย', 'A-261204-0002'],
      ['a2', 'น้อย', 'A-261204-0001'],
      ['a1', 'น้อย', 'A-261204-0001'],
    ])
    expect(rep.staffSummary).toEqual([
      {
        actorId: 'u-cashier',
        actorName: 'น้อย',
        voidBillCount: 0,
        voidBillAmountSatang: 0,
        voidLineCount: 1,
        voidLineAmountSatang: 5500,
        cancelBillCount: 0,
        cancelBillAmountSatang: 0,
        discountCount: 1,
        discountAmountSatang: 1500,
        totalEvents: 2,
      },
      {
        actorId: 'u-owner',
        actorName: 'สมชาย',
        voidBillCount: 1,
        voidBillAmountSatang: 10000,
        voidLineCount: 0,
        voidLineAmountSatang: 0,
        cancelBillCount: 1,
        cancelBillAmountSatang: 12000,
        discountCount: 0,
        discountAmountSatang: 0,
        totalEvents: 2,
      },
    ])
  })

  it('exports CSV with UTF-8 BOM, Thai text, RFC 4180 quoting, and formula-injection neutralization', () => {
    const csv = exportRowsToCsv(
      ['=HEADER', 'เมนู', 'ยอดสุทธิ'],
      [
        ['=SUM(A1:A2)', 'ลาเต้, "เย็น"', 55],
        ['+cmd|calc', '-2+3', -100],
        ['@SUM(1,1)', ' =1+1', 0],
        ['\tTAB', '\rCR', 12.5],
      ],
    )

    expect(csv.startsWith('\uFEFF')).toBe(true)
    const lines = csv.slice(1).split('\r\n')
    expect(lines).toEqual([
      "'=HEADER,เมนู,ยอดสุทธิ",
      '\'=SUM(A1:A2),"ลาเต้, ""เย็น""",55',
      "'+cmd|calc,'-2+3,-100",
      '"\'@SUM(1,1)",\' =1+1,0',
      "'\tTAB,\"'\rCR\",12.5",
    ])
  })

  it('matches 0013 SQL RPC exact outputs on the shared 2026-06-15 fixture (TS/SQL parity)', () => {
    const profiles: Row[] = [
      { user_id: 'u-owner', display_name: 'เจ้าของ' },
      { user_id: 'u-cashier', display_name: 'แคชเชียร์' },
      { user_id: 'u-server', display_name: 'พนักงานเสิร์ฟ' },
    ]
    const shifts: Row[] = [
      {
        id: 'sh1',
        opened_by: 'u-cashier',
        opened_at: '2026-06-14T18:00:00Z',
        opening_cash: 2000,
        closed_by: 'u-owner',
        closed_at: '2026-06-15T14:00:00Z',
        counted_cash: 2115,
        deleted_at: null,
      },
    ]
    const orders: Row[] = [
      { id: 'o-paid', bill_no: 'RPT-0001', status: 'paid', discount_total: 25, total: 200, shift_id: 'sh1', opened_at: '2026-06-15T03:00:00Z', closed_at: '2026-06-15T04:00:00Z', deleted_at: null },
      { id: 'o-void', bill_no: 'RPT-0002', status: 'voided', discount_total: 0, total: 100, shift_id: 'sh1', opened_at: '2026-06-15T04:30:00Z', closed_at: '2026-06-15T05:00:00Z', deleted_at: null },
      { id: 'o-canc', bill_no: 'RPT-0003', status: 'cancelled', discount_total: 0, total: 85, shift_id: 'sh1', opened_at: '2026-06-15T06:30:00Z', closed_at: '2026-06-15T07:00:00Z', deleted_at: null },
    ]
    const payments: Row[] = [
      { id: 'p-c1', order_id: 'o-paid', method: 'cash', amount: 120, kind: 'payment', confirmed_by: 'u-cashier', created_at: '2026-06-15T04:00:00Z' },
      { id: 'p-p1', order_id: 'o-paid', method: 'promptpay', amount: 80, kind: 'payment', promptpay_ref: 'PP-101', confirmed_by: 'u-cashier', created_at: '2026-06-15T04:00:00Z' },
      { id: 'p-c2', order_id: 'o-void', method: 'cash', amount: 50, kind: 'payment', confirmed_by: 'u-cashier', created_at: '2026-06-15T05:00:00Z' },
      { id: 'p-p2', order_id: 'o-void', method: 'promptpay', amount: 50, kind: 'payment', promptpay_ref: 'PP-102', confirmed_by: 'u-cashier', created_at: '2026-06-15T05:00:00Z' },
      { id: 'r-c2', order_id: 'o-void', method: 'cash', amount: -50, kind: 'refund', confirmed_by: 'u-owner', created_at: '2026-06-15T06:00:00Z' },
      { id: 'r-p2', order_id: 'o-void', method: 'promptpay', amount: -50, kind: 'refund', confirmed_by: 'u-owner', created_at: '2026-06-15T06:00:00Z' },
    ]
    const categories: Row[] = [
      { id: 'c-coffee', name: 'กาแฟ' },
      { id: 'c-bakery', name: 'เบเกอรี่' },
    ]
    const stockItems: Row[] = [
      { id: 'si-r', name: 'ผงเอสเปรสโซ่', unit: 'g', avg_cost: 1 },
      { id: 'si-cake', name: 'ชีสเค้ก', unit: 'ชิ้น', avg_cost: 35 },
    ]
    const menuItems: Row[] = [
      { id: 'm-spec', category_id: 'c-coffee', name: 'เอสเปรสโซ่พิเศษ', kind: 'made', retail_stock_item_id: null, base_price: 60, active: true },
      { id: 'm-cake', category_id: 'c-bakery', name: 'ชีสเค้ก', kind: 'retail', retail_stock_item_id: 'si-cake', base_price: 85, active: true },
      { id: 'm-free', category_id: null, name: 'น้ำฟรี', kind: 'made', retail_stock_item_id: null, base_price: 0, active: true },
    ]
    const recipes: Row[] = [{ menu_item_id: 'm-spec', variant_id: null, stock_item_id: 'si-r', qty: 18 }]
    const modifierEffects: Row[] = [{ modifier_id: 'mod-r', stock_item_id: 'si-r', qty: 5 }]
    const lines: Row[] = [
      { id: 'l-spec', order_id: 'o-paid', menu_item_id: 'm-spec', variant_id: null, qty: 2, unit_price: 70, status: 'sent' },
      { id: 'l-cake', order_id: 'o-paid', menu_item_id: 'm-cake', variant_id: null, qty: 1, unit_price: 85, status: 'served' },
      { id: 'l-free', order_id: 'o-paid', menu_item_id: 'm-free', variant_id: null, qty: 1, unit_price: 0, status: 'served' },
      { id: 'l-void', order_id: 'o-paid', menu_item_id: 'm-spec', variant_id: null, qty: 1, unit_price: 60, status: 'voided' },
      { id: 'l-v-cake', order_id: 'o-void', menu_item_id: 'm-cake', variant_id: null, qty: 1, unit_price: 100, status: 'served' },
      { id: 'l-c-cake', order_id: 'o-canc', menu_item_id: 'm-cake', variant_id: null, qty: 1, unit_price: 85, status: 'voided' },
    ]
    const lineMods: Row[] = [{ id: 'olm-r', order_line_id: 'l-spec', modifier_id: 'mod-r' }]
    const day = { from: '2026-06-15', to: '2026-06-15' }

    const sales = computeSalesReport(orders, payments, profiles, day)
    expect(sales.dailyRows).toEqual([
      {
        saleDate: '2026-06-15',
        billCount: 1,
        grossSalesSatang: 32500,
        discountTotalSatang: 2500,
        netSalesSatang: 20000,
        cashNetSatang: 12000,
        promptpayNetSatang: 8000,
        voidRefundTotalSatang: 10000,
      },
    ])

    const shiftRep = computeShiftReport(shifts, orders, payments, profiles, day)
    expect(shiftRep.rows).toEqual([
      {
        shiftId: 'sh1',
        openedAt: '2026-06-14T18:00:00Z',
        closedAt: '2026-06-15T14:00:00Z',
        openedByName: 'แคชเชียร์',
        closedByName: 'เจ้าของ',
        openingCashSatang: 200000,
        cashSalesSatang: 17000,
        cashRefundsSatang: 5000,
        promptpayNetSatang: 8000,
        expectedCashSatang: 212000,
        countedCashSatang: 211500,
        cashDiffSatang: -500,
        billCount: 1,
      },
    ])

    const menuRep = computeMenuProfitReport(orders, lines, lineMods, menuItems, categories, recipes, modifierEffects, stockItems, day)
    expect(menuRep.rows).toEqual([
      { menuItemId: 'm-spec', menuName: 'เอสเปรสโซ่พิเศษ', categoryName: 'กาแฟ', qtySold: 2, revenueSatang: 14000, estCostSatang: 4600, grossProfitSatang: 9400, marginPct: 67.1 },
      { menuItemId: 'm-cake', menuName: 'ชีสเค้ก', categoryName: 'เบเกอรี่', qtySold: 1, revenueSatang: 8500, estCostSatang: 3500, grossProfitSatang: 5000, marginPct: 58.8 },
      { menuItemId: 'm-free', menuName: 'น้ำฟรี', categoryName: 'ไม่มีหมวดหมู่', qtySold: 1, revenueSatang: 0, estCostSatang: 0, grossProfitSatang: 0, marginPct: 0 },
    ])
  })
})
