import { useState } from 'react'
import { Icon } from '../../components/Icon'
import type { KdsStation } from '../../db/schema'
import { formatTimeHHMM } from '../../lib/orderFormat'
import type { KdsDoneTicket } from './kds'

interface Props {
  doneTickets: readonly KdsDoneTicket[]
  onBack: () => void
}

export function KdsDoneView({ doneTickets, onBack }: Props) {
  const [filter, setFilter] = useState<'all' | KdsStation>('all')

  const kitchenCount = doneTickets.filter((t) => t.station === 'kitchen').length
  const barCount = doneTickets.filter((t) => t.station === 'bar').length
  const visible = filter === 'all' ? doneTickets : doneTickets.filter((t) => t.station === filter)

  return (
    <section className="page-wide" aria-label="รายการที่ทำเสร็จแล้ว">
      <div className="kds-page-head">
        <div className="kds-page-head-left">
          <button type="button" className="btn btn-primary" onClick={onBack}>
            <Icon name="left" />
            กลับหน้าคิวรอทำ
          </button>
          <div>
            <h1 style={{ margin: 0 }}>รายการที่ทำเสร็จแล้ว</h1>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              แสดงรายการที่ทำเสร็จในช่วง 30 นาทีที่ผ่านมา (ดูย้อนหลังเท่านั้น)
            </p>
          </div>
        </div>
      </div>

      <div className="tabs kds-tabs" role="tablist" aria-label="กรองสถานีที่ทำเสร็จแล้ว" style={{ marginBottom: 16 }}>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'all'}
          className={filter === 'all' ? 'tab on' : 'tab'}
          onClick={() => setFilter('all')}
        >
          ทั้งหมด ({doneTickets.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'kitchen'}
          className={filter === 'kitchen' ? 'tab on' : 'tab'}
          onClick={() => setFilter('kitchen')}
        >
          <Icon name="utensils" />
          ครัว ({kitchenCount})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'bar'}
          className={filter === 'bar' ? 'tab on' : 'tab'}
          onClick={() => setFilter('bar')}
        >
          <Icon name="cup" />
          บาร์ ({barCount})
        </button>
      </div>

      {visible.length === 0 ? (
        <div className="kds-empty">
          <div className="kds-empty-ico">
            <Icon name="check" size={36} />
          </div>
          <h2>ยังไม่มีรายการที่ทำเสร็จในช่วง 30 นาทีที่ผ่านมา</h2>
          <p className="muted">เมื่อทำอาหารหรือเครื่องดื่มเสร็จแล้ว รายการจะมาอยู่ที่นี่ให้อ่านทวน</p>
        </div>
      ) : (
        <div className="kds-done-list">
          {visible.map((t) => (
            <article key={t.ticketKey} className="kds-done-card">
              <div className="kds-done-left">
                <div className="kds-done-time num">
                  <strong>เสร็จ {formatTimeHHMM(t.finishedAt) || '—'}</strong>
                  <span>ใช้เวลา {t.durationMinutes === 0 ? '< 1' : t.durationMinutes} นาที</span>
                </div>
                <div className="kds-done-info">
                  <div className="kds-done-title">
                    <span>{t.heading}</span>
                    <span className="badge">{t.stationLabel}</span>
                    <span className="muted num" style={{ fontSize: 18 }}>
                      #{t.billNo}
                    </span>
                  </div>
                  <div className="kds-done-items">{t.summary}</div>
                </div>
              </div>
              <span className={t.allServed ? 'badge badge-ok' : 'badge badge-brand'}>
                {t.allServed ? 'เสิร์ฟแล้ว' : 'เสร็จแล้ว · รอเสิร์ฟ'}
              </span>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
