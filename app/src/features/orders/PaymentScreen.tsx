import { useMemo, useState } from 'react'
import { Icon } from '../../components/Icon'
import { db, payBill } from '../../core'
import { normalizeKdsConfig, type LocalUser } from '../../db/schema'
import { toSatang } from '../../lib/money'
import { calcOrderTotalsSatang, type PaymentEntryInput } from '../../lib/orderCommands'
import { calcCashChangeSatang, paymentProvider } from '../../lib/paymentProvider'
import { renderQrSvg } from '../../lib/promptpay'
import { bahtFull, bahtShort, parsePriceSatang } from '../menu/menu'
import { ReceiptPreview, type DraftPaymentPreview } from './ReceiptPreview'
import { VoidBillDialog } from './VoidBillDialog'
import {
  enqueueReceiptPrintJob,
  formatTimeHHMM,
  orderHeading,
  storePromptPayConfig,
  voidRefundStatusText,
  type Order,
  type OrdersSnapshot,
} from './ordersData'

interface Props {
  user: LocalUser
  snap: OrdersSnapshot
  order: Order
  backLabel: string
  onBack: () => void
  onDoneToTables: () => void
}

type PayMode = 'cash' | 'promptpay' | 'split'

export function PaymentScreen({ user, snap, order, backLabel, onBack, onDoneToTables }: Props) {
  const isManager = user.role === 'owner' || user.role === 'cashier'
  const tablesById = new Map(snap.tables.map((t) => [t.id, t]))
  const orderLines = snap.lines.filter((l) => l.order_id === order.id && l.status !== 'voided')
  const orderPayments = snap.payments.filter((p) => p.order_id === order.id)
  const totals = calcOrderTotalsSatang(orderLines, order.discount_total)
  const dueSatang = totals.netTotalSatang

  const [mode, setMode] = useState<PayMode>('cash')
  const [cashText, setCashText] = useState<string>(() => (dueSatang > 0 ? String(dueSatang / 100) : '0'))
  const [splitCashText, setSplitCashText] = useState<string>('0')
  const [splitCashTenderText, setSplitCashTenderText] = useState<string>('0')
  const [ppRef, setPpRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [printedNotice, setPrintedNotice] = useState<string | null>(null)
  const [printWarning, setPrintWarning] = useState<string | null>(null)
  const [showVoidDialog, setShowVoidDialog] = useState(false)

  const cashierName =
    (order.opened_by ? snap.userNames.get(order.opened_by) : null) ?? user.display_name

  const ppCfg = storePromptPayConfig(snap.store)

  // Cash calculations (integer satang)
  const cashTenderedSatang = parsePriceSatang(cashText || '0', false) ?? 0
  const cashChangeSatang = calcCashChangeSatang(dueSatang, cashTenderedSatang)

  // Split calculations (integer satang)
  const splitCashSatang = parsePriceSatang(splitCashText || '0', false) ?? 0
  const splitPpSatang = dueSatang - splitCashSatang
  const splitTenderSatang = parsePriceSatang(splitCashTenderText || '0', false) ?? splitCashSatang
  const splitValid = splitCashSatang > 0 && splitPpSatang > 0 && splitTenderSatang >= splitCashSatang

  const ppAmountSatang = mode === 'split' ? Math.max(0, splitPpSatang) : dueSatang
  const { qrSvg, qrErr } = useMemo(() => {
    if (!ppCfg || ppAmountSatang <= 0) return { qrSvg: null as string | null, qrErr: null as string | null }
    try {
      const charge = paymentProvider.createPromptPayCharge({
        storeName: snap.store?.name ?? 'หอมพริบพรี',
        promptpayId: ppCfg.id,
        promptpayKind: ppCfg.kind,
        amountSatang: ppAmountSatang,
        billNo: order.bill_no,
      })
      return { qrSvg: renderQrSvg(charge.qrPayload, { size: 220 }), qrErr: null }
    } catch (e) {
      return { qrSvg: null, qrErr: e instanceof Error ? e.message : 'สร้าง QR ไม่สำเร็จ' }
    }
  }, [ppCfg?.id, ppCfg?.kind, snap.store?.name, ppAmountSatang, order.bill_no])

  const draftPayments: DraftPaymentPreview[] =
    order.status === 'open'
      ? mode === 'cash'
        ? [
            {
              methodLabel: 'เงินสด',
              tenderedSatang: cashTenderedSatang,
              changeSatang: cashChangeSatang,
              amountSatang: dueSatang,
            },
          ]
        : mode === 'promptpay'
          ? [{ methodLabel: 'PromptPay QR', amountSatang: dueSatang }]
          : [
              {
                methodLabel: 'เงินสด',
                tenderedSatang: splitTenderSatang,
                changeSatang: splitTenderSatang - splitCashSatang,
                amountSatang: splitCashSatang,
              },
              { methodLabel: 'PromptPay QR', amountSatang: Math.max(0, splitPpSatang) },
            ]
      : []

  async function submitPayments(entries: PaymentEntryInput[]) {
    setBusy(true)
    setError(null)
    setPrintedNotice(null)
    setPrintWarning(null)
    try {
      await payBill(order.id, entries)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกการชำระเงินไม่สำเร็จ')
      setBusy(false)
      return
    }
    try {
      if (normalizeKdsConfig(snap.store?.kds_config).receipt.enabled) {
        const [freshOrder, freshPayments] = await Promise.all([
          db.table('orders').get(order.id) as Promise<Order | undefined>,
          db.table('payments').where('order_id').equals(order.id).toArray() as Promise<OrdersSnapshot['payments']>,
        ])
        if (freshOrder) {
          await enqueueReceiptPrintJob({
            store: snap.store,
            order: freshOrder,
            lines: snap.lines,
            lineModifiers: snap.lineModifiers,
            payments: freshPayments,
            tablesById,
            userNames: snap.userNames,
            menu: snap.menu,
          })
          setPrintedNotice('ชำระเงินแล้ว และส่งคำสั่งพิมพ์ใบเสร็จอัตโนมัติแล้ว')
        }
      }
    } catch {
      setPrintWarning('รับชำระเงินเรียบร้อยแล้ว แต่ส่งพิมพ์ใบเสร็จไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  function handleConfirmCash() {
    if (dueSatang === 0) {
      void submitPayments([])
      return
    }
    const conf = paymentProvider.confirmCash(dueSatang, cashTenderedSatang)
    void submitPayments([
      {
        method: 'cash',
        amountSatang: conf.amountSatang,
        tenderedSatang: conf.tenderedSatang,
      },
    ])
  }

  function handleConfirmPromptPay() {
    const conf = paymentProvider.confirmManualPromptPay(dueSatang, ppRef)
    void submitPayments([
      {
        method: 'promptpay',
        amountSatang: conf.amountSatang,
        promptpayRef: conf.promptpayRef,
      },
    ])
  }

  function handleConfirmSplit() {
    if (!splitValid) return
    const cashConf = paymentProvider.confirmCash(splitCashSatang, splitTenderSatang)
    const ppConf = paymentProvider.confirmManualPromptPay(splitPpSatang, ppRef)
    void submitPayments([
      {
        method: 'cash',
        amountSatang: cashConf.amountSatang,
        tenderedSatang: cashConf.tenderedSatang,
      },
      {
        method: 'promptpay',
        amountSatang: ppConf.amountSatang,
        promptpayRef: ppConf.promptpayRef,
      },
    ])
  }

  async function handlePrintReceipt() {
    setBusy(true)
    setError(null)
    setPrintedNotice(null)
    setPrintWarning(null)
    try {
      const voidCopy = snap.voidedBills.find((v) => v.order_id === order.id)
      const pendingMeta = snap.pendingVoidMetaByOrder.get(order.id)
      await enqueueReceiptPrintJob({
        store: snap.store,
        order,
        lines: snap.lines,
        lineModifiers: snap.lineModifiers,
        payments: snap.payments,
        tablesById,
        userNames: snap.userNames,
        menu: snap.menu,
        voidReason: voidCopy?.reason ?? pendingMeta?.reason ?? null,
        voidedBy: voidCopy?.voided_by ?? pendingMeta?.actorId ?? null,
        voidedAt: voidCopy?.voided_at ?? pendingMeta?.createdAt ?? null,
      })
      setPrintedNotice('ส่งคำสั่งพิมพ์ใบเสร็จแล้ว')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ส่งคำสั่งพิมพ์ไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  function addCash(addSatang: number) {
    const next = cashTenderedSatang + addSatang
    setCashText((next / 100).toFixed(next % 100 === 0 ? 0 : 2))
  }

  function setExactCash() {
    setCashText((dueSatang / 100).toFixed(dueSatang % 100 === 0 ? 0 : 2))
  }

  const pendingVoid = order.status === 'voided' && snap.pendingVoidOrderIds.has(order.id)
  const voidCopy = snap.voidedBills.find((v) => v.order_id === order.id)
  const voidWho = voidCopy?.voided_by ? snap.userNames.get(voidCopy.voided_by) : null
  const voidRefundText = order.status === 'voided' ? voidRefundStatusText(orderPayments, pendingVoid) : ''

  return (
    <section className="page-wide">
      <div className="toolbar">
        <div className="row" style={{ alignItems: 'center' }}>
          <button type="button" className="btn" onClick={onBack}>
            <Icon name="left" />
            {backLabel}
          </button>
          <div>
            <h1 style={{ fontSize: 26, margin: 0 }}>
              {order.status === 'open'
                ? `รับชำระเงิน · ${orderHeading(order, tablesById)}`
                : order.status === 'voided'
                  ? 'ยกเลิกบิลที่จ่ายแล้ว (Void)'
                  : `ใบเสร็จ · ${orderHeading(order, tablesById)}`}
            </h1>
            <div className="muted num">
              บิล {order.bill_no} · แคชเชียร์: {cashierName}
            </div>
          </div>
        </div>

        <div style={{ textAlign: 'right' }}>
          {order.status === 'open' ? (
            <>
              <div className="muted" style={{ fontSize: 17 }}>
                ยอดที่ต้องชำระ
              </div>
              <div className="num" style={{ fontSize: 36, fontWeight: 700, color: 'var(--c-primary-dark)' }}>
                {bahtFull(dueSatang)}
              </div>
            </>
          ) : order.status === 'paid' ? (
            <span className="badge badge-ok">ชำระแล้ว</span>
          ) : order.status === 'voided' ? (
            <span className={pendingVoid ? 'badge badge-warn' : 'badge badge-bad'}>
              {pendingVoid ? 'Void แล้ว (รอส่ง)' : 'Void แล้ว'}
            </span>
          ) : (
            <span className="badge">ยกเลิกแล้ว</span>
          )}
        </div>
      </div>

      {error && (
        <p className="error" role="alert" style={{ marginBottom: 12 }}>
          <Icon name="alert" />
          {error}
        </p>
      )}

      <div className="two-col-screen">
        {/* Left: Payment Methods OR Bill Status / Void Actions */}
        <div>
          {order.status === 'open' && isManager && (
            <div className="panel" style={{ marginTop: 0 }}>
              <div className="tabs" style={{ marginTop: 0 }}>
                <button
                  type="button"
                  className={mode === 'cash' ? 'tab on' : 'tab'}
                  style={{ minHeight: 64 }}
                  onClick={() => setMode('cash')}
                >
                  <Icon name="cash" />
                  เงินสด
                </button>
                <button
                  type="button"
                  className={mode === 'promptpay' ? 'tab on' : 'tab'}
                  style={{ minHeight: 64 }}
                  onClick={() => setMode('promptpay')}
                >
                  <Icon name="qr" />
                  PromptPay QR
                </button>
              </div>

              {mode === 'cash' && (
                <div>
                  <label className="field">
                    <span>รับเงินสดมา (บาท)</span>
                    <div className="input" style={{ minHeight: 68 }}>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        className="num"
                        style={{ fontSize: 32, fontWeight: 700 }}
                        value={cashText}
                        onChange={(e) => setCashText(e.target.value)}
                      />
                      <span className="unit-tag">บาท</span>
                    </div>
                  </label>

                  <div className="quick-cash">
                    <button type="button" className="cash-btn exact" onClick={setExactCash}>
                      พอดี {bahtShort(dueSatang)}
                    </button>
                    {[20, 50, 100, 500, 1000].map((v) => (
                      <button key={v} type="button" className="cash-btn" onClick={() => addCash(v * 100)}>
                        +{bahtShort(v * 100)}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, gap: 10 }}>
                    <button
                      type="button"
                      className="btn btn-soft"
                      onClick={() => {
                        setSplitCashText(String(Math.floor(dueSatang / 200)))
                        setSplitCashTenderText(String(Math.floor(dueSatang / 200)))
                        setMode('split')
                      }}
                      disabled={dueSatang < 200}
                    >
                      + แยกวิธีชำระเงิน (เงินสด + PromptPay)
                    </button>
                    <button type="button" className="btn btn-soft" onClick={() => setCashText('0')}>
                      ล้างค่า
                    </button>
                  </div>

                  <div className={cashChangeSatang >= 0 ? 'change-box ok' : 'change-box short'}>
                    <span style={{ fontSize: 22 }}>
                      {cashChangeSatang >= 0 ? 'เงินทอนลูกค้า' : 'ยังขาดอีก'}
                    </span>
                    <span className="num" style={{ fontSize: 36 }}>
                      {bahtFull(Math.abs(cashChangeSatang))}
                    </span>
                  </div>

                  <button
                    type="button"
                    className="btn btn-success"
                    style={{ width: '100%' }}
                    disabled={busy || cashChangeSatang < 0}
                    onClick={handleConfirmCash}
                  >
                    <Icon name="check" />
                    <span className="num">ยืนยันรับเงินสด {bahtFull(dueSatang)}</span>
                  </button>
                </div>
              )}

              {mode === 'promptpay' && (
                <div>
                  {!ppCfg ? (
                    <div className="warnbox" style={{ marginBottom: 14 }}>
                      <Icon name="alert" />
                      <span>ยังไม่ได้ตั้งค่าหมายเลขพร้อมเพย์ของร้าน เจ้าของร้านสามารถเพิ่มได้ในตั้งค่าร้าน</span>
                    </div>
                  ) : qrErr ? (
                    <div className="warnbox" style={{ marginBottom: 14 }}>
                      <Icon name="alert" />
                      <span>{qrErr}</span>
                    </div>
                  ) : (
                    <div className="qr-card">
                      <div className="pp-header">PromptPay · พร้อมเพย์ (ใช้ได้แม้ไม่มีเน็ต)</div>
                      {qrSvg && (
                        <div
                          className="qr-svg-wrap"
                          aria-label="PromptPay QR Code"
                          dangerouslySetInnerHTML={{ __html: qrSvg }}
                        />
                      )}
                      <div className="t-center">
                        <div style={{ fontWeight: 700, fontSize: 20 }}>{snap.store?.name ?? 'หอมพริบพรี'}</div>
                        <div className="num" style={{ fontSize: 32, fontWeight: 700, color: 'var(--c-primary-dark)' }}>
                          {bahtFull(dueSatang)}
                        </div>
                      </div>
                    </div>
                  )}

                  <label className="field" style={{ marginBottom: 12 }}>
                    <span>เลขอ้างอิงสลิป (ไม่บังคับ)</span>
                    <div className="input">
                      <input
                        type="text"
                        value={ppRef}
                        placeholder="เช่น 4 ตัวท้ายสลิป"
                        onChange={(e) => setPpRef(e.target.value)}
                      />
                    </div>
                  </label>

                  <div className="infobox" style={{ marginBottom: 12 }}>
                    <Icon name="info" />
                    <span className="num">
                      ให้ลูกค้าสแกนและตรวจสลิปว่ายอดเงิน {bahtFull(dueSatang)} เข้าบัญชีแล้ว จากนั้นกดยืนยันด้านล่าง
                    </span>
                  </div>

                  <div className="row" style={{ marginBottom: 12 }}>
                    <button
                      type="button"
                      className="btn btn-soft"
                      style={{ flex: 1 }}
                      disabled={dueSatang < 200}
                      onClick={() => {
                        setSplitCashText(String(Math.floor(dueSatang / 200)))
                        setSplitCashTenderText(String(Math.floor(dueSatang / 200)))
                        setMode('split')
                      }}
                    >
                      + แยกวิธีชำระเงิน (เงินสด + PromptPay)
                    </button>
                  </div>

                  <button
                    type="button"
                    className="btn btn-success"
                    style={{ width: '100%' }}
                    disabled={busy || dueSatang <= 0}
                    onClick={handleConfirmPromptPay}
                  >
                    <Icon name="check" />
                    ยืนยันได้รับเงินแล้ว
                  </button>
                </div>
              )}

              {mode === 'split' && (
                <div className="dialog-stack" style={{ marginTop: 0 }}>
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>แยกวิธีชำระเงิน (เงินสด + PromptPay)</strong>
                    <button type="button" className="btn btn-soft" onClick={() => setMode('cash')}>
                      กลับวิธีเดียว
                    </button>
                  </div>

                  <label className="field">
                    <span>ส่วนที่จ่ายเงินสด (บาท)</span>
                    <div className="input">
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        className="num"
                        value={splitCashText}
                        onChange={(e) => {
                          setSplitCashText(e.target.value)
                          setSplitCashTenderText(e.target.value)
                        }}
                      />
                      <span className="unit-tag">บาท</span>
                    </div>
                  </label>

                  <label className="field">
                    <span>รับเงินสดมา (บาท)</span>
                    <div className="input">
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        className="num"
                        value={splitCashTenderText}
                        onChange={(e) => setSplitCashTenderText(e.target.value)}
                      />
                      <span className="unit-tag">บาท</span>
                    </div>
                  </label>

                  <div className="sub-box">
                    <div className="sum-row">
                      <span>ส่วนที่จ่าย PromptPay</span>
                      <strong className="num" style={{ fontSize: 24, color: 'var(--c-primary-dark)' }}>
                        {bahtFull(Math.max(0, splitPpSatang))}
                      </strong>
                    </div>
                    {splitTenderSatang >= splitCashSatang && (
                      <div className="sum-row">
                        <span>เงินทอนเงินสด</span>
                        <strong className="num ink-ok">{bahtFull(splitTenderSatang - splitCashSatang)}</strong>
                      </div>
                    )}
                  </div>

                  {qrSvg && splitPpSatang > 0 && (
                    <div className="qr-card" style={{ margin: '4px 0' }}>
                      <div className="pp-header">PromptPay QR · {bahtFull(splitPpSatang)}</div>
                      <div className="qr-svg-wrap" dangerouslySetInnerHTML={{ __html: qrSvg }} />
                    </div>
                  )}

                  <label className="field">
                    <span>เลขอ้างอิงสลิป (ไม่บังคับ)</span>
                    <div className="input">
                      <input type="text" value={ppRef} onChange={(e) => setPpRef(e.target.value)} />
                    </div>
                  </label>

                  <button
                    type="button"
                    className="btn btn-success"
                    style={{ width: '100%' }}
                    disabled={busy || !splitValid}
                    onClick={handleConfirmSplit}
                  >
                    <Icon name="check" />
                    ยืนยันรับชำระเงินแยก (2 วิธี)
                  </button>
                </div>
              )}
            </div>
          )}

          {order.status === 'paid' && (
            <div className="panel" style={{ marginTop: 0 }}>
              <div className="notice" style={{ marginBottom: 16 }}>
                <Icon name="check" />
                <span>ชำระเงินเรียบร้อยแล้ว · ปิดบิลเมื่อ {formatTimeHHMM(order.closed_at ?? order.updated_at)}</span>
              </div>

              <div className="sub-box" style={{ marginBottom: 16 }}>
                {orderPayments.map((p) => (
                  <div key={p.id} className="sum-row">
                    <span>{p.method === 'promptpay' ? 'PromptPay QR' : 'เงินสด'}</span>
                    <strong className="num">{bahtFull(toSatang(p.amount))}</strong>
                  </div>
                ))}
              </div>

              {isManager && (
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  style={{ width: '100%', minHeight: 64 }}
                  onClick={() => setShowVoidDialog(true)}
                >
                  <Icon name="trash" />
                  ยกเลิกบิลที่จ่ายแล้ว (Void)
                </button>
              )}
            </div>
          )}

          {order.status === 'voided' && (
            <div className="panel" style={{ marginTop: 0, borderColor: 'var(--c-danger)' }}>
              <h2 className="ink-danger" style={{ marginTop: 0 }}>
                บิลนี้ถูกยกเลิก (Void) แล้ว
              </h2>
              <p className="muted">
                {pendingVoid
                  ? voidRefundText
                  : [
                      voidCopy?.reason ? `เหตุผล: ${voidCopy.reason}` : null,
                      voidWho ? `โดย ${voidWho}` : null,
                      voidCopy?.voided_at ? `เวลา ${formatTimeHHMM(voidCopy.voided_at)}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'ล็อกบิลถาวรแล้ว'}
              </p>
              {!pendingVoid && voidRefundText && (
                <p className="muted" style={{ marginBottom: 0 }}>
                  {voidRefundText}
                </p>
              )}
            </div>
          )}

          {order.status === 'cancelled' && (
            <div className="panel" style={{ marginTop: 0 }}>
              <h2 style={{ marginTop: 0 }}>บิลนี้ถูกยกเลิกแล้ว</h2>
              <p className="muted">บิลปิดก่อนชำระเงินและไม่มีการรับเงิน</p>
            </div>
          )}
        </div>

        {/* Right: 80mm Receipt Preview + Print/Finish Buttons */}
        <div>
          <ReceiptPreview snap={snap} order={order} cashierName={cashierName} draftPayments={draftPayments} />

          {printedNotice && (
            <div className="notice" role="status" style={{ marginTop: 12 }}>
              <Icon name="check" />
              <span>{printedNotice}</span>
            </div>
          )}

          {printWarning && (
            <div className="warnbox" role="alert" style={{ marginTop: 12 }}>
              <Icon name="alert" />
              <span>{printWarning}</span>
            </div>
          )}

          <div className="row" style={{ marginTop: 14 }}>
            <button
              type="button"
              className="btn"
              style={{ flex: 1, minHeight: 64 }}
              disabled={busy}
              onClick={() => void handlePrintReceipt()}
            >
              <Icon name="printer" />
              {order.status === 'voided' ? 'พิมพ์ใบเสร็จ (VOID)' : 'พิมพ์ใบเสร็จ'}
            </button>
            <button type="button" className="btn btn-primary" style={{ flex: 1 }} onClick={onDoneToTables}>
              <Icon name="check" />
              เสร็จสิ้น · หน้าโต๊ะ
            </button>
          </div>
        </div>
      </div>

      {showVoidDialog && (
        <VoidBillDialog
          order={order}
          payments={snap.payments}
          tablesById={tablesById}
          onCancel={() => setShowVoidDialog(false)}
          onVoided={() => setShowVoidDialog(false)}
        />
      )}
    </section>
  )
}
