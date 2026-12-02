import { useState } from 'react'
import { Icon } from '../../components/Icon'
import { toBaht, toSatang } from '../../lib/money'
import { uuidv7 } from '../../lib/uuid'
import { ConfirmDialog } from './ConfirmDialog'
import {
  bahtShort,
  deleteModifier,
  deleteModifierGroup,
  parsePriceSatang,
  saveModifierGroup,
  saveModifierWithEffects,
  validateModifierEffectInput,
  validateModifierGroupInput,
  validateModifierInput,
  type DraftEffect,
  type MenuData,
  type Modifier,
  type ModifierGroup,
  type StockItem,
} from './menu'

interface Props {
  storeId: string
  data: MenuData
  onSaved: (message: string) => void
}

export function ModifiersTab({ storeId, data, onSaved }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Group modal
  const [grpModal, setGrpModal] = useState<{
    existing: ModifierGroup | null
    name: string
    required: boolean
    maxSelect: number
  } | null>(null)
  const [grpErr, setGrpErr] = useState<string | null>(null)

  // Modifier + stock effects modal
  const [modModal, setModModal] = useState<{
    group: ModifierGroup
    existing: Modifier | null
    name: string
    deltaText: string
    active: boolean
    effects: DraftEffect[]
    efSign: 1 | -1
    efStockId: string
    efQtyText: string
  } | null>(null)
  const [modErr, setModErr] = useState<string | null>(null)
  const [efErr, setEfErr] = useState<string | null>(null)

  const [confirmDelete, setConfirmDelete] = useState<
    { kind: 'group'; group: ModifierGroup; attachedCount: number } | { kind: 'modifier'; modifier: Modifier } | null
  >(null)

  const stockById = new Map<string, StockItem>(data.allStockItems.map((s) => [s.id, s]))
  const activeItemIds = new Set(data.menuItems.map((m) => m.id))

  function openGroupModal(existing: ModifierGroup | null) {
    setGrpErr(null)
    setGrpModal({
      existing,
      name: existing?.name ?? '',
      required: existing ? existing.min_select >= 1 : false,
      maxSelect: existing?.max_select ?? 1,
    })
  }

  async function submitGroup() {
    if (!grpModal) return
    const err = validateModifierGroupInput(grpModal.name, grpModal.maxSelect)
    if (err) {
      setGrpErr(err)
      return
    }
    setBusy(true)
    setGrpErr(null)
    try {
      await saveModifierGroup(storeId, grpModal.existing, {
        name: grpModal.name,
        min_select: grpModal.required ? 1 : 0,
        max_select: grpModal.maxSelect,
      })
      onSaved(grpModal.existing ? 'บันทึกกลุ่มตัวเลือกแล้ว' : 'เพิ่มกลุ่มตัวเลือกแล้ว')
      setGrpModal(null)
    } catch (e) {
      setGrpErr(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ ลองอีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  function openModifierModal(group: ModifierGroup, existing: Modifier | null) {
    setModErr(null)
    setEfErr(null)
    const existingEffects = existing
      ? data.modifierEffects
          .filter((ef) => ef.modifier_id === existing.id)
          .map((ef) => ({ id: ef.id, stock_item_id: ef.stock_item_id, qty: Number(ef.qty), existing: ef }))
      : []
    const deltaSatang = existing ? toSatang(existing.price_delta) : 0
    const deltaText = deltaSatang % 100 === 0 ? String(deltaSatang / 100) : toBaht(deltaSatang).toFixed(2)
    setModModal({
      group,
      existing,
      name: existing?.name ?? '',
      deltaText,
      active: existing ? existing.active !== false : true,
      effects: existingEffects,
      efSign: 1,
      efStockId: data.stockItems[0]?.id ?? '',
      efQtyText: '',
    })
  }

  function addDraftEffect() {
    if (!modModal) return
    const err = validateModifierEffectInput(modModal.efStockId, modModal.efQtyText, modModal.effects)
    if (err) {
      setEfErr(err)
      return
    }
    const q = Number(modModal.efQtyText)
    setEfErr(null)
    const signedQty = modModal.efSign * (Math.round(q * 1000) / 1000)
    setModModal({
      ...modModal,
      effects: [...modModal.effects, { id: uuidv7(), stock_item_id: modModal.efStockId, qty: signedQty, existing: null }],
      efQtyText: '',
    })
  }

  async function submitModifier() {
    if (!modModal) return
    const err = validateModifierInput(modModal.name, modModal.deltaText)
    if (err) {
      setModErr(err)
      return
    }
    setBusy(true)
    setModErr(null)
    try {
      const deltaSatang = parsePriceSatang(modModal.deltaText, true) as number
      await saveModifierWithEffects(storeId, modModal.group.id, modModal.existing, data.modifierEffects, {
        name: modModal.name,
        price_delta_satang: deltaSatang,
        active: modModal.active,
        effects: modModal.effects,
      })
      onSaved(modModal.existing ? 'บันทึกตัวเลือกเรียบร้อย' : 'เพิ่มตัวเลือกเรียบร้อย')
      setModModal(null)
    } catch (e) {
      setModErr(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ ลองอีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  async function confirmDeleteAction() {
    if (!confirmDelete) return
    setBusy(true)
    setError(null)
    try {
      if (confirmDelete.kind === 'group') {
        await deleteModifierGroup(confirmDelete.group, data.modifiers, data.modifierEffects, data.itemModifierGroups)
        onSaved(`ลบกลุ่ม "${confirmDelete.group.name}" แล้ว`)
      } else {
        await deleteModifier(confirmDelete.modifier, data.modifierEffects)
        onSaved(`ลบตัวเลือก "${confirmDelete.modifier.name}" แล้ว`)
      }
      setConfirmDelete(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ลบไม่สำเร็จ ลองอีกครั้ง')
      setConfirmDelete(null)
    } finally {
      setBusy(false)
    }
  }

  const efStock = modModal ? stockById.get(modModal.efStockId) : undefined
  const efQtyNum = modModal ? Number(modModal.efQtyText) : 0

  return (
    <>
      <div className="toolbar">
        <h2>กลุ่มตัวเลือกเสริม ({data.modifierGroups.length})</h2>
        <button type="button" className="btn btn-primary" onClick={() => openGroupModal(null)}>
          <Icon name="plus" />
          เพิ่มกลุ่มตัวเลือก
        </button>
      </div>

      {error && (
        <p className="error" role="alert">
          <Icon name="alert" />
          {error}
        </p>
      )}

      {data.modifierGroups.length === 0 ? (
        <div className="panel empty">
          <h2>ยังไม่มีตัวเลือกเสริม</h2>
          <p className="muted">สร้างกลุ่มตัวเลือก เช่น ชนิดนม ท็อปปิ้ง เพื่อใช้ร่วมกันได้หลายเมนู</p>
          <button type="button" className="btn btn-primary" onClick={() => openGroupModal(null)}>
            <Icon name="plus" />
            เพิ่มกลุ่มตัวเลือกแรก
          </button>
        </div>
      ) : (
        data.modifierGroups.map((g) => {
          const mods = data.modifiers.filter((m) => m.group_id === g.id)
          const attachedCount = new Set(
            data.itemModifierGroups.filter((l) => l.group_id === g.id && activeItemIds.has(l.menu_item_id)).map((l) => l.menu_item_id),
          ).size

          return (
            <div key={g.id} className="panel">
              <div className="toolbar">
                <div>
                  <h2>{g.name}</h2>
                  <div className="badges">
                    <span className={g.min_select >= 1 ? 'badge badge-warn' : 'badge'}>
                      {g.min_select >= 1 ? 'บังคับเลือก' : 'ไม่บังคับ'}
                    </span>
                    <span className="badge badge-brand">เลือกได้สูงสุด {g.max_select} อย่าง</span>
                    <span className="badge">ใช้กับ {attachedCount} เมนู</span>
                  </div>
                </div>
                <div className="row-btns">
                  <button type="button" className="btn" onClick={() => openGroupModal(g)}>
                    <Icon name="edit" />
                    แก้กลุ่ม
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger-outline"
                    onClick={() => setConfirmDelete({ kind: 'group', group: g, attachedCount })}
                  >
                    <Icon name="trash" />
                    ลบกลุ่ม
                  </button>
                </div>
              </div>

              <div className="list-stack" style={{ marginBottom: 14 }}>
                {mods.length === 0 ? (
                  <p className="muted">ยังไม่มีตัวเลือกในกลุ่มนี้</p>
                ) : (
                  mods.map((mod) => {
                    const deltaSatang = toSatang(mod.price_delta)
                    const effects = data.modifierEffects.filter((ef) => ef.modifier_id === mod.id)
                    return (
                      <div key={mod.id} className="row-card nested">
                        <div className="row-grow">
                          <div className="row-title">
                            {mod.name}{' '}
                            <span className="num ink-brand">
                              {deltaSatang >= 0 ? '+' : ''}
                              {bahtShort(deltaSatang)}
                            </span>{' '}
                            {mod.active === false && <span className="badge badge-warn">ปิดชั่วคราว</span>}
                          </div>
                          <div className="badges">
                            {effects.length === 0 ? (
                              <span className="muted">ไม่มีผลต่อสต็อกวัตถุดิบ</span>
                            ) : (
                              effects.map((ef) => {
                                const s = stockById.get(ef.stock_item_id)
                                if (!s) return null
                                const isMinus = Number(ef.qty) < 0
                                return (
                                  <span key={ef.id} className={`badge num ${isMinus ? 'badge-warn' : 'badge-ok'}`}>
                                    {isMinus ? 'ลด' : 'เพิ่ม'} {s.name} {Math.abs(Number(ef.qty))} {s.unit}
                                  </span>
                                )
                              })
                            )}
                          </div>
                        </div>
                        <div className="row-btns">
                          <button type="button" className="btn" onClick={() => openModifierModal(g, mod)}>
                            <Icon name="edit" />
                            แก้ไข
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger-outline"
                            onClick={() => setConfirmDelete({ kind: 'modifier', modifier: mod })}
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

              <button type="button" className="btn" onClick={() => openModifierModal(g, null)}>
                <Icon name="plus" />
                เพิ่มตัวเลือกในกลุ่ม “{g.name}”
              </button>
            </div>
          )
        })
      )}

      {/* Group Modal */}
      {grpModal && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && !busy && setGrpModal(null)}>
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={grpModal.existing ? 'แก้ไขกลุ่มตัวเลือก' : 'เพิ่มกลุ่มตัวเลือกใหม่'}
          >
            <h2>{grpModal.existing ? 'แก้ไขกลุ่มตัวเลือก' : 'เพิ่มกลุ่มตัวเลือกใหม่'}</h2>
            <div className="dialog-stack">
              <label className="field" htmlFor="grpName">
                ชื่อกลุ่มตัวเลือก
                <span className="input">
                  <input
                    id="grpName"
                    type="text"
                    placeholder="เช่น ชนิดนม, ท็อปปิ้ง, ความหวาน"
                    value={grpModal.name}
                    onChange={(e) => setGrpModal({ ...grpModal, name: e.target.value })}
                  />
                </span>
              </label>

              <div className="field">
                <span>การบังคับเลือก</span>
                <div className="choice">
                  <button
                    type="button"
                    className={!grpModal.required ? 'opt on' : 'opt'}
                    aria-pressed={!grpModal.required}
                    onClick={() => setGrpModal({ ...grpModal, required: false })}
                  >
                    เลือกหรือไม่เลือกก็ได้
                  </button>
                  <button
                    type="button"
                    className={grpModal.required ? 'opt on' : 'opt'}
                    aria-pressed={grpModal.required}
                    onClick={() => setGrpModal({ ...grpModal, required: true })}
                  >
                    บังคับเลือกอย่างน้อย 1 อย่าง
                  </button>
                </div>
              </div>

              <div className="field">
                <span>เลือกได้สูงสุดกี่อย่าง</span>
                <div className="row-btns">
                  <button
                    type="button"
                    className="btn"
                    aria-label="ลดจำนวนที่เลือกได้สูงสุด"
                    disabled={grpModal.maxSelect <= 1}
                    onClick={() => setGrpModal({ ...grpModal, maxSelect: Math.max(1, grpModal.maxSelect - 1) })}
                  >
                    <Icon name="minus" />
                  </button>
                  <span className="stepper-val num">{grpModal.maxSelect}</span>
                  <button
                    type="button"
                    className="btn"
                    aria-label="เพิ่มจำนวนที่เลือกได้สูงสุด"
                    onClick={() => setGrpModal({ ...grpModal, maxSelect: grpModal.maxSelect + 1 })}
                  >
                    <Icon name="plus" />
                  </button>
                  <span className="muted">อย่าง</span>
                </div>
              </div>

              {grpErr && (
                <p className="error" role="alert">
                  <Icon name="alert" />
                  {grpErr}
                </p>
              )}
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn" disabled={busy} onClick={() => setGrpModal(null)}>
                ยกเลิก
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submitGroup()}>
                <Icon name="check" />
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modifier + Effects Modal */}
      {modModal && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && !busy && setModModal(null)}>
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={modModal.existing ? 'แก้ไขตัวเลือก' : 'เพิ่มตัวเลือกใหม่'}
          >
            <h2>
              {modModal.existing ? 'แก้ไขตัวเลือก' : 'เพิ่มตัวเลือกใหม่'} ({modModal.group.name})
            </h2>
            <div className="dialog-stack">
              <div className="form-grid">
                <label className="field" htmlFor="modName">
                  ชื่อตัวเลือก
                  <span className="input">
                    <input
                      id="modName"
                      type="text"
                      placeholder="เช่น นมโอ๊ต"
                      value={modModal.name}
                      onChange={(e) => setModModal({ ...modModal, name: e.target.value })}
                    />
                  </span>
                </label>

                <label className="field" htmlFor="modDelta">
                  ราคาเพิ่ม (บาท)
                  <span className="input">
                    <input
                      id="modDelta"
                      type="number"
                      inputMode="decimal"
                      step="any"
                      value={modModal.deltaText}
                      onChange={(e) => setModModal({ ...modModal, deltaText: e.target.value })}
                    />
                    <span className="unit-tag">บาท</span>
                  </span>
                </label>
              </div>

              <div className="field">
                <span>สถานะตัวเลือก</span>
                <div className="choice">
                  <button
                    type="button"
                    className={modModal.active ? 'opt on' : 'opt'}
                    aria-pressed={modModal.active}
                    onClick={() => setModModal({ ...modModal, active: true })}
                  >
                    <Icon name="play" />
                    เปิดใช้
                  </button>
                  <button
                    type="button"
                    className={!modModal.active ? 'opt on' : 'opt'}
                    aria-pressed={!modModal.active}
                    onClick={() => setModModal({ ...modModal, active: false })}
                  >
                    <Icon name="pause" />
                    ปิดชั่วคราว
                  </button>
                </div>
              </div>

              {modErr && (
                <p className="error" role="alert">
                  <Icon name="alert" />
                  {modErr}
                </p>
              )}

              <hr style={{ width: '100%', border: 0, borderTop: '1px solid var(--c-line)', margin: '4px 0' }} />

              <div>
                <h3 style={{ margin: '0 0 4px' }}>ผลต่อสต็อกวัตถุดิบ (ถ้ามี)</h3>
                <p className="muted">เช่น เปลี่ยนเป็นนมโอ๊ต → ลด นมวัว 150 ml และ เพิ่ม นมโอ๊ต 150 ml</p>
              </div>

              <div className="list-stack">
                {modModal.effects.length === 0 ? (
                  <p className="muted">ยังไม่ได้กำหนดผลต่อสต็อก</p>
                ) : (
                  modModal.effects.map((ef) => {
                    const s = stockById.get(ef.stock_item_id)
                    const isMinus = ef.qty < 0
                    return (
                      <div key={ef.id} className="row-card nested">
                        <span className={`badge ${isMinus ? 'badge-warn' : 'badge-ok'}`}>
                          {isMinus ? 'ลด (-)' : 'เพิ่ม (+)'}
                        </span>
                        <div className="row-grow">
                          <strong>
                            {s?.name ?? 'ไม่พบวัตถุดิบ'} {Math.abs(ef.qty)} {s?.unit ?? ''}
                          </strong>
                        </div>
                        <button
                          type="button"
                          className="btn btn-danger-outline"
                          onClick={() =>
                            setModModal({
                              ...modModal,
                              effects: modModal.effects.filter((x) => x.id !== ef.id),
                            })
                          }
                        >
                          <Icon name="trash" />
                          ลบ
                        </button>
                      </div>
                    )
                  })
                )}
              </div>

              <div className="sub-box">
                {data.stockItems.length === 0 ? (
                  <p className="muted">ยังไม่มีรายการวัตถุดิบในสต็อก</p>
                ) : (
                  <>
                    <div className="choice">
                      <button
                        type="button"
                        className={modModal.efSign === 1 ? 'opt on' : 'opt'}
                        aria-pressed={modModal.efSign === 1}
                        onClick={() => setModModal({ ...modModal, efSign: 1 })}
                      >
                        <Icon name="plus" />
                        เพิ่มวัตถุดิบ (+)
                      </button>
                      <button
                        type="button"
                        className={modModal.efSign === -1 ? 'opt on' : 'opt'}
                        aria-pressed={modModal.efSign === -1}
                        onClick={() => setModModal({ ...modModal, efSign: -1 })}
                      >
                        <Icon name="minus" />
                        ลดวัตถุดิบ (-)
                      </button>
                    </div>

                    <div className="form-grid">
                      <label className="field" htmlFor="efStock">
                        วัตถุดิบ
                        <span className="input">
                          <select
                            id="efStock"
                            value={modModal.efStockId}
                            onChange={(e) => setModModal({ ...modModal, efStockId: e.target.value })}
                          >
                            {data.stockItems.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name} ({s.unit})
                              </option>
                            ))}
                          </select>
                        </span>
                      </label>
                      <label className="field" htmlFor="efQty">
                        ปริมาณ
                        <span className="input">
                          <input
                            id="efQty"
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            placeholder="เช่น 150"
                            value={modModal.efQtyText}
                            onChange={(e) => setModModal({ ...modModal, efQtyText: e.target.value })}
                          />
                          <span className="unit-tag">{efStock?.unit ?? ''}</span>
                        </span>
                      </label>
                    </div>

                    {efStock && Number.isFinite(efQtyNum) && efQtyNum > 0 && (
                      <div className="info">
                        <Icon name="info" />
                        <span>
                          เมื่อลูกค้าเลือก ‘{modModal.name.trim() || '...'}’ ระบบจะ{' '}
                          <strong>{modModal.efSign < 0 ? 'ลด' : 'เพิ่ม'}</strong> {efStock.name} {efQtyNum} {efStock.unit}{' '}
                          จากสูตร
                        </span>
                      </div>
                    )}

                    {efErr && (
                      <p className="error" role="alert">
                        <Icon name="alert" />
                        {efErr}
                      </p>
                    )}

                    <button type="button" className="btn" onClick={addDraftEffect}>
                      <Icon name="plus" />
                      เพิ่มผลต่อสต็อก
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="dialog-foot">
              <button type="button" className="btn" disabled={busy} onClick={() => setModModal(null)}>
                ยกเลิก
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submitModifier()}>
                <Icon name="check" />
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDelete?.kind === 'group' && (
        <ConfirmDialog
          title={`ยืนยันการลบกลุ่ม "${confirmDelete.group.name}"?`}
          body={`ตัวเลือกทั้งหมดในกลุ่มนี้จะถูกถอดออกจากเมนูที่ผูกไว้ (${confirmDelete.attachedCount} เมนู) แต่ประวัติบิลเก่ายังอยู่ครบ`}
          busy={busy}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void confirmDeleteAction()}
        />
      )}

      {confirmDelete?.kind === 'modifier' && (
        <ConfirmDialog
          title={`ยืนยันการลบตัวเลือก "${confirmDelete.modifier.name}"?`}
          body="ตัวเลือกนี้และผลต่อสต็อกของตัวเลือกนี้จะถูกลบออก"
          busy={busy}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void confirmDeleteAction()}
        />
      )}
    </>
  )
}
