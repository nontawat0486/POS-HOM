// Step 6 Stock Management container & Stock Levels overview (สต็อกวัตถุดิบและสินค้า).
import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { saveExpiryAlertDays } from '../../core'
import type { LocalUser } from '../../db/schema'
import { useOnline } from '../../hooks'
import { createBarcodeScanner, findStockItemByBarcode } from '../../lib/barcode'
import { PurchaseView } from './PurchaseView'
import { StocktakeView } from './StocktakeView'
import { WasteAdjustView } from './WasteAdjustView'
import {
  expiryBadgeLabel,
  formatCost,
  formatQty,
  formatThaiDateShort,
  loadStockSnapshot,
} from './stockFormat'

interface Props {
  user: LocalUser
  onBackHome: () => void
}

type SubView = 'levels' | 'purchase' | 'stocktake' | 'waste'
type LevelFilter = 'all' | 'low' | 'expiring'

export function StockPage({ user, onBackHome }: Props) {
  const isOwner = user.role === 'owner'
  const isManager = isOwner || user.role === 'cashier'
  const online = useOnline()

  const snap = useLiveQuery(() => loadStockSnapshot(), [])
  const [view, setView] = useState<SubView>('levels')
  const [filter, setFilter] = useState<LevelFilter>('all')
  const [search, setSearch] = useState('')
  const [highlightedId, setHighlightedId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [alertBusy, setAlertBusy] = useState(false)
  const [wastePreset, setWastePreset] = useState<{ itemId?: string; reason?: string }>({})

  const levels = snap?.levels ?? []

  const counts = useMemo(() => {
    let low = 0
    let expiring = 0
    for (const l of levels) {
      if (l.isLowStock) low++
      if (l.expiryStatus === 'soon' || l.expiryStatus === 'expired') expiring++
    }
    return { all: levels.length, low, expiring }
  }, [levels])

  const filteredLevels = useMemo(() => {
    const q = search.trim().toLocaleLowerCase()
    return levels.filter((l) => {
      if (filter === 'low' && !l.isLowStock) return false
      if (filter === 'expiring' && l.expiryStatus !== 'soon' && l.expiryStatus !== 'expired') return false
      if (!q) return true
      const nameMatch = l.item.name.toLocaleLowerCase().includes(q)
      const barcodeMatch = (l.item.barcode ?? '').toLocaleLowerCase().includes(q)
      return nameMatch || barcodeMatch
    })
  }, [levels, filter, search])

  // Keyboard-wedge barcode scan in levels view: filter and highlight matched item
  const scanHandlerRef = useRef((code: string) => {
    if (!snap) return
    const found = findStockItemByBarcode(code, snap.stockItems)
    setFilter('all')
    setSearch(code)
    if (found) {
      setHighlightedId(found.id)
      setError(null)
    } else {
      setHighlightedId(null)
      setError(`ไม่พบรายการสำหรับบาร์โค้ด ${code}`)
    }
  })
  scanHandlerRef.current = (code: string) => {
    if (!snap) return
    const found = findStockItemByBarcode(code, snap.stockItems)
    setFilter('all')
    setSearch(code)
    if (found) {
      setHighlightedId(found.id)
      setError(null)
    } else {
      setHighlightedId(null)
      setError(`ไม่พบรายการสำหรับบาร์โค้ด ${code}`)
    }
  }

  useEffect(() => {
    if (view !== 'levels' || !isManager) return
    const scanner = createBarcodeScanner({
      onScan: (code) => scanHandlerRef.current(code),
    })
    const onKeyDown = (e: KeyboardEvent) => {
      scanner.handleKeyDown(e)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [view, isManager])

  if (!isManager) {
    return (
      <section className="page">
        <div className="panel">
          <h1>ไม่มีสิทธิ์เข้าถึงหน้าสต็อก</h1>
          <p className="muted">หน้านี้ใช้งานได้เฉพาะแคชเชียร์และเจ้าของร้าน</p>
          <button type="button" className="btn" onClick={onBackHome}>
            <Icon name="left" />
            กลับหน้าหลัก
          </button>
        </div>
      </section>
    )
  }

  if (!snap) {
    return (
      <section className="page">
        <p className="muted">กำลังโหลดข้อมูลสต็อก…</p>
      </section>
    )
  }

  function handleSubViewSaved(msg: string) {
    setView('levels')
    setNotice(msg)
    setError(null)
    setWastePreset({})
  }

  async function handleChangeAlertDays(delta: number) {
    if (!isOwner || alertBusy || !snap) return
    const next = Math.max(1, Math.min(90, snap.expiryAlertDays + delta))
    if (next === snap.expiryAlertDays) return
    setAlertBusy(true)
    setError(null)
    try {
      await saveExpiryAlertDays(next)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกวันเตือนหมดอายุไม่สำเร็จ')
    } finally {
      setAlertBusy(false)
    }
  }

  if (view === 'purchase') {
    return (
      <PurchaseView
        snap={snap}
        isOwner={isOwner}
        onBack={() => setView('levels')}
        onSaved={handleSubViewSaved}
      />
    )
  }

  if (view === 'stocktake') {
    return (
      <StocktakeView
        snap={snap}
        onBack={() => setView('levels')}
        onSaved={handleSubViewSaved}
      />
    )
  }

  if (view === 'waste') {
    return (
      <WasteAdjustView
        snap={snap}
        initialItemId={wastePreset.itemId}
        initialReason={wastePreset.reason}
        onBack={() => {
          setView('levels')
          setWastePreset({})
        }}
        onSaved={handleSubViewSaved}
      />
    )
  }

  return (
    <section className="page">
      {/* Header row */}
      <div className="stk-page-head">
        <div className="stk-page-head-left">
          <button type="button" className="btn" onClick={onBackHome}>
            <Icon name="left" />
            กลับหน้าหลัก
          </button>
          <h1>สต็อกวัตถุดิบและสินค้า</h1>
        </div>

        {/* Expiry alert days setting: editable for owner, read-only badge for cashier */}
        {isOwner ? (
          <div className="stk-expiry-ctrl" aria-label="ตั้งค่าจำนวนวันเตือนหมดอายุล่วงหน้า">
            <Icon name="clock" size={20} />
            <span>เตือนล่วงหน้า</span>
            <button
              type="button"
              className="btn stk-btn-sq"
              aria-label="ลดจำนวนวันเตือน"
              disabled={alertBusy || snap.expiryAlertDays <= 1}
              onClick={() => void handleChangeAlertDays(-1)}
            >
              <Icon name="minus" />
            </button>
            <span className="stk-expiry-val num">{snap.expiryAlertDays} วัน</span>
            <button
              type="button"
              className="btn stk-btn-sq"
              aria-label="เพิ่มจำนวนวันเตือน"
              disabled={alertBusy || snap.expiryAlertDays >= 90}
              onClick={() => void handleChangeAlertDays(1)}
            >
              <Icon name="plus" />
            </button>
          </div>
        ) : (
          <span className="chip">
            <Icon name="clock" size={20} />
            <span className="num">เตือนล่วงหน้า {snap.expiryAlertDays} วัน</span>
          </span>
        )}
      </div>

      {/* Offline notice (non-blocking) */}
      {!online && (
        <div className="stk-offline-banner" role="status">
          <Icon name="wifi-off" />
          <span>
            เครื่องไม่มีอินเทอร์เน็ต — ยังบันทึกรับของ นับสต็อก และของเสียได้ตามปกติ ระบบจะส่งข้อมูลให้เองเมื่อเน็ตกลับมา
          </span>
        </div>
      )}

      {notice && (
        <div className="notice" role="status" style={{ marginBottom: 14, justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="row" style={{ alignItems: 'center', gap: 10 }}>
            <Icon name="check" />
            {notice}
          </span>
          <button
            type="button"
            className="btn btn-soft stk-notice-close"
            onClick={() => setNotice(null)}
          >
            ปิด
          </button>
        </div>
      )}

      {error && (
        <p className="error" role="alert" style={{ marginBottom: 12 }}>
          <Icon name="alert" />
          {error}
        </p>
      )}

      {/* 3 clickable KPI cards */}
      <div className="stk-kpi-grid">
        <button
          type="button"
          className={`stk-kpi kpi-warn ${filter === 'low' ? 'selected' : ''}`}
          onClick={() => setFilter((cur) => (cur === 'low' ? 'all' : 'low'))}
        >
          <div className="stk-kpi-meta">
            <span className="stk-kpi-label">
              <Icon name="alert" />
              ใกล้หมด
            </span>
            <span className="muted" style={{ fontWeight: 600 }}>
              ต่ำกว่าจุดสั่งซื้อ
            </span>
          </div>
          <span className="stk-kpi-num num">{counts.low}</span>
        </button>

        <button
          type="button"
          className={`stk-kpi kpi-danger ${filter === 'expiring' ? 'selected' : ''}`}
          onClick={() => setFilter((cur) => (cur === 'expiring' ? 'all' : 'expiring'))}
        >
          <div className="stk-kpi-meta">
            <span className="stk-kpi-label">
              <Icon name="clock" />
              ใกล้หมดอายุ
            </span>
            <span className="muted num" style={{ fontWeight: 600 }}>
              ภายใน {snap.expiryAlertDays} วัน
            </span>
          </div>
          <span className="stk-kpi-num num">{counts.expiring}</span>
        </button>

        <button
          type="button"
          className={`stk-kpi kpi-teal ${filter === 'all' ? 'selected' : ''}`}
          onClick={() => setFilter('all')}
        >
          <div className="stk-kpi-meta">
            <span className="stk-kpi-label">
              <Icon name="box" />
              ทั้งหมด
            </span>
            <span className="muted" style={{ fontWeight: 600 }}>
              วัตถุดิบและสินค้า
            </span>
          </div>
          <span className="stk-kpi-num num">{counts.all}</span>
        </button>
      </div>

      {/* Quick actions */}
      <div className="stk-actions-row">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setNotice(null)
            setError(null)
            setView('purchase')
          }}
        >
          <Icon name="plus" />
          รับซื้อเข้า
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setNotice(null)
            setError(null)
            setView('stocktake')
          }}
        >
          <Icon name="clip" />
          นับสต็อกปิดร้าน
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setNotice(null)
            setError(null)
            setWastePreset({})
            setView('waste')
          }}
        >
          <Icon name="trash" />
          บันทึกของเสีย
        </button>
      </div>

      {/* Filter pills + search/barcode */}
      <div className="stk-filter-bar">
        <div className="pills">
          <button
            type="button"
            className={filter === 'all' ? 'pill on' : 'pill'}
            onClick={() => setFilter('all')}
          >
            ทั้งหมด ({counts.all})
          </button>
          <button
            type="button"
            className={filter === 'low' ? 'pill on' : 'pill'}
            onClick={() => setFilter('low')}
          >
            ใกล้หมด ({counts.low})
          </button>
          <button
            type="button"
            className={filter === 'expiring' ? 'pill on' : 'pill'}
            onClick={() => setFilter('expiring')}
          >
            ใกล้หมดอายุ ({counts.expiring})
          </button>
        </div>

        <div className="stk-search-wrap">
          <div className="input" style={{ flex: 1 }}>
            <Icon name="search" />
            <input
              type="text"
              placeholder="ค้นหาชื่อ หรือสแกนบาร์โค้ด"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setHighlightedId(null)
                setError(null)
              }}
              aria-label="ค้นหาชื่อ หรือสแกนบาร์โค้ด"
            />
          </div>
          {search && (
            <button
              type="button"
              className="btn btn-soft stk-clear"
              aria-label="ล้างคำค้นหา"
              onClick={() => {
                setSearch('')
                setHighlightedId(null)
                setError(null)
              }}
            >
              <Icon name="x" size={20} />
            </button>
          )}
        </div>
      </div>

      {/* Stock items list */}
      {filteredLevels.length === 0 ? (
        <div className="stk-empty">
          <div className="stk-empty-ico">
            <Icon name="box" size={32} />
          </div>
          <h2>ไม่พบรายการในหมวดนี้</h2>
          <p className="muted">ลองเปลี่ยนตัวกรอง หรือกด &quot;รับซื้อเข้า&quot; เพื่อเพิ่มของเข้าสต็อก</p>
          <div className="row" style={{ justifyContent: 'center' }}>
            {(filter !== 'all' || search) && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setFilter('all')
                  setSearch('')
                  setHighlightedId(null)
                }}
              >
                แสดงทั้งหมด
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={() => setView('purchase')}>
              <Icon name="plus" />
              รับซื้อเข้า
            </button>
          </div>
        </div>
      ) : (
        <div className="stk-list">
          {filteredLevels.map((level) => {
            const { item, qty, isLowStock, nearestExpiry, expiryStatus, daysUntilExpiry } = level
            const isRetail = snap.retailStockIds.has(item.id)
            const isExpired = expiryStatus === 'expired'
            const isSoon = expiryStatus === 'soon'
            const isNormal = !isLowStock && !isExpired && !isSoon
            const cardClass = [
              'stk-card',
              isExpired ? 'is-expired' : isLowStock || isSoon ? 'is-warn' : '',
              highlightedId === item.id ? 'is-highlighted' : '',
            ]
              .filter(Boolean)
              .join(' ')

            return (
              <div key={item.id} className={cardClass}>
                <div className="stk-card-left">
                  <div className="stk-title-row">
                    <span className="stk-name">{item.name}</span>
                    <span className={isRetail ? 'badge badge-brand' : 'badge'}>
                      {isRetail ? 'สินค้าพร้อมขาย' : 'วัตถุดิบ'}
                    </span>
                    {isExpired && (
                      <span className="badge badge-bad">
                        <Icon name="alert" size={18} />
                        {expiryBadgeLabel('expired', daysUntilExpiry)}
                      </span>
                    )}
                    {isSoon && (
                      <span className="badge badge-warn">
                        <Icon name="clock" size={18} />
                        {expiryBadgeLabel('soon', daysUntilExpiry)}
                      </span>
                    )}
                    {isLowStock && (
                      <span className="badge badge-warn">
                        <Icon name="alert" size={18} />
                        ใกล้หมด
                      </span>
                    )}
                    {isNormal && <span className="badge badge-ok">ปกติ</span>}
                  </div>

                  <div className="stk-meta">
                    <span>
                      จุดสั่งซื้อ:{' '}
                      <strong className="num">
                        {formatQty(Number(item.reorder_point) || 0)} {item.unit}
                      </strong>
                    </span>
                    <span>
                      ต้นทุนเฉลี่ย:{' '}
                      <strong className="num">
                        {formatCost(Number(item.avg_cost) || 0)} บาท/{item.unit}
                      </strong>
                    </span>
                    {nearestExpiry && (
                      <span>
                        หมดอายุ:{' '}
                        <strong className={isExpired ? 'ink-danger' : ''}>
                          {formatThaiDateShort(nearestExpiry)}
                        </strong>
                      </span>
                    )}
                    {item.barcode && (
                      <span className="num">
                        บาร์โค้ด: <strong>{item.barcode}</strong>
                      </span>
                    )}
                  </div>
                </div>

                <div className="stk-card-right">
                  <div className="stk-balance">
                    <div className="stk-balance-num num">{formatQty(qty)}</div>
                    <div className="stk-unit">{item.unit}</div>
                  </div>
                  {isExpired && (
                    <button
                      type="button"
                      className="btn btn-danger-outline"
                      onClick={() => {
                        setWastePreset({ itemId: item.id, reason: 'หมดอายุ' })
                        setView('waste')
                      }}
                    >
                      <Icon name="trash" />
                      บันทึกของเสีย
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
