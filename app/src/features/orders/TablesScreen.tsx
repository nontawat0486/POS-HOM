import { useState } from 'react'
import { Icon } from '../../components/Icon'
import type { DeviceInfo, LocalUser } from '../../db/schema'
import { calcOrderTotalsSatang } from '../../lib/orderCommands'
import { toSatang } from '../../lib/money'
import { bahtShort, bahtFull } from '../menu/menu'
import { PreorderDialog, OpenShiftDialog } from './OrderDialogs'
import {
  elapsedMinutes,
  formatTimeHHMM,
  isTodayLocal,
  openCashShift,
  openNewOrder,
  orderHeading,
  orderPaymentLabel,
  type DiningTable,
  type Order,
  type OrderLine,
  type OrdersSnapshot,
} from './ordersData'

interface Props {
  user: LocalUser
  device: DeviceInfo
  snap: OrdersSnapshot
  tab: TablesTab
  onTabChange: (tab: TablesTab) => void
  onBackHome: () => void
  onOpenOrder: (orderId: string) => void
  onOpenReceipt: (orderId: string) => void
  onOpenShift: () => void
}

export type TablesTab = 'open' | 'today'
type TodayFilter = 'all' | 'paid' | 'voided' | 'cancelled'

function summarizeLines(lines: readonly OrderLine[]): { text: string; toneClass: string } | null {
  const active = lines.filter((l) => l.status !== 'voided')
  if (active.length === 0) return null
  const ready = active.filter((l) => l.status === 'ready').length
  if (ready > 0) return { text: `พร้อมเสิร์ฟ ${ready}`, toneClass: 'ink-ok' }
  const preparing = active.filter((l) => l.status === 'preparing').length
  if (preparing > 0) return { text: `กำลังทำ ${preparing}`, toneClass: 'ink-warn' }
  const unsent = active.filter((l) => l.status === 'new').length
  if (unsent > 0) return { text: `ยังไม่ส่ง ${unsent}`, toneClass: 'ink-warn' }
  const sent = active.filter((l) => l.status === 'sent').length
  if (sent > 0) return { text: `ส่งครัวแล้ว ${sent}`, toneClass: 'ink-brand' }
  return { text: `เสิร์ฟแล้ว ${active.length}`, toneClass: 'muted' }
}

export function TablesScreen({
  user,
  device,
  snap,
  tab,
  onTabChange,
  onBackHome,
  onOpenOrder,
  onOpenReceipt,
  onOpenShift,
}: Props) {
  const isManager = user.role === 'owner' || user.role === 'cashier'
  const [todayFilter, setTodayFilter] = useState<TodayFilter>('all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showPreorder, setShowPreorder] = useState(false)
  const [showOpenShift, setShowOpenShift] = useState(false)

  const tablesById = new Map(snap.tables.map((t) => [t.id, t]))
  const linesByOrder = new Map<string, OrderLine[]>()
  for (const l of snap.lines) {
    linesByOrder.set(l.order_id, [...(linesByOrder.get(l.order_id) ?? []), l])
  }

  const openOrders = snap.orders
    .filter((o) => o.status === 'open')
    .sort((a, b) => String(b.opened_at ?? '').localeCompare(String(a.opened_at ?? '')))

  const openOrderByTable = new Map<string, Order>()
  for (const o of openOrders) {
    if (o.channel === 'dine_in' && o.table_id && !openOrderByTable.has(o.table_id)) {
      openOrderByTable.set(o.table_id, o)
    }
  }

  const offTableOrders = openOrders.filter((o) => o.channel !== 'dine_in' || !o.table_id)
  const busyTableCount = snap.tables.filter((t) => openOrderByTable.has(t.id)).length

  const todayBills = snap.orders
    .filter((o) => o.status !== 'open' && isTodayLocal(o.closed_at ?? o.updated_at ?? o.opened_at))
    .sort((a, b) =>
      String(b.closed_at ?? b.updated_at ?? b.opened_at).localeCompare(
        String(a.closed_at ?? a.updated_at ?? a.opened_at),
      ),
    )

  const filteredToday = todayBills.filter((o) => todayFilter === 'all' || o.status === todayFilter)
  const voidedByOrder = new Map(snap.voidedBills.map((v) => [v.order_id, v]))

  async function handleTableTap(table: DiningTable) {
    const existing = openOrderByTable.get(table.id)
    if (existing) {
      onOpenOrder(existing.id)
      return
    }
    if (busy || !snap.store) return
    setBusy(true)
    setError(null)
    try {
      const created = await openNewOrder({
        storeId: snap.store.id,
        device,
        user,
        channel: 'dine_in',
        tableId: table.id,
        shiftId: snap.openShift?.id ?? null,
      })
      onOpenOrder(created.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'เปิดโต๊ะไม่สำเร็จ ลองอีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  async function handleNewTakeaway() {
    if (busy || !snap.store) return
    setBusy(true)
    setError(null)
    try {
      const created = await openNewOrder({
        storeId: snap.store.id,
        device,
        user,
        channel: 'takeaway',
        shiftId: snap.openShift?.id ?? null,
      })
      onOpenOrder(created.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'เปิดบิลไม่สำเร็จ ลองอีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  async function handleNewPreorder(customerName: string, pickupAtIso: string) {
    if (!snap.store) return
    setBusy(true)
    setError(null)
    try {
      const created = await openNewOrder({
        storeId: snap.store.id,
        device,
        user,
        channel: 'preorder',
        customerName,
        pickupAt: pickupAtIso,
        shiftId: snap.openShift?.id ?? null,
      })
      setShowPreorder(false)
      onOpenOrder(created.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'เปิดบิลสั่งล่วงหน้าไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  async function handleOpenShift(openingCashSatang: number) {
    if (!snap.store) return
    setBusy(true)
    setError(null)
    try {
      await openCashShift(snap.store.id, openingCashSatang, user.user_id)
      setShowOpenShift(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'เปิดกะไม่สำเร็จ ลองอีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="page-wide">
      <div className="toolbar">
        <div className="row" style={{ alignItems: 'center' }}>
          <button type="button" className="btn btn-soft" onClick={onBackHome}>
            <Icon name="left" />
            หน้าหลัก
          </button>
          <div className="tabs" role="tablist" style={{ margin: 0 }}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'open'}
              className={tab === 'open' ? 'tab on' : 'tab'}
              onClick={() => onTabChange('open')}
            >
              โต๊ะและออเดอร์เปิดอยู่ ({openOrders.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'today'}
              className={tab === 'today' ? 'tab on' : 'tab'}
              onClick={() => onTabChange('today')}
            >
              บิลวันนี้ ({todayBills.length})
            </button>
          </div>
        </div>

        <div className="row" style={{ alignItems: 'center' }}>
          <button type="button" className="btn btn-primary" disabled={busy || !snap.store} onClick={() => void handleNewTakeaway()}>
            <Icon name="bag" />
            + สั่งกลับบ้าน
          </button>
          <button type="button" className="btn" disabled={busy || !snap.store} onClick={() => setShowPreorder(true)}>
            <Icon name="calendar" />
            + สั่งล่วงหน้า
          </button>
          {isManager && snap.openShift && (
            <button type="button" className="btn" onClick={onOpenShift}>
              <Icon name="cash" />
              ปิดกะ
            </button>
          )}
        </div>
      </div>

      {isManager && !snap.openShift && (
        <div className="warnbox" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <span>ยังไม่ได้เปิดกะการทำงานสำหรับรับเงินสด</span>
          <button type="button" className="btn btn-primary" onClick={() => setShowOpenShift(true)}>
            <Icon name="cash" />
            เปิดกะ (ใส่เงินทอนตั้งต้น)
          </button>
        </div>
      )}

      {error && (
        <p className="error" role="alert">
          <Icon name="alert" />
          {error}
        </p>
      )}

      {tab === 'open' && (
        <>
          <h2 className="section-title">
            ผังโต๊ะในร้าน ({snap.tables.length} โต๊ะ · มีลูกค้า {busyTableCount} โต๊ะ)
          </h2>

          {snap.tables.length === 0 ? (
            <div className="panel">
              <p className="muted">ยังไม่มีข้อมูลโต๊ะในระบบ</p>
            </div>
          ) : (
            <div className="tables-grid">
              {snap.tables.map((t) => {
                const order = openOrderByTable.get(t.id)
                if (!order) {
                  return (
                    <button key={t.id} type="button" className="table-card" disabled={busy} onClick={() => void handleTableTap(t)}>
                      <div className="table-top">
                        <span className="table-code">{t.name}</span>
                        <span className="badge badge-ok">ว่าง</span>
                      </div>
                      <div className="muted">แตะเพื่อเปิดโต๊ะ</div>
                    </button>
                  )
                }
                const oLines = linesByOrder.get(order.id) ?? []
                const totals = calcOrderTotalsSatang(oLines, order.discount_total)
                const mins = elapsedMinutes(order.opened_at)
                const lineSummary = summarizeLines(oLines)
                return (
                  <button
                    key={t.id}
                    type="button"
                    className="table-card busy"
                    onClick={() => void handleTableTap(t)}
                  >
                    <div className="table-top">
                      <span className="table-code">{t.name}</span>
                      <span className="badge badge-brand">มีลูกค้า</span>
                    </div>
                    <div className="table-price num">{bahtShort(totals.netTotalSatang)}</div>
                    <div className="table-meta">
                      <span>
                        นั่งมา {mins} นาที · {formatTimeHHMM(order.opened_at)}
                      </span>
                      {lineSummary && <strong className={lineSummary.toneClass}>{lineSummary.text}</strong>}
                    </div>
                  </button>
                )
              })}
            </div>
          )}

          <h2 className="section-title">สั่งกลับบ้านและสั่งล่วงหน้าที่เปิดอยู่ ({offTableOrders.length} บิล)</h2>
          {offTableOrders.length === 0 ? (
            <div className="panel">
              <p className="muted" style={{ margin: 0 }}>
                ยังไม่มีออเดอร์กลับบ้านหรือสั่งล่วงหน้าที่เปิดอยู่
              </p>
            </div>
          ) : (
            <div className="takeaway-grid">
              {offTableOrders.map((o) => {
                const oLines = linesByOrder.get(o.id) ?? []
                const totals = calcOrderTotalsSatang(oLines, o.discount_total)
                const activeCount = totals.activeLines.reduce((sum, l) => sum + Number(l.qty), 0)
                return (
                  <div key={o.id} className="order-strip">
                    <div>
                      <div className="row" style={{ alignItems: 'center', gap: 8 }}>
                        <strong className="num">{o.bill_no}</strong>
                        <span className={o.channel === 'preorder' ? 'badge badge-warn' : 'badge badge-brand'}>
                          {o.channel === 'preorder'
                            ? `สั่งล่วงหน้า${o.pickup_at ? ` · รับ ${formatTimeHHMM(o.pickup_at)}` : ''}`
                            : 'สั่งกลับบ้าน'}
                        </span>
                      </div>
                      <div className="muted" style={{ marginTop: 4 }}>
                        {[o.customer_name?.trim(), `${activeCount} รายการ`, `เปิดเมื่อ ${formatTimeHHMM(o.opened_at)}`]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>
                    <div className="row" style={{ alignItems: 'center' }}>
                      <span className="table-price num">{bahtShort(totals.netTotalSatang)}</span>
                      <button type="button" className="btn" onClick={() => onOpenOrder(o.id)}>
                        เปิดบิล
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {tab === 'today' && (
        <>
          <div className="toolbar">
            <h2 className="section-title" style={{ margin: 0 }}>
              บิลวันนี้ (ชำระแล้ว / Void / ยกเลิก)
            </h2>
            <div className="pills">
              {(
                [
                  ['all', 'ทั้งหมด'],
                  ['paid', 'ชำระแล้ว'],
                  ['voided', 'Void แล้ว'],
                  ['cancelled', 'ยกเลิกแล้ว'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={todayFilter === k ? 'pill on' : 'pill'}
                  onClick={() => setTodayFilter(k)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filteredToday.length === 0 ? (
            <div className="panel">
              <p className="muted" style={{ margin: 0 }}>
                ยังไม่มีบิลปิดแล้วในวันนี้
              </p>
            </div>
          ) : (
            <div className="list-stack">
              {filteredToday.map((o) => {
                const orderPays = snap.payments.filter((p) => p.order_id === o.id)
                const pendingVoid = o.status === 'voided' && snap.pendingVoidOrderIds.has(o.id)
                const voidCopy = voidedByOrder.get(o.id)
                const voidWho = voidCopy?.voided_by ? snap.userNames.get(voidCopy.voided_by) : null
                const paidMethod = orderPaymentLabel(orderPays)
                const totalSatang = toSatang(o.total ?? 0)
                return (
                  <div key={o.id} className="order-strip">
                    <div>
                      <div className="row" style={{ alignItems: 'center', gap: 8 }}>
                        <strong className="num">
                          {o.bill_no} · {orderHeading(o, tablesById)}
                        </strong>
                        {o.status === 'paid' && (
                          <>
                            <span className="badge badge-ok">ชำระแล้ว</span>
                            <span className={paidMethod === 'PromptPay' ? 'badge badge-brand' : 'badge'}>{paidMethod}</span>
                          </>
                        )}
                        {o.status === 'voided' && (
                          <span className={pendingVoid ? 'badge badge-warn' : 'badge badge-bad'}>
                            {pendingVoid ? 'Void แล้ว (รอส่ง)' : 'Void แล้ว'}
                          </span>
                        )}
                        {o.status === 'cancelled' && <span className="badge">ยกเลิกแล้ว</span>}
                      </div>
                      <div className="muted" style={{ marginTop: 4 }}>
                        {o.status === 'voided'
                          ? [
                              voidCopy?.reason ? `เหตุผล: ${voidCopy.reason}` : null,
                              voidWho ? `โดย ${voidWho}` : null,
                              voidCopy?.voided_at ? formatTimeHHMM(voidCopy.voided_at) : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || 'บิลถูก Void แล้ว'
                          : `ปิดบิล ${formatTimeHHMM(o.closed_at ?? o.updated_at)}`}
                      </div>
                    </div>

                    <div className="row" style={{ alignItems: 'center' }}>
                      <span
                        className="table-price num"
                        style={
                          o.status === 'voided' || o.status === 'cancelled'
                            ? { textDecoration: 'line-through', color: 'var(--c-muted)' }
                            : undefined
                        }
                      >
                        {bahtFull(totalSatang)}
                      </span>
                      <button
                        type="button"
                        className={o.status === 'paid' && isManager ? 'btn btn-danger-outline' : 'btn'}
                        onClick={() => onOpenReceipt(o.id)}
                      >
                        <Icon name="receipt" />
                        {o.status === 'paid' && isManager
                          ? 'ดูใบเสร็จ / Void'
                          : o.status === 'voided'
                            ? 'ดูใบเสร็จ VOID'
                            : 'ดูใบเสร็จ'}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {showPreorder && (
        <PreorderDialog
          busy={busy}
          onCancel={() => setShowPreorder(false)}
          onConfirm={(name, pickupIso) => void handleNewPreorder(name, pickupIso)}
        />
      )}

      {showOpenShift && (
        <OpenShiftDialog
          busy={busy}
          onCancel={() => setShowOpenShift(false)}
          onConfirm={(satang) => void handleOpenShift(satang)}
        />
      )}
    </section>
  )
}
