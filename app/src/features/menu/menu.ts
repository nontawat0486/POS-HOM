// Menu, variants, modifiers, recipes, and satang cost/margin logic (Step 3).
// All DB writes go through core.ts (write / writeBatch / softDelete); never Supabase directly.
import { softDelete, write, writeBatch } from '../../core'
import type { BatchItem } from '../../db/repo'
import type { PosDB, Row } from '../../db/schema'
import { formatBaht, toBaht, toSatang } from '../../lib/money'
import { uuidv7 } from '../../lib/uuid'

export interface Category {
  id: string
  store_id: string
  name: string
  sort_order: number
  active: boolean
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface StockItem {
  id: string
  store_id: string
  name: string
  unit: string
  barcode: string | null
  reorder_point: number
  avg_cost: number
  track_expiry: boolean
  active: boolean
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export type ItemKind = 'made' | 'retail'

export interface MenuItem {
  id: string
  store_id: string
  category_id: string | null
  name: string
  kind: ItemKind
  retail_stock_item_id: string | null
  base_price: number
  active: boolean
  sort_order: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface ItemVariant {
  id: string
  store_id: string
  menu_item_id: string
  name: string
  price_delta: number
  active: boolean
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface ModifierGroup {
  id: string
  store_id: string
  name: string
  min_select: number
  max_select: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface Modifier {
  id: string
  store_id: string
  group_id: string
  name: string
  price_delta: number
  active: boolean
  created_at: string
  updated_at: string
  deleted_at: string | null
}

/** Composite PK (menu_item_id, group_id) — no `id` column in schema */
export interface ItemModifierGroup {
  store_id: string
  menu_item_id: string
  group_id: string
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface Recipe {
  id: string
  store_id: string
  menu_item_id: string
  variant_id: string | null
  stock_item_id: string
  qty: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface ModifierEffect {
  id: string
  store_id: string
  modifier_id: string
  stock_item_id: string
  qty: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface MenuData {
  categories: Category[]
  stockItems: StockItem[]
  allStockItems: StockItem[]
  menuItems: MenuItem[]
  variants: ItemVariant[]
  modifierGroups: ModifierGroup[]
  modifiers: Modifier[]
  itemModifierGroups: ItemModifierGroup[]
  recipes: Recipe[]
  modifierEffects: ModifierEffect[]
}

export interface MenuWriter {
  write: (table: string, row: Row) => Promise<void>
  writeBatch: (items: BatchItem[]) => Promise<void>
  softDelete: (table: string, row: Row) => Promise<void>
}

const coreWriter: MenuWriter = { write, writeBatch, softDelete }

export type MarginTier = 'ok' | 'warn' | 'bad'

/** Upper bounds well inside Postgres numeric(10,2) and numeric(12,3) to prevent sync overflow */
export const MAX_BAHT = 99_999
export const MAX_QTY = 999_999

// ---------------------------------------------------------------------------
// Money (integer satang) & recipe/cost calculations
// ---------------------------------------------------------------------------

/** Parse user baht input into integer satang; returns null on empty/invalid or disallowed negative. */
export function parsePriceSatang(text: string, allowNegative = false): number | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const n = Number(trimmed)
  if (!Number.isFinite(n)) return null
  if (!allowNegative && n < 0) return null
  const satang = toSatang(n)
  return Number.isSafeInteger(satang) ? satang : null
}

/** "฿55", "฿55.50", "-฿5" (drops .00 when exact baht) */
export function bahtShort(satang: number): string {
  const text = formatBaht(Math.abs(satang))
  const trimmed = Math.abs(satang) % 100 === 0 ? text.slice(0, -3) : text
  return `${satang < 0 ? '-' : ''}฿${trimmed}`
}

/** "฿55.00", "฿21.90", "-฿5.00" (always 2 decimals for cost/margin cards) */
export function bahtFull(satang: number): string {
  const text = formatBaht(Math.abs(satang))
  return `${satang < 0 ? '-' : ''}฿${text}`
}

/**
 * Ingredient row cost in integer satang using exact sub-satang scaling:
 * qty is numeric(12,3), avg_cost is numeric(12,4) baht/unit (1 satang = 100 ten-thousandths).
 */
export function calcIngredientCostSatang(qty: number | string, avgCostBaht: number | string): number {
  const milliQty = Math.round(Number(qty) * 1000)
  const unitTenThousandths = Math.round(Number(avgCostBaht) * 10000)
  if (!Number.isFinite(milliQty) || !Number.isFinite(unitTenThousandths)) return 0
  return Math.round((milliQty * unitTenThousandths) / 100_000)
}

export function calcMenuCostSatang(
  item: Pick<MenuItem, 'id' | 'kind' | 'retail_stock_item_id'>,
  recipes: readonly Pick<Recipe, 'menu_item_id' | 'variant_id' | 'stock_item_id' | 'qty' | 'deleted_at'>[],
  stockById: ReadonlyMap<string, Pick<StockItem, 'avg_cost'>>,
  variantId: string | null = null,
): number {
  if (item.kind === 'retail') {
    const s = item.retail_stock_item_id ? stockById.get(item.retail_stock_item_id) : undefined
    return s ? calcIngredientCostSatang(1, s.avg_cost) : 0
  }
  let totalSatang = 0
  for (const r of recipes) {
    if (r.deleted_at || r.menu_item_id !== item.id) continue
    if (r.variant_id !== null && r.variant_id !== variantId) continue
    const s = stockById.get(r.stock_item_id)
    if (s) totalSatang += calcIngredientCostSatang(r.qty, s.avg_cost)
  }
  return totalSatang
}

export function calcPriceRangeSatang(
  item: Pick<MenuItem, 'id' | 'base_price'>,
  variants: readonly Pick<ItemVariant, 'menu_item_id' | 'price_delta' | 'active' | 'deleted_at'>[],
): { min: number; max: number } {
  const base = toSatang(item.base_price)
  const activeVars = variants.filter((v) => !v.deleted_at && v.active !== false && v.menu_item_id === item.id)
  if (activeVars.length === 0) return { min: base, max: base }
  const prices = activeVars.map((v) => base + toSatang(v.price_delta))
  return { min: Math.min(...prices), max: Math.max(...prices) }
}

export function formatPriceRange(minSatang: number, maxSatang: number): string {
  return minSatang === maxSatang ? bahtShort(minSatang) : `${bahtShort(minSatang)} – ${bahtShort(maxSatang)}`
}

export function calcMargin(
  priceSatang: number,
  costSatang: number,
): { profitSatang: number; pct: number; tier: MarginTier } {
  const profitSatang = priceSatang - costSatang
  if (priceSatang <= 0) return { profitSatang, pct: 0, tier: 'bad' }
  const pct = Math.round((profitSatang / priceSatang) * 100)
  const tier: MarginTier = pct >= 50 ? 'ok' : pct >= 30 ? 'warn' : 'bad'
  return { profitSatang, pct, tier }
}

/** Integer satang unit price = base + variant delta + sum(modifier deltas). */
export function calcUnitPriceSatang(
  basePriceSatang: number,
  variantDeltaSatang: number,
  modifierDeltasSatang: readonly number[],
): number {
  let total = basePriceSatang + variantDeltaSatang
  for (const d of modifierDeltasSatang) total += d
  return total
}

/**
 * Net stock consumption per stock_item_id for 1 serving (positive = deducted from stock).
 * Aggregates base recipes + variant recipes + signed modifier_effects, omitting net 0 rows.
 */
export function calcServingIngredients(
  item: Pick<MenuItem, 'id' | 'kind' | 'retail_stock_item_id'>,
  recipes: readonly Pick<Recipe, 'menu_item_id' | 'variant_id' | 'stock_item_id' | 'qty' | 'deleted_at'>[],
  variantId: string | null,
  modifierEffects: readonly Pick<ModifierEffect, 'modifier_id' | 'stock_item_id' | 'qty' | 'deleted_at'>[],
  selectedModifierIds: readonly string[],
): Map<string, number> {
  const totals = new Map<string, number>()
  const add = (stockId: string, delta: number) => {
    const next = Math.round(((totals.get(stockId) ?? 0) + delta) * 1000) / 1000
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

// ---------------------------------------------------------------------------
// Validation (Thai copy from spec.md §6.4)
// ---------------------------------------------------------------------------

export function validateCategoryName(
  name: string,
  activeCategories: readonly Pick<Category, 'id' | 'name' | 'deleted_at'>[],
  excludeId?: string,
): string | null {
  const trimmed = name.trim()
  if (!trimmed) return 'กรุณาใส่ชื่อหมวดหมู่'
  if (activeCategories.some((c) => !c.deleted_at && c.id !== excludeId && c.name.trim() === trimmed)) {
    return 'มีหมวดหมู่ชื่อนี้อยู่แล้ว กรุณาใช้ชื่ออื่น'
  }
  return null
}

export function validateMenuItemInput(input: {
  name: string
  basePriceText: string
  kind: ItemKind
  retailStockItemId: string | null
}): string | null {
  if (!input.name.trim()) return 'กรุณาใส่ชื่อเมนู'
  const satang = parsePriceSatang(input.basePriceText, false)
  if (satang === null) return 'กรุณาใส่ราคาขายตั้งแต่ 0 บาทขึ้นไป'
  if (satang > MAX_BAHT * 100) return 'ราคาขายต้องไม่เกิน 99,999 บาท'
  if (input.kind === 'retail' && !input.retailStockItemId) return 'กรุณาเลือกสินค้าในสต็อกที่จะตัดเมื่อขายเมนูนี้'
  return null
}

export function validateVariantInput(
  name: string,
  priceDeltaText: string,
  existingVariants: readonly { id: string; name: string; deleted?: boolean; deleted_at?: string | null }[] = [],
  excludeVariantId?: string,
): string | null {
  const trimmed = name.trim()
  if (!trimmed) return 'กรุณาใส่ชื่อขนาดหรือแบบ เช่น ร้อน เย็น'
  const normalized = trimmed.toLocaleLowerCase()
  if (
    existingVariants.some(
      (v) => !v.deleted && !v.deleted_at && v.id !== excludeVariantId && v.name.trim().toLocaleLowerCase() === normalized,
    )
  ) {
    return 'มีขนาดหรือแบบชื่อนี้อยู่แล้ว กรุณาใช้ชื่ออื่น'
  }
  const delta = parsePriceSatang(priceDeltaText, true)
  if (delta === null) return 'กรุณาใส่ราคาเพิ่มเป็นตัวเลข (ใส่ 0 ได้)'
  if (Math.abs(delta) > MAX_BAHT * 100) return 'ราคาเพิ่มหรือลดต้องไม่เกิน 99,999 บาท'
  return null
}

export function validateModifierGroupInput(name: string, maxSelect: number): string | null {
  if (!name.trim()) return 'กรุณาใส่ชื่อกลุ่มตัวเลือก เช่น ชนิดนม'
  if (!Number.isInteger(maxSelect) || maxSelect < 1) return 'จำนวนที่เลือกได้สูงสุดต้องอย่างน้อย 1 อย่าง'
  return null
}

export function validateModifierInput(name: string, priceDeltaText: string): string | null {
  if (!name.trim()) return 'กรุณาใส่ชื่อตัวเลือก เช่น นมโอ๊ต'
  const delta = parsePriceSatang(priceDeltaText, true)
  if (delta === null) return 'กรุณาใส่ราคาเพิ่มเป็นตัวเลข (ใส่ 0 ได้)'
  if (Math.abs(delta) > MAX_BAHT * 100) return 'ราคาเพิ่มหรือลดต้องไม่เกิน 99,999 บาท'
  return null
}

export function validateModifierEffectInput(
  stockItemId: string,
  qtyText: string,
  existingEffects: readonly { id: string; stock_item_id: string; deleted_at?: string | null }[],
  excludeEffectId?: string,
): string | null {
  if (!stockItemId) return 'กรุณาเลือกวัตถุดิบ'
  const q = Number(qtyText)
  if (!Number.isFinite(q) || q <= 0) return 'กรุณาใส่ปริมาณมากกว่า 0'
  if (q > MAX_QTY) return 'ปริมาณต้องไม่เกิน 999,999'
  if (
    existingEffects.some(
      (e) => !e.deleted_at && e.id !== excludeEffectId && e.stock_item_id === stockItemId,
    )
  ) {
    return 'มีวัตถุดิบนี้อยู่ในผลต่อสต็อกแล้ว กรุณาลบรายการเดิมก่อน'
  }
  return null
}

export function validateRecipeInput(
  stockItemId: string,
  qtyText: string,
  existingInScope: readonly { id: string; stock_item_id: string; deleted?: boolean; deleted_at?: string | null }[],
  excludeRecipeId?: string,
): string | null {
  if (!stockItemId) return 'กรุณาเลือกวัตถุดิบ'
  const q = Number(qtyText)
  if (!Number.isFinite(q) || q <= 0) return 'กรุณาใส่ปริมาณมากกว่า 0'
  if (q > MAX_QTY) return 'ปริมาณต้องไม่เกิน 999,999'
  if (
    existingInScope.some(
      (r) => !r.deleted && !r.deleted_at && r.id !== excludeRecipeId && r.stock_item_id === stockItemId,
    )
  ) {
    return 'มีวัตถุดิบนี้อยู่ในสูตรแล้ว กรุณาแก้จำนวนที่แถวเดิม'
  }
  return null
}

// ---------------------------------------------------------------------------
// Query helper
// ---------------------------------------------------------------------------

export async function loadMenuData(source: PosDB): Promise<MenuData> {
  const [cats, stocks, items, vars, groups, mods, links, recs, effects] = await Promise.all([
    source.table('categories').toArray() as Promise<Category[]>,
    source.table('stock_items').toArray() as Promise<StockItem[]>,
    source.table('menu_items').toArray() as Promise<MenuItem[]>,
    source.table('item_variants').toArray() as Promise<ItemVariant[]>,
    source.table('modifier_groups').toArray() as Promise<ModifierGroup[]>,
    source.table('modifiers').toArray() as Promise<Modifier[]>,
    source.table('item_modifier_groups').toArray() as Promise<ItemModifierGroup[]>,
    source.table('recipes').toArray() as Promise<Recipe[]>,
    source.table('modifier_effects').toArray() as Promise<ModifierEffect[]>,
  ])

  const categories = cats
    .filter((c) => !c.deleted_at)
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || a.name.localeCompare(b.name, 'th'))
  const catOrder = new Map(categories.map((c, idx) => [c.id, idx]))

  const allStockItems = stocks
    .filter((s) => !s.deleted_at)
    .sort((a, b) => a.name.localeCompare(b.name, 'th'))
  const stockItems = allStockItems.filter((s) => s.active !== false)

  const menuItems = items
    .filter((m) => !m.deleted_at)
    .sort((a, b) => {
      const ca = a.category_id ? (catOrder.get(a.category_id) ?? 9999) : 10000
      const cb = b.category_id ? (catOrder.get(b.category_id) ?? 9999) : 10000
      return ca - cb || Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || a.name.localeCompare(b.name, 'th')
    })

  return {
    categories,
    stockItems,
    allStockItems,
    menuItems,
    variants: vars.filter((v) => !v.deleted_at),
    modifierGroups: groups.filter((g) => !g.deleted_at),
    modifiers: mods.filter((m) => !m.deleted_at),
    itemModifierGroups: links.filter((l) => !l.deleted_at),
    recipes: recs.filter((r) => !r.deleted_at),
    modifierEffects: effects.filter((e) => !e.deleted_at),
  }
}

// ---------------------------------------------------------------------------
// Row builders & CRUD operations
// ---------------------------------------------------------------------------

const roundQty = (q: number) => Math.round(q * 1000) / 1000
const softDelRow = <T extends Row>(row: T, now: string): T => ({ ...row, deleted_at: now, updated_at: now })

export async function createCategory(
  storeId: string,
  name: string,
  existingActive: readonly Category[],
  w: MenuWriter = coreWriter,
): Promise<Category> {
  const err = validateCategoryName(name, existingActive)
  if (err) throw new Error(err)
  const now = new Date().toISOString()
  const maxOrder = existingActive.reduce((m, c) => Math.max(m, Number(c.sort_order ?? 0)), 0)
  const row: Category = {
    id: uuidv7(),
    store_id: storeId,
    name: name.trim(),
    sort_order: maxOrder + 1,
    active: true,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }
  await w.write('categories', { ...row })
  return row
}

export async function renameCategory(
  cat: Category,
  newName: string,
  existingActive: readonly Category[],
  w: MenuWriter = coreWriter,
): Promise<Category> {
  const err = validateCategoryName(newName, existingActive, cat.id)
  if (err) throw new Error(err)
  const row: Category = { ...cat, name: newName.trim(), updated_at: new Date().toISOString() }
  await w.write('categories', { ...row })
  return row
}

export async function swapCategoryOrder(
  orderedActive: readonly Category[],
  index: number,
  direction: -1 | 1,
  w: MenuWriter = coreWriter,
): Promise<void> {
  const target = index + direction
  const a = orderedActive[index]
  const b = orderedActive[target]
  if (!a || !b) return
  const now = new Date().toISOString()

  if (Number(a.sort_order) === Number(b.sort_order)) {
    // Normalize ties so swapping equal sort_orders always changes order cleanly
    const reordered = [...orderedActive]
    reordered[index] = b
    reordered[target] = a
    await w.writeBatch(
      reordered.map((c, idx) => ({
        table: 'categories',
        row: { ...c, sort_order: idx + 1, updated_at: now },
      })),
    )
    return
  }

  await w.writeBatch([
    { table: 'categories', row: { ...a, sort_order: b.sort_order, updated_at: now } },
    { table: 'categories', row: { ...b, sort_order: a.sort_order, updated_at: now } },
  ])
}

export async function deleteCategory(
  cat: Category,
  affectedActiveItems: readonly MenuItem[],
  w: MenuWriter = coreWriter,
): Promise<void> {
  if (affectedActiveItems.length === 0) {
    await w.softDelete('categories', { ...cat })
    return
  }
  const now = new Date().toISOString()
  await w.writeBatch([
    ...affectedActiveItems.map((m) => ({
      table: 'menu_items',
      row: { ...m, category_id: null, updated_at: now },
    })),
    { table: 'categories', row: softDelRow({ ...cat }, now) },
  ])
}

export function buildMenuItemRow(
  storeId: string,
  existing: MenuItem | null,
  input: {
    name: string
    category_id: string | null
    kind: ItemKind
    retail_stock_item_id: string | null
    base_price_satang: number
    active: boolean
    sort_order?: number
  },
  now: string,
): MenuItem {
  return {
    id: existing?.id ?? uuidv7(),
    store_id: storeId,
    category_id: input.category_id || null,
    name: input.name.trim(),
    kind: input.kind,
    retail_stock_item_id: input.kind === 'retail' ? input.retail_stock_item_id : null,
    base_price: toBaht(input.base_price_satang),
    active: input.active,
    sort_order: existing?.sort_order ?? input.sort_order ?? 0,
    created_at: existing?.created_at ?? now,
    updated_at: now,
    deleted_at: null,
  }
}

export async function toggleMenuItemActive(item: MenuItem, w: MenuWriter = coreWriter): Promise<MenuItem> {
  const row: MenuItem = { ...item, active: item.active === false, updated_at: new Date().toISOString() }
  await w.write('menu_items', { ...row })
  return row
}

export async function saveMenuItem(
  storeId: string,
  existing: MenuItem | null,
  input: {
    name: string
    category_id: string | null
    kind: ItemKind
    retail_stock_item_id: string | null
    base_price_satang: number
    active: boolean
    sort_order?: number
  },
  w: MenuWriter = coreWriter,
): Promise<MenuItem> {
  const err = validateMenuItemInput({
    name: input.name,
    basePriceText: String(toBaht(input.base_price_satang)),
    kind: input.kind,
    retailStockItemId: input.retail_stock_item_id,
  })
  if (err) throw new Error(err)
  const row = buildMenuItemRow(storeId, existing, input, new Date().toISOString())
  await w.write('menu_items', { ...row })
  return row
}

export async function deleteMenuItem(
  item: MenuItem,
  variants: readonly ItemVariant[],
  recipes: readonly Recipe[],
  links: readonly ItemModifierGroup[],
  w: MenuWriter = coreWriter,
): Promise<void> {
  const activeVars = variants.filter((v) => !v.deleted_at && v.menu_item_id === item.id)
  const activeRecs = recipes.filter((r) => !r.deleted_at && r.menu_item_id === item.id)
  const activeLinks = links.filter((l) => !l.deleted_at && l.menu_item_id === item.id)
  if (activeVars.length === 0 && activeRecs.length === 0 && activeLinks.length === 0) {
    await w.softDelete('menu_items', { ...item })
    return
  }
  const now = new Date().toISOString()
  await w.writeBatch([
    ...activeRecs.map((r) => ({ table: 'recipes', row: softDelRow({ ...r }, now) })),
    ...activeLinks.map((l) => ({ table: 'item_modifier_groups', row: softDelRow({ ...l }, now) })),
    ...activeVars.map((v) => ({ table: 'item_variants', row: softDelRow({ ...v }, now) })),
    { table: 'menu_items', row: softDelRow({ ...item }, now) },
  ])
}

export async function saveVariant(
  storeId: string,
  menuItemId: string,
  existing: ItemVariant | null,
  input: { name: string; price_delta_satang: number; active: boolean },
  w: MenuWriter = coreWriter,
  existingVariants: readonly Pick<ItemVariant, 'id' | 'name' | 'deleted_at'>[] = [],
): Promise<ItemVariant> {
  const err = validateVariantInput(
    input.name,
    String(toBaht(input.price_delta_satang)),
    existingVariants,
    existing?.id,
  )
  if (err) throw new Error(err)
  const now = new Date().toISOString()
  const row: ItemVariant = {
    id: existing?.id ?? uuidv7(),
    store_id: storeId,
    menu_item_id: menuItemId,
    name: input.name.trim(),
    price_delta: toBaht(input.price_delta_satang),
    active: input.active,
    created_at: existing?.created_at ?? now,
    updated_at: now,
    deleted_at: null,
  }
  await w.write('item_variants', { ...row })
  return row
}

export async function deleteVariant(
  variant: ItemVariant,
  variantRecipes: readonly Recipe[],
  w: MenuWriter = coreWriter,
): Promise<void> {
  const activeRecs = variantRecipes.filter((r) => !r.deleted_at && r.variant_id === variant.id)
  if (activeRecs.length === 0) {
    await w.softDelete('item_variants', { ...variant })
    return
  }
  const now = new Date().toISOString()
  await w.writeBatch([
    ...activeRecs.map((r) => ({ table: 'recipes', row: softDelRow({ ...r }, now) })),
    { table: 'item_variants', row: softDelRow({ ...variant }, now) },
  ])
}

export async function setItemModifierGroup(
  storeId: string,
  menuItemId: string,
  groupId: string,
  attach: boolean,
  existingLink: ItemModifierGroup | undefined,
  w: MenuWriter = coreWriter,
): Promise<void> {
  const now = new Date().toISOString()
  if (attach) {
    const row: ItemModifierGroup = {
      store_id: storeId,
      menu_item_id: menuItemId,
      group_id: groupId,
      created_at: existingLink?.created_at ?? now,
      updated_at: now,
      deleted_at: null,
    }
    await w.write('item_modifier_groups', { ...row })
  } else if (existingLink && !existingLink.deleted_at) {
    await w.softDelete('item_modifier_groups', { ...existingLink })
  }
}

export async function saveRecipe(
  storeId: string,
  menuItemId: string,
  variantId: string | null,
  existing: Recipe | null,
  stockItemId: string,
  qty: number,
  existingInScope: readonly Recipe[],
  w: MenuWriter = coreWriter,
): Promise<Recipe> {
  const err = validateRecipeInput(stockItemId, String(qty), existingInScope, existing?.id)
  if (err) throw new Error(err)
  const now = new Date().toISOString()
  const row: Recipe = {
    id: existing?.id ?? uuidv7(),
    store_id: storeId,
    menu_item_id: menuItemId,
    variant_id: variantId,
    stock_item_id: stockItemId,
    qty: roundQty(qty),
    created_at: existing?.created_at ?? now,
    updated_at: now,
    deleted_at: null,
  }
  await w.write('recipes', { ...row })
  return row
}

export async function deleteRecipe(recipe: Recipe, w: MenuWriter = coreWriter): Promise<void> {
  await w.softDelete('recipes', { ...recipe })
}

export interface DraftVariant {
  id: string
  name: string
  priceDeltaSatang: number
  active: boolean
  existing: ItemVariant | null
  deleted: boolean
}

export interface DraftRecipe {
  id: string
  variant_id: string | null
  stock_item_id: string
  qty: number
  existing: Recipe | null
  deleted: boolean
}

/**
 * Atomically saves a menu item together with its variants, modifier-group links, and recipes
 * in parent-before-child outbox order.
 */
export async function saveMenuItemBundle(
  params: {
    storeId: string
    existingItem: MenuItem | null
    itemId: string
    name: string
    category_id: string | null
    kind: ItemKind
    retail_stock_item_id: string | null
    base_price_satang: number
    active: boolean
    sort_order?: number
    variants: readonly DraftVariant[]
    attachedGroupIds: readonly string[]
    existingLinks: readonly ItemModifierGroup[]
    recipes: readonly DraftRecipe[]
  },
  w: MenuWriter = coreWriter,
): Promise<void> {
  const itemErr = validateMenuItemInput({
    name: params.name,
    basePriceText: String(toBaht(params.base_price_satang)),
    kind: params.kind,
    retailStockItemId: params.retail_stock_item_id,
  })
  if (itemErr) throw new Error(itemErr)

  const seenVariantNames = new Set<string>()
  for (const v of params.variants) {
    if (v.deleted) continue
    const vErr = validateVariantInput(v.name, String(toBaht(v.priceDeltaSatang)))
    if (vErr) throw new Error(vErr)
    const key = v.name.trim().toLocaleLowerCase()
    if (seenVariantNames.has(key)) throw new Error('มีขนาดหรือแบบชื่อนี้อยู่แล้ว กรุณาใช้ชื่ออื่น')
    seenVariantNames.add(key)
  }

  for (const r of params.recipes) {
    if (r.deleted) continue
    if (!Number.isFinite(r.qty) || r.qty <= 0) throw new Error('กรุณาใส่ปริมาณมากกว่า 0')
    if (r.qty > MAX_QTY) throw new Error('ปริมาณต้องไม่เกิน 999,999')
  }

  const now = new Date().toISOString()
  const menuRow: MenuItem = {
    ...buildMenuItemRow(
      params.storeId,
      params.existingItem,
      {
        name: params.name,
        category_id: params.category_id,
        kind: params.kind,
        retail_stock_item_id: params.retail_stock_item_id,
        base_price_satang: params.base_price_satang,
        active: params.active,
        sort_order: params.sort_order,
      },
      now,
    ),
    id: params.existingItem?.id ?? params.itemId,
  }

  const batch: BatchItem[] = [{ table: 'menu_items', row: { ...menuRow } }]

  // Active variants before recipes that may reference them
  for (const v of params.variants) {
    if (v.deleted) continue
    const row: ItemVariant = {
      id: v.id,
      store_id: params.storeId,
      menu_item_id: menuRow.id,
      name: v.name.trim(),
      price_delta: toBaht(v.priceDeltaSatang),
      active: v.active,
      created_at: v.existing?.created_at ?? now,
      updated_at: now,
      deleted_at: null,
    }
    batch.push({ table: 'item_variants', row: { ...row } })
  }

  // Modifier group attachments (composite PK: menu_item_id + group_id, no id)
  const linkByGroup = new Map(params.existingLinks.map((l) => [l.group_id, l]))
  const wantedGroups = new Set(params.attachedGroupIds)
  for (const gid of wantedGroups) {
    const prev = linkByGroup.get(gid)
    if (prev && !prev.deleted_at) continue
    const row: ItemModifierGroup = {
      store_id: params.storeId,
      menu_item_id: menuRow.id,
      group_id: gid,
      created_at: prev?.created_at ?? now,
      updated_at: now,
      deleted_at: null,
    }
    batch.push({ table: 'item_modifier_groups', row: { ...row } })
  }
  for (const prev of params.existingLinks) {
    if (!prev.deleted_at && !wantedGroups.has(prev.group_id)) {
      batch.push({ table: 'item_modifier_groups', row: softDelRow({ ...prev }, now) })
    }
  }

  // Recipes (active then soft-deleted)
  for (const r of params.recipes) {
    if (r.deleted) {
      if (r.existing && !r.existing.deleted_at) {
        batch.push({ table: 'recipes', row: softDelRow({ ...r.existing }, now) })
      }
      continue
    }
    const row: Recipe = {
      id: r.id,
      store_id: params.storeId,
      menu_item_id: menuRow.id,
      variant_id: r.variant_id,
      stock_item_id: r.stock_item_id,
      qty: roundQty(r.qty),
      created_at: r.existing?.created_at ?? now,
      updated_at: now,
      deleted_at: null,
    }
    batch.push({ table: 'recipes', row: { ...row } })
  }

  // Soft-delete removed pre-existing variants last (after their recipes are soft-deleted)
  for (const v of params.variants) {
    if (v.deleted && v.existing && !v.existing.deleted_at) {
      batch.push({ table: 'item_variants', row: softDelRow({ ...v.existing }, now) })
    }
  }

  await w.writeBatch(batch)
}

export async function saveModifierGroup(
  storeId: string,
  existing: ModifierGroup | null,
  input: { name: string; min_select: number; max_select: number },
  w: MenuWriter = coreWriter,
): Promise<ModifierGroup> {
  const err = validateModifierGroupInput(input.name, input.max_select)
  if (err) throw new Error(err)
  const now = new Date().toISOString()
  const row: ModifierGroup = {
    id: existing?.id ?? uuidv7(),
    store_id: storeId,
    name: input.name.trim(),
    min_select: input.min_select >= 1 ? 1 : 0,
    max_select: input.max_select,
    created_at: existing?.created_at ?? now,
    updated_at: now,
    deleted_at: null,
  }
  await w.write('modifier_groups', { ...row })
  return row
}

export async function deleteModifierGroup(
  group: ModifierGroup,
  groupModifiers: readonly Modifier[],
  groupEffects: readonly ModifierEffect[],
  groupLinks: readonly ItemModifierGroup[],
  w: MenuWriter = coreWriter,
): Promise<void> {
  const activeMods = groupModifiers.filter((m) => !m.deleted_at && m.group_id === group.id)
  const modIds = new Set(activeMods.map((m) => m.id))
  const activeEffects = groupEffects.filter((e) => !e.deleted_at && modIds.has(e.modifier_id))
  const activeLinks = groupLinks.filter((l) => !l.deleted_at && l.group_id === group.id)

  if (activeMods.length === 0 && activeEffects.length === 0 && activeLinks.length === 0) {
    await w.softDelete('modifier_groups', { ...group })
    return
  }
  const now = new Date().toISOString()
  await w.writeBatch([
    ...activeEffects.map((e) => ({ table: 'modifier_effects', row: softDelRow({ ...e }, now) })),
    ...activeLinks.map((l) => ({ table: 'item_modifier_groups', row: softDelRow({ ...l }, now) })),
    ...activeMods.map((m) => ({ table: 'modifiers', row: softDelRow({ ...m }, now) })),
    { table: 'modifier_groups', row: softDelRow({ ...group }, now) },
  ])
}

export interface DraftEffect {
  id: string
  stock_item_id: string
  qty: number
  existing: ModifierEffect | null
}

export async function saveModifierWithEffects(
  storeId: string,
  groupId: string,
  existingModifier: Modifier | null,
  existingEffects: readonly ModifierEffect[],
  input: {
    name: string
    price_delta_satang: number
    active: boolean
    effects: readonly DraftEffect[]
  },
  w: MenuWriter = coreWriter,
): Promise<Modifier> {
  const modErr = validateModifierInput(input.name, String(toBaht(input.price_delta_satang)))
  if (modErr) throw new Error(modErr)
  const seenStockIds = new Set<string>()
  for (const ef of input.effects) {
    const efErr = validateModifierEffectInput(ef.stock_item_id, String(Math.abs(ef.qty)), [])
    if (efErr) throw new Error(efErr)
    if (seenStockIds.has(ef.stock_item_id)) {
      throw new Error('มีวัตถุดิบนี้อยู่ในผลต่อสต็อกแล้ว กรุณาลบรายการเดิมก่อน')
    }
    seenStockIds.add(ef.stock_item_id)
  }
  const now = new Date().toISOString()
  const modRow: Modifier = {
    id: existingModifier?.id ?? uuidv7(),
    store_id: storeId,
    group_id: groupId,
    name: input.name.trim(),
    price_delta: toBaht(input.price_delta_satang),
    active: input.active,
    created_at: existingModifier?.created_at ?? now,
    updated_at: now,
    deleted_at: null,
  }

  const keptIds = new Set(input.effects.map((e) => e.id))
  const toDelete = existingEffects.filter((e) => !e.deleted_at && e.modifier_id === modRow.id && !keptIds.has(e.id))

  if (input.effects.length === 0 && toDelete.length === 0) {
    await w.write('modifiers', { ...modRow })
    return modRow
  }

  const batch: BatchItem[] = [{ table: 'modifiers', row: { ...modRow } }]
  for (const ef of input.effects) {
    const efRow: ModifierEffect = {
      id: ef.id,
      store_id: storeId,
      modifier_id: modRow.id,
      stock_item_id: ef.stock_item_id,
      qty: roundQty(ef.qty),
      created_at: ef.existing?.created_at ?? now,
      updated_at: now,
      deleted_at: null,
    }
    batch.push({ table: 'modifier_effects', row: { ...efRow } })
  }
  for (const del of toDelete) {
    batch.push({ table: 'modifier_effects', row: softDelRow({ ...del }, now) })
  }

  await w.writeBatch(batch)
  return modRow
}

export async function deleteModifier(
  modifier: Modifier,
  effects: readonly ModifierEffect[],
  w: MenuWriter = coreWriter,
): Promise<void> {
  const activeEffects = effects.filter((e) => !e.deleted_at && e.modifier_id === modifier.id)
  if (activeEffects.length === 0) {
    await w.softDelete('modifiers', { ...modifier })
    return
  }
  const now = new Date().toISOString()
  await w.writeBatch([
    ...activeEffects.map((e) => ({ table: 'modifier_effects', row: softDelRow({ ...e }, now) })),
    { table: 'modifiers', row: softDelRow({ ...modifier }, now) },
  ])
}
