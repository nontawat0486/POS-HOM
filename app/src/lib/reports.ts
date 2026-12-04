// Step 7 pure offline report engine (Rule #1 & #8: reads Dexie snapshots, integer-satang math).
// Mirrors the SQL RPCs in supabase/migrations/0013_reports.sql using Asia/Bangkok (UTC+7) dates.
import type { Row } from '../db/schema'
import { toSatang } from './money'
import { calcCashVarianceSatang, calcShiftSummary } from './orderCommands'
import { isPayment } from './payments'
import { calcServingIngredients, type ModifierEffectLike, type RecipeLike } from './stock'

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const FORMULA_INJECTION_RE = /^[\t\r ]*[=+\-@]|^[\t\r]/
const AUDIT_REPORT_ACTIONS = new Set(['void_bill', 'void_bill_duplicate', 'void_line', 'cancel_bill', 'discount'])

export type DatePreset = 'today' | 'yesterday' | '7d' | 'month'

export interface DateRange {
  from: string
  to: string
}

function formatUtcDateParts(ms: number): string {
  const d = new Date(ms)
  const y = String(d.getUTCFullYear())
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function addBangkokDays(dateIso: string, deltaDays: number): string {
  const [y, m, d] = dateIso.split('-').map(Number)
  return formatUtcDateParts(Date.UTC(y!, m! - 1, d! + deltaDays))
}

/** Converts an ISO timestamp or Date to Thailand (Asia/Bangkok, UTC+7) YYYY-MM-DD. */
export function toBangkokDateIso(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? formatUtcDateParts(value.getTime() + BANGKOK_OFFSET_MS) : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (DATE_ONLY_RE.test(trimmed)) return trimmed
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) return null
  return formatUtcDateParts(ms + BANGKOK_OFFSET_MS)
}

/** Returns inclusive YYYY-MM-DD preset bounds in Asia/Bangkok timezone. */
export function getDateRangePreset(preset: DatePreset, now: Date = new Date()): DateRange {
  const today = toBangkokDateIso(now) ?? formatUtcDateParts(Date.now() + BANGKOK_OFFSET_MS)
  switch (preset) {
    case 'today':
      return { from: today, to: today }
    case 'yesterday': {
      const y = addBangkokDays(today, -1)
      return { from: y, to: y }
    }
    case '7d':
      return { from: addBangkokDays(today, -6), to: today }
    case 'month':
      return { from: `${today.slice(0, 7)}-01`, to: today }
  }
}

function isInRange(ts: unknown, range: DateRange): boolean {
  const d = toBangkokDateIso(ts)
  return d !== null && d >= range.from && d <= range.to
}

function buildProfileNameMap(profiles: readonly Row[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const p of profiles) {
    const id = String(p.user_id ?? p.id ?? '').trim()
    if (!id) continue
    if (typeof p.display_name === 'string' && p.display_name.trim()) {
      map.set(id, p.display_name.trim())
    }
  }
  return map
}

function satangOrZero(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0
  return toSatang(raw as number | string)
}

function scaled100kToSatang(scaled: bigint): number {
  if (scaled >= 0n) return Number((scaled + 50_000n) / 100_000n)
  return -Number((-scaled + 50_000n) / 100_000n)
}

function roundQty(q: number): number {
  return Math.round(q * 1000) / 1000
}

// ---------------------------------------------------------------------------
// 1. Sales & PromptPay Reconciliation Report
// ---------------------------------------------------------------------------

export interface DailySalesRow {
  saleDate: string
  billCount: number
  grossSalesSatang: number
  discountTotalSatang: number
  netSalesSatang: number
  cashNetSatang: number
  promptpayNetSatang: number
  voidRefundTotalSatang: number
}

export interface PromptPayLedgerRow {
  id: string
  paidAt: string
  billNo: string
  orderStatus: string
  amountSatang: number
  promptpayRef: string | null
  isRefund: boolean
  receivedByName: string
}

export interface SalesReportResult {
  kpis: {
    billCount: number
    grossSalesSatang: number
    discountTotalSatang: number
    netSalesSatang: number
    cashNetSatang: number
    promptpayNetSatang: number
    voidRefundTotalSatang: number
    avgBillSatang: number
  }
  dailyRows: DailySalesRow[]
  promptpayLedger: PromptPayLedgerRow[]
}

export function computeSalesReport(
  orders: readonly Row[],
  payments: readonly Row[],
  profiles: readonly Row[],
  range: DateRange,
): SalesReportResult {
  const names = buildProfileNameMap(profiles)
  const scopedOrders = new Map<string, Row>()

  interface DailyAccum {
    billCount: number
    paymentTotalSatang: number
    discountTotalSatang: number
    cashNetSatang: number
    promptpayNetSatang: number
    voidRefundTotalSatang: number
  }
  const byDate = new Map<string, DailyAccum>()
  const ensureDay = (date: string): DailyAccum => {
    let day = byDate.get(date)
    if (!day) {
      day = {
        billCount: 0,
        paymentTotalSatang: 0,
        discountTotalSatang: 0,
        cashNetSatang: 0,
        promptpayNetSatang: 0,
        voidRefundTotalSatang: 0,
      }
      byDate.set(date, day)
    }
    return day
  }

  for (const o of orders) {
    if (o.deleted_at) continue
    if (o.status !== 'paid' && o.status !== 'voided') continue
    const id = String(o.id)
    scopedOrders.set(id, o)

    const d = toBangkokDateIso(o.closed_at ?? o.opened_at)
    if (!d || d < range.from || d > range.to) continue
    const bucket = ensureDay(d)
    if (o.status === 'paid') bucket.billCount += 1
    bucket.discountTotalSatang += satangOrZero(o.discount_total)
  }

  const promptpayLedger: PromptPayLedgerRow[] = []

  for (const p of payments) {
    const order = scopedOrders.get(String(p.order_id))
    if (!order) continue
    const d = toBangkokDateIso(p.created_at)
    if (!d || d < range.from || d > range.to) continue

    const amt = satangOrZero(p.amount)
    const refund = !isPayment(p)
    const bucket = ensureDay(d)

    if (refund) bucket.voidRefundTotalSatang += -amt
    else bucket.paymentTotalSatang += amt

    if (p.method === 'cash') {
      bucket.cashNetSatang += amt
    } else if (p.method === 'promptpay') {
      bucket.promptpayNetSatang += amt
      const refRaw = typeof p.promptpay_ref === 'string' ? p.promptpay_ref.trim() : ''
      promptpayLedger.push({
        id: String(p.id),
        paidAt: String(p.created_at ?? ''),
        billNo: String(order.bill_no ?? ''),
        orderStatus: String(order.status ?? ''),
        amountSatang: amt,
        promptpayRef: refRaw || null,
        isRefund: refund,
        receivedByName: names.get(String(p.confirmed_by ?? '')) ?? '',
      })
    }
  }

  const dailyRows: DailySalesRow[] = [...byDate.entries()]
    .map(([saleDate, b]) => ({
      saleDate,
      billCount: b.billCount,
      grossSalesSatang: b.paymentTotalSatang + b.discountTotalSatang,
      discountTotalSatang: b.discountTotalSatang,
      netSalesSatang: b.cashNetSatang + b.promptpayNetSatang,
      cashNetSatang: b.cashNetSatang,
      promptpayNetSatang: b.promptpayNetSatang,
      voidRefundTotalSatang: b.voidRefundTotalSatang,
    }))
    .sort((a, b) => b.saleDate.localeCompare(a.saleDate))

  promptpayLedger.sort((a, b) => b.paidAt.localeCompare(a.paidAt) || b.id.localeCompare(a.id))

  let billCount = 0
  let grossSalesSatang = 0
  let discountTotalSatang = 0
  let netSalesSatang = 0
  let cashNetSatang = 0
  let promptpayNetSatang = 0
  let voidRefundTotalSatang = 0
  for (const r of dailyRows) {
    billCount += r.billCount
    grossSalesSatang += r.grossSalesSatang
    discountTotalSatang += r.discountTotalSatang
    netSalesSatang += r.netSalesSatang
    cashNetSatang += r.cashNetSatang
    promptpayNetSatang += r.promptpayNetSatang
    voidRefundTotalSatang += r.voidRefundTotalSatang
  }

  return {
    kpis: {
      billCount,
      grossSalesSatang,
      discountTotalSatang,
      netSalesSatang,
      cashNetSatang,
      promptpayNetSatang,
      voidRefundTotalSatang,
      avgBillSatang: billCount > 0 ? Math.round(netSalesSatang / billCount) : 0,
    },
    dailyRows,
    promptpayLedger,
  }
}

// ---------------------------------------------------------------------------
// 2. Shift Summary Report
// ---------------------------------------------------------------------------

export interface ShiftReportRow {
  shiftId: string
  openedAt: string
  closedAt: string | null
  openedByName: string
  closedByName: string | null
  openingCashSatang: number
  cashSalesSatang: number
  cashRefundsSatang: number
  promptpayNetSatang: number
  expectedCashSatang: number
  countedCashSatang: number | null
  cashDiffSatang: number | null
  billCount: number
}

export interface ShiftReportResult {
  rows: ShiftReportRow[]
  totals: {
    shiftCount: number
    billCount: number
    cashSalesSatang: number
    cashRefundsSatang: number
    promptpayNetSatang: number
    cashDiffSatang: number
  }
}

export function computeShiftReport(
  shifts: readonly Row[],
  orders: readonly Row[],
  payments: readonly Row[],
  profiles: readonly Row[],
  range: DateRange,
): ShiftReportResult {
  const names = buildProfileNameMap(profiles)
  const activeOrders = orders.filter((o) => !o.deleted_at)
  const orderById = new Map(activeOrders.map((o) => [String(o.id), o]))
  const activePayments = payments.filter((p) => orderById.has(String(p.order_id)))

  const rows: ShiftReportRow[] = []

  for (const sh of shifts) {
    if (sh.deleted_at || !isInRange(sh.opened_at, range)) continue
    const openedAt = String(sh.opened_at ?? '')
    const closedAt = sh.closed_at ? String(sh.closed_at) : null

    const inWindow = (iso: unknown): boolean => {
      if (typeof iso !== 'string' || !iso) return false
      if (openedAt && iso < openedAt) return false
      if (closedAt && iso > closedAt) return false
      return true
    }

    const paymentsForShift = activePayments.filter((p) => {
      if (!isPayment(p)) return inWindow(p.created_at)
      const o = orderById.get(String(p.order_id))
      if (o?.shift_id) return o.shift_id === sh.id
      return inWindow(p.created_at)
    })
    const summary = calcShiftSummary(sh, activeOrders, paymentsForShift)

    const paidOrderIdsInWindow = new Set<string>()
    for (const p of paymentsForShift) {
      if (isPayment(p) && inWindow(p.created_at)) paidOrderIdsInWindow.add(String(p.order_id))
    }
    let billCount = 0
    for (const o of activeOrders) {
      if (o.status !== 'paid') continue
      const oid = String(o.id)
      if (o.shift_id === sh.id || (!o.shift_id && paidOrderIdsInWindow.has(oid))) billCount += 1
    }

    const countedCashSatang =
      sh.counted_cash !== null && sh.counted_cash !== undefined ? toSatang(sh.counted_cash as number | string) : null
    const cashDiffSatang =
      countedCashSatang !== null ? calcCashVarianceSatang(summary.expectedCashSatang, countedCashSatang) : null

    rows.push({
      shiftId: String(sh.id),
      openedAt,
      closedAt,
      openedByName: names.get(String(sh.opened_by ?? '')) ?? '',
      closedByName: sh.closed_by ? (names.get(String(sh.closed_by)) ?? '') : null,
      openingCashSatang: summary.openingCashSatang,
      cashSalesSatang: summary.cashSalesSatang,
      cashRefundsSatang: -summary.cashRefundSatang,
      promptpayNetSatang: summary.netPromptPaySatang,
      expectedCashSatang: summary.expectedCashSatang,
      countedCashSatang,
      cashDiffSatang,
      billCount,
    })
  }

  rows.sort((a, b) => b.openedAt.localeCompare(a.openedAt) || b.shiftId.localeCompare(a.shiftId))

  let billCount = 0
  let cashSalesSatang = 0
  let cashRefundsSatang = 0
  let promptpayNetSatang = 0
  let cashDiffSatang = 0
  for (const r of rows) {
    billCount += r.billCount
    cashSalesSatang += r.cashSalesSatang
    cashRefundsSatang += r.cashRefundsSatang
    promptpayNetSatang += r.promptpayNetSatang
    cashDiffSatang += r.cashDiffSatang ?? 0
  }

  return {
    rows,
    totals: {
      shiftCount: rows.length,
      billCount,
      cashSalesSatang,
      cashRefundsSatang,
      promptpayNetSatang,
      cashDiffSatang,
    },
  }
}

// ---------------------------------------------------------------------------
// 3. Menu Sales & Gross Profit Report
// ---------------------------------------------------------------------------

export interface MenuProfitRow {
  menuItemId: string
  menuName: string
  categoryName: string
  qtySold: number
  revenueSatang: number
  estCostSatang: number
  grossProfitSatang: number
  marginPct: number
}

export interface UnsoldMenuItemRow {
  menuItemId: string
  menuName: string
  categoryName: string
  basePriceSatang: number
}

export interface MenuProfitReportResult {
  rows: MenuProfitRow[]
  unsoldItems: UnsoldMenuItemRow[]
  totals: {
    qtySold: number
    revenueSatang: number
    estCostSatang: number
    grossProfitSatang: number
    marginPct: number
  }
}

export function computeMenuProfitReport(
  orders: readonly Row[],
  lines: readonly Row[],
  lineModifiers: readonly Row[],
  menuItems: readonly Row[],
  categories: readonly Row[],
  recipes: readonly Row[],
  modifierEffects: readonly Row[],
  stockItems: readonly Row[],
  range: DateRange,
): MenuProfitReportResult {
  const paidOrderIds = new Set<string>()
  for (const o of orders) {
    if (o.deleted_at || o.status !== 'paid') continue
    if (isInRange(o.closed_at ?? o.opened_at, range)) paidOrderIds.add(String(o.id))
  }

  const catNameById = new Map<string, string>()
  for (const c of categories) catNameById.set(String(c.id), String(c.name ?? ''))

  const menuById = new Map<string, Row>()
  for (const m of menuItems) menuById.set(String(m.id), m)

  const stockCost10kById = new Map<string, bigint>()
  for (const s of stockItems) {
    const cost = Number(s.avg_cost ?? 0)
    const scaled = Number.isFinite(cost) ? BigInt(Math.round(cost * 10000)) : 0n
    stockCost10kById.set(String(s.id), scaled)
  }

  const modIdsByLine = new Map<string, string[]>()
  for (const lm of lineModifiers) {
    if (lm.deleted_at) continue
    const lid = String(lm.order_line_id)
    const list = modIdsByLine.get(lid)
    const mid = String(lm.modifier_id)
    if (list) list.push(mid)
    else modIdsByLine.set(lid, [mid])
  }

  const typedRecipes: RecipeLike[] = recipes.map((r) => ({
    menu_item_id: String(r.menu_item_id),
    variant_id: (r.variant_id as string | null) ?? null,
    stock_item_id: String(r.stock_item_id),
    qty: Number(r.qty),
    deleted_at: (r.deleted_at as string | null) ?? null,
  }))

  const typedEffects: ModifierEffectLike[] = modifierEffects.map((ef) => ({
    modifier_id: String(ef.modifier_id),
    stock_item_id: String(ef.stock_item_id),
    qty: Number(ef.qty),
    deleted_at: (ef.deleted_at as string | null) ?? null,
  }))

  const accByMenu = new Map<
    string,
    { menuName: string; categoryName: string; qtySold: number; revenueSatang: number; costScaled100k: bigint }
  >()

  for (const l of lines) {
    if (l.deleted_at || l.status === 'voided') continue
    if (!paidOrderIds.has(String(l.order_id))) continue

    const menuId = String(l.menu_item_id)
    const menu = menuById.get(menuId)
    if (!menu) continue

    const qty = Number(l.qty) || 0
    if (qty <= 0) continue

    const unitPriceSatang = satangOrZero(l.unit_price)
    const lineRevenue = qty * unitPriceSatang

    let bucket = accByMenu.get(menuId)
    if (!bucket) {
      const catId = typeof menu.category_id === 'string' ? menu.category_id : null
      bucket = {
        menuName: String(menu.name ?? ''),
        categoryName: (catId ? catNameById.get(catId) : null) || 'ไม่มีหมวดหมู่',
        qtySold: 0,
        revenueSatang: 0,
        costScaled100k: 0n,
      }
      accByMenu.set(menuId, bucket)
    }

    bucket.qtySold += qty
    bucket.revenueSatang += lineRevenue

    const perServing = calcServingIngredients(
      {
        id: menuId,
        kind: menu.kind === 'retail' ? 'retail' : 'made',
        retail_stock_item_id: (menu.retail_stock_item_id as string | null) ?? null,
      },
      typedRecipes,
      (l.variant_id as string | null) ?? null,
      typedEffects,
      modIdsByLine.get(String(l.id)) ?? [],
    )

    for (const [stockId, perUnitQty] of perServing) {
      if (perUnitQty <= 0) continue
      const netMilli = BigInt(Math.round(perUnitQty * 1000)) * BigInt(qty)
      const cost10k = stockCost10kById.get(stockId) ?? 0n
      bucket.costScaled100k += netMilli * cost10k
    }
  }

  const rows: MenuProfitRow[] = [...accByMenu.entries()]
    .map(([menuItemId, b]) => {
      const estCostSatang = scaled100kToSatang(b.costScaled100k)
      const grossProfitSatang = b.revenueSatang - estCostSatang
      const marginPct = b.revenueSatang <= 0 ? 0 : Math.round((grossProfitSatang / b.revenueSatang) * 1000) / 10
      return {
        menuItemId,
        menuName: b.menuName,
        categoryName: b.categoryName,
        qtySold: b.qtySold,
        revenueSatang: b.revenueSatang,
        estCostSatang,
        grossProfitSatang,
        marginPct,
      }
    })
    .sort((a, b) => b.revenueSatang - a.revenueSatang || b.qtySold - a.qtySold || a.menuName.localeCompare(b.menuName, 'th'))

  const unsoldItems: UnsoldMenuItemRow[] = menuItems
    .filter((m) => !m.deleted_at && m.active !== false && !accByMenu.has(String(m.id)))
    .map((m) => {
      const catId = typeof m.category_id === 'string' ? m.category_id : null
      return {
        menuItemId: String(m.id),
        menuName: String(m.name ?? ''),
        categoryName: (catId ? catNameById.get(catId) : null) || 'ไม่มีหมวดหมู่',
        basePriceSatang: satangOrZero(m.base_price),
      }
    })
    .sort((a, b) => a.menuName.localeCompare(b.menuName, 'th'))

  let totalQty = 0
  let totalRev = 0
  let totalCost = 0
  for (const r of rows) {
    totalQty += r.qtySold
    totalRev += r.revenueSatang
    totalCost += r.estCostSatang
  }
  const totalProfit = totalRev - totalCost
  const overallMarginPct = totalRev <= 0 ? 0 : Math.round((totalProfit / totalRev) * 1000) / 10

  return {
    rows,
    unsoldItems,
    totals: {
      qtySold: totalQty,
      revenueSatang: totalRev,
      estCostSatang: totalCost,
      grossProfitSatang: totalProfit,
      marginPct: overallMarginPct,
    },
  }
}

// ---------------------------------------------------------------------------
// 4. Stock Valuation, Waste & Stocktake Variance Report
// ---------------------------------------------------------------------------

export interface StockValuationRow {
  stockItemId: string
  stockName: string
  unit: string
  currentQty: number
  avgCostBaht: number
  stockValueSatang: number
  wasteQty: number
  wasteValueSatang: number
  stocktakeDiffQty: number
  stocktakeDiffValueSatang: number
}

export interface StockWasteEvent {
  id: string
  createdAt: string
  stockItemId: string
  stockName: string
  unit: string
  qty: number
  unitCostBaht: number
  valueSatang: number
  reason: string | null
  createdBy: string | null
}

export interface StocktakeVarianceEvent {
  id: string
  createdAt: string
  stockItemId: string
  stockName: string
  unit: string
  diffQty: number
  unitCostBaht: number
  diffValueSatang: number
  reason: string | null
  createdBy: string | null
}

export interface StockReportResult {
  items: StockValuationRow[]
  wasteEvents: StockWasteEvent[]
  stocktakeEvents: StocktakeVarianceEvent[]
  totals: {
    totalStockValueSatang: number
    totalWasteValueSatang: number
    netStocktakeDiffValueSatang: number
  }
}

export function computeStockReport(
  stockItems: readonly Row[],
  movements: readonly Row[],
  range: DateRange,
): StockReportResult {
  const itemById = new Map<string, Row>()
  const accById = new Map<
    string,
    {
      currentMilli: number
      wasteMilli: number
      wasteScaled100k: bigint
      stocktakeMilli: number
      stocktakeScaled100k: bigint
    }
  >()

  for (const si of stockItems) {
    if (si.deleted_at) continue
    const id = String(si.id)
    itemById.set(id, si)
    accById.set(id, {
      currentMilli: 0,
      wasteMilli: 0,
      wasteScaled100k: 0n,
      stocktakeMilli: 0,
      stocktakeScaled100k: 0n,
    })
  }

  const wasteEvents: StockWasteEvent[] = []
  const stocktakeEvents: StocktakeVarianceEvent[] = []

  for (const m of movements) {
    const id = String(m.stock_item_id)
    const si = itemById.get(id)
    const acc = accById.get(id)
    if (!si || !acc) continue

    const qty = Number(m.qty) || 0
    const deltaMilli = Math.round(qty * 1000)
    acc.currentMilli += deltaMilli

    if (!isInRange(m.created_at, range)) continue

    const fallbackCost = Number(si.avg_cost ?? 0) || 0
    const rawCost = m.unit_cost !== null && m.unit_cost !== undefined ? Number(m.unit_cost) : fallbackCost
    const unitCostBaht = Number.isFinite(rawCost) ? rawCost : 0
    const cost10k = BigInt(Math.round(unitCostBaht * 10000))

    if (m.type === 'waste') {
      const absMilli = Math.abs(deltaMilli)
      const valScaled = BigInt(absMilli) * cost10k
      acc.wasteMilli += absMilli
      acc.wasteScaled100k += valScaled
      wasteEvents.push({
        id: String(m.id ?? ''),
        createdAt: String(m.created_at ?? ''),
        stockItemId: id,
        stockName: String(si.name ?? ''),
        unit: String(si.unit ?? ''),
        qty: absMilli / 1000,
        unitCostBaht,
        valueSatang: scaled100kToSatang(valScaled),
        reason: typeof m.reason === 'string' && m.reason.trim() ? m.reason.trim() : null,
        createdBy: typeof m.created_by === 'string' ? m.created_by : null,
      })
    } else if (m.type === 'stocktake') {
      const valScaled = BigInt(deltaMilli) * cost10k
      acc.stocktakeMilli += deltaMilli
      acc.stocktakeScaled100k += valScaled
      stocktakeEvents.push({
        id: String(m.id ?? ''),
        createdAt: String(m.created_at ?? ''),
        stockItemId: id,
        stockName: String(si.name ?? ''),
        unit: String(si.unit ?? ''),
        diffQty: deltaMilli / 1000,
        unitCostBaht,
        diffValueSatang: scaled100kToSatang(valScaled),
        reason: typeof m.reason === 'string' && m.reason.trim() ? m.reason.trim() : null,
        createdBy: typeof m.created_by === 'string' ? m.created_by : null,
      })
    }
  }

  const items: StockValuationRow[] = [...accById.entries()]
    .map(([id, acc]) => {
      const si = itemById.get(id)!
      const avgCostBaht = Number(si.avg_cost ?? 0) || 0
      const cost10k = BigInt(Math.round(avgCostBaht * 10000))
      const stockValueSatang = scaled100kToSatang(BigInt(acc.currentMilli) * cost10k)
      return {
        stockItemId: id,
        stockName: String(si.name ?? ''),
        unit: String(si.unit ?? ''),
        currentQty: roundQty(acc.currentMilli / 1000),
        avgCostBaht,
        stockValueSatang,
        wasteQty: roundQty(acc.wasteMilli / 1000),
        wasteValueSatang: scaled100kToSatang(acc.wasteScaled100k),
        stocktakeDiffQty: roundQty(acc.stocktakeMilli / 1000),
        stocktakeDiffValueSatang: scaled100kToSatang(acc.stocktakeScaled100k),
      }
    })
    .sort((a, b) => a.stockName.localeCompare(b.stockName, 'th'))

  wasteEvents.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  stocktakeEvents.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))

  let totalStockValueSatang = 0
  let totalWasteValueSatang = 0
  let netStocktakeDiffValueSatang = 0
  for (const item of items) {
    totalStockValueSatang += item.stockValueSatang
    totalWasteValueSatang += item.wasteValueSatang
    netStocktakeDiffValueSatang += item.stocktakeDiffValueSatang
  }

  return {
    items,
    wasteEvents,
    stocktakeEvents,
    totals: {
      totalStockValueSatang,
      totalWasteValueSatang,
      netStocktakeDiffValueSatang,
    },
  }
}

// ---------------------------------------------------------------------------
// 5. Staff Audit Report (Void / Cancel / Discount)
// ---------------------------------------------------------------------------

export interface StaffAuditEvent {
  id: string
  createdAt: string
  actorId: string | null
  actorName: string
  action: string
  targetTable: string | null
  targetId: string | null
  billNo: string | null
  amountSatang: number | null
  reason: string | null
  detail: Record<string, unknown> | null
}

export interface StaffAuditSummaryRow {
  actorId: string
  actorName: string
  voidBillCount: number
  voidBillAmountSatang: number
  voidLineCount: number
  voidLineAmountSatang: number
  cancelBillCount: number
  cancelBillAmountSatang: number
  discountCount: number
  discountAmountSatang: number
  totalEvents: number
}

export interface StaffAuditReportResult {
  staffSummary: StaffAuditSummaryRow[]
  events: StaffAuditEvent[]
  totals: {
    totalEvents: number
    voidBillCount: number
    voidLineCount: number
    cancelBillCount: number
    discountCount: number
  }
}

export function computeStaffAuditReport(
  auditLogs: readonly Row[],
  profiles: readonly Row[],
  orders: readonly Row[],
  range: DateRange,
): StaffAuditReportResult {
  const names = buildProfileNameMap(profiles)
  const billNoByOrderId = new Map<string, string>()
  for (const o of orders) {
    if (o.id && typeof o.bill_no === 'string') billNoByOrderId.set(String(o.id), o.bill_no)
  }

  const events: StaffAuditEvent[] = []
  const byActor = new Map<string, StaffAuditSummaryRow>()

  for (const a of auditLogs) {
    const action = String(a.action ?? '')
    if (!AUDIT_REPORT_ACTIONS.has(action)) continue
    if (!isInRange(a.created_at, range)) continue

    const actorId = typeof a.actor_id === 'string' && a.actor_id ? a.actor_id : null
    const actorName = actorId ? (names.get(actorId) ?? '') : ''
    const detail =
      a.detail && typeof a.detail === 'object' && !Array.isArray(a.detail)
        ? (a.detail as Record<string, unknown>)
        : null
    const targetTable = typeof a.ref_table === 'string' ? a.ref_table : null
    const targetId = typeof a.ref_id === 'string' ? a.ref_id : null

    const orderIdForBill =
      targetTable === 'orders'
        ? targetId
        : detail && typeof detail.order_id === 'string'
          ? detail.order_id
          : null
    const billNo = orderIdForBill ? (billNoByOrderId.get(orderIdForBill) ?? null) : null

    const amountSatang =
      a.amount !== null && a.amount !== undefined && a.amount !== '' ? toSatang(a.amount as number | string) : null

    events.push({
      id: String(a.id ?? ''),
      createdAt: String(a.created_at ?? ''),
      actorId,
      actorName,
      action,
      targetTable,
      targetId,
      billNo,
      amountSatang,
      reason: typeof a.reason === 'string' && a.reason.trim() ? a.reason.trim() : null,
      detail,
    })

    const summaryKey = actorId ?? '__unknown__'
    let s = byActor.get(summaryKey)
    if (!s) {
      s = {
        actorId: actorId ?? '',
        actorName: actorName || 'ไม่ระบุผู้ทำ',
        voidBillCount: 0,
        voidBillAmountSatang: 0,
        voidLineCount: 0,
        voidLineAmountSatang: 0,
        cancelBillCount: 0,
        cancelBillAmountSatang: 0,
        discountCount: 0,
        discountAmountSatang: 0,
        totalEvents: 0,
      }
      byActor.set(summaryKey, s)
    }

    s.totalEvents += 1
    const absAmt = amountSatang ?? 0
    if (action === 'void_bill') {
      s.voidBillCount += 1
      s.voidBillAmountSatang += absAmt
    } else if (action === 'void_line') {
      s.voidLineCount += 1
      s.voidLineAmountSatang += absAmt
    } else if (action === 'cancel_bill') {
      s.cancelBillCount += 1
      s.cancelBillAmountSatang += absAmt
    } else if (action === 'discount') {
      s.discountCount += 1
      s.discountAmountSatang += absAmt
    }
  }

  events.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))

  const staffSummary = [...byActor.values()].sort(
    (a, b) => b.totalEvents - a.totalEvents || a.actorName.localeCompare(b.actorName, 'th'),
  )

  let voidBillCount = 0
  let voidLineCount = 0
  let cancelBillCount = 0
  let discountCount = 0
  for (const s of staffSummary) {
    voidBillCount += s.voidBillCount
    voidLineCount += s.voidLineCount
    cancelBillCount += s.cancelBillCount
    discountCount += s.discountCount
  }

  return {
    staffSummary,
    events,
    totals: {
      totalEvents: events.length,
      voidBillCount,
      voidLineCount,
      cancelBillCount,
      discountCount,
    },
  }
}

// ---------------------------------------------------------------------------
// 6. CSV Export (UTF-8 BOM + Formula-Injection Neutralization)
// ---------------------------------------------------------------------------

function formatCsvCell(cell: string | number): string {
  if (typeof cell === 'number') {
    return Number.isFinite(cell) ? String(cell) : ''
  }
  let text = String(cell ?? '')
  if (FORMULA_INJECTION_RE.test(text)) {
    text = `'${text}`
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

/**
 * Formats table rows as UTF-8 BOM CSV for Thai Excel compatibility and neutralizes
 * leading formula characters (`=`, `+`, `-`, `@`, tab, CR) on string cells.
 */
export function exportRowsToCsv(headers: string[], rows: (string | number)[][]): string {
  const lines = [headers.map(formatCsvCell).join(','), ...rows.map((r) => r.map(formatCsvCell).join(','))]
  return `\uFEFF${lines.join('\r\n')}`
}
