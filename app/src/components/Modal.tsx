import { useEffect, useRef, type ReactNode } from 'react'

interface ModalProps {
  ariaLabel?: string
  ariaLabelledBy?: string
  busy?: boolean
  onClose: () => void
  className?: string
  children: ReactNode
}

/**
 * Shared accessible modal wrapper backed by native <dialog>.
 * Provides top-layer rendering, Escape handling, backdrop-click close,
 * focus trapping, and automatic focus restoration on unmount.
 */
export function Modal({
  ariaLabel,
  ariaLabelledBy,
  busy = false,
  onClose,
  className,
  children,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const backdropDownRef = useRef(false)

  useEffect(() => {
    const el = dialogRef.current
    if (!el) return
    if (!el.open) {
      if (typeof el.showModal === 'function') {
        el.showModal()
      } else {
        el.setAttribute('open', '')
      }
    }
    return () => {
      if (el.open || el.hasAttribute('open')) {
        if (typeof el.close === 'function') {
          el.close()
        } else {
          el.removeAttribute('open')
        }
      }
    }
  }, [])

  useEffect(() => {
    const el = dialogRef.current
    if (!el || typeof el.showModal === 'function') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose])

  return (
    <dialog
      ref={dialogRef}
      className="modal-host"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onClose()
      }}
      onPointerDown={(e) => {
        backdropDownRef.current = e.target === dialogRef.current
      }}
      onClick={(e) => {
        const wasBackdropDown = backdropDownRef.current
        backdropDownRef.current = false
        if (wasBackdropDown && e.target === dialogRef.current && !busy) onClose()
      }}
    >
      <div className={className ? `dialog ${className}` : 'dialog'}>{children}</div>
    </dialog>
  )
}
