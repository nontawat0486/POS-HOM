import { useState } from 'react'
import { Icon } from '../../components/Icon'
import type { DeviceInfo, LocalUser } from '../../db/schema'
import { calcCashVarianceSatang, calcShiftSummary } from '../../lib/orderCommands'
import { bahtFull, bahtShort, parsePriceSatang } from '../menu/menu'
import {
  closeCashShift,
  formatTimeHHMM,
  openCashShift,
  type OrdersSnapshot,
} from './ordersData'

interface Props {
  user: LocalUser
  device: DeviceInfo
  snap: OrdersSnapshot
  onBack: () => void
}

export function ShiftCloseScreen({ user, device, snap, onBack }: Props) {
  const shift = snap.openShift
  const [openingText, setOpeningText] = useState('2000')
  const [countedText, setCountedText] = useState('')
  const [note, setNote] = useState('')
  const [showConfirm, setShowConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [closedDone, setClosedDone] = useState(false)

  if (!shift) {
    const openingSatang = parsePriceSatang(openingText || '0', false)
    return (
      <section className="page">
        <div className="toolbar">
          <button type="button" className="btn" onClick={onBack}>
            <Icon name="left" />
            กลับหน้าโต๊ะ
          </button>
          <h1>เปิดกะการทำงาน</h1>
        </div>

        <div className="panel form">
          {closedDone && (
            <div className="notice">
              <Icon name="check" />
              <span>ปิดกะเรียบร้อยแล้ว หากต้องการเริ่มขายรอบใหม่สามารถเปิดกะใหม่ได้ทันที</span>
            </div>
          )}
          <div className="pills">
            {['1000', '2000', '3000'].map((v) => (
              <button
                key={v}
                type="button"
                className={openingText === v ? 'pill on' : 'pill'}
                onClick={() => setOpeningText(v)}
              >
                {bahtShort(Number(v) * 100)}
              </button>
            ))}
          </div>
          <label className="field">
            <span>เงินทอนตั้งต้นในลิ้นชัก (บาท)</span>
            <div className="input">
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                className="num"
                value={openingText}
                onChange={(e) => setOpeningText(e.target.value)}
              />
              <span className="unit-tag">บาท</span>
            </div>
          </label>
          {error && (
            <p className="error" role="alert">
              <Icon name="alert" />
              {error}
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !snap.store || openingSatang === null}
            onClick={() => {
              if (!snap.store || openingSatang === null) return
              setBusy(true)
              setError(null)
              void openCashShift(snap.store.id, openingSatang, user.user_id)
                .then(() => {
                  setClosedDone(false)
                })
                .catch((e: unknown) => {
                  setError(e instanceof Error ? e.message : 'เปิดกะไม่สำเร็จ')
                })
                .finally(() => setBusy(false))
            }}
          >
            <Icon name="cash" />
            เปิดกะการทำงาน
          </button>
        </div>
      </section>
    )
  }

  const summary = calcShiftSummary(shift, snap.orders, snap.payments)
  const openedByName = (shift.opened_by ? snap.userNames.get(shift.opened_by) : null) ?? user.display_name
  const parsedCounted = parsePriceSatang(countedText, false)
  const countedSatang = parsedCounted ?? summary.expectedCashSatang
  const hasTypedCounted = countedText.trim() !== ''
  const varianceSatang = hasTypedCounted && parsedCounted !== null
    ? calcCashVarianceSatang(summary.expectedCashSatang, parsedCounted)
    : null

  async function confirmClose() {
    if (!shift || parsedCounted === null) return
    setBusy(true)
    setError(null)
    try {
      await closeCashShift({
        shift,
        countedCashSatang: parsedCounted,
        summary,
        note,
        actorId: user.user_id,
      })
      setShowConfirm(false)
      setClosedDone(true)
      setCountedText('')
      setNote('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ปิดกะไม่สำเร็จ ลองอีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="page-wide">
      <div className="toolbar">
        <div className="row" style={{ alignItems: 'center' }}>
          <button type="button" className="btn" onClick={onBack}>
            <Icon name="left" />
            กลับหน้าโต๊ะ
          </button>
          <div>
            <h1 style={{ fontSize: 26, margin: 0 }}>ปิดกะการทำงาน</h1>
            <div className="muted">
              เปิดกะเมื่อ {formatTimeHHMM(shift.opened_at)} · โดย {openedByName} · เครื่อง {device.code}
            </div>
          </div>
        </div>
        <span className="badge badge-brand">เฉพาะแคชเชียร์ / เจ้าของ</span>
      </div>

      {snap.pendingOutboxCount > 0 && (
        <div className="warnbox" style={{ marginBottom: 14 }}>
          <Icon name="upload" />
          <span>
            ยังมี {snap.pendingOutboxCount} รายการรอส่งขึ้นระบบ (ออฟไลน์) — ยอดที่แสดงรวมรายการบนเครื่องนี้แล้ว
          </span>
        </div>
      )}

      {error && (
        <p className="error" role="alert" style={{ marginBottom: 12 }}>
          <Icon name="alert" />
          {error}
        </p>
      )}

      <div className="two-col-screen" style={{ gridTemplateColumns: '1fr 1fr' }}>
        {/* Left: System Summary */}
        <div className="dialog-stack" style={{ marginTop: 0 }}>
          <div className="panel" style={{ margin: 0 }}>
            <h2 style={{ marginTop: 0, marginBottom: 10 }}>สรุปเงินสดในลิ้นชัก</h2>
            <div className="sum-row">
              <span>เงินทอนตั้งต้น (เปิดกะ)</span>
              <strong className="num">{bahtFull(summary.openingCashSatang)}</strong>
            </div>
            <div className="sum-row">
              <span>ยอดรับเงินสด ({summary.cashSalesCount} บิล)</span>
              <strong className="num ink-ok">+{bahtFull(summary.cashSalesSatang)}</strong>
            </div>
            <div className="sum-row">
              <span>คืนเงินสดจากการ Void ({summary.cashRefundCount} บิล)</span>
              <strong className="num ink-danger">{bahtFull(summary.cashRefundSatang)}</strong>
            </div>
            <div className="sum-row" style={{ paddingTop: 14 }}>
              <strong style={{ fontSize: 21 }}>ยอดเงินสดที่ควรมีในลิ้นชัก</strong>
              <span className="num" style={{ fontSize: 32, fontWeight: 700, color: 'var(--c-primary-dark)' }}>
                {bahtFull(summary.expectedCashSatang)}
              </span>
            </div>
          </div>

          <div className="panel" style={{ margin: 0 }}>
            <h2 style={{ marginTop: 0, marginBottom: 10 }}>สรุป PromptPay และยอดรวม</h2>
            <div className="sum-row">
              <span>ยอดรับ PromptPay ({summary.promptpaySalesCount} บิล)</span>
              <strong className="num">+{bahtFull(summary.promptpaySalesSatang)}</strong>
            </div>
            <div className="sum-row">
              <span>คืนผ่าน PromptPay ({summary.promptpayRefundCount} บิล)</span>
              <strong className="num ink-danger">{bahtFull(summary.promptpayRefundSatang)}</strong>
            </div>
            <div className="sum-row">
              <span>ยอดสุทธิ PromptPay</span>
              <strong className="num">{bahtFull(summary.netPromptPaySatang)}</strong>
            </div>
            <div className="sum-row" style={{ paddingTop: 12 }}>
              <strong>ยอดขายรวมสุทธิทั้งกะ</strong>
              <strong className="num" style={{ fontSize: 26 }}>
                {bahtFull(summary.netTotalSalesSatang)}
              </strong>
            </div>
          </div>
        </div>

        {/* Right: Actual Counted Cash + Difference Highlight */}
        <div className="panel" style={{ margin: 0 }}>
          <h2 style={{ marginTop: 0, marginBottom: 12 }}>นับเงินสดจริงในลิ้นชัก</h2>

          <label className="field">
            <span>เงินสดที่นับได้จริงในลิ้นชัก (บาท)</span>
            <div className="input" style={{ minHeight: 68 }}>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                className="num"
                style={{ fontSize: 32, fontWeight: 700 }}
                value={countedText}
                placeholder={(summary.expectedCashSatang / 100).toFixed(2)}
                onChange={(e) => setCountedText(e.target.value)}
              />
              <span className="unit-tag">บาท</span>
            </div>
          </label>

          <div className="row" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn btn-soft"
              onClick={() =>
                setCountedText(
                  (summary.expectedCashSatang / 100).toFixed(summary.expectedCashSatang % 100 === 0 ? 0 : 2),
                )
              }
            >
              ตรงตามยอด ({bahtShort(summary.expectedCashSatang)})
            </button>
          </div>

          {varianceSatang !== null && (
            <div
              className={
                varianceSatang === 0
                  ? 'diff-card diff-ok'
                  : varianceSatang > 0
                    ? 'diff-card diff-over'
                    : 'diff-card diff-short'
              }
            >
              <span className="row" style={{ alignItems: 'center', gap: 8 }}>
                <Icon name={varianceSatang === 0 ? 'check' : 'alert'} />
                {varianceSatang === 0
                  ? 'เงินสดครบตรงตามยอด'
                  : varianceSatang > 0
                    ? 'เงินสดเกิน'
                    : 'เงินสดขาด'}
              </span>
              <span className="num" style={{ fontSize: 30 }}>
                {varianceSatang > 0 ? `+${bahtFull(varianceSatang)}` : bahtFull(varianceSatang)}
              </span>
            </div>
          )}

          <label className="field" style={{ marginTop: 12, marginBottom: 16 }}>
            <span>หมายเหตุปิดกะ (แนะนำให้กรอกเมื่อเงินเกินหรือขาด)</span>
            <div className="input">
              <input
                type="text"
                value={note}
                placeholder="เช่น ทอนเกินลูกค้า 1 รายการ (ไม่บังคับ)"
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </label>

          <button
            type="button"
            className="btn btn-primary"
            style={{ width: '100%' }}
            disabled={busy || parsedCounted === null}
            onClick={() => setShowConfirm(true)}
          >
            <Icon name="check" />
            ตรวจสอบและปิดกะ
          </button>
        </div>
      </div>

      {showConfirm && parsedCounted !== null && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && !busy && setShowConfirm(false)}>
          <div className="dialog" role="dialog" aria-modal="true" aria-label="ยืนยันปิดกะการทำงาน">
            <h2>ยืนยันปิดกะการทำงาน</h2>
            <div className="sub-box">
              <div className="sum-row">
                <span>ยอดที่ควรมี</span>
                <strong className="num">{bahtFull(summary.expectedCashSatang)}</strong>
              </div>
              <div className="sum-row">
                <span>ยอดที่นับได้จริง</span>
                <strong className="num">{bahtFull(countedSatang)}</strong>
              </div>
              <div className="sum-row">
                <span>ส่วนต่าง</span>
                <strong className="num">
                  {countedSatang - summary.expectedCashSatang === 0
                    ? '฿0.00 (ครบพอดี)'
                    : countedSatang - summary.expectedCashSatang > 0
                      ? `+${bahtFull(countedSatang - summary.expectedCashSatang)} (เกิน)`
                      : `${bahtFull(countedSatang - summary.expectedCashSatang)} (ขาด)`}
                </strong>
              </div>
            </div>
            <div className="warnbox">
              <Icon name="alert" />
              <span>เมื่อยืนยันปิดกะแล้ว จะไม่สามารถแก้ไขยอดของกะนี้ได้</span>
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn" disabled={busy} onClick={() => setShowConfirm(false)}>
                กลับไปตรวจใหม่
              </button>
              <button
                type="button"
                className={countedSatang < summary.expectedCashSatang ? 'btn btn-danger' : 'btn btn-primary'}
                disabled={busy}
                onClick={() => void confirmClose()}
              >
                <Icon name="check" />
                ยืนยันปิดกะ
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
