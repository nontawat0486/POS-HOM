import { useLiveQuery } from 'dexie-react-hooks'
import { useLayoutEffect, useRef, useState } from 'react'
import { db } from '../core'
import type { DeviceInfo, LocalUser } from '../db/schema'
import { ROLE_LABEL, lock } from '../features/auth/authService'
import { useReviewCounts } from '../features/review/useReview'
import { useOnline, useSyncStatus, useUserName } from '../hooks'
import { Logo } from './Brand'
import { Icon } from './Icon'

interface Props {
  user: LocalUser
  device: DeviceInfo
  onShowIssues: () => void
  /** Owner only: open the review page */
  onShowReview: () => void
}

const GAP = 12

/**
 * Always visible: connection, unsent changes, who is using the tablet. One row when it fits;
 * otherwise two rows on purpose (brand.md §6): logo, device and user on top, status chips below.
 */
export function StatusBar({ user, device, onShowIssues, onShowReview }: Props) {
  const online = useOnline()
  const sync = useSyncStatus()
  const pending = useLiveQuery(() => db.outbox.where('status').equals('pending').count(), []) ?? 0
  const failed = useLiveQuery(() => db.outbox.where('status').equals('failed').count(), []) ?? 0
  const review = useReviewCounts()
  const isOwner = user.role === 'owner'
  const blockedName = useUserName(sync.problem?.kind === 'auth' ? sync.problem.actorId : undefined)
  const bar = useTwoRows(
    `${device.code}|${user.display_name}|${user.role}|${online}|${pending}|${isOwner ? review.total : failed}|${sync.problem?.kind ?? ''}|${blockedName ?? ''}`,
  )

  return (
    <header ref={bar.ref} className={bar.twoRows ? 'sbar two-row' : 'sbar'}>
      <Logo className="sb-logo" />
      <span className="chip sb-device">
        <Icon name="tablet" />
        เครื่อง {device.code}
      </span>
      <span className="sb-spacer" />

      <div className="sb-chips">
        <span className={online ? 'chip chip-ok' : 'chip chip-warn'}>
          <Icon name={online ? 'wifi' : 'wifi-off'} />
          {online ? 'ออนไลน์' : 'ออฟไลน์ (ขายต่อได้)'}
        </span>
        <span className={pending > 0 ? 'chip chip-warn' : 'chip'}>
          <Icon name={pending > 0 ? 'upload' : 'check'} />
          {pending > 0 ? `รอส่ง ${pending} รายการ` : 'ส่งข้อมูลครบแล้ว'}
        </span>
        {/* Owner: one quiet badge for both kinds of review. Staff: no number, nothing to do (spec 3.1, 6.3) */}
        {isOwner && review.total > 0 && (
          <button type="button" className="chip chip-warn chip-tap" onClick={onShowReview}>
            <Icon name="bell" />
            รอตรวจ {review.total}
          </button>
        )}
        {!isOwner && failed > 0 && (
          <button type="button" className="chip chip-warn chip-tap" onClick={onShowIssues}>
            <Icon name="bell" />
            บางรายการรอเจ้าของร้านตรวจ
          </button>
        )}
        {sync.problem?.kind === 'auth' && (
          <button type="button" className="chip chip-bad chip-tap" onClick={onShowIssues}>
            <Icon name="alert" />
            {blockedName ? `${blockedName} ต้องเข้าสู่ระบบใหม่` : 'ต้องเข้าสู่ระบบใหม่'}
          </button>
        )}
      </div>

      <div className="sb-user">
        <span className="sb-who">
          {user.display_name}
          <small>{ROLE_LABEL[user.role]}</small>
        </span>
        <button type="button" className="btn" onClick={lock}>
          <Icon name="switch" />
          สลับ
        </button>
      </div>
    </header>
  )
}

/**
 * Two rows when logo + device + chips + user do not fit one row. The widths of the items do not
 * depend on the layout (they never wrap inside), so the check gives the same answer either way.
 */
function useTwoRows(layoutKey: string) {
  const ref = useRef<HTMLElement>(null)
  const [twoRows, setTwoRows] = useState(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => {
      const style = getComputedStyle(el)
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      let need = 0
      let items = 0
      for (const child of Array.from(el.children) as HTMLElement[]) {
        if (child.classList.contains('sb-spacer')) continue
        if (child.classList.contains('sb-chips')) {
          for (const chip of Array.from(child.children) as HTMLElement[]) {
            need += chip.offsetWidth
            items++
          }
        } else {
          need += child.offsetWidth
          items++
        }
      }
      need += GAP * Math.max(0, items - 1)
      setTwoRows(need > room)
    }
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    for (const child of Array.from(el.querySelectorAll('.sb-chips > *, .sb-user, .sb-device'))) ro.observe(child)
    return () => ro.disconnect()
  }, [layoutKey])

  return { ref, twoRows }
}
