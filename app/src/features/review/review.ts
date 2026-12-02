// Owner review of bills edited on two tablets at once ("แก้ซ้อนกัน") and of changes the server
// refused ("ส่งไม่ผ่าน"). Pure functions where possible so the rules can be unit tested; the
// screen is in ReviewPage.tsx. Design: Shared/design/pos/2026-11-29-sync-conflicts/spec.md
// (revision 1) and the branding sheet 2026-11-29-branding/brand.md §8. Texts here carry no
// leading ✓/⚠/↺ marks or emoji: the screen draws the matching line icon next to them.
import type { IconName } from '../../components/Icon'
import { saveRows, type BatchItem, type WriteCtx } from '../../db/repo'
import type { OutboxEntry, PosDB, Row, SyncConflict } from '../../db/schema'
import { dexieKey, tableByName } from '../../db/tables'
import { formatBaht, toSatang } from '../../lib/money'
import { uuidv7 } from '../../lib/uuid'

/** A tablet clock further than this from server time gets a warning on the card */
export const CLOCK_WARN_MS = 5 * 60_000
/** Reviewed conflicts stay visible this long (owner decision) */
export const REVIEW_KEEP_DAYS = 30

export const REVERT_REASON = 'ใช้ค่าที่ถูกแทนที่จากการแก้ซ้อนกัน'
export const DISCARD_REASON = 'ยกเลิกรายการที่ส่งไม่ผ่าน'

// ---------------------------------------------------------------------------
// Lookups the cards need, read from Dexie by the screen
// ---------------------------------------------------------------------------
export interface Lookup {
  orders: Map<string, Row>
  lines: Map<string, Row>
  menuItems: Map<string, Row>
  /** item_variants by id (size / hot-iced) */
  variants: Map<string, Row>
  tables: Map<string, Row>
  /** device id -> code */
  devices: Map<string, string>
  /** user id -> display name */
  names: Map<string, string>
  /** Bills with a refused change on this tablet, or one held behind it (see blockedOrderIds) */
  blockedOrders: Set<string>
}

/**
 * Bills that have a refused or held outbox entry (the bill itself, one of its lines, or a line's
 * options). A new change to such a bill would only queue behind the refused one, and could be
 * dropped with it by "ยกเลิกรายการนี้", so "ใช้ค่านี้แทน" is off for them.
 */
export function blockedOrderIds(failed: OutboxEntry[], lines: Map<string, Row>): Set<string> {
  const ids = new Set<string>()
  for (const e of failed) {
    if (e.status !== 'failed') continue
    let orderId: unknown
    if (e.table === 'orders') orderId = e.key
    else if (e.table === 'order_line_modifiers') {
      const lineId = e.row.order_line_id
      orderId = lineId ? lines.get(String(lineId))?.order_id : undefined
    } else orderId = e.row.order_id
    if (typeof orderId === 'string' && orderId) ids.add(orderId)
  }
  return ids
}

type Kind = 'money' | 'table' | 'text' | 'status' | 'qty' | 'time' | 'deleted' | 'menu' | 'variant'

/** Columns the owner can set back with "ใช้ค่านี้แทน" */
const FIELDS: Record<string, Record<string, { label: string; kind: Kind }>> = {
  orders: {
    discount_total: { label: 'ส่วนลด', kind: 'money' },
    table_id: { label: 'โต๊ะ', kind: 'table' },
    customer_name: { label: 'ชื่อลูกค้า', kind: 'text' },
    status: { label: 'สถานะบิล', kind: 'status' },
  },
  order_lines: {
    qty: { label: 'จำนวน', kind: 'qty' },
    note: { label: 'หมายเหตุ', kind: 'text' },
    sweetness: { label: 'ความหวาน', kind: 'text' },
    spice: { label: 'ความเผ็ด', kind: 'text' },
  },
}

const CHANNEL_LABEL: Record<string, string> = {
  dine_in: 'ทานที่ร้าน',
  takeaway: 'กลับบ้าน',
  preorder: 'สั่งล่วงหน้า',
}

const ORDER_STATUS_LABEL: Record<string, string> = {
  open: 'เปิดอยู่',
  paid: 'ชำระแล้ว',
  cancelled: 'ยกเลิกแล้ว',
  voided: 'Void แล้ว',
}

/**
 * Other columns the server can log (any column in changed_cols). They are shown with a Thai
 * label but cannot be set back from this screen: a removal, a price or a menu choice is changed
 * on the bill itself.
 */
const SHOW_ONLY: Record<string, Record<string, { label: string; kind: Kind }>> = {
  orders: {
    channel: { label: 'ประเภทบิล', kind: 'text' },
    pickup_at: { label: 'เวลารับของ', kind: 'time' },
    vat_amount: { label: 'VAT', kind: 'money' },
    deleted_at: { label: 'การลบบิล', kind: 'deleted' },
  },
  order_lines: {
    status: { label: 'สถานะรายการ', kind: 'text' },
    unit_price: { label: 'ราคาต่อหน่วย', kind: 'money' },
    menu_item_id: { label: 'เมนู', kind: 'menu' },
    variant_id: { label: 'ขนาด', kind: 'variant' },
    deleted_at: { label: 'การลบรายการ', kind: 'deleted' },
  },
}

const LINE_STATUS_LABEL: Record<string, string> = {
  new: 'ยังไม่ส่งครัว',
  sent: 'ส่งครัวแล้ว',
  preparing: 'กำลังทำ',
  ready: 'ทำเสร็จแล้ว',
  served: 'เสิร์ฟแล้ว',
  voided: 'ยกเลิกแล้ว',
}

function fieldOf(c: Pick<SyncConflict, 'table_name' | 'column_name'>): { label: string; kind: Kind } {
  return FIELDS[c.table_name]?.[c.column_name] ?? SHOW_ONLY[c.table_name]?.[c.column_name] ?? { label: 'ข้อมูลอื่น', kind: 'text' }
}

function canRevert(c: Pick<SyncConflict, 'table_name' | 'column_name'>): boolean {
  return Boolean(FIELDS[c.table_name]?.[c.column_name])
}

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === ''
}

/** "50 บาท", "1,234.50 บาท" */
export function bahtText(v: unknown): string {
  const satang = toSatang(v as number | string)
  const text = formatBaht(satang)
  return `${satang % 100 === 0 ? text.slice(0, -3) : text} บาท`
}

export function formatValue(c: Pick<SyncConflict, 'table_name' | 'column_name'>, v: unknown, lookup: Lookup): string {
  if (isEmpty(v)) return '(ไม่มี)'
  switch (fieldOf(c).kind) {
    case 'money':
      return bahtText(v)
    case 'table':
      return String(lookup.tables.get(String(v))?.name ?? '(ไม่มี)')
    case 'menu':
      return String(lookup.menuItems.get(String(v))?.name ?? '(ไม่พบเมนู)')
    case 'variant':
      return String(lookup.variants.get(String(v))?.name ?? '(ไม่พบขนาด)')
    case 'status':
      return ORDER_STATUS_LABEL[String(v)] ?? String(v)
    case 'time':
      return formatTime(String(v))
    case 'deleted':
      return 'ลบแล้ว'
    default:
      if (c.table_name === 'order_lines' && c.column_name === 'status') return LINE_STATUS_LABEL[String(v)] ?? String(v)
      if (c.column_name === 'channel') return CHANNEL_LABEL[String(v)] ?? String(v)
      // Quantities have no unit in the schema yet, so the number is shown alone (spec 5: "{n}")
      return String(v)
  }
}

/** Two values of a field are the same (money compared in satang, so 10 equals "10.00") */
export function sameValue(c: Pick<SyncConflict, 'table_name' | 'column_name'>, a: unknown, b: unknown): boolean {
  if (isEmpty(a) || isEmpty(b)) return isEmpty(a) && isEmpty(b)
  const kind = fieldOf(c).kind
  if (kind === 'money') return toSatang(a as number | string) === toSatang(b as number | string)
  if (kind === 'qty') return Number(a) === Number(b)
  return String(a) === String(b)
}

/** "14:05", or "3 ธ.ค. 14:05" when not today */
export function formatTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return ''
  const d = new Date(iso)
  const time = d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (new Date(now).toDateString() === d.toDateString()) return time
  return `${d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })} ${time}`
}

/** "เครื่อง B · สมศรี · 14:05" (parts that are not known are left out) */
export function whoLine(
  deviceId: string | null | undefined,
  userId: string | null | undefined,
  at: string | null | undefined,
  lookup: Lookup,
  now?: number,
): string {
  const code = deviceId ? lookup.devices.get(deviceId) : undefined
  const name = userId ? (lookup.names.get(userId) ?? 'ไม่ทราบชื่อ') : undefined
  return [code ? `เครื่อง ${code}` : null, name, formatTime(at, now) || null].filter(Boolean).join(' · ')
}

/** "บิล A-261129-0042 · โต๊ะ 5" / "บิล B-261129-0017 · กลับบ้าน" */
export function billTitle(orderId: string, lookup: Lookup): string {
  const o = lookup.orders.get(orderId)
  if (!o) return 'บิล (ยังไม่มีข้อมูลในเครื่อง)'
  const parts = [`บิล ${String(o.bill_no ?? '')}`]
  if (o.channel === 'takeaway') parts.push('กลับบ้าน')
  else if (o.channel === 'preorder') parts.push('สั่งล่วงหน้า')
  else if (o.table_id) parts.push(`โต๊ะ ${String(lookup.tables.get(String(o.table_id))?.name ?? '')}`)
  return parts.join(' · ')
}

function menuName(c: SyncConflict, lookup: Lookup): string {
  const line = lookup.lines.get(c.row_id)
  const item = line ? lookup.menuItems.get(String(line.menu_item_id)) : undefined
  return String(item?.name ?? 'รายการอาหาร')
}

/** "ส่วนลด" for the bill, "ข้าวผัดกุ้ง · จำนวน" for a line */
export function fieldLabel(c: SyncConflict, lookup: Lookup): string {
  const { label } = fieldOf(c)
  return c.table_name === 'order_lines' ? `${menuName(c, lookup)} · ${label}` : label
}

/** The local row the conflict is about (bill or line), if this tablet has it */
function rowOf(c: SyncConflict, lookup: Lookup): Row | undefined {
  return c.table_name === 'orders' ? lookup.orders.get(c.row_id) : lookup.lines.get(c.row_id)
}

export type RevertState = { allowed: true } | { allowed: false; reason: string }

/** Whether "ใช้ค่านี้แทน" can be used (spec 4.4). Hidden altogether for anyone but the owner. */
export function revertState(c: SyncConflict, lookup: Lookup): RevertState {
  if (c.table_name === 'orders' && c.column_name === 'status') {
    return { allowed: false, reason: 'สถานะบิลย้อนกลับไม่ได้' }
  }
  if (!canRevert(c)) return { allowed: false, reason: 'ช่องนี้เปลี่ยนจากหน้านี้ไม่ได้ ให้แก้ที่บิล' }
  const order = lookup.orders.get(c.order_id)
  const row = rowOf(c, lookup)
  if (!order || !row) return { allowed: false, reason: 'ใช้ไม่ได้ ยังไม่มีบิลนี้ในเครื่อง' }
  if (order.status !== 'open') return { allowed: false, reason: 'ใช้ไม่ได้ บิลนี้ปิดไปแล้ว' }
  if (c.table_name === 'order_lines') {
    if (row.status === 'voided') return { allowed: false, reason: 'ใช้ไม่ได้ รายการนี้ถูกยกเลิกแล้ว' }
    if (row.status !== 'new') return { allowed: false, reason: 'ใช้ไม่ได้ ส่งครัวแล้ว' }
  }
  if (lookup.blockedOrders.has(c.order_id)) {
    return { allowed: false, reason: 'ใช้ไม่ได้ บิลนี้มีรายการส่งไม่ผ่าน ดูแท็บ “ส่งไม่ผ่าน” ก่อน' }
  }
  return { allowed: true }
}

// ---------------------------------------------------------------------------
// Cards: one per bill
// ---------------------------------------------------------------------------
export interface Side {
  tag: string
  value: string
  who: string
}

export interface FieldView {
  conflict: SyncConflict
  label: string
  inUse: Side
  replaced: Side
  revert: RevertState
}

export interface BillCard {
  orderId: string
  title: string
  /** "แก้ซ้อนกัน 2 ช่อง · พบเมื่อ 14:07" */
  subtitle: string
  detectedAt: string
  /** Fields shown side by side: the open ones on a card still to review, all of them once done */
  fields: FieldView[]
  /**
   * Fields of a card still to review that the owner already handled: folded into one line,
   * "ส่วนลด: เปลี่ยนเป็น 0 บาทแล้ว · สมชาย 13:15" (1 card = 1 bill, spec 4.2 / brand §8)
   */
  handled: HandledLine[]
  /** Ids "ตรวจแล้ว" marks (and "เลิกทำ" opens again) */
  openIds: string[]
  clockWarning: string | null
  /** Shown on reviewed cards: who reviewed or changed it, and when */
  doneLines: DoneLine[]
}

export interface HandledLine {
  id: string
  text: string
  /** "· สมชาย 13:15" */
  by: string
}

export interface DoneLine {
  icon: Extract<IconName, 'check' | 'undo'>
  text: string
}

function isDone(c: SyncConflict): boolean {
  return c.status !== 'open'
}

/** Reviewed conflicts older than REVIEW_KEEP_DAYS are no longer listed */
export function isKept(c: SyncConflict, now: number = Date.now()): boolean {
  const at = Date.parse(c.reviewed_at ?? c.detected_at)
  return !Number.isFinite(at) || now - at <= REVIEW_KEEP_DAYS * 24 * 60 * 60_000
}

function clockWarning(list: SyncConflict[], lookup: Lookup): string | null {
  const codes = new Set<string>()
  for (const c of list) {
    for (const [dev, skew] of [
      [c.winner_device_id, c.winner_clock_skew_ms],
      [c.loser_device_id, c.loser_clock_skew_ms],
    ] as const) {
      if (dev && typeof skew === 'number' && Math.abs(skew) > CLOCK_WARN_MS) codes.add(lookup.devices.get(dev) ?? '?')
    }
  }
  if (codes.size === 0) return null
  return `นาฬิกาเครื่อง ${[...codes].sort().join(' และ ')} อาจไม่ตรง ค่าที่ใช้อยู่อาจไม่ใช่ค่าที่แก้ทีหลังจริง`
}

function fieldView(c: SyncConflict, lookup: Lookup, now: number): FieldView {
  const winner: Side = {
    tag: 'ใช้อยู่ตอนนี้',
    value: formatValue(c, c.winner_value, lookup),
    who: whoLine(c.winner_device_id, c.winner_by, c.winner_updated_at, lookup, now),
  }
  const loser: Side = {
    tag: 'ถูกแทนที่',
    value: formatValue(c, c.loser_value, lookup),
    who: whoLine(c.loser_device_id, c.loser_by, c.loser_updated_at, lookup, now),
  }
  if (c.status === 'reverted') {
    // The owner chose the replaced value: it is the one in use now (mockup E)
    return {
      conflict: c,
      label: fieldLabel(c, lookup),
      inUse: { ...loser, tag: winner.tag, who: `เปลี่ยนโดย ${nameOf(c.reviewed_by, lookup)} · ${formatTime(c.reviewed_at, now)}` },
      replaced: { ...winner, tag: loser.tag },
      revert: { allowed: false, reason: '' },
    }
  }
  return { conflict: c, label: fieldLabel(c, lookup), inUse: winner, replaced: loser, revert: revertState(c, lookup) }
}

/**
 * One card per bill (spec 4.2). A bill with any field still open is under "ยังไม่ตรวจ"; the
 * fields already handled stay on that card as folded lines, so the card never splits in two.
 * The card moves to "ตรวจแล้ว" when every field is handled.
 */
export function buildBillCards(
  conflicts: SyncConflict[],
  lookup: Lookup,
  filter: 'open' | 'done',
  now: number = Date.now(),
): BillCard[] {
  const byBill = new Map<string, SyncConflict[]>()
  for (const c of conflicts) {
    if (isDone(c) && !isKept(c, now)) continue
    byBill.set(c.order_id, [...(byBill.get(c.order_id) ?? []), c])
  }

  const cards: BillCard[] = []
  for (const [orderId, list] of byBill) {
    const open = list.filter((c) => !isDone(c))
    if (filter === 'open' ? open.length === 0 : open.length > 0) continue
    list.sort((a, b) => a.detected_at.localeCompare(b.detected_at))
    const detectedAt = list.reduce((m, c) => (c.detected_at > m ? c.detected_at : m), list[0]?.detected_at ?? '')
    const compared = filter === 'open' ? open : list
    const handled =
      filter === 'open'
        ? list.filter(isDone).map((c): HandledLine => {
            const label = fieldLabel(c, lookup)
            return {
              id: c.id,
              text: c.status === 'reverted' ? `${label}: เปลี่ยนเป็น ${formatValue(c, c.loser_value, lookup)}แล้ว` : `${label}: ตรวจแล้ว`,
              by: `· ${nameOf(c.reviewed_by, lookup)} ${formatTime(c.reviewed_at, now)}`,
            }
          })
        : []
    const doneLines: DoneLine[] = []
    if (filter === 'done') {
      const seen = new Set<string>()
      for (const c of list) {
        const line: DoneLine =
          c.status === 'reverted'
            ? { icon: 'undo', text: `เปลี่ยนเป็นค่าที่ถูกแทนที่โดย ${nameOf(c.reviewed_by, lookup)} · ${formatTime(c.reviewed_at, now)}` }
            : { icon: 'check', text: `ตรวจแล้วโดย ${nameOf(c.reviewed_by, lookup)} · ${formatTime(c.reviewed_at, now)}` }
        if (!seen.has(line.text)) doneLines.push(line)
        seen.add(line.text)
      }
    }
    cards.push({
      orderId,
      title: billTitle(orderId, lookup),
      subtitle: `แก้ซ้อนกัน ${list.length} ช่อง · พบเมื่อ ${formatTime(detectedAt, now)}`,
      detectedAt,
      fields: compared.map((c) => fieldView(c, lookup, now)),
      handled,
      openIds: open.map((c) => c.id),
      clockWarning: clockWarning(compared, lookup),
      doneLines,
    })
  }
  // Newest first
  return cards.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))
}

function nameOf(userId: string | null, lookup: Lookup): string {
  return userId ? (lookup.names.get(userId) ?? 'ไม่ทราบชื่อ') : 'ไม่ทราบชื่อ'
}

/** Bills with at least one conflict not reviewed yet */
export function openBillCount(conflicts: SyncConflict[]): number {
  return new Set(conflicts.filter((c) => c.status === 'open').map((c) => c.order_id)).size
}

// ---------------------------------------------------------------------------
// "ตรวจแล้ว" and "เลิกทำ"
// ---------------------------------------------------------------------------
/** Patches that mark these conflicts reviewed (or open again, for undo). Work offline. */
export function reviewItems(ids: string[], status: 'reviewed' | 'open', actorId: string, now: number = Date.now()): BatchItem[] {
  return ids.map((id) => ({
    table: 'sync_conflicts',
    op: 'update' as const,
    row:
      status === 'reviewed'
        ? { id, status, reviewed_by: actorId, reviewed_at: new Date(now).toISOString() }
        : { id, status, reviewed_by: null, reviewed_at: null },
  }))
}

// ---------------------------------------------------------------------------
// "ใช้ค่านี้แทน"
// ---------------------------------------------------------------------------
export interface RevertPlan {
  title: string
  subtitle: string
  change: { label: string; from: string; to: string }
  net: { from: string; to: string } | null
  warning: string | null
  confirmLabel: string
  /** Built from the rows when the dialog opened; build again with revertPlan(conflict, ...) to save */
  items: BatchItem[]
  conflict: SyncConflict
}

/** Bill total from its lines (rule: totals always come from lines), in satang */
function netSatang(orderId: string, lookup: Lookup, override?: { lineId?: string; qty?: unknown; discount?: unknown }): number {
  let sum = 0
  for (const l of lookup.lines.values()) {
    if (l.order_id !== orderId || l.status === 'voided' || l.deleted_at) continue
    const qty = override && override.lineId === l.id ? Number(override.qty) : Number(l.qty)
    sum += qty * toSatang(l.unit_price as number | string)
  }
  const order = lookup.orders.get(orderId)
  const discount = override && 'discount' in override ? override.discount : order?.discount_total
  return sum - (isEmpty(discount) ? 0 : toSatang(discount as number | string))
}

export function revertPlan(
  c: SyncConflict,
  lookup: Lookup,
  actor: { id: string; name: string },
  storeId: string,
  now: number = Date.now(),
): RevertPlan {
  const state = revertState(c, lookup)
  if (!state.allowed) throw new Error(state.reason)
  const row = rowOf(c, lookup) as Row
  const current = row[c.column_name]
  const to = c.loser_value
  const toText = formatValue(c, to, lookup)
  const curText = formatValue(c, current, lookup)
  const { label } = fieldOf(c)

  let net: RevertPlan['net'] = null
  if (c.column_name === 'discount_total' || c.column_name === 'qty') {
    const before = netSatang(c.order_id, lookup)
    const after = netSatang(
      c.order_id,
      lookup,
      c.column_name === 'qty' ? { lineId: c.row_id, qty: to } : { discount: to },
    )
    if (before !== after) net = { from: bahtText(before / 100), to: bahtText(after / 100) }
  }

  const changedSince = !sameValue(c, current, c.winner_value)
  const warning = changedSince
    ? `หลังจากนั้นมีคนแก้ช่องนี้อีก ตอนนี้เป็น ${curText} (${whoLine(
        row.updated_device_id as string | null,
        row.updated_by as string | null,
        row.updated_at as string | null,
        lookup,
        now,
      )}) ถ้ายืนยัน จะเปลี่ยนจาก ${curText} เป็น ${toText}`
    : null

  const at = new Date(now).toISOString()
  const items: BatchItem[] = [
    { table: c.table_name, row: { ...row, [c.column_name]: to } },
    {
      table: 'audit_log',
      row: {
        id: uuidv7(now),
        store_id: storeId,
        action: 'use_replaced_value',
        ref_table: c.table_name,
        ref_id: c.row_id,
        reason: REVERT_REASON,
        actor_id: actor.id,
        created_at: at,
        detail: { conflict_id: c.id, order_id: c.order_id, column: c.column_name, from: current ?? null, to: to ?? null },
      },
    },
    { table: 'sync_conflicts', op: 'update', row: { id: c.id, status: 'reverted', reviewed_by: actor.id, reviewed_at: at } },
  ]

  return {
    title: c.table_name === 'order_lines' ? `เปลี่ยน${label}ของ${menuName(c, lookup)}?` : `เปลี่ยน${label}ของบิลนี้?`,
    subtitle: billTitle(c.order_id, lookup),
    change: { label, from: curText, to: toText },
    net,
    warning,
    // A bare number does not say what it is: "ยืนยัน ใช้จำนวน 3" (brand §8)
    confirmLabel: fieldOf(c).kind === 'qty' ? `ยืนยัน ใช้จำนวน ${toText}` : `ยืนยัน ใช้ ${toText}`,
    items,
    conflict: c,
  }
}

// ---------------------------------------------------------------------------
// "ส่งไม่ผ่าน": refused changes, one card per cause
// ---------------------------------------------------------------------------
export interface FailedGroup {
  root: OutboxEntry & { seq: number }
  held: (OutboxEntry & { seq: number })[]
  /** Payments are never discarded: the money was really taken */
  canDiscard: boolean
}

export function groupFailed(failed: OutboxEntry[]): FailedGroup[] {
  const withSeq = failed.filter((e): e is OutboxEntry & { seq: number } => e.seq !== undefined)
  const seqs = new Set(withSeq.map((e) => e.seq))
  const isRoot = (e: OutboxEntry) => e.blocked_by === undefined || !seqs.has(e.blocked_by)
  return withSeq
    .filter(isRoot)
    .sort((a, b) => a.seq - b.seq)
    .map((root) => {
      const held = withSeq.filter((e) => !isRoot(e) && e.blocked_by === root.seq).sort((a, b) => a.seq - b.seq)
      return { root, held, canDiscard: ![root, ...held].some((e) => e.table === 'payments') }
    })
}

const LOCKED_TEXT: Record<string, string> = {
  paid: 'บิลนี้ชำระเงินแล้ว แก้ไม่ได้',
  cancelled: 'บิลนี้ยกเลิกแล้ว แก้ไม่ได้',
  voided: 'บิลนี้ Void แล้ว แก้ไม่ได้',
}

const RULE_TEXT: [string, string][] = [
  ['void_needs_paid', 'บิลนี้ยังไม่ได้ชำระ Void ไม่ได้'],
  ['void_needs_reason', 'Void ต้องใส่เหตุผล'],
  ['bill_must_start_open', 'บิลใหม่ต้องเริ่มเป็นบิลเปิดก่อน'],
  ['bill_not_found', 'ไม่พบบิลนี้ในร้าน'],
  ['command_id_reused', 'คำสั่งนี้ซ้ำกับคำสั่งอื่น ส่งไม่ได้'],
  ['cancel_has_payment', 'บิลนี้รับเงินแล้ว ยกเลิกไม่ได้'],
  ['bill_no_delete', 'ลบบิลไม่ได้ ให้ยกเลิกบิลแทน'],
  ['line_no_delete', 'ลบรายการไม่ได้ ให้ยกเลิกรายการแทน'],
  ['line_locked', 'รายการนี้ส่งครัวแล้ว แก้ไม่ได้'],
  ['total_mismatch', 'ยอดบิลเปลี่ยน ตรวจบิลแล้วชำระใหม่'],
  ['bill_already_paid', 'บิลนี้ชำระแล้วจากเครื่องอื่น กรุณาคืนเงินลูกค้า'],
  ['unsent_lines', 'ยังมีรายการที่ยังไม่ส่งเข้าครัว กรุณาส่งหรือลบก่อนชำระเงิน'],
  ['bill_locked', 'บิลนี้ปิดไปแล้ว แก้ไม่ได้'],
  ['pay_empty_bill', 'บิลนี้ยังไม่มีรายการอาหาร ชำระเงินไม่ได้'],
  ['payment_sum_mismatch', 'ยอดรับชำระไม่ตรงกับยอดบิล'],
  ['payment_required', 'กรุณาระบุยอดรับชำระ'],
  ['payment_insufficient', 'เงินสดที่รับมาน้อยกว่ายอดชำระ'],
  ['cancel_needs_reason', 'การยกเลิกบิลต้องใส่เหตุผล'],
  ['discount_needs_reason', 'การให้ส่วนลดต้องใส่เหตุผล'],
  ['bad_discount', 'ส่วนลดต้องไม่ติดลบ'],
  ['discount_exceeds_total', 'ส่วนลดเกินยอดรวมของบิล'],
  ['line_not_found', 'ไม่พบรายการอาหารนี้ในบิล'],
]

/** The cause in plain Thai (spec 6.1); the server's own text is kept for the developer */
export function refusedReason(message: string | undefined): { text: string; tech: string | null } {
  const m = message ?? ''
  // 0006: a closed bill is locked (checked before the permission rule: it is not a missing right)
  const locked = /bill_locked: bill \S+ is (paid|cancelled|voided)/i.exec(m)
  if (locked) return { text: LOCKED_TEXT[(locked[1] as string).toLowerCase()] as string, tech: null }
  // BILL_LIFECYCLE rules with their own code (0006, 0007)
  for (const [code, text] of RULE_TEXT) if (m.includes(`${code}:`)) return { text, tech: null }
  if (/is already (paid|cancelled)/i.test(m))return { text: 'บิลนี้ถูกปิดไปแล้วจากอีกเครื่อง', tech: null }
  if (/42501|permission denied|row-level security|only owner\/cashier/i.test(m)) {
    return { text: 'ผู้ใช้นี้ไม่มีสิทธิ์ทำรายการนี้', tech: null }
  }
  return { text: 'เซิร์ฟเวอร์ไม่รับ', tech: m ? `ข้อความจากระบบ: ${m}` : null }
}

const ENTRY_LABEL: Record<string, { label: string; icon: IconName }> = {
  orders: { label: 'การแก้บิล', icon: 'receipt' },
  sync_conflicts: { label: 'การตรวจบิลที่แก้ซ้อนกัน', icon: 'check' },
  order_lines: { label: 'รายการในบิล', icon: 'receipt' },
  order_line_modifiers: { label: 'ตัวเลือกของรายการ', icon: 'receipt' },
  payments: { label: 'การรับชำระ', icon: 'cash' },
  voided_bills: { label: 'การ Void บิล', icon: 'receipt' },
  // 0007: label by command type below (COMMAND_LABEL)
  commands: { label: 'คำสั่ง', icon: 'receipt' },
  stock_movements: { label: 'การเคลื่อนไหวสต็อก', icon: 'box' },
  audit_log: { label: 'บันทึกการแก้ไข', icon: 'list' },
  print_jobs: { label: 'งานพิมพ์', icon: 'receipt' },
  devices: { label: 'เครื่อง', icon: 'tablet' },
  cash_shifts: { label: 'กะ', icon: 'clock' },
}

const COMMAND_LABEL: Record<string, string> = {
  void_bill: 'การ Void บิล',
  pay_bill: 'การรับชำระเงิน',
  cancel_bill: 'การยกเลิกบิล',
  void_line: 'การยกเลิกรายการ',
  set_discount: 'การแก้ส่วนลด',
}

/** The one field a change edits, when it edits exactly one we have a name for */
function onlyField(e: OutboxEntry): { label: string; kind: Kind } | undefined {
  const changed = Array.isArray(e.row.changed_cols) ? (e.row.changed_cols as string[]) : []
  return changed.length === 1 ? FIELDS[e.table]?.[changed[0] as string] : undefined
}

/** Line icon shown before entryTitle */
export function entryIcon(e: OutboxEntry): IconName {
  if (onlyField(e)) return 'tag'
  return ENTRY_LABEL[e.table]?.icon ?? 'list'
}

/** "การรับชำระ · บิล A-261129-0042 · 185 บาท", "แก้ส่วนลด · บิล A-261129-0042" */
export function entryTitle(e: OutboxEntry, lookup: Lookup): string {
  const only = onlyField(e)
  const refund = e.table === 'payments' && e.row.kind === 'refund'
  const command = e.op === 'command' ? COMMAND_LABEL[String(e.row.type)] : undefined
  const parts = [
    only ? `แก้${only.label}` : refund ? 'การคืนเงิน' : (command ?? ENTRY_LABEL[e.table]?.label ?? e.table),
  ]
  const orderId = e.table === 'orders' ? e.key : (e.row.order_id as string | undefined)
  const order = orderId ? lookup.orders.get(orderId) : undefined
  if (order?.bill_no) parts.push(`บิล ${String(order.bill_no)}`)
  // A refund is stored negative; the card shows how much went back
  if (e.table === 'payments' && !isEmpty(e.row.amount)) parts.push(bahtText(Math.abs(Number(e.row.amount))))
  return parts.join(' · ')
}

/** How many changes in the group the given user made, for "รวมการเปลี่ยนที่คุณทำเอง n รายการ" */
export function mineCount(group: FailedGroup, userId: string): number {
  return [group.root, ...group.held].filter((e) => e.actor_id === userId).length
}

/** "บันทึกไม่สำเร็จ ลองอีกครั้ง" plus the system text in small grey under it */
export function saveError(e: unknown): { text: string; tech: string } {
  return { text: 'บันทึกไม่สำเร็จ ลองอีกครั้ง', tech: `ข้อความจากระบบ: ${e instanceof Error ? e.message : String(e)}` }
}

/** Rewind a table's pull cursor to `syncedAt` (or null if unknown), never advancing forward */
async function rewindCursor(db: PosDB, table: string, syncedAt: string | null): Promise<void> {
  const cur = (await db.sync_state.get(table))?.cursor ?? null
  if (cur === null) return
  const targetMs = syncedAt ? Date.parse(syncedAt) : Number.NaN
  const curMs = Date.parse(cur)
  const next = Number.isFinite(targetMs) ? (!Number.isFinite(curMs) || targetMs < curMs ? syncedAt : cur) : null
  if (next !== cur) await db.sync_state.put({ table, cursor: next })
}

/**
 * "ยกเลิกรายการนี้": drop a refused change and the changes held behind it, never payments.
 * Writes audit_log with what was dropped. Rows that never came from the server are removed
 * from this tablet; the affected tables' cursors rewind to the dropped row's synced_at (or
 * null if unknown), so the next pull restores the server's copy without re-reading earlier rows.
 * Returns how many outbox entries were dropped.
 */
export async function discardFailedGroup(
  db: PosDB,
  ctx: WriteCtx & { storeId: string },
  rootSeq: number,
  now: number = Date.now(),
): Promise<number> {
  const read = async () => {
    const root = await db.outbox.get(rootSeq)
    if (!root || root.status !== 'failed') throw new Error('this change is no longer waiting')
    const held = await db.outbox
      .where('status')
      .equals('failed')
      .filter((e) => e.blocked_by === rootSeq)
      .toArray()
    return [root, ...held]
  }
  const peek = await read()
  const tables = [...new Set(peek.map((e) => e.table))]
  const scope = [db.outbox, db.sync_state, db.meta, db.table('audit_log'), ...tables.map((t) => db.table(t))]

  return db.transaction('rw', scope, async () => {
    const group = await read()
    if (group.some((e) => e.table === 'payments')) throw new Error('payments cannot be discarded')
    if (group.some((e) => !tables.includes(e.table))) throw new Error('the list changed, try again')

    await db.outbox.bulkDelete(group.map((e) => e.seq as number))
    for (const e of group) {
      const t = tableByName(e.table)
      const left = await db.outbox.where('[table+key]').equals([e.table, e.key]).count()
      const local = (await db.table(e.table).get(dexieKey(t, e.row))) as Row | undefined
      const syncedAt =
        (typeof local?.synced_at === 'string' && local.synced_at) ||
        (typeof e.row.synced_at === 'string' && e.row.synced_at) ||
        null
      // A row that came from the server (synced_at set) stays and is overwritten by the next
      // pull. One that never did may not exist there, so it is removed from this tablet.
      if (left === 0 && local && !local.synced_at && t.writeOp !== 'update') await db.table(e.table).delete(dexieKey(t, e.row))
      if (t.pull !== false) await rewindCursor(db, e.table, syncedAt)
    }

    await saveRows(db, ctx, [
      {
        table: 'audit_log',
        row: {
          id: uuidv7(now),
          store_id: ctx.storeId,
          action: 'discard_refused_change',
          ref_table: group[0]?.table ?? null,
          ref_id: tableByName(group[0]?.table ?? 'audit_log').pk.length === 1 ? (group[0]?.key ?? null) : null,
          reason: DISCARD_REASON,
          actor_id: ctx.actorId,
          created_at: new Date(now).toISOString(),
          detail: {
            entries: group.map((e) => ({ table: e.table, key: e.key, op: e.op, row: e.row, error: e.last_error ?? null })),
          },
        },
      },
    ])
    return group.length
  })
}
