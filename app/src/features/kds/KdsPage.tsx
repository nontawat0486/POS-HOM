import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { advanceKdsLine, db, markTicketReady } from '../../core'
import type { KdsStation, LocalUser } from '../../db/schema'
import { useOnline, useSyncStatus } from '../../hooks'
import { formatTimeHHMM } from '../../lib/orderFormat'
import { KdsDoneView } from './KdsDoneView'
import { StationSettingsView } from './StationSettingsView'
import {
  KdsBillClosedError,
  buildDoneTickets,
  buildKdsTickets,
  loadKdsSnapshot,
  playNewOrderChime,
  recentFailedKitchenPrintJobs,
  type KdsTicket,
} from './kds'

type KdsView = 'kds' | 'done' | 'settings'

const SOUND_PREF_KEY = 'pos_kds_sound'

function readSoundPref(): boolean {
  try {
    return localStorage.getItem(SOUND_PREF_KEY) !== '0'
  } catch {
    return true
  }
}

interface Props {
  user: LocalUser
  onBackHome: () => void
}

export function KdsPage({ user, onBackHome }: Props) {
  const isOwner = user.role === 'owner'
  const online = useOnline()
  const sync = useSyncStatus()
  const snap = useLiveQuery(() => loadKdsSnapshot(db), [])

  const [view, setView] = useState<KdsView>('kds')
  const [stationFilter, setStationFilter] = useState<'all' | KdsStation>('all')
  const [soundOn, setSoundOn] = useState<boolean>(() => readSoundPref())
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [confirmTicket, setConfirmTicket] = useState<KdsTicket | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const seenSentLineIds = useRef<Set<string> | null>(null)

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    if (!isOwner && view === 'settings') setView('kds')
  }, [isOwner, view])

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current)
    },
    [],
  )

  function showToast(msg: string) {
    if (toastTimer.current) clearTimeout(toastTimer.current)
    setToast(msg)
    toastTimer.current = setTimeout(() => setToast(null), 3200)
  }

  const tickets = useMemo(() => {
    if (!snap) return []
    return buildKdsTickets({
      orders: snap.orders,
      lines: snap.lines,
      lineModifiers: snap.lineModifiers,
      categories: snap.categories,
      menuItems: snap.menuItems,
      variants: snap.variants,
      modifiers: snap.modifiers,
      tables: snap.tables,
      nowMs,
    })
  }, [snap, nowMs])

  const doneTickets = useMemo(() => {
    if (!snap) return []
    return buildDoneTickets({
      orders: snap.orders,
      lines: snap.lines,
      lineModifiers: snap.lineModifiers,
      categories: snap.categories,
      menuItems: snap.menuItems,
      variants: snap.variants,
      modifiers: snap.modifiers,
      tables: snap.tables,
      nowMs,
    })
  }, [snap, nowMs])

  const failedPrintJobs = useMemo(
    () => (snap ? recentFailedKitchenPrintJobs(snap.printJobs, nowMs) : []),
    [snap, nowMs],
  )

  // Chime when new 'sent' lines arrive after initial screen load
  useEffect(() => {
    if (!snap) return
    const currentSent = new Set<string>()
    for (const t of tickets) {
      for (const l of t.lines) {
        if (l.status === 'sent') currentSent.add(l.id)
      }
    }
    if (seenSentLineIds.current === null) {
      seenSentLineIds.current = currentSent
      return
    }
    let hasNew = false
    for (const id of currentSent) {
      if (!seenSentLineIds.current.has(id)) {
        hasNew = true
        break
      }
    }
    seenSentLineIds.current = currentSent
    if (hasNew && soundOn) playNewOrderChime()
  }, [snap, tickets, soundOn])

  function toggleSound() {
    setSoundOn((prev) => {
      const next = !prev
      try {
        localStorage.setItem(SOUND_PREF_KEY, next ? '1' : '0')
      } catch {
        // Ignore storage errors
      }
      showToast(next ? 'เปิดเสียงเตือนเมื่อมีใบสั่งใหม่' : 'ปิดเสียงเตือนแล้ว')
      return next
    })
  }

  async function handleAdvanceLine(ticket: KdsTicket, lineId: string, itemName: string) {
    if (busy) return
    setBusy(true)
    try {
      const next = await advanceKdsLine(lineId)
      if (next === 'preparing') {
        showToast(`เริ่มทำ: ${itemName}`)
      } else if (next === 'ready') {
        const wasLast = ticket.lines.length <= 1
        showToast(
          wasLast
            ? `เสร็จครบแล้ว: ${ticket.heading} — ย้ายไปหน้าเสร็จแล้ววันนี้`
            : `ทำเสร็จแล้ว: ${itemName}`,
        )
      }
    } catch (e) {
      if (e instanceof KdsBillClosedError) {
        showToast(e.message)
      } else {
        showToast(e instanceof Error ? e.message : 'อัปเดตสถานะไม่สำเร็จ')
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleConfirmCompleteAll() {
    if (!confirmTicket || busy) return
    const target = confirmTicket
    setConfirmTicket(null)
    setBusy(true)
    try {
      const count = await markTicketReady(target.orderId, target.station)
      if (count > 0) {
        showToast(`ทำเสร็จทั้งบิลแล้ว: ${target.heading}`)
      }
    } catch (e) {
      if (e instanceof KdsBillClosedError) {
        showToast(e.message)
      } else {
        showToast(e instanceof Error ? e.message : 'บันทึกเสร็จทั้งบิลไม่สำเร็จ')
      }
    } finally {
      setBusy(false)
    }
  }

  if (!snap) {
    return (
      <section className="page-wide">
        <p className="muted">กำลังโหลดคิวจอครัวและบาร์…</p>
      </section>
    )
  }

  const isOffline = !online || sync.realtime === 'offline'
  const isLive = online && sync.realtime === 'live'

  if (view === 'done') {
    return (
      <>
        <KdsDoneView doneTickets={doneTickets} onBack={() => setView('kds')} />
        {toast && (
          <div className="toast" role="status">
            <span className="toast-text">
              <Icon name="check" />
              {toast}
            </span>
          </div>
        )}
      </>
    )
  }

  if (view === 'settings' && isOwner) {
    return (
      <>
        <StationSettingsView
          user={user}
          snap={snap}
          onBack={() => setView('kds')}
          onSaved={(msg) => showToast(msg)}
        />
        {toast && (
          <div className="toast" role="status">
            <span className="toast-text">
              <Icon name="check" />
              {toast}
            </span>
          </div>
        )}
      </>
    )
  }

  const kitchenCount = tickets.filter((t) => t.station === 'kitchen').length
  const barCount = tickets.filter((t) => t.station === 'bar').length
  const visibleTickets =
    stationFilter === 'all' ? tickets : tickets.filter((t) => t.station === stationFilter)

  return (
    <section className="page-wide" aria-label="จอครัวและบาร์">
      {isOffline && (
        <div className="kds-offline-banner" role="status">
          <Icon name="alert" />
          <span>
            เครื่องไม่มีอินเทอร์เน็ต — แสดงรายการล่าสุดในเครื่อง และยังกดอัปเดตงานได้ตามปกติ
            ระบบจะส่งข้อมูลให้เองเมื่อเน็ตกลับมา
          </span>
        </div>
      )}

      {failedPrintJobs.length > 0 && (
        <div className="kds-print-error-banner" role="alert">
          <Icon name="alert" />
          <span style={{ flex: 1 }}>
            พิมพ์ใบสั่งไม่สำเร็จ {failedPrintJobs.length} รายการ — ตรวจกระดาษหรือเครื่องพิมพ์
          </span>
          {isOwner && (
            <button type="button" className="btn btn-soft" onClick={() => setView('settings')}>
              <Icon name="settings" />
              ตั้งค่าเครื่องพิมพ์
            </button>
          )}
        </div>
      )}

      <div className="kds-toolbar">
        <div className="kds-toolbar-left">
          <button type="button" className="btn" onClick={onBackHome}>
            <Icon name="left" />
            กลับหน้าหลัก
          </button>

          <div className="tabs kds-tabs" role="tablist" aria-label="เลือกสถานี">
            <button
              type="button"
              role="tab"
              aria-selected={stationFilter === 'all'}
              className={stationFilter === 'all' ? 'tab on' : 'tab'}
              onClick={() => setStationFilter('all')}
            >
              ทั้งหมด ({tickets.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={stationFilter === 'kitchen'}
              className={stationFilter === 'kitchen' ? 'tab on' : 'tab'}
              onClick={() => setStationFilter('kitchen')}
            >
              <Icon name="utensils" />
              ครัว ({kitchenCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={stationFilter === 'bar'}
              className={stationFilter === 'bar' ? 'tab on' : 'tab'}
              onClick={() => setStationFilter('bar')}
            >
              <Icon name="cup" />
              บาร์ ({barCount})
            </button>
          </div>
        </div>

        <div className="kds-toolbar-right">
          <span
            className={isOffline ? 'chip chip-warn' : isLive ? 'chip chip-ok' : 'chip'}
            aria-label={isOffline ? 'สถานะออฟไลน์' : 'สถานะอัปเดตอัตโนมัติ'}
          >
            <span className={isOffline ? 'kds-dot warn' : 'kds-dot ok'} aria-hidden="true" />
            {isOffline ? 'ออฟไลน์' : isLive ? 'อัปเดตอัตโนมัติ' : 'อัปเดตอัตโนมัติ · 15 วิ'}
          </span>

          <button
            type="button"
            className={soundOn ? 'btn kds-btn-on' : 'btn btn-soft'}
            aria-pressed={soundOn}
            onClick={toggleSound}
          >
            <Icon name={soundOn ? 'volume' : 'volume-off'} />
            {soundOn ? 'เสียงเตือน: เปิด' : 'เสียงเตือน: ปิด'}
          </button>

          <button type="button" className="btn" onClick={() => setView('done')}>
            <Icon name="check" />
            เสร็จแล้ววันนี้ ({doneTickets.length})
          </button>

          {isOwner && (
            <button type="button" className="btn" onClick={() => setView('settings')}>
              <Icon name="settings" />
              ตั้งค่าสถานี
            </button>
          )}
        </div>
      </div>

      {visibleTickets.length === 0 ? (
        <div className="kds-empty">
          <div className="kds-empty-ico">
            <Icon name="check" size={36} />
          </div>
          <h2>ไม่มีรายการรอทำในขณะนี้</h2>
          <p className="muted" style={{ fontSize: 20 }}>
            เมื่อหน้าร้านส่งออเดอร์เข้ามา รายการจะขึ้นที่นี่อัตโนมัติ
          </p>
        </div>
      ) : (
        <div className="kds-tickets-grid">
          {visibleTickets.map((t) => (
            <article key={t.ticketKey} className={`kds-ticket level-${t.urgency}`}>
              <header className="kds-ticket-head">
                <div className="kds-ticket-title-wrap">
                  <div className="kds-ticket-title">{t.heading}</div>
                  <div className="kds-ticket-sub num">
                    {t.stationLabel} · บิล #{t.billNo} · ส่ง {formatTimeHHMM(t.sentAt) || '—'}
                  </div>
                </div>
                <div className="kds-ticket-wait num">
                  <Icon name={t.urgency === 'urgent' ? 'alert' : 'clock'} size={20} />
                  {t.urgency === 'urgent' ? 'ด่วน · ' : t.urgency === 'warn' ? 'รอนาน · ' : ''}
                  รอ {t.waitMinutes} นาที
                </div>
              </header>

              <div className="kds-ticket-lines">
                {t.lines.map((line) => {
                  const isPrep = line.status === 'preparing'
                  return (
                    <div key={line.id} className={isPrep ? 'kds-line is-preparing' : 'kds-line'}>
                      <div className="kds-line-left">
                        <div className="kds-line-qty num">{line.qty}×</div>
                        <div className="kds-line-info">
                          <div className="kds-line-name">
                            {line.itemName}
                            {line.variantName ? <span className="kds-line-var">({line.variantName})</span> : null}
                          </div>
                          {line.pills.length > 0 && (
                            <div className="kds-mod-list">
                              {line.pills.map((pill, idx) => (
                                <span key={idx} className="kds-mod-pill">
                                  {pill}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="kds-line-right">
                        <span className={isPrep ? 'badge badge-warn' : 'badge badge-brand'}>
                          {isPrep ? 'กำลังทำ' : 'รอทำ'}
                        </span>
                        <button
                          type="button"
                          className={isPrep ? 'kds-btn-line-done' : 'kds-btn-line-start'}
                          disabled={busy}
                          onClick={() => void handleAdvanceLine(t, line.id, line.itemName)}
                        >
                          <Icon name={isPrep ? 'check' : 'play'} size={20} />
                          {isPrep ? 'เสร็จแล้ว' : 'เริ่มทำ'}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>

              <footer className="kds-ticket-foot">
                <button
                  type="button"
                  className={t.allPreparing ? 'btn btn-success kds-btn-complete-all' : 'btn btn-primary kds-btn-complete-all'}
                  disabled={busy}
                  onClick={() => setConfirmTicket(t)}
                >
                  <Icon name="check-double" />
                  เสร็จทั้งบิล
                </button>
              </footer>
            </article>
          ))}
        </div>
      )}

      {/* Confirm Complete Ticket Modal */}
      {confirmTicket && (
        <div
          className="overlay"
          onClick={(e) => e.target === e.currentTarget && !busy && setConfirmTicket(null)}
        >
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="kdsConfirmTitle">
            <h2 id="kdsConfirmTitle">ยืนยันทำเสร็จทั้งบิล?</h2>
            <p style={{ fontSize: 20, fontWeight: 700, margin: '8px 0 4px' }}>
              {confirmTicket.heading} ({confirmTicket.stationLabel}) · ครบทั้ง {confirmTicket.lines.length} รายการ
            </p>
            <p className="muted" style={{ margin: 0 }}>
              เมื่อกดยืนยันแล้ว รายการทั้งหมดในใบสั่งนี้จะย้ายไปหน้า &quot;รายการที่ทำเสร็จแล้ว&quot; และย้อนกลับไม่ได้
            </p>
            <div className="dialog-foot">
              <button type="button" className="btn btn-soft" disabled={busy} onClick={() => setConfirmTicket(null)}>
                ยังไม่เสร็จ
              </button>
              <button
                type="button"
                className="btn btn-success"
                disabled={busy}
                onClick={() => void handleConfirmCompleteAll()}
              >
                <Icon name="check-double" />
                ยืนยันเสร็จทั้งบิล
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <span className="toast-text">
            <Icon name="check" />
            {toast}
          </span>
        </div>
      )}
    </section>
  )
}
