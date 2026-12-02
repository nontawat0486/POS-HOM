import { useEffect, useState } from 'react'
import { Icon } from '../../components/Icon'
import { toBaht, toSatang } from '../../lib/money'
import { uuidv7 } from '../../lib/uuid'
import { ConfirmDialog } from './ConfirmDialog'
import {
  bahtFull,
  bahtShort,
  calcIngredientCostSatang,
  calcMargin,
  deleteMenuItem,
  parsePriceSatang,
  saveMenuItemBundle,
  validateMenuItemInput,
  validateRecipeInput,
  validateVariantInput,
  type DraftRecipe,
  type DraftVariant,
  type ItemKind,
  type MenuData,
  type MenuItem,
  type StockItem,
} from './menu'

interface Props {
  storeId: string
  data: MenuData
  item: MenuItem | null
  scrollToRecipe?: boolean
  onSaved: (message: string) => void
  onDeleted: (message: string) => void
  onCancel: () => void
}

function formatUnitCost(avgCost: number): string {
  const n = Number(avgCost)
  if (n > 0 && n < 0.01) return `฿${n}`
  return bahtFull(toSatang(n))
}

function toBahtInput(baht: number): string {
  const satang = toSatang(baht)
  return satang % 100 === 0 ? String(satang / 100) : toBaht(satang).toFixed(2)
}

export function MenuItemEditor({ storeId, data, item, scrollToRecipe = false, onSaved, onDeleted, onCancel }: Props) {
  const isNew = item === null
  const [itemId] = useState(() => item?.id ?? uuidv7())
  const [name, setName] = useState(() => item?.name ?? '')
  const [categoryId, setCategoryId] = useState<string>(() =>
    item
      ? item.category_id && data.categories.some((c) => c.id === item.category_id)
        ? item.category_id
        : ''
      : (data.categories[0]?.id ?? ''),
  )
  const [kind, setKind] = useState<ItemKind>(() => item?.kind ?? 'made')
  const [retailStockId, setRetailStockId] = useState<string>(() => item?.retail_stock_item_id ?? '')
  const [basePriceText, setBasePriceText] = useState<string>(() => (item ? toBahtInput(item.base_price) : ''))
  const [active, setActive] = useState<boolean>(() => item?.active ?? true)

  const [variants, setVariants] = useState<DraftVariant[]>(() =>
    item
      ? data.variants
          .filter((v) => v.menu_item_id === item.id)
          .map((v) => ({
            id: v.id,
            name: v.name,
            priceDeltaSatang: toSatang(v.price_delta),
            active: v.active !== false,
            existing: v,
            deleted: false,
          }))
      : [],
  )

  const [attachedGroupIds, setAttachedGroupIds] = useState<string[]>(() =>
    item ? data.itemModifierGroups.filter((l) => l.menu_item_id === item.id).map((l) => l.group_id) : [],
  )

  const [recipes, setRecipes] = useState<DraftRecipe[]>(() =>
    item
      ? data.recipes
          .filter((r) => r.menu_item_id === item.id)
          .map((r) => ({
            id: r.id,
            variant_id: r.variant_id,
            stock_item_id: r.stock_item_id,
            qty: Number(r.qty),
            existing: r,
            deleted: false,
          }))
      : [],
  )

  const [recipeScope, setRecipeScope] = useState<string>('base')
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Variant modal state
  const [varModal, setVarModal] = useState<{ id: string | null; name: string; deltaText: string; active: boolean } | null>(
    null,
  )
  const [varError, setVarError] = useState<string | null>(null)

  // Recipe modal state
  const [recModal, setRecModal] = useState<{ id: string | null; stockId: string; qtyText: string } | null>(null)
  const [recError, setRecError] = useState<string | null>(null)

  // Delete confirmations
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'item' }
    | { kind: 'variant'; id: string; name: string }
    | { kind: 'recipe'; id: string; name: string }
    | null
  >(null)

  useEffect(() => {
    if (scrollToRecipe) {
      const timer = setTimeout(() => {
        document.getElementById('recipeSection')?.scrollIntoView({ behavior: 'smooth' })
      }, 60)
      return () => clearTimeout(timer)
    }
    window.scrollTo({ top: 0 })
  }, [scrollToRecipe])

  const stockById = new Map<string, StockItem>(data.allStockItems.map((s) => [s.id, s]))
  const retailOptions =
    retailStockId && !data.stockItems.some((s) => s.id === retailStockId) && stockById.has(retailStockId)
      ? [stockById.get(retailStockId) as StockItem, ...data.stockItems]
      : data.stockItems

  const activeVars = variants.filter((v) => !v.deleted)
  const activeGroups = data.modifierGroups
  const previewBaseSatang = parsePriceSatang(basePriceText, false) ?? 0
  const scopeVar = recipeScope === 'base' ? null : activeVars.find((v) => v.id === recipeScope) ?? null

  const scopedRecipes = recipes.filter((r) => !r.deleted && (scopeVar ? r.variant_id === scopeVar.id : r.variant_id === null))

  const previewPrice = previewBaseSatang + (scopeVar ? scopeVar.priceDeltaSatang : 0)
  const previewCost = (() => {
    if (kind === 'retail') {
      const s = retailStockId ? stockById.get(retailStockId) : undefined
      return s ? calcIngredientCostSatang(1, s.avg_cost) : 0
    }
    let total = 0
    for (const r of recipes) {
      if (r.deleted) continue
      if (r.variant_id !== null && r.variant_id !== (scopeVar?.id ?? null)) continue
      const s = stockById.get(r.stock_item_id)
      if (s) total += calcIngredientCostSatang(r.qty, s.avg_cost)
    }
    return total
  })()
  const previewMargin = calcMargin(previewPrice, previewCost)

  function toggleGroup(groupId: string) {
    setAttachedGroupIds((prev) => (prev.includes(groupId) ? prev.filter((id) => id !== groupId) : [...prev, groupId]))
  }

  function openVariantModal(v: DraftVariant | null) {
    setVarError(null)
    setVarModal({
      id: v?.id ?? null,
      name: v?.name ?? '',
      deltaText: v ? toBahtInput(toBaht(v.priceDeltaSatang)) : '0',
      active: v ? v.active : true,
    })
  }

  function submitVariantModal() {
    if (!varModal) return
    const err = validateVariantInput(varModal.name, varModal.deltaText, variants, varModal.id ?? undefined)
    if (err) {
      setVarError(err)
      return
    }
    const deltaSatang = parsePriceSatang(varModal.deltaText, true) as number
    const trimmed = varModal.name.trim()
    setVariants((prev) => {
      if (varModal.id) {
        return prev.map((v) =>
          v.id === varModal.id ? { ...v, name: trimmed, priceDeltaSatang: deltaSatang, active: varModal.active } : v,
        )
      }
      return [
        ...prev,
        {
          id: uuidv7(),
          name: trimmed,
          priceDeltaSatang: deltaSatang,
          active: varModal.active,
          existing: null,
          deleted: false,
        },
      ]
    })
    setVarModal(null)
  }

  function removeVariant(variantId: string) {
    setVariants((prev) => prev.flatMap((v) => (v.id === variantId ? (v.existing ? [{ ...v, deleted: true }] : []) : [v])))
    setRecipes((prev) =>
      prev.flatMap((r) => (r.variant_id === variantId ? (r.existing ? [{ ...r, deleted: true }] : []) : [r])),
    )
    if (recipeScope === variantId) setRecipeScope('base')
    setConfirmDelete(null)
  }

  function openRecipeModal(existingRow: DraftRecipe | null) {
    setRecError(null)
    const defaultStock = existingRow?.stock_item_id ?? data.stockItems[0]?.id ?? ''
    setRecModal({
      id: existingRow?.id ?? null,
      stockId: defaultStock,
      qtyText: existingRow ? String(existingRow.qty) : '',
    })
  }

  function submitRecipeModal() {
    if (!recModal) return
    const err = validateRecipeInput(recModal.stockId, recModal.qtyText, scopedRecipes, recModal.id ?? undefined)
    if (err) {
      setRecError(err)
      return
    }
    const qty = Number(recModal.qtyText)
    const scopeVariantId = scopeVar ? scopeVar.id : null
    setRecipes((prev) => {
      if (recModal.id) {
        return prev.map((r) => (r.id === recModal.id ? { ...r, stock_item_id: recModal.stockId, qty } : r))
      }
      return [
        ...prev,
        {
          id: uuidv7(),
          variant_id: scopeVariantId,
          stock_item_id: recModal.stockId,
          qty,
          existing: null,
          deleted: false,
        },
      ]
    })
    setRecModal(null)
  }

  function removeRecipe(recId: string) {
    setRecipes((prev) => prev.flatMap((r) => (r.id === recId ? (r.existing ? [{ ...r, deleted: true }] : []) : [r])))
    setConfirmDelete(null)
  }

  async function handleSave() {
    const err = validateMenuItemInput({
      name,
      basePriceText,
      kind,
      retailStockItemId: retailStockId || null,
    })
    if (err) {
      setFormError(err)
      if (!name.trim()) document.getElementById('edName')?.focus()
      return
    }
    setBusy(true)
    setFormError(null)
    try {
      const basePriceSatang = parsePriceSatang(basePriceText, false) as number
      const nextSort = data.menuItems.reduce((m, x) => Math.max(m, Number(x.sort_order ?? 0)), 0) + 1
      await saveMenuItemBundle({
        storeId,
        existingItem: item,
        itemId,
        name,
        category_id: categoryId || null,
        kind,
        retail_stock_item_id: kind === 'retail' ? retailStockId : null,
        base_price_satang: basePriceSatang,
        active,
        sort_order: item?.sort_order ?? nextSort,
        variants,
        attachedGroupIds,
        existingLinks: item ? data.itemModifierGroups.filter((l) => l.menu_item_id === item.id) : [],
        recipes,
      })
      onSaved(isNew ? `เพิ่มเมนู "${name.trim()}" เรียบร้อย` : `บันทึกเมนู "${name.trim()}" เรียบร้อย`)
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ ลองอีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteItem() {
    if (!item) return
    setBusy(true)
    try {
      await deleteMenuItem(item, data.variants, data.recipes, data.itemModifierGroups)
      setConfirmDelete(null)
      onDeleted(`ลบเมนู "${item.name}" แล้ว`)
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'ลบไม่สำเร็จ ลองอีกครั้ง')
      setConfirmDelete(null)
    } finally {
      setBusy(false)
    }
  }

  const varPreviewDelta = varModal ? parsePriceSatang(varModal.deltaText, true) : null
  const varPreviewNet = varPreviewDelta !== null ? previewBaseSatang + varPreviewDelta : null

  const recModalStock = recModal ? stockById.get(recModal.stockId) : undefined
  const recModalQty = recModal ? Number(recModal.qtyText) : 0
  const recModalOptions =
    recModal?.stockId && !data.stockItems.some((s) => s.id === recModal.stockId) && recModalStock
      ? [recModalStock, ...data.stockItems]
      : data.stockItems

  return (
    <section className="page">
      <button type="button" className="btn btn-back" onClick={onCancel}>
        <Icon name="left" />
        กลับรายการเมนู
      </button>
      <h1>{isNew ? 'เพิ่มเมนูใหม่' : `แก้ไขเมนู: ${name || 'ไม่มีชื่อ'}`}</h1>

      {/* 1. Basic info */}
      <section className="panel">
        <h2>1. ข้อมูลเมนูและราคา</h2>
        <div className="form-grid">
          <label className="field" htmlFor="edName">
            ชื่อเมนู
            <span className="input">
              <input
                id="edName"
                type="text"
                placeholder="เช่น ลาเต้, กะเพราหมูสับ"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </span>
          </label>

          <label className="field" htmlFor="edCat">
            หมวดหมู่
            <span className="input">
              <select id="edCat" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">ยังไม่จัดหมวด</option>
                {data.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </span>
          </label>

          <div className="field full">
            <span>ประเภทเมนู</span>
            <div className="choice">
              <button
                type="button"
                className={kind === 'made' ? 'opt on' : 'opt'}
                aria-pressed={kind === 'made'}
                onClick={() => setKind('made')}
              >
                <Icon name="utensils" />
                ทำเอง (ตัดสต็อกตามสูตร)
              </button>
              <button
                type="button"
                className={kind === 'retail' ? 'opt on' : 'opt'}
                aria-pressed={kind === 'retail'}
                onClick={() => setKind('retail')}
              >
                <Icon name="box" />
                ขายปลีก (ตัดสต็อกเป็นชิ้น)
              </button>
            </div>
          </div>

          {kind === 'retail' && (
            <div className="field full">
              <label htmlFor="edRetail">สินค้าในสต็อกที่จะตัดเมื่อขาย</label>
              {retailOptions.length === 0 ? (
                <div className="warnbox">
                  <Icon name="alert" />
                  <span>ยังไม่มีรายการวัตถุดิบในสต็อก · ต้องเพิ่มวัตถุดิบในหน้าสต็อกก่อน จึงจะนำมาผูกได้</span>
                </div>
              ) : (
                <span className="input">
                  <select id="edRetail" value={retailStockId} onChange={(e) => setRetailStockId(e.target.value)}>
                    <option value="">-- เลือกสินค้าในสต็อก --</option>
                    {retailOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} (หน่วย: {s.unit} · ต้นทุน {formatUnitCost(s.avg_cost)})
                      </option>
                    ))}
                  </select>
                </span>
              )}
            </div>
          )}

          <label className="field" htmlFor="edPrice">
            ราคาขายตั้งต้น (บาท)
            <span className="input">
              <input
                id="edPrice"
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                placeholder="เช่น 55"
                value={basePriceText}
                onChange={(e) => setBasePriceText(e.target.value)}
              />
              <span className="unit-tag">บาท</span>
            </span>
            <span className="muted">ใส่ราคาเป็นบาท เช่น 55 หรือ 55.50</span>
          </label>

          <div className="field">
            <span>สถานะการขาย</span>
            <div className="choice">
              <button
                type="button"
                className={active ? 'opt on' : 'opt'}
                aria-pressed={active}
                onClick={() => setActive(true)}
              >
                <Icon name="play" />
                เปิดขายหน้าร้าน
              </button>
              <button
                type="button"
                className={!active ? 'opt on' : 'opt'}
                aria-pressed={!active}
                onClick={() => setActive(false)}
              >
                <Icon name="pause" />
                หยุดขายชั่วคราว
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Variants */}
      <section className="panel">
        <div className="toolbar">
          <div>
            <h2>2. ขนาด / แบบ (ถ้ามี)</h2>
            <p className="muted">เช่น ร้อน / เย็น / ปั่น หรือ ธรรมดา / พิเศษ</p>
          </div>
          <button type="button" className="btn" onClick={() => openVariantModal(null)}>
            <Icon name="plus" />
            เพิ่มขนาด / แบบ
          </button>
        </div>

        {activeVars.length === 0 ? (
          <div className="empty">
            <p className="muted">ยังไม่มีขนาดหรือแบบให้เลือก</p>
            <p className="muted">ถ้าเมนูนี้มีราคาเดียว ไม่ต้องเพิ่มก็ได้ เช่น ข้าวผัดจานเดียว</p>
          </div>
        ) : (
          <div className="list-stack">
            {activeVars.map((v) => {
              const netSatang = previewBaseSatang + v.priceDeltaSatang
              return (
                <div key={v.id} className="row-card nested">
                  <div className="row-grow">
                    <div className="row-title">
                      {v.name}{' '}
                      <span className={v.active ? 'badge badge-ok' : 'badge badge-warn'}>
                        {v.active ? 'เปิดใช้' : 'ปิดชั่วคราว'}
                      </span>
                    </div>
                    <div className="muted num">
                      เพิ่มราคา {v.priceDeltaSatang >= 0 ? '+' : ''}
                      {bahtShort(v.priceDeltaSatang)} → รวมราคาขาย <strong>{bahtShort(netSatang)}</strong>
                    </div>
                  </div>
                  <div className="row-btns">
                    <button type="button" className="btn" onClick={() => openVariantModal(v)}>
                      <Icon name="edit" />
                      แก้ไข
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger-outline"
                      onClick={() => setConfirmDelete({ kind: 'variant', id: v.id, name: v.name })}
                    >
                      <Icon name="trash" />
                      ลบ
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* 3. Attached modifier groups */}
      <section className="panel">
        <h2>3. ตัวเลือกเสริมที่ใช้กับเมนูนี้</h2>
        <p className="muted">แตะเพื่อเลือกกลุ่มตัวเลือกที่พนักงานสามารถกดเพิ่มให้ลูกค้าได้</p>
        {activeGroups.length === 0 ? (
          <p className="muted">ยังไม่มีตัวเลือกเสริม (สร้างได้ที่แท็บ “ตัวเลือกเสริม”)</p>
        ) : (
          <div className="check-grid">
            {activeGroups.map((g) => {
              const on = attachedGroupIds.includes(g.id)
              const modCount = data.modifiers.filter((m) => m.group_id === g.id).length
              return (
                <button
                  key={g.id}
                  type="button"
                  className={on ? 'check-card on' : 'check-card'}
                  aria-pressed={on}
                  onClick={() => toggleGroup(g.id)}
                >
                  <span className="check-box">{on && <Icon name="check" size={20} />}</span>
                  <div>
                    <div className="row-title">{g.name}</div>
                    <div className="muted">
                      {modCount} ตัวเลือก · {g.min_select >= 1 ? 'บังคับเลือก' : 'ไม่บังคับ'} · เลือกได้สูงสุด {g.max_select} อย่าง
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </section>

      {/* 4. Recipes & Cost Preview */}
      <section className="panel" id="recipeSection">
        <h2>4. {kind === 'made' ? 'สูตรตัดสต็อกและประมาณการกำไร' : 'สรุปต้นทุนสินค้าขายปลีก'}</h2>

        {kind === 'made' && activeVars.length > 0 && (
          <div className="menu-seg" role="group" aria-label="เลือกสูตรหลักหรือเฉพาะแบบ">
            <button
              type="button"
              className={scopeVar === null ? 'on' : ''}
              aria-pressed={scopeVar === null}
              onClick={() => setRecipeScope('base')}
            >
              สูตรหลัก (ใช้ทุกแบบ)
            </button>
            {activeVars.map((v) => (
              <button
                key={v.id}
                type="button"
                className={scopeVar?.id === v.id ? 'on' : ''}
                aria-pressed={scopeVar?.id === v.id}
                onClick={() => setRecipeScope(v.id)}
              >
                เฉพาะ: {v.name}
              </button>
            ))}
          </div>
        )}

        <div className="summary-grid num">
          <div className="metric">
            <span className="metric-label">ราคาขาย{scopeVar ? ` (${scopeVar.name})` : ''}</span>
            <span className="metric-val">{bahtFull(previewPrice)}</span>
          </div>
          <div className="metric">
            <span className="metric-label">ต้นทุนโดยประมาณ</span>
            <span className="metric-val">{bahtFull(previewCost)}</span>
          </div>
          <div className={`metric ${previewMargin.tier}`}>
            <span className="metric-label">กำไรขั้นต้น</span>
            <span className="metric-val">
              {bahtFull(previewMargin.profitSatang)} ({previewMargin.pct}%)
            </span>
          </div>
        </div>
        <p className="muted">คำนวณจากต้นทุนเฉลี่ยล่าสุดของวัตถุดิบในสต็อก</p>

        {kind === 'retail' ? (
          <p className="muted">เมนูขายปลีกจะตัดสต็อกสินค้าที่เลือกไว้ 1 ชิ้น ต่อการขาย 1 รายการโดยอัตโนมัติ</p>
        ) : (
          <>
            {scopeVar && (
              <p className="muted">
                วัตถุดิบที่เพิ่มตรงนี้จะถูกตัดเพิ่มจากสูตรหลักเมื่อลูกค้าสั่งแบบ <strong>“{scopeVar.name}”</strong>
              </p>
            )}
            <div className="list-stack">
              {data.stockItems.length === 0 && scopedRecipes.length === 0 ? (
                <div className="empty">
                  <p className="row-title">ยังไม่มีรายการวัตถุดิบในสต็อก</p>
                  <p className="muted">ต้องเพิ่มวัตถุดิบในหน้าสต็อกก่อน จึงจะนำมาผูกสูตรได้</p>
                </div>
              ) : scopedRecipes.length === 0 ? (
                <div className="empty">
                  <p className="row-title">{scopeVar ? `ยังไม่มีวัตถุดิบเฉพาะแบบ “${scopeVar.name}”` : 'ยังไม่ได้ตั้งสูตรตัดสต็อก'}</p>
                  <p className="muted">
                    {scopeVar
                      ? 'ถ้าแบบนี้ใช้วัตถุดิบเหมือนสูตรหลักทุกอย่าง ไม่ต้องเพิ่มก็ได้'
                      : 'เพิ่มวัตถุดิบเพื่อให้ระบบตัดสต็อกและคำนวณกำไรให้อัตโนมัติ'}
                  </p>
                </div>
              ) : (
                scopedRecipes.map((r) => {
                  const s = stockById.get(r.stock_item_id)
                  const rowCost = s ? calcIngredientCostSatang(r.qty, s.avg_cost) : 0
                  return (
                    <div key={r.id} className="row-card nested">
                      <div className="row-grow">
                        <div className="row-title">{s?.name ?? 'ไม่พบวัตถุดิบ'}</div>
                        <div className="muted num">
                          {r.qty} {s?.unit ?? ''} · {s ? `${formatUnitCost(s.avg_cost)}/${s.unit}` : '—'} × {r.qty} ={' '}
                          <strong>{bahtFull(rowCost)}</strong>
                        </div>
                      </div>
                      <div className="row-btns">
                        <button type="button" className="btn" onClick={() => openRecipeModal(r)}>
                          <Icon name="edit" />
                          แก้จำนวน
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-outline"
                          onClick={() => setConfirmDelete({ kind: 'recipe', id: r.id, name: s?.name ?? 'วัตถุดิบ' })}
                        >
                          <Icon name="trash" />
                          ลบ
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
            <div style={{ marginTop: 14 }}>
              <button
                type="button"
                className="btn"
                disabled={data.stockItems.length === 0}
                onClick={() => openRecipeModal(null)}
              >
                <Icon name="plus" />
                เพิ่มวัตถุดิบในสูตร
              </button>
            </div>
          </>
        )}
      </section>

      {formError && (
        <p className="error" role="alert">
          <Icon name="alert" />
          {formError}
        </p>
      )}

      <div className="editor-foot">
        {!isNew ? (
          <button
            type="button"
            className="btn btn-danger-outline"
            disabled={busy}
            onClick={() => setConfirmDelete({ kind: 'item' })}
          >
            <Icon name="trash" />
            ลบเมนูนี้
          </button>
        ) : (
          <div />
        )}
        <div className="editor-foot-right">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            ยกเลิก
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSave()}>
            <Icon name="check" />
            บันทึกเมนู
          </button>
        </div>
      </div>

      {/* Variant Modal */}
      {varModal && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && setVarModal(null)}>
          <div className="dialog" role="dialog" aria-modal="true" aria-label={varModal.id ? 'แก้ไขขนาด / แบบ' : 'เพิ่มขนาด / แบบ'}>
            <h2>{varModal.id ? 'แก้ไขขนาด / แบบ' : 'เพิ่มขนาด / แบบ'}</h2>
            <div className="dialog-stack">
              <div className="form-grid">
                <label className="field" htmlFor="varName">
                  ชื่อขนาด / แบบ
                  <span className="input">
                    <input
                      id="varName"
                      type="text"
                      placeholder="เช่น ร้อน, เย็น, พิเศษ"
                      value={varModal.name}
                      onChange={(e) => setVarModal({ ...varModal, name: e.target.value })}
                    />
                  </span>
                </label>
                <label className="field" htmlFor="varDelta">
                  ราคาเพิ่มจากตั้งต้น (บาท)
                  <span className="input">
                    <input
                      id="varDelta"
                      type="number"
                      inputMode="decimal"
                      step="any"
                      value={varModal.deltaText}
                      onChange={(e) => setVarModal({ ...varModal, deltaText: e.target.value })}
                    />
                    <span className="unit-tag">บาท</span>
                  </span>
                </label>
              </div>

              {varPreviewNet !== null && varPreviewDelta !== null && (
                <div className="info num">
                  <Icon name="info" />
                  <span>
                    ราคาขายสำหรับแบบ “{varModal.name.trim() || '...'}” = {bahtShort(previewBaseSatang)}{' '}
                    {varPreviewDelta >= 0 ? '+' : '−'} {bahtShort(Math.abs(varPreviewDelta))} ={' '}
                    <strong>{bahtShort(varPreviewNet)}</strong>
                  </span>
                </div>
              )}

              <div className="field">
                <span>สถานะ</span>
                <div className="choice">
                  <button
                    type="button"
                    className={varModal.active ? 'opt on' : 'opt'}
                    aria-pressed={varModal.active}
                    onClick={() => setVarModal({ ...varModal, active: true })}
                  >
                    <Icon name="play" />
                    เปิดใช้
                  </button>
                  <button
                    type="button"
                    className={!varModal.active ? 'opt on' : 'opt'}
                    aria-pressed={!varModal.active}
                    onClick={() => setVarModal({ ...varModal, active: false })}
                  >
                    <Icon name="pause" />
                    ปิดชั่วคราว
                  </button>
                </div>
              </div>

              {varError && (
                <p className="error" role="alert">
                  <Icon name="alert" />
                  {varError}
                </p>
              )}
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => setVarModal(null)}>
                ยกเลิก
              </button>
              <button type="button" className="btn btn-primary" onClick={submitVariantModal}>
                <Icon name="check" />
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Recipe Modal */}
      {recModal && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && setRecModal(null)}>
          <div className="dialog" role="dialog" aria-modal="true" aria-label={recModal.id ? 'แก้จำนวนวัตถุดิบในสูตร' : 'เพิ่มวัตถุดิบในสูตร'}>
            <h2>{recModal.id ? 'แก้จำนวนวัตถุดิบในสูตร' : 'เพิ่มวัตถุดิบในสูตร'}</h2>
            <div className="dialog-stack">
              <label className="field" htmlFor="recStock">
                เลือกวัตถุดิบ
                <span className="input">
                  <select
                    id="recStock"
                    value={recModal.stockId}
                    onChange={(e) => setRecModal({ ...recModal, stockId: e.target.value })}
                  >
                    {recModalOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.unit} · {formatUnitCost(s.avg_cost)}/{s.unit})
                      </option>
                    ))}
                  </select>
                </span>
              </label>

              <label className="field" htmlFor="recQty">
                ปริมาณที่ใช้ต่อ 1 รายการ
                <span className="input">
                  <input
                    id="recQty"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    placeholder="เช่น 18"
                    value={recModal.qtyText}
                    onChange={(e) => setRecModal({ ...recModal, qtyText: e.target.value })}
                  />
                  <span className="unit-tag">{recModalStock?.unit ?? ''}</span>
                </span>
              </label>

              {recModalStock && Number.isFinite(recModalQty) && recModalQty > 0 && (
                <div className="info num">
                  <Icon name="info" />
                  <span>
                    ต้นทุนแถวนี้ประมาณ{' '}
                    <strong>{bahtFull(calcIngredientCostSatang(recModalQty, recModalStock.avg_cost))}</strong>
                  </span>
                </div>
              )}

              {recError && (
                <p className="error" role="alert">
                  <Icon name="alert" />
                  {recError}
                </p>
              )}
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => setRecModal(null)}>
                ยกเลิก
              </button>
              <button type="button" className="btn btn-primary" onClick={submitRecipeModal}>
                <Icon name="check" />
                {recModal.id ? 'บันทึก' : 'เพิ่มลงสูตร'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmations */}
      {confirmDelete?.kind === 'item' && item && (
        <ConfirmDialog
          title={`ยืนยันการลบเมนู "${item.name}"?`}
          body="เมนูนี้จะไม่แสดงในหน้าขาย แต่ประวัติบิลและยอดขายเก่าในรายงานยังคงอยู่ครบ"
          busy={busy}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void handleDeleteItem()}
        />
      )}
      {confirmDelete?.kind === 'variant' && (
        <ConfirmDialog
          title={`ยืนยันการลบแบบ "${confirmDelete.name}"?`}
          body={`ลูกค้าจะไม่สามารถเลือกแบบ "${confirmDelete.name}" ได้อีก และสูตรเฉพาะของแบบนี้จะถูกลบด้วย`}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => removeVariant(confirmDelete.id)}
        />
      )}
      {confirmDelete?.kind === 'recipe' && (
        <ConfirmDialog
          title={`ลบ "${confirmDelete.name}" ออกจากสูตร?`}
          body={`เมื่อขายเมนูนี้ ระบบจะไม่ตัดสต็อก "${confirmDelete.name}" อีกต่อไป`}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => removeRecipe(confirmDelete.id)}
        />
      )}
    </section>
  )
}
