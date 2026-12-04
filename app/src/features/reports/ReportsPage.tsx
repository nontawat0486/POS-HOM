// Step 7 Reports container (owner: 4 tabs + CSV export; cashier: shift summary only; server: blocked).
import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useMemo, useState } from 'react'
import { Icon } from '../../components/Icon'
import { db } from '../../core'
import type { LocalUser, Row } from '../../db/schema'
import { useOnline } from '../../hooks'
import { toBaht } from '../../lib/money'
import {
  computeMenuProfitReport,
  computeSalesReport,
  computeShiftReport,
  computeStaffAuditReport,
  computeStockReport,
  exportRowsToCsv,
  getDateRangePreset,
  toBangkokDateIso,
  type DatePreset,
  type DateRange,
} from '../../lib/reports'
import { MenuProfitTab } from './MenuProfitTab'
import { SalesReportTab } from './SalesReportTab'
import { StaffAuditTab, auditActionMeta } from './StaffAuditTab'
import { StockReportTab } from './StockReportTab'
import { downloadCsvFile, formatRangeCaption, formatThaiDate, formatThaiDateTime, formatThaiTime } from './reportFormat'

type ReportTab = 'sales' | 'menu' | 'stock' | 'audit'

interface Props {
  user: LocalUser
  onBackHome: () => void
}

const TAB_TITLES: Record<ReportTab, string> = {
  sales: 'รายงานยอดขายและการชำระเงิน',
  menu: 'เมนูขายดีและกำไร',
  stock: 'สต็อก ของเสีย และส่วนต่าง',
  audit: 'การยกเลิกและส่วนลดรายพนักงาน',
}

type ReportSnapshot =
  | {
      kind: 'sales'
      orders: Row[]
      payments: Row[]
      shifts: Row[]
      profiles: Row[]
    }
  | {
      kind: 'menu'
      orders: Row[]
      lines: Row[]
      lineModifiers: Row[]
      menuItems: Row[]
      categories: Row[]
      recipes: Row[]
      modifierEffects: Row[]
      stockItems: Row[]
    }
  | {
      kind: 'stock'
      stockItems: Row[]
      stockMovements: Row[]
    }
  | {
      kind: 'audit'
      auditLogs: Row[]
      profiles: Row[]
      orders: Row[]
    }

export function ReportsPage({ user, onBackHome }: Props) {
  const isOwner = user.role === 'owner'
  const isManager = isOwner || user.role === 'cashier'
  const online = useOnline()

  const [tab, setTab] = useState<ReportTab>('sales')
  const [preset, setPreset] = useState<DatePreset | 'custom'>('today')
  const [range, setRange] = useState<DateRange>(() => getDateRangePreset('today'))
  const [draftFrom, setDraftFrom] = useState(() => getDateRangePreset('today').from)
  const [draftTo, setDraftTo] = useState(() => getDateRangePreset('today').to)
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const activeTab: ReportTab = isOwner ? tab : 'sales'

  useEffect(() => {
    if (!isOwner && tab !== 'sales') setTab('sales')
  }, [isOwner, tab])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 3000)
    return () => clearTimeout(t)
  }, [notice])

  // Offline-first: read only the local Dexie tables required by the active role & tab
  const snap = useLiveQuery<ReportSnapshot | null>(async () => {
    if (user.role !== 'owner' && user.role !== 'cashier') return null

    if (user.role === 'cashier' || tab === 'sales') {
      const [orders, payments, shifts, profiles] = await Promise.all([
        db.table('orders').toArray() as Promise<Row[]>,
        db.table('payments').toArray() as Promise<Row[]>,
        db.table('cash_shifts').toArray() as Promise<Row[]>,
        db.table('profiles').toArray() as Promise<Row[]>,
      ])
      return { kind: 'sales', orders, payments, shifts, profiles }
    }

    if (tab === 'menu') {
      const [orders, lines, lineModifiers, menuItems, categories, recipes, modifierEffects, stockItems] =
        await Promise.all([
          db.table('orders').toArray() as Promise<Row[]>,
          db.table('order_lines').toArray() as Promise<Row[]>,
          db.table('order_line_modifiers').toArray() as Promise<Row[]>,
          db.table('menu_items').toArray() as Promise<Row[]>,
          db.table('categories').toArray() as Promise<Row[]>,
          db.table('recipes').toArray() as Promise<Row[]>,
          db.table('modifier_effects').toArray() as Promise<Row[]>,
          db.table('stock_items').toArray() as Promise<Row[]>,
        ])
      return {
        kind: 'menu',
        orders,
        lines,
        lineModifiers,
        menuItems,
        categories,
        recipes,
        modifierEffects,
        stockItems,
      }
    }

    if (tab === 'stock') {
      const [stockItems, stockMovements] = await Promise.all([
        db.table('stock_items').toArray() as Promise<Row[]>,
        db.table('stock_movements').toArray() as Promise<Row[]>,
      ])
      return { kind: 'stock', stockItems, stockMovements }
    }

    const [auditLogs, profiles, orders] = await Promise.all([
      db.table('audit_log').toArray() as Promise<Row[]>,
      db.table('profiles').toArray() as Promise<Row[]>,
      db.table('orders').toArray() as Promise<Row[]>,
    ])
    return { kind: 'audit', auditLogs, profiles, orders }
  }, [user.role, tab, range.from, range.to])

  const salesReport = useMemo(
    () => (snap?.kind === 'sales' ? computeSalesReport(snap.orders, snap.payments, snap.profiles, range) : null),
    [snap, range],
  )
  const shiftReport = useMemo(
    () => (snap?.kind === 'sales' ? computeShiftReport(snap.shifts, snap.orders, snap.payments, snap.profiles, range) : null),
    [snap, range],
  )
  const menuReport = useMemo(
    () =>
      snap?.kind === 'menu' && isOwner
        ? computeMenuProfitReport(
            snap.orders,
            snap.lines,
            snap.lineModifiers,
            snap.menuItems,
            snap.categories,
            snap.recipes,
            snap.modifierEffects,
            snap.stockItems,
            range,
          )
        : null,
    [snap, isOwner, range],
  )
  const stockReport = useMemo(
    () => (snap?.kind === 'stock' && isOwner ? computeStockReport(snap.stockItems, snap.stockMovements, range) : null),
    [snap, isOwner, range],
  )
  const auditReport = useMemo(
    () =>
      snap?.kind === 'audit' && isOwner
        ? computeStaffAuditReport(snap.auditLogs, snap.profiles, snap.orders, range)
        : null,
    [snap, isOwner, range],
  )

  const activeReady = snap !== undefined && snap !== null && snap.kind === activeTab

  if (!isManager) return null

  function selectPreset(next: DatePreset) {
    const r = getDateRangePreset(next)
    setPreset(next)
    setRange(r)
    setDraftFrom(r.from)
    setDraftTo(r.to)
  }

  function openCustomRange() {
    setPreset('custom')
    setDraftFrom(range.from)
    setDraftTo(range.to)
  }

  function applyCustomRange() {
    if (!draftFrom || !draftTo) return
    const from = draftFrom <= draftTo ? draftFrom : draftTo
    const to = draftFrom <= draftTo ? draftTo : draftFrom
    setDraftFrom(from)
    setDraftTo(to)
    setRange({ from, to })
    setNotice('อัปเดตรายงานตามวันที่เลือกแล้ว')
  }

  function handleExportCsv() {
    if (!isOwner || !activeReady) return
    const dateTag = range.from === range.to ? range.from : `${range.from}_${range.to}`

    if (activeTab === 'sales' && salesReport) {
      const dailyRows: (string | number)[][] = salesReport.dailyRows.map((d) => [
        formatThaiDate(d.saleDate),
        d.billCount,
        toBaht(d.grossSalesSatang),
        toBaht(d.discountTotalSatang),
        toBaht(d.cashNetSatang),
        toBaht(d.promptpayNetSatang),
        toBaht(d.netSalesSatang),
      ])
      const promptpayRows: (string | number)[][] = salesReport.promptpayLedger.map((r) => [
        formatThaiDate(toBangkokDateIso(r.paidAt) ?? r.paidAt),
        formatThaiTime(r.paidAt),
        r.billNo || '',
        r.promptpayRef ?? '',
        toBaht(r.amountSatang),
        r.isRefund ? 'คืนเงินแล้ว' : 'รับเงินแล้ว',
        r.receivedByName,
      ])
      const csv = exportRowsToCsv(
        ['วันที่', 'จำนวนบิล', 'ยอดขายรวม (บาท)', 'ส่วนลด (บาท)', 'เงินสด (บาท)', 'PromptPay (บาท)', 'ยอดขายสุทธิ (บาท)'],
        [
          ...dailyRows,
          [],
          ['รายการโอน PromptPay (เทียบยอดธนาคาร)'],
          ['วันที่', 'เวลา', 'เลขบิล', 'อ้างอิง PromptPay', 'ยอดเงิน (บาท)', 'สถานะ', 'ผู้รับเงิน'],
          ...promptpayRows,
        ],
      )
      downloadCsvFile(`sales-${dateTag}.csv`, csv)
      setNotice('ส่งออกตาราง "ยอดขายและรายการ PromptPay" เรียบร้อยแล้ว')
      return
    }

    if (activeTab === 'menu' && menuReport) {
      const csv = exportRowsToCsv(
        ['เมนู', 'หมวดหมู่', 'จำนวนที่ขาย', 'รายได้ (บาท)', 'ต้นทุนตามสูตร (บาท)', 'กำไรขั้นต้น (บาท)', 'อัตรากำไร (%)'],
        menuReport.rows.map((r) => [
          r.menuName,
          r.categoryName,
          r.qtySold,
          toBaht(r.revenueSatang),
          toBaht(r.estCostSatang),
          toBaht(r.grossProfitSatang),
          r.marginPct,
        ]),
      )
      downloadCsvFile(`menu-profit-${dateTag}.csv`, csv)
      setNotice('ส่งออกตาราง "เมนูขายดีและกำไร" เรียบร้อยแล้ว')
      return
    }

    if (activeTab === 'stock' && stockReport) {
      const csv = exportRowsToCsv(
        [
          'วัตถุดิบ / สินค้า',
          'หน่วย',
          'คงเหลือ',
          'ต้นทุนเฉลี่ย (บาท)',
          'มูลค่าคงเหลือ (บาท)',
          'จำนวนของเสีย',
          'มูลค่าของเสีย (บาท)',
          'ส่วนต่างนับสต็อก (จำนวน)',
          'ส่วนต่างนับสต็อก (บาท)',
        ],
        stockReport.items.map((it) => [
          it.stockName,
          it.unit,
          it.currentQty,
          it.avgCostBaht,
          toBaht(it.stockValueSatang),
          it.wasteQty,
          toBaht(it.wasteValueSatang),
          it.stocktakeDiffQty,
          toBaht(it.stocktakeDiffValueSatang),
        ]),
      )
      downloadCsvFile(`stock-${dateTag}.csv`, csv)
      setNotice('ส่งออกตาราง "สต็อกและของเสีย" เรียบร้อยแล้ว')
      return
    }

    if (activeTab === 'audit' && auditReport) {
      const eventsToExport =
        selectedStaffId === null
          ? auditReport.events
          : auditReport.events.filter((ev) => (ev.actorId ?? '') === selectedStaffId)
      const csv = exportRowsToCsv(
        ['วันเวลา', 'พนักงาน', 'เลขบิล', 'ประเภท', 'ยอดเงิน (บาท)', 'เหตุผล'],
        eventsToExport.map((ev) => [
          formatThaiDateTime(ev.createdAt),
          ev.actorName || 'ไม่ระบุผู้ทำ',
          ev.billNo ?? '',
          auditActionMeta(ev.action).label,
          ev.amountSatang !== null ? toBaht(ev.amountSatang) : '',
          ev.reason ?? '',
        ]),
      )
      downloadCsvFile(`staff-audit-${dateTag}.csv`, csv)
      setNotice('ส่งออกตาราง "ยกเลิกและส่วนลด" เรียบร้อยแล้ว')
    }
  }

  return (
    <section className="page rep-page">
      {!online && (
        <div className="rep-offline-banner" role="status">
          <Icon name="wifi-off" />
          <span>แสดงข้อมูลในเครื่อง — จะอัปเดตครบทุกเครื่องเมื่อเชื่อมต่ออินเทอร์เน็ต</span>
        </div>
      )}

      <div className="rep-page-head">
        <div className="rep-page-head-left">
          <button type="button" className="btn" onClick={onBackHome}>
            <Icon name="left" />
            หน้าหลัก
          </button>
          <div>
            <h1>{isOwner ? TAB_TITLES[activeTab] : 'สรุปกะและการรับชำระ'}</h1>
            <div className="rep-panel-sub">ช่วงเวลา: {formatRangeCaption(preset, range)}</div>
          </div>
        </div>
        {!isOwner && (
          <span className="badge badge-teal">
            <Icon name="clock" size={18} />
            แคชเชียร์ · ดูเฉพาะสรุปกะ
          </span>
        )}
      </div>

      {isOwner && (
        <nav className="rep-tabs" aria-label="หมวดรายงาน">
          <button
            type="button"
            className={activeTab === 'sales' ? 'rep-tab on' : 'rep-tab'}
            onClick={() => setTab('sales')}
          >
            <Icon name="chart" />
            ยอดขาย
          </button>
          <button
            type="button"
            className={activeTab === 'menu' ? 'rep-tab on' : 'rep-tab'}
            onClick={() => setTab('menu')}
          >
            <Icon name="utensils" />
            เมนูและกำไร
          </button>
          <button
            type="button"
            className={activeTab === 'stock' ? 'rep-tab on' : 'rep-tab'}
            onClick={() => setTab('stock')}
          >
            <Icon name="box" />
            สต็อกและของเสีย
          </button>
          <button
            type="button"
            className={activeTab === 'audit' ? 'rep-tab on' : 'rep-tab'}
            onClick={() => setTab('audit')}
          >
            <Icon name="shield" />
            ยกเลิกและส่วนลด
          </button>
        </nav>
      )}

      <div className="rep-date-bar">
        <div className="rep-pills" role="group" aria-label="เลือกช่วงเวลา">
          <button
            type="button"
            className={preset === 'today' ? 'rep-pill on' : 'rep-pill'}
            onClick={() => selectPreset('today')}
          >
            วันนี้
          </button>
          <button
            type="button"
            className={preset === 'yesterday' ? 'rep-pill on' : 'rep-pill'}
            onClick={() => selectPreset('yesterday')}
          >
            เมื่อวาน
          </button>
          <button
            type="button"
            className={preset === '7d' ? 'rep-pill on' : 'rep-pill'}
            onClick={() => selectPreset('7d')}
          >
            7 วันล่าสุด
          </button>
          <button
            type="button"
            className={preset === 'month' ? 'rep-pill on' : 'rep-pill'}
            onClick={() => selectPreset('month')}
          >
            เดือนนี้
          </button>
          <button
            type="button"
            className={preset === 'custom' ? 'rep-pill on' : 'rep-pill'}
            onClick={openCustomRange}
          >
            <Icon name="calendar" size={20} />
            เลือกวัน
          </button>
        </div>

        {isOwner && (
          <button
            type="button"
            className="btn btn-primary rep-export-btn"
            onClick={handleExportCsv}
            disabled={!activeReady}
          >
            <Icon name="download" />
            ส่งออกตาราง
          </button>
        )}
      </div>

      {preset === 'custom' && (
        <div className="rep-custom-date">
          <div className="rep-field">
            <label className="rep-field-label" htmlFor="rep-date-from">
              ตั้งแต่วันที่
            </label>
            <input
              id="rep-date-from"
              type="date"
              className="rep-date-input"
              value={draftFrom}
              onChange={(e) => setDraftFrom(e.target.value)}
            />
          </div>
          <div className="rep-field">
            <label className="rep-field-label" htmlFor="rep-date-to">
              ถึงวันที่
            </label>
            <input
              id="rep-date-to"
              type="date"
              className="rep-date-input"
              value={draftTo}
              onChange={(e) => setDraftTo(e.target.value)}
            />
          </div>
          <button type="button" className="btn btn-primary" onClick={applyCustomRange}>
            <Icon name="check" />
            ดูรายงาน
          </button>
        </div>
      )}

      {notice && (
        <div className="rep-notice" role="status" aria-live="polite">
          <Icon name="check" />
          <span>{notice}</span>
        </div>
      )}

      {!activeReady ? (
        <p className="muted">กำลังโหลดข้อมูลรายงาน…</p>
      ) : (
        <>
          {activeTab === 'sales' && salesReport && shiftReport && (
            <SalesReportTab
              isOwner={isOwner}
              sales={salesReport}
              shifts={shiftReport}
              range={range}
              onSelect7Days={() => selectPreset('7d')}
            />
          )}
          {isOwner && activeTab === 'menu' && menuReport && (
            <MenuProfitTab report={menuReport} onSelect7Days={() => selectPreset('7d')} />
          )}
          {isOwner && activeTab === 'stock' && stockReport && <StockReportTab report={stockReport} />}
          {isOwner && activeTab === 'audit' && auditReport && (
            <StaffAuditTab
              report={auditReport}
              multiDay={range.from !== range.to}
              selectedActorId={selectedStaffId}
              onSelectActorId={setSelectedStaffId}
            />
          )}
        </>
      )}
    </section>
  )
}
