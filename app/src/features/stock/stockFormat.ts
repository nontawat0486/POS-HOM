// Shared Step 6 stock UI data loader, types, and Thai formatting helpers.
import { db } from '../../core'
import type { PosDB, Store } from '../../db/schema'
import {
  DEFAULT_EXPIRY_ALERT_DAYS,
  computeStockLevels,
  type StockLevel,
  type StockMovementLike,
} from '../../lib/stockOps'
import type { MenuItem, StockItem } from '../menu/menu'

export interface Supplier {
  id: string
  store_id: string
  name: string
  phone: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface StockSnapshot {
  store: Store | null
  expiryAlertDays: number
  levels: StockLevel<StockItem>[]
  stockItems: StockItem[]
  retailStockIds: Set<string>
  suppliers: Supplier[]
}

export async function loadStockSnapshot(source: PosDB = db): Promise<StockSnapshot> {
  const [stores, rawItems, rawMovements, rawMenus, rawSuppliers] = await Promise.all([
    source.stores.toArray(),
    source.table('stock_items').toArray() as Promise<StockItem[]>,
    source.table('stock_movements').toArray() as Promise<StockMovementLike[]>,
    source.table('menu_items').toArray() as Promise<MenuItem[]>,
    source.table('suppliers').toArray() as Promise<Supplier[]>,
  ])

  const store = stores[0] ?? null
  const expiryAlertDays =
    typeof store?.expiry_alert_days === 'number' && Number.isInteger(store.expiry_alert_days)
      ? store.expiry_alert_days
      : DEFAULT_EXPIRY_ALERT_DAYS

  const stockItems = rawItems
    .filter((i) => !i.deleted_at && i.active !== false)
    .sort((a, b) => a.name.localeCompare(b.name, 'th'))

  const levels = computeStockLevels(stockItems, rawMovements, expiryAlertDays)

  const retailStockIds = new Set<string>()
  for (const m of rawMenus) {
    if (!m.deleted_at && m.kind === 'retail' && m.retail_stock_item_id) {
      retailStockIds.add(m.retail_stock_item_id)
    }
  }

  const suppliers = rawSuppliers
    .filter((s) => !s.deleted_at)
    .sort((a, b) => a.name.localeCompare(b.name, 'th'))

  return { store, expiryAlertDays, levels, stockItems, retailStockIds, suppliers }
}

export function formatQty(qty: number): string {
  if (!Number.isFinite(qty)) return '0'
  const rounded = Math.round(qty * 1000) / 1000
  return rounded.toLocaleString('th-TH', { maximumFractionDigits: 3 })
}

export function formatCost(cost: number): string {
  if (!Number.isFinite(cost)) return '0'
  const rounded = Math.round(cost * 10000) / 10000
  const minFrac = Number.isInteger(rounded) ? 0 : 2
  return rounded.toLocaleString('th-TH', { minimumFractionDigits: minFrac, maximumFractionDigits: 4 })
}

const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']

export function formatThaiDateShort(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim())
  if (!m) return isoDate
  const yearBe = Number(m[1]) + 543
  const monthIdx = Number(m[2]) - 1
  const day = Number(m[3])
  const monthName = THAI_MONTHS[monthIdx]
  if (!monthName) return isoDate
  return `${day} ${monthName} ${yearBe}`
}

export function expiryBadgeLabel(status: 'expired' | 'soon' | 'ok', days: number | null): string {
  if (status === 'expired') {
    if (days !== null && days < 0) return `หมดอายุแล้ว (${Math.abs(days)} วัน)`
    return 'หมดอายุแล้ว'
  }
  if (status === 'soon') {
    if (days === 0) return 'หมดอายุวันนี้'
    if (days !== null) return `ใกล้หมดอายุ (เหลือ ${days} วัน)`
    return 'ใกล้หมดอายุ'
  }
  return 'ปกติ'
}
