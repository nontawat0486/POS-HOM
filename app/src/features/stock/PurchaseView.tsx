// Step 6 Purchase / Stock Receiving view (ใบซื้อเข้า / รับของ).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { recordPurchase, saveSupplier } from '../../core'
import { createBarcodeScanner, findStockItemByBarcode } from '../../lib/barcode'
import { formatBaht, toSatang } from '../../lib/money'
import { computeWeightedAvgCost, localTodayIso, MAX_STOCK_QTY, MAX_UNIT_COST } from '../../lib/stockOps'
import { formatCost, formatQty, type StockSnapshot } from './stockFormat'

interface Props {
  snap: StockSnapshot
  isOwner: boolean
  onBack: () => void
  onSaved: (notice: string) => void
}

interface DraftLine {
  key: string
  stockItemId: string
  qtyText: string
  totalText: string
  unitCostText: string
  lastEdited: 'total' | 'unit'
  expiresOn: string
}

const parseNum = (raw: string): number => {
  const n = Number(raw.replace(/,/g, '').trim())
  return Number.isFinite(n) ? n : Number.NaN
}

const round4 = (n: number): number => Math.round(n * 10000) / 10000
const round2 = (n: number): number => Math.round(n * 100) / 100

export function PurchaseView({ snap, isOwner, onBack, onSaved }: Props) {
  const [supplierId, setSupplierId] = useState('')
  const [purchasedOn, setPurchasedOn] = useState(() => localTodayIso())
  const [note, setNote] = useState('')
  const [barcodeInput, setBarcodeInput] = useState('')
  const [selectedItemId, setSelectedItemId] = useState('')
  const [lines, setLines] = useState<DraftLine[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  // Owner-only quick-add supplier modal state
  const [showAddSupplier, setShowAddSupplier] = useState(false)
  const [newSupName, setNewSupName] = useState('')
  const [newSupPhone, setNewSupPhone] = useState('')
  const [supError, setSupError] = useState<string | null>(null)
  const [supBusy, setSupBusy] = useState(false)

  const barcodeInputRef = useRef<HTMLInputElement | null>(null)
  const levelById = useMemo(() => new Map(snap.levels.map((l) => [l.stockItemId, l])), [snap.levels])

  function focusBarcode() {
    barcodeInputRef.current?.focus()
  }

  function handleLineInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault()
      focusBarcode()
    }
  }

  function flash(msg: string) {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200)
  }

  function addItemToDraft(stockItemId: string, incrementIfExists: boolean) {
    const level = levelById.get(stockItemId)
    if (!level) return
    setError(null)
    setLines((prev) => {
      if (incrementIfExists) {
        const idx = prev.findIndex((l) => l.stockItemId === stockItemId)
        if (idx >= 0) {
          const cur = prev[idx]!
          const curQty = parseNum(cur.qtyText)
          const nextQty = Number.isFinite(curQty) && curQty > 0 ? Math.round((curQty + 1) * 1000) / 1000 : 1
          const next = [...prev]
          if (cur.lastEdited === 'unit') {
            const u = parseNum(cur.unitCostText)
            next[idx] = {
              ...cur,
              qtyText: String(nextQty),
              totalText: Number.isFinite(u) && u >= 0 ? String(round2(nextQty * u)) : cur.totalText,
            }
          } else {
            const t = parseNum(cur.totalText)
            next[idx] = {
              ...cur,
              qtyText: String(nextQty),
              unitCostText: Number.isFinite(t) && t >= 0 && nextQty > 0 ? String(round4(t / nextQty)) : cur.unitCostText,
            }
          }
          return next
        }
      }
      const defaultUnit = Number(level.item.avg_cost) > 0 ? String(round4(Number(level.item.avg_cost))) : ''
      return [
        ...prev,
        {
          key: `${stockItemId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          stockItemId,
          qtyText: '1',
          totalText: defaultUnit ? String(round2(Number(defaultUnit))) : '',
          unitCostText: defaultUnit,
          lastEdited: 'unit',
          expiresOn: '',
        },
      ]
    })
  }

  function handleBarcodeCode(rawCode: string) {
    const code = rawCode.trim()
    if (!code) return
    const found = findStockItemByBarcode(code, snap.stockItems)
    if (!found) {
      flash(`ไม่พบรายการสำหรับบาร์โค้ด ${code}`)
      focusBarcode()
      return
    }
    addItemToDraft(found.id, true)
    flash(`เพิ่ม ${found.name} แล้ว`)
    focusBarcode()
  }

  const barcodeHandlerRef = useRef(handleBarcodeCode)
  barcodeHandlerRef.current = handleBarcodeCode

  useEffect(() => {
    if (showAddSupplier) return
    const scanner = createBarcodeScanner({
      onScan: (code) => barcodeHandlerRef.current(code),
    })
    const onKeyDown = (e: KeyboardEvent) => {
      scanner.handleKeyDown(e)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showAddSupplier])

  function updateQty(key: string, qtyText: string) {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l
        const q = parseNum(qtyText)
        if (!Number.isFinite(q) || q <= 0) return { ...l, qtyText }
        if (l.lastEdited === 'total') {
          const t = parseNum(l.totalText)
          return {
            ...l,
            qtyText,
            unitCostText: Number.isFinite(t) && t >= 0 ? String(round4(t / q)) : l.unitCostText,
          }
        }
        const u = parseNum(l.unitCostText)
        return {
          ...l,
          qtyText,
          totalText: Number.isFinite(u) && u >= 0 ? String(round2(q * u)) : l.totalText,
        }
      }),
    )
  }

  function updateTotal(key: string, totalText: string) {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l
        const q = parseNum(l.qtyText)
        const t = parseNum(totalText)
        const unitCostText =
          Number.isFinite(q) && q > 0 && Number.isFinite(t) && t >= 0 ? String(round4(t / q)) : ''
        return { ...l, totalText, unitCostText, lastEdited: 'total' }
      }),
    )
  }

  function updateUnitCost(key: string, unitCostText: string) {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l
        const q = parseNum(l.qtyText)
        const u = parseNum(unitCostText)
        const totalText =
          Number.isFinite(q) && q > 0 && Number.isFinite(u) && u >= 0 ? String(round2(q * u)) : ''
        return { ...l, unitCostText, totalText, lastEdited: 'unit' }
      }),
    )
  }

  function updateExpiry(key: string, expiresOn: string) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, expiresOn } : l)))
  }

  function removeLine(key: string) {
    setLines((prev) => prev.filter((l) => l.key !== key))
  }

  // Compute live per-line WAC previews (handles multiple rows of the same item sequentially) and grand total in satang
  const linePreviews = useMemo(() => {
    const runQty = new Map<string, number>()
    const runAvg = new Map<string, number>()
    let grandTotalSatang = 0

    const previews = lines.map((l) => {
      const level = levelById.get(l.stockItemId)
      const prevQty = runQty.get(l.stockItemId) ?? level?.qty ?? 0
      const prevAvg = runAvg.get(l.stockItemId) ?? (Number(level?.item.avg_cost) || 0)
      const qty = parseNum(l.qtyText)
      const unitCost = parseNum(l.unitCostText)
      const valid = Number.isFinite(qty) && qty > 0 && Number.isFinite(unitCost) && unitCost >= 0

      let nextAvg = prevAvg
      let lineTotalSatang = 0
      if (valid) {
        nextAvg = computeWeightedAvgCost(prevQty, prevAvg, qty, unitCost)
        runQty.set(l.stockItemId, prevQty + qty)
        runAvg.set(l.stockItemId, nextAvg)
        const totalVal = l.lastEdited === 'total' ? parseNum(l.totalText) : qty * unitCost
        lineTotalSatang = Number.isFinite(totalVal) && totalVal >= 0 ? toSatang(totalVal) : 0
        grandTotalSatang += lineTotalSatang
      }
      return { key: l.key, level, prevAvg, nextAvg, unitCost, qty, valid, lineTotalSatang }
    })

    return { previews, grandTotalSatang }
  }, [lines, levelById])

  async function handleAddSupplier() {
    const cleanName = newSupName.trim()
    if (!cleanName) {
      setSupError('กรุณากรอกชื่อร้านค้า / ผู้ส่งของ')
      return
    }
    setSupBusy(true)
    setSupError(null)
    try {
      const created = await saveSupplier({ name: cleanName, phone: newSupPhone.trim() || null })
      setSupplierId(String(created.id))
      setShowAddSupplier(false)
      setNewSupName('')
      setNewSupPhone('')
      flash(`เพิ่มร้านค้า "${cleanName}" แล้ว`)
    } catch (e) {
      setSupError(e instanceof Error ? e.message : 'เพิ่มร้านค้าไม่สำเร็จ')
    } finally {
      setSupBusy(false)
    }
  }

  async function handleSubmit() {
    if (lines.length === 0) {
      setError('กรุณาเพิ่มรายการที่รับซื้ออย่างน้อย 1 รายการ')
      return
    }
    const payloadLines: { stockItemId: string; qty: number; unitCost: number; expiresOn: string | null }[] = []
    for (const l of lines) {
      const itemName = levelById.get(l.stockItemId)?.item.name ?? 'รายการ'
      const qty = parseNum(l.qtyText)
      const unitCost = parseNum(l.unitCostText)
      if (!Number.isFinite(qty) || qty <= 0 || qty > MAX_STOCK_QTY) {
        setError(`กรุณากรอกจำนวนที่รับของ "${itemName}" ให้ถูกต้อง`)
        return
      }
      if (!Number.isFinite(unitCost) || unitCost < 0 || unitCost > MAX_UNIT_COST) {
        setError(`กรุณากรอกราคาของ "${itemName}" ให้ถูกต้อง`)
        return
      }
      payloadLines.push({
        stockItemId: l.stockItemId,
        qty,
        unitCost,
        expiresOn: l.expiresOn.trim() || null,
      })
    }

    setBusy(true)
    setError(null)
    try {
      await recordPurchase({
        supplierId: supplierId || null,
        purchasedOn,
        note: note.trim() || null,
        lines: payloadLines,
      })
      onSaved(`บันทึกรับของเข้าสต็อก ${payloadLines.length} รายการเรียบร้อยแล้ว`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกรับของเข้าสต็อกไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="page">
      <div className="stk-page-head">
        <div className="stk-page-head-left">
          <button type="button" className="btn" disabled={busy} onClick={onBack}>
            <Icon name="left" />
            กลับหน้าสต็อก
          </button>
          <h1>ใบซื้อเข้า / รับของ</h1>
        </div>
      </div>

      {error && (
        <p className="error" role="alert" style={{ marginBottom: 12 }}>
          <Icon name="alert" />
          {error}
        </p>
      )}

      {/* Header panel */}
      <div className="panel">
        <div className="stk-po-head-grid">
          <div className="field">
            <label htmlFor="po-supplier">ร้านค้า / ผู้ส่งของ</label>
            <div className="stk-supplier-row">
              <div className="input" style={{ flex: 1 }}>
                <select
                  id="po-supplier"
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  disabled={busy}
                >
                  <option value="">— ไม่ระบุร้านค้า —</option>
                  {snap.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.phone ? ` (${s.phone})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              {isOwner && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    setSupError(null)
                    setShowAddSupplier(true)
                  }}
                >
                  <Icon name="plus" />
                  เพิ่มร้านค้า
                </button>
              )}
            </div>
          </div>

          <div className="field">
            <label htmlFor="po-date">วันที่รับของ</label>
            <div className="input">
              <Icon name="calendar" />
              <input
                id="po-date"
                type="date"
                value={purchasedOn}
                onChange={(e) => setPurchasedOn(e.target.value)}
                disabled={busy}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="po-note">หมายเหตุ (ไม่บังคับ)</label>
            <div className="input">
              <input
                id="po-note"
                type="text"
                placeholder="เช่น เลขใบเสร็จร้านค้า"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                disabled={busy}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Add item bar */}
      <div className="panel">
        <div className="stk-add-bar">
          <div className="field">
            <label htmlFor="po-barcode">สแกนบาร์โค้ดเพื่อเพิ่มรายการ</label>
            <div className="input">
              <Icon name="barcode" />
              <input
                ref={barcodeInputRef}
                id="po-barcode"
                type="text"
                placeholder="ยิงสแกนบาร์โค้ด หรือพิมพ์รหัสบาร์โค้ด"
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleBarcodeCode(barcodeInput)
                    setBarcodeInput('')
                  }
                }}
                disabled={busy}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="po-select-item">เลือกวัตถุดิบ / สินค้า</label>
            <div className="input">
              <select
                id="po-select-item"
                value={selectedItemId}
                onChange={(e) => setSelectedItemId(e.target.value)}
                disabled={busy}
              >
                <option value="">— เลือกรายการ —</option>
                {snap.levels.map((l) => (
                  <option key={l.stockItemId} value={l.stockItemId}>
                    {l.item.name} (คงเหลือ {formatQty(l.qty)} {l.item.unit})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            type="button"
            className="btn"
            disabled={busy || !selectedItemId}
            onClick={() => {
              if (!selectedItemId) return
              addItemToDraft(selectedItemId, false)
              setSelectedItemId('')
              focusBarcode()
            }}
          >
            <Icon name="plus" />
            เพิ่มรายการ
          </button>
        </div>
      </div>

      {/* Draft lines */}
      {lines.length === 0 ? (
        <div className="stk-empty">
          <div className="stk-empty-ico">
            <Icon name="box" size={32} />
          </div>
          <h2>ยังไม่มีรายการรับซื้อ</h2>
          <p className="muted">ยิงสแกนบาร์โค้ด หรือเลือกวัตถุดิบ/สินค้าด้านบนเพื่อเพิ่มรายการ</p>
        </div>
      ) : (
        <div className="stk-po-lines">
          {lines.map((line, index) => {
            const pv = linePreviews.previews[index]!
            const item = pv.level?.item
            if (!item) return null
            const isFresh = Boolean(item.track_expiry)
            return (
              <div key={line.key} className="stk-po-line">
                <div className="stk-po-line-head">
                  <div>
                    <div className="stk-name">{item.name}</div>
                    <div className="muted">
                      คงเหลือปัจจุบัน <strong className="num">{formatQty(pv.level?.qty ?? 0)} {item.unit}</strong>
                      {' · '}ต้นทุนเฉลี่ยเดิม <strong className="num">{formatCost(pv.prevAvg)} บาท/{item.unit}</strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger-outline"
                    disabled={busy}
                    onClick={() => removeLine(line.key)}
                  >
                    <Icon name="trash" />
                    ลบ
                  </button>
                </div>

                <div className="stk-po-line-fields">
                  <div className="field">
                    <label htmlFor={`qty-${line.key}`}>จำนวนที่รับ</label>
                    <div className="input">
                      <input
                        id={`qty-${line.key}`}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        value={line.qtyText}
                        onChange={(e) => updateQty(line.key, e.target.value)}
                        onKeyDown={handleLineInputKeyDown}
                        disabled={busy}
                      />
                      <span className="unit-tag">{item.unit}</span>
                    </div>
                  </div>

                  <div className="field">
                    <label htmlFor={`total-${line.key}`}>ราคารวม (บาท)</label>
                    <div className="input">
                      <input
                        id={`total-${line.key}`}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        placeholder="0.00"
                        value={line.totalText}
                        onChange={(e) => updateTotal(line.key, e.target.value)}
                        onKeyDown={handleLineInputKeyDown}
                        disabled={busy}
                      />
                      <span className="unit-tag">บาท</span>
                    </div>
                  </div>

                  <div className="field">
                    <label htmlFor={`unit-${line.key}`}>ราคาต่อหน่วย</label>
                    <div className="input">
                      <input
                        id={`unit-${line.key}`}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        placeholder="0.00"
                        value={line.unitCostText}
                        onChange={(e) => updateUnitCost(line.key, e.target.value)}
                        onKeyDown={handleLineInputKeyDown}
                        disabled={busy}
                      />
                      <span className="unit-tag">บาท/{item.unit}</span>
                    </div>
                  </div>
                </div>

                <div className={isFresh ? 'stk-expiry-highlight' : 'field'}>
                  <label htmlFor={`exp-${line.key}`} className="stk-exp-label">
                    <Icon name="calendar" size={20} />
                    <span>วันหมดอายุ (ถ้ามี)</span>
                    {isFresh && <span className="badge badge-gold">ของสด · แนะนำระบุวันหมดอายุ</span>}
                  </label>
                  <div className="input">
                    <input
                      id={`exp-${line.key}`}
                      type="date"
                      value={line.expiresOn}
                      onChange={(e) => updateExpiry(line.key, e.target.value)}
                      disabled={busy}
                    />
                  </div>
                </div>

                <div className="stk-avg-preview">
                  <span className="num">
                    ราคาซื้อครั้งนี้:{' '}
                    {pv.valid ? `${formatCost(pv.unitCost)} บาท/${item.unit}` : '—'}
                  </span>
                  <span className="num">
                    ต้นทุนเฉลี่ยเดิม {formatCost(pv.prevAvg)} → ใหม่{' '}
                    <strong>{pv.valid ? formatCost(pv.nextAvg) : '—'}</strong> บาท/{item.unit}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Sticky summary footer */}
      <div className="stk-sticky-footer">
        <div>
          <div className="muted" style={{ fontWeight: 700 }}>
            รวม {lines.length} รายการ
          </div>
          <div className="stk-grand-total num">฿{formatBaht(linePreviews.grandTotalSatang)}</div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || lines.length === 0}
          onClick={() => void handleSubmit()}
        >
          <Icon name="check" />
          {busy ? 'กำลังบันทึก…' : 'บันทึกรับของเข้าสต็อก'}
        </button>
      </div>

      {/* Inline owner-only modal: + เพิ่มร้านค้า */}
      {showAddSupplier && (
        <div
          className="overlay"
          onClick={(e) => e.target === e.currentTarget && !supBusy && setShowAddSupplier(false)}
        >
          <div className="dialog" role="dialog" aria-modal="true" aria-label="เพิ่มร้านค้า / ผู้ส่งของ">
            <h2>เพิ่มร้านค้า / ผู้ส่งของ</h2>
            {supError && (
              <p className="error" role="alert">
                <Icon name="alert" />
                {supError}
              </p>
            )}
            <div className="field">
              <label htmlFor="new-sup-name">ชื่อร้านค้า / ผู้ส่งของ</label>
              <div className="input">
                <input
                  id="new-sup-name"
                  type="text"
                  placeholder="เช่น แม็คโคร สาขาเพชรบุรี"
                  value={newSupName}
                  onChange={(e) => setNewSupName(e.target.value)}
                  disabled={supBusy}
                  autoFocus
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="new-sup-phone">เบอร์โทร (ไม่บังคับ)</label>
              <div className="input">
                <input
                  id="new-sup-phone"
                  type="tel"
                  placeholder="เช่น 081-234-5678"
                  value={newSupPhone}
                  onChange={(e) => setNewSupPhone(e.target.value)}
                  disabled={supBusy}
                />
              </div>
            </div>
            <div className="dialog-foot">
              <button
                type="button"
                className="btn"
                disabled={supBusy}
                onClick={() => setShowAddSupplier(false)}
              >
                ยกเลิก
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={supBusy}
                onClick={() => void handleAddSupplier()}
              >
                <Icon name="save" />
                {supBusy ? 'กำลังบันทึก…' : 'บันทึกร้านค้า'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <span className="toast-text">
            <Icon name="check" />
            {toast}
          </span>
        </div>
      )}
    </section>
  )
}
