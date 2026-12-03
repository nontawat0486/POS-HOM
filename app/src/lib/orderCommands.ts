// Step 4 offline-first command builders & kitchen batch helper (BILL_LIFECYCLE 5.3-5.5, Q1-Q9).
// Uses the same QueuedCommand + CommandUndo pattern as voidBill.ts; all money is integer satang.
import { queueCommand, saveRows, type BatchItem, type WriteCtx } from '../db/repo'
import type { CommandUndo, DeviceInfo, PosDB, Row, Store } from '../db/schema'
import { rowRef } from '../db/tables'
import { buildStationPrintJobsForSend } from '../features/kds/kds'
import { toBaht, toSatang } from './money'
import { expectedCashSatang, isPayment } from './payments'
import { buildSaleMovementsForLine, buildSaleReturnMovements, type ModifierEffectLike, type RecipeLike, type StockMenuItemLike } from './stock'
import { uuidv7 } from './uuid'
import type { QueuedCommand } from './voidBill'

export interface OrderTotals {
  subtotalSatang: number
  discountSatang: number
  netTotalSatang: number
  activeLines: Row[]
  newLines: Row[]
}

/** Computes active subtotal, discount, and net bill total in integer satang from order lines. */
export function calcOrderTotalsSatang(
  lines: readonly Row[],
  discountTotal: number | string | null | undefined,
): OrderTotals {
  const activeLines = lines.filter((l) => l.status !== 'voided' && !l.deleted_at)
  const newLines = activeLines.filter((l) => l.status === 'new')
  let subtotalSatang = 0
  for (const l of activeLines) {
    subtotalSatang += Number(l.qty) * toSatang(l.unit_price as number | string)
  }
  const discountSatang = discountTotal ? toSatang(discountTotal) : 0
  return {
    subtotalSatang,
    discountSatang,
    netTotalSatang: Math.max(0, subtotalSatang - discountSatang),
    activeLines,
    newLines,
  }
}

export interface PaymentEntryInput {
  method: 'cash' | 'promptpay'
  amountSatang: number
  tenderedSatang?: number
  promptpayRef?: string
}

export interface PayBillInput {
  order: Row
  lines: readonly Row[]
  existingPayments?: readonly Row[]
  payments: readonly PaymentEntryInput[]
  actorId: string
  deviceId: string | null
  now?: Date
}

/** Builds an atomic `pay_bill` command (single or split payment, Q8/Q9). */
export function buildPayBillCommand(input: PayBillInput): QueuedCommand {
  const { order, lines, actorId } = input
  if (order.status !== 'open') throw new Error('บิลนี้ปิดไปแล้ว ชำระไม่ได้')
  if ((input.existingPayments ?? []).some((p) => p.order_id === order.id && isPayment(p))) {
    throw new Error('บิลนี้มีการรับเงินแล้ว')
  }

  const { activeLines, newLines, netTotalSatang } = calcOrderTotalsSatang(
    lines.filter((l) => l.order_id === order.id),
    order.discount_total as number | string | undefined,
  )
  if (activeLines.length === 0) throw new Error('บิลนี้ยังไม่มีรายการอาหาร ชำระเงินไม่ได้')
  if (newLines.length > 0) {
    throw new Error('ยังมีรายการที่ยังไม่ส่งเข้าครัว กรุณาส่งเข้าครัวหรือลบออกก่อนรับชำระเงิน')
  }

  let paySum = 0
  for (const p of input.payments) {
    if (!Number.isInteger(p.amountSatang) || p.amountSatang <= 0) {
      throw new Error('ยอดรับชำระต้องมากกว่า 0')
    }
    if (p.method === 'cash' && p.tenderedSatang !== undefined) {
      if (!Number.isInteger(p.tenderedSatang) || p.tenderedSatang < p.amountSatang) {
        throw new Error('เงินสดที่รับมาน้อยกว่ายอดชำระ')
      }
    }
    paySum += p.amountSatang
  }
  if (netTotalSatang > 0 && input.payments.length === 0) {
    throw new Error('กรุณาระบุยอดรับชำระ')
  }
  if (paySum !== netTotalSatang) {
    throw new Error('ยอดรับชำระไม่ตรงกับยอดบิล')
  }

  const at = (input.now ?? new Date()).toISOString()
  const paymentRows: Row[] = input.payments.map((p) => ({
    id: uuidv7(),
    store_id: order.store_id,
    order_id: order.id,
    method: p.method,
    amount: toBaht(p.amountSatang),
    tendered: p.method === 'cash' && p.tenderedSatang !== undefined ? toBaht(p.tenderedSatang) : null,
    promptpay_ref: p.promptpayRef?.trim() || null,
    kind: 'payment',
    confirmed_by: actorId,
    created_at: at,
  }))

  const cmd: Row = {
    id: uuidv7(),
    type: 'pay_bill',
    store_id: order.store_id,
    device_id: input.deviceId,
    actor_id: actorId,
    created_at: at,
    order_id: order.id,
    expected_total: toBaht(netTotalSatang),
    payments: paymentRows.map((r) => ({
      id: r.id,
      method: r.method,
      amount: r.amount,
      tendered: r.tendered,
      promptpay_ref: r.promptpay_ref,
    })),
  }

  return {
    cmd,
    parents: lines.filter((l) => l.order_id === order.id).map((l) => rowRef('order_lines', String(l.id))),
    effects: [
      {
        table: 'orders',
        row: {
          ...order,
          status: 'paid',
          total: toBaht(netTotalSatang),
          closed_at: order.closed_at ?? at,
        },
      },
      ...paymentRows.map((row) => ({ table: 'payments', row })),
    ],
    undo: {
      put: [{ table: 'orders', row: order }],
      del: paymentRows.map((r) => ({ table: 'payments', key: String(r.id) })),
    },
  }
}

export interface CancelBillInput {
  order: Row
  lines: readonly Row[]
  payments: readonly Row[]
  saleMovements: readonly Row[]
  reason: string
  actorId: string
  deviceId: string | null
  now?: Date
}

/** Builds a `cancel_bill` command (Q1: C/O only, unpaid open bill, required reason). */
export function buildCancelBillCommand(input: CancelBillInput): QueuedCommand {
  const { order, actorId } = input
  const reason = input.reason.trim()
  if (order.status !== 'open') throw new Error('ยกเลิกได้เฉพาะบิลที่เปิดอยู่')
  if (!reason) throw new Error('กรุณาระบุเหตุผลในการยกเลิกบิล')
  if (input.payments.some((p) => p.order_id === order.id && isPayment(p))) {
    throw new Error('บิลนี้รับเงินแล้ว ยกเลิกไม่ได้')
  }

  const at = (input.now ?? new Date()).toISOString()
  const activeLines = input.lines.filter(
    (l) => l.order_id === order.id && l.status !== 'voided' && !l.deleted_at,
  )
  const updatedLines: Row[] = activeLines.map((l) => ({ ...l, status: 'voided' }))

  const returnMovements: Row[] = []
  const returnPairs: { sale_id: unknown; return_id: unknown }[] = []
  for (const l of activeLines) {
    if (l.status !== 'sent') continue
    const lineSales = input.saleMovements.filter(
      (m) => m.ref_table === 'order_lines' && m.ref_id === l.id && m.type === 'sale' && Number(m.qty) < 0,
    )
    const rets = buildSaleReturnMovements({ saleMovements: lineSales, reason, actorId, now: at })
    for (let i = 0; i < lineSales.length; i++) {
      returnMovements.push(rets[i]!)
      returnPairs.push({ sale_id: lineSales[i]!.id, return_id: rets[i]!.id })
    }
  }

  const cmd: Row = {
    id: uuidv7(),
    type: 'cancel_bill',
    store_id: order.store_id,
    device_id: input.deviceId,
    actor_id: actorId,
    created_at: at,
    order_id: order.id,
    reason,
    return_movements: returnPairs,
  }

  return {
    cmd,
    parents: activeLines.map((l) => rowRef('order_lines', String(l.id))),
    effects: [
      { table: 'orders', row: { ...order, status: 'cancelled', closed_at: order.closed_at ?? at } },
      ...updatedLines.map((row) => ({ table: 'order_lines', row })),
      ...returnMovements.map((row) => ({ table: 'stock_movements', row })),
    ],
    undo: {
      put: [
        { table: 'orders', row: order },
        ...activeLines.map((row) => ({ table: 'order_lines', row })),
      ],
      del: returnMovements.map((r) => ({ table: 'stock_movements', key: String(r.id) })),
    },
  }
}

export interface VoidLineInput {
  order: Row
  line: Row
  saleMovements: readonly Row[]
  reason: string
  actorId: string
  deviceId: string | null
  now?: Date
}

/** Builds a `void_line` command (Q4/Q5/Q6). Optimistically returns stock only when line is `sent`. */
export function buildVoidLineCommand(input: VoidLineInput): QueuedCommand {
  const { order, line, actorId } = input
  const reason = input.reason.trim()
  if (order.status !== 'open') throw new Error('บิลนี้ปิดไปแล้ว แก้ไขรายการไม่ได้')
  if (line.order_id !== order.id) throw new Error('รายการนี้ไม่อยู่ในบิลที่เลือก')
  if (line.status === 'voided' || line.deleted_at) throw new Error('รายการนี้ถูกยกเลิกไปแล้ว')
  if (line.status !== 'new' && !reason) throw new Error('กรุณาระบุเหตุผลในการยกเลิกรายการ')

  const at = (input.now ?? new Date()).toISOString()
  const sentSales =
    line.status === 'sent'
      ? input.saleMovements.filter(
          (m) => m.ref_table === 'order_lines' && m.ref_id === line.id && m.type === 'sale' && Number(m.qty) < 0,
        )
      : []
  const returnMovements =
    sentSales.length > 0
      ? buildSaleReturnMovements({
          saleMovements: sentSales,
          reason,
          actorId,
          now: at,
        })
      : []

  const cmd: Row = {
    id: uuidv7(),
    type: 'void_line',
    store_id: order.store_id,
    device_id: input.deviceId,
    actor_id: actorId,
    created_at: at,
    order_id: order.id,
    order_line_id: line.id,
    reason,
    return_movements: sentSales.map((s, idx) => ({ sale_id: s.id, return_id: returnMovements[idx]!.id })),
  }

  return {
    cmd,
    parents: [rowRef('order_lines', String(line.id))],
    effects: [
      { table: 'order_lines', row: { ...line, status: 'voided' } },
      ...returnMovements.map((row) => ({ table: 'stock_movements', row })),
    ],
    undo: {
      put: [{ table: 'order_lines', row: line }],
      del: returnMovements.map((r) => ({ table: 'stock_movements', key: String(r.id) })),
    },
  }
}

export interface SetDiscountInput {
  order: Row
  lines: readonly Row[]
  discountSatang: number
  reason: string
  actorId: string
  deviceId: string | null
  now?: Date
}

/** Builds a `set_discount` command (Q6/Q12). */
export function buildSetDiscountCommand(input: SetDiscountInput): QueuedCommand {
  const { order, lines, discountSatang, actorId } = input
  const reason = input.reason.trim()
  if (order.status !== 'open') throw new Error('บิลนี้ปิดไปแล้ว แก้ส่วนลดไม่ได้')
  if (!Number.isInteger(discountSatang) || discountSatang < 0) {
    throw new Error('ส่วนลดต้องไม่ติดลบ')
  }

  const orderLines = lines.filter((l) => l.order_id === order.id)
  const { subtotalSatang } = calcOrderTotalsSatang(orderLines, 0)
  if (discountSatang > subtotalSatang) {
    throw new Error('ส่วนลดต้องไม่เกินยอดรวมรายการ')
  }

  const oldDiscountSatang = order.discount_total ? toSatang(order.discount_total as number | string) : 0
  if (!reason && (discountSatang > 0 || discountSatang !== oldDiscountSatang)) {
    throw new Error('กรุณาระบุเหตุผลในการให้ส่วนลด')
  }

  const at = (input.now ?? new Date()).toISOString()
  const newTotalSatang = Math.max(0, subtotalSatang - discountSatang)
  const cmd: Row = {
    id: uuidv7(),
    type: 'set_discount',
    store_id: order.store_id,
    device_id: input.deviceId,
    actor_id: actorId,
    created_at: at,
    order_id: order.id,
    discount_total: toBaht(discountSatang),
    reason,
  }

  return {
    cmd,
    parents: orderLines.map((l) => rowRef('order_lines', String(l.id))),
    effects: [
      {
        table: 'orders',
        row: {
          ...order,
          discount_total: toBaht(discountSatang),
          total: toBaht(newTotalSatang),
        },
      },
    ],
    undo: {
      put: [{ table: 'orders', row: order }],
      del: [],
    },
  }
}

export interface SendToKitchenInput {
  order: Row
  newLines: readonly Row[]
  lineModifiers: readonly Row[]
  menuById: ReadonlyMap<string, StockMenuItemLike>
  recipes: readonly RecipeLike[]
  modifierEffects: readonly ModifierEffectLike[]
  stockCostById?: ReadonlyMap<string, number>
  actorId: string
  now?: Date
}

/**
 * Builds one atomic batch (`order_lines` status -> 'sent' followed by `stock_movements` 'sale').
 * Parent line update comes before its stock deductions so outbox push and blockerOf align.
 */
export function buildSendToKitchenBatch(input: SendToKitchenInput): BatchItem[] {
  if (input.order.status !== 'open') throw new Error('บิลนี้ปิดไปแล้ว ส่งเข้าครัวไม่ได้')
  const unsent = input.newLines.filter((l) => l.order_id === input.order.id && l.status === 'new' && !l.deleted_at)
  if (unsent.length === 0) return []

  const at = (input.now ?? new Date()).toISOString()
  const items: BatchItem[] = []
  for (const line of unsent) {
    items.push({
      table: 'order_lines',
      row: { ...line, status: 'sent', sent_at: line.sent_at ?? at },
    })
    const menu = input.menuById.get(String(line.menu_item_id))
    if (!menu) continue
    const selectedMods = input.lineModifiers
      .filter((m) => m.order_line_id === line.id && !m.deleted_at)
      .map((m) => String(m.modifier_id))
    const movements = buildSaleMovementsForLine({
      storeId: String(input.order.store_id),
      orderLineId: String(line.id),
      item: menu,
      qty: Number(line.qty),
      variantId: (line.variant_id as string | null) ?? null,
      recipes: input.recipes,
      modifierEffects: input.modifierEffects,
      selectedModifierIds: selectedMods,
      stockCostById: input.stockCostById,
      actorId: input.actorId,
      now: at,
    })
    for (const row of movements) items.push({ table: 'stock_movements', row })
  }
  return items
}

// ---------------------------------------------------------------------------
// Shift summary math in integer satang (used by ShiftCloseScreen & tests)
// ---------------------------------------------------------------------------

export interface ShiftSummary {
  openingCashSatang: number
  cashSalesSatang: number
  cashSalesCount: number
  cashRefundSatang: number
  cashRefundCount: number
  expectedCashSatang: number
  promptpaySalesSatang: number
  promptpaySalesCount: number
  promptpayRefundSatang: number
  promptpayRefundCount: number
  netPromptPaySatang: number
  netTotalSalesSatang: number
}

/**
 * Summarizes cash & PromptPay sales/refunds for a shift in integer satang (ก3).
 * Refunds belong to the shift whose window they occurred in; payments belong to the shift
 * if created during the shift window (or whose order belongs to this shift).
 */
export function calcShiftSummary(
  shift: Row,
  orders: readonly Row[],
  payments: readonly Row[],
): ShiftSummary {
  const openingCashSatang = toSatang((shift.opening_cash as number | string | undefined) ?? 0)
  const openedAt = String(shift.opened_at ?? '')
  const closedAt = shift.closed_at ? String(shift.closed_at) : null
  const shiftOrderIds = new Set(orders.filter((o) => o.shift_id === shift.id).map((o) => String(o.id)))

  const inShiftWindow = (iso: unknown): boolean => {
    if (typeof iso !== 'string' || !iso) return false
    if (openedAt && iso < openedAt) return false
    if (closedAt && iso > closedAt) return false
    return true
  }

  const shiftPayments = payments.filter((p) => {
    const kind = isPayment(p) ? 'payment' : 'refund'
    if (kind === 'refund') return inShiftWindow(p.created_at)
    return shiftOrderIds.has(String(p.order_id)) || inShiftWindow(p.created_at)
  })

  let cashSalesSatang = 0
  let cashRefundSatang = 0
  let promptpaySalesSatang = 0
  let promptpayRefundSatang = 0
  const cashOrderIds = new Set<string>()
  const cashRefundOrderIds = new Set<string>()
  const ppOrderIds = new Set<string>()
  const ppRefundOrderIds = new Set<string>()

  for (const p of shiftPayments) {
    const amt = toSatang(p.amount as number | string)
    const oid = String(p.order_id)
    if (p.method === 'cash') {
      if (isPayment(p)) {
        cashSalesSatang += amt
        cashOrderIds.add(oid)
      } else {
        cashRefundSatang += amt
        cashRefundOrderIds.add(oid)
      }
    } else if (p.method === 'promptpay') {
      if (isPayment(p)) {
        promptpaySalesSatang += amt
        ppOrderIds.add(oid)
      } else {
        promptpayRefundSatang += amt
        ppRefundOrderIds.add(oid)
      }
    }
  }

  const expectedCash = expectedCashSatang(openingCashSatang, shiftPayments)
  const netPromptPaySatang = promptpaySalesSatang + promptpayRefundSatang
  const netCashSalesSatang = cashSalesSatang + cashRefundSatang

  return {
    openingCashSatang,
    cashSalesSatang,
    cashSalesCount: cashOrderIds.size,
    cashRefundSatang,
    cashRefundCount: cashRefundOrderIds.size,
    expectedCashSatang: expectedCash,
    promptpaySalesSatang,
    promptpaySalesCount: ppOrderIds.size,
    promptpayRefundSatang,
    promptpayRefundCount: ppRefundOrderIds.size,
    netPromptPaySatang,
    netTotalSalesSatang: netCashSalesSatang + netPromptPaySatang,
  }
}

/** Difference = counted - expected (0 exact, >0 over, <0 short) in integer satang. */
export function calcCashVarianceSatang(expectedSatang: number, countedSatang: number): number {
  if (!Number.isInteger(expectedSatang) || !Number.isInteger(countedSatang)) {
    throw new Error('satang amounts must be integers')
  }
  return countedSatang - expectedSatang
}

// ---------------------------------------------------------------------------
// Dexie execution helpers (called from core.ts and tests)
// ---------------------------------------------------------------------------

async function deviceIdOf(db: PosDB): Promise<string | null> {
  return ((await db.meta.get('device'))?.value as DeviceInfo | undefined)?.id ?? null
}

export async function payBillInDb(
  db: PosDB,
  ctx: WriteCtx,
  orderId: string,
  paymentsInput: readonly PaymentEntryInput[],
): Promise<void> {
  const order = (await db.table('orders').get(orderId)) as Row | undefined
  if (!order) throw new Error(`orders: row ${orderId} is not on this device`)
  const [lines, existingPayments, deviceId] = await Promise.all([
    db.table('order_lines').where('order_id').equals(orderId).toArray() as Promise<Row[]>,
    db.table('payments').where('order_id').equals(orderId).toArray() as Promise<Row[]>,
    deviceIdOf(db),
  ])
  await queueCommand(
    db,
    ctx,
    buildPayBillCommand({
      order,
      lines,
      existingPayments,
      payments: paymentsInput,
      actorId: ctx.actorId,
      deviceId,
    }),
  )
}

export async function cancelBillInDb(db: PosDB, ctx: WriteCtx, orderId: string, reason: string): Promise<void> {
  const order = (await db.table('orders').get(orderId)) as Row | undefined
  if (!order) throw new Error(`orders: row ${orderId} is not on this device`)
  const [lines, payments, deviceId] = await Promise.all([
    db.table('order_lines').where('order_id').equals(orderId).toArray() as Promise<Row[]>,
    db.table('payments').where('order_id').equals(orderId).toArray() as Promise<Row[]>,
    deviceIdOf(db),
  ])
  const sentLineIds = lines.filter((l) => l.status === 'sent').map((l) => String(l.id))
  const saleMovements =
    sentLineIds.length > 0
      ? ((await db
          .table('stock_movements')
          .where('[ref_table+ref_id]')
          .anyOf(sentLineIds.map((id) => ['order_lines', id]))
          .toArray()) as Row[])
      : []
  await queueCommand(
    db,
    ctx,
    buildCancelBillCommand({
      order,
      lines,
      payments,
      saleMovements,
      reason,
      actorId: ctx.actorId,
      deviceId,
    }),
  )
}

export async function voidLineInDb(
  db: PosDB,
  ctx: WriteCtx,
  orderId: string,
  lineId: string,
  reason: string,
): Promise<void> {
  const [order, line, deviceId] = await Promise.all([
    db.table('orders').get(orderId) as Promise<Row | undefined>,
    db.table('order_lines').get(lineId) as Promise<Row | undefined>,
    deviceIdOf(db),
  ])
  if (!order) throw new Error(`orders: row ${orderId} is not on this device`)
  if (!line) throw new Error(`order_lines: row ${lineId} is not on this device`)
  const saleMovements =
    line.status === 'sent'
      ? ((await db.table('stock_movements').where('[ref_table+ref_id]').equals(['order_lines', lineId]).toArray()) as Row[])
      : []
  await queueCommand(
    db,
    ctx,
    buildVoidLineCommand({
      order,
      line,
      saleMovements,
      reason,
      actorId: ctx.actorId,
      deviceId,
    }),
  )
}

export async function setDiscountInDb(
  db: PosDB,
  ctx: WriteCtx,
  orderId: string,
  discountSatang: number,
  reason: string,
): Promise<void> {
  const order = (await db.table('orders').get(orderId)) as Row | undefined
  if (!order) throw new Error(`orders: row ${orderId} is not on this device`)
  const [lines, deviceId] = await Promise.all([
    db.table('order_lines').where('order_id').equals(orderId).toArray() as Promise<Row[]>,
    deviceIdOf(db),
  ])
  await queueCommand(
    db,
    ctx,
    buildSetDiscountCommand({
      order,
      lines,
      discountSatang,
      reason,
      actorId: ctx.actorId,
      deviceId,
    }),
  )
}

export async function sendLinesToKitchenInDb(db: PosDB, ctx: WriteCtx, orderId: string): Promise<number> {
  const order = (await db.table('orders').get(orderId)) as Row | undefined
  if (!order) throw new Error(`orders: row ${orderId} is not on this device`)
  const lines = (await db.table('order_lines').where('order_id').equals(orderId).toArray()) as Row[]
  const newLines = lines.filter((l) => l.status === 'new' && !l.deleted_at)
  if (newLines.length === 0) return 0

  const newLineIds = new Set(newLines.map((l) => String(l.id)))
  const [
    lineMods,
    menuItems,
    recipes,
    modifierEffects,
    stockItems,
    stores,
    categories,
    variants,
    modifiers,
    tables,
    actorProfile,
    actorLocal,
  ] = await Promise.all([
    db.table('order_line_modifiers').filter((m) => newLineIds.has(String(m.order_line_id)) && !m.deleted_at).toArray() as Promise<Row[]>,
    db.table('menu_items').toArray() as Promise<(StockMenuItemLike & Row)[]>,
    db.table('recipes').toArray() as Promise<(RecipeLike & Row)[]>,
    db.table('modifier_effects').toArray() as Promise<(ModifierEffectLike & Row)[]>,
    db.table('stock_items').toArray() as Promise<Row[]>,
    db.stores.toArray() as Promise<Store[]>,
    db.table('categories').toArray() as Promise<Row[]>,
    db.table('item_variants').toArray() as Promise<Row[]>,
    db.table('modifiers').toArray() as Promise<Row[]>,
    db.table('dining_tables').toArray() as Promise<Row[]>,
    db.profiles.get(ctx.actorId),
    db.local_users.get(ctx.actorId),
  ])

  const menuById = new Map(menuItems.map((m) => [String(m.id), m]))
  const stockCostById = new Map<string, number>()
  for (const s of stockItems) {
    if (s.avg_cost !== null && s.avg_cost !== undefined && Number.isFinite(Number(s.avg_cost))) {
      stockCostById.set(String(s.id), Number(s.avg_cost))
    }
  }

  const nowIso = new Date().toISOString()
  const nowDate = new Date(nowIso)
  const items = buildSendToKitchenBatch({
    order,
    newLines,
    lineModifiers: lineMods,
    menuById,
    recipes,
    modifierEffects,
    stockCostById,
    actorId: ctx.actorId,
    now: nowDate,
  })

  const store = stores.find((s) => s.id === order.store_id) ?? stores[0] ?? null
  const sentByName = actorProfile?.display_name ?? actorLocal?.display_name ?? null
  const printJobs = buildStationPrintJobsForSend({
    order,
    sentLines: newLines,
    lineModifiers: lineMods,
    categories,
    menuItems,
    variants,
    modifiers,
    tables,
    store,
    sentByName,
    nowIso,
  })
  for (const job of printJobs) items.push({ table: 'print_jobs', row: job })

  await saveRows(db, ctx, items)
  return newLines.length
}

export type { CommandUndo }
