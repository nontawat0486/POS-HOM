import { useState } from 'react'
import { Icon } from '../../components/Icon'
import { enqueueTestPrint, saveStationSettings } from '../../core'
import {
  normalizeKdsConfig,
  type CategoryStation,
  type KdsConfig,
  type KdsStation,
  type LocalUser,
  type Row,
  type StationOutputMode,
} from '../../db/schema'
import {
  PRINTER_PORT,
  stationLabel,
  validateKdsConfigPrinters,
  validatePrinterHostPort,
  type KdsSnapshot,
} from './kds'

interface Props {
  user: LocalUser
  snap: KdsSnapshot
  onBack: () => void
  onSaved: (msg: string) => void
}

const MODE_OPTIONS: { mode: StationOutputMode; label: string }[] = [
  { mode: 'kds', label: 'จอครัวเท่านั้น' },
  { mode: 'print', label: 'พิมพ์ใบสั่งเท่านั้น' },
  { mode: 'both', label: 'ทั้งจอและพิมพ์' },
]

const STATION_CHOICES: { value: CategoryStation; label: string }[] = [
  { value: 'kitchen', label: 'ครัว' },
  { value: 'bar', label: 'บาร์' },
  { value: 'none', label: 'ไม่ส่งครัว' },
]

function latestPrinterStatus(
  printJobs: readonly Row[],
  station: KdsStation | 'receipt',
  host: string,
): { state: 'ok' | 'pending' | 'failed' | 'unset'; label: string; error?: string } {
  const matching = printJobs
    .filter((j) => {
      if (j.station === station) return true
      if (station === 'kitchen' && j.kind === 'kitchen_ticket') return true
      if (station === 'bar' && j.kind === 'bar_ticket') return true
      if (station === 'receipt' && j.kind === 'receipt') return true
      return false
    })
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))

  const latest = matching[0]
  if (latest?.status === 'failed') {
    return {
      state: 'failed',
      label: 'ยังไม่ได้เชื่อมต่อ',
      error: typeof latest.error === 'string' && latest.error.trim() ? latest.error.trim() : undefined,
    }
  }
  if (latest?.status === 'pending' || latest?.status === 'printing') {
    return { state: 'pending', label: 'กำลังส่งคำสั่งพิมพ์…' }
  }
  if (latest?.status === 'printed') {
    return { state: 'ok', label: 'พร้อมใช้งาน' }
  }
  if (host.trim()) {
    return { state: 'ok', label: 'พร้อมใช้งาน' }
  }
  return { state: 'unset', label: 'ยังไม่ระบุที่อยู่เครื่องพิมพ์' }
}

export function StationSettingsView({ user, snap, onBack, onSaved }: Props) {
  const initialConfig = normalizeKdsConfig(snap.store?.kds_config)

  const [catStations, setCatStations] = useState<Map<string, CategoryStation>>(() => {
    const m = new Map<string, CategoryStation>()
    for (const c of snap.categories) {
      const st = c.station === 'bar' || c.station === 'none' || c.station === 'kitchen' ? c.station : 'kitchen'
      m.set(String(c.id), st)
    }
    return m
  })

  const [kitchenMode, setKitchenMode] = useState<StationOutputMode>(initialConfig.kitchen.mode)
  const [kitchenHost, setKitchenHost] = useState(initialConfig.kitchen.printer_host)

  const [barMode, setBarMode] = useState<StationOutputMode>(initialConfig.bar.mode)
  const [barHost, setBarHost] = useState(initialConfig.bar.printer_host)

  const [receiptEnabled, setReceiptEnabled] = useState(initialConfig.receipt.enabled)
  const [receiptHost, setReceiptHost] = useState(initialConfig.receipt.printer_host)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  function setCategoryStation(catId: string, station: CategoryStation) {
    setCatStations((prev) => {
      const next = new Map(prev)
      next.set(catId, station)
      return next
    })
  }

  async function handleSave() {
    if (!snap.store) {
      setError('ไม่พบข้อมูลร้าน กรุณารอสักครู่แล้วลองใหม่')
      return
    }
    const nextConfig: KdsConfig = {
      kitchen: { mode: kitchenMode, printer_host: kitchenHost.trim(), printer_port: PRINTER_PORT },
      bar: { mode: barMode, printer_host: barHost.trim(), printer_port: PRINTER_PORT },
      receipt: { enabled: receiptEnabled, printer_host: receiptHost.trim(), printer_port: PRINTER_PORT },
    }
    const err = validateKdsConfigPrinters(nextConfig)
    if (err) {
      setError(err)
      return
    }

    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await saveStationSettings({
        store: snap.store,
        categories: snap.categories,
        nextConfig,
        categoryStations: catStations,
      })
      const msg = 'บันทึกการตั้งค่าสถานีและเครื่องพิมพ์เรียบร้อยแล้ว'
      setNotice(msg)
      onSaved(msg)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'บันทึกการตั้งค่าไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  async function handleTestPrint(station: KdsStation | 'receipt', host: string) {
    if (!snap.store) return
    const err = validatePrinterHostPort(host, PRINTER_PORT)
    if (err) {
      setError(err)
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await enqueueTestPrint({
        storeId: snap.store.id,
        storeName: snap.store.name,
        station,
        printerHost: host.trim(),
        printerPort: PRINTER_PORT,
        actorName: user.display_name,
      })
      const msg = `ส่งใบทดสอบพิมพ์ไปที่เครื่องพิมพ์${stationLabel(station)}แล้ว (บันทึกที่อยู่เครื่องพิมพ์แล้ว)`
      setNotice(msg)
      onSaved(msg)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ส่งคำสั่งทดสอบพิมพ์ไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  const kitchenStatus = latestPrinterStatus(snap.printJobs, 'kitchen', kitchenHost)
  const barStatus = latestPrinterStatus(snap.printJobs, 'bar', barHost)
  const receiptStatus = latestPrinterStatus(snap.printJobs, 'receipt', receiptHost)

  const renderStationCard = (params: {
    station: KdsStation
    title: string
    mode: StationOutputMode
    onModeChange: (m: StationOutputMode) => void
    host: string
    onHostChange: (v: string) => void
    status: ReturnType<typeof latestPrinterStatus>
  }) => {
    const disconnected = params.status.state === 'failed'
    return (
      <div className={disconnected ? 'kds-station-card is-disconnected' : 'kds-station-card'}>
        <div className="kds-station-head">
          <span className="kds-station-name">{params.title}</span>
          <span
            className={
              params.status.state === 'ok'
                ? 'badge badge-ok'
                : params.status.state === 'failed'
                  ? 'badge badge-bad'
                  : params.status.state === 'pending'
                    ? 'badge badge-warn'
                    : 'badge'
            }
          >
            <Icon
              name={
                params.status.state === 'ok'
                  ? 'check'
                  : params.status.state === 'failed'
                    ? 'x'
                    : params.status.state === 'pending'
                      ? 'clock'
                      : 'printer'
              }
              size={18}
            />
            {params.status.label}
          </span>
        </div>

        <div className="kds-mode-list" role="radiogroup" aria-label={`วิธีรับใบสั่ง${params.title}`}>
          {MODE_OPTIONS.map((opt) => (
            <button
              key={opt.mode}
              type="button"
              role="radio"
              aria-checked={params.mode === opt.mode}
              className={params.mode === opt.mode ? 'kds-mode-opt on' : 'kds-mode-opt'}
              onClick={() => params.onModeChange(opt.mode)}
            >
              <span className="kds-radio-dot" aria-hidden="true" />
              {opt.label}
            </button>
          ))}
        </div>

        <div>
          <label className="kds-field-label" htmlFor={`addr-${params.station}`}>
            ที่อยู่เครื่องพิมพ์ในร้าน ({stationLabel(params.station)})
          </label>
          <p className="muted" style={{ margin: '0 0 8px' }}>
            ไอพีในวง LAN/Wi-Fi ร้าน (เช่น 192.168.1.50 หรือ printer.local) · พอร์ตเครื่องพิมพ์รองรับเฉพาะ 9100
          </p>
          <div className="kds-printer-row">
            <div className="input" style={{ flex: 2, minWidth: 180 }}>
              <input
                id={`addr-${params.station}`}
                type="text"
                value={params.host}
                placeholder="เช่น 192.168.1.50"
                onChange={(e) => params.onHostChange(e.target.value)}
              />
            </div>
            <div className="input" style={{ flex: '0 0 112px' }}>
              <input
                aria-label={`พอร์ตเครื่องพิมพ์${stationLabel(params.station)} (รองรับเฉพาะ 9100)`}
                type="text"
                readOnly
                className="num muted"
                value={String(PRINTER_PORT)}
                title="พอร์ตเครื่องพิมพ์รองรับเฉพาะ 9100"
              />
            </div>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void handleTestPrint(params.station, params.host)}
            >
              <Icon name="printer" />
              ทดสอบพิมพ์
            </button>
          </div>
        </div>

        {disconnected && (
          <div className="kds-printer-warn" role="status">
            <Icon name="alert" />
            <span>
              ยังไม่พบเครื่องพิมพ์ — กรุณาตรวจปลั๊กไฟ กระดาษ หรือ Wi-Fi แล้วกด &apos;ทดสอบพิมพ์&apos; อีกครั้ง
              {params.status.error ? ` (${params.status.error})` : ''}
            </span>
          </div>
        )}
      </div>
    )
  }

  return (
    <section className="page-wide" aria-label="ตั้งค่าสถานีและเครื่องพิมพ์">
      <div className="kds-page-head">
        <div className="kds-page-head-left">
          <button type="button" className="btn" style={{ minHeight: 64 }} onClick={onBack}>
            <Icon name="left" />
            กลับหน้าคิวรอทำ
          </button>
          <div className="row" style={{ alignItems: 'center' }}>
            <h1 style={{ margin: 0 }}>ตั้งค่าสถานีและเครื่องพิมพ์</h1>
            <span className="badge badge-gold">เฉพาะเจ้าของร้าน</span>
          </div>
        </div>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSave()}>
          <Icon name="save" />
          บันทึกการตั้งค่า
        </button>
      </div>

      {error && (
        <p className="error" role="alert" style={{ marginBottom: 14 }}>
          <Icon name="alert" />
          {error}
        </p>
      )}
      {notice && (
        <div className="notice" role="status" style={{ marginBottom: 14 }}>
          <Icon name="check" />
          <span>{notice}</span>
        </div>
      )}

      {/* Section 1: Category -> Station mapping */}
      <div className="kds-settings-section">
        <h2 className="kds-sec-title">
          <Icon name="folder" />
          1. จัดหมวดหมู่เมนูเข้าสถานี
        </h2>
        <p className="muted" style={{ margin: '0 0 14px' }}>
          เลือกว่าเมนูแต่ละหมวดจะส่งใบสั่งไปที่สถานีใด
        </p>

        {snap.categories.length === 0 ? (
          <p className="muted">ยังไม่มีหมวดหมู่เมนู สามารถเพิ่มได้ในหน้าจัดการเมนู</p>
        ) : (
          <div className="kds-cat-grid">
            {snap.categories.map((c) => {
              const id = String(c.id)
              const selected = catStations.get(id) ?? 'kitchen'
              return (
                <div key={id} className="kds-cat-row">
                  <span className="kds-cat-name">{String(c.name ?? '')}</span>
                  <div className="kds-seg-group" role="group" aria-label={`สถานีของหมวด ${String(c.name ?? '')}`}>
                    {STATION_CHOICES.map((ch) => (
                      <button
                        key={ch.value}
                        type="button"
                        aria-pressed={selected === ch.value}
                        className={selected === ch.value ? 'kds-seg-btn on' : 'kds-seg-btn'}
                        onClick={() => setCategoryStation(id, ch.value)}
                      >
                        {ch.label}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Section 2: Station output mode & order printers */}
      <div className="kds-settings-section">
        <h2 className="kds-sec-title">
          <Icon name="printer" />
          2. วิธีรับใบสั่งและเครื่องพิมพ์ใบสั่งของแต่ละสถานี
        </h2>
        <div className="kds-station-grid">
          {renderStationCard({
            station: 'kitchen',
            title: 'สถานี: ครัว',
            mode: kitchenMode,
            onModeChange: setKitchenMode,
            host: kitchenHost,
            onHostChange: setKitchenHost,
            status: kitchenStatus,
          })}
          {renderStationCard({
            station: 'bar',
            title: 'สถานี: บาร์',
            mode: barMode,
            onModeChange: setBarMode,
            host: barHost,
            onHostChange: setBarHost,
            status: barStatus,
          })}
        </div>
      </div>

      {/* Section 3: Front Receipt Printer */}
      <div className="kds-settings-section">
        <div className="kds-station-head" style={{ marginBottom: 12 }}>
          <h2 className="kds-sec-title" style={{ margin: 0 }}>
            <Icon name="receipt" />
            3. เครื่องพิมพ์ใบเสร็จหน้าร้าน
          </h2>
          <span
            className={
              receiptStatus.state === 'ok'
                ? 'badge badge-ok'
                : receiptStatus.state === 'failed'
                  ? 'badge badge-bad'
                  : receiptStatus.state === 'pending'
                    ? 'badge badge-warn'
                    : 'badge'
            }
          >
            <Icon
              name={
                receiptStatus.state === 'ok'
                  ? 'check'
                  : receiptStatus.state === 'failed'
                    ? 'x'
                    : receiptStatus.state === 'pending'
                      ? 'clock'
                      : 'printer'
              }
              size={18}
            />
            {receiptStatus.label}
          </span>
        </div>

        <p className="muted" style={{ margin: '0 0 10px' }}>
          ไอพีในวง LAN/Wi-Fi ร้าน (เช่น 192.168.1.40 หรือ receipt.local) · พอร์ตเครื่องพิมพ์รองรับเฉพาะ 9100
        </p>

        <div className="kds-receipt-bar">
          <button
            type="button"
            className={receiptEnabled ? 'btn kds-btn-on' : 'btn btn-soft'}
            aria-pressed={receiptEnabled}
            onClick={() => setReceiptEnabled((v) => !v)}
          >
            <Icon name={receiptEnabled ? 'check' : 'pause'} />
            {receiptEnabled ? 'พิมพ์ใบเสร็จอัตโนมัติ: เปิด' : 'พิมพ์ใบเสร็จอัตโนมัติ: ปิด'}
          </button>

          <div className="kds-printer-row" style={{ flex: 1, justifyContent: 'flex-end' }}>
            <div className="input" style={{ flex: 1, maxWidth: 260, minWidth: 180 }}>
              <input
                aria-label="ที่อยู่เครื่องพิมพ์ใบเสร็จหน้าร้าน"
                type="text"
                value={receiptHost}
                placeholder="เช่น 192.168.1.40"
                onChange={(e) => setReceiptHost(e.target.value)}
              />
            </div>
            <div className="input" style={{ flex: '0 0 112px' }}>
              <input
                aria-label="พอร์ตเครื่องพิมพ์ใบเสร็จหน้าร้าน (รองรับเฉพาะ 9100)"
                type="text"
                readOnly
                className="num muted"
                value={String(PRINTER_PORT)}
                title="พอร์ตเครื่องพิมพ์รองรับเฉพาะ 9100"
              />
            </div>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void handleTestPrint('receipt', receiptHost)}
            >
              <Icon name="printer" />
              ทดสอบพิมพ์ใบเสร็จ
            </button>
          </div>
        </div>

        {receiptStatus.state === 'failed' && (
          <div className="kds-printer-warn" role="status" style={{ marginTop: 12 }}>
            <Icon name="alert" />
            <span>
              ยังไม่พบเครื่องพิมพ์ — กรุณาตรวจปลั๊กไฟ กระดาษ หรือ Wi-Fi แล้วกด &apos;ทดสอบพิมพ์ใบเสร็จ&apos; อีกครั้ง
              {receiptStatus.error ? ` (${receiptStatus.error})` : ''}
            </span>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSave()}>
          <Icon name="save" />
          บันทึกการตั้งค่า
        </button>
      </div>
    </section>
  )
}
