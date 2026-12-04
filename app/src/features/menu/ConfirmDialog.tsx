import { Icon } from '../../components/Icon'
import { Modal } from '../../components/Modal'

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
  return (
    <Modal ariaLabel={title} busy={busy} onClose={onCancel}>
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
    </Modal>
  )
}
