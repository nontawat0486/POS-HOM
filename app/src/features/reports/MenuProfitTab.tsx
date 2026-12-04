// Step 7 Menu Sales & Gross Profit tab (owner only).
import { useMemo, useState } from 'react'
import { Icon } from '../../components/Icon'
import type { MenuProfitReportResult } from '../../lib/reports'
import { formatBahtSymbol, formatSharePct } from './reportFormat'

type MenuSort = 'best' | 'worst' | 'profit'

interface Props {
  report: MenuProfitReportResult
  onSelect7Days: () => void
}

export function MenuProfitTab({ report, onSelect7Days }: Props) {
  const [sortBy, setSortBy] = useState<MenuSort>('best')

  const sortedRows = useMemo(() => {
    const list = [...report.rows]
    if (sortBy === 'best') {
      list.sort((a, b) => b.qtySold - a.qtySold || b.revenueSatang - a.revenueSatang || a.menuName.localeCompare(b.menuName, 'th'))
    } else if (sortBy === 'worst') {
      list.sort((a, b) => a.qtySold - b.qtySold || a.revenueSatang - b.revenueSatang || a.menuName.localeCompare(b.menuName, 'th'))
    } else {
      list.sort((a, b) => b.grossProfitSatang - a.grossProfitSatang || b.revenueSatang - a.revenueSatang || a.menuName.localeCompare(b.menuName, 'th'))
    }
    return list
  }, [report.rows, sortBy])

  if (report.rows.length === 0) {
    return (
      <div className="rep-empty">
        <div className="rep-empty-ico">
          <Icon name="utensils" size={34} />
        </div>
        <h2>ยังไม่มีข้อมูลยอดขายเมนูในช่วงเวลาที่เลือก</h2>
        <p className="rep-panel-sub">ลองเปลี่ยนช่วงวันที่ด้านบน หรือกลับมาตรวจอีกครั้งหลังมีการขาย</p>
        <button type="button" className="btn btn-primary" onClick={onSelect7Days}>
          <Icon name="calendar" />
          ดูยอด 7 วันล่าสุด
        </button>
      </div>
    )
  }

  const { totals } = report

  return (
    <div className="rep-section">
      <div className="rep-kpi-grid-3">
        <div className="rep-kpi-card kpi-teal">
          <div className="rep-kpi-head">
            <Icon name="chart" size={20} />
            รายได้รวม
          </div>
          <div className="rep-kpi-val tabular">{formatBahtSymbol(totals.revenueSatang)}</div>
          <div className="rep-kpi-sub">
            จาก {report.rows.length} เมนู ({totals.qtySold.toLocaleString('th-TH')} รายการ)
          </div>
        </div>
        <div className="rep-kpi-card">
          <div className="rep-kpi-head">
            <Icon name="box" size={20} />
            ต้นทุนตามสูตร
          </div>
          <div className="rep-kpi-val tabular">{formatBahtSymbol(totals.estCostSatang)}</div>
          <div className="rep-kpi-sub tabular">
            {formatSharePct(totals.estCostSatang, totals.revenueSatang)} ของรายได้
          </div>
        </div>
        <div className="rep-kpi-card kpi-ok">
          <div className="rep-kpi-head">
            <Icon name="percent" size={20} />
            กำไรขั้นต้น
          </div>
          <div className="rep-kpi-val tabular">{formatBahtSymbol(totals.grossProfitSatang)}</div>
          <div className="rep-kpi-sub tabular">
            อัตรากำไร <strong>{totals.marginPct.toFixed(1)}%</strong>
          </div>
        </div>
      </div>

      <div className="rep-panel">
        <div className="rep-panel-head">
          <div className="rep-panel-title">
            <Icon name="utensils" />
            <h2>อันดับเมนูและกำไรขั้นต้น</h2>
          </div>
          <div className="rep-pills" role="group" aria-label="เรียงลำดับเมนู">
            <button
              type="button"
              className={sortBy === 'best' ? 'rep-pill on' : 'rep-pill'}
              onClick={() => setSortBy('best')}
            >
              ขายดีสุด
            </button>
            <button
              type="button"
              className={sortBy === 'worst' ? 'rep-pill on' : 'rep-pill'}
              onClick={() => setSortBy('worst')}
            >
              ขายน้อยสุด
            </button>
            <button
              type="button"
              className={sortBy === 'profit' ? 'rep-pill on' : 'rep-pill'}
              onClick={() => setSortBy('profit')}
            >
              กำไรสูงสุด
            </button>
          </div>
        </div>

        <div className="rep-menu-list">
          {sortedRows.map((row, idx) => {
            const marginCls = row.marginPct >= 60 ? 'badge-ok' : row.marginPct >= 45 ? 'badge-teal' : 'badge-warn'
            return (
              <div key={row.menuItemId} className="rep-menu-row">
                <div className={idx === 0 ? 'rep-rank-circle top1 tabular' : 'rep-rank-circle tabular'}>
                  #{idx + 1}
                </div>
                <div className="rep-menu-info">
                  <div className="rep-m-name">{row.menuName}</div>
                  <div className="rep-m-cat">{row.categoryName}</div>
                </div>
                <div className="rep-m-metric tabular">
                  <span className="rep-m-lbl">ขายได้</span>
                  <span className="rep-m-val">{row.qtySold.toLocaleString('th-TH')}</span>
                </div>
                <div className="rep-m-metric tabular">
                  <span className="rep-m-lbl">รายได้</span>
                  <span className="rep-m-val">{formatBahtSymbol(row.revenueSatang)}</span>
                </div>
                <div className="rep-m-metric tabular">
                  <span className="rep-m-lbl">ต้นทุนตามสูตร</span>
                  <span className="rep-m-val">{formatBahtSymbol(row.estCostSatang)}</span>
                </div>
                <div className="rep-m-metric tabular">
                  <span className="rep-m-lbl">กำไรขั้นต้น</span>
                  <span className="rep-m-val profit">{formatBahtSymbol(row.grossProfitSatang)}</span>
                </div>
                <div className="rep-m-badge">
                  <span className={`badge ${marginCls} tabular`}>{row.marginPct.toFixed(1)}%</span>
                </div>
              </div>
            )
          })}
        </div>
        <p className="rep-footnote">
          หมายเหตุ: รายได้คำนวณก่อนส่วนลดท้ายบิล และต้นทุนคำนวณจากต้นทุนเฉลี่ยปัจจุบัน
        </p>
      </div>
    </div>
  )
}
