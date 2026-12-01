import { useLiveQuery } from 'dexie-react-hooks'
import { Icon } from '../../components/Icon'
import { db, engine } from '../../core'
import { clearBackoff, retryFailed } from '../../db/outbox'
import type { Role } from '../../db/schema'
import { useOnline, useSyncStatus, useUserName } from '../../hooks'

/** "13:14": hours and minutes only, seconds are noise here (brand.md §7) */
function hhmm(at: number | string): string {
  return new Date(at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false })
}

/**
 * State of the queue for everyone. Refused changes are handled by the owner on "ตรวจข้อมูล";
 * here staff only learn that nothing is lost (spec 6.3). A server only reads; a cashier may
 * resend everything when the owner is away. Nothing here is ever dropped.
 */
export function SyncIssuesPage({ role }: { role: Role }) {
  const online = useOnline()
  const sync = useSyncStatus()
  const failed = useLiveQuery(() => db.outbox.where('status').equals('failed').count(), []) ?? 0
  const pending = useLiveQuery(() => db.outbox.where('status').equals('pending').count(), []) ?? 0
  const authActorId = sync.problem?.kind === 'auth' ? sync.problem.actorId : undefined
  const authName = useUserName(authActorId)
  const authWho = authName || (authActorId && authName === null ? 'ผู้ใช้ที่ไม่อยู่ในเครื่องนี้' : 'ผู้ใช้')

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

      <div className="panel status-lines">
        <span className={online ? 'line line-ok' : 'line line-warn'}>
          <Icon name={online ? 'wifi' : 'wifi-off'} />
          {online ? 'เชื่อมต่ออินเทอร์เน็ตอยู่' : 'ออฟไลน์อยู่ ข้อมูลเก็บในเครื่องและจะส่งเองเมื่อกลับมาออนไลน์'}
        </span>
        <span className={pending > 0 ? 'line line-warn' : 'line'}>
          <Icon name="upload" />
          รอส่ง {pending} รายการ
        </span>
        {sync.lastSyncAt && (
          <span className="line muted">
            <Icon name="clock" />
            ซิงก์ล่าสุด {hhmm(sync.lastSyncAt)}
          </span>
        )}
        {sync.problem?.kind === 'auth' && (
          <p className="error">
            <Icon name="alert" />
            <span>
              {authWho} ต้องเข้าสู่ระบบใหม่ด้วยรหัสผ่าน
              ข้อมูลที่รอส่งจะค้างจนกว่าจะเข้าสู่ระบบ กด “สลับ” แล้วเลือก “เพิ่มผู้ใช้ในเครื่องนี้”
            </span>
          </p>
        )}
        {sync.problem?.kind === 'network' && online && <p className="muted">ติดต่อเซิร์ฟเวอร์ไม่ได้ชั่วคราว ระบบจะลองใหม่เอง</p>}
        <div>
          <button type="button" className="btn" disabled={!online || pending === 0} onClick={() => void sendNow()}>
            <Icon name="upload" />
            ส่งตอนนี้
          </button>
        </div>
      </div>

      {failed > 0 && (
        <div className="panel panel-warn">
          <p className="panel-warn-title">
            <Icon name="bell" />
            บางรายการรอเจ้าของร้านตรวจ
          </p>
          <p>ข้อมูลยังอยู่ในเครื่อง ไม่หาย เจ้าของร้านจะตรวจเอง ขายต่อได้ตามปกติ</p>
          {role !== 'server' && (
            <>
              <p className="panel-warn-note">ถ้าเจ้าของร้านไม่อยู่ ลองส่งใหม่ได้</p>
              <button type="button" className="btn btn-primary" disabled={!online} onClick={() => void retryAll()}>
                <Icon name="refresh" />
                ลองส่งใหม่ทั้งหมด
              </button>
            </>
          )}
        </div>
      )}
    </section>
  )
}
