import { useLiveQuery } from 'dexie-react-hooks'
import { useState, type FormEvent } from 'react'
import { Avatar, RoleChip } from '../../components/Brand'
import { Icon } from '../../components/Icon'
import { db } from '../../core'
import type { LocalUser, Role } from '../../db/schema'
import { useOnline } from '../../hooks'
import { ROLE_LABEL, UserError, addStaff, resetStaffPin } from '../auth/authService'

interface Props {
  user: LocalUser
}

/** Owner only. Adding staff and resetting a PIN need the internet. */
export function StaffPage({ user }: Props) {
  const online = useOnline()
  const staff =
    useLiveQuery(
      async () => (await db.profiles.toArray()).sort((a, b) => a.display_name.localeCompare(b.display_name, 'th')),
      [],
    ) ?? []
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('server')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [resetting, setResetting] = useState<string | null>(null)

  async function run(fn: () => Promise<void>, done: string) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await fn()
      setNotice(done)
    } catch (e) {
      setError(e instanceof UserError ? e.message : 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void run(async () => {
      await addStaff(email, name, role)
      setEmail('')
      setName('')
    }, `เพิ่ม ${name.trim()} แล้ว ให้เข้าสู่ระบบบนแท็บเล็ตด้วยอีเมลและรหัสผ่าน แล้วตั้ง PIN`)
  }

  return (
    <section className="page">
      <h1>พนักงาน</h1>

      <ul className="staff-list">
        {staff.map((p) => (
          <li key={p.user_id}>
            <Avatar name={p.display_name} small />
            <div className="grow">
              <span className="nm">{p.display_name}</span>
              <span>
                <RoleChip role={p.role} />
                {!p.active && <span className="muted"> · ปิดการใช้งาน</span>}
              </span>
            </div>
            {resetting === p.user_id ? (
              <div className="row">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy || !online}
                  onClick={() =>
                    void run(async () => {
                      await resetStaffPin(p.user_id)
                      setResetting(null)
                    }, `รีเซ็ต PIN ของ ${p.display_name} แล้ว ครั้งต่อไปจะต้องตั้ง PIN ใหม่`)
                  }
                >
                  <Icon name="key" />
                  ยืนยันรีเซ็ต PIN
                </button>
                <button type="button" className="btn" onClick={() => setResetting(null)}>
                  ยกเลิก
                </button>
              </div>
            ) : (
              <button type="button" className="btn" disabled={!online} onClick={() => setResetting(p.user_id)}>
                <Icon name="key" />
                รีเซ็ต PIN
              </button>
            )}
          </li>
        ))}
      </ul>

      {notice && (
        <p className="notice">
          <Icon name="check" />
          {notice}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          <Icon name="alert" />
          {error}
        </p>
      )}

      <form className="panel form" onSubmit={submit}>
        <h2>เพิ่มพนักงาน</h2>
        <p className="muted">
          ขั้นแรกสร้างบัญชี (อีเมล + รหัสผ่าน) ที่ Supabase Dashboard &gt; Authentication &gt; Users แล้วกรอกอีเมลเดียวกันที่นี่
        </p>
        <label className="field">
          อีเมลของบัญชี
          <span className="input">
            <Icon name="mail" />
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </span>
        </label>
        <label className="field">
          ชื่อที่แสดง
          <span className="input">
            <Icon name="user" />
            <input required value={name} onChange={(e) => setName(e.target.value)} />
          </span>
        </label>
        <div className="choice">
          {(['server', 'cashier'] as const).map((r) => (
            <button key={r} type="button" className={role === r ? 'opt on' : 'opt'} aria-pressed={role === r} onClick={() => setRole(r)}>
              {role === r && <Icon name="check" />}
              {ROLE_LABEL[r]}
            </button>
          ))}
        </div>
        <button className="btn btn-primary" disabled={busy || !online}>
          <Icon name="plus" />
          {online ? 'เพิ่มพนักงาน' : 'ต้องออนไลน์ก่อน'}
        </button>
      </form>

      <p className="muted">คุณเข้าใช้ในชื่อ {user.display_name}</p>
    </section>
  )
}
