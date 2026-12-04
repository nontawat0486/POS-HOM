import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState, type ReactNode } from 'react'
import { db, engine } from './core'
import { Icon, type IconName } from './components/Icon'
import { Modal } from './components/Modal'
import { StatusBar } from './components/StatusBar'
import type { DeviceInfo, LocalUser } from './db/schema'
import { ChangePinDialog } from './features/auth/ChangePinDialog'
import { DeviceSetup } from './features/auth/DeviceSetup'
import { LockScreen } from './features/auth/LockScreen'
import { LoginFlow } from './features/auth/LoginFlow'
import { getDevice, lock } from './features/auth/authService'
import { isConfigured } from './features/auth/clients'
import { StaffPage } from './features/staff/StaffPage'
import { KdsPage } from './features/kds/KdsPage'
import { MenuPage } from './features/menu/MenuPage'
import { OrdersFlow } from './features/orders/OrdersFlow'
import { ReviewPage, type ReviewTab } from './features/review/ReviewPage'
import { useReviewCounts } from './features/review/useReview'
import { ReportsPage } from './features/reports/ReportsPage'
import { StockPage } from './features/stock/StockPage'
import { SyncIssuesPage } from './features/sync/SyncIssuesPage'
import { useActiveUser, useActiveUserId, useDeviceUsers } from './hooks'
import {
  IDLE_LOCK_META_KEY,
  IDLE_LOCK_OPTIONS,
  formatIdleLockLabel,
  formatIdleLockOption,
  normalizeIdleLockMinutes,
  setIdleLockMinutes,
  useIdleLock,
  type IdleLockMinutes,
} from './lib/idleLock'

export function App() {
  if (!isConfigured) {
    return (
      <Centered>
        <div className="card">
          <h1>ยังไม่ได้ตั้งค่าระบบ</h1>
          <p className="muted">
            ไม่พบ VITE_SUPABASE_URL และ VITE_SUPABASE_PUBLISHABLE_KEY ให้คัดลอก <code>.env.example</code> เป็น{' '}
            <code>.env.local</code> แล้วใส่ค่า จากนั้นเปิดแอปใหม่
          </p>
        </div>
      </Centered>
    )
  }
  return <Main />
}

function Main() {
  const activeId = useActiveUserId()
  const users = useDeviceUsers()
  const user = useActiveUser()
  // undefined = still loading, null = this tablet is not registered yet
  const device = useLiveQuery(async () => (await getDevice()) ?? null, [])
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    engine.start()
    const onOnline = () => {
      engine.refreshRealtime()
      engine.kick()
    }
    const onOffline = () => {
      engine.refreshRealtime()
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      engine.stop()
    }
  }, [])

  useEffect(() => {
    if (activeId) setAdding(false)
  }, [activeId])

  const ready = users !== undefined && device !== undefined
  const locked = ready && (!activeId || !user)

  useEffect(() => {
    if (locked && window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
    }
  }, [locked])

  if (!ready) {
    return (
      <Centered>
        <p className="muted">กำลังเปิด…</p>
      </Centered>
    )
  }

  if (!activeId || !user) {
    return (
      <Centered>
        {users.length === 0 || adding ? (
          <LoginFlow onCancel={users.length > 0 ? () => setAdding(false) : undefined} />
        ) : (
          <LockScreen users={users} onAddUser={() => setAdding(true)} />
        )}
      </Centered>
    )
  }

  if (!device) {
    return (
      <Centered>
        <DeviceSetup user={user} onDone={() => undefined} />
      </Centered>
    )
  }

  return <Shell user={user} device={device} />
}

type Page = 'home' | 'orders' | 'kds' | 'stock' | 'reports' | 'menu' | 'staff' | 'sync' | 'review'

const HASH_PAGES = new Set<Page>(['orders', 'kds', 'stock', 'reports', 'menu', 'staff', 'sync', 'review'])

function pageFromHash(hash: string): Page {
  const raw = hash.replace(/^#\/?/, '') as Page
  return HASH_PAGES.has(raw) ? raw : 'home'
}

function canAccessPage(page: Page, role: LocalUser['role']): boolean {
  const isOwner = role === 'owner'
  const isManager = isOwner || role === 'cashier'
  if (page === 'menu' || page === 'staff' || page === 'review') return isOwner
  if (page === 'stock' || page === 'reports') return isManager
  return true
}

function urlForPage(page: Page): string {
  const base = `${window.location.pathname}${window.location.search}`
  return page === 'home' ? base : `${base}#${page}`
}

function Shell({ user, device }: { user: LocalUser; device: DeviceInfo }) {
  const [page, setPage] = useState<Page>(() => {
    const initial = pageFromHash(window.location.hash)
    return canAccessPage(initial, user.role) ? initial : 'home'
  })
  const [editingMenu, setEditingMenu] = useState(false)
  const [reviewTab, setReviewTab] = useState<ReviewTab>('conflicts')
  const [showChangePin, setShowChangePin] = useState(false)
  const [showIdleSetting, setShowIdleSetting] = useState(false)
  const [homeNotice, setHomeNotice] = useState<string | null>(null)
  const review = useReviewCounts()
  const idleMinutesRaw = useLiveQuery(async () => (await db.meta.get(IDLE_LOCK_META_KEY))?.value, [])
  const idleMinutes = normalizeIdleLockMinutes(idleMinutesRaw)
  // Role checks here only hide buttons; the database enforces the real rules
  const isOwner = user.role === 'owner'
  const isManager = isOwner || user.role === 'cashier'
  const blocked = !canAccessPage(page, user.role)
  const activePage: Page = blocked ? 'home' : page

  // Auto-lock on inactivity; paused on KDS so kitchen/bar tablets stay unlocked while reading orders
  useIdleLock({ minutes: idleMinutes, disabled: activePage === 'kds', onLock: lock })

  function navigate(nextPage: Page) {
    const target: Page = canAccessPage(nextPage, user.role) ? nextPage : 'home'
    setPage(target)
    const desiredHash = target === 'home' ? '' : `#${target}`
    if (window.location.hash !== desiredHash) {
      window.history.pushState(null, '', urlForPage(target))
    }
  }

  useEffect(() => {
    const desiredHash = activePage === 'home' ? '' : `#${activePage}`
    if (window.location.hash && window.location.hash !== desiredHash) {
      window.history.replaceState(null, '', urlForPage(activePage))
    }
  }, [activePage])

  useEffect(() => {
    const syncFromUrl = () => {
      const fromHash = pageFromHash(window.location.hash)
      const allowed = canAccessPage(fromHash, user.role) ? fromHash : 'home'
      setPage(allowed)
      if (allowed !== fromHash) {
        window.history.replaceState(null, '', urlForPage('home'))
      }
    }
    window.addEventListener('popstate', syncFromUrl)
    window.addEventListener('hashchange', syncFromUrl)
    return () => {
      window.removeEventListener('popstate', syncFromUrl)
      window.removeEventListener('hashchange', syncFromUrl)
    }
  }, [user.role])

  useEffect(() => {
    if (blocked) setPage('home')
  }, [blocked])

  useEffect(() => {
    if (activePage !== 'menu') setEditingMenu(false)
    if (activePage !== 'home') {
      setShowChangePin(false)
      setShowIdleSetting(false)
      setHomeNotice(null)
    }
  }, [activePage])

  // Opens the tab that has something; conflicts first when both do (spec 3.1)
  function openReview() {
    setReviewTab(review.conflictBills > 0 || review.failedGroups === 0 ? 'conflicts' : 'failed')
    navigate('review')
  }

  async function selectIdleMinutes(minutes: IdleLockMinutes) {
    if (!isManager) return
    await setIdleLockMinutes(db, minutes)
    setShowIdleSetting(false)
    setHomeNotice(minutes === 0 ? 'ปิดการล็อกอัตโนมัติแล้ว' : `ตั้งล็อกอัตโนมัติเป็น ${minutes} นาทีแล้ว`)
  }

  return (
    <div className="shell">
      <StatusBar user={user} device={device} onShowIssues={() => navigate('sync')} onShowReview={openReview} />
      <main className="content">
        {activePage !== 'home' &&
          activePage !== 'orders' &&
          activePage !== 'kds' &&
          activePage !== 'stock' &&
          activePage !== 'reports' &&
          !(activePage === 'menu' && editingMenu) && (
            <div className="page">
              <button type="button" className="btn btn-back" onClick={() => navigate('home')}>
                <Icon name="left" />
                กลับหน้าหลัก
              </button>
            </div>
          )}
        {activePage === 'home' && (
          <section className="page">
            <h1>หน้าหลัก</h1>
            <div className="tile-grid">
              <Tile icon="bag" label="ขายหน้าร้าน" note="โต๊ะ ออเดอร์ ชำระเงิน ปิดกะ" onClick={() => navigate('orders')} />
              <Tile
                icon="utensils"
                label="จอครัว/บาร์"
                note={isOwner ? 'คิวอาหาร เครื่องดื่ม ตั้งค่าสถานี' : 'คิวอาหารและเครื่องดื่ม'}
                onClick={() => navigate('kds')}
              />
              {isManager && (
                <Tile
                  icon="box"
                  label="สต็อก"
                  note="ยอดคงเหลือ รับซื้อเข้า นับสต็อก ของเสีย"
                  onClick={() => navigate('stock')}
                />
              )}
              {isManager && (
                <Tile
                  icon="chart"
                  label={isOwner ? 'รายงาน' : 'สรุปกะ'}
                  note={isOwner ? 'ยอดขาย กำไร สต็อก ยกเลิก/ส่วนลด' : 'สรุปกะและยอดรับชำระ'}
                  onClick={() => navigate('reports')}
                />
              )}
              {isOwner && <Tile icon="book" label="จัดการเมนู" note="เมนู หมวดหมู่ ตัวเลือก สูตร" onClick={() => navigate('menu')} />}
              {isOwner && <Tile icon="users" label="พนักงาน" note="เพิ่มคน รีเซ็ต PIN" onClick={() => navigate('staff')} />}
              {isOwner && (
                <Tile
                  icon="clip"
                  label="ตรวจข้อมูล"
                  note="บิลที่แก้ซ้อนกัน · รายการส่งไม่ผ่าน"
                  badge={review.total}
                  onClick={openReview}
                />
              )}
              <Tile icon="upload" label="สถานะการส่งข้อมูล" note="ดูรายการที่ยังไม่ส่ง" onClick={() => navigate('sync')} />
            </div>
            {homeNotice && (
              <p className="notice home-notice" role="status">
                <Icon name="check" />
                {homeNotice}
              </p>
            )}
            <div className="panel home-tools">
              <div className="home-tools-info">
                <Icon name="settings" />
                <span>ตั้งค่าบัญชีและเครื่องนี้</span>
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setHomeNotice(null)
                    setShowChangePin(true)
                  }}
                >
                  <Icon name="key" />
                  เปลี่ยน PIN
                </button>
                {isManager && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setHomeNotice(null)
                      setShowIdleSetting(true)
                    }}
                  >
                    <Icon name="clock" />
                    {formatIdleLockLabel(idleMinutes)}
                  </button>
                )}
              </div>
            </div>
          </section>
        )}
        {showChangePin && (
          <ChangePinDialog
            user={user}
            onClose={() => setShowChangePin(false)}
            onSuccess={(msg) => {
              setShowChangePin(false)
              setHomeNotice(msg)
            }}
          />
        )}
        {isManager && showIdleSetting && (
          <IdleLockDialog
            current={idleMinutes}
            onSelect={(m) => void selectIdleMinutes(m)}
            onClose={() => setShowIdleSetting(false)}
          />
        )}
        {activePage === 'orders' && <OrdersFlow user={user} device={device} onBackHome={() => navigate('home')} />}
        {activePage === 'kds' && <KdsPage user={user} onBackHome={() => navigate('home')} />}
        {activePage === 'stock' && isManager && <StockPage user={user} onBackHome={() => navigate('home')} />}
        {activePage === 'reports' && isManager && <ReportsPage user={user} onBackHome={() => navigate('home')} />}
        {activePage === 'menu' && isOwner && <MenuPage user={user} onEditingChange={setEditingMenu} />}
        {activePage === 'staff' && isOwner && <StaffPage user={user} />}
        {activePage === 'sync' && <SyncIssuesPage role={user.role} />}
        {activePage === 'review' && isOwner && <ReviewPage key={reviewTab} user={user} device={device} initialTab={reviewTab} />}
      </main>
    </div>
  )
}

/**
 * A tile with no action is not open yet: dashed border, lock icon and the words "ยังไม่เปิดใช้"
 * instead of faded text (brand.md §6). A badge turns the tile to the warning colour.
 */
function Tile({
  icon,
  label,
  note,
  badge,
  onClick,
}: {
  icon: IconName
  label: string
  note?: string
  badge?: number
  onClick?: () => void
}) {
  const alert = (badge ?? 0) > 0
  const off = !onClick
  return (
    <button type="button" className={off ? 'tile off' : alert ? 'tile alert' : 'tile'} disabled={off} onClick={onClick}>
      {alert && <span className="tile-badge">{badge}</span>}
      <span className="tile-ico">
        <Icon name={icon} size={30} />
      </span>
      <span className="tile-label">{label}</span>
      {off ? (
        <span className="tile-note">
          <Icon name="lock" size={18} />
          ยังไม่เปิดใช้
        </span>
      ) : (
        <span className="tile-note">{note}</span>
      )}
    </button>
  )
}

function IdleLockDialog({
  current,
  onSelect,
  onClose,
}: {
  current: IdleLockMinutes
  onSelect: (minutes: IdleLockMinutes) => void
  onClose: () => void
}) {
  return (
    <Modal ariaLabel="ตั้งเวลาล็อกอัตโนมัติ" onClose={onClose}>
      <h2>
        <Icon name="clock" size={28} />
        ล็อกอัตโนมัติเมื่อไม่ได้ใช้งาน
      </h2>
      <p className="muted">เครื่องจะล็อกหน้าจอเมื่อไม่มีการแตะตามเวลาที่เลือก (ไม่ล็อกขณะเปิดจอครัว/บาร์)</p>
      <div className="idle-options">
        {IDLE_LOCK_OPTIONS.map((m) => (
          <button
            key={m}
            type="button"
            className={current === m ? 'opt on' : 'opt'}
            aria-pressed={current === m}
            onClick={() => onSelect(m)}
          >
            {current === m && <Icon name="check" />}
            {formatIdleLockOption(m)}
          </button>
        ))}
      </div>
      <div className="dialog-foot">
        <button type="button" className="btn" onClick={onClose}>
          ยกเลิก
        </button>
      </div>
    </Modal>
  )
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="centered">{children}</div>
}
