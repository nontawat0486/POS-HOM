import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import { db } from '../../core'
import type { DeviceInfo, LocalUser } from '../../db/schema'
import { OrderScreen } from './OrderScreen'
import { PaymentScreen } from './PaymentScreen'
import { ShiftCloseScreen } from './ShiftCloseScreen'
import { TablesScreen, type TablesTab } from './TablesScreen'
import { loadOrdersSnapshot } from './ordersData'

type View =
  | { kind: 'tables' }
  | { kind: 'order'; orderId: string }
  | { kind: 'payment'; orderId: string; from: 'order' | 'tables' }
  | { kind: 'shift' }

interface Props {
  user: LocalUser
  device: DeviceInfo
  onBackHome: () => void
  onSubScreenChange?: (inSub: boolean) => void
}

export function OrdersFlow({ user, device, onBackHome, onSubScreenChange }: Props) {
  const snap = useLiveQuery(() => loadOrdersSnapshot(db), [])
  const [view, setView] = useState<View>({ kind: 'tables' })
  const [tablesTab, setTablesTab] = useState<TablesTab>('open')
  const isManager = user.role === 'owner' || user.role === 'cashier'

  useEffect(() => {
    onSubScreenChange?.(view.kind !== 'tables')
  }, [view.kind, onSubScreenChange])

  useEffect(
    () => () => {
      onSubScreenChange?.(false)
    },
    [onSubScreenChange],
  )

  // Role guard on user switch: server cannot stay on shift or open-bill payment screens
  useEffect(() => {
    if (!isManager && view.kind === 'shift') setView({ kind: 'tables' })
    if (!isManager && view.kind === 'payment' && view.from === 'order') {
      setView({ kind: 'order', orderId: view.orderId })
    }
  }, [isManager, view])

  if (!snap) {
    return (
      <section className="page">
        <p className="muted">กำลังโหลดข้อมูลโต๊ะและออเดอร์…</p>
      </section>
    )
  }

  if (view.kind === 'shift' && isManager) {
    return <ShiftCloseScreen user={user} device={device} snap={snap} onBack={() => setView({ kind: 'tables' })} />
  }

  if (view.kind === 'order') {
    const order = snap.orders.find((o) => o.id === view.orderId)
    if (!order) {
      return (
        <section className="page">
          <p className="muted">ไม่พบบิลนี้</p>
          <button type="button" className="btn" onClick={() => setView({ kind: 'tables' })}>
            กลับหน้าโต๊ะ
          </button>
        </section>
      )
    }
    if (order.status !== 'open') {
      return (
        <PaymentScreen
          user={user}
          snap={snap}
          order={order}
          backLabel="กลับหน้าโต๊ะ"
          onBack={() => setView({ kind: 'tables' })}
          onDoneToTables={() => setView({ kind: 'tables' })}
        />
      )
    }
    return (
      <OrderScreen
        user={user}
        snap={snap}
        order={order}
        onBack={() => setView({ kind: 'tables' })}
        onPay={() => setView({ kind: 'payment', orderId: order.id, from: 'order' })}
      />
    )
  }

  if (view.kind === 'payment') {
    const order = snap.orders.find((o) => o.id === view.orderId)
    if (!order) {
      return (
        <section className="page">
          <p className="muted">ไม่พบบิลนี้</p>
          <button type="button" className="btn" onClick={() => setView({ kind: 'tables' })}>
            กลับหน้าโต๊ะ
          </button>
        </section>
      )
    }
    const isBackToOrder = view.from === 'order' && order.status === 'open'
    return (
      <PaymentScreen
        user={user}
        snap={snap}
        order={order}
        backLabel={isBackToOrder ? 'กลับหน้าบิล' : 'กลับบิลวันนี้'}
        onBack={() => {
          if (isBackToOrder) {
            setView({ kind: 'order', orderId: order.id })
          } else {
            setTablesTab('today')
            setView({ kind: 'tables' })
          }
        }}
        onDoneToTables={() => {
          setTablesTab('open')
          setView({ kind: 'tables' })
        }}
      />
    )
  }

  return (
    <TablesScreen
      user={user}
      device={device}
      snap={snap}
      tab={tablesTab}
      onTabChange={setTablesTab}
      onBackHome={onBackHome}
      onOpenOrder={(orderId) => setView({ kind: 'order', orderId })}
      onOpenReceipt={(orderId) => setView({ kind: 'payment', orderId, from: 'tables' })}
      onOpenShift={() => setView({ kind: 'shift' })}
    />
  )
}
