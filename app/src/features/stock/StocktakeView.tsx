// Step 6 Closing Stocktake view (นับสต็อกปิดร้าน).
import { useMemo, useState } from 'react'
import { Icon } from '../../components/Icon'
import { recordStocktake } from '../../core'
import { localTodayIso, MAX_STOCK_QTY } from '../../lib/stockOps'
import { formatQty, type StockSnapshot } from './stockFormat'

interface Props {
  snap: StockSnapshot
  onBack: () => void
  onSaved: (notice: string) => void
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000

export function StocktakeView({ snap, onBack, onSaved }: Props) {
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [showConfirm, setShowConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const rows = useMemo(() => {
    return snap.levels.map((level) => {
      const raw = counts[level.stockItemId] ?? ''
      const trimmed = raw.trim()
      const parsed = trimmed === '' ? Number.NaN : Number(trimmed.replace(/,/g, ''))
      const hasCount = trimmed !== '' && Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_STOCK_QTY
      const invalid = trimmed !== '' && !hasCount
      const countedQty = hasCount ? round3(parsed) : null
      const diff = countedQty !== null ? round3(countedQty - level.qty) : null
      return { level, raw, hasCount, invalid, countedQty, diff }
    })
  }, [snap.levels, counts])

  const countedRows = rows.filter((r) => r.hasCount)
  const diffRows = countedRows.filter((r) => r.diff !== null && r.diff !== 0)
  const hasInvalid = rows.some((r) => r.invalid)

  function setExact(stockItemId: string, systemQty: number) {
    setCounts((prev) => ({
      ...prev,
      [stockItemId]: String(Math.max(0, round3(systemQty))),
    }))
    setError(null)
  }

  function handleOpenConfirm() {
    if (hasInvalid) {
      setError('กรุณาตรวจตัวเลขยอดนับจริง (ต้องตั้งแต่ 0 ถึง 999,999)')
      return
    }
    if (countedRows.length === 0) {
      setError('กรุณากรอกยอดนับจริงอย่างน้อย 1 รายการ')
      return
    }
    setError(null)
    setShowConfirm(true)
  }

  async function handleConfirmSubmit() {
    setBusy(true)
    setError(null)
    try {
      await recordStocktake({
        takenOn: localTodayIso(),
        lines: countedRows.map((r) => ({
          stockItemId: r.level.stockItemId,
          countedQty: r.countedQty!,
          systemQty: r.level.qty,
        })),
      })
      setShowConfirm(false)
      onSaved(
        diffRows.length > 0
          ? `บันทึกผลนับสต็อกแล้ว (นับ ${countedRows.length} รายการ · ปรับยอด ${diffRows.length} รายการ)`
          : `บันทึกผลนับสต็อก ${countedRows.length} รายการเรียบร้อยแล้ว (ตรงกับระบบทั้งหมด)`,
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกผลนับสต็อกไม่สำเร็จ')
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
          <h1>นับสต็อกปิดร้าน</h1>
        </div>
      </div>

      {error && (
        <p className="error" role="alert" style={{ marginBottom: 12 }}>
          <Icon name="alert" />
          {error}
        </p>
      )}

      {/* Summary progress strip */}
      <div className="stk-summary-strip num">
        <span>
          นับแล้ว <strong>{countedRows.length}/{rows.length}</strong> รายการ · ต่างกัน{' '}
          <strong>{diffRows.length}</strong> รายการ
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="stk-empty">
          <div className="stk-empty-ico">
            <Icon name="box" size={32} />
          </div>
          <h2>ยังไม่มีรายการสต็อกในระบบ</h2>
          <p className="muted">เพิ่มวัตถุดิบหรือสินค้าในหน้าจัดการเมนูก่อนเริ่มนับสต็อก</p>
        </div>
      ) : (
        <div className="stk-st-list">
          {rows.map(({ level, raw, hasCount, invalid, diff }) => {
            const isRetail = snap.retailStockIds.has(level.stockItemId)
            const hasDiff = diff !== null && diff !== 0
            return (
              <div key={level.stockItemId} className={hasDiff ? 'stk-st-row has-diff' : 'stk-st-row'}>
                <div className="stk-st-info">
                  <div className="stk-title-row">
                    <span className="stk-name">{level.item.name}</span>
                    <span className={isRetail ? 'badge badge-brand' : 'badge'}>
                      {isRetail ? 'สินค้าพร้อมขาย' : 'วัตถุดิบ'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-soft"
                    style={{ marginTop: 8 }}
                    disabled={busy}
                    onClick={() => setExact(level.stockItemId, level.qty)}
                  >
                    <Icon name="check" />
                    ตรงกับระบบ
                  </button>
                </div>

                <div>
                  <div className="muted" style={{ fontWeight: 600 }}>
                    ยอดในระบบ
                  </div>
                  <div className="stk-st-sys num">
                    {formatQty(level.qty)} <span className="stk-unit">{level.item.unit}</span>
                  </div>
                </div>

                <div className="field">
                  <label htmlFor={`st-${level.stockItemId}`}>ยอดนับจริง</label>
                  <div className="input">
                    <input
                      id={`st-${level.stockItemId}`}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      placeholder="กรอกยอดนับ"
                      value={raw}
                      onChange={(e) => {
                        setCounts((prev) => ({ ...prev, [level.stockItemId]: e.target.value }))
                        setError(null)
                      }}
                      disabled={busy}
                      style={{ fontSize: 22, fontWeight: 700 }}
                    />
                    <span className="unit-tag">{level.item.unit}</span>
                  </div>
                </div>

                <div className="stk-st-diff">
                  {invalid ? (
                    <span className="badge badge-bad">ตัวเลขไม่ถูกต้อง</span>
                  ) : !hasCount ? (
                    <span className="badge">ยังไม่นับ</span>
                  ) : diff === 0 ? (
                    <span className="badge badge-brand">ตรงกัน</span>
                  ) : diff! > 0 ? (
                    <span className="badge badge-ok num">
                      +{formatQty(diff!)} {level.item.unit}
                    </span>
                  ) : (
                    <span className="badge badge-bad num">
                      {formatQty(diff!)} {level.item.unit}
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Footer confirm bar */}
      <div className="stk-sticky-footer">
        <div className="num" style={{ fontWeight: 700 }}>
          นับแล้ว {countedRows.length} รายการ
          {diffRows.length > 0 ? ` · ต้องปรับยอด ${diffRows.length} รายการ` : ''}
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || countedRows.length === 0 || hasInvalid}
          onClick={handleOpenConfirm}
        >
          <Icon name="check-double" />
          {countedRows.length > 0 && diffRows.length === 0
            ? 'บันทึกผลนับสต็อก (ตรงกันทั้งหมด)'
            : 'ยืนยันปรับยอดสต็อก'}
        </button>
      </div>

      {/* Confirmation dialog */}
      {showConfirm && (
        <div
          className="overlay"
          onClick={(e) => e.target === e.currentTarget && !busy && setShowConfirm(false)}
        >
          <div className="dialog" role="dialog" aria-modal="true" aria-label="ยืนยันผลนับสต็อก">
            <h2>ยืนยันผลนับสต็อกปิดร้าน</h2>
            {diffRows.length === 0 ? (
              <p>
                นับครบ <strong className="num">{countedRows.length}</strong> รายการ ยอดตรงกับระบบทั้งหมด
                ต้องการบันทึกผลนับสต็อกใช่ไหม?
              </p>
            ) : (
              <>
                <p>
                  พบส่วนต่าง <strong className="num">{diffRows.length}</strong> รายการจากที่นับทั้งหมด{' '}
                  <strong className="num">{countedRows.length}</strong> รายการ:
                </p>
                <div className="stk-confirm-list">
                  {diffRows.map((r) => (
                    <div key={r.level.stockItemId} className="stk-confirm-row">
                      <span>{r.level.item.name}</span>
                      <span className="num">
                        {formatQty(r.level.qty)} → <strong>{formatQty(r.countedQty!)}</strong> {r.level.item.unit}{' '}
                        <span className={r.diff! > 0 ? 'stk-pos' : 'ink-danger'}>
                          ({r.diff! > 0 ? `+${formatQty(r.diff!)}` : formatQty(r.diff!)})
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
            <div className="dialog-foot">
              <button type="button" className="btn" disabled={busy} onClick={() => setShowConfirm(false)}>
                กลับไปตรวจอีกครั้ง
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void handleConfirmSubmit()}
              >
                <Icon name="check" />
                {busy ? 'กำลังบันทึก…' : 'ยืนยันบันทึกการปรับยอด'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
