import { describe, expect, it } from 'vitest'
import { buildSaleMovementsForLine, buildSaleReturnMovements, calcLineStockDeductions } from './stock'

describe('stock deductions & sale_return', () => {
  const latte = { id: 'm-latte', kind: 'made' as const, retail_stock_item_id: null }
  const cake = { id: 'm-cake', kind: 'retail' as const, retail_stock_item_id: 's-cake' }
  const recipes = [
    { menu_item_id: 'm-latte', variant_id: null, stock_item_id: 's-bean', qty: 18, deleted_at: null },
    { menu_item_id: 'm-latte', variant_id: null, stock_item_id: 's-milk', qty: 150, deleted_at: null },
    { menu_item_id: 'm-latte', variant_id: 'v-large', stock_item_id: 's-bean', qty: 9, deleted_at: null },
    { menu_item_id: 'm-latte', variant_id: 'v-large', stock_item_id: 's-milk', qty: 50, deleted_at: null },
  ]
  const effects = [
    { modifier_id: 'mod-oat', stock_item_id: 's-milk', qty: -150, deleted_at: null },
    { modifier_id: 'mod-oat', stock_item_id: 's-oat', qty: 150, deleted_at: null },
    { modifier_id: 'mod-shot', stock_item_id: 's-bean', qty: 9, deleted_at: null },
  ]

  it('aggregates base recipe + variant + signed modifier effects times qty', () => {
    const d = calcLineStockDeductions({
      item: latte,
      qty: 2,
      variantId: 'v-large',
      recipes,
      modifierEffects: effects,
      selectedModifierIds: ['mod-oat', 'mod-shot'],
    })
    const byStock = Object.fromEntries(d.map((x) => [x.stock_item_id, x.qty]))
    // Beans: (18 + 9 + 9) * 2 = 72g; Cow milk: (150 + 50 - 150) * 2 = 100ml; Oat milk: 150 * 2 = 300ml
    expect(byStock).toEqual({
      's-bean': -72,
      's-milk': -100,
      's-oat': -300,
    })
  })

  it('omits ingredients whose net deduction cancels to 0', () => {
    const d = calcLineStockDeductions({
      item: latte,
      qty: 1,
      variantId: null,
      recipes,
      modifierEffects: effects,
      selectedModifierIds: ['mod-oat'],
    })
    const byStock = Object.fromEntries(d.map((x) => [x.stock_item_id, x.qty]))
    expect(byStock).toEqual({ 's-bean': -18, 's-oat': -150 })
    expect(byStock['s-milk']).toBeUndefined()
  })

  it('deducts retail_stock_item_id by -qty for retail items', () => {
    expect(
      calcLineStockDeductions({
        item: cake,
        qty: 3,
        variantId: null,
        recipes,
        modifierEffects: effects,
        selectedModifierIds: [],
      }),
    ).toEqual([{ stock_item_id: 's-cake', qty: -3 }])
  })

  it('builds sale movements and reverses them into positive sale_return rows', () => {
    const sales = buildSaleMovementsForLine({
      storeId: 's1',
      orderLineId: 'l1',
      item: latte,
      qty: 2,
      variantId: null,
      recipes,
      modifierEffects: effects,
      selectedModifierIds: ['mod-oat'],
      stockCostById: new Map([['s-bean', 0.8], ['s-oat', 0.1]]),
      actorId: 'u1',
      now: '2026-12-02T10:00:00Z',
    })
    expect(sales).toHaveLength(2)
    expect(sales[0]).toMatchObject({ type: 'sale', ref_table: 'order_lines', ref_id: 'l1', qty: -36, unit_cost: 0.8 })

    const returns = buildSaleReturnMovements({
      saleMovements: sales,
      reason: 'ลูกค้าเปลี่ยนใจ',
      actorId: 'u-cash',
      now: '2026-12-02T10:05:00Z',
    })
    expect(returns).toHaveLength(2)
    expect(returns[0]).toMatchObject({
      type: 'sale_return',
      ref_table: 'order_lines',
      ref_id: 'l1',
      qty: 36,
      unit_cost: 0.8,
      reason: 'ลูกค้าเปลี่ยนใจ',
    })
  })
})
