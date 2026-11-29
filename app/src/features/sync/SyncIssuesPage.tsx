import { useLiveQuery } from 'dexie-react-hooks'
import { db, engine } from '../../core'
import { clearBackoff, retryFailed } from '../../db/outbox'
import { useOnline, useSyncStatus } from '../../hooks'

const TABLE_LABEL: Record<string, string> = {
  orders: 'บิล',
  order_lines: 'รายการในบิล',
  order_line_modifiers: 'ตัวเลือกของรายการ',
  payments: 'การรับชำระ',
  stock_movements: 'การเคลื่อนไหวสต็อก',
  audit_log: 'บันทึกการแก้ไข',
  devices: 'เครื่อง',
  print_jobs: 'งานพิมพ์',
  cash_shifts: 'กะ',
}

/** Changes the server refused, plus the state of the queue. Nothing here is ever dropped silently. */
export function SyncIssuesPage() {
  const online = useOnline()
  const sync = useSyncStatus()
  const failed = useLiveQuery(() => db.outbox.where('status').equals('failed').toArray(), []) ?? []
  const pending = useLiveQuery(() => db.outbox.where('status').equals('pending').count(), []) ?? 0
  const users = useLiveQuery(() => db.local_users.toArray(), []) ?? []
  const nameOf = (id: string) => users.find((u) => u.user_id === id)?.display_name ?? 'ผู้ใช้ที่ไม่อยู่ในเครื่องนี้'

  async function retryAll() {
    await retryFailed(db)
    await clearBackoff(db)
    engine.kick()
  }

  async function sendNow() {
    await clearBackoff(db)
    engine.kick()
  }

  return (
    <section className="page">
      <h1>สถานะการส่งข้อมูล</h1>

      <div className="panel">
        <p>
          {online ? 'เชื่อมต่ออินเทอร์เน็ตอยู่' : 'ออฟไลน์อยู่ ข้อมูลเก็บในเครื่องและจะส่งเองเมื่อกลับมาออนไลน์'}
          {' · '}รอส่ง {pending} รายการ
          {sync.lastSyncAt && ` · ซิงก์ล่าสุด ${new Date(sync.lastSyncAt).toLocaleTimeString('th-TH')}`}
        </p>
        {sync.problem?.kind === 'auth' && (
          <p className="error">
            {sync.problem.actorId ? nameOf(sync.problem.actorId) : 'ผู้ใช้'} ต้องเข้าสู่ระบบใหม่ด้วยรหัสผ่าน
            ข้อมูลที่รอส่งจะค้างจนกว่าจะเข้าสู่ระบบ กด “สลับผู้ใช้” แล้วเลือก “เพิ่มผู้ใช้ในเครื่องนี้”
          </p>
        )}
        {sync.problem?.kind === 'network' && online && <p className="muted">ติดต่อเซิร์ฟเวอร์ไม่ได้ชั่วคราว ระบบจะลองใหม่เอง</p>}
        <button type="button" className="btn" disabled={!online || pending === 0} onClick={() => void sendNow()}>
          ส่งตอนนี้
        </button>
      </div>

      <h2>รายการที่เซิร์ฟเวอร์ไม่รับ ({failed.length})</h2>
      {failed.length === 0 ? (
        <p className="muted">ไม่มี</p>
      ) : (
        <>
          <p className="muted">ข้อมูลยังอยู่ในเครื่อง แจ้งเจ้าของร้านให้ตรวจสอบ แล้วกดลองส่งใหม่</p>
          <ul className="issue-list">
            {failed.map((e) => (
              <li key={e.seq}>
                <strong>{TABLE_LABEL[e.table] ?? e.table}</strong>
                <span className="muted">
                  โดย {nameOf(e.actor_id)} · {new Date(e.created_at).toLocaleString('th-TH')}
                </span>
                <code>{e.last_error}</code>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-primary" disabled={!online} onClick={() => void retryAll()}>
            ลองส่งใหม่ทั้งหมด
          </button>
        </>
      )}
    </section>
  )
}
