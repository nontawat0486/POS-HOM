// Step 6 Waste & Manual Stock Adjustment view (บันทึกของเสีย / ปรับยอด).
import { useMemo, useState } from 'react'
import { Icon } from '../../components/Icon'
import { recordWasteOrAdjust } from '../../core'
import { MAX_STOCK_QTY } from '../../lib/stockOps'
import { formatQty, type StockSnapshot } from './stockFormat'

interface Props {
  snap: StockSnapshot
  initialItemId?: string
  initialReason?: string
  onBack: () => void
  onSaved: (notice: string) => void
}

const REASON_CHIPS = ['หมดอายุ', 'ทำหก/แตก', 'เสียคุณภาพ', 'นับผิดพลาด'] as const

const round3 = (n: number): number => Math.round(n * 1000) / 1000

export function WasteAdjustView({ snap, initialItemId, initialReason, onBack, onSaved }: Props) {
  const [mode, setMode] = useState<'waste' | 'adjust'>('waste')
  const [direction, setDirection] = useState<'minus' | 'plus'>('minus')
  const [stockItemId, setStockItemId] = useState(
    () => initialItemId || snap.levels[0]?.stockItemId || '',
  )
  const [qtyText, setQtyText] = useState('')
  const [reasonChip, setReasonChip] = useState<string>(initialReason ?? '')
  const [note, setNote] = useState('')
  const [showConfirm, setShowConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selectedLevel = useMemo(
    () => snap.levels.find((l) => l.stockItemId === stockItemId) ?? null,
    [snap.levels, stockItemId],
  )

  const parsedQty = useMemo(() => {
    const clean = qtyText.replace(/,/g, '').trim()
    if (!clean) return Number.NaN
    const n = Number(clean)
    return Number.isFinite(n) ? round3(n) : Number.NaN
  }, [qtyText])

  const isReducing = mode === 'waste' || direction === 'minus'
  const signedDelta = Number.isFinite(parsedQty) && parsedQty > 0 ? (isReducing ? -parsedQty : parsedQty) : null
  const currentQty = selectedLevel?.qty ?? 0
  const afterQty = signedDelta !== null ? round3(currentQty + signedDelta) : currentQty
  const willBeNegative = Boolean(selectedLevel && isReducing && signedDelta !== null && afterQty < 0)

  const fullReason = note.trim() ? `${reasonChip}: ${note.trim()}` : reasonChip

  function handleOpenConfirm() {
    if (!selectedLevel) {
      setError('กรุณาเลือกรายการวัตถุดิบหรือสินค้า')
      return
    }
    if (!Number.isFinite(parsedQty) || parsedQty <= 0 || parsedQty > MAX_STOCK_QTY) {
      setError('กรุณากรอกจำนวนที่มากกว่า 0 และไม่เกิน 999,999')
      return
    }
    if (!reasonChip) {
      setError('กรุณาเลือกเหตุผลอย่างน้อย 1 ข้อ')
      return
    }
    setError(null)
    setShowConfirm(true)
  }

  async function handleConfirmSubmit() {
    if (!selectedLevel || signedDelta === null) return
    setBusy(true)
    setError(null)
    try {
      await recordWasteOrAdjust({
        type: mode,
        stockItemId: selectedLevel.stockItemId,
        qty: mode === 'waste' ? parsedQty : signedDelta,
        reason: fullReason,
      })
      setShowConfirm(false)
      const actionLabel = mode === 'waste' ? 'บันทึกของเสีย' : 'ปรับยอดสต็อก'
      onSaved(
        `${actionLabel} "${selectedLevel.item.name}" (${signedDelta > 0 ? `+${formatQty(signedDelta)}` : formatQty(signedDelta)} ${selectedLevel.item.unit}) เรียบร้อยแล้ว`,
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกรายการไม่สำเร็จ')
      setShowConfirm(false)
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
          <h1>บันทึกของเสีย / ปรับยอด</h1>
        </div>
      </div>

      {error && (
        <p className="error" role="alert" style={{ marginBottom: 12 }}>
          <Icon name="alert" />
          {error}
        </p>
      )}

      <div className="panel">
        {/* 2-way mode toggle */}
        <div className="stk-mode-toggle" role="tablist" aria-label="เลือกประเภทการบันทึก">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'waste'}
            className={mode === 'waste' ? 'stk-mode-btn on-waste' : 'stk-mode-btn'}
            disabled={busy}
            onClick={() => {
              setMode('waste')
              setError(null)
            }}
          >
            <Icon name="trash" />
            ของเสีย
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'adjust'}
            className={mode === 'adjust' ? 'stk-mode-btn on-adjust' : 'stk-mode-btn'}
            disabled={busy}
            onClick={() => {
              setMode('adjust')
              setError(null)
            }}
          >
            <Icon name="sliders" />
            ปรับยอดสต็อก
          </button>
        </div>

        {/* Item selector + live balance preview */}
        <div className="stk-waste-grid">
          <div className="field">
            <label htmlFor="waste-item">เลือกรายการวัตถุดิบ / สินค้า</label>
            <div className="input">
              <select
                id="waste-item"
                value={stockItemId}
                onChange={(e) => {
                  setStockItemId(e.target.value)
                  setError(null)
                }}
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

          <div className="stk-balance-preview">
            <div className="stk-bp-col">
              <span className="muted" style={{ fontWeight: 600 }}>
                คงเหลือปัจจุบัน
              </span>
              <span className="stk-bp-val num">
                {selectedLevel ? `${formatQty(currentQty)} ${selectedLevel.item.unit}` : '—'}
              </span>
            </div>
            <div className="stk-bp-col" style={{ textAlign: 'right' }}>
              <span className="muted" style={{ fontWeight: 600 }}>
                ยอดคงเหลือหลังบันทึก
              </span>
              <span
                className={
                  willBeNegative
                    ? 'stk-bp-val stk-ink-warn num'
                    : signedDelta !== null
                      ? 'stk-bp-val ink-brand num'
                      : 'stk-bp-val num'
                }
              >
                {selectedLevel ? `${formatQty(afterQty)} ${selectedLevel.item.unit}` : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Direction toggle (adjust mode only) */}
        {mode === 'adjust' && (
          <div className="stk-dir-row">
            <button
              type="button"
              className={direction === 'minus' ? 'opt on' : 'opt'}
              disabled={busy}
              onClick={() => {
                setDirection('minus')
                setError(null)
              }}
            >
              <Icon name="minus" />
              ลดยอด (-)
            </button>
            <button
              type="button"
              className={direction === 'plus' ? 'opt on' : 'opt'}
              disabled={busy}
              onClick={() => {
                setDirection('plus')
                setError(null)
              }}
            >
              <Icon name="plus" />
              เพิ่มยอด (+)
            </button>
          </div>
        )}

        {/* Quantity input */}
        <div className="field" style={{ marginBottom: 16 }}>
          <label htmlFor="waste-qty">
            {mode === 'waste' ? 'จำนวนของเสีย' : direction === 'minus' ? 'จำนวนที่ลด' : 'จำนวนที่เพิ่ม'}
          </label>
          <div className="input">
            <input
              id="waste-qty"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              placeholder="กรอกจำนวน"
              value={qtyText}
              onChange={(e) => {
                setQtyText(e.target.value)
                setError(null)
              }}
              disabled={busy}
              style={{ fontSize: 24, fontWeight: 700 }}
            />
            <span className="unit-tag">{selectedLevel?.item.unit ?? 'หน่วย'}</span>
          </div>
          {willBeNegative && selectedLevel && (
            <div className="stk-warn-note" role="status">
              <Icon name="alert" />
              <span>
                {mode === 'waste'
                  ? 'ยอดคงเหลือในระบบจะติดลบ (อาจยังไม่ได้ลงใบซื้อเข้า) — ยังบันทึกของเสียตามจริงได้'
                  : 'ยอดคงเหลือในระบบจะติดลบ — ยังบันทึกปรับยอดได้'}
              </span>
            </div>
          )}
        </div>

        {/* Reason chips */}
        <div className="field" style={{ marginBottom: 16 }}>
          <span>เหตุผล (เลือก 1 ข้อ)</span>
          <div className="stk-reason-grid">
            {REASON_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                className={reasonChip === chip ? 'stk-reason-chip on' : 'stk-reason-chip'}
                disabled={busy}
                onClick={() => {
                  setReasonChip(chip)
                  setError(null)
                }}
              >
                {chip}
              </button>
            ))}
          </div>
        </div>

        {/* Optional note */}
        <div className="field" style={{ marginBottom: 20 }}>
          <label htmlFor="waste-note">หมายเหตุเพิ่มเติม (ไม่บังคับ)</label>
          <div className="input">
            <input
              id="waste-note"
              type="text"
              placeholder="เช่น นมหมดอายุ 1 กล่อง หรือแก้วแตกตอนเตรียม"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={busy}
            />
          </div>
        </div>

        <button
          type="button"
          className={mode === 'waste' ? 'btn btn-danger' : 'btn btn-primary'}
          style={{ width: '100%' }}
          disabled={busy || !selectedLevel}
          onClick={handleOpenConfirm}
        >
          <Icon name="check" />
          ยืนยันบันทึก
        </button>
      </div>

      {/* Confirmation dialog */}
      {showConfirm && selectedLevel && signedDelta !== null && (
        <div
          className="overlay"
          onClick={(e) => e.target === e.currentTarget && !busy && setShowConfirm(false)}
        >
          <div className="dialog" role="dialog" aria-modal="true" aria-label="ยืนยันการบันทึกสต็อก">
            <h2 className={mode === 'waste' ? 'ink-danger' : undefined}>
              {mode === 'waste' ? 'ยืนยันบันทึกของเสีย' : 'ยืนยันปรับยอดสต็อก'}
            </h2>
            <div className="stk-confirm-list">
              <div className="stk-confirm-row">
                <span>รายการ</span>
                <strong>{selectedLevel.item.name}</strong>
              </div>
              <div className="stk-confirm-row">
                <span>จำนวน</span>
                <strong className={signedDelta < 0 ? 'ink-danger num' : 'stk-pos num'}>
                  {signedDelta > 0 ? `+${formatQty(signedDelta)}` : formatQty(signedDelta)}{' '}
                  {selectedLevel.item.unit}
                </strong>
              </div>
              <div className="stk-confirm-row">
                <span>ยอดคงเหลือใหม่</span>
                <strong className="num">
                  {formatQty(currentQty)} → {formatQty(afterQty)} {selectedLevel.item.unit}
                </strong>
              </div>
              <div className="stk-confirm-row">
                <span>เหตุผล</span>
                <strong>{fullReason}</strong>
              </div>
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn" disabled={busy} onClick={() => setShowConfirm(false)}>
                ยกเลิก
              </button>
              <button
                type="button"
                className={mode === 'waste' ? 'btn btn-danger' : 'btn btn-primary'}
                disabled={busy}
                onClick={() => void handleConfirmSubmit()}
              >
                <Icon name="check" />
                {busy ? 'กำลังบันทึก…' : 'ยืนยันบันทึก'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
