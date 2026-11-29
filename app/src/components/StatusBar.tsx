import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../core'
import type { DeviceInfo, LocalUser } from '../db/schema'
import { ROLE_LABEL, lock } from '../features/auth/authService'
import { useOnline, useSyncStatus } from '../hooks'

interface Props {
  user: LocalUser
  device: DeviceInfo
  onShowIssues: () => void
}

/** Always visible: connection, unsent changes, who is using the tablet */
export function StatusBar({ user, device, onShowIssues }: Props) {
  const online = useOnline()
  const sync = useSyncStatus()
  const pending = useLiveQuery(() => db.outbox.where('status').equals('pending').count(), []) ?? 0
  const failed = useLiveQuery(() => db.outbox.where('status').equals('failed').count(), []) ?? 0
  const store = useLiveQuery(() => db.stores.get(user.store_id), [user.store_id])
  const blockedUser = useLiveQuery(
    async () => (sync.problem?.kind === 'auth' && sync.problem.actorId ? db.local_users.get(sync.problem.actorId) : undefined),
    [sync.problem?.kind, sync.problem?.actorId],
  )

  return (
    <header className="statusbar">
      <div className="sb-group">
        <strong className="sb-store">{store?.name ?? 'POS'}</strong>
        <span className="pill">เครื่อง {device.code}</span>
      </div>

      <div className="sb-group">
        <span className={online ? 'pill pill-ok' : 'pill pill-warn'}>
          <span className="led" />
          {online ? 'ออนไลน์' : 'ออฟไลน์ (ขายต่อได้)'}
        </span>
        <span className={pending > 0 ? 'pill pill-warn' : 'pill'}>
          {pending > 0 ? `รอส่ง ${pending} รายการ` : 'ส่งข้อมูลครบแล้ว'}
        </span>
        {failed > 0 && (
          <button type="button" className="pill pill-bad" onClick={onShowIssues}>
            ส่งไม่ผ่าน {failed} รายการ · แตะเพื่อดู
          </button>
        )}
        {sync.problem?.kind === 'auth' && (
          <button type="button" className="pill pill-bad" onClick={onShowIssues}>
            {blockedUser ? `${blockedUser.display_name} ต้องเข้าสู่ระบบใหม่` : 'ต้องเข้าสู่ระบบใหม่'}
          </button>
        )}
      </div>

      <div className="sb-group">
        <span className="sb-user">
          {user.display_name}
          <small>{ROLE_LABEL[user.role]}</small>
        </span>
        <button type="button" className="btn btn-small" onClick={lock}>
          สลับผู้ใช้
        </button>
      </div>
    </header>
  )
}
