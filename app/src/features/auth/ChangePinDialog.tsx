import { useEffect, useState } from 'react'
import { Icon } from '../../components/Icon'
import { PinPad } from '../../components/PinPad'
import type { LocalUser } from '../../db/schema'
import { useOnline } from '../../hooks'
import { UserError, setPin } from './authService'

interface Props {
  user: LocalUser
  onClose: () => void
  onSuccess: (notice: string) => void
}

type Stage =
  | { name: 'old' }
  | { name: 'new'; oldPin: string }
  | { name: 'confirm'; oldPin: string; first: string }

/** 3-step self-service PIN change dialog (online only). */
export function ChangePinDialog({ user, onClose, onSuccess }: Props) {
  const online = useOnline()
  const [stage, setStage] = useState<Stage>({ name: 'old' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  async function submitConfirm(pin: string) {
    if (stage.name !== 'confirm') return
    if (pin !== stage.first) {
      setError('PIN สองครั้งไม่ตรงกัน ลองใหม่')
      setStage({ name: 'new', oldPin: stage.oldPin })
      return
    }
    if (!navigator.onLine) {
      setError('ต้องออนไลน์เพื่อเปลี่ยน PIN')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await setPin(user.user_id, pin, stage.oldPin)
      onSuccess('เปลี่ยน PIN เรียบร้อยแล้ว')
    } catch (e) {
      const msg = e instanceof UserError ? e.message : 'เปลี่ยน PIN ไม่สำเร็จ ลองใหม่'
      setError(msg)
      if (msg === 'PIN เดิมไม่ถูกต้อง') {
        setStage({ name: 'old' })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog dialog-pin t-center" role="dialog" aria-modal="true" aria-label="เปลี่ยน PIN">
        {!online ? (
          <>
            <h2>
              <Icon name="wifi-off" size={28} />
              เปลี่ยน PIN
            </h2>
            <div className="warnbox" role="alert">
              <Icon name="alert" />
              <span>ต้องออนไลน์เพื่อเปลี่ยน PIN</span>
            </div>
            <p className="muted" style={{ marginTop: 12 }}>
              เชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่อีกครั้ง
            </p>
            <div className="dialog-foot">
              <button type="button" className="btn btn-primary" onClick={onClose}>
                ปิด
              </button>
            </div>
          </>
        ) : stage.name === 'old' ? (
          <PinPad
            key="old"
            title="ใส่ PIN เดิม"
            hint="ใส่ PIN ที่ใช้อยู่ตอนนี้"
            error={error}
            busy={busy}
            cancelLabel="ยกเลิก"
            onCancel={onClose}
            onSubmit={(pin) => {
              setError(null)
              setStage({ name: 'new', oldPin: pin })
            }}
          />
        ) : stage.name === 'new' ? (
          <PinPad
            key="new"
            title="ตั้ง PIN ใหม่"
            hint="ตัวเลข 4 ถึง 6 หลัก ห้ามบอกคนอื่น"
            error={error}
            busy={busy}
            cancelLabel="ย้อนกลับ"
            onCancel={() => {
              setError(null)
              setStage({ name: 'old' })
            }}
            onSubmit={(pin) => {
              setError(null)
              setStage({ name: 'confirm', oldPin: stage.oldPin, first: pin })
            }}
          />
        ) : (
          <PinPad
            key="confirm"
            title="ยืนยัน PIN ใหม่"
            hint="ใส่ PIN ใหม่อีกครั้งเพื่อยืนยัน"
            error={error}
            busy={busy}
            cancelLabel="ตั้ง PIN ใหม่"
            onCancel={() => {
              setError(null)
              setStage({ name: 'new', oldPin: stage.oldPin })
            }}
            onSubmit={(pin) => void submitConfirm(pin)}
          />
        )}
      </div>
    </div>
  )
}
