// Pure stock deduction & sale_return helpers (rules 3, 4, 5, docs/ARCHITECTURE.md).
// Used both when sending order lines to the kitchen ('sale') and for optimistic local
// reversal on void_line/cancel_bill ('sale_return').
import type { Row } from '../db/schema'
import { uuidv7 } from './uuid'

export interface StockMenuItemLike {
  id: string
  kind: 'made' | 'retail'
  retail_stock_item_id: string | null
}

export interface RecipeLike {
  menu_item_id: string
  variant_id: string | null
  stock_item_id: string
  qty: number
  deleted_at?: string | null
}

export interface ModifierEffectLike {
  modifier_id: string
  stock_item_id: string
  qty: number
  deleted_at?: string | null
}

export interface StockDeduction {
  stock_item_id: string
  /** Negative qty for 'sale' movements */
  qty: number
}

const roundQty = (q: number): number => Math.round(q * 1000) / 1000

/**
 * Net stock consumption per stock_item_id for 1 serving (positive = deducted from stock).
 * Aggregates base recipes + variant recipes + signed modifier_effects, omitting net 0 rows.
 */
export function calcServingIngredients(
  item: StockMenuItemLike,
  recipes: readonly RecipeLike[],
  variantId: string | null,
  modifierEffects: readonly ModifierEffectLike[],
  selectedModifierIds: readonly string[],
): Map<string, number> {
  const totals = new Map<string, number>()
  const add = (stockId: string, delta: number) => {
    const next = roundQty((totals.get(stockId) ?? 0) + delta)
    if (next === 0) totals.delete(stockId)
    else totals.set(stockId, next)
  }

  if (item.kind === 'retail') {
    if (item.retail_stock_item_id) add(item.retail_stock_item_id, 1)
    return totals
  }

  for (const r of recipes) {
    if (r.deleted_at || r.menu_item_id !== item.id) continue
    if (r.variant_id !== null && r.variant_id !== variantId) continue
    add(r.stock_item_id, Number(r.qty))
  }
  const modSet = new Set(selectedModifierIds)
  for (const ef of modifierEffects) {
    if (ef.deleted_at || !modSet.has(ef.modifier_id)) continue
    add(ef.stock_item_id, Number(ef.qty))
  }
  return totals
}

/**
 * Calculates aggregated 'sale' movement quantities (negative qty per stock_item_id)
 * for `lineQty` servings of an order line.
 */
export function calcLineStockDeductions(params: {
  item: StockMenuItemLike
  qty: number
  variantId: string | null
  recipes: readonly RecipeLike[]
  modifierEffects: readonly ModifierEffectLike[]
  selectedModifierIds: readonly string[]
}): StockDeduction[] {
  if (!Number.isInteger(params.qty) || params.qty <= 0) return []
  const perServing = calcServingIngredients(
    params.item,
    params.recipes,
    params.variantId,
    params.modifierEffects,
    params.selectedModifierIds,
  )
  const out: StockDeduction[] = []
  for (const [stock_item_id, perUnit] of perServing) {
    const used = roundQty(perUnit * params.qty)
    // DB constraint stock_movements_qty_sign requires type='sale' to have qty < 0
    if (used > 0) out.push({ stock_item_id, qty: -used })
  }
  return out
}

/** Builds append-only 'sale' stock_movements rows for sending a single order line to the kitchen. */
export function buildSaleMovementsForLine(params: {
  storeId: string
  orderLineId: string
  item: StockMenuItemLike
  qty: number
  variantId: string | null
  recipes: readonly RecipeLike[]
  modifierEffects: readonly ModifierEffectLike[]
  selectedModifierIds: readonly string[]
  stockCostById?: ReadonlyMap<string, number>
  actorId: string
  now?: string
}): Row[] {
  const at = params.now ?? new Date().toISOString()
  return calcLineStockDeductions(params).map((d) => ({
    id: uuidv7(),
    store_id: params.storeId,
    stock_item_id: d.stock_item_id,
    type: 'sale',
    qty: d.qty,
    unit_cost: params.stockCostById?.get(d.stock_item_id) ?? null,
    expires_on: null,
    ref_table: 'order_lines',
    ref_id: params.orderLineId,
    reason: null,
    created_by: params.actorId,
    created_at: at,
  }))
}

/** Builds positive 'sale_return' movements reversing prior 'sale' movements for a voided 'sent' line. */
export function buildSaleReturnMovements(params: {
  saleMovements: readonly Row[]
  reason: string
  actorId: string
  now?: string
}): Row[] {
  const at = params.now ?? new Date().toISOString()
  const reason = params.reason.trim()
  return params.saleMovements
    .filter((m) => m.type === 'sale' && Number(m.qty) < 0)
    .map((m) => ({
      id: uuidv7(),
      store_id: m.store_id,
      stock_item_id: m.stock_item_id,
      type: 'sale_return',
      qty: roundQty(-Number(m.qty)),
      unit_cost: m.unit_cost ?? null,
      expires_on: m.expires_on ?? null,
      ref_table: 'order_lines',
      ref_id: m.ref_id,
      reason: reason || null,
      created_by: params.actorId,
      created_at: at,
    }))
}
