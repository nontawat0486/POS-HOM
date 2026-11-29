import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { db, engine, writeBatch } from '../../core'
import { clearBackoff, retryFailed } from '../../db/outbox'
import type { DeviceInfo, LocalUser, SyncConflict } from '../../db/schema'
import { useOnline } from '../../hooks'
import {
  buildBillCards,
  discardFailedGroup,
  entryIcon,
  entryTitle,
  formatTime,
  groupFailed,
  mineCount,
  refusedReason,
  revertPlan,
  reviewItems,
  saveError,
  type BillCard,
  type FailedGroup,
  type FieldView,
  type Lookup,
  type RevertPlan,
} from './review'
import { useLookup } from './useReview'

export type ReviewTab = 'conflicts' | 'failed'

interface Props {
  user: LocalUser
  device: DeviceInfo
  initialTab: ReviewTab
}

type Toast = { text: string; undo?: () => Promise<void> }

/** Owner only: bills edited on two tablets at once, and changes the server refused (spec 4 and 6) */
export function ReviewPage({ user, device, initialTab }: Props) {
  const online = useOnline()
  const lookup = useLookup()
  const conflicts = useLiveQuery(() => db.sync_conflicts.toArray(), []) ?? []
  const failed = useLiveQuery(() => db.outbox.where('status').equals('failed').toArray(), []) ?? []
  const [tab, setTab] = useState<ReviewTab>(initialTab)
  const [filter, setFilter] = useState<'open' | 'done'>('open')
  const [confirm, setConfirm] = useState<RevertPlan | null>(null)
  const [discard, setDiscard] = useState<FailedGroup | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [error, setError] = useState<{ text: string; tech: string } | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current)
  }, [])

  if (!lookup) return <p className="muted">กำลังโหลด…</p>

  const openCards = buildBillCards(conflicts, lookup, 'open')
  const doneCards = buildBillCards(conflicts, lookup, 'done')
  const groups = groupFailed(failed)
  const cards = filter === 'open' ? openCards : doneCards

  function showToast(t: Toast) {
    if (toastTimer.current) clearTimeout(toastTimer.current)
    setToast(t)
    toastTimer.current = setTimeout(() => setToast(null), 5_000)
  }

  async function run(action: () => Promise<void>) {
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(saveError(e))
    }
  }

  const markReviewed = (card: BillCard) =>
    run(async () => {
      const ids = card.openIds
      await writeBatch(reviewItems(ids, 'reviewed', user.user_id))
      showToast({
        text: 'บันทึกว่าตรวจแล้ว',
        undo: async () => {
          await writeBatch(reviewItems(ids, 'open', user.user_id))
          setToast(null)
        },
      })
    })

  const actor = { id: user.user_id, name: user.display_name }
  const openRevert = (c: SyncConflict) => run(async () => setConfirm(revertPlan(c, lookup, actor, user.store_id)))

  const confirmRevert = (plan: RevertPlan) =>
    run(async () => {
      // Rows read now, not when the dialog opened: a pull may have brought other edits of this
      // bill in the meantime, and writing the old snapshot would undo them without a log
      await writeBatch(revertPlan(plan.conflict, lookup, actor, user.store_id).items)
      setConfirm(null)
      showToast({ text: 'เปลี่ยนแล้ว และบันทึกว่าตรวจแล้ว' })
    })

  const retryOne = (seq: number) =>
    run(async () => {
      await retryFailed(db, seq)
      await clearBackoff(db)
      engine.kick()
    })

  const retryAll = () =>
    run(async () => {
      await retryFailed(db)
      await clearBackoff(db)
      engine.kick()
    })

  const confirmDiscard = (g: FailedGroup) =>
    run(async () => {
      await discardFailedGroup(db, { actorId: user.user_id, storeId: user.store_id }, g.root.seq)
      setDiscard(null)
      engine.kick()
    })

  const discardMine = discard ? mineCount(discard, user.user_id) : 0

  return (
    <section className="page">
      <h1>ตรวจข้อมูล</h1>
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'conflicts'} className={tab === 'conflicts' ? 'tab on' : 'tab'} onClick={() => setTab('conflicts')}>
          <Icon name="receipt" />
          แก้ซ้อนกัน ({openCards.length})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'failed'} className={tab === 'failed' ? 'tab on' : 'tab'} onClick={() => setTab('failed')}>
          <Icon name="upload" />
          ส่งไม่ผ่าน ({groups.length})
        </button>
      </div>
      {!online && <p className="muted">ออฟไลน์อยู่ ที่กดไว้จะส่งเมื่อกลับมาออนไลน์</p>}
      {error && (
        <div className="save-error" role="alert">
          <p className="error">
            <Icon name="alert" />
            {error.text}
          </p>
          <p className="tech">{error.tech}</p>
        </div>
      )}

      {tab === 'conflicts' ? (
        <>
          <p className="muted">มี 2 เครื่องแก้บิลเดียวกัน ระบบใช้ค่าที่แก้ทีหลัง ตรวจว่าถูกต้องไหม</p>
          <div className="seg" role="group">
            <button type="button" className={filter === 'open' ? 'on' : ''} aria-pressed={filter === 'open'} onClick={() => setFilter('open')}>
              ยังไม่ตรวจ ({openCards.length})
            </button>
            <button type="button" className={filter === 'done' ? 'on' : ''} aria-pressed={filter === 'done'} onClick={() => setFilter('done')}>
              ตรวจแล้ว
            </button>
          </div>
          {cards.length === 0 ? (
            filter === 'open' ? (
              <Empty text="ไม่มีบิลที่แก้ซ้อนกัน" />
            ) : (
              <p className="muted empty">ยังไม่มีรายการที่ตรวจแล้ว</p>
            )
          ) : (
            cards.map((card) => (
              <ConflictCard
                key={card.orderId}
                card={card}
                done={filter === 'done'}
                isOwner={user.role === 'owner'}
                onRevert={openRevert}
                onReviewed={() => void markReviewed(card)}
              />
            ))
          )}
        </>
      ) : (
        <>
          <p className="muted">ข้อมูลยังอยู่ในเครื่อง ไม่หาย เลือกว่าจะลองส่งใหม่ หรือยกเลิกรายการ</p>
          {groups.length === 0 ? (
            <Empty text="ไม่มีรายการที่ส่งไม่ผ่าน" />
          ) : (
            <>
              {groups.map((g) => (
                <FailedCard
                  key={g.root.seq}
                  group={g}
                  lookup={lookup}
                  deviceCode={device.code}
                  userId={user.user_id}
                  onRetry={() => void retryOne(g.root.seq)}
                  onDiscard={() => setDiscard(g)}
                />
              ))}
              <div className="rv-foot rv-foot-center">
                <button type="button" className="btn btn-primary" onClick={() => void retryAll()}>
                  <Icon name="refresh" />
                  ลองส่งใหม่ทั้งหมด
                </button>
              </div>
            </>
          )}
        </>
      )}

      {confirm && (
        <div className="overlay">
          <div className="dialog" role="dialog" aria-modal="true" aria-label={confirm.title}>
            <h2>
              <Icon name="undo" size={30} className="ink-brand" />
              {confirm.title}
            </h2>
            <p className="muted">{confirm.subtitle}</p>
            {confirm.warning && (
              <div className="warnbox">
                <Icon name="alert" />
                <span>{confirm.warning}</span>
              </div>
            )}
            <div className="change">
              <span>{confirm.change.label}</span>
              <span>
                <b>{confirm.change.from}</b> → <b>{confirm.change.to}</b>
              </span>
              {confirm.net && (
                <>
                  <span>ยอดสุทธิ</span>
                  <span>
                    <b>{confirm.net.from}</b> → <b>{confirm.net.to}</b>
                  </span>
                </>
              )}
            </div>
            <p>ระบบจะบันทึกว่า “{user.display_name}” เป็นคนเปลี่ยน</p>
            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => setConfirm(null)}>
                ยกเลิก
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void confirmRevert(confirm)}>
                <Icon name="check" />
                {confirm.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {discard && (
        <div className="overlay">
          <div className="dialog" role="dialog" aria-modal="true" aria-label="ยกเลิกรายการที่ส่งไม่ผ่าน">
            <h2>
              <Icon name="alert" size={30} className="ink-danger" />
              ยกเลิกรายการที่ส่งไม่ผ่าน?
            </h2>
            <p className="muted">
              {entryTitle(discard.root, lookup)} · โดย {lookup.names.get(discard.root.actor_id) ?? 'ไม่ทราบชื่อ'}{' '}
              {formatTime(discard.root.created_at)}
            </p>
            <p className="rv-effects-head">
              <b>สิ่งที่จะเกิด:</b>
            </p>
            <ul className="effects">
              <li>การแก้นี้จะไม่ถูกส่ง และถูกลบออกจากเครื่อง</li>
              {discard.held.length > 0 && <li>รายการที่รอส่งต่ออีก {discard.held.length} รายการจะถูกยกเลิกด้วย</li>}
              {discardMine > 0 && (
                <li>
                  <b>รวมการเปลี่ยนที่คุณทำเอง {discardMine} รายการ</b>
                </li>
              )}
              <li>ระบบบันทึกว่า “{user.display_name}” เป็นคนยกเลิก</li>
            </ul>
            <p className="error">
              <Icon name="alert" />
              ย้อนกลับไม่ได้
            </p>
            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => setDiscard(null)}>
                ไม่ยกเลิก
              </button>
              <button type="button" className="btn btn-danger" onClick={() => void confirmDiscard(discard)}>
                <Icon name="trash" />
                ยืนยัน ยกเลิก {discard.held.length + 1} รายการ
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <span className="toast-text">
            <Icon name="check" />
            {toast.text}
          </span>
          {toast.undo && (
            <button type="button" className="btn" onClick={() => void run(toast.undo as () => Promise<void>)}>
              เลิกทำ
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function Empty({ text }: { text: string }) {
  return (
    <div className="empty">
      <div className="empty-mark">
        <Icon name="check" size={40} />
      </div>
      <h2>{text}</h2>
    </div>
  )
}

function ConflictCard({
  card,
  done,
  isOwner,
  onRevert,
  onReviewed,
}: {
  card: BillCard
  done: boolean
  isOwner: boolean
  onRevert: (c: SyncConflict) => void
  onReviewed: () => void
}) {
  return (
    <article className="rv-card">
      <div className="rv-head">
        <div>
          <p className="rv-title">
            <Icon name="receipt" />
            {card.title}
          </p>
          <span className="muted">{card.subtitle}</span>
        </div>
        {done ? (
          <span className="rv-status rv-status-ok">
            <Icon name="check" />
            ตรวจแล้ว
          </span>
        ) : (
          <span className="rv-status rv-status-warn">
            <Icon name="alert" />
            ยังไม่ตรวจ
          </span>
        )}
      </div>
      {card.clockWarning && (
        <div className="warnbox">
          <Icon name="clock" />
          <span>{card.clockWarning}</span>
        </div>
      )}
      {card.handled.map((h) => (
        <div key={h.id} className="done-row">
          <Icon name="check" />
          {h.text} <span className="who">{h.by}</span>
        </div>
      ))}
      {card.fields.map((f) => (
        <Field key={f.conflict.id} field={f} done={done} isOwner={isOwner} onRevert={onRevert} />
      ))}
      {done ? (
        card.doneLines.map((l) => (
          <p key={l.text} className="rv-done">
            <Icon name={l.icon} />
            {l.text}
          </p>
        ))
      ) : (
        <div className="rv-foot">
          <button type="button" className="btn btn-primary" onClick={onReviewed}>
            <Icon name="check" />
            ตรวจแล้ว
          </button>
        </div>
      )}
    </article>
  )
}

function Field({
  field,
  done,
  isOwner,
  onRevert,
}: {
  field: FieldView
  done: boolean
  isOwner: boolean
  onRevert: (c: SyncConflict) => void
}) {
  return (
    <div className="rv-field">
      <div className="rv-field-name">{field.label}</div>
      <div className="cmp">
        <div className="side win">
          <span className="side-tag">
            <Icon name="check" />
            {field.inUse.tag}
          </span>
          <span className="val">{field.inUse.value}</span>
          <span className="who">{field.inUse.who}</span>
        </div>
        <div className="side lose">
          <span className="side-tag">
            <Icon name="x" />
            {field.replaced.tag}
          </span>
          <span className="val">{field.replaced.value}</span>
          <span className="who">{field.replaced.who}</span>
          {!done &&
            isOwner &&
            (field.revert.allowed ? (
              <button type="button" className="btn" onClick={() => onRevert(field.conflict)}>
                <Icon name="undo" />
                ใช้ค่านี้แทน
              </button>
            ) : (
              <span className="disabled-note">
                <Icon name="lock" />
                {field.revert.reason}
              </span>
            ))}
        </div>
      </div>
    </div>
  )
}

function FailedCard({
  group,
  lookup,
  deviceCode,
  userId,
  onRetry,
  onDiscard,
}: {
  group: FailedGroup
  lookup: Lookup
  deviceCode: string
  userId: string
  onRetry: () => void
  onDiscard: () => void
}) {
  const [open, setOpen] = useState(false)
  const { root, held } = group
  const reason = refusedReason(root.last_error)
  const nameOf = (id: string) => lookup.names.get(id) ?? 'ไม่ทราบชื่อ'
  return (
    <article className="rv-card">
      <p className="rv-title">
        <Icon name={entryIcon(root)} />
        {entryTitle(root, lookup)}
      </p>
      <span className="muted">
        โดย {nameOf(root.actor_id)} · เครื่อง {deviceCode} · {formatTime(root.created_at)}
      </span>
      <p className="reason">
        <Icon name="x" />
        {reason.text}
      </p>
      {reason.tech && <p className="tech">{reason.tech}</p>}
      {held.length > 0 && (
        <div className="held">
          <span>มีอีก {held.length} รายการรอส่งต่อจากรายการนี้</span>
          <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name="list" />
            {open ? 'ซ่อนรายการ' : 'ดูรายการ'}
          </button>
        </div>
      )}
      {open && (
        <ul className="held-list">
          {held.map((h) => {
            const mine = h.actor_id === userId
            return (
              <li key={h.seq} className={mine ? 'mine' : undefined}>
                <Icon name={entryIcon(h)} />
                <span>{entryTitle(h, lookup)}</span>
                <span className="who">
                  โดย {nameOf(h.actor_id)}
                  {mine && ' (คุณ)'} · {formatTime(h.created_at)}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {!group.canDiscard && (
        <div className="info">
          <Icon name="info" />
          การรับชำระยกเลิกไม่ได้ ติดต่อผู้ดูแลระบบ
        </div>
      )}
      <div className="rv-foot">
        {group.canDiscard && (
          <button type="button" className="btn btn-danger-outline" onClick={onDiscard}>
            <Icon name="trash" />
            ยกเลิกรายการนี้
          </button>
        )}
        {/* "เปิดบิลเพื่อแก้" waits for the sales screen (spec 6.1: hidden until then) */}
        <button type="button" className="btn btn-primary" onClick={onRetry}>
          <Icon name="refresh" />
          ลองส่งใหม่
        </button>
      </div>
    </article>
  )
}
