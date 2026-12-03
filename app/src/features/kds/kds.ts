import { saveRow, saveRows, type BatchItem, type WriteCtx } from '../../db/repo'
import {
  normalizeKdsConfig,
  type CategoryStation,
  type KdsConfig,
  type KdsStation,
  type PosDB,
  type Row,
  type Store,
} from '../../db/schema'
import { elapsedMinutes, orderHeading } from '../../lib/orderFormat'
import { uuidv7 } from '../../lib/uuid'

export const DONE_WINDOW_MS = 30 * 60_000
export const FAILED_PRINT_WINDOW_MS = 2 * 60 * 60_000

export function recentFailedKitchenPrintJobs(
  printJobs: readonly Row[],
  nowMs = Date.now(),
  windowMs = FAILED_PRINT_WINDOW_MS,
): Row[] {
  return printJobs.filter((j) => {
    if (j.deleted_at || j.status !== 'failed') return false
    if (j.kind !== 'kitchen_ticket' && j.kind !== 'bar_ticket') return false
    const ts = Date.parse(String(j.updated_at ?? j.created_at ?? ''))
    return Number.isFinite(ts) && nowMs - ts <= windowMs
  })
}

export type KdsUrgency = 'normal' | 'warn' | 'urgent'

export interface KdsTicketLine {
  id: string
  qty: number
  itemName: string
  variantName: string | null
  pills: string[]
  status: 'sent' | 'preparing'
  sentAt: string
}

export interface KdsTicket {
  ticketKey: string
  orderId: string
  billNo: string
  channel: string
  heading: string
  station: KdsStation
  stationLabel: string
  sentAt: string
  waitMinutes: number
  urgency: KdsUrgency
  lines: KdsTicketLine[]
  allPreparing: boolean
}

export interface KdsDoneTicket {
  ticketKey: string
  orderId: string
  billNo: string
  heading: string
  station: KdsStation
  stationLabel: string
  finishedAt: string
  finishedMs: number
  durationMinutes: number
  allServed: boolean
  summary: string
}

export interface KdsSnapshot {
  store: Store | null
  categories: Row[]
  menuItems: Row[]
  variants: Row[]
  modifiers: Row[]
  tables: Row[]
  orders: Row[]
  lines: Row[]
  lineModifiers: Row[]
  printJobs: Row[]
}

export class KdsBillClosedError extends Error {
  constructor(message = 'บิลนี้ปิดแล้ว รายการถูกนำออกจากคิว') {
    super(message)
    this.name = 'KdsBillClosedError'
  }
}

export function stationLabel(station: KdsStation | 'receipt'): string {
  if (station === 'kitchen') return 'ครัว'
  if (station === 'bar') return 'บาร์'
  return 'ใบเสร็จหน้าร้าน'
}

export function ticketUrgency(waitMinutes: number): KdsUrgency {
  if (waitMinutes >= 15) return 'urgent'
  if (waitMinutes >= 10) return 'warn'
  return 'normal'
}

export function stationOfMenuItem(
  menuItemId: string,
  menuById: ReadonlyMap<string, Row>,
  categoryById: ReadonlyMap<string, Row>,
): CategoryStation {
  const item = menuById.get(menuItemId)
  const catId = typeof item?.category_id === 'string' ? item.category_id : null
  const cat = catId ? categoryById.get(catId) : undefined
  const st = cat?.station
  if (st === 'bar' || st === 'none' || st === 'kitchen') return st
  return 'kitchen'
}

function groupByKey<T>(rows: readonly T[], keyFn: (row: T) => string | null): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const r of rows) {
    const k = keyFn(r)
    if (!k) continue
    const list = map.get(k)
    if (list) list.push(r)
    else map.set(k, [r])
  }
  return map
}

export function describeKdsLine(
  line: Row,
  modsByLineId: ReadonlyMap<string, Row[]>,
  menuById: ReadonlyMap<string, Row>,
  variantById: ReadonlyMap<string, Row>,
  modifierById: ReadonlyMap<string, Row>,
): { itemName: string; variantName: string | null; qty: number; pills: string[] } {
  const item = menuById.get(String(line.menu_item_id))
  const variant = typeof line.variant_id === 'string' ? variantById.get(line.variant_id) : undefined
  const activeMods = (modsByLineId.get(String(line.id)) ?? []).filter((m) => !m.deleted_at)
  const modNames = activeMods
    .map((m) => {
      const def = modifierById.get(String(m.modifier_id))
      return typeof def?.name === 'string' ? def.name.trim() : ''
    })
    .filter(Boolean)
  const modSet = new Set(modNames)

  const pills: string[] = [...modNames]
  const sweet = typeof line.sweetness === 'string' ? line.sweetness.trim() : ''
  if (sweet && !modSet.has(sweet)) pills.push(sweet)
  const spice = typeof line.spice === 'string' ? line.spice.trim() : ''
  if (spice) pills.push(spice)
  const note = typeof line.note === 'string' ? line.note.trim() : ''
  if (note) pills.push(`หมายเหตุ: ${note}`)

  return {
    itemName: typeof item?.name === 'string' ? item.name : 'รายการอาหาร',
    variantName: typeof variant?.name === 'string' ? variant.name : null,
    qty: Number(line.qty) || 1,
    pills,
  }
}

function buildLookups(input: {
  categories: readonly Row[]
  menuItems: readonly Row[]
  variants: readonly Row[]
  modifiers: readonly Row[]
  tables: readonly Row[]
  lineModifiers: readonly Row[]
}) {
  const categoryById = new Map(input.categories.filter((c) => !c.deleted_at).map((c) => [String(c.id), c]))
  const menuById = new Map(input.menuItems.map((m) => [String(m.id), m]))
  const variantById = new Map(input.variants.map((v) => [String(v.id), v]))
  const modifierById = new Map(input.modifiers.map((m) => [String(m.id), m]))
  const tablesById = new Map(
    input.tables.filter((t) => !t.deleted_at).map((t) => [String(t.id), { name: String(t.name ?? '') }]),
  )
  const modsByLineId = groupByKey(
    input.lineModifiers.filter((m) => !m.deleted_at),
    (m) => (typeof m.order_line_id === 'string' ? m.order_line_id : null),
  )
  return { categoryById, menuById, variantById, modifierById, tablesById, modsByLineId }
}

/**
 * Groups active kitchen/bar lines ('sent', 'preparing') by order_id + station, sorted FIFO (oldest first).
 * Strictly enforces BILL_LIFECYCLE Q10: excludes non-open or soft-deleted orders, voided/deleted lines,
 * and categories mapped to 'none'.
 */
export function buildKdsTickets(input: {
  orders: readonly Row[]
  lines: readonly Row[]
  lineModifiers: readonly Row[]
  categories: readonly Row[]
  menuItems: readonly Row[]
  variants: readonly Row[]
  modifiers: readonly Row[]
  tables: readonly Row[]
  nowMs?: number
}): KdsTicket[] {
  const nowMs = input.nowMs ?? Date.now()
  const { categoryById, menuById, variantById, modifierById, tablesById, modsByLineId } = buildLookups(input)

  // Q10: only open, non-deleted bills can appear on KDS
  const openOrders = new Map<string, Row>()
  for (const o of input.orders) {
    if (o.status === 'open' && !o.deleted_at) openOrders.set(String(o.id), o)
  }

  const grouped = new Map<string, { order: Row; station: KdsStation; rows: Row[] }>()
  for (const line of input.lines) {
    if (line.deleted_at || line.status === 'voided') continue
    if (line.status !== 'sent' && line.status !== 'preparing') continue
    const order = openOrders.get(String(line.order_id))
    if (!order) continue
    const station = stationOfMenuItem(String(line.menu_item_id), menuById, categoryById)
    if (station === 'none') continue

    const key = `${order.id}:${station}`
    let bucket = grouped.get(key)
    if (!bucket) {
      bucket = { order, station, rows: [] }
      grouped.set(key, bucket)
    }
    bucket.rows.push(line)
  }

  const tickets: KdsTicket[] = []
  for (const [ticketKey, { order, station, rows }] of grouped) {
    rows.sort((a, b) => {
      const ta = String(a.sent_at ?? a.created_at ?? '')
      const tb = String(b.sent_at ?? b.created_at ?? '')
      return ta.localeCompare(tb) || String(a.id).localeCompare(String(b.id))
    })

    const ticketLines: KdsTicketLine[] = rows.map((line) => {
      const desc = describeKdsLine(line, modsByLineId, menuById, variantById, modifierById)
      return {
        id: String(line.id),
        qty: desc.qty,
        itemName: desc.itemName,
        variantName: desc.variantName,
        pills: desc.pills,
        status: line.status as 'sent' | 'preparing',
        sentAt: String(line.sent_at ?? line.created_at ?? order.opened_at ?? ''),
      }
    })

    let earliestAt = ticketLines[0]!.sentAt
    let earliestMs = Date.parse(earliestAt)
    for (const tl of ticketLines) {
      const ms = Date.parse(tl.sentAt)
      if (Number.isFinite(ms) && (!Number.isFinite(earliestMs) || ms < earliestMs)) {
        earliestMs = ms
        earliestAt = tl.sentAt
      }
    }

    const waitMinutes = elapsedMinutes(earliestAt, nowMs)
    tickets.push({
      ticketKey,
      orderId: String(order.id),
      billNo: String(order.bill_no ?? ''),
      channel: String(order.channel ?? 'dine_in'),
      heading: orderHeading(order, tablesById),
      station,
      stationLabel: stationLabel(station),
      sentAt: earliestAt,
      waitMinutes,
      urgency: ticketUrgency(waitMinutes),
      lines: ticketLines,
      allPreparing: ticketLines.every((l) => l.status === 'preparing'),
    })
  }

  // FIFO: oldest ticket first
  tickets.sort((a, b) => {
    const ma = Date.parse(a.sentAt)
    const mb = Date.parse(b.sentAt)
    const ta = Number.isFinite(ma) ? ma : 0
    const tb = Number.isFinite(mb) ? mb : 0
    return ta - tb || a.orderId.localeCompare(b.orderId) || a.station.localeCompare(b.station)
  })
  return tickets
}

/**
 * Read-only view of lines completed ('ready' or 'served') within the last 30 minutes, grouped by order_id + station.
 */
export function buildDoneTickets(input: {
  orders: readonly Row[]
  lines: readonly Row[]
  lineModifiers: readonly Row[]
  categories: readonly Row[]
  menuItems: readonly Row[]
  variants: readonly Row[]
  modifiers: readonly Row[]
  tables: readonly Row[]
  nowMs?: number
  windowMs?: number
}): KdsDoneTicket[] {
  const nowMs = input.nowMs ?? Date.now()
  const windowMs = input.windowMs ?? DONE_WINDOW_MS
  const { categoryById, menuById, variantById, modifierById, tablesById, modsByLineId } = buildLookups(input)

  const validOrders = new Map<string, Row>()
  for (const o of input.orders) {
    if (!o.deleted_at && o.status !== 'cancelled' && o.status !== 'voided') {
      validOrders.set(String(o.id), o)
    }
  }

  const grouped = new Map<string, { order: Row; station: KdsStation; rows: Row[] }>()
  for (const line of input.lines) {
    if (line.deleted_at || (line.status !== 'ready' && line.status !== 'served')) continue
    const order = validOrders.get(String(line.order_id))
    if (!order) continue
    const finishedAt = String(line.updated_at ?? line.sent_at ?? line.created_at ?? '')
    const finishedMs = Date.parse(finishedAt)
    if (!Number.isFinite(finishedMs) || nowMs - finishedMs > windowMs) continue

    const station = stationOfMenuItem(String(line.menu_item_id), menuById, categoryById)
    if (station === 'none') continue

    const key = `${order.id}:${station}`
    let bucket = grouped.get(key)
    if (!bucket) {
      bucket = { order, station, rows: [] }
      grouped.set(key, bucket)
    }
    bucket.rows.push(line)
  }

  const out: KdsDoneTicket[] = []
  for (const [ticketKey, { order, station, rows }] of grouped) {
    let maxFinishedAt = ''
    let maxFinishedMs = 0
    let minSentMs = Number.POSITIVE_INFINITY
    const parts: string[] = []

    for (const line of rows) {
      const fIso = String(line.updated_at ?? line.sent_at ?? line.created_at ?? '')
      const fMs = Date.parse(fIso)
      if (Number.isFinite(fMs) && fMs >= maxFinishedMs) {
        maxFinishedMs = fMs
        maxFinishedAt = fIso
      }
      const sMs = Date.parse(String(line.sent_at ?? line.created_at ?? fIso))
      if (Number.isFinite(sMs) && sMs < minSentMs) minSentMs = sMs

      const d = describeKdsLine(line, modsByLineId, menuById, variantById, modifierById)
      const name = d.variantName ? `${d.itemName} (${d.variantName})` : d.itemName
      parts.push(d.pills.length > 0 ? `${d.qty}× ${name} (${d.pills.join(', ')})` : `${d.qty}× ${name}`)
    }

    const durationMinutes = Number.isFinite(minSentMs)
      ? Math.max(0, Math.round((maxFinishedMs - minSentMs) / 60_000))
      : 0

    out.push({
      ticketKey,
      orderId: String(order.id),
      billNo: String(order.bill_no ?? ''),
      heading: orderHeading(order, tablesById),
      station,
      stationLabel: stationLabel(station),
      finishedAt: maxFinishedAt,
      finishedMs: maxFinishedMs,
      durationMinutes,
      allServed: rows.every((l) => l.status === 'served'),
      summary: parts.join(' · '),
    })
  }

  out.sort((a, b) => b.finishedMs - a.finishedMs || a.ticketKey.localeCompare(b.ticketKey))
  return out
}

/**
 * Builds print_jobs rows per station ('kitchen' / 'bar') when sending lines to kitchen.
 * Respects kds_config[station].mode ('kds' = no print job, 'print' or 'both' = enqueue print job)
 * and ignores categories mapped to 'none'.
 */
export function buildStationPrintJobsForSend(input: {
  order: Row
  sentLines: readonly Row[]
  lineModifiers: readonly Row[]
  categories: readonly Row[]
  menuItems: readonly Row[]
  variants: readonly Row[]
  modifiers: readonly Row[]
  tables: readonly Row[]
  store: Store | null
  sentByName?: string | null
  nowIso: string
}): Row[] {
  const { categoryById, menuById, variantById, modifierById, tablesById, modsByLineId } = buildLookups(input)
  const cfg = normalizeKdsConfig(input.store?.kds_config)

  const byStation = new Map<KdsStation, Row[]>()
  for (const line of input.sentLines) {
    const station = stationOfMenuItem(String(line.menu_item_id), menuById, categoryById)
    if (station === 'none') continue
    const list = byStation.get(station) ?? []
    list.push(line)
    byStation.set(station, list)
  }

  const jobs: Row[] = []
  const heading = orderHeading(input.order, tablesById)
  for (const station of ['kitchen', 'bar'] as const) {
    const stationLines = byStation.get(station)
    if (!stationLines || stationLines.length === 0) continue
    if (cfg[station].mode === 'kds') continue

    jobs.push({
      id: uuidv7(),
      store_id: input.order.store_id,
      kind: station === 'bar' ? 'bar_ticket' : 'kitchen_ticket',
      station,
      order_id: input.order.id,
      payload: {
        station,
        station_label: stationLabel(station),
        store_name: input.store?.name ?? 'หอมพริบพรี',
        bill_no: String(input.order.bill_no ?? ''),
        channel: String(input.order.channel ?? 'dine_in'),
        heading,
        sent_at: input.nowIso,
        sent_by_name: input.sentByName ?? '',
        items: stationLines.map((line) => {
          const d = describeKdsLine(line, modsByLineId, menuById, variantById, modifierById)
          return {
            qty: d.qty,
            name: d.itemName,
            variant: d.variantName,
            modifiers: d.pills,
          }
        }),
      },
      status: 'pending',
      error: null,
      printed_at: null,
      created_at: input.nowIso,
      updated_at: input.nowIso,
      deleted_at: null,
    })
  }
  return jobs
}

export const PRINTER_PORT = 9100
const LOCAL_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.local$/i

export function isAllowedPrinterHost(host: string): boolean {
  const clean = host.trim()
  if (!clean) return false
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean)
  if (m) {
    const octets = m.slice(1, 5)
    const nums = octets.map(Number)
    if (octets.some((o, i) => String(nums[i]) !== o || nums[i]! < 0 || nums[i]! > 255)) return false
    const [a, b, c, d] = nums as [number, number, number, number]
    if (a === 10) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    return a === 127 && b === 0 && c === 0 && d === 1
  }
  return LOCAL_HOST_RE.test(clean)
}

export function validatePrinterHostPort(
  host: string,
  port: number,
  opts?: { allowEmptyHost?: boolean },
): string | null {
  const clean = host.trim()
  if (!clean) {
    if (!opts?.allowEmptyHost) return 'กรุณากรอกที่อยู่เครื่องพิมพ์ในร้าน'
  } else if (!isAllowedPrinterHost(clean)) {
    return 'ที่อยู่เครื่องพิมพ์ต้องเป็นไอพีในวง LAN ของร้าน (เช่น 192.168.1.50)'
  }
  if (port !== PRINTER_PORT) return 'พอร์ตเครื่องพิมพ์รองรับเฉพาะ 9100'
  return null
}

export function validateKdsConfigPrinters(config: KdsConfig): string | null {
  for (const st of ['kitchen', 'bar', 'receipt'] as const) {
    const err = validatePrinterHostPort(config[st].printer_host, config[st].printer_port, { allowEmptyHost: true })
    if (err) return `${stationLabel(st)}: ${err}`
  }
  return null
}

export function buildTestPrintJob(input: {
  storeId: string
  storeName: string
  station: KdsStation | 'receipt'
  printerHost: string
  printerPort: number
  actorName: string
  nowIso?: string
}): Row {
  const err = validatePrinterHostPort(input.printerHost, input.printerPort)
  if (err) throw new Error(err)
  const at = input.nowIso ?? new Date().toISOString()
  return {
    id: uuidv7(),
    store_id: input.storeId,
    kind: 'test',
    station: input.station,
    order_id: null,
    payload: {
      station: input.station,
      station_label: stationLabel(input.station),
      store_name: input.storeName,
      printer_host: input.printerHost.trim(),
      printer_port: input.printerPort,
      requested_by: input.actorName,
      tested_at: at,
    },
    status: 'pending',
    error: null,
    printed_at: null,
    created_at: at,
    updated_at: at,
    deleted_at: null,
  }
}

// ---------------------------------------------------------------------------
// Dexie read & write actions (invoked via core.ts or unit tests)
// ---------------------------------------------------------------------------

export async function loadKdsSnapshot(source: PosDB): Promise<KdsSnapshot> {
  const [stores, categories, menuItems, variants, modifiers, tables, orders, lines, lineModifiers, printJobs] =
    await Promise.all([
      source.stores.toArray(),
      source.table('categories').toArray() as Promise<Row[]>,
      source.table('menu_items').toArray() as Promise<Row[]>,
      source.table('item_variants').toArray() as Promise<Row[]>,
      source.table('modifiers').toArray() as Promise<Row[]>,
      source.table('dining_tables').toArray() as Promise<Row[]>,
      source.table('orders').toArray() as Promise<Row[]>,
      source.table('order_lines').toArray() as Promise<Row[]>,
      source.table('order_line_modifiers').toArray() as Promise<Row[]>,
      source.table('print_jobs').toArray() as Promise<Row[]>,
    ])

  return {
    store: stores[0] ?? null,
    categories: categories
      .filter((c) => !c.deleted_at)
      .sort(
        (a, b) =>
          Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) ||
          String(a.name ?? '').localeCompare(String(b.name ?? ''), 'th'),
      ),
    menuItems,
    variants,
    modifiers,
    tables,
    orders,
    lines,
    lineModifiers,
    printJobs: printJobs.filter((j) => !j.deleted_at),
  }
}

/**
 * Advances one line forward: sent -> preparing -> ready.
 * Refuses if parent bill is not 'open' or deleted (Q10), or if line is voided/unsent.
 */
export async function advanceKdsLineInDb(
  db: PosDB,
  ctx: WriteCtx,
  lineId: string,
): Promise<'preparing' | 'ready' | null> {
  const line = (await db.table('order_lines').get(lineId)) as Row | undefined
  if (!line || line.deleted_at) throw new Error('ไม่พบรายการอาหารนี้')
  const order = (await db.table('orders').get(String(line.order_id))) as Row | undefined
  if (!order || order.deleted_at || order.status !== 'open') {
    throw new KdsBillClosedError()
  }
  if (line.status === 'voided') throw new Error('รายการนี้ถูกยกเลิกแล้ว')
  if (line.status === 'new') throw new Error('รายการนี้ยังไม่ถูกส่งเข้าครัว')

  const nextStatus = line.status === 'sent' ? 'preparing' : line.status === 'preparing' ? 'ready' : null
  if (!nextStatus) return null

  await saveRow(db, ctx, 'order_lines', { ...line, status: nextStatus })
  return nextStatus
}

/**
 * Marks all active ('sent' | 'preparing') lines of an open bill for a station as 'ready'.
 * Refuses if parent bill is not 'open' or deleted (Q10).
 */
export async function markTicketReadyInDb(
  db: PosDB,
  ctx: WriteCtx,
  orderId: string,
  station: KdsStation,
): Promise<number> {
  const order = (await db.table('orders').get(orderId)) as Row | undefined
  if (!order || order.deleted_at || order.status !== 'open') {
    throw new KdsBillClosedError()
  }

  const [lines, menuItems, categories] = await Promise.all([
    db.table('order_lines').where('order_id').equals(orderId).toArray() as Promise<Row[]>,
    db.table('menu_items').toArray() as Promise<Row[]>,
    db.table('categories').toArray() as Promise<Row[]>,
  ])

  const menuById = new Map(menuItems.map((m) => [String(m.id), m]))
  const categoryById = new Map(categories.filter((c) => !c.deleted_at).map((c) => [String(c.id), c]))

  const targets = lines.filter(
    (l) =>
      !l.deleted_at &&
      (l.status === 'sent' || l.status === 'preparing') &&
      stationOfMenuItem(String(l.menu_item_id), menuById, categoryById) === station,
  )
  if (targets.length === 0) return 0

  await saveRows(
    db,
    ctx,
    targets.map((l) => ({ table: 'order_lines', row: { ...l, status: 'ready' } })),
  )
  return targets.length
}

export async function saveStationSettingsInDb(
  db: PosDB,
  ctx: WriteCtx,
  input: {
    store: Store
    categories: readonly Row[]
    nextConfig: KdsConfig
    categoryStations: ReadonlyMap<string, CategoryStation>
  },
): Promise<void> {
  const err = validateKdsConfigPrinters(input.nextConfig)
  if (err) throw new Error(err)

  const normalized = normalizeKdsConfig(input.nextConfig)
  const now = new Date().toISOString()
  const items: BatchItem[] = []

  for (const cat of input.categories) {
    const desired = input.categoryStations.get(String(cat.id))
    if (!desired) continue
    const current: CategoryStation =
      cat.station === 'bar' || cat.station === 'none' || cat.station === 'kitchen' ? cat.station : 'kitchen'
    if (current !== desired) {
      items.push({
        table: 'categories',
        row: { ...cat, station: desired, updated_at: now },
      })
    }
  }

  items.push({
    table: 'stores',
    row: { id: input.store.id, kds_config: normalized },
  })

  await saveRows(db, ctx, items)
}

export async function enqueueTestPrintInDb(
  db: PosDB,
  ctx: WriteCtx,
  input: {
    storeId: string
    storeName: string
    station: KdsStation | 'receipt'
    printerHost: string
    printerPort: number
    actorName: string
  },
): Promise<Row> {
  const job = buildTestPrintJob(input)
  const cleanHost = input.printerHost.trim()
  const store = await db.stores.get(input.storeId)
  const items: BatchItem[] = []
  if (store) {
    const cfg = normalizeKdsConfig(store.kds_config)
    const cur = cfg[input.station]
    if (cur.printer_host !== cleanHost || cur.printer_port !== input.printerPort) {
      const nextConfig: KdsConfig = {
        ...cfg,
        [input.station]: { ...cur, printer_host: cleanHost, printer_port: input.printerPort },
      }
      // Save store printer host before test print_jobs row so Realtime wake-up reads the same target
      items.push({ table: 'stores', row: { id: store.id, kds_config: nextConfig } })
    }
  }
  items.push({ table: 'print_jobs', row: job })
  await saveRows(db, ctx, items)
  return job
}

/** Gentle 2-tone Web Audio chime for new incoming KDS orders (no audio file dependency). */
export function playNewOrderChime(): void {
  if (typeof window === 'undefined') return
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx) return
  try {
    const ctx = new Ctx()
    const now = ctx.currentTime
    const notes = [880, 1174.66]
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'triangle'
      osc.frequency.setValueAtTime(freq, now + idx * 0.14)
      gain.gain.setValueAtTime(0.0001, now + idx * 0.14)
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.14 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.28)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.14)
      osc.stop(now + idx * 0.14 + 0.3)
    })
    setTimeout(() => {
      void ctx.close().catch(() => undefined)
    }, 800)
  } catch {
    // Ignore autoplay / unsupported audio context failures
  }
}
