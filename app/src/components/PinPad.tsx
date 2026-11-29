import { useEffect, useState, type ReactNode } from 'react'
import { Icon } from './Icon'

interface Props {
  title: string
  hint?: string
  error?: string | null
  busy?: boolean
  onSubmit: (pin: string) => void
  onCancel?: () => void
  cancelLabel?: string
  /** Shown above the title, e.g. the avatar of whose PIN this is */
  lead?: ReactNode
}

const MIN = 4
const MAX = 6

/** Large numeric keypad for a 4-6 digit PIN */
export function PinPad({ title, hint, error, busy, onSubmit, onCancel, cancelLabel = 'ย้อนกลับ', lead }: Props) {
  const [pin, setPin] = useState('')

  // A wrong PIN clears the dots so the next try starts clean
  useEffect(() => {
    if (error) setPin('')
  }, [error])

  const press = (d: string) => setPin((p) => (p.length < MAX ? p + d : p))
  const ready = pin.length >= MIN && !busy

  return (
    <div className="pinpad">
      {lead}
      <h1>{title}</h1>
      {hint && <p className="muted">{hint}</p>}
      <div className="pin-dots" aria-label={`ใส่แล้ว ${pin.length} หลัก`}>
        {Array.from({ length: MAX }, (_, i) => (
          <span key={i} className={i < pin.length ? 'dot filled' : 'dot'} />
        ))}
      </div>
      <p className="error" role="alert">
        {error ?? ' '}
      </p>
      <div className="pin-keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" className="key" disabled={busy} onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button type="button" className="key key-soft" disabled={busy || !pin} onClick={() => setPin((p) => p.slice(0, -1))}>
          <Icon name="backspace" />
          ลบ
        </button>
        <button type="button" className="key" disabled={busy} onClick={() => press('0')}>
          0
        </button>
        <button type="button" className="key key-ok" disabled={!ready} onClick={() => onSubmit(pin)}>
          {busy ? '…' : 'ตกลง'}
        </button>
      </div>
      {onCancel && (
        <button type="button" className="btn btn-link" disabled={busy} onClick={onCancel}>
          {cancelLabel}
        </button>
      )}
    </div>
  )
}
