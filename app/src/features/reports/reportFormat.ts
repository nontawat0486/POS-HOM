// Formatting, Bangkok date/time display, and UTF-8 BOM CSV download helpers for Step 7 reports.
import { formatBaht } from '../../lib/money'
import type { DatePreset, DateRange } from '../../lib/reports'

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']

/** Formats integer satang as "฿1,234.50" or "-฿1,234.50". */
export function formatBahtSymbol(satang: number): string {
  if (satang < 0) return `-฿${formatBaht(-satang)}`
  return `฿${formatBaht(satang)}`
}

/** Formats integer satang with explicit sign: "+฿50.00", "-฿50.00", "฿0.00". */
export function formatSignedBahtSymbol(satang: number): string {
  if (satang > 0) return `+฿${formatBaht(satang)}`
  if (satang < 0) return `-฿${formatBaht(-satang)}`
  return `฿${formatBaht(0)}`
}

/** Formats YYYY-MM-DD (Bangkok date) to "4 ธ.ค. 2569". */
export function formatThaiDate(dateIso: string): string {
  const parts = dateIso.split('-').map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateIso
  const [y, m, d] = parts
  const month = THAI_MONTHS[(m ?? 1) - 1] ?? ''
  return `${d} ${month} ${(y ?? 0) + 543}`
}

/** Formats YYYY-MM-DD (Bangkok date) to short "4 ธ.ค." */
export function formatThaiDateNoYear(dateIso: string): string {
  const parts = dateIso.split('-').map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateIso
  const [, m, d] = parts
  const month = THAI_MONTHS[(m ?? 1) - 1] ?? ''
  return `${d} ${month}`
}

function toBangkokParts(iso: string): { dateIso: string; hhmm: string } | null {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms + BANGKOK_OFFSET_MS)
  const y = String(d.getUTCFullYear())
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return { dateIso: `${y}-${m}-${day}`, hhmm: `${hh}:${mm}` }
}

/** Formats ISO timestamp to "HH:mm" in Asia/Bangkok. */
export function formatThaiTime(iso: string): string {
  return toBangkokParts(iso)?.hhmm ?? '—'
}

/** Formats ISO timestamp to "4 ธ.ค. · 14:10" in Asia/Bangkok. */
export function formatThaiDateTime(iso: string): string {
  const parts = toBangkokParts(iso)
  if (!parts) return '—'
  return `${formatThaiDateNoYear(parts.dateIso)} · ${parts.hhmm}`
}

/** Formats period caption for the page header. */
export function formatRangeCaption(preset: DatePreset | 'custom', range: DateRange): string {
  const presetLabel: Record<DatePreset | 'custom', string> = {
    today: 'วันนี้',
    yesterday: 'เมื่อวาน',
    '7d': '7 วันล่าสุด',
    month: 'เดือนนี้',
    custom: 'กำหนดเอง',
  }
  const span =
    range.from === range.to
      ? formatThaiDate(range.from)
      : `${formatThaiDateNoYear(range.from)} – ${formatThaiDate(range.to)}`
  return `${presetLabel[preset]} (${span})`
}

/** Formats percentage with 1 decimal place safely (0.0% when denominator <= 0). */
export function formatSharePct(part: number, total: number): string {
  if (total <= 0) return '0.0%'
  const pct = Math.round((part / total) * 1000) / 10
  return `${pct.toFixed(1)}%`
}

/** Triggers a browser file download for a UTF-8 BOM CSV string. */
export function downloadCsvFile(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
