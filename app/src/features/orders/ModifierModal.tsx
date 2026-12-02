import { useEffect, useState } from 'react'
import { Icon } from '../../components/Icon'
import { toSatang } from '../../lib/money'
import { bahtShort, calcUnitPriceSatang, type ItemVariant, type MenuData, type MenuItem, type Modifier } from '../menu/menu'
import { attachedModifierGroups, hasAttachedSweetnessGroup, type OrderLine, type OrderLineModifier } from './ordersData'

interface Props {
  menu: MenuData
  item: MenuItem
  existingLine: OrderLine | null
  existingLineModifiers: readonly OrderLineModifier[]
  busy?: boolean
  onCancel: () => void
  onSubmit: (result: {
    variantId: string | null
    variantDeltaSatang: number
    modifierIds: string[]
    modifierDeltaById: Map<string, number>
    qty: number
    sweetness: string | null
    spice: string | null
    note: string | null
  }) => void
}

const SWEET_LEVELS = ['ไม่หวาน', 'หวานน้อย', 'หวานปกติ', 'หวานมาก'] as const
const SPICE_LEVELS = ['ไม่เผ็ด', 'เผ็ดน้อย', 'เผ็ดปกติ', 'เผ็ดมาก'] as const

function isFoodItem(item: MenuItem, menu: MenuData): boolean {
  const catName = item.category_id ? (menu.categories.find((c) => c.id === item.category_id)?.name ?? '') : ''
  return /อาหาร|กับข้าว|จานเดียว|ก๋วยเตี๋ยว|ยำ/.test(catName) || /ข้าว|กะเพรา|ผัด|ต้ม|แกง|ยำ/.test(item.name)
}

export function ModifierModal({
  menu,
  item,
  existingLine,
  existingLineModifiers,
  busy = false,
  onCancel,
  onSubmit,
}: Props) {
  const variants: ItemVariant[] = menu.variants
    .filter((v) => !v.deleted_at && v.active !== false && v.menu_item_id === item.id)
    .sort((a, b) => toSatang(a.price_delta) - toSatang(b.price_delta) || a.name.localeCompare(b.name, 'th'))

  const groups = attachedModifierGroups(item.id, menu)
  const hasSweetnessGroup = hasAttachedSweetnessGroup(item.id, menu)

  const existingModIds = existingLine
    ? existingLineModifiers
        .filter((m) => m.order_line_id === existingLine.id && !m.deleted_at)
        .map((m) => m.modifier_id)
    : []

  const [variantId, setVariantId] = useState<string | null>(() => {
    if (existingLine?.variant_id && variants.some((v) => v.id === existingLine.variant_id)) {
      return existingLine.variant_id
    }
    return variants[0]?.id ?? null
  })

  const [selectedMods, setSelectedMods] = useState<string[]>(() => {
    if (existingLine) {
      if (!hasSweetnessGroup || !existingLine.sweetness) return existingModIds
      const sweetGroupIds = new Set(groups.filter((g) => g.name.includes('ความหวาน')).map((g) => g.id))
      const hasPickedSweet = existingModIds.some((id) => {
        const m = menu.modifiers.find((mod) => mod.id === id)
        return m ? sweetGroupIds.has(m.group_id) : false
      })
      if (hasPickedSweet) return existingModIds
      const matched = menu.modifiers.find(
        (m) =>
          !m.deleted_at &&
          m.active !== false &&
          sweetGroupIds.has(m.group_id) &&
          m.name.trim() === existingLine.sweetness?.trim(),
      )
      return matched ? [...existingModIds, matched.id] : existingModIds
    }
    // Pre-select first active modifier for single-choice required groups when adding new
    const initial: string[] = []
    for (const g of groups) {
      if (g.min_select >= 1) {
        const opts = menu.modifiers.filter((m) => !m.deleted_at && m.active !== false && m.group_id === g.id)
        if (opts[0]) initial.push(opts[0].id)
      }
    }
    return initial
  })

  const [sweetness, setSweetness] = useState<string | null>(() => existingLine?.sweetness ?? null)
  const [spice, setSpice] = useState<string | null>(() => existingLine?.spice ?? null)
  const [note, setNote] = useState<string>(() => existingLine?.note ?? '')
  const [qty, setQty] = useState<number>(() => (existingLine ? Number(existingLine.qty) : 1))
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])

  const selectedVariant = variants.find((v) => v.id === variantId) ?? null
  const variantDeltaSatang = selectedVariant ? toSatang(selectedVariant.price_delta) : 0
  const modById = new Map(menu.modifiers.map((m) => [m.id, m]))
  const modifierDeltaById = new Map<string, number>()
  const modDeltas: number[] = []
  for (const id of selectedMods) {
    const m = modById.get(id)
    const d = m ? toSatang(m.price_delta) : 0
    modifierDeltaById.set(id, d)
    modDeltas.push(d)
  }

  const unitPriceSatang = calcUnitPriceSatang(toSatang(item.base_price), variantDeltaSatang, modDeltas)
  const lineTotalSatang = unitPriceSatang * qty
  const showSpice = isFoodItem(item, menu) || Boolean(existingLine?.spice)
  const showSweet = !hasSweetnessGroup && (!isFoodItem(item, menu) || Boolean(existingLine?.sweetness))

  function toggleModifier(groupId: string, mod: Modifier, minSelect: number, maxSelect: number) {
    setError(null)
    const groupModIds = new Set(menu.modifiers.filter((m) => m.group_id === groupId).map((m) => m.id))
    const currentInGroup = selectedMods.filter((id) => groupModIds.has(id))
    const isOn = selectedMods.includes(mod.id)

    if (maxSelect === 1) {
      if (isOn && minSelect === 0) {
        setSelectedMods((prev) => prev.filter((id) => id !== mod.id))
      } else if (!isOn) {
        setSelectedMods((prev) => [...prev.filter((id) => !groupModIds.has(id)), mod.id])
      }
      return
    }

    if (isOn) {
      if (currentInGroup.length <= minSelect) {
        setError(`กรุณาเลือกอย่างน้อย ${minSelect} อย่าง`)
        return
      }
      setSelectedMods((prev) => prev.filter((id) => id !== mod.id))
    } else {
      if (currentInGroup.length >= maxSelect) {
        setError(`เลือกได้สูงสุด ${maxSelect} อย่าง`)
        return
      }
      setSelectedMods((prev) => [...prev, mod.id])
    }
  }

  function handleConfirm() {
    for (const g of groups) {
      if (g.min_select > 0) {
        const groupModIds = new Set(menu.modifiers.filter((m) => m.group_id === g.id).map((m) => m.id))
        const count = selectedMods.filter((id) => groupModIds.has(id)).length
        if (count < g.min_select) {
          setError(`กรุณาเลือก "${g.name}" อย่างน้อย ${g.min_select} อย่าง`)
          return
        }
      }
    }
    onSubmit({
      variantId: selectedVariant?.id ?? null,
      variantDeltaSatang,
      modifierIds: selectedMods,
      modifierDeltaById,
      qty,
      sweetness: hasSweetnessGroup ? null : sweetness,
      spice,
      note: note.trim() || null,
    })
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={item.name}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <div>
            <h2>{item.name}</h2>
            <p className="muted num">ราคาเริ่มต้น {bahtShort(toSatang(item.base_price))}</p>
          </div>
          <button type="button" className="btn btn-soft" disabled={busy} onClick={onCancel}>
            <Icon name="x" />
            ปิด
          </button>
        </div>

        <div className="dialog-stack">
          {variants.length > 0 && (
            <div>
              <div style={{ fontWeight: 700, marginBottom: 8 }}>ขนาด / แบบ</div>
              <div className={variants.length >= 3 ? 'choice-3' : 'choice'} style={{ margin: 0 }}>
                {variants.map((v) => {
                  const price = toSatang(item.base_price) + toSatang(v.price_delta)
                  return (
                    <button
                      key={v.id}
                      type="button"
                      className={variantId === v.id ? 'opt on' : 'opt'}
                      onClick={() => setVariantId(v.id)}
                    >
                      <span>{v.name}</span>
                      <span className="num">{bahtShort(price)}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {groups.map((g) => {
            const opts = menu.modifiers
              .filter((m) => !m.deleted_at && m.active !== false && m.group_id === g.id)
              .sort((a, b) => a.name.localeCompare(b.name, 'th'))
            if (opts.length === 0) return null
            return (
              <div key={g.id}>
                <div className="row" style={{ alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <strong>{g.name}</strong>
                  <span className={g.min_select > 0 ? 'badge badge-warn' : 'badge'}>
                    {g.min_select > 0 ? 'บังคับเลือก' : 'ไม่บังคับ'}
                  </span>
                </div>
                <div className="choice" style={{ margin: 0 }}>
                  {opts.map((m) => {
                    const on = selectedMods.includes(m.id)
                    const d = toSatang(m.price_delta)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={on ? 'opt on' : 'opt'}
                        style={{ flexDirection: 'column', gap: 2, padding: '8px 12px' }}
                        onClick={() => toggleModifier(g.id, m, g.min_select, g.max_select)}
                      >
                        <span>{m.name}</span>
                        {d !== 0 && (
                          <small className="num" style={{ fontSize: 16 }}>
                            {d > 0 ? `+${bahtShort(d)}` : bahtShort(d)}
                          </small>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}

          {showSweet && item.kind === 'made' && (
            <div>
              <div style={{ fontWeight: 700, marginBottom: 8 }}>ความหวาน</div>
              <div className="choice-4">
                {SWEET_LEVELS.map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={sweetness === lvl ? 'opt on' : 'opt'}
                    onClick={() => setSweetness((prev) => (prev === lvl ? null : lvl))}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>
          )}

          {showSpice && item.kind === 'made' && (
            <div>
              <div style={{ fontWeight: 700, marginBottom: 8 }}>ระดับความเผ็ด</div>
              <div className="choice-4">
                {SPICE_LEVELS.map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={spice === lvl ? 'opt on' : 'opt'}
                    onClick={() => setSpice((prev) => (prev === lvl ? null : lvl))}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>
          )}

          <label className="field">
            <span>หมายเหตุเพิ่มเติม (ไม่บังคับ)</span>
            <div className="input">
              <input
                type="text"
                value={note}
                placeholder="เช่น แยกน้ำแข็ง, ไม่ใส่ผักชี"
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </label>

          <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
            <strong>จำนวน</strong>
            <div className="row" style={{ alignItems: 'center' }}>
              <button
                type="button"
                className="btn"
                aria-label="ลดจำนวน"
                style={{ width: 56, padding: 0 }}
                disabled={qty <= 1}
                onClick={() => setQty((q) => Math.max(1, q - 1))}
              >
                <Icon name="minus" />
              </button>
              <span className="stepper-val num">{qty}</span>
              <button
                type="button"
                className="btn"
                aria-label="เพิ่มจำนวน"
                style={{ width: 56, padding: 0 }}
                onClick={() => setQty((q) => Math.min(99, q + 1))}
              >
                <Icon name="plus" />
              </button>
            </div>
          </div>

          {error && (
            <p className="error" role="alert">
              <Icon name="alert" />
              {error}
            </p>
          )}
        </div>

        <div className="dialog-foot">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            ยกเลิก
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={handleConfirm}>
            <Icon name="check" />
            <span className="num">
              {existingLine ? 'บันทึกการแก้ไข' : 'เพิ่มลงบิล'} · {bahtShort(lineTotalSatang)}
            </span>
          </button>
        </div>
      </div>
    </div>
  )
}
