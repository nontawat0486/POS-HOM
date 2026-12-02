import { useEffect } from 'react'
import { Icon } from '../../components/Icon'

interface Props {
  title: string
  body: string
  confirmLabel?: string
  busy?: boolean
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel = 'ยืนยันการลบ',
  busy = false,
  onCancel,
  onConfirm,
}: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="ink-danger">
          <Icon name="alert" size={28} />
          {title}
        </h2>
        <p>{body}</p>
        <div className="dialog-foot">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            ยกเลิก
          </button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={onConfirm}>
            <Icon name="trash" />
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
