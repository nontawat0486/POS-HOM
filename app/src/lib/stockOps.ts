// Step 6 pure stock domain logic & offline-first Dexie operations.
// All synced writes go through saveRow / saveRows (outbox in the same transaction);
// local stock_items.avg_cost updates bypass outbox because server trigger 0012 computes avg_cost.
import { saveRow, saveRows, type BatchItem, type WriteCtx } from '../db/repo'
import type { PosDB, Role, Row, Store } from '../db/schema'
import { toBaht } from './money'
import { uuidv7 } from './uuid'

export const MAX_STOCK_QTY = 999_999
export const MAX_UNIT_COST = 99_999_999
export const DEFAULT_EXPIRY_ALERT_DAYS = 7

export type StockActor = WriteCtx & { storeId?: string }

export type ExpiryStatus = 'expired' | 'soon' | 'ok'

export interface StockItemLike {
  id: string
  store_id?: string
  name?: string
  unit?: string
  barcode?: string | null
  reorder_point: number | string
  avg_cost?: number | string
  track_expiry: boolean
  active?: boolean
  deleted_at?: string | null
}

export interface StockMovementLike {
  id?: string
  stock_item_id: string
  type: string
  qty: number | string
  unit_cost?: number | string | null
  expires_on?: string | null
  created_at?: string
}

export interface StockLevel<T extends StockItemLike = StockItemLike> {
  stockItemId: string
  item: T
  qty: number
  isLowStock: boolean
  nearestExpiry: string | null
  expiryStatus: ExpiryStatus | null
  daysUntilExpiry: number | null
}

export interface PurchaseLineInput {
  stockItemId: string
  qty: number
  unitCost: number
  expiresOn?: string | null
}

export interface RecordPurchaseInput {
  supplierId?: string | null
  purchasedOn: string
  note?: string | null
  lines: readonly PurchaseLineInput[]
}

export interface RecordPurchaseResult {
  purchase: Row
  lines: Row[]
  movements: Row[]
  updatedStockItems: Row[]
}

export interface StocktakeLineInput {
  stockItemId: string
  countedQty: number
  systemQty?: number
}

export interface RecordStocktakeInput {
  takenOn: string
  reason?: string | null
  lines: readonly StocktakeLineInput[]
}

export interface RecordStocktakeResult {
  stocktake: Row
  lines: Row[]
  movements: Row[]
  auditLog: Row
}

export interface RecordWasteOrAdjustInput {
  type: 'waste' | 'adjust'
  stockItemId: string
  qty: number
  reason: string
}

export interface RecordWasteOrAdjustResult {
  movement: Row
  auditLog: Row
}

export interface SaveSupplierInput {
  id?: string
  name: string
  phone?: string | null
}

const roundQty = (q: number): number => Math.round(q * 1000) / 1000
const roundCost4 = (c: number): number => Math.round(c * 10000) / 10000

/** Formats a Date as local wall-clock YYYY-MM-DD (matches tablet calendar day). */
export function localTodayIso(now: Date = new Date()): string {
  const y = String(now.getFullYear())
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function parseDateParts(raw: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return [y, mo, d]
}

function normalizeDateIso(raw: string, fieldLabel: string): string {
  const clean = raw.trim()
  if (!parseDateParts(clean)) throw new Error(`${fieldLabel}ไม่ถูกต้อง`)
  return clean
}

function extractDateIso(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const head = raw.trim().slice(0, 10)
  return parseDateParts(head) ? head : null
}

function utcDayIndex(dateIso: string): number {
  const parts = parseDateParts(dateIso)
  if (!parts) throw new Error(`วันที่ไม่ถูกต้อง: ${dateIso}`)
  const [y, m, d] = parts
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
}

/**
 * Weighted average unit cost (4 decimals) matching SQL trigger `update_avg_cost_on_purchase()` in 0012.
 * Uses scaled BigInt arithmetic so float precision and large quantities never drift.
 */
export function computeWeightedAvgCost(
  prevQty: number,
  prevAvgCost: number,
  purchaseQty: number,
  purchaseUnitCost: number,
): number {
  if (
    !Number.isFinite(prevQty) ||
    !Number.isFinite(prevAvgCost) ||
    !Number.isFinite(purchaseQty) ||
    !Number.isFinite(purchaseUnitCost)
  ) {
    throw new Error('ต้นทุนและจำนวนต้องเป็นตัวเลขที่ถูกต้อง')
  }
  if (purchaseUnitCost < 0) throw new Error('ต้นทุนต่อหน่วยต้องไม่ติดลบ')

  const prevMilli = Math.round(prevQty * 1000)
  const buyMilli = Math.round(purchaseQty * 1000)
  const oldScaled = Math.round(prevAvgCost * 10000)
  const buyScaled = Math.round(purchaseUnitCost * 10000)

  if (buyMilli <= 0) return oldScaled / 10000
  if (prevMilli <= 0) return buyScaled / 10000

  const num = BigInt(prevMilli) * BigInt(oldScaled) + BigInt(buyMilli) * BigInt(buyScaled)
  const den = BigInt(prevMilli + buyMilli)
  const rounded = num >= 0n ? (num * 2n + den) / (den * 2n) : -((-num * 2n + den) / (den * 2n))
  return Number(rounded) / 10000
}

/**
 * Computes stock on hand (Rule #4: sum of movements), low-stock flag, and FIFO active-batch expiry status.
 */
export function computeStockLevels<T extends StockItemLike>(
  items: readonly T[],
  movements: readonly StockMovementLike[],
  expiryAlertDays: number = DEFAULT_EXPIRY_ALERT_DAYS,
  todayIso: string = localTodayIso(),
): StockLevel<T>[] {
  const todayDate = extractDateIso(todayIso)
  if (!todayDate) throw new Error('รูปแบบวันที่อ้างอิงไม่ถูกต้อง')
  const todayDay = utcDayIndex(todayDate)
  const alertDays = Number.isFinite(expiryAlertDays) ? Math.max(0, Math.trunc(expiryAlertDays)) : DEFAULT_EXPIRY_ALERT_DAYS

  const byItem = new Map<string, { m: StockMovementLike; idx: number; ts: number }[]>()
  for (let i = 0; i < movements.length; i++) {
    const m = movements[i]!
    const ts = typeof m.created_at === 'string' ? Date.parse(m.created_at) : Number.NaN
    const list = byItem.get(m.stock_item_id)
    const entry = { m, idx: i, ts }
    if (list) list.push(entry)
    else byItem.set(m.stock_item_id, [entry])
  }

  const out: StockLevel<T>[] = []
  for (const item of items) {
    if (item.deleted_at) continue
    const entries = byItem.get(item.id) ?? []
    entries.sort((a, b) => {
      const hasA = Number.isFinite(a.ts)
      const hasB = Number.isFinite(b.ts)
      if (hasA && hasB && a.ts !== b.ts) return a.ts - b.ts
      return a.idx - b.idx
    })

    let qtyMilli = 0
    let debtMilli = 0
    const lots: { remainingMilli: number; expiresOn: string | null }[] = []

    for (const { m } of entries) {
      const deltaMilli = Math.round(Number(m.qty) * 1000)
      if (!Number.isFinite(deltaMilli) || deltaMilli === 0) continue
      qtyMilli += deltaMilli

      if (deltaMilli > 0) {
        let remain = deltaMilli
        if (debtMilli > 0) {
          const paid = Math.min(remain, debtMilli)
          remain -= paid
          debtMilli -= paid
        }
        if (remain > 0) {
          const expiresOn = m.type === 'purchase' ? extractDateIso(m.expires_on) : null
          lots.push({ remainingMilli: remain, expiresOn })
        }
      } else {
        let consume = -deltaMilli
        while (consume > 0 && lots.length > 0) {
          const head = lots[0]!
          if (head.remainingMilli <= consume) {
            consume -= head.remainingMilli
            lots.shift()
          } else {
            head.remainingMilli -= consume
            consume = 0
          }
        }
        if (consume > 0) debtMilli += consume
      }
    }

    const qty = qtyMilli / 1000
    const reorderPoint = Number(item.reorder_point) || 0
    const isLowStock = item.active !== false && reorderPoint > 0 && qty <= reorderPoint

    let nearestExpiry: string | null = null
    if (item.track_expiry && qtyMilli > 0) {
      for (const lot of lots) {
        if (lot.remainingMilli <= 0 || !lot.expiresOn) continue
        if (nearestExpiry === null || lot.expiresOn < nearestExpiry) {
          nearestExpiry = lot.expiresOn
        }
      }
    }

    let daysUntilExpiry: number | null = null
    let expiryStatus: ExpiryStatus | null = null
    if (nearestExpiry !== null) {
      daysUntilExpiry = utcDayIndex(nearestExpiry) - todayDay
      expiryStatus = daysUntilExpiry < 0 ? 'expired' : daysUntilExpiry <= alertDays ? 'soon' : 'ok'
    }

    out.push({
      stockItemId: item.id,
      item,
      qty,
      isLowStock,
      nearestExpiry,
      expiryStatus,
      daysUntilExpiry,
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// Offline-first Dexie DB operations (with role guards + atomic saveRows)
// ---------------------------------------------------------------------------

async function resolveActor(
  db: PosDB,
  actor: StockActor,
  allowedRoles: readonly Role[],
  action: string,
): Promise<{ actorId: string; storeId: string; role: Role }> {
  const actorId = actor.actorId?.trim()
  if (!actorId) throw new Error('no active user')

  const [profile, localUser] = await Promise.all([db.profiles.get(actorId), db.local_users.get(actorId)])
  if (profile && profile.active === false) {
    throw new Error('บัญชีนี้ถูกปิดการใช้งาน')
  }

  const role = profile?.role ?? localUser?.role
  if (!role || !allowedRoles.includes(role)) {
    if (allowedRoles.length === 1 && allowedRoles[0] === 'owner') {
      throw new Error(`เฉพาะเจ้าของร้านเท่านั้น (${action})`)
    }
    throw new Error(`ผู้ใช้นี้ไม่มีสิทธิ์ทำรายการนี้ (${action})`)
  }

  const storeId = actor.storeId ?? profile?.store_id ?? localUser?.store_id ?? (await db.stores.toArray())[0]?.id
  if (!storeId) throw new Error('ไม่พบข้อมูลร้านค้า')
  return { actorId, storeId, role }
}

/**
 * Records a purchase (purchases + purchase_lines + stock_movements) in one atomic outbox batch,
 * and updates local Dexie `stock_items.avg_cost` without queueing a `stock_items` outbox entry
 * so server trigger `0012` stays the authoritative writer without hitting cashier RLS 42501.
 */
export async function recordPurchaseInDb(
  db: PosDB,
  actor: StockActor,
  input: RecordPurchaseInput,
): Promise<RecordPurchaseResult> {
  const { actorId, storeId } = await resolveActor(db, actor, ['owner', 'cashier'], 'record_purchase')

  const purchasedOn = normalizeDateIso(input.purchasedOn, 'วันที่ซื้อเข้า')
  const supplierId = input.supplierId?.trim() || null
  const cleanNote = input.note?.trim() || null
  if (input.lines.length === 0) throw new Error('กรุณาเพิ่มรายการสินค้าอย่างน้อย 1 รายการ')

  if (supplierId) {
    const supplier = (await db.table('suppliers').get(supplierId)) as Row | undefined
    if (!supplier || supplier.deleted_at || supplier.store_id !== storeId) {
      throw new Error('ไม่พบข้อมูลผู้ขายที่เลือก')
    }
  }

  const parsedLines = input.lines.map((line) => {
    const stockItemId = line.stockItemId?.trim()
    if (!stockItemId) throw new Error('กรุณาเลือกสินค้าหรือวัตถุดิบ')
    const cleanQty = Number.isFinite(line.qty) ? roundQty(line.qty) : Number.NaN
    if (!Number.isFinite(cleanQty) || cleanQty <= 0 || cleanQty > MAX_STOCK_QTY) {
      throw new Error('จำนวนที่ซื้อเข้าต้องมากกว่า 0 และไม่เกิน 999,999')
    }
    const cleanCost = Number.isFinite(line.unitCost) ? roundCost4(line.unitCost) : Number.NaN
    if (!Number.isFinite(cleanCost) || cleanCost < 0 || cleanCost > MAX_UNIT_COST) {
      throw new Error('ราคาทุนต่อหน่วยต้องไม่ติดลบ')
    }
    const expiresOn = line.expiresOn?.trim() ? normalizeDateIso(line.expiresOn, 'วันหมดอายุ') : null
    return { stockItemId, qty: cleanQty, unitCost: cleanCost, expiresOn }
  })

  const uniqueItemIds = [...new Set(parsedLines.map((l) => l.stockItemId))]
  const nowIso = new Date().toISOString()
  const purchaseId = uuidv7()

  const purchaseRow: Row = {
    id: purchaseId,
    store_id: storeId,
    supplier_id: supplierId,
    purchased_on: purchasedOn,
    note: cleanNote,
    created_by: actorId,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null,
  }
  const lineRows: Row[] = []
  const movementRows: Row[] = []
  const updatedStockItems: Row[] = []

  await db.transaction(
    'rw',
    [
      db.table('purchases'),
      db.table('purchase_lines'),
      db.table('stock_movements'),
      db.table('stock_items'),
      db.outbox,
    ],
    async () => {
      const [itemDocs, existingMovements] = await Promise.all([
        db.table('stock_items').bulkGet(uniqueItemIds) as Promise<(Row | undefined)[]>,
        db.table('stock_movements').where('stock_item_id').anyOf(uniqueItemIds).toArray() as Promise<Row[]>,
      ])

      const itemById = new Map<string, Row>()
      const runningQtyById = new Map<string, number>()
      const runningAvgById = new Map<string, number>()

      for (let i = 0; i < uniqueItemIds.length; i++) {
        const doc = itemDocs[i]
        if (!doc || doc.deleted_at || doc.store_id !== storeId) {
          throw new Error('ไม่พบสินค้าหรือวัตถุดิบในร้าน')
        }
        const id = uniqueItemIds[i]!
        itemById.set(id, doc)
        runningQtyById.set(id, 0)
        runningAvgById.set(id, Number(doc.avg_cost ?? 0) || 0)
      }

      for (const m of existingMovements) {
        const id = String(m.stock_item_id)
        const prev = runningQtyById.get(id) ?? 0
        runningQtyById.set(id, roundQty(prev + Number(m.qty)))
      }

      for (const line of parsedLines) {
        const lineId = uuidv7()
        lineRows.push({
          id: lineId,
          store_id: storeId,
          purchase_id: purchaseId,
          stock_item_id: line.stockItemId,
          qty: line.qty,
          unit_cost: line.unitCost,
          expires_on: line.expiresOn,
          created_at: nowIso,
          updated_at: nowIso,
          deleted_at: null,
        })
        movementRows.push({
          id: uuidv7(),
          store_id: storeId,
          stock_item_id: line.stockItemId,
          type: 'purchase',
          qty: line.qty,
          unit_cost: line.unitCost,
          expires_on: line.expiresOn,
          ref_table: 'purchase_lines',
          ref_id: lineId,
          reason: cleanNote,
          created_by: actorId,
          created_at: nowIso,
        })

        const prevQty = runningQtyById.get(line.stockItemId) ?? 0
        const prevAvg = runningAvgById.get(line.stockItemId) ?? 0
        const nextAvg = computeWeightedAvgCost(prevQty, prevAvg, line.qty, line.unitCost)
        runningAvgById.set(line.stockItemId, nextAvg)
        runningQtyById.set(line.stockItemId, roundQty(prevQty + line.qty))
      }

      const batch: BatchItem[] = [
        { table: 'purchases', row: purchaseRow },
        ...lineRows.map((row) => ({ table: 'purchase_lines', row })),
        ...movementRows.map((row) => ({ table: 'stock_movements', row })),
      ]
      await saveRows(db, { actorId }, batch)

      // Update local stock_items.avg_cost only (no outbox entry; server trigger 0012 updates avg_cost on sync)
      for (const id of uniqueItemIds) {
        const base = itemById.get(id)!
        const nextAvg = runningAvgById.get(id)!
        const nextItem: Row = { ...base, avg_cost: nextAvg, updated_at: nowIso }
        updatedStockItems.push(nextItem)
      }
      await db.table('stock_items').bulkPut(updatedStockItems)
    },
  )

  return { purchase: purchaseRow, lines: lineRows, movements: movementRows, updatedStockItems }
}

/**
 * Records a closing stocktake (stocktakes + stocktake_lines + non-zero stock_movements + audit_log)
 * in one atomic saveRows batch.
 */
export async function recordStocktakeInDb(
  db: PosDB,
  actor: StockActor,
  input: RecordStocktakeInput,
): Promise<RecordStocktakeResult> {
  const { actorId, storeId } = await resolveActor(db, actor, ['owner', 'cashier'], 'record_stocktake')

  const takenOn = normalizeDateIso(input.takenOn, 'วันที่นับสต็อก')
  if (input.lines.length === 0) throw new Error('กรุณาเลือกรายการที่นับอย่างน้อย 1 รายการ')

  const seenIds = new Set<string>()
  const parsedLines = input.lines.map((line) => {
    const stockItemId = line.stockItemId?.trim()
    if (!stockItemId) throw new Error('กรุณาเลือกสินค้าหรือวัตถุดิบ')
    if (seenIds.has(stockItemId)) throw new Error('มีสินค้าซ้ำในใบนับสต็อกเดียวกัน')
    seenIds.add(stockItemId)
    const countedQty = Number.isFinite(line.countedQty) ? roundQty(line.countedQty) : Number.NaN
    if (!Number.isFinite(countedQty) || countedQty < 0 || countedQty > MAX_STOCK_QTY) {
      throw new Error('ยอดนับจริงต้องตั้งแต่ 0 ถึง 999,999')
    }
    const systemQty =
      line.systemQty !== undefined
        ? Number.isFinite(line.systemQty)
          ? roundQty(line.systemQty)
          : Number.NaN
        : undefined
    if (systemQty !== undefined && !Number.isFinite(systemQty)) {
      throw new Error('ยอดในระบบไม่ถูกต้อง')
    }
    return { stockItemId, countedQty, systemQty }
  })

  const uniqueItemIds = [...seenIds]
  const nowIso = new Date().toISOString()
  const stocktakeId = uuidv7()

  const stocktakeRow: Row = {
    id: stocktakeId,
    store_id: storeId,
    taken_on: takenOn,
    created_by: actorId,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null,
  }
  const lineRows: Row[] = []
  const movementRows: Row[] = []
  let auditLogRow: Row = {}

  await db.transaction(
    'rw',
    [
      db.table('stocktakes'),
      db.table('stocktake_lines'),
      db.table('stock_movements'),
      db.table('audit_log'),
      db.table('stock_items'),
      db.outbox,
    ],
    async () => {
      const [itemDocs, existingMovements] = await Promise.all([
        db.table('stock_items').bulkGet(uniqueItemIds) as Promise<(Row | undefined)[]>,
        db.table('stock_movements').where('stock_item_id').anyOf(uniqueItemIds).toArray() as Promise<Row[]>,
      ])

      const systemMilliById = new Map<string, number>()
      for (let i = 0; i < uniqueItemIds.length; i++) {
        const doc = itemDocs[i]
        if (!doc || doc.deleted_at || doc.store_id !== storeId) {
          throw new Error('ไม่พบสินค้าหรือวัตถุดิบในร้าน')
        }
        systemMilliById.set(uniqueItemIds[i]!, 0)
      }
      for (const m of existingMovements) {
        const id = String(m.stock_item_id)
        systemMilliById.set(id, (systemMilliById.get(id) ?? 0) + Math.round(Number(m.qty) * 1000))
      }

      const diffDetails: { stock_item_id: string; system_qty: number; counted_qty: number; diff_qty: number }[] = []
      const userReason = input.reason?.trim() || ''

      for (const line of parsedLines) {
        const systemQty =
          line.systemQty !== undefined ? line.systemQty : (systemMilliById.get(line.stockItemId) ?? 0) / 1000
        const diffQty = roundQty(line.countedQty - systemQty)
        const lineId = uuidv7()

        lineRows.push({
          id: lineId,
          store_id: storeId,
          stocktake_id: stocktakeId,
          stock_item_id: line.stockItemId,
          system_qty: systemQty,
          counted_qty: line.countedQty,
          created_at: nowIso,
          updated_at: nowIso,
          deleted_at: null,
        })

        if (diffQty !== 0) {
          diffDetails.push({
            stock_item_id: line.stockItemId,
            system_qty: systemQty,
            counted_qty: line.countedQty,
            diff_qty: diffQty,
          })
          movementRows.push({
            id: uuidv7(),
            store_id: storeId,
            stock_item_id: line.stockItemId,
            type: 'stocktake',
            qty: diffQty,
            unit_cost: null,
            expires_on: null,
            ref_table: 'stocktake_lines',
            ref_id: lineId,
            reason: userReason || `นับสต็อกวันที่ ${takenOn}`,
            created_by: actorId,
            created_at: nowIso,
          })
        }
      }

      const summaryReason =
        userReason || `นับสต็อกปิดร้าน วันที่ ${takenOn} (${parsedLines.length} รายการ, ปรับยอด ${diffDetails.length} รายการ)`

      auditLogRow = {
        id: uuidv7(),
        store_id: storeId,
        action: 'stocktake',
        ref_table: 'stocktakes',
        ref_id: stocktakeId,
        amount: null,
        reason: summaryReason,
        actor_id: actorId,
        created_at: nowIso,
        detail: {
          taken_on: takenOn,
          line_count: parsedLines.length,
          diff_count: diffDetails.length,
          diffs: diffDetails,
        },
      }

      const batch: BatchItem[] = [
        { table: 'stocktakes', row: stocktakeRow },
        ...lineRows.map((row) => ({ table: 'stocktake_lines', row })),
        ...movementRows.map((row) => ({ table: 'stock_movements', row })),
        { table: 'audit_log', row: auditLogRow },
      ]
      await saveRows(db, { actorId }, batch)
    },
  )

  return { stocktake: stocktakeRow, lines: lineRows, movements: movementRows, auditLog: auditLogRow }
}

/**
 * Records stock waste (forces qty < 0) or manual adjustment (requires non-zero qty)
 * together with its mandatory audit_log entry in one atomic saveRows batch.
 */
export async function recordWasteOrAdjustInDb(
  db: PosDB,
  actor: StockActor,
  input: RecordWasteOrAdjustInput,
): Promise<RecordWasteOrAdjustResult> {
  if (input.type !== 'waste' && input.type !== 'adjust') {
    throw new Error('ประเภทรายการสต็อกไม่ถูกต้อง')
  }
  const actionName = input.type === 'waste' ? 'record_waste' : 'record_adjust'
  const { actorId, storeId } = await resolveActor(db, actor, ['owner', 'cashier'], actionName)

  const stockItemId = input.stockItemId?.trim()
  if (!stockItemId) throw new Error('กรุณาเลือกสินค้าหรือวัตถุดิบ')
  const reason = input.reason.trim()
  if (!reason) throw new Error('กรุณาระบุเหตุผล')

  const cleanQty = Number.isFinite(input.qty) ? roundQty(input.qty) : Number.NaN
  if (!Number.isFinite(cleanQty) || cleanQty === 0 || Math.abs(cleanQty) > MAX_STOCK_QTY) {
    throw new Error('กรุณาใส่จำนวนที่ไม่เป็น 0 และไม่เกิน 999,999')
  }
  const finalQty = input.type === 'waste' ? -Math.abs(cleanQty) : cleanQty

  const item = (await db.table('stock_items').get(stockItemId)) as Row | undefined
  if (!item || item.deleted_at || item.store_id !== storeId) {
    throw new Error('ไม่พบสินค้าหรือวัตถุดิบในร้าน')
  }

  const rawAvg = Number(item.avg_cost)
  const unitCost = Number.isFinite(rawAvg) && rawAvg >= 0 ? roundCost4(rawAvg) : null
  const amountSatang =
    unitCost !== null ? Math.round((Math.round(Math.abs(finalQty) * 1000) * Math.round(unitCost * 10000)) / 100_000) : null
  const auditAmount = amountSatang !== null && amountSatang <= 9_999_999_999 ? toBaht(amountSatang) : null

  const nowIso = new Date().toISOString()
  const movementId = uuidv7()
  const movement: Row = {
    id: movementId,
    store_id: storeId,
    stock_item_id: stockItemId,
    type: input.type,
    qty: finalQty,
    unit_cost: unitCost,
    expires_on: null,
    ref_table: null,
    ref_id: null,
    reason,
    created_by: actorId,
    created_at: nowIso,
  }
  const auditLog: Row = {
    id: uuidv7(),
    store_id: storeId,
    action: input.type === 'waste' ? 'stock_waste' : 'stock_adjust',
    ref_table: 'stock_movements',
    ref_id: movementId,
    amount: auditAmount,
    reason,
    actor_id: actorId,
    created_at: nowIso,
    detail: {
      stock_item_id: stockItemId,
      stock_item_name: item.name ?? null,
      unit: item.unit ?? null,
      type: input.type,
      qty: finalQty,
    },
  }

  await saveRows(db, { actorId }, [
    { table: 'stock_movements', row: movement },
    { table: 'audit_log', row: auditLog },
  ])

  return { movement, auditLog }
}

/** Updates `stores.expiry_alert_days` (owner only, 1-90 days) as an outbox patch. */
export async function saveExpiryAlertDaysInDb(
  db: PosDB,
  actor: StockActor,
  days: number,
): Promise<Store> {
  const { actorId, storeId } = await resolveActor(db, actor, ['owner'], 'save_expiry_alert_days')
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    throw new Error('จำนวนวันแจ้งเตือนหมดอายุต้องอยู่ระหว่าง 1 ถึง 90 วัน')
  }
  const store = await db.stores.get(storeId)
  if (!store) throw new Error('ไม่พบข้อมูลร้านค้า')

  await saveRow(db, { actorId }, 'stores', { id: store.id, expiry_alert_days: days })
  return { ...store, expiry_alert_days: days }
}

/** Creates or updates a supplier row (owner only). */
export async function saveSupplierInDb(
  db: PosDB,
  actor: StockActor,
  input: SaveSupplierInput,
): Promise<Row> {
  const { actorId, storeId } = await resolveActor(db, actor, ['owner'], 'save_supplier')
  const name = input.name.trim()
  if (!name) throw new Error('กรุณากรอกชื่อผู้ขาย')
  const phone = input.phone?.trim() || null

  const allSuppliers = (await db.table('suppliers').toArray()) as Row[]
  const existing = input.id ? allSuppliers.find((s) => s.id === input.id) : undefined
  if (input.id && existing && existing.store_id !== storeId) {
    throw new Error('ไม่พบข้อมูลผู้ขายในร้านนี้')
  }

  const normalized = name.toLocaleLowerCase()
  const dup = allSuppliers.find(
    (s) =>
      !s.deleted_at &&
      s.store_id === storeId &&
      s.id !== existing?.id &&
      String(s.name ?? '')
        .trim()
        .toLocaleLowerCase() === normalized,
  )
  if (dup) throw new Error('มีผู้ขายชื่อนี้อยู่แล้ว')

  const nowIso = new Date().toISOString()
  const row: Row = {
    id: existing?.id ?? input.id ?? uuidv7(),
    store_id: storeId,
    name,
    phone,
    created_at: (existing?.created_at as string | undefined) ?? nowIso,
    updated_at: nowIso,
    deleted_at: null,
  }
  await saveRow(db, { actorId }, 'suppliers', row)
  return row
}
