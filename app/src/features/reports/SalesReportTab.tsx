// Step 7 Sales & PromptPay reconciliation tab (owner) and Shift Summary view (cashier).
import { Icon } from '../../components/Icon'
import type { DateRange, SalesReportResult, ShiftReportResult, ShiftReportRow } from '../../lib/reports'
import {
  formatBahtSymbol,
  formatSharePct,
  formatSignedBahtSymbol,
  formatThaiDate,
  formatThaiDateTime,
  formatThaiTime,
} from './reportFormat'

interface Props {
  isOwner: boolean
  sales: SalesReportResult
  shifts: ShiftReportResult
  range: DateRange
  onSelect7Days: () => void
}

function shiftTitle(row: ShiftReportRow, multiDay: boolean): string {
  const start = multiDay ? formatThaiDateTime(row.openedAt) : formatThaiTime(row.openedAt)
  const end = row.closedAt ? formatThaiTime(row.closedAt) : 'ปัจจุบัน'
  return `${start} – ${end}`
}

function ShiftCard({ row, multiDay }: { row: ShiftReportRow; multiDay: boolean }) {
  const isOpen = !row.closedAt
  const shiftNetSatang = row.cashSalesSatang - row.cashRefundsSatang + row.promptpayNetSatang

  return (
    <div className={isOpen ? 'rep-shift-card open-shift' : 'rep-shift-card'}>
      <div className="rep-shift-top">
        <div className="rep-shift-name tabular">กะ {shiftTitle(row, multiDay)}</div>
        <span className={isOpen ? 'badge badge-teal' : 'badge badge-ok'}>
          <Icon name={isOpen ? 'clock' : 'check'} size={18} />
          {isOpen ? 'กำลังเปิดกะ' : 'ปิดกะแล้ว'}
        </span>
      </div>

      <div className="rep-shift-stats tabular">
        <div className="rep-st-col">
          <span className="rep-st-lbl">รวมยอดกะ</span>
          <span className="rep-st-val primary">{formatBahtSymbol(shiftNetSatang)}</span>
        </div>
        <div className="rep-st-col">
          <span className="rep-st-lbl">รับเงินสด</span>
          <span className="rep-st-val">{formatBahtSymbol(row.cashSalesSatang)}</span>
        </div>
        <div className="rep-st-col">
          <span className="rep-st-lbl">PromptPay</span>
          <span className="rep-st-val">{formatBahtSymbol(row.promptpayNetSatang)}</span>
        </div>
      </div>

      <div className="rep-shift-detail tabular">
        <span>เงินเปิดลิ้นชัก {formatBahtSymbol(row.openingCashSatang)}</span>
        {row.cashRefundsSatang > 0 && (
          <span className="rep-txt-danger">คืนเงินสด -{formatBahtSymbol(row.cashRefundsSatang)}</span>
        )}
        <span>เงินสดคาดหวัง {formatBahtSymbol(row.expectedCashSatang)}</span>
        {row.countedCashSatang !== null && <span>นับจริง {formatBahtSymbol(row.countedCashSatang)}</span>}
      </div>

      <div className="rep-shift-foot">
        <span>
          ผู้เปิดกะ: <strong>{row.openedByName || 'ไม่ระบุ'}</strong>
          {row.closedByName && row.closedByName !== row.openedByName ? ` · ปิดกะ: ${row.closedByName}` : ''} ·{' '}
          {row.billCount.toLocaleString('th-TH')} บิล
        </span>
        {row.cashDiffSatang === null ? (
          <span className="badge badge-neutral">รอปิดกะ</span>
        ) : row.cashDiffSatang === 0 ? (
          <span className="badge badge-ok">
            <Icon name="check" size={18} />
            ลิ้นชักตรงยอด ({formatBahtSymbol(0)})
          </span>
        ) : row.cashDiffSatang > 0 ? (
          <span className="badge badge-warn">
            <Icon name="alert" size={18} />
            เกิน {formatSignedBahtSymbol(row.cashDiffSatang)}
          </span>
        ) : (
          <span className="badge badge-danger">
            <Icon name="alert" size={18} />
            ขาด {formatSignedBahtSymbol(row.cashDiffSatang)}
          </span>
        )}
      </div>
    </div>
  )
}

export function SalesReportTab({ isOwner, sales, shifts, range, onSelect7Days }: Props) {
  const multiDay = range.from !== range.to

  if (!isOwner) {
    // Cashier view: shift totals and per-shift cards only
    const totalShiftNet =
      shifts.totals.cashSalesSatang - shifts.totals.cashRefundsSatang + shifts.totals.promptpayNetSatang

    if (shifts.rows.length === 0) {
      return (
        <div className="rep-empty">
          <div className="rep-empty-ico">
            <Icon name="clock" size={34} />
          </div>
          <h2>ยังไม่มีข้อมูลกะในช่วงเวลาที่เลือก</h2>
          <p className="rep-panel-sub">ลองเปลี่ยนช่วงวันที่ด้านบน หรือเปิดกะเพื่อเริ่มรับชำระเงิน</p>
          <button type="button" className="btn btn-primary" onClick={onSelect7Days}>
            <Icon name="calendar" />
            ดูยอด 7 วันล่าสุด
          </button>
        </div>
      )
    }

    return (
      <div className="rep-section">
        <div className="rep-kpi-grid-4">
          <div className="rep-kpi-card kpi-teal">
            <div className="rep-kpi-head">
              <Icon name="chart" size={20} />
              ยอดขายรวมทุกกะ
            </div>
            <div className="rep-kpi-val tabular">{formatBahtSymbol(totalShiftNet)}</div>
            <div className="rep-kpi-sub">เฉพาะยอดรับชำระในกะ</div>
          </div>
          <div className="rep-kpi-card">
            <div className="rep-kpi-head">
              <Icon name="cash" size={20} />
              รับเงินสดรวม
            </div>
            <div className="rep-kpi-val tabular">{formatBahtSymbol(shifts.totals.cashSalesSatang)}</div>
            <div className="rep-kpi-sub">
              {shifts.totals.cashRefundsSatang > 0
                ? `คืนเงินสด ${formatBahtSymbol(shifts.totals.cashRefundsSatang)}`
                : 'เทียบเงินสดในลิ้นชัก'}
            </div>
          </div>
          <div className="rep-kpi-card">
            <div className="rep-kpi-head">
              <Icon name="qr" size={20} />
              รับ PromptPay รวม
            </div>
            <div className="rep-kpi-val tabular">{formatBahtSymbol(shifts.totals.promptpayNetSatang)}</div>
            <div className="rep-kpi-sub">เทียบยอดสลิปโอน</div>
          </div>
          <div className="rep-kpi-card kpi-gold">
            <div className="rep-kpi-head">
              <Icon name="receipt" size={20} />
              จำนวนบิลทั้งหมด
            </div>
            <div className="rep-kpi-val tabular">{shifts.totals.billCount.toLocaleString('th-TH')} บิล</div>
            <div className="rep-kpi-sub">รวม {shifts.totals.shiftCount} กะ</div>
          </div>
        </div>

        <div className="rep-panel">
          <div className="rep-panel-head">
            <div className="rep-panel-title">
              <Icon name="clock" />
              <h2>สรุปกะและการรับชำระ</h2>
            </div>
            <span className="rep-panel-sub">{shifts.totals.shiftCount} กะ ในช่วงเวลานี้</span>
          </div>
          <div className="rep-shift-grid">
            {shifts.rows.map((row) => (
              <ShiftCard key={row.shiftId} row={row} multiDay={multiDay} />
            ))}
          </div>
        </div>
      </div>
    )
  }

  // Owner view
  const { kpis, dailyRows, promptpayLedger } = sales
  const isEmpty = kpis.billCount === 0 && promptpayLedger.length === 0 && shifts.rows.length === 0

  if (isEmpty) {
    return (
      <div className="rep-empty">
        <div className="rep-empty-ico">
          <Icon name="chart" size={34} />
        </div>
        <h2>ยังไม่มีข้อมูลในช่วงเวลาที่เลือก</h2>
        <p className="rep-panel-sub">ลองเปลี่ยนช่วงวันที่ด้านบน หรือกลับมาตรวจอีกครั้งหลังมีการขาย</p>
        <button type="button" className="btn btn-primary" onClick={onSelect7Days}>
          <Icon name="calendar" />
          ดูยอด 7 วันล่าสุด
        </button>
      </div>
    )
  }

  return (
    <div className="rep-section">
      <div className="rep-kpi-grid-4">
        <div className="rep-kpi-card kpi-teal">
          <div className="rep-kpi-head">
            <Icon name="chart" size={20} />
            ยอดขายสุทธิ
          </div>
          <div className="rep-kpi-val tabular">{formatBahtSymbol(kpis.netSalesSatang)}</div>
          <div className="rep-kpi-sub">หักส่วนลดและยกเลิกแล้ว</div>
        </div>
        <div className="rep-kpi-card">
          <div className="rep-kpi-head">
            <Icon name="cash" size={20} />
            เงินสด
          </div>
          <div className="rep-kpi-val tabular">{formatBahtSymbol(kpis.cashNetSatang)}</div>
          <div className="rep-kpi-sub tabular">{formatSharePct(kpis.cashNetSatang, kpis.netSalesSatang)} ของยอดขาย</div>
        </div>
        <div className="rep-kpi-card">
          <div className="rep-kpi-head">
            <Icon name="qr" size={20} />
            PromptPay
          </div>
          <div className="rep-kpi-val tabular">{formatBahtSymbol(kpis.promptpayNetSatang)}</div>
          <div className="rep-kpi-sub tabular">
            {formatSharePct(kpis.promptpayNetSatang, kpis.netSalesSatang)} ของยอดขาย
          </div>
        </div>
        <div className="rep-kpi-card kpi-gold">
          <div className="rep-kpi-head">
            <Icon name="receipt" size={20} />
            จำนวนบิล
          </div>
          <div className="rep-kpi-val tabular">{kpis.billCount.toLocaleString('th-TH')} บิล</div>
          <div className="rep-kpi-sub tabular">เฉลี่ย {formatBahtSymbol(kpis.avgBillSatang)} / บิล</div>
        </div>
      </div>

      <div className="rep-panel">
        <div className="rep-panel-head">
          <div className="rep-panel-title">
            <Icon name="clock" />
            <h2>สรุปกะและการรับชำระ</h2>
          </div>
          <span className="rep-panel-sub">{shifts.totals.shiftCount} กะ ในช่วงเวลานี้</span>
        </div>
        {shifts.rows.length === 0 ? (
          <p className="rep-panel-sub">ยังไม่มีการเปิดกะในช่วงเวลานี้</p>
        ) : (
          <div className="rep-shift-grid">
            {shifts.rows.map((row) => (
              <ShiftCard key={row.shiftId} row={row} multiDay={multiDay} />
            ))}
          </div>
        )}
      </div>

      {multiDay && dailyRows.length > 0 && (
        <div className="rep-panel">
          <div className="rep-panel-head">
            <div className="rep-panel-title">
              <Icon name="calendar" />
              <h2>สรุปยอดขายรายวัน</h2>
            </div>
            <span className="rep-panel-sub">{dailyRows.length} วัน</span>
          </div>
          <div className="rep-table-wrap">
            <table className="rep-tbl">
              <thead>
                <tr>
                  <th>วันที่</th>
                  <th className="num">จำนวนบิล</th>
                  <th className="num">ส่วนลด</th>
                  <th className="num">เงินสด</th>
                  <th className="num">PromptPay</th>
                  <th className="num">ยอดขายสุทธิ</th>
                </tr>
              </thead>
              <tbody>
                {dailyRows.map((d) => (
                  <tr key={d.saleDate}>
                    <td className="tabular">
                      <strong>{formatThaiDate(d.saleDate)}</strong>
                    </td>
                    <td className="num tabular">{d.billCount.toLocaleString('th-TH')} บิล</td>
                    <td className="num tabular">{formatBahtSymbol(d.discountTotalSatang)}</td>
                    <td className="num tabular">{formatBahtSymbol(d.cashNetSatang)}</td>
                    <td className="num tabular">{formatBahtSymbol(d.promptpayNetSatang)}</td>
                    <td className="num rep-money-bold tabular">{formatBahtSymbol(d.netSalesSatang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="rep-panel">
        <div className="rep-panel-head">
          <div className="rep-panel-title">
            <Icon name="qr" />
            <h2>รายการโอน PromptPay (เทียบยอดธนาคาร)</h2>
          </div>
          <span className="rep-panel-sub">ใช้ไล่เทียบกับยอดเงินเข้าในแอปธนาคารทีละรายการ</span>
        </div>
        {promptpayLedger.length === 0 ? (
          <p className="rep-panel-sub">ยังไม่มีรายการโอน PromptPay ในช่วงเวลานี้</p>
        ) : (
          <div className="rep-table-wrap">
            <table className="rep-tbl">
              <thead>
                <tr>
                  <th>เวลา</th>
                  <th>เลขบิล</th>
                  <th>อ้างอิง</th>
                  <th className="num">ยอดเงิน</th>
                  <th>สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {promptpayLedger.map((r) => (
                  <tr key={r.id}>
                    <td className="tabular">
                      <strong>{multiDay ? formatThaiDateTime(r.paidAt) : formatThaiTime(r.paidAt)}</strong>
                    </td>
                    <td className="rep-bill-no tabular">{r.billNo || '—'}</td>
                    <td>{r.promptpayRef ?? 'ไม่ระบุอ้างอิง'}</td>
                    <td className={r.isRefund ? 'num rep-money-bold rep-txt-danger tabular' : 'num rep-money-bold tabular'}>
                      {formatBahtSymbol(r.amountSatang)}
                    </td>
                    <td>
                      <span className={r.isRefund ? 'badge badge-danger' : 'badge badge-ok'}>
                        <Icon name={r.isRefund ? 'undo' : 'check'} size={18} />
                        {r.isRefund ? 'คืนเงินแล้ว' : 'รับเงินแล้ว'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
