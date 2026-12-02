import { formatBaht, toSatang } from '../../lib/money'
import { calcOrderTotalsSatang } from '../../lib/orderCommands'
import { isPayment, netPaidSatang } from '../../lib/payments'
import { bahtFull } from '../menu/menu'
import {
  describeLine,
  formatThaiDateTime,
  formatTimeHHMM,
  orderHeading,
  type OrdersSnapshot,
  type Order,
} from './ordersData'

export interface DraftPaymentPreview {
  methodLabel: string
  tenderedSatang?: number
  changeSatang?: number
  amountSatang: number
}

interface Props {
  snap: OrdersSnapshot
  order: Order
  cashierName: string
  draftPayments?: readonly DraftPaymentPreview[]
}

export function ReceiptPreview({ snap, order, cashierName, draftPayments }: Props) {
  const tablesById = new Map(snap.tables.map((t) => [t.id, t]))
  const orderLines = snap.lines.filter((l) => l.order_id === order.id && l.status !== 'voided')
  const totals = calcOrderTotalsSatang(orderLines, order.discount_total)
  const orderPayments = snap.payments.filter((p) => p.order_id === order.id)
  const takes = orderPayments.filter((p) => isPayment(p))
  const refunds = orderPayments.filter((p) => !isPayment(p))

  const isVoided = order.status === 'voided'
  const isCancelled = order.status === 'cancelled'
  const voidCopy = snap.voidedBills.find((v) => v.order_id === order.id)
  const pendingVoidMeta = snap.pendingVoidMetaByOrder.get(order.id)
  const voidReason = voidCopy?.reason ?? pendingVoidMeta?.reason ?? ''
  const voidActorId = voidCopy?.voided_by ?? pendingVoidMeta?.actorId ?? null
  const voidActorName = voidActorId ? (snap.userNames.get(voidActorId) ?? 'พนักงาน') : null
  const voidAt = voidCopy?.voided_at ?? pendingVoidMeta?.createdAt ?? order.updated_at

  const netPaid = orderPayments.length > 0 ? netPaidSatang(orderPayments) : totals.netTotalSatang

  return (
    <div className="receipt" aria-label="ตัวอย่างใบเสร็จ 80mm">
      {isVoided && (
        <div className="void-stamp" aria-label="ตราประทับ VOID">
          <div className="void-stamp-big">VOID</div>
          <div className="void-stamp-sub">ยกเลิกบิลแล้ว</div>
        </div>
      )}

      <div className="receipt-head">
        <div style={{ fontFamily: 'var(--font-head)', fontSize: 24, color: 'var(--c-primary-dark)' }}>
          {snap.store?.name ?? 'หอมพริบพรี'}
        </div>
        <div className="muted num">ใบเสร็จรับเงินอย่างย่อ · บิล {order.bill_no}</div>
        <div className="muted" style={{ fontSize: 16 }}>
          {orderHeading(order, tablesById)} · {formatThaiDateTime(order.closed_at ?? order.opened_at)} · แคชเชียร์: {cashierName}
        </div>
      </div>

      {orderLines.length === 0 ? (
        <div className="muted t-center" style={{ padding: '12px 0' }}>
          (ไม่มีรายการ)
        </div>
      ) : (
        orderLines.map((line) => {
          const d = describeLine(line, snap.lineModifiers, snap.menu)
          return (
            <div
              key={line.id}
              className="receipt-row"
              style={
                isVoided || isCancelled ? { textDecoration: 'line-through', color: 'var(--c-muted)' } : undefined
              }
            >
              <span>
                {d.title}
                {d.subtitle ? <span className="muted"> ({d.subtitle})</span> : null}
              </span>
              <span className="num">{formatBaht(d.totalSatang)}</span>
            </div>
          )
        })
      )}

      <div className="receipt-div" />

      <div className="receipt-row">
        <span>ยอดรวม</span>
        <span className="num">{formatBaht(totals.subtotalSatang)}</span>
      </div>

      {totals.discountSatang > 0 && (
        <div className="receipt-row ink-danger">
          <span>ส่วนลด</span>
          <span className="num">-{formatBaht(totals.discountSatang)}</span>
        </div>
      )}

      <div className="receipt-div" />

      {!isVoided && (
        <div className="receipt-total">
          <span>{isCancelled ? 'บิลยกเลิกแล้ว' : 'ยอดสุทธิ'}</span>
          <span className="num">{bahtFull(isCancelled ? 0 : totals.netTotalSatang)}</span>
        </div>
      )}

      {isVoided && (
        <>
          {takes.map((p) => (
            <div key={p.id} className="receipt-row">
              <span>ยอดรับเดิม ({p.method === 'promptpay' ? 'PromptPay' : 'เงินสด'})</span>
              <span className="num">{formatBaht(toSatang(p.amount))}</span>
            </div>
          ))}
          {refunds.map((r) => (
            <div key={r.id} className="receipt-row ink-danger" style={{ fontWeight: 700 }}>
              <span>คืนเงิน ({r.method === 'promptpay' ? 'PromptPay' : 'เงินสด'})</span>
              <span className="num">{formatBaht(toSatang(r.amount))}</span>
            </div>
          ))}
          <div className="receipt-div" />
          <div className="receipt-total">
            <span>ยอดสุทธิหลัง Void</span>
            <span className="num">{bahtFull(netPaid)}</span>
          </div>
          {(voidReason || voidActorName) && (
            <div
              style={{
                background: 'var(--c-danger-bg)',
                color: 'var(--c-danger)',
                padding: '8px 12px',
                borderRadius: 10,
                marginTop: 10,
                fontSize: 17,
                fontWeight: 600,
              }}
            >
              {[
                voidReason ? `เหตุผล: ${voidReason}` : null,
                voidActorName ? `โดย ${voidActorName}` : null,
                voidAt ? `(${formatTimeHHMM(voidAt)})` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          )}
        </>
      )}

      {!isVoided && orderPayments.length > 0 && (
        <div style={{ marginTop: 8 }}>
          {takes.map((p) => {
            const amtSatang = toSatang(p.amount)
            const tenderedSatang = p.tendered !== null && p.tendered !== undefined ? toSatang(p.tendered) : null
            const changeSatang = tenderedSatang !== null ? Math.max(0, tenderedSatang - amtSatang) : 0
            return (
              <div key={p.id} className="receipt-row muted">
                <span>
                  ชำระ: {p.method === 'promptpay' ? 'PromptPay QR' : 'เงินสด'}
                  {tenderedSatang !== null ? ` (รับ ${bahtFull(tenderedSatang)})` : ''}
                  {p.promptpay_ref ? ` · อ้างอิง ${p.promptpay_ref}` : ''}
                </span>
                <span className="num">
                  {tenderedSatang !== null ? `ทอน ${bahtFull(changeSatang)}` : bahtFull(amtSatang)}
                </span>
              </div>
            )
          })}
        </div>
      )}

      {!isVoided && orderPayments.length === 0 && draftPayments && draftPayments.length > 0 && (
        <div style={{ marginTop: 8 }}>
          {draftPayments.map((dp, idx) => (
            <div key={idx} className="receipt-row muted">
              <span>
                ชำระ: {dp.methodLabel}
                {dp.tenderedSatang !== undefined ? ` (รับ ${bahtFull(dp.tenderedSatang)})` : ''}
              </span>
              <span className="num">
                {dp.changeSatang !== undefined && dp.changeSatang >= 0
                  ? `ทอน ${bahtFull(dp.changeSatang)}`
                  : bahtFull(dp.amountSatang)}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="t-center muted" style={{ marginTop: 12, fontSize: 17 }}>
        ขอบคุณที่อุดหนุน {snap.store?.name ?? 'หอมพริบพรี'}
      </div>
    </div>
  )
}
