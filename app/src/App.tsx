import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState, type ReactNode } from 'react'
import { engine } from './core'
import { StatusBar } from './components/StatusBar'
import type { DeviceInfo, LocalUser } from './db/schema'
import { DeviceSetup } from './features/auth/DeviceSetup'
import { LockScreen } from './features/auth/LockScreen'
import { LoginFlow } from './features/auth/LoginFlow'
import { getDevice } from './features/auth/authService'
import { isConfigured } from './features/auth/clients'
import { StaffPage } from './features/staff/StaffPage'
import { SyncIssuesPage } from './features/sync/SyncIssuesPage'
import { useActiveUser, useActiveUserId, useDeviceUsers } from './hooks'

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
    const kick = () => engine.kick()
    window.addEventListener('online', kick)
    return () => {
      window.removeEventListener('online', kick)
      engine.stop()
    }
  }, [])

  useEffect(() => {
    if (activeId) setAdding(false)
  }, [activeId])

  if (users === undefined || device === undefined) {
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

type Page = 'home' | 'staff' | 'sync'

function Shell({ user, device }: { user: LocalUser; device: DeviceInfo }) {
  const [page, setPage] = useState<Page>('home')
  // Role checks here only hide buttons; the database enforces the real rules
  const isOwner = user.role === 'owner'

  return (
    <div className="shell">
      <StatusBar user={user} device={device} onShowIssues={() => setPage('sync')} />
      <main className="content">
        {page !== 'home' && (
          <button type="button" className="btn btn-back" onClick={() => setPage('home')}>
            ← กลับหน้าหลัก
          </button>
        )}
        {page === 'home' && (
          <section className="page">
            <h1>หน้าหลัก</h1>
            <div className="tile-grid">
              <Tile label="ขาย" note="ยังไม่เปิดใช้" />
              <Tile label="ครัว" note="ยังไม่เปิดใช้" />
              <Tile label="สต็อก" note="ยังไม่เปิดใช้" />
              <Tile label="รายงาน" note="ยังไม่เปิดใช้" />
              {isOwner && <Tile label="พนักงาน" note="เพิ่มคน รีเซ็ต PIN" onClick={() => setPage('staff')} />}
              <Tile label="สถานะการส่งข้อมูล" note="ดูรายการที่ยังไม่ส่ง" onClick={() => setPage('sync')} />
            </div>
          </section>
        )}
        {page === 'staff' && isOwner && <StaffPage user={user} />}
        {page === 'sync' && <SyncIssuesPage />}
      </main>
    </div>
  )
}

function Tile({ label, note, onClick }: { label: string; note: string; onClick?: () => void }) {
  return (
    <button type="button" className="tile" disabled={!onClick} onClick={onClick}>
      <span className="tile-label">{label}</span>
      <span className="tile-note">{note}</span>
    </button>
  )
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="centered">{children}</div>
}
