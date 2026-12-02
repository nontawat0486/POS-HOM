import { useEffect, useState } from 'react'
import { Icon } from '../../components/Icon'
import { voidBill } from '../../core'
import { useOnline } from '../../hooks'
import { toSatang } from '../../lib/money'
import { isPayment } from '../../lib/payments'
import { bahtFull } from '../menu/menu'
import {
  formatTimeHHMM,
  orderHeading,
  orderPaymentLabel,
  type DiningTable,
  type Order,
  type Payment,
} from './ordersData'

const VOID_BILL_REASONS = [
  'คิดเงินผิด',
  'ลูกค้ายกเลิกหลังจ่าย',
  'กดรับเงินซ้ำ',
  'ออกบิลผิดโต๊ะ',
] as const

interface Props {
  order: Order
  payments: readonly Payment[]
  tablesById: ReadonlyMap<string, DiningTable>
  onCancel: () => void
  onVoided: () => void
}

export function VoidBillDialog({ order, payments, tablesById, onCancel, onVoided }: Props) {
  const online = useOnline()
  const [reason, setReason] = useState('')
  const [ppRefundMethod, setPpRefundMethod] = useState<'promptpay' | 'cash'>('promptpay')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const takes = payments.filter((p) => p.order_id === order.id && isPayment(p))
  const hasPromptPay = takes.some((p) => p.method === 'promptpay')
  const hasCash = takes.some((p) => p.method === 'cash')
  const cashWillRefund = hasCash || (hasPromptPay && ppRefundMethod === 'cash')
  const paidTotalSatang = takes.reduce((sum, p) => sum + toSatang(p.amount), 0) || toSatang(order.total ?? 0)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])

  async function submit() {
    const r = reason.trim()
    if (!r) {
      setErr('กรุณาระบุเหตุผลก่อนยืนยันยกเลิกบิล')
      return
    }
    setBusy(true)
    setErr(null)
    try {
      await voidBill(order.id, r, ppRefundMethod)
      onVoided()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'ยกเลิกบิลไม่สำเร็จ ลองอีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="ยืนยันยกเลิกบิลที่จ่ายแล้ว (Void)">
        <h2 className="ink-danger">
          <Icon name="alert" size={28} />
          ยืนยันยกเลิกบิลที่จ่ายแล้ว (Void)
        </h2>

        <div className="sub-box">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <strong>
                บิล {order.bill_no} · {orderHeading(order, tablesById)}
              </strong>
              <div className="muted">
                ชำระเดิม: {orderPaymentLabel(takes)} · ปิดบิล {formatTimeHHMM(order.closed_at ?? order.updated_at)}
              </div>
            </div>
            <strong className="num" style={{ fontSize: 28 }}>
              {bahtFull(paidTotalSatang)}
            </strong>
          </div>
        </div>

        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            เหตุผลที่ยกเลิกบิล <span className="ink-danger">*</span>
          </div>
          <div className="reason-chips">
            {VOID_BILL_REASONS.map((chip) => (
              <button
                key={chip}
                type="button"
                className={reason === chip ? 'reason-chip on' : 'reason-chip'}
                onClick={() => {
                  setReason(chip)
                  setErr(null)
                }}
              >
                {chip}
              </button>
            ))}
          </div>
          <div className="input">
            <input
              type="text"
              value={reason}
              placeholder="พิมพ์เหตุผลที่ยกเลิกบิล (บังคับกรอก)"
              onChange={(e) => {
                setReason(e.target.value)
                setErr(null)
              }}
            />
          </div>
        </div>

        <div>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>คืนเงินให้ลูกค้าทางไหน</div>
          {hasPromptPay ? (
            <div className="choice" style={{ margin: 0 }}>
              <button
                type="button"
                className={ppRefundMethod === 'promptpay' ? 'opt on' : 'opt'}
                style={{ flexDirection: 'column', gap: 2, padding: '8px 12px', minHeight: 64 }}
                onClick={() => setPpRefundMethod('promptpay')}
              >
                <span>คืนผ่าน PromptPay</span>
                <small style={{ fontSize: 16, fontWeight: 400 }}>โอนคืนลูกค้า</small>
              </button>
              <button
                type="button"
                className={ppRefundMethod === 'cash' ? 'opt on' : 'opt'}
                style={{ flexDirection: 'column', gap: 2, padding: '8px 12px', minHeight: 64 }}
                onClick={() => setPpRefundMethod('cash')}
              >
                <span>คืนเงินสด</span>
                <small style={{ fontSize: 16, fontWeight: 400 }}>หักจากลิ้นชักกะนี้</small>
              </button>
            </div>
          ) : (
            <div className="infobox">
              <Icon name="cash" />
              <span className="num">คืนเป็นเงินสด {bahtFull(paidTotalSatang)} (หักจากลิ้นชักกะนี้)</span>
            </div>
          )}
        </div>

        <div className="infobox">
          <Icon name="info" />
          <span>การยกเลิกบิลนี้จะไม่คืนของเข้าสต็อก และระบบจะเก็บประวัติไว้ให้เจ้าของร้านตรวจสอบได้</span>
        </div>

        {!online && cashWillRefund && (
          <div className="warnbox">
            <Icon name="alert" />
            <span>
              ระวัง (เครื่องไม่มีเน็ต): หากหยิบเงินสดคืนลูกค้าไปแล้ว ให้จดยอดไว้แจ้งเจ้าของร้าน เผื่อระบบส่งข้อมูลไม่ผ่านตอนเน็ตกลับมา
            </span>
          </div>
        )}

        {err && (
          <p className="error" role="alert">
            <Icon name="alert" />
            {err}
          </p>
        )}

        <div className="dialog-foot">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            ยกเลิก
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy || !reason.trim()}
            onClick={() => void submit()}
          >
            <Icon name="trash" />
            ยืนยันยกเลิกบิลและคืนเงิน
          </button>
        </div>
      </div>
    </div>
  )
}
