import { useState, type FormEvent } from 'react'
import { Logo } from '../../components/Brand'
import { Icon } from '../../components/Icon'
import { PinPad } from '../../components/PinPad'
import type { Profile } from '../../db/schema'
import { UserError, bootstrapStore, cancelLogin, completeLogin, hasPin, setPin, signIn, verifyPinRemote } from './authService'

type Step =
  | { name: 'password' }
  | { name: 'store'; userId: string }
  | { name: 'pin-enter'; profile: Profile }
  | { name: 'pin-new'; profile: Profile }
  | { name: 'pin-confirm'; profile: Profile; first: string }

interface Props {
  /** Shown when other users already exist on this tablet */
  onCancel?: () => void
}

const message = (e: unknown) => (e instanceof UserError ? e.message : 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง')

/** First login of a user on this tablet: password, then (new store), then PIN */
export function LoginFlow({ onCancel }: Props) {
  const [step, setStep] = useState<Step>({ name: 'password' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [storeName, setStoreName] = useState('')
  const [displayName, setDisplayName] = useState('')

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  async function afterProfile(profile: Profile) {
    setStep((await hasPin(profile.user_id)) ? { name: 'pin-enter', profile } : { name: 'pin-new', profile })
  }

  function restart(userId: string) {
    void cancelLogin(userId)
    setError(null)
    setPassword('')
    setStep({ name: 'password' })
  }

  if (step.name === 'password') {
    const submit = (e: FormEvent) => {
      e.preventDefault()
      void run(async () => {
        const { userId, profile } = await signIn(identifier, password)
        if (profile) await afterProfile(profile)
        else setStep({ name: 'store', userId })
      })
    }
    return (
      <div className="stack">
      <Logo width={180} />
      <form className="card form" onSubmit={submit}>
        <h1>เข้าสู่ระบบ</h1>
        <p className="muted">ใช้ครั้งแรกบนเครื่องนี้เท่านั้น ครั้งต่อไปใช้ PIN</p>
        <label className="field">
          ชื่อผู้ใช้ หรือ อีเมล
          <span className="input">
            <Icon name="user" />
            <input
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
            />
          </span>
        </label>
        <label className="field">
          รหัสผ่าน
          <span className="input">
            <Icon name="lock" />
            <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </span>
        </label>
        <p className="error" role="alert">
          {error ?? ' '}
        </p>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'กำลังเข้าสู่ระบบ…' : 'เข้าสู่ระบบ'}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-link" disabled={busy} onClick={onCancel}>
            ย้อนกลับ
          </button>
        )}
      </form>
      </div>
    )
  }

  if (step.name === 'store') {
    const submit = (e: FormEvent) => {
      e.preventDefault()
      void run(async () => afterProfile(await bootstrapStore(step.userId, storeName, displayName)))
    }
    return (
      <div className="stack">
      <Logo width={180} />
      <form className="card form" onSubmit={submit}>
        <h1>บัญชีนี้ยังไม่อยู่ในร้านใด</h1>
        <p className="muted">
          ถ้าคุณเป็นพนักงาน ให้เจ้าของร้านเพิ่มคุณที่เมนู “พนักงาน” ก่อน แล้วเข้าสู่ระบบใหม่
          <br />
          ถ้าคุณเป็นเจ้าของและยังไม่มีร้าน กรอกด้านล่างเพื่อสร้างร้าน
        </p>
        <label className="field">
          ชื่อร้าน
          <span className="input">
            <input required value={storeName} onChange={(e) => setStoreName(e.target.value)} />
          </span>
        </label>
        <label className="field">
          ชื่อของคุณ (ที่แสดงในระบบ)
          <span className="input">
            <input required value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </span>
        </label>
        <p className="error" role="alert">
          {error ?? ' '}
        </p>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'กำลังสร้างร้าน…' : 'สร้างร้านและเป็นเจ้าของ'}
        </button>
        <button type="button" className="btn btn-link" disabled={busy} onClick={() => restart(step.userId)}>
          ย้อนกลับ
        </button>
      </form>
      </div>
    )
  }

  if (step.name === 'pin-enter') {
    const { profile } = step
    return (
      <div className="card t-center pin-card">
        <PinPad
          title={`สวัสดี ${profile.display_name}`}
          hint="ใส่ PIN ของคุณ"
          error={error}
          busy={busy}
          onCancel={() => restart(profile.user_id)}
          onSubmit={(pin) =>
            void run(async () => {
              const status = await verifyPinRemote(profile.user_id, pin)
              if (status === 'ok') await completeLogin(profile, pin)
              else if (status === 'unset') setStep({ name: 'pin-new', profile })
              else if (status === 'locked') setError('ใส่ PIN ผิดหลายครั้ง รอ 5 นาทีแล้วลองใหม่')
              else setError('PIN ไม่ถูกต้อง ถ้าลืม ให้เจ้าของกดรีเซ็ต PIN ที่เมนูพนักงาน')
            })
          }
        />
      </div>
    )
  }

  if (step.name === 'pin-new') {
    const { profile } = step
    return (
      <div className="card t-center pin-card">
        <PinPad
          title="ตั้ง PIN ของคุณ"
          hint="ตัวเลข 4 ถึง 6 หลัก ใช้ทุกครั้งที่เริ่มใช้เครื่อง ห้ามบอกคนอื่น"
          error={error}
          busy={busy}
          onCancel={() => restart(profile.user_id)}
          onSubmit={(pin) => {
            setError(null)
            setStep({ name: 'pin-confirm', profile, first: pin })
          }}
        />
      </div>
    )
  }

  const { profile, first } = step
  return (
    <div className="card t-center pin-card">
      <PinPad
        key="confirm"
        title="ใส่ PIN อีกครั้ง"
        hint="เพื่อยืนยันว่าพิมพ์ถูก"
        error={error}
        busy={busy}
        cancelLabel="ตั้ง PIN ใหม่"
        onCancel={() => {
          setError(null)
          setStep({ name: 'pin-new', profile })
        }}
        onSubmit={(pin) => {
          if (pin !== first) {
            setError('PIN สองครั้งไม่ตรงกัน ลองใหม่')
            setStep({ name: 'pin-new', profile })
            return
          }
          void run(async () => {
            await setPin(profile.user_id, pin)
            await completeLogin(profile, pin)
          })
        }}
      />
    </div>
  )
}
