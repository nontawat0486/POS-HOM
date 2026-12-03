import { useLiveQuery } from 'dexie-react-hooks'
import { useState, type FormEvent } from 'react'
import { Avatar, RoleChip } from '../../components/Brand'
import { Icon } from '../../components/Icon'
import { db } from '../../core'
import type { LocalUser, Profile } from '../../db/schema'
import { useOnline } from '../../hooks'
import { normalizeUsername } from '../../lib/username'
import {
  ROLE_LABEL,
  UserError,
  createStaff,
  resetStaffPin,
  validateCreateStaffInput,
  type CreatedStaff,
  type StaffRole,
} from '../auth/authService'

/** Secondary line in the staff list: full name and exact login username (no leading @). */
export function formatStaffDetails(p: Pick<Profile, 'first_name' | 'last_name' | 'username'>): string {
  const fullName = [p.first_name?.trim(), p.last_name?.trim()].filter(Boolean).join(' ')
  const loginUsername = p.username?.trim() ?? ''
  return [fullName, loginUsername].filter(Boolean).join(' · ')
}

/** Confirmation notice after creating staff, showing the exact login username (no leading @). */
export function formatStaffCreatedNotice(created: Pick<CreatedStaff, 'display_name' | 'username'>): string {
  return `เพิ่ม ${created.display_name} (ชื่อผู้ใช้: ${created.username}) แล้ว ให้เข้าสู่ระบบบนแท็บเล็ตด้วยชื่อผู้ใช้และรหัสผ่าน แล้วตั้ง PIN`
}

interface Props {
  user: LocalUser
}

/** Owner only. Creating staff and resetting a PIN require an internet connection. */
export function StaffPage({ user }: Props) {
  const online = useOnline()
  const staff =
    useLiveQuery(
      async () => (await db.profiles.toArray()).sort((a, b) => a.display_name.localeCompare(b.display_name, 'th')),
      [],
    ) ?? []

  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [role, setRole] = useState<StaffRole>('server')
  const [busy, setBusy] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [resetting, setResetting] = useState<string | null>(null)

  async function handleResetPin(targetUserId: string, staffName: string) {
    setBusy(true)
    setListError(null)
    setFormError(null)
    setNotice(null)
    try {
      await resetStaffPin(targetUserId)
      setResetting(null)
      setNotice(`รีเซ็ต PIN ของ ${staffName} แล้ว ครั้งต่อไปจะต้องตั้ง PIN ใหม่`)
    } catch (e) {
      setListError(e instanceof UserError ? e.message : 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setListError(null)
    setFormError(null)
    setNotice(null)

    const input = { firstName, lastName, displayName, username, password, role }
    const validationErr = validateCreateStaffInput(input)
    if (validationErr) {
      setFormError(validationErr)
      return
    }

    setBusy(true)
    try {
      const created = await createStaff(input)
      setFirstName('')
      setLastName('')
      setDisplayName('')
      setUsername('')
      setPassword('')
      setShowPassword(false)
      setNotice(formatStaffCreatedNotice(created))
    } catch (e) {
      setFormError(e instanceof UserError ? e.message : 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง')
    } finally {
      setBusy(false)
    }
  }

  const normalizedUsername = normalizeUsername(username)

  return (
    <section className="page">
      <h1>พนักงาน</h1>

      <ul className="staff-list">
        {staff.map((p) => {
          const details = formatStaffDetails(p)
          return (
            <li key={p.user_id}>
              <Avatar name={p.display_name} small />
              <div className="grow">
                <span className="nm">{p.display_name}</span>
                {details && <span className="muted">{details}</span>}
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
                    onClick={() => void handleResetPin(p.user_id, p.display_name)}
                  >
                    <Icon name="key" />
                    ยืนยันรีเซ็ต PIN
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setResetting(null)}>
                    ยกเลิก
                  </button>
                </div>
              ) : (
                <button type="button" className="btn" disabled={busy || !online} onClick={() => setResetting(p.user_id)}>
                  <Icon name="key" />
                  รีเซ็ต PIN
                </button>
              )}
            </li>
          )
        })}
      </ul>

      {notice && (
        <p className="notice">
          <Icon name="check" />
          {notice}
        </p>
      )}
      {listError && (
        <p className="error" role="alert">
          <Icon name="alert" />
          {listError}
        </p>
      )}

      <form className="panel form" noValidate onSubmit={(e) => void submit(e)}>
        <h2>เพิ่มพนักงาน</h2>
        <p className="muted">สร้างบัญชีให้พนักงานใหม่ที่นี่ พนักงานนำไปเข้าสู่ระบบครั้งแรกบนแท็บเล็ต แล้วตั้ง PIN ของตัวเอง</p>

        <div className="form-grid">
          <label className="field">
            ชื่อจริง
            <span className="input">
              <Icon name="user" />
              <input value={firstName} onChange={(e) => setFirstName(e.target.value)} />
            </span>
          </label>
          <label className="field">
            นามสกุล
            <span className="input">
              <Icon name="user" />
              <input value={lastName} onChange={(e) => setLastName(e.target.value)} />
            </span>
          </label>
        </div>

        <label className="field">
          ชื่อที่แสดงในแอป (ไม่บังคับ — ถ้าเว้นว่างจะใช้ชื่อจริง)
          <span className="input">
            <Icon name="user" />
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </span>
        </label>

        <label className="field">
          ชื่อผู้ใช้ (Username)
          <span className="input">
            <Icon name="user" />
            <input
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </span>
          <span className="field-hint">
            {normalizedUsername
              ? `ชื่อที่จะใช้เข้าสู่ระบบ: ${normalizedUsername}`
              : 'ใช้ตัวอักษรภาษาอังกฤษ a-z และตัวเลข 0-9 อย่างน้อย 3 ตัว'}
          </span>
        </label>

        <div className="field">
          <label htmlFor="staff-password">รหัสผ่านเริ่มต้น</label>
          <div className="input-row">
            <span className="input">
              <Icon name="lock" />
              <input
                id="staff-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </span>
            <button
              type="button"
              className="btn btn-soft"
              aria-pressed={showPassword}
              onClick={() => setShowPassword((v) => !v)}
            >
              <Icon name={showPassword ? 'eye-off' : 'eye'} />
              {showPassword ? 'ซ่อน' : 'แสดง'}
            </button>
          </div>
          <span className="field-hint">อย่างน้อย 6 ตัวอักษร</span>
        </div>

        <div className="choice">
          {(['server', 'cashier'] as const).map((r) => (
            <button key={r} type="button" className={role === r ? 'opt on' : 'opt'} aria-pressed={role === r} onClick={() => setRole(r)}>
              {role === r && <Icon name="check" />}
              {ROLE_LABEL[r]}
            </button>
          ))}
        </div>

        {formError && (
          <p className="error" role="alert">
            <Icon name="alert" />
            {formError}
          </p>
        )}

        <button className="btn btn-primary" disabled={busy || !online}>
          <Icon name="plus" />
          {busy ? 'กำลังเพิ่มพนักงาน…' : online ? 'เพิ่มพนักงาน' : 'ต้องออนไลน์ก่อน'}
        </button>
      </form>

      <p className="muted">คุณเข้าใช้ในชื่อ {user.display_name}</p>
    </section>
  )
}
