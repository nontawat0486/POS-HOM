// Step 7 Staff Voids & Discounts Audit tab (owner only).
import { useMemo } from 'react'
import { Icon, type IconName } from '../../components/Icon'
import type { StaffAuditEvent, StaffAuditReportResult } from '../../lib/reports'
import { formatBahtSymbol, formatThaiDateTime, formatThaiTime } from './reportFormat'

interface Props {
  report: StaffAuditReportResult
  multiDay: boolean
  selectedActorId: string | null
  onSelectActorId: (actorId: string | null) => void
}

export function auditActionMeta(action: string): { label: string; badgeCls: string; icon: IconName } {
  if (action === 'void_bill' || action === 'void_bill_duplicate' || action === 'cancel_bill') {
    return { label: 'ยกเลิกบิล', badgeCls: 'badge-danger', icon: 'x' }
  }
  if (action === 'void_line') {
    return { label: 'ยกเลิกรายการ', badgeCls: 'badge-warn', icon: 'undo' }
  }
  return { label: 'ส่วนลด', badgeCls: 'badge-teal', icon: 'percent' }
}

export function StaffAuditTab({ report, multiDay, selectedActorId, onSelectActorId }: Props) {
  const filteredEvents = useMemo<StaffAuditEvent[]>(() => {
    if (selectedActorId === null) return report.events
    return report.events.filter((e) => (e.actorId ?? '') === selectedActorId)
  }, [report.events, selectedActorId])

  if (report.events.length === 0) {
    return (
      <div className="rep-empty rep-empty-ok">
        <div className="rep-empty-ico ok">
          <Icon name="check" size={34} />
        </div>
        <h2>ไม่มีรายการยกเลิกหรือส่วนลดในช่วงเวลานี้</h2>
        <p className="rep-panel-sub">ทุกบิลดำเนินการตามปกติ ไม่มีรายการยกเลิกหรือลดราคา</p>
      </div>
    )
  }

  return (
    <div className="rep-section">
      <div className="rep-staff-grid">
        {report.staffSummary.map((s) => {
          const isSelected = selectedActorId === s.actorId
          const voidCount = s.voidBillCount + s.voidLineCount + s.cancelBillCount
          const voidAmount = s.voidBillAmountSatang + s.voidLineAmountSatang + s.cancelBillAmountSatang
          const totalAmount = voidAmount + s.discountAmountSatang
          const initial = s.actorName.slice(0, 1) || '?'

          return (
            <button
              key={s.actorId || '__unknown__'}
              type="button"
              className={isSelected ? 'rep-staff-card selected' : 'rep-staff-card'}
              aria-pressed={isSelected}
              onClick={() => onSelectActorId(isSelected ? null : s.actorId)}
            >
              <span className="rep-staff-head">
                <span className="rep-staff-id">
                  <span className="rep-avatar" aria-hidden="true">
                    {initial}
                  </span>
                  <span className="rep-staff-meta">
                    <span className="rep-staff-name">{s.actorName}</span>
                    <span className="rep-panel-sub">{s.totalEvents} รายการในช่วงนี้</span>
                  </span>
                </span>
                <span className={isSelected ? 'badge badge-teal' : 'badge badge-neutral'}>
                  {isSelected ? 'กำลังกรองคนนี้' : 'ดูเฉพาะคนนี้'}
                </span>
              </span>

              <span className="rep-staff-metrics tabular">
                <span className="rep-st-col">
                  <span className="rep-st-lbl">ยกเลิก ({voidCount} ครั้ง)</span>
                  <span className="rep-st-val rep-txt-danger">{formatBahtSymbol(voidAmount)}</span>
                </span>
                <span className="rep-st-col">
                  <span className="rep-st-lbl">ส่วนลด ({s.discountCount} ครั้ง)</span>
                  <span className="rep-st-val primary">{formatBahtSymbol(s.discountAmountSatang)}</span>
                </span>
                <span className="rep-st-col">
                  <span className="rep-st-lbl">รวมยอด</span>
                  <span className="rep-st-val">{formatBahtSymbol(totalAmount)}</span>
                </span>
              </span>
            </button>
          )
        })}
      </div>

      <div className="rep-panel">
        <div className="rep-panel-head">
          <div className="rep-panel-title">
            <Icon name="shield" />
            <h2>ประวัติการยกเลิกและส่วนลด</h2>
          </div>
          {selectedActorId !== null ? (
            <button type="button" className="btn" onClick={() => onSelectActorId(null)}>
              <Icon name="users" />
              แสดงพนักงานทุกคน
            </button>
          ) : (
            <span className="rep-panel-sub">{filteredEvents.length} รายการ</span>
          )}
        </div>

        <div className="rep-table-wrap">
          <table className="rep-tbl">
            <thead>
              <tr>
                <th>เวลา</th>
                <th>พนักงาน</th>
                <th>เลขบิล</th>
                <th>ประเภท</th>
                <th className="num">ยอดเงิน</th>
                <th>เหตุผล</th>
              </tr>
            </thead>
            <tbody>
              {filteredEvents.map((ev) => {
                const meta = auditActionMeta(ev.action)
                return (
                  <tr key={ev.id}>
                    <td className="tabular">
                      <strong>{multiDay ? formatThaiDateTime(ev.createdAt) : formatThaiTime(ev.createdAt)}</strong>
                    </td>
                    <td>
                      <strong>{ev.actorName || 'ไม่ระบุผู้ทำ'}</strong>
                    </td>
                    <td className="rep-bill-no tabular">{ev.billNo ?? '—'}</td>
                    <td>
                      <span className={`badge ${meta.badgeCls}`}>
                        <Icon name={meta.icon} size={18} />
                        {meta.label}
                      </span>
                    </td>
                    <td className="num rep-money-bold tabular">
                      {ev.amountSatang !== null ? formatBahtSymbol(ev.amountSatang) : '—'}
                    </td>
                    <td>{ev.reason ?? '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
