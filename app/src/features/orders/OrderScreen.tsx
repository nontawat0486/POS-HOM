import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { cancelBill, db, sendToKitchen, setOrderDiscount, voidOrderLine } from '../../core'
import type { LocalUser } from '../../db/schema'
import { createBarcodeScanner, findRetailMenuByBarcode } from '../../lib/barcode'
import { calcOrderTotalsSatang } from '../../lib/orderCommands'
import { bahtShort, calcPriceRangeSatang, formatPriceRange, type MenuItem } from '../menu/menu'
import { ModifierModal } from './ModifierModal'
import {
  CancelBillDialog,
  DiscountDialog,
  MoveTableDialog,
  SendBeforePayDialog,
  VoidLineDialog,
} from './OrderDialogs'
import {
  LINE_STATUS_META,
  describeLine,
  dropNewOrderLine,
  formatTimeHHMM,
  markLineServed,
  menuRequiresModal,
  moveOrderTable,
  orderHeading,
  saveNewOrderLine,
  type Order,
  type OrderLine,
  type OrderLineModifier,
  type OrdersSnapshot,
} from './ordersData'

interface Props {
  user: LocalUser
  snap: OrdersSnapshot
  order: Order
  onBack: () => void
  onPay: () => void
}

export function OrderScreen({ user, snap, order, onBack, onPay }: Props) {
  const isManager = user.role === 'owner' || user.role === 'cashier'
  const tablesById = new Map(snap.tables.map((t) => [t.id, t]))
  const orderLines = snap.lines
    .filter((l) => l.order_id === order.id)
    .sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))

  const busyTableIds = new Set(
    snap.orders.filter((o) => o.status === 'open' && o.channel === 'dine_in' && o.table_id).map((o) => o.table_id!),
  )
  const vacantTables = snap.tables.filter((t) => !busyTableIds.has(t.id) && t.id !== order.table_id)

  const [catFilter, setCatFilter] = useState<string>('all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const [modalState, setModalState] = useState<{ item: MenuItem; line: OrderLine | null } | null>(null)
  const [voidTarget, setVoidTarget] = useState<OrderLine | null>(null)
  const [showDiscount, setShowDiscount] = useState(false)
  const [showCancelBill, setShowCancelBill] = useState(false)
  const [showMoveTable, setShowMoveTable] = useState(false)
  const [showSendPrompt, setShowSendPrompt] = useState(false)

  const totals = calcOrderTotalsSatang(orderLines, order.discount_total)
  const visibleItems = snap.menu.menuItems.filter((m) => catFilter === 'all' || m.category_id === catFilter)

  function flash(msg: string) {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200)
  }

  const anyDialogOpen = Boolean(
    modalState || voidTarget || showDiscount || showCancelBill || showMoveTable || showSendPrompt,
  )

  const scanQueueRef = useRef<string[]>([])
  const scanProcessingRef = useRef(false)
  const busyRef = useRef(busy)
  busyRef.current = busy
  const anyDialogOpenRef = useRef(anyDialogOpen)
  anyDialogOpenRef.current = anyDialogOpen
  const latestScanCtxRef = useRef({ order, menu: snap.menu, actorId: user.user_id })
  latestScanCtxRef.current = { order, menu: snap.menu, actorId: user.user_id }

  async function drainScanQueue() {
    if (scanProcessingRef.current || busyRef.current || anyDialogOpenRef.current) return
    if (scanQueueRef.current.length === 0) return

    scanProcessingRef.current = true
    setBusy(true)
    setError(null)
    try {
      while (scanQueueRef.current.length > 0) {
        const { order: curOrder, menu: curMenu, actorId } = latestScanCtxRef.current
        if (curOrder.status !== 'open' || anyDialogOpenRef.current) break

        const code = scanQueueRef.current.shift()!
        const item = findRetailMenuByBarcode(code, curMenu.stockItems, curMenu.menuItems)
        if (!item || item.active === false) {
          flash(`ไม่พบสินค้าพร้อมขายสำหรับบาร์โค้ด ${code}`)
          continue
        }
        if (menuRequiresModal(item, curMenu)) {
          setModalState({ item, line: null })
          break
        }

        // Read fresh lines from Dexie so rapid scans of the same barcode increment qty accurately
        const [freshLines, freshMods] = await Promise.all([
          db.table('order_lines').toArray() as Promise<OrderLine[]>,
          db.table('order_line_modifiers').toArray() as Promise<OrderLineModifier[]>,
        ])
        const existingLine =
          freshLines.find(
            (l) =>
              !l.deleted_at &&
              l.order_id === curOrder.id &&
              l.status === 'new' &&
              l.menu_item_id === item.id &&
              !l.variant_id &&
              !l.sweetness &&
              !l.spice &&
              !l.note &&
              !freshMods.some((m) => !m.deleted_at && m.order_line_id === l.id),
          ) ?? null

        await saveNewOrderLine({
          storeId: curOrder.store_id,
          order: curOrder,
          existingLine,
          existingLineModifiers: freshMods,
          item,
          variantId: null,
          variantDeltaSatang: 0,
          selectedModifierIds: [],
          modifierDeltaById: new Map(),
          qty: existingLine ? Number(existingLine.qty) + 1 : 1,
          sweetness: null,
          spice: null,
          note: null,
          actorId,
        })
        flash(`เพิ่ม ${item.name} แล้ว`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'เพิ่มรายการไม่สำเร็จ')
    } finally {
      scanProcessingRef.current = false
      setBusy(false)
    }
  }

  const drainScanQueueRef = useRef(drainScanQueue)
  drainScanQueueRef.current = drainScanQueue

  useEffect(() => {
    const scanner = createBarcodeScanner({
      onScan: (code) => {
        if (latestScanCtxRef.current.order.status !== 'open' || anyDialogOpenRef.current) return
        scanQueueRef.current.push(code)
        void drainScanQueueRef.current()
      },
    })
    const onKeyDown = (e: KeyboardEvent) => {
      scanner.handleKeyDown(e)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!busy && !anyDialogOpen && scanQueueRef.current.length > 0) {
      void drainScanQueueRef.current()
    }
  }, [busy, anyDialogOpen])

  useEffect(() => {
    scanQueueRef.current = []
  }, [order.id])

  async function handleMenuTap(item: MenuItem) {
    if (order.status !== 'open' || item.active === false || busy) return
    if (menuRequiresModal(item, snap.menu)) {
      setModalState({ item, line: null })
      return
    }
    setBusy(true)
    setError(null)
    try {
      await saveNewOrderLine({
        storeId: order.store_id,
        order,
        existingLine: null,
        existingLineModifiers: [],
        item,
        variantId: null,
        variantDeltaSatang: 0,
        selectedModifierIds: [],
        modifierDeltaById: new Map(),
        qty: 1,
        sweetness: null,
        spice: null,
        note: null,
        actorId: user.user_id,
      })
      flash(`เพิ่ม "${item.name}" แล้ว (ยังไม่ส่งครัว)`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'เพิ่มรายการไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  async function handleModalSubmit(res: {
    variantId: string | null
    variantDeltaSatang: number
    modifierIds: string[]
    modifierDeltaById: Map<string, number>
    qty: number
    sweetness: string | null
    spice: string | null
    note: string | null
  }) {
    if (!modalState) return
    setBusy(true)
    setError(null)
    try {
      await saveNewOrderLine({
        storeId: order.store_id,
        order,
        existingLine: modalState.line,
        existingLineModifiers: snap.lineModifiers,
        item: modalState.item,
        variantId: res.variantId,
        variantDeltaSatang: res.variantDeltaSatang,
        selectedModifierIds: res.modifierIds,
        modifierDeltaById: res.modifierDeltaById,
        qty: res.qty,
        sweetness: res.sweetness,
        spice: res.spice,
        note: res.note,
        actorId: user.user_id,
      })
      const edited = Boolean(modalState.line)
      const name = modalState.item.name
      setModalState(null)
      flash(edited ? `แก้ไข "${name}" แล้ว` : `เพิ่ม "${name}" แล้ว (ยังไม่ส่งครัว)`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกรายการไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  async function handleDropNew(line: OrderLine) {
    setBusy(true)
    setError(null)
    try {
      await dropNewOrderLine(line)
      flash('ลบรายการที่ยังไม่ส่งแล้ว')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ลบรายการไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  async function handleVoidLine(reason: string) {
    if (!voidTarget) return
    setBusy(true)
    setError(null)
    try {
      await voidOrderLine(order.id, voidTarget.id, reason)
      const wasSent = voidTarget.status === 'sent'
      setVoidTarget(null)
      flash(wasSent ? 'ยกเลิกรายการและคืนสต็อกแล้ว' : 'ยกเลิกรายการและบันทึกของเสียแล้ว')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ยกเลิกรายการไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  async function handleSendKitchen(): Promise<boolean> {
    if (totals.newLines.length === 0) return true
    setBusy(true)
    setError(null)
    try {
      const count = await sendToKitchen(order.id)
      flash(`ส่งเข้าครัว ${count} รายการและตัดสต็อกแล้ว`)
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ส่งเข้าครัวไม่สำเร็จ')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handleServed(line: OrderLine) {
    setBusy(true)
    setError(null)
    try {
      await markLineServed(line)
      flash('อัปเดตสถานะเป็น เสิร์ฟแล้ว')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'อัปเดตสถานะไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  async function handleDiscount(discountSatang: number, reason: string) {
    setBusy(true)
    setError(null)
    try {
      await setOrderDiscount(order.id, discountSatang, reason)
      setShowDiscount(false)
      flash('บันทึกส่วนลดเรียบร้อยแล้ว')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกส่วนลดไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  async function handleCancelBill(reason: string) {
    setBusy(true)
    setError(null)
    try {
      await cancelBill(order.id, reason)
      setShowCancelBill(false)
      onBack()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ยกเลิกบิลไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  async function handleMoveTable(targetTableId: string) {
    setBusy(true)
    setError(null)
    try {
      await moveOrderTable(order, targetTableId)
      setShowMoveTable(false)
      flash('ย้ายโต๊ะเรียบร้อยแล้ว')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ย้ายโต๊ะไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  function handlePayClick() {
    if (totals.activeLines.length === 0) {
      setError('กรุณาเพิ่มรายการอาหารก่อนรับชำระเงิน')
      return
    }
    if (totals.newLines.length > 0) {
      setShowSendPrompt(true)
      return
    }
    onPay()
  }

  return (
    <section className="page-wide">
      <div className="toolbar" style={{ marginBottom: 12 }}>
        <div className="row" style={{ alignItems: 'center' }}>
          <button type="button" className="btn" onClick={onBack}>
            <Icon name="left" />
            กลับหน้าโต๊ะ
          </button>
          <div>
            <h1 style={{ fontSize: 26, margin: 0 }}>{orderHeading(order, tablesById)}</h1>
            <div className="muted num">
              บิล {order.bill_no} · เปิดเมื่อ {formatTimeHHMM(order.opened_at)}
            </div>
          </div>
        </div>

        {order.status === 'open' && order.channel === 'dine_in' && (
          <button type="button" className="btn btn-soft" onClick={() => setShowMoveTable(true)}>
            <Icon name="move" />
            ย้ายโต๊ะ
          </button>
        )}
      </div>

      {error && (
        <p className="error" role="alert" style={{ marginBottom: 10 }}>
          <Icon name="alert" />
          {error}
        </p>
      )}

      <div className="order-layout">
        {/* Left: Categories + Menu Grid */}
        <div className="order-col">
          <div className="pills">
            <button
              type="button"
              className={catFilter === 'all' ? 'pill on' : 'pill'}
              onClick={() => setCatFilter('all')}
            >
              ทั้งหมด
            </button>
            {snap.menu.categories.map((c) => (
              <button
                key={c.id}
                type="button"
                className={catFilter === c.id ? 'pill on' : 'pill'}
                onClick={() => setCatFilter(c.id)}
              >
                {c.name}
              </button>
            ))}
          </div>

          <div className="pos-menu-grid">
            {visibleItems.map((m) => {
              const soldOut = m.active === false
              const range = calcPriceRangeSatang(m, snap.menu.variants)
              const hasVars = snap.menu.variants.some(
                (v) => !v.deleted_at && v.active !== false && v.menu_item_id === m.id,
              )
              return (
                <button
                  key={m.id}
                  type="button"
                  className={soldOut ? 'menu-tile soldout' : 'menu-tile'}
                  disabled={soldOut || order.status !== 'open'}
                  onClick={() => void handleMenuTap(m)}
                >
                  <div className="menu-tile-name">{m.name}</div>
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    {soldOut ? (
                      <span className="badge">หมดชั่วคราว</span>
                    ) : (
                      <span className="muted" style={{ fontSize: 17 }}>
                        {hasVars ? 'เลือกขนาดได้' : ''}
                      </span>
                    )}
                    <span className="menu-tile-price num">{formatPriceRange(range.min, range.max)}</span>
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* Right: Live Bill Panel */}
        <div className="bill-panel">
          <div className="bill-head">
            <strong>รายการในบิล ({totals.activeLines.length} รายการ)</strong>
            <span className="badge badge-brand">เปิดอยู่</span>
          </div>

          <div className="bill-lines">
            {orderLines.length === 0 ? (
              <p className="muted t-center" style={{ padding: '24px 0' }}>
                แตะเมนูด้านซ้ายเพื่อเพิ่มรายการ
              </p>
            ) : (
              orderLines.map((line) => {
                const desc = describeLine(line, snap.lineModifiers, snap.menu)
                const meta = LINE_STATUS_META[line.status]
                const itemDef = snap.menu.menuItems.find((m) => m.id === line.menu_item_id)
                const isNew = line.status === 'new'
                const isVoided = line.status === 'voided'
                return (
                  <div
                    key={line.id}
                    className={`bill-line ${isNew ? 'is-new' : ''} ${isVoided ? 'is-voided' : ''}`}
                  >
                    <div className="bill-line-top">
                      <div>
                        <div
                          className="bill-line-name"
                          style={isVoided ? { textDecoration: 'line-through', color: 'var(--c-muted)' } : undefined}
                        >
                          {desc.title}
                        </div>
                        {desc.subtitle && <div className="bill-line-sub">{desc.subtitle}</div>}
                      </div>
                      <strong
                        className="num"
                        style={{
                          fontSize: 22,
                          textDecoration: isVoided ? 'line-through' : undefined,
                          color: isVoided ? 'var(--c-muted)' : undefined,
                        }}
                      >
                        {bahtShort(desc.totalSatang)}
                      </strong>
                    </div>

                    <div className="bill-line-foot">
                      <span className={meta.badgeClass}>{meta.label}</span>
                      <div className="row" style={{ gap: 8 }}>
                        {isNew && (
                          <>
                            {itemDef && (
                              <button
                                type="button"
                                className="btn-mini"
                                disabled={busy}
                                onClick={() => setModalState({ item: itemDef, line })}
                              >
                                <Icon name="edit" size={18} />
                                แก้ตัวเลือก
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn-mini danger"
                              disabled={busy}
                              onClick={() => void handleDropNew(line)}
                            >
                              <Icon name="trash" size={18} />
                              ลบ
                            </button>
                          </>
                        )}
                        {line.status === 'ready' && (
                          <button
                            type="button"
                            className="btn-mini ok"
                            disabled={busy}
                            onClick={() => void handleServed(line)}
                          >
                            <Icon name="check" size={18} />
                            เสิร์ฟแล้ว
                          </button>
                        )}
                        {!isNew && !isVoided && isManager && (
                          <button
                            type="button"
                            className="btn-mini danger"
                            disabled={busy}
                            onClick={() => setVoidTarget(line)}
                          >
                            ยกเลิกรายการ
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </div>

          <div className="bill-foot">
            {totals.discountSatang > 0 && (
              <div className="total-row muted num">
                <span>
                  ยอดรวม {bahtShort(totals.subtotalSatang)} · ส่วนลด -{bahtShort(totals.discountSatang)}
                </span>
              </div>
            )}
            <div className="total-row">
              <strong style={{ fontSize: 22 }}>ยอดสุทธิ</strong>
              <span className="total-money num">{bahtShort(totals.netTotalSatang)}</span>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%' }}
              disabled={busy || totals.newLines.length === 0}
              onClick={() => void handleSendKitchen()}
            >
              <Icon name="send" />
              {totals.newLines.length > 0
                ? `ส่งเข้าครัว (${totals.newLines.length} รายการ)`
                : 'ส่งครบทุกรายการแล้ว'}
            </button>

            {isManager && (
              <>
                <div className="bill-actions-row">
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || totals.activeLines.length === 0}
                    onClick={() => setShowDiscount(true)}
                  >
                    <Icon name="percent" />
                    ส่วนลด
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger-outline"
                    disabled={busy}
                    onClick={() => setShowCancelBill(true)}
                  >
                    <Icon name="x" />
                    ยกเลิกบิล
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-success"
                  style={{ width: '100%' }}
                  disabled={busy || totals.activeLines.length === 0}
                  onClick={handlePayClick}
                >
                  <Icon name="cash" />
                  <span className="num">รับชำระเงิน · {bahtShort(totals.netTotalSatang)}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {modalState && (
        <ModifierModal
          menu={snap.menu}
          item={modalState.item}
          existingLine={modalState.line}
          existingLineModifiers={snap.lineModifiers}
          busy={busy}
          onCancel={() => setModalState(null)}
          onSubmit={(res) => void handleModalSubmit(res)}
        />
      )}

      {voidTarget && (
        <VoidLineDialog
          lineTitle={describeLine(voidTarget, snap.lineModifiers, snap.menu).title}
          line={voidTarget}
          busy={busy}
          onCancel={() => setVoidTarget(null)}
          onConfirm={(reason) => void handleVoidLine(reason)}
        />
      )}

      {showDiscount && (
        <DiscountDialog
          subtotalSatang={totals.subtotalSatang}
          currentDiscountSatang={totals.discountSatang}
          busy={busy}
          onCancel={() => setShowDiscount(false)}
          onConfirm={(satang, reason) => void handleDiscount(satang, reason)}
        />
      )}

      {showCancelBill && (
        <CancelBillDialog
          billNo={order.bill_no}
          hasPreparingPlus={totals.activeLines.some((l) =>
            ['preparing', 'ready', 'served'].includes(String(l.status)),
          )}
          busy={busy}
          onCancel={() => setShowCancelBill(false)}
          onConfirm={(reason) => void handleCancelBill(reason)}
        />
      )}

      {showMoveTable && (
        <MoveTableDialog
          vacantTables={vacantTables}
          busy={busy}
          onCancel={() => setShowMoveTable(false)}
          onConfirm={(targetId) => void handleMoveTable(targetId)}
        />
      )}

      {showSendPrompt && (
        <SendBeforePayDialog
          unsentCount={totals.newLines.length}
          busy={busy}
          onCancel={() => setShowSendPrompt(false)}
          onSendAndPay={() => {
            void handleSendKitchen().then((ok) => {
              if (ok) {
                setShowSendPrompt(false)
                onPay()
              }
            })
          }}
        />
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
