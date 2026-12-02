import { describe, expect, it } from 'vitest'
import { saveRow, saveRows, softDelete as softDeleteRepo, type WriteCtx } from '../../db/repo'
import type { PosDB, Row } from '../../db/schema'
import { seedPreview } from '../../dev/preview'
import { freshDb } from '../../test/fakeRemote'
import {
  bahtFull,
  bahtShort,
  calcIngredientCostSatang,
  calcMargin,
  calcMenuCostSatang,
  calcPriceRangeSatang,
  calcServingIngredients,
  calcUnitPriceSatang,
  createCategory,
  deleteCategory,
  deleteMenuItem,
  deleteModifier,
  deleteModifierGroup,
  deleteRecipe,
  deleteVariant,
  formatPriceRange,
  loadMenuData,
  parsePriceSatang,
  renameCategory,
  saveMenuItem,
  saveMenuItemBundle,
  saveModifierGroup,
  saveModifierWithEffects,
  saveRecipe,
  saveVariant,
  setItemModifierGroup,
  swapCategoryOrder,
  toggleMenuItemActive,
  validateMenuItemInput,
  validateModifierEffectInput,
  validateModifierInput,
  validateRecipeInput,
  validateVariantInput,
  type MenuWriter,
  type StockItem,
} from './menu'

const STORE = '01900000-0000-7000-8000-000000000001'
const OWNER = '01900000-0000-7000-8000-000000000002'
const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function repoWriter(db: PosDB, ctx: WriteCtx = { actorId: OWNER }): MenuWriter {
  return {
    write: (table, row) => saveRow(db, ctx, table, row),
    writeBatch: (items) => saveRows(db, ctx, items),
    softDelete: (table, row) => softDeleteRepo(db, ctx, table, row),
  }
}

function stock(id: string, name: string, unit: string, avgCost: number): StockItem {
  const now = '2026-12-01T00:00:00Z'
  return {
    id,
    store_id: STORE,
    name,
    unit,
    barcode: null,
    reorder_point: 0,
    avg_cost: avgCost,
    track_expiry: false,
    active: true,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }
}

describe('satang price, cost, margin, and stock-effect math', () => {
  it('parses and formats baht/satang without float drift', () => {
    expect(parsePriceSatang('55')).toBe(5500)
    expect(parsePriceSatang('55.50')).toBe(5550)
    expect(parsePriceSatang('0')).toBe(0)
    expect(parsePriceSatang('')).toBeNull()
    expect(parsePriceSatang('  ')).toBeNull()
    expect(parsePriceSatang('-5', false)).toBeNull()
    expect(parsePriceSatang('-5', true)).toBe(-500)
    expect(parsePriceSatang('abc')).toBeNull()

    expect(bahtShort(5500)).toBe('฿55')
    expect(bahtShort(5550)).toBe('฿55.50')
    expect(bahtShort(-500)).toBe('-฿5')
    expect(bahtFull(5500)).toBe('฿55.00')
    expect(bahtFull(2190)).toBe('฿21.90')
  })

  it('calculates ingredient cost accurately including 4-decimal avg_cost', () => {
    // 18g * ฿0.80/g = ฿14.40 = 1440 satang
    expect(calcIngredientCostSatang(18, 0.8)).toBe(1440)
    // 150ml * ฿0.05/ml = ฿7.50 = 750 satang
    expect(calcIngredientCostSatang(150, 0.05)).toBe(750)
    // 4-decimal unit cost: 100g * ฿0.005/g = ฿0.50 = 50 satang (must not round unit cost to 1 satang first)
    expect(calcIngredientCostSatang(100, 0.005)).toBe(50)
    // Numeric strings returned from Postgres
    expect(calcIngredientCostSatang('12.5', '0.1200')).toBe(150)
  })

  it('calculates made vs retail menu cost and margin tiers', () => {
    const stocks = new Map<string, StockItem>([
      ['s-bean', stock('s-bean', 'เมล็ดกาแฟ', 'g', 0.8)],
      ['s-milk', stock('s-milk', 'นมวัว', 'ml', 0.05)],
      ['s-ice', stock('s-ice', 'น้ำแข็ง', 'g', 0.01)],
      ['s-cake', stock('s-cake', 'ชีสเค้ก', 'ชิ้น', 35)],
    ])
    const recipes = [
      { menu_item_id: 'm-latte', variant_id: null, stock_item_id: 's-bean', qty: 18, deleted_at: null },
      { menu_item_id: 'm-latte', variant_id: null, stock_item_id: 's-milk', qty: 150, deleted_at: null },
      { menu_item_id: 'm-latte', variant_id: 'v-iced', stock_item_id: 's-ice', qty: 100, deleted_at: null },
      { menu_item_id: 'm-latte', variant_id: null, stock_item_id: 's-milk', qty: 999, deleted_at: '2026-12-01T00:00:00Z' },
    ]
    const latte = { id: 'm-latte', kind: 'made' as const, retail_stock_item_id: null }
    // Base: 1440 + 750 = 2190 satang (฿21.90)
    expect(calcMenuCostSatang(latte, recipes, stocks, null)).toBe(2190)
    // Iced: 2190 + 100 = 2290 satang (฿22.90)
    expect(calcMenuCostSatang(latte, recipes, stocks, 'v-iced')).toBe(2290)

    const cake = { id: 'm-cake', kind: 'retail' as const, retail_stock_item_id: 's-cake' }
    expect(calcMenuCostSatang(cake, recipes, stocks, null)).toBe(3500)

    expect(calcMargin(5500, 2190)).toEqual({ profitSatang: 3310, pct: 60, tier: 'ok' })
    expect(calcMargin(5000, 3000)).toEqual({ profitSatang: 2000, pct: 40, tier: 'warn' })
    expect(calcMargin(5000, 4000)).toEqual({ profitSatang: 1000, pct: 20, tier: 'bad' })
    expect(calcMargin(5000, 6000)).toEqual({ profitSatang: -1000, pct: -20, tier: 'bad' })
    expect(calcMargin(0, 100)).toEqual({ profitSatang: -100, pct: 0, tier: 'bad' })
  })

  it('calculates price range across active non-deleted variants and modifier deltas + stock effects', () => {
    const variants = [
      { menu_item_id: 'm1', price_delta: 0, active: true, deleted_at: null },
      { menu_item_id: 'm1', price_delta: 5, active: true, deleted_at: null },
      { menu_item_id: 'm1', price_delta: 50, active: false, deleted_at: null },
      { menu_item_id: 'm1', price_delta: 99, active: true, deleted_at: '2026-12-01T00:00:00Z' },
    ]
    const range = calcPriceRangeSatang({ id: 'm1', base_price: 55 }, variants)
    expect(range).toEqual({ min: 5500, max: 6000 })
    expect(formatPriceRange(range.min, range.max)).toBe('฿55 – ฿60')
    expect(formatPriceRange(5500, 5500)).toBe('฿55')

    // 55 base + 5 iced + 10 oat milk + 15 extra shot = 85 baht = 8500 satang
    expect(calcUnitPriceSatang(5500, 500, [1000, 1500])).toBe(8500)

    const recipes = [
      { menu_item_id: 'm1', variant_id: null, stock_item_id: 's-bean', qty: 18, deleted_at: null },
      { menu_item_id: 'm1', variant_id: null, stock_item_id: 's-milk', qty: 150, deleted_at: null },
      { menu_item_id: 'm1', variant_id: 'v-iced', stock_item_id: 's-ice', qty: 100, deleted_at: null },
    ]
    const effects = [
      { modifier_id: 'mod-oat', stock_item_id: 's-milk', qty: -150, deleted_at: null },
      { modifier_id: 'mod-oat', stock_item_id: 's-oat', qty: 150, deleted_at: null },
      { modifier_id: 'mod-shot', stock_item_id: 's-bean', qty: 9, deleted_at: null },
    ]
    const ing = calcServingIngredients(
      { id: 'm1', kind: 'made', retail_stock_item_id: null },
      recipes,
      'v-iced',
      effects,
      ['mod-oat', 'mod-shot'],
    )
    // Milk cancels out (150 - 150 = 0, omitted); beans = 27g; ice = 100g; oat milk = 150ml
    expect(Object.fromEntries(ing)).toEqual({
      's-bean': 27,
      's-ice': 100,
      's-oat': 150,
    })

    const retailIng = calcServingIngredients(
      { id: 'm2', kind: 'retail', retail_stock_item_id: 's-cake' },
      [],
      null,
      [],
      [],
    )
    expect(Object.fromEntries(retailIng)).toEqual({ 's-cake': 1 })
  })
})

describe('categories CRUD via Dexie + outbox', () => {
  it('creates, renames, swaps sort_order via writeBatch, and soft-deletes while uncategorizing items', async () => {
    const db = freshDb()
    const w = repoWriter(db)

    const c1 = await createCategory(STORE, ' กาแฟ ', [], w)
    const c2 = await createCategory(STORE, 'เบเกอรี่', [c1], w)
    expect(c1.id).toMatch(UUID_V7_RE)
    expect(c2.id).toMatch(UUID_V7_RE)
    expect(c1.store_id).toBe(STORE)
    expect(c1.sort_order).toBe(1)
    expect(c2.sort_order).toBe(2)

    // Reject duplicate category name
    await expect(createCategory(STORE, 'กาแฟ', [c1, c2], w)).rejects.toThrow('มีหมวดหมู่ชื่อนี้อยู่แล้ว')

    const c2Renamed = await renameCategory(c2, 'ขนมและเบเกอรี่', [c1, c2], w)
    expect(c2Renamed.name).toBe('ขนมและเบเกอรี่')

    // Swap order via writeBatch
    await swapCategoryOrder([c1, c2Renamed], 0, 1, w)
    const loaded1 = await loadMenuData(db)
    expect(loaded1.categories.map((c) => c.id)).toEqual([c2.id, c1.id])
    expect(loaded1.categories.map((c) => c.sort_order)).toEqual([1, 2])

    const swapOutbox = (await db.outbox.toArray()).slice(-2)
    expect(swapOutbox).toHaveLength(2)
    expect(swapOutbox[0]?.batch).toBeTruthy()
    expect(swapOutbox[0]?.batch).toBe(swapOutbox[1]?.batch)

    // Add a menu item in c1, then delete c1 -> item moves to uncategorized (category_id = null)
    const item = await saveMenuItem(
      STORE,
      null,
      {
        name: 'อเมริกาโน่',
        category_id: c1.id,
        kind: 'made',
        retail_stock_item_id: null,
        base_price_satang: 5000,
        active: true,
      },
      w,
    )

    const freshCat1 = loaded1.categories.find((c) => c.id === c1.id)!
    await deleteCategory(freshCat1, [item], w)

    const loaded2 = await loadMenuData(db)
    expect(loaded2.categories.map((c) => c.id)).toEqual([c2.id])
    expect(loaded2.menuItems[0]?.category_id).toBeNull()
    const rawCat1 = (await db.table('categories').get(c1.id)) as Row
    expect(rawCat1.deleted_at).toBeTruthy()

    // Empty category soft-delete
    const freshCat2 = loaded2.categories[0]!
    await deleteCategory(freshCat2, [], w)
    const loaded3 = await loadMenuData(db)
    expect(loaded3.categories).toHaveLength(0)

    // Tie-breaker swap when two categories have equal sort_order
    const t1 = { ...c1, id: '01900000-0000-7000-8000-000000000301', name: 'A', sort_order: 1, deleted_at: null }
    const t2 = { ...c1, id: '01900000-0000-7000-8000-000000000302', name: 'B', sort_order: 1, deleted_at: null }
    await db.table('categories').bulkPut([t1, t2])
    await swapCategoryOrder([t1, t2], 0, 1, w)
    const afterTie = await loadMenuData(db)
    expect(afterTie.categories.map((c) => c.id)).toEqual([t2.id, t1.id])
    expect(afterTie.categories.map((c) => c.sort_order)).toEqual([1, 2])
  })
})

describe('menu items, variants, modifiers, attachments, and recipes CRUD', () => {
  it('handles made vs retail menu items, active toggle, and cascading soft-delete', async () => {
    const db = freshDb()
    const w = repoWriter(db)
    await db.table('stock_items').put(stock('s-cake', 'ชีสเค้ก', 'ชิ้น', 35))

    const made = await saveMenuItem(
      STORE,
      null,
      {
        name: 'ลาเต้',
        category_id: null,
        kind: 'made',
        retail_stock_item_id: 's-cake', // Must be cleared for made items to satisfy DB check constraint
        base_price_satang: 5500,
        active: true,
      },
      w,
    )
    expect(made.id).toMatch(UUID_V7_RE)
    expect(made.store_id).toBe(STORE)
    expect(made.retail_stock_item_id).toBeNull()
    expect(made.base_price).toBe(55)

    const toggled = await toggleMenuItemActive(made, w)
    expect(toggled.active).toBe(false)

    // Retail requires retail_stock_item_id
    await expect(
      saveMenuItem(
        STORE,
        null,
        {
          name: 'เค้ก',
          category_id: null,
          kind: 'retail',
          retail_stock_item_id: null,
          base_price_satang: 8500,
          active: true,
        },
        w,
      ),
    ).rejects.toThrow('กรุณาเลือกสินค้าในสต็อก')

    const retail = await saveMenuItem(
      STORE,
      null,
      {
        name: 'ชีสเค้ก',
        category_id: null,
        kind: 'retail',
        retail_stock_item_id: 's-cake',
        base_price_satang: 8550,
        active: true,
      },
      w,
    )
    expect(retail.base_price).toBe(85.5)
    expect(retail.retail_stock_item_id).toBe('s-cake')

    const v = await saveVariant(STORE, made.id, null, { name: 'เย็น', price_delta_satang: 500, active: true }, w)
    const r = await saveRecipe(STORE, made.id, v.id, null, 's-cake', 1, [], w)
    await deleteMenuItem(toggled, [v], [r], [], w)

    const loaded = await loadMenuData(db)
    expect(loaded.menuItems.map((m) => m.id)).toEqual([retail.id])
    expect(loaded.variants).toHaveLength(0)
    expect(loaded.recipes).toHaveLength(0)
  })

  it('handles modifier groups, modifiers with signed stock effects, and composite-key attachments', async () => {
    const db = freshDb()
    const w = repoWriter(db)
    await db.table('stock_items').bulkPut([stock('s-milk', 'นมวัว', 'ml', 0.05), stock('s-oat', 'นมโอ๊ต', 'ml', 0.1)])

    const item = await saveMenuItem(
      STORE,
      null,
      { name: 'ลาเต้', category_id: null, kind: 'made', retail_stock_item_id: null, base_price_satang: 5500, active: true },
      w,
    )
    const grp = await saveModifierGroup(STORE, null, { name: 'ชนิดนม', min_select: 0, max_select: 1 }, w)
    expect(grp.id).toMatch(UUID_V7_RE)
    expect(grp.store_id).toBe(STORE)

    const mod = await saveModifierWithEffects(
      STORE,
      grp.id,
      null,
      [],
      {
        name: 'นมโอ๊ต',
        price_delta_satang: 1000,
        active: true,
        effects: [
          { id: '01900000-0000-7000-8000-000000000101', stock_item_id: 's-milk', qty: -150, existing: null },
          { id: '01900000-0000-7000-8000-000000000102', stock_item_id: 's-oat', qty: 150, existing: null },
        ],
      },
      w,
    )
    expect(mod.id).toMatch(UUID_V7_RE)

    // Verify parent modifier appears before child effects in outbox batch
    const modEntries = (await db.outbox.toArray()).filter(
      (e) => e.table === 'modifiers' || e.table === 'modifier_effects',
    )
    expect(modEntries.map((e) => e.table)).toEqual(['modifiers', 'modifier_effects', 'modifier_effects'])
    expect(modEntries[0]?.batch).toBeTruthy()
    expect(modEntries[0]?.batch).toBe(modEntries[1]?.batch)

    // Edit modifier removing the second effect -> removed effect is soft-deleted, not hard-deleted
    const dataAfterAdd = await loadMenuData(db)
    expect(dataAfterAdd.modifierEffects).toHaveLength(2)
    await saveModifierWithEffects(
      STORE,
      grp.id,
      mod,
      dataAfterAdd.modifierEffects,
      {
        name: 'นมโอ๊ต',
        price_delta_satang: 1200,
        active: true,
        effects: [
          {
            id: '01900000-0000-7000-8000-000000000101',
            stock_item_id: 's-milk',
            qty: -150,
            existing: dataAfterAdd.modifierEffects.find((e) => e.id.endsWith('101'))!,
          },
        ],
      },
      w,
    )
    expect((await loadMenuData(db)).modifierEffects).toHaveLength(1)
    expect(((await db.table('modifier_effects').get('01900000-0000-7000-8000-000000000102')) as Row).deleted_at).toBeTruthy()

    // Attach modifier group -> composite PK (menu_item_id|group_id), NO `id` column
    await setItemModifierGroup(STORE, item.id, grp.id, true, undefined, w)
    const linkRow = (await db.table('item_modifier_groups').get([item.id, grp.id])) as Row
    expect(linkRow).toBeTruthy()
    expect('id' in linkRow).toBe(false)
    expect(linkRow.store_id).toBe(STORE)
    expect(linkRow.deleted_at).toBeNull()

    const linkOutbox = (await db.outbox.toArray()).find((e) => e.table === 'item_modifier_groups')
    expect(linkOutbox?.key).toBe(`${item.id}|${grp.id}`)

    // Detach soft-deletes, re-attach clears deleted_at
    await setItemModifierGroup(STORE, item.id, grp.id, false, linkRow as never, w)
    expect((await loadMenuData(db)).itemModifierGroups).toHaveLength(0)
    const deletedLink = (await db.table('item_modifier_groups').get([item.id, grp.id])) as Row
    expect(deletedLink.deleted_at).toBeTruthy()

    await setItemModifierGroup(STORE, item.id, grp.id, true, deletedLink as never, w)
    expect((await loadMenuData(db)).itemModifierGroups).toHaveLength(1)

    // Delete modifier deletes its remaining effect; delete group cascades to remaining active modifiers/links
    const mod2 = await saveModifierWithEffects(
      STORE,
      grp.id,
      null,
      [],
      {
        name: 'วิปครีม',
        price_delta_satang: 1500,
        active: true,
        effects: [{ id: '01900000-0000-7000-8000-000000000103', stock_item_id: 's-milk', qty: 50, existing: null }],
      },
      w,
    )
    const beforeDel = await loadMenuData(db)
    await deleteModifier(mod, beforeDel.modifierEffects, w)
    const afterModDel = await loadMenuData(db)
    expect(afterModDel.modifiers.map((m) => m.id)).toEqual([mod2.id])
    expect(afterModDel.modifierEffects.map((e) => e.modifier_id)).toEqual([mod2.id])

    await deleteModifierGroup(grp, afterModDel.modifiers, afterModDel.modifierEffects, afterModDel.itemModifierGroups, w)
    const afterGrpDel = await loadMenuData(db)
    expect(afterGrpDel.modifierGroups).toHaveLength(0)
    expect(afterGrpDel.modifiers).toHaveLength(0)
    expect(afterGrpDel.modifierEffects).toHaveLength(0)
    expect(afterGrpDel.itemModifierGroups).toHaveLength(0)
  })

  it('handles variant recipes, duplicate validation, and atomic saveMenuItemBundle', async () => {
    const db = freshDb()
    const w = repoWriter(db)
    await db.table('stock_items').bulkPut([stock('s-bean', 'เมล็ดกาแฟ', 'g', 0.8), stock('s-ice', 'น้ำแข็ง', 'g', 0.01)])
    const grp = await saveModifierGroup(STORE, null, { name: 'ความหวาน', min_select: 1, max_select: 1 }, w)

    const itemId = '01900000-0000-7000-8000-000000000201'
    const varHotId = '01900000-0000-7000-8000-000000000202'
    const varIcedId = '01900000-0000-7000-8000-000000000203'
    const recBaseId = '01900000-0000-7000-8000-000000000204'
    const recIcedId = '01900000-0000-7000-8000-000000000205'

    await saveMenuItemBundle(
      {
        storeId: STORE,
        existingItem: null,
        itemId,
        name: 'อเมริกาโน่',
        category_id: null,
        kind: 'made',
        retail_stock_item_id: null,
        base_price_satang: 5000,
        active: true,
        variants: [
          { id: varHotId, name: 'ร้อน', priceDeltaSatang: 0, active: true, existing: null, deleted: false },
          { id: varIcedId, name: 'เย็น', priceDeltaSatang: 500, active: true, existing: null, deleted: false },
        ],
        attachedGroupIds: [grp.id],
        existingLinks: [],
        recipes: [
          { id: recBaseId, variant_id: null, stock_item_id: 's-bean', qty: 18, existing: null, deleted: false },
          { id: recIcedId, variant_id: varIcedId, stock_item_id: 's-ice', qty: 100, existing: null, deleted: false },
        ],
      },
      w,
    )

    const data = await loadMenuData(db)
    expect(data.menuItems).toHaveLength(1)
    expect(data.variants).toHaveLength(2)
    expect(data.itemModifierGroups).toHaveLength(1)
    expect(data.recipes).toHaveLength(2)

    // Verify outbox batch order: menu_items before item_variants/item_modifier_groups/recipes
    const bundleEntries = (await db.outbox.toArray()).filter((e) => e.batch !== undefined)
    expect(bundleEntries[0]?.table).toBe('menu_items')
    expect(bundleEntries.map((e) => e.table)).toEqual([
      'menu_items',
      'item_variants',
      'item_variants',
      'item_modifier_groups',
      'recipes',
      'recipes',
    ])

    // Editing existing bundle detaches group, soft-deletes removed variant + its recipe
    const existingItem = data.menuItems[0]!
    await saveMenuItemBundle(
      {
        storeId: STORE,
        existingItem,
        itemId,
        name: 'อเมริกาโน่คั่วกลาง',
        category_id: null,
        kind: 'made',
        retail_stock_item_id: null,
        base_price_satang: 5500,
        active: true,
        variants: [
          { id: varHotId, name: 'ร้อน', priceDeltaSatang: 0, active: true, existing: data.variants.find((v) => v.id === varHotId)!, deleted: false },
          { id: varIcedId, name: 'เย็น', priceDeltaSatang: 500, active: true, existing: data.variants.find((v) => v.id === varIcedId)!, deleted: true },
        ],
        attachedGroupIds: [],
        existingLinks: data.itemModifierGroups,
        recipes: [
          { id: recBaseId, variant_id: null, stock_item_id: 's-bean', qty: 20, existing: data.recipes.find((r) => r.id === recBaseId)!, deleted: false },
          { id: recIcedId, variant_id: varIcedId, stock_item_id: 's-ice', qty: 100, existing: data.recipes.find((r) => r.id === recIcedId)!, deleted: true },
        ],
      },
      w,
    )
    const afterBundleEdit = await loadMenuData(db)
    expect(afterBundleEdit.menuItems[0]?.name).toBe('อเมริกาโน่คั่วกลาง')
    expect(afterBundleEdit.menuItems[0]?.base_price).toBe(55)
    expect(afterBundleEdit.variants.map((v) => v.id)).toEqual([varHotId])
    expect(afterBundleEdit.itemModifierGroups).toHaveLength(0)
    expect(afterBundleEdit.recipes).toHaveLength(1)
    expect(afterBundleEdit.recipes[0]?.qty).toBe(20)

    // Recipes standalone CRUD: reject qty <= 0 and duplicate stock item in same scope, allow editing existing
    const baseRecipes = afterBundleEdit.recipes.filter((r) => r.variant_id === null)
    await expect(saveRecipe(STORE, itemId, null, null, 's-bean', 0, baseRecipes, w)).rejects.toThrow(
      'กรุณาใส่ปริมาณมากกว่า 0',
    )
    await expect(saveRecipe(STORE, itemId, null, null, 's-bean', 20, baseRecipes, w)).rejects.toThrow(
      'มีวัตถุดิบนี้อยู่ในสูตรแล้ว',
    )
    const edited = await saveRecipe(STORE, itemId, null, baseRecipes[0]!, 's-bean', 22, baseRecipes, w)
    expect(edited.qty).toBe(22)

    await deleteVariant(afterBundleEdit.variants[0]!, afterBundleEdit.recipes, w)
    await deleteRecipe(edited, w)
    expect((await loadMenuData(db)).variants).toHaveLength(0)
    expect((await loadMenuData(db)).recipes).toHaveLength(0)
  })
})

describe('preview seed compatibility', () => {
  it('seeds Step 3 menu data without breaking existing review/outbox fixtures', async () => {
    const db = freshDb()
    await seedPreview(db)

    const menu = await loadMenuData(db)
    expect(menu.categories.length).toBeGreaterThanOrEqual(3)
    expect(menu.stockItems.length).toBeGreaterThanOrEqual(6)
    expect(menu.menuItems.some((m) => m.id === 'preview-m1' && m.name === 'ข้าวผัดกุ้ง')).toBe(true)
    expect(menu.menuItems.some((m) => m.id === 'preview-m2' && m.name === 'ลาเต้เย็น')).toBe(true)
    expect(menu.menuItems.some((m) => m.kind === 'retail' && m.retail_stock_item_id !== null)).toBe(true)
    expect(menu.variants.length).toBeGreaterThanOrEqual(4)
    expect(menu.modifierGroups.length).toBeGreaterThanOrEqual(3)
    expect(menu.modifierEffects.some((e) => e.qty < 0)).toBe(true)
    expect(menu.recipes.some((r) => r.variant_id !== null)).toBe(true)

    // Existing Step 2 review & outbox fixtures stay intact
    expect(
      await db.table('orders').where('id').anyOf(['preview-o1', 'preview-o2', 'preview-o3', 'preview-o4']).count(),
    ).toBe(4)
    expect(await db.sync_conflicts.count()).toBe(6)
    expect(await db.outbox.where('status').equals('failed').count()).toBe(5)
  })
})

describe('validation bounds and duplicate checks', () => {
  it('enforces safe upper bounds for prices and quantities', async () => {
    expect(validateMenuItemInput({ name: 'กาแฟ', basePriceText: '99999', kind: 'made', retailStockItemId: null })).toBeNull()
    expect(validateMenuItemInput({ name: 'กาแฟ', basePriceText: '100000', kind: 'made', retailStockItemId: null })).toBe(
      'ราคาขายต้องไม่เกิน 99,999 บาท',
    )

    expect(validateVariantInput('พิเศษ', '99999')).toBeNull()
    expect(validateVariantInput('พิเศษ', '-99999')).toBeNull()
    expect(validateVariantInput('พิเศษ', '100000')).toBe('ราคาเพิ่มหรือลดต้องไม่เกิน 99,999 บาท')
    expect(validateVariantInput('พิเศษ', '-100000')).toBe('ราคาเพิ่มหรือลดต้องไม่เกิน 99,999 บาท')

    expect(validateModifierInput('เพิ่มช็อต', '100000')).toBe('ราคาเพิ่มหรือลดต้องไม่เกิน 99,999 บาท')
    expect(validateModifierInput('ลดน้ำแข็ง', '-100000')).toBe('ราคาเพิ่มหรือลดต้องไม่เกิน 99,999 บาท')

    expect(validateRecipeInput('s1', '999999', [])).toBeNull()
    expect(validateRecipeInput('s1', '1000000', [])).toBe('ปริมาณต้องไม่เกิน 999,999')

    expect(validateModifierEffectInput('s1', '999999', [])).toBeNull()
    expect(validateModifierEffectInput('s1', '1000000', [])).toBe('ปริมาณต้องไม่เกิน 999,999')
  })

  it('rejects duplicate variant names (trimmed, case-insensitive) and duplicate modifier effect stock items', async () => {
    const existingVariants = [
      { id: 'v1', name: 'Iced', deleted: false },
      { id: 'v2', name: 'Hot', deleted: true },
    ]
    // Trimmed + case-insensitive duplicate rejected
    expect(validateVariantInput(' iced ', '5', existingVariants)).toBe('มีขนาดหรือแบบชื่อนี้อยู่แล้ว กรุณาใช้ชื่ออื่น')
    // Editing the same variant id is allowed
    expect(validateVariantInput('Iced', '5', existingVariants, 'v1')).toBeNull()
    // Re-adding a deleted variant name is allowed
    expect(validateVariantInput('hot', '0', existingVariants)).toBeNull()

    // Duplicate stock_item_id in modifier effects rejected
    const existingEffects = [{ id: 'e1', stock_item_id: 's-milk', deleted_at: null }]
    expect(validateModifierEffectInput('s-milk', '150', existingEffects)).toBe(
      'มีวัตถุดิบนี้อยู่ในผลต่อสต็อกแล้ว กรุณาลบรายการเดิมก่อน',
    )
    expect(validateModifierEffectInput('s-oat', '150', existingEffects)).toBeNull()

    // Save functions enforce the same invariants
    const db = freshDb()
    const w = repoWriter(db)
    await expect(
      saveModifierWithEffects(
        STORE,
        '01900000-0000-7000-8000-000000000401',
        null,
        [],
        {
          name: 'นมโอ๊ต',
          price_delta_satang: 1000,
          active: true,
          effects: [
            { id: 'e1', stock_item_id: 's-milk', qty: -150, existing: null },
            { id: 'e2', stock_item_id: 's-milk', qty: 100, existing: null },
          ],
        },
        w,
      ),
    ).rejects.toThrow('มีวัตถุดิบนี้อยู่ในผลต่อสต็อกแล้ว')

    await expect(
      saveMenuItemBundle(
        {
          storeId: STORE,
          existingItem: null,
          itemId: '01900000-0000-7000-8000-000000000402',
          name: 'ชาเย็น',
          category_id: null,
          kind: 'made',
          retail_stock_item_id: null,
          base_price_satang: 5000,
          active: true,
          variants: [
            { id: 'v1', name: 'Large', priceDeltaSatang: 500, active: true, existing: null, deleted: false },
            { id: 'v2', name: ' large ', priceDeltaSatang: 1000, active: true, existing: null, deleted: false },
          ],
          attachedGroupIds: [],
          existingLinks: [],
          recipes: [],
        },
        w,
      ),
    ).rejects.toThrow('มีขนาดหรือแบบชื่อนี้อยู่แล้ว')
  })
})
