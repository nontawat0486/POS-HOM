// Step 4 data loader, types, Thai labels, and Dexie write helpers.
// All writes go through core.ts (write / writeBatch / commands); never Supabase directly.
import { db, write, writeBatch } from '../../core'
import type { BatchItem } from '../../db/repo'
import type { DeviceInfo, LocalUser, OutboxEntry, PosDB, Profile, Row, Store } from '../../db/schema'
import { nextBillNo } from '../../lib/billNo'
import { toBaht, toSatang } from '../../lib/money'
import { calcOrderTotalsSatang, calcShiftSummary, type ShiftSummary } from '../../lib/orderCommands'
import { isPayment } from '../../lib/payments'
import type { PromptPayKind } from '../../lib/promptpay'
import { uuidv7 } from '../../lib/uuid'
import { bahtShort, calcUnitPriceSatang, loadMenuData, type MenuData, type MenuItem } from '../menu/menu'

export type OrderChannel = 'dine_in' | 'takeaway' | 'preorder'
export type OrderStatus = 'open' | 'paid' | 'cancelled' | 'voided'
export type LineStatus = 'new' | 'sent' | 'preparing' | 'ready' | 'served' | 'voided'

export interface DiningTable {
  id: string
  store_id: string
  name: string
  sort_order: number
  active: boolean
  deleted_at?: string | null
}

export interface CashShift extends Row {
  id: string
  store_id: string
  opened_by: string | null
  opened_at: string
  opening_cash: number
  closed_by: string | null
  closed_at: string | null
  counted_cash: number | null
  created_at?: string
  updated_at?: string
  deleted_at?: string | null
}

export interface Order extends Row {
  id: string
  store_id: string
  device_id?: string | null
  bill_no: string
  channel: OrderChannel
  status: OrderStatus
  table_id?: string | null
  customer_name?: string | null
  pickup_at?: string | null
  discount_total: number
  vat_amount?: number | null
  total: number
  opened_by?: string | null
  shift_id?: string | null
  opened_at: string
  closed_at?: string | null
  created_at?: string
  updated_at?: string
}

export interface OrderLine extends Row {
  id: string
  store_id: string
  order_id: string
  menu_item_id: string
  variant_id?: string | null
  qty: number
  unit_price: number
  sweetness?: string | null
  spice?: string | null
  note?: string | null
  status: LineStatus
  sent_at?: string | null
  created_by?: string | null
  created_at?: string
  updated_at?: string
  deleted_at?: string | null
}

export interface OrderLineModifier extends Row {
  id: string
  store_id: string
  order_line_id: string
  modifier_id: string
  price_delta: number
  created_at?: string
  updated_at?: string
  deleted_at?: string | null
}

export interface Payment extends Row {
  id: string
  store_id: string
  order_id: string
  method: 'cash' | 'promptpay'
  amount: number
  tendered?: number | null
  promptpay_ref?: string | null
  kind?: 'payment' | 'refund'
  refund_of?: string | null
  confirmed_by?: string | null
  created_at: string
}

export interface VoidedBill extends Row {
  id: string
  store_id: string
  order_id: string
  bill_no: string
  reason: string
  voided_by: string | null
  voided_at: string
  paid_total: number
  refund_total: number
}

export interface OrdersSnapshot {
  store: Store | null
  tables: DiningTable[]
  shifts: CashShift[]
  openShift: CashShift | null
  orders: Order[]
  lines: OrderLine[]
  lineModifiers: OrderLineModifier[]
  payments: Payment[]
  voidedBills: VoidedBill[]
  pendingVoidOrderIds: Set<string>
  pendingVoidMetaByOrder: Map<string, { reason: string; actorId: string; createdAt: string }>
  pendingOutboxCount: number
  userNames: Map<string, string>
  menu: MenuData
}

export async function loadOrdersSnapshot(source: PosDB = db): Promise<OrdersSnapshot> {
  const [
    stores,
    tables,
    shifts,
    orders,
    lines,
    lineModifiers,
    payments,
    voidedBills,
    outbox,
    profiles,
    localUsers,
    menu,
  ] = await Promise.all([
    source.stores.toArray(),
    source.table('dining_tables').toArray() as Promise<DiningTable[]>,
    source.table('cash_shifts').toArray() as Promise<CashShift[]>,
    source.table('orders').toArray() as Promise<Order[]>,
    source.table('order_lines').toArray() as Promise<OrderLine[]>,
    source.table('order_line_modifiers').toArray() as Promise<OrderLineModifier[]>,
    source.table('payments').toArray() as Promise<Payment[]>,
    source.table('voided_bills').toArray() as Promise<VoidedBill[]>,
    source.outbox.toArray() as Promise<OutboxEntry[]>,
    source.profiles.toArray() as Promise<Profile[]>,
    source.local_users.toArray() as Promise<LocalUser[]>,
    loadMenuData(source),
  ])

  const activeTables = tables
    .filter((t) => !t.deleted_at && t.active !== false)
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || a.name.localeCompare(b.name, 'th'))

  const activeShifts = shifts
    .filter((s) => !s.deleted_at)
    .sort((a, b) => String(b.opened_at ?? '').localeCompare(String(a.opened_at ?? '')))

  const openShift = activeShifts.find((s) => !s.closed_at) ?? null

  const pendingVoidOrderIds = new Set<string>()
  const pendingVoidMetaByOrder = new Map<string, { reason: string; actorId: string; createdAt: string }>()
  let pendingOutboxCount = 0
  for (const e of outbox) {
    if (e.status === 'pending') {
      pendingOutboxCount++
      if (e.op === 'command' && e.row.type === 'void_bill' && typeof e.row.order_id === 'string') {
        pendingVoidOrderIds.add(e.row.order_id)
        pendingVoidMetaByOrder.set(e.row.order_id, {
          reason: String(e.row.reason ?? ''),
          actorId: String(e.row.actor_id ?? e.actor_id),
          createdAt: String(e.row.created_at ?? e.created_at),
        })
      }
    }
  }

  const userNames = new Map<string, string>()
  for (const u of localUsers) if (u.display_name) userNames.set(u.user_id, u.display_name)
  for (const p of profiles) if (p.display_name) userNames.set(p.user_id, p.display_name)

  return {
    store: stores[0] ?? null,
    tables: activeTables,
    shifts: activeShifts,
    openShift,
    orders: orders.filter((o) => !o.deleted_at),
    lines: lines.filter((l) => !l.deleted_at),
    lineModifiers: lineModifiers.filter((m) => !m.deleted_at),
    payments,
    voidedBills,
    pendingVoidOrderIds,
    pendingVoidMetaByOrder,
    pendingOutboxCount,
    userNames,
    menu,
  }
}

export function formatTimeHHMM(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function formatThaiDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return `${d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' })} ${formatTimeHHMM(iso)}`
}

export function isTodayLocal(iso: string | null | undefined, now: Date = new Date()): boolean {
  if (!iso) return false
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return false
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
}

export function elapsedMinutes(iso: string | null | undefined, nowMs: number = Date.now()): number {
  if (!iso) return 0
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 0
  return Math.max(0, Math.floor((nowMs - t) / 60_000))
}

export function tableTitle(tableName: string | undefined): string {
  if (!tableName) return 'ทานที่ร้าน'
  return `โต๊ะ ${tableName}`
}

export function channelBadgeLabel(channel: OrderChannel): string {
  if (channel === 'dine_in') return 'ทานที่ร้าน'
  if (channel === 'takeaway') return 'สั่งกลับบ้าน'
  return 'สั่งล่วงหน้า'
}

export function orderHeading(order: Order, tablesById: ReadonlyMap<string, DiningTable>): string {
  if (order.channel === 'dine_in') {
    const tbl = order.table_id ? tablesById.get(order.table_id) : undefined
    return tableTitle(tbl?.name)
  }
  if (order.channel === 'preorder') {
    const time = order.pickup_at ? `รับ ${formatTimeHHMM(order.pickup_at)}` : ''
    return ['สั่งล่วงหน้า', time, order.customer_name?.trim()].filter(Boolean).join(' · ')
  }
  return ['สั่งกลับบ้าน', order.customer_name?.trim()].filter(Boolean).join(' · ')
}

export const LINE_STATUS_META: Record<LineStatus, { label: string; badgeClass: string }> = {
  new: { label: 'ยังไม่ส่ง', badgeClass: 'badge badge-warn' },
  sent: { label: 'ส่งครัวแล้ว', badgeClass: 'badge badge-brand' },
  preparing: { label: 'กำลังทำ', badgeClass: 'badge badge-warn' },
  ready: { label: 'พร้อมเสิร์ฟ', badgeClass: 'badge badge-ok' },
  served: { label: 'เสิร์ฟแล้ว', badgeClass: 'badge' },
  voided: { label: 'ยกเลิกแล้ว', badgeClass: 'badge badge-bad' },
}

export function orderPaymentLabel(orderPayments: readonly Payment[]): string {
  const takes = orderPayments.filter((p) => isPayment(p))
  if (takes.length === 0) return 'ยังไม่ระบุ'
  const methods = new Set(takes.map((p) => p.method))
  if (methods.size > 1) return 'เงินสด + PromptPay'
  return methods.has('promptpay') ? 'PromptPay' : 'เงินสด'
}

export function menuRequiresModal(item: MenuItem, menu: MenuData): boolean {
  const hasVariants = menu.variants.some((v) => !v.deleted_at && v.active !== false && v.menu_item_id === item.id)
  if (hasVariants) return true
  return menu.itemModifierGroups.some((l) => !l.deleted_at && l.menu_item_id === item.id)
}

export function attachedModifierGroups(itemId: string, menu: MenuData) {
  const linkedGroupIds = menu.itemModifierGroups
    .filter((l) => !l.deleted_at && l.menu_item_id === itemId)
    .map((l) => l.group_id)
  return linkedGroupIds
    .map((gid) => menu.modifierGroups.find((g) => g.id === gid && !g.deleted_at))
    .filter((g): g is NonNullable<typeof g> => Boolean(g))
}

export function hasAttachedSweetnessGroup(itemId: string, menu: MenuData): boolean {
  return attachedModifierGroups(itemId, menu).some(
    (g) =>
      g.name.includes('ความหวาน') &&
      menu.modifiers.some((m) => !m.deleted_at && m.active !== false && m.group_id === g.id),
  )
}

export function voidRefundStatusText(orderPayments: readonly Payment[], pendingVoid: boolean): string {
  const refunds = orderPayments.filter((p) => !isPayment(p))
  const hasCash = refunds.some((r) => r.method === 'cash')
  const hasPp = refunds.some((r) => r.method === 'promptpay')
  if (pendingVoid) {
    if (hasCash && hasPp) {
      return 'บันทึกในเครื่องแล้ว (รอส่งขึ้นระบบเมื่อมีเน็ต) · คืนเงินสด (หักจากลิ้นชักกะนี้) และคืนยอดทาง PromptPay แล้ว'
    }
    if (hasPp) {
      return 'บันทึกในเครื่องแล้ว (รอส่งขึ้นระบบเมื่อมีเน็ต) · คืนยอดทาง PromptPay แล้ว (ไม่กระทบเงินสดในลิ้นชัก)'
    }
    if (hasCash) {
      return 'บันทึกในเครื่องแล้ว (รอส่งขึ้นระบบเมื่อมีเน็ต) และหักยอดเงินสดในกะนี้ทันที'
    }
    return 'บันทึกในเครื่องแล้ว (รอส่งขึ้นระบบเมื่อมีเน็ต)'
  }
  if (hasCash && hasPp) return 'คืนเงินสด (หักจากลิ้นชักกะนี้) และคืนยอดทาง PromptPay แล้ว'
  if (hasPp) return 'คืนยอดทาง PromptPay แล้ว (ไม่กระทบเงินสดในลิ้นชัก)'
  if (hasCash) return 'คืนเงินสดแล้ว (หักจากลิ้นชักกะนี้)'
  return ''
}

/** Readable option breakdown for a line (used in OrderScreen & ReceiptPreview). */
export function describeLine(
  line: OrderLine,
  lineModifiers: readonly OrderLineModifier[],
  menu: MenuData,
): { title: string; subtitle: string; totalSatang: number } {
  const item = menu.menuItems.find((m) => m.id === line.menu_item_id)
  const variant = line.variant_id ? menu.variants.find((v) => v.id === line.variant_id) : undefined
  const modById = new Map(menu.modifiers.map((m) => [m.id, m]))

  const activeMods = lineModifiers.filter((m) => m.order_line_id === line.id && !m.deleted_at)
  const modNames = new Set(activeMods.map((m) => modById.get(m.modifier_id)?.name?.trim()).filter(Boolean))
  const mods = activeMods.map((m) => {
    const def = modById.get(m.modifier_id)
    const delta = toSatang(m.price_delta ?? 0)
    const name = def?.name ?? 'ตัวเลือก'
    return delta !== 0 ? `${name} (${delta > 0 ? `+${bahtShort(delta)}` : bahtShort(delta)})` : name
  })

  const sweet = line.sweetness?.trim() || null
  const extras = [
    ...mods,
    sweet && !modNames.has(sweet) ? sweet : null,
    line.spice?.trim() || null,
    line.note?.trim() ? `หมายเหตุ: ${line.note.trim()}` : null,
  ].filter(Boolean)

  const namePart = item?.name ?? 'รายการอาหาร'
  const varPart = variant ? ` (${variant.name})` : ''
  return {
    title: `${namePart}${varPart} × ${line.qty}`,
    subtitle: extras.join(', '),
    totalSatang: Number(line.qty) * toSatang(line.unit_price),
  }
}

// ---------------------------------------------------------------------------
// Write actions (via core.ts)
// ---------------------------------------------------------------------------

export async function openNewOrder(params: {
  storeId: string
  device: DeviceInfo
  user: LocalUser
  channel: OrderChannel
  tableId?: string | null
  customerName?: string | null
  pickupAt?: string | null
  shiftId?: string | null
}): Promise<Order> {
  const now = new Date()
  const nowIso = now.toISOString()
  const billNo = await nextBillNo(db, params.device.code, now)
  const row: Order = {
    id: uuidv7(now.getTime()),
    store_id: params.storeId,
    device_id: params.device.id,
    bill_no: billNo,
    channel: params.channel,
    status: 'open',
    table_id: params.tableId ?? null,
    customer_name: params.customerName?.trim() || null,
    pickup_at: params.pickupAt ?? null,
    discount_total: 0,
    vat_amount: null,
    total: 0,
    opened_by: params.user.user_id,
    shift_id: params.shiftId ?? null,
    opened_at: nowIso,
    closed_at: null,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null,
  }
  await write('orders', row)
  return row
}

export async function saveNewOrderLine(params: {
  storeId: string
  order: Order
  existingLine: OrderLine | null
  existingLineModifiers: readonly OrderLineModifier[]
  item: MenuItem
  variantId: string | null
  variantDeltaSatang: number
  selectedModifierIds: readonly string[]
  modifierDeltaById: ReadonlyMap<string, number>
  qty: number
  sweetness: string | null
  spice: string | null
  note: string | null
  actorId: string
}): Promise<void> {
  if (params.order.status !== 'open') throw new Error('บิลนี้ปิดไปแล้ว เพิ่มรายการไม่ได้')
  if (params.existingLine && params.existingLine.status !== 'new') {
    throw new Error('รายการนี้ส่งครัวแล้ว แก้ไขไม่ได้')
  }
  if (!Number.isInteger(params.qty) || params.qty < 1) throw new Error('จำนวนต้องอย่างน้อย 1')

  const now = new Date().toISOString()
  const modDeltas = params.selectedModifierIds.map((id) => params.modifierDeltaById.get(id) ?? 0)
  const unitPriceSatang = calcUnitPriceSatang(
    toSatang(params.item.base_price),
    params.variantDeltaSatang,
    modDeltas,
  )

  const lineId = params.existingLine?.id ?? uuidv7()
  const lineRow: OrderLine = {
    id: lineId,
    store_id: params.storeId,
    order_id: params.order.id,
    menu_item_id: params.item.id,
    variant_id: params.variantId,
    qty: params.qty,
    unit_price: toBaht(unitPriceSatang),
    sweetness: params.sweetness?.trim() || null,
    spice: params.spice?.trim() || null,
    note: params.note?.trim() || null,
    status: 'new',
    sent_at: null,
    created_by: params.existingLine?.created_by ?? params.actorId,
    created_at: params.existingLine?.created_at ?? now,
    updated_at: now,
    deleted_at: null,
  }

  const batch: BatchItem[] = [{ table: 'order_lines', row: lineRow }]

  // Replace modifiers cleanly (soft-delete removed rows on existing 'new' line; insert newly chosen)
  const wanted = new Set(params.selectedModifierIds)
  const keptModIds = new Set<string>()
  for (const oldMod of params.existingLineModifiers) {
    if (oldMod.deleted_at || oldMod.order_line_id !== lineId) continue
    if (wanted.has(oldMod.modifier_id) && !keptModIds.has(oldMod.modifier_id)) {
      keptModIds.add(oldMod.modifier_id)
    } else {
      batch.push({
        table: 'order_line_modifiers',
        row: { ...oldMod, deleted_at: now, updated_at: now },
      })
    }
  }

  for (const modId of params.selectedModifierIds) {
    if (keptModIds.has(modId)) continue
    batch.push({
      table: 'order_line_modifiers',
      row: {
        id: uuidv7(),
        store_id: params.storeId,
        order_line_id: lineId,
        modifier_id: modId,
        price_delta: toBaht(params.modifierDeltaById.get(modId) ?? 0),
        created_at: now,
        updated_at: now,
        deleted_at: null,
      },
    })
  }

  await writeBatch(batch)
}

/** Drops an unsent 'new' line (Q5: any role, no reason, no audit_log). */
export async function dropNewOrderLine(line: OrderLine): Promise<void> {
  if (line.status !== 'new') throw new Error('รายการนี้ส่งครัวแล้ว ต้องให้แคชเชียร์หรือเจ้าของร้านยกเลิก')
  await write('order_lines', { ...line, status: 'voided' })
}

export async function markLineServed(line: OrderLine): Promise<void> {
  if (line.status !== 'ready' && line.status !== 'sent' && line.status !== 'preparing') return
  await write('order_lines', { ...line, status: 'served' })
}

export async function moveOrderTable(order: Order, targetTableId: string): Promise<void> {
  if (order.status !== 'open') throw new Error('บิลนี้ปิดไปแล้ว ย้ายโต๊ะไม่ได้')
  if (order.channel !== 'dine_in') throw new Error('ย้ายโต๊ะได้เฉพาะบิลทานที่ร้าน')
  await write('orders', { ...order, table_id: targetTableId })
}

export async function openCashShift(storeId: string, openingCashSatang: number, actorId: string): Promise<CashShift> {
  if (!Number.isInteger(openingCashSatang) || openingCashSatang < 0) {
    throw new Error('เงินทอนตั้งต้นต้องไม่ติดลบ')
  }
  const now = new Date().toISOString()
  const row: CashShift = {
    id: uuidv7(),
    store_id: storeId,
    opened_by: actorId,
    opened_at: now,
    opening_cash: toBaht(openingCashSatang),
    closed_by: null,
    closed_at: null,
    counted_cash: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }
  await write('cash_shifts', row)
  return row
}

export async function closeCashShift(params: {
  shift: CashShift
  countedCashSatang: number
  summary: ShiftSummary
  note: string
  actorId: string
}): Promise<void> {
  if (params.shift.closed_at) throw new Error('กะนี้ปิดไปแล้ว')
  if (!Number.isInteger(params.countedCashSatang) || params.countedCashSatang < 0) {
    throw new Error('ยอดเงินสดที่นับได้ต้องไม่ติดลบ')
  }
  const now = new Date().toISOString()
  const diffSatang = params.countedCashSatang - params.summary.expectedCashSatang
  await writeBatch([
    {
      table: 'cash_shifts',
      row: {
        ...params.shift,
        closed_by: params.actorId,
        closed_at: now,
        counted_cash: toBaht(params.countedCashSatang),
        updated_at: now,
      },
    },
    {
      table: 'audit_log',
      row: {
        id: uuidv7(),
        store_id: params.shift.store_id,
        action: 'shift_close',
        ref_table: 'cash_shifts',
        ref_id: params.shift.id,
        amount: toBaht(diffSatang),
        reason: params.note.trim() || 'ปิดกะการทำงาน',
        actor_id: params.actorId,
        created_at: now,
        detail: {
          opening_cash: toBaht(params.summary.openingCashSatang),
          expected_cash: toBaht(params.summary.expectedCashSatang),
          counted_cash: toBaht(params.countedCashSatang),
          variance: toBaht(diffSatang),
          net_sales: toBaht(params.summary.netTotalSalesSatang),
        },
      },
    },
  ])
}

export async function enqueueReceiptPrintJob(params: {
  store: Store | null
  order: Order
  lines: readonly OrderLine[]
  lineModifiers: readonly OrderLineModifier[]
  payments: readonly Payment[]
  tablesById: ReadonlyMap<string, DiningTable>
  userNames: ReadonlyMap<string, string>
  menu: MenuData
  voidReason?: string | null
  voidedBy?: string | null
  voidedAt?: string | null
}): Promise<void> {
  const now = new Date().toISOString()
  const activeLines = params.lines.filter((l) => l.order_id === params.order.id && l.status !== 'voided')
  const orderPayments = params.payments.filter((p) => p.order_id === params.order.id)
  const totals = calcOrderTotalsSatang(activeLines, params.order.discount_total)
  const payload = {
    store_name: params.store?.name ?? 'หอมพริบพรี',
    bill_no: params.order.bill_no,
    channel: params.order.channel,
    heading: orderHeading(params.order, params.tablesById),
    status: params.order.status,
    opened_at: params.order.opened_at,
    closed_at: params.order.closed_at ?? now,
    cashier_name:
      (params.order.opened_by ? params.userNames.get(params.order.opened_by) : null) ?? 'พนักงาน',
    items: activeLines.map((l) => {
      const d = describeLine(l, params.lineModifiers, params.menu)
      return { title: d.title, subtitle: d.subtitle, amount: toBaht(d.totalSatang) }
    }),
    subtotal: toBaht(totals.subtotalSatang),
    discount: toBaht(totals.discountSatang),
    total: toBaht(totals.netTotalSatang),
    payments: orderPayments.map((p) => ({
      method: p.method,
      kind: p.kind ?? 'payment',
      amount: Number(p.amount),
      tendered: p.tendered ?? null,
      promptpay_ref: p.promptpay_ref ?? null,
    })),
    void_info:
      params.order.status === 'voided'
        ? {
            reason: params.voidReason ?? '',
            voided_by_name: params.voidedBy ? (params.userNames.get(params.voidedBy) ?? '') : '',
            voided_at: params.voidedAt ?? now,
          }
        : null,
  }

  await write('print_jobs', {
    id: uuidv7(),
    store_id: params.order.store_id,
    kind: 'receipt',
    order_id: params.order.id,
    payload,
    status: 'pending',
    created_at: now,
    updated_at: now,
    deleted_at: null,
  })
}

export function storePromptPayConfig(store: Store | null): { id: string; kind: PromptPayKind } | null {
  if (!store?.promptpay_id || !store.promptpay_kind) return null
  return { id: store.promptpay_id, kind: store.promptpay_kind }
}

export { calcShiftSummary }
