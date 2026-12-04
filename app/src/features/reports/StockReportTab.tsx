// Step 7 Stock Valuation, Stocktake Variance & Waste Log tab (owner only).
import { useMemo } from 'react'
import { Icon } from '../../components/Icon'
import type { StockReportResult } from '../../lib/reports'
import { formatCost, formatQty } from '../stock/stockFormat'
import { formatBahtSymbol, formatSignedBahtSymbol, formatThaiDateTime } from './reportFormat'

interface Props {
  report: StockReportResult
}

export function StockReportTab({ report }: Props) {
  const { items, wasteEvents, stocktakeEvents, totals } = report

  // Sort by current stock value descending so highest-value ingredients appear first
  const valuedItems = useMemo(
    () =>
      [...items].sort(
        (a, b) => b.stockValueSatang - a.stockValueSatang || a.stockName.localeCompare(b.stockName, 'th'),
      ),
    [items],
  )

  const varianceCounts = useMemo(() => {
    let short = 0
    let over = 0
    for (const ev of stocktakeEvents) {
      if (ev.diffQty < 0) short += 1
      else if (ev.diffQty > 0) over += 1
    }
    return { short, over }
  }, [stocktakeEvents])

  const diffCardCls =
    totals.netStocktakeDiffValueSatang < 0
      ? 'rep-kpi-card kpi-danger'
      : totals.netStocktakeDiffValueSatang > 0
        ? 'rep-kpi-card kpi-ok'
        : 'rep-kpi-card'

  return (
    <div className="rep-section">
      <div className="rep-kpi-grid-3">
        <div className="rep-kpi-card kpi-teal">
          <div className="rep-kpi-head">
            <Icon name="box" size={20} />
            มูลค่าสต็อกคงเหลือ
          </div>
          <div className="rep-kpi-val tabular">{formatBahtSymbol(totals.totalStockValueSatang)}</div>
          <div className="rep-kpi-sub">คำนวณจากต้นทุนเฉลี่ยปัจจุบัน ({items.length} รายการ)</div>
        </div>

        <div className={totals.totalWasteValueSatang > 0 ? 'rep-kpi-card kpi-warn' : 'rep-kpi-card'}>
          <div className="rep-kpi-head">
            <Icon name="trash" size={20} />
            มูลค่าของเสีย
          </div>
          <div className="rep-kpi-val tabular">{formatBahtSymbol(totals.totalWasteValueSatang)}</div>
          <div className="rep-kpi-sub">{wasteEvents.length} รายการในช่วงเวลานี้</div>
        </div>

        <div className={diffCardCls}>
          <div className="rep-kpi-head">
            <Icon name="clip" size={20} />
            ส่วนต่างนับสต็อก
          </div>
          <div className="rep-kpi-val tabular">{formatSignedBahtSymbol(totals.netStocktakeDiffValueSatang)}</div>
          <div className="rep-kpi-sub">
            {stocktakeEvents.length === 0
              ? 'ไม่มีรายการนับสต็อกในช่วงนี้'
              : `ขาด ${varianceCounts.short} รายการ · เกิน ${varianceCounts.over} รายการ`}
          </div>
        </div>
      </div>

      <div className="rep-panel">
        <div className="rep-panel-head">
          <div className="rep-panel-title">
            <Icon name="box" />
            <h2>มูลค่าสต็อกคงเหลือปัจจุบัน</h2>
          </div>
          <span className="rep-panel-sub">คำนวณจากยอดคงเหลือ × ต้นทุนเฉลี่ย</span>
        </div>
        {valuedItems.length === 0 ? (
          <p className="rep-panel-sub">ยังไม่มีรายการวัตถุดิบหรือสินค้าในระบบ</p>
        ) : (
          <div className="rep-table-wrap">
            <table className="rep-tbl">
              <thead>
                <tr>
                  <th>วัตถุดิบ / สินค้า</th>
                  <th className="num">คงเหลือ</th>
                  <th className="num">ต้นทุนเฉลี่ย</th>
                  <th className="num">มูลค่ารวม</th>
                </tr>
              </thead>
              <tbody>
                {valuedItems.map((it) => (
                  <tr key={it.stockItemId}>
                    <td>
                      <strong>{it.stockName}</strong>
                    </td>
                    <td className="num tabular">
                      {formatQty(it.currentQty)} {it.unit}
                    </td>
                    <td className="num tabular">
                      ฿{formatCost(it.avgCostBaht)} / {it.unit}
                    </td>
                    <td className="num rep-money-bold tabular">{formatBahtSymbol(it.stockValueSatang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rep-panel">
        <div className="rep-panel-head">
          <div className="rep-panel-title">
            <Icon name="clip" />
            <h2>ส่วนต่างจากการนับสต็อก</h2>
          </div>
          <span className="rep-panel-sub">เทียบยอดในระบบกับยอดนับจริงปิดร้าน</span>
        </div>
        {stocktakeEvents.length === 0 ? (
          <p className="rep-panel-sub">ไม่มีบันทึกการนับสต็อกในช่วงเวลานี้</p>
        ) : (
          <div className="rep-table-wrap">
            <table className="rep-tbl">
              <thead>
                <tr>
                  <th>วันที่ / เวลา</th>
                  <th>รายการ</th>
                  <th className="num">ส่วนต่างจำนวน</th>
                  <th>เหตุผล</th>
                  <th className="num">ส่วนต่างเป็นเงิน</th>
                </tr>
              </thead>
              <tbody>
                {stocktakeEvents.map((ev) => {
                  const sign = ev.diffQty > 0 ? '+' : ''
                  const cls = ev.diffValueSatang < 0 ? 'rep-txt-danger' : ev.diffValueSatang > 0 ? 'rep-txt-ok' : ''
                  return (
                    <tr key={ev.id}>
                      <td className="tabular">{formatThaiDateTime(ev.createdAt)}</td>
                      <td>
                        <strong>{ev.stockName}</strong>
                      </td>
                      <td className={`num tabular ${cls}`}>
                        {sign}
                        {formatQty(ev.diffQty)} {ev.unit}
                      </td>
                      <td>{ev.reason ?? 'นับสต็อกปิดร้าน'}</td>
                      <td className={`num rep-money-bold tabular ${cls}`}>
                        {formatSignedBahtSymbol(ev.diffValueSatang)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rep-panel">
        <div className="rep-panel-head">
          <div className="rep-panel-title">
            <Icon name="trash" />
            <h2>ประวัติของเสีย</h2>
          </div>
          <span className="rep-panel-sub">รายการของเสียที่บันทึกในช่วงเวลานี้</span>
        </div>
        {wasteEvents.length === 0 ? (
          <p className="rep-panel-sub">ไม่มีบันทึกของเสียในช่วงเวลานี้</p>
        ) : (
          <div className="rep-table-wrap">
            <table className="rep-tbl">
              <thead>
                <tr>
                  <th>วันที่ / เวลา</th>
                  <th>รายการ</th>
                  <th className="num">จำนวน</th>
                  <th>เหตุผล</th>
                  <th className="num">มูลค่าของเสีย</th>
                </tr>
              </thead>
              <tbody>
                {wasteEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td className="tabular">{formatThaiDateTime(ev.createdAt)}</td>
                    <td>
                      <strong>{ev.stockName}</strong>
                    </td>
                    <td className="num tabular">
                      {formatQty(ev.qty)} {ev.unit}
                    </td>
                    <td>
                      <span className="badge badge-warn">{ev.reason ?? 'ไม่ระบุเหตุผล'}</span>
                    </td>
                    <td className="num rep-money-bold rep-txt-danger tabular">
                      {formatBahtSymbol(ev.valueSatang)}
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
