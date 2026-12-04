import { useEffect, useState } from 'react'
import { Avatar, Logo, RoleChip } from '../../components/Brand'
import { Icon } from '../../components/Icon'
import { PinPad } from '../../components/PinPad'
import type { LocalUser } from '../../db/schema'
import { session } from '../../core'
import { ROLE_LABEL, UserError, removeUserFromDevice, setPin, unlock } from './authService'
import { ConfirmDialog } from '../menu/ConfirmDialog'

interface Props {
  users: LocalUser[]
  onAddUser: () => void
}

const MAX_TRIES = 5
const WAIT_SECONDS = 30

type Stage = { name: 'pin' } | { name: 'new' } | { name: 'confirm'; first: string }

/** Pick your name, then enter your PIN. Works offline. */
export function LockScreen({ users, onAddUser }: Props) {
  const [picked, setPicked] = useState<LocalUser | null>(null)
  const [stage, setStage] = useState<Stage>({ name: 'pin' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tries, setTries] = useState(0)
  const [waitLeft, setWaitLeft] = useState(0)
  const [managing, setManaging] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<LocalUser | null>(null)
  const [manageBusy, setManageBusy] = useState(false)
  const [manageError, setManageError] = useState<string | null>(null)
  const [manageNotice, setManageNotice] = useState<string | null>(null)

  useEffect(() => {
    if (waitLeft <= 0) return
    const t = setTimeout(() => setWaitLeft((s) => s - 1), 1000)
    return () => clearTimeout(t)
  }, [waitLeft])

  function back() {
    setPicked(null)
    setStage({ name: 'pin' })
    setError(null)
  }

  async function handleRemoveUser(target: LocalUser) {
    setManageBusy(true)
    setManageError(null)
    setManageNotice(null)
    try {
      await removeUserFromDevice(target.user_id)
      setRemoveTarget(null)
      setManageNotice(`นำ ${target.display_name} ออกจากเครื่องนี้แล้ว`)
    } catch (e) {
      setRemoveTarget(null)
      setManageError(e instanceof UserError ? e.message : 'นำผู้ใช้ออกจากเครื่องไม่สำเร็จ')
    } finally {
      setManageBusy(false)
    }
  }

  if (!picked) {
    return (
      <div className="stack">
        <Logo width={240} />
        <div className="card wide t-center">
          <h1>{managing ? 'จัดการผู้ใช้บนเครื่องนี้' : 'ใครกำลังใช้เครื่อง'}</h1>
          <p className="muted">
            {managing
              ? 'แตะ “นำออกจากเครื่อง” เพื่อเอาชื่อผู้ใช้ออกจากแท็บเล็ตนี้ (ไม่ลบบัญชีในร้าน)'
              : 'แตะชื่อของคุณ'}
          </p>
          {managing && manageNotice && (
            <p className="notice" role="status">
              <Icon name="check" />
              {manageNotice}
            </p>
          )}
          {managing && manageError && (
            <p className="error" role="alert">
              <Icon name="alert" />
              {manageError}
            </p>
          )}
          <div className="user-grid">
            {users.map((u) =>
              managing ? (
                <div key={u.user_id} className="user-tile user-tile-manage">
                  <Avatar name={u.display_name} />
                  <span className="user-name">{u.display_name}</span>
                  <RoleChip role={u.role} />
                  <button
                    type="button"
                    className="btn btn-danger-outline"
                    disabled={manageBusy}
                    onClick={() => {
                      setManageError(null)
                      setRemoveTarget(u)
                    }}
                  >
                    <Icon name="trash" />
                    นำออกจากเครื่อง
                  </button>
                </div>
              ) : (
                <button key={u.user_id} type="button" className="user-tile" onClick={() => setPicked(u)}>
                  <Avatar name={u.display_name} />
                  <span className="user-name">{u.display_name}</span>
                  <RoleChip role={u.role} />
                </button>
              ),
            )}
          </div>
          {managing ? (
            <div className="row lock-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={manageBusy}
                onClick={() => {
                  setManaging(false)
                  setManageError(null)
                  setManageNotice(null)
                }}
              >
                <Icon name="check" />
                เสร็จสิ้น
              </button>
            </div>
          ) : (
            <div className="row lock-actions">
              <button type="button" className="btn btn-link" onClick={onAddUser}>
                <Icon name="plus" />
                เพิ่มผู้ใช้ในเครื่องนี้
              </button>
              <button
                type="button"
                className="btn btn-soft"
                onClick={() => {
                  setManaging(true)
                  setManageError(null)
                  setManageNotice(null)
                }}
              >
                <Icon name="users" />
                จัดการผู้ใช้บนเครื่องนี้
              </button>
            </div>
          )}
        </div>
        {removeTarget && (
          <ConfirmDialog
            title={`นำ ${removeTarget.display_name} ออกจากเครื่อง?`}
            body="จะต้องใช้ชื่อผู้ใช้และรหัสผ่านเข้าสู่ระบบใหม่หากต้องการกลับมาใช้เครื่องนี้"
            confirmLabel="ยืนยันนำออกจากเครื่อง"
            busy={manageBusy}
            onCancel={() => setRemoveTarget(null)}
            onConfirm={() => void handleRemoveUser(removeTarget)}
          />
        )}
      </div>
    )
  }

  const user = picked

  async function submitPin(pin: string) {
    setBusy(true)
    setError(null)
    try {
      const status = await unlock(user.user_id, pin)
      if (status === 'ok') return
      if (status === 'unset') {
        // The owner reset this PIN: choose a new one
        setStage({ name: 'new' })
      } else if (status === 'locked') {
        setError('ใส่ PIN ผิดหลายครั้ง รอ 5 นาทีแล้วลองใหม่')
      } else if (status === 'no_profile') {
        setError('ไม่พบผู้ใช้นี้ ให้เข้าสู่ระบบใหม่ด้วยรหัสผ่าน')
      } else {
        const n = tries + 1
        if (n >= MAX_TRIES) {
          setTries(0)
          setWaitLeft(WAIT_SECONDS)
          setError(null)
        } else {
          setTries(n)
          setError(`PIN ไม่ถูกต้อง (ครั้งที่ ${n} จาก ${MAX_TRIES})`)
        }
      }
    } finally {
      setBusy(false)
    }
  }

  async function saveNewPin(pin: string) {
    setBusy(true)
    setError(null)
    try {
      await setPin(user.user_id, pin)
      session.set(user.user_id)
    } catch (e) {
      setError(e instanceof UserError ? e.message : 'ตั้ง PIN ไม่สำเร็จ ลองใหม่')
      setStage({ name: 'new' })
    } finally {
      setBusy(false)
    }
  }

  if (waitLeft > 0) {
    return (
      <div className="card t-center">
        <h1>ใส่ PIN ผิด {MAX_TRIES} ครั้ง</h1>
        <p className="big-number">{waitLeft}</p>
        <p className="muted">รออีก {waitLeft} วินาทีแล้วลองใหม่</p>
        <button type="button" className="btn btn-link" onClick={back}>
          ย้อนกลับ
        </button>
      </div>
    )
  }

  if (stage.name === 'new') {
    return (
      <div className="card t-center pin-card">
        <PinPad
          key="new"
          title="ตั้ง PIN ใหม่"
          hint="PIN เดิมถูกรีเซ็ตแล้ว ตั้งตัวเลข 4 ถึง 6 หลัก"
          error={error}
          busy={busy}
          onCancel={back}
          onSubmit={(pin) => {
            setError(null)
            setStage({ name: 'confirm', first: pin })
          }}
        />
      </div>
    )
  }

  if (stage.name === 'confirm') {
    const { first } = stage
    return (
      <div className="card t-center pin-card">
        <PinPad
          key="confirm"
          title="ใส่ PIN อีกครั้ง"
          hint="เพื่อยืนยันว่าพิมพ์ถูก"
          error={error}
          busy={busy}
          onCancel={back}
          onSubmit={(pin) => {
            if (pin !== first) {
              setError('PIN สองครั้งไม่ตรงกัน ลองใหม่')
              setStage({ name: 'new' })
            } else void saveNewPin(pin)
          }}
        />
      </div>
    )
  }

  return (
    <div className="card t-center pin-card">
      <PinPad
        key="pin"
        lead={<Avatar name={user.display_name} />}
        title={user.display_name}
        hint={`${ROLE_LABEL[user.role]} · ใส่ PIN`}
        error={error}
        busy={busy}
        onCancel={back}
        cancelLabel="ไม่ใช่ฉัน"
        onSubmit={(pin) => void submitPin(pin)}
      />
    </div>
  )
}
