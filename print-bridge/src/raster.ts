import { Resvg } from '@resvg/resvg-js'
import { PNG } from 'pngjs'
import { PRINTER_WIDTH_PX, type MonochromeBitmap } from './escpos.js'
import { buildQrSvgMarkup } from './qr.js'

export interface PrintJobRecord {
  id: string
  store_id: string
  kind: 'receipt' | 'kitchen_ticket' | 'bar_ticket' | 'test'
  station?: 'kitchen' | 'bar' | 'receipt' | null
  order_id?: string | null
  payload: Record<string, unknown>
  status: string
  created_at?: string
  synced_at?: string
}

export interface RenderOptions {
  fontPath?: string
}

const FONT_STACK = "'Leelawadee UI', 'Tahoma', 'Noto Sans Thai Looped', 'Noto Sans Thai', 'Garuda', sans-serif"
const PAD_X = 20
const INNER_W = PRINTER_WIDTH_PX - PAD_X * 2

function escapeXml(s: string): string {
  return s
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Counts approximate visual character cells (ignoring Thai combining vowels/tone marks). */
function thaiVisualLength(text: string): number {
  let len = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    const isCombining =
      code === 0x0e31 ||
      (code >= 0x0e34 && code <= 0x0e3a) ||
      (code >= 0x0e47 && code <= 0x0e4e)
    if (!isCombining) len++
  }
  return len
}

/** Wraps text safely for 80mm thermal paper without splitting combining marks from base consonants. */
export function wrapThaiText(text: string, maxUnits: number): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  const words = trimmed.split(/\s+/)
  const lines: string[] = []
  let current = ''

  const pushChunk = (token: string) => {
    const candidate = current ? `${current} ${token}` : token
    if (thaiVisualLength(candidate) <= maxUnits) {
      current = candidate
      return
    }
    if (current) {
      lines.push(current)
      current = ''
    }
    if (thaiVisualLength(token) <= maxUnits) {
      current = token
      return
    }
    // Hard split a single long token on base-glyph boundaries
    let part = ''
    for (const ch of token) {
      const code = ch.codePointAt(0) ?? 0
      const isCombining =
        code === 0x0e31 ||
        (code >= 0x0e34 && code <= 0x0e3a) ||
        (code >= 0x0e47 && code <= 0x0e4e)
      if (!isCombining && thaiVisualLength(part) >= maxUnits) {
        lines.push(part)
        part = ch
      } else {
        part += ch
      }
    }
    current = part
  }

  for (const w of words) pushChunk(w)
  if (current) lines.push(current)
  return lines
}

function formatTime(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return ''
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false })
}

function formatDateTime(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return ''
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return `${d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' })} ${formatTime(iso)}`
}

function formatBaht(n: unknown): string {
  const num = Number(n ?? 0)
  if (!Number.isFinite(num)) return '0.00'
  return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function wrapSvgDocument(height: number, body: string): string {
  const h = Math.max(120, Math.ceil(height))
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PRINTER_WIDTH_PX}" height="${h}" viewBox="0 0 ${PRINTER_WIDTH_PX} ${h}">`,
    `<rect width="${PRINTER_WIDTH_PX}" height="${h}" fill="#ffffff"/>`,
    `<g font-family="${FONT_STACK}" fill="#000000">`,
    body,
    `</g>`,
    `</svg>`,
  ].join('')
}

function renderKitchenTicketSvg(job: PrintJobRecord): string {
  const p = job.payload
  const isBar = job.kind === 'bar_ticket' || p.station === 'bar'
  const bannerTitle = isBar ? 'บาร์ · ใบสั่งเครื่องดื่ม' : 'ครัว · ใบสั่งอาหาร'
  const heading = String(p.heading ?? 'ออเดอร์ใหม่')
  const billNo = String(p.bill_no ?? '')
  const sentTime = formatTime(p.sent_at ?? job.created_at)
  const sentBy = String(p.sent_by_name ?? '')
  const items = Array.isArray(p.items) ? (p.items as Record<string, unknown>[]) : []

  const parts: string[] = []
  let y = 12

  // Inverted black station banner
  parts.push(`<rect x="${PAD_X}" y="${y}" width="${INNER_W}" height="56" rx="8" fill="#000000"/>`)
  parts.push(
    `<text x="${PRINTER_WIDTH_PX / 2}" y="${y + 39}" text-anchor="middle" font-size="30" font-weight="700" fill="#ffffff">${escapeXml(bannerTitle)}</text>`,
  )
  y += 78

  for (const line of wrapThaiText(heading, 22)) {
    parts.push(`<text x="${PAD_X}" y="${y + 28}" font-size="34" font-weight="700">${escapeXml(line)}</text>`)
    y += 42
  }

  const metaLine = [billNo ? `บิล #${billNo}` : '', sentTime ? `ส่ง ${sentTime}` : '', sentBy ? `โดย ${sentBy}` : '']
    .filter(Boolean)
    .join(' · ')
  if (metaLine) {
    parts.push(`<text x="${PAD_X}" y="${y + 18}" font-size="22" font-weight="600">${escapeXml(metaLine)}</text>`)
    y += 30
  }

  y += 8
  parts.push(`<line x1="${PAD_X}" y1="${y}" x2="${PRINTER_WIDTH_PX - PAD_X}" y2="${y}" stroke="#000000" stroke-width="3"/>`)
  y += 22

  for (const item of items) {
    const qty = Number(item.qty ?? 1)
    const name = String(item.name ?? 'รายการ')
    const variant = typeof item.variant === 'string' && item.variant ? ` (${item.variant})` : ''
    const titleLines = wrapThaiText(`${qty}x ${name}${variant}`, 24)
    for (const tl of titleLines) {
      parts.push(`<text x="${PAD_X}" y="${y + 24}" font-size="28" font-weight="700">${escapeXml(tl)}</text>`)
      y += 36
    }

    const mods = Array.isArray(item.modifiers) ? item.modifiers.map(String).filter(Boolean) : []
    for (const mod of mods) {
      for (const ml of wrapThaiText(`• ${mod}`, 28)) {
        parts.push(`<text x="${PAD_X + 24}" y="${y + 20}" font-size="23" font-weight="700">${escapeXml(ml)}</text>`)
        y += 30
      }
    }
    y += 10
    parts.push(
      `<line x1="${PAD_X}" y1="${y}" x2="${PRINTER_WIDTH_PX - PAD_X}" y2="${y}" stroke="#000000" stroke-width="1" stroke-dasharray="6 5"/>`,
    )
    y += 18
  }

  parts.push(`<text x="${PRINTER_WIDTH_PX / 2}" y="${y + 18}" text-anchor="middle" font-size="20" font-weight="600">--- สิ้นสุดใบสั่ง ---</text>`)
  y += 38
  return wrapSvgDocument(y, parts.join(''))
}

function renderReceiptSvg(job: PrintJobRecord): string {
  const p = job.payload
  const storeName = String(p.store_name ?? 'หอมพริบพรี')
  const billNo = String(p.bill_no ?? '')
  const heading = String(p.heading ?? '')
  const status = String(p.status ?? 'paid')
  const isVoided = status === 'voided'
  const isCancelled = status === 'cancelled'
  const cashier = String(p.cashier_name ?? '')
  const closedAt = formatDateTime(p.closed_at ?? p.opened_at ?? job.created_at)
  const items = Array.isArray(p.items) ? (p.items as Record<string, unknown>[]) : []
  const payments = Array.isArray(p.payments) ? (p.payments as Record<string, unknown>[]) : []
  const voidInfo = p.void_info && typeof p.void_info === 'object' ? (p.void_info as Record<string, unknown>) : null
  const qrPayload = typeof p.promptpay_qr_payload === 'string' ? p.promptpay_qr_payload.trim() : ''

  const parts: string[] = []
  let y = 20

  parts.push(
    `<text x="${PRINTER_WIDTH_PX / 2}" y="${y + 28}" text-anchor="middle" font-size="32" font-weight="700">${escapeXml(storeName)}</text>`,
  )
  y += 42
  parts.push(
    `<text x="${PRINTER_WIDTH_PX / 2}" y="${y + 18}" text-anchor="middle" font-size="22" font-weight="600">ใบเสร็จรับเงินอย่างย่อ · บิล ${escapeXml(billNo)}</text>`,
  )
  y += 30
  const meta = [heading, closedAt, cashier ? `แคชเชียร์: ${cashier}` : ''].filter(Boolean).join(' · ')
  for (const ml of wrapThaiText(meta, 34)) {
    parts.push(`<text x="${PRINTER_WIDTH_PX / 2}" y="${y + 16}" text-anchor="middle" font-size="20">${escapeXml(ml)}</text>`)
    y += 26
  }

  y += 8
  parts.push(`<line x1="${PAD_X}" y1="${y}" x2="${PRINTER_WIDTH_PX - PAD_X}" y2="${y}" stroke="#000000" stroke-width="2" stroke-dasharray="8 6"/>`)
  y += 20

  for (const item of items) {
    const title = String(item.title ?? '')
    const subtitle = typeof item.subtitle === 'string' ? item.subtitle.trim() : ''
    const amt = formatBaht(item.amount)
    const wrapped = wrapThaiText(title, 23)
    for (let i = 0; i < wrapped.length; i++) {
      const strike = isVoided || isCancelled ? ' text-decoration="line-through"' : ''
      parts.push(`<text x="${PAD_X}" y="${y + 20}" font-size="23" font-weight="600"${strike}>${escapeXml(wrapped[i]!)}</text>`)
      if (i === 0) {
        parts.push(`<text x="${PRINTER_WIDTH_PX - PAD_X}" y="${y + 20}" text-anchor="end" font-size="23" font-weight="700"${strike}>${escapeXml(amt)}</text>`)
      }
      y += 29
    }
    if (subtitle) {
      for (const sl of wrapThaiText(subtitle, 30)) {
        parts.push(`<text x="${PAD_X + 16}" y="${y + 16}" font-size="19">${escapeXml(sl)}</text>`)
        y += 24
      }
    }
    y += 4
  }

  y += 6
  parts.push(`<line x1="${PAD_X}" y1="${y}" x2="${PRINTER_WIDTH_PX - PAD_X}" y2="${y}" stroke="#000000" stroke-width="2" stroke-dasharray="8 6"/>`)
  y += 22

  parts.push(`<text x="${PAD_X}" y="${y + 20}" font-size="23">ยอดรวม</text>`)
  parts.push(`<text x="${PRINTER_WIDTH_PX - PAD_X}" y="${y + 20}" text-anchor="end" font-size="23" font-weight="600">${escapeXml(formatBaht(p.subtotal))}</text>`)
  y += 30

  if (Number(p.discount ?? 0) > 0) {
    parts.push(`<text x="${PAD_X}" y="${y + 20}" font-size="23">ส่วนลด</text>`)
    parts.push(`<text x="${PRINTER_WIDTH_PX - PAD_X}" y="${y + 20}" text-anchor="end" font-size="23" font-weight="600">-${escapeXml(formatBaht(p.discount))}</text>`)
    y += 30
  }

  parts.push(`<line x1="${PAD_X}" y1="${y}" x2="${PRINTER_WIDTH_PX - PAD_X}" y2="${y}" stroke="#000000" stroke-width="2"/>`)
  y += 24

  if (isVoided) {
    for (const pay of payments) {
      const isRefund = pay.kind === 'refund' || Number(pay.amount ?? 0) < 0
      const label = `${isRefund ? 'คืนเงิน' : 'ยอดรับเดิม'} (${pay.method === 'promptpay' ? 'PromptPay' : 'เงินสด'})`
      parts.push(`<text x="${PAD_X}" y="${y + 20}" font-size="22" font-weight="${isRefund ? '700' : '400'}">${escapeXml(label)}</text>`)
      parts.push(`<text x="${PRINTER_WIDTH_PX - PAD_X}" y="${y + 20}" text-anchor="end" font-size="22" font-weight="700">${escapeXml(formatBaht(pay.amount))}</text>`)
      y += 28
    }
    const net = payments.reduce((sum, pay) => sum + Number(pay.amount ?? 0), 0)
    parts.push(`<text x="${PAD_X}" y="${y + 24}" font-size="28" font-weight="700">ยอดสุทธิหลังยกเลิกบิล</text>`)
    parts.push(`<text x="${PRINTER_WIDTH_PX - PAD_X}" y="${y + 24}" text-anchor="end" font-size="28" font-weight="700">฿${escapeXml(formatBaht(net))}</text>`)
    y += 38

    if (voidInfo) {
      const infoText = [
        voidInfo.reason ? `เหตุผล: ${voidInfo.reason}` : '',
        voidInfo.voided_by_name ? `โดย ${voidInfo.voided_by_name}` : '',
        voidInfo.voided_at ? formatTime(voidInfo.voided_at) : '',
      ]
        .filter(Boolean)
        .join(' · ')
      if (infoText) {
        for (const vl of wrapThaiText(infoText, 30)) {
          parts.push(`<text x="${PAD_X}" y="${y + 18}" font-size="20" font-weight="700">${escapeXml(vl)}</text>`)
          y += 26
        }
      }
    }
  } else {
    const netLabel = isCancelled ? 'บิลยกเลิกแล้ว' : 'ยอดสุทธิ'
    const netAmt = isCancelled ? '0.00' : formatBaht(p.total)
    parts.push(`<text x="${PAD_X}" y="${y + 26}" font-size="30" font-weight="700">${netLabel}</text>`)
    parts.push(`<text x="${PRINTER_WIDTH_PX - PAD_X}" y="${y + 26}" text-anchor="end" font-size="30" font-weight="700">฿${escapeXml(netAmt)}</text>`)
    y += 42

    for (const pay of payments) {
      const methodLabel = pay.method === 'promptpay' ? 'PromptPay QR' : 'เงินสด'
      const tendered = pay.tendered !== null && pay.tendered !== undefined ? Number(pay.tendered) : null
      const change = tendered !== null ? Math.max(0, tendered - Number(pay.amount ?? 0)) : null
      const left =
        `ชำระ: ${methodLabel}` +
        (tendered !== null ? ` (รับ ฿${formatBaht(tendered)})` : '') +
        (pay.promptpay_ref ? ` · อ้างอิง ${pay.promptpay_ref}` : '')
      const right = change !== null ? `ทอน ฿${formatBaht(change)}` : `฿${formatBaht(pay.amount)}`
      parts.push(`<text x="${PAD_X}" y="${y + 18}" font-size="20">${escapeXml(left)}</text>`)
      parts.push(`<text x="${PRINTER_WIDTH_PX - PAD_X}" y="${y + 18}" text-anchor="end" font-size="20" font-weight="600">${escapeXml(right)}</text>`)
      y += 28
    }

    if (qrPayload) {
      y += 12
      parts.push(
        `<text x="${PRINTER_WIDTH_PX / 2}" y="${y + 18}" text-anchor="middle" font-size="22" font-weight="700">สแกนจ่าย PromptPay · พร้อมเพย์</text>`,
      )
      y += 26
      const qrSize = 240
      parts.push(buildQrSvgMarkup(qrPayload, Math.round((PRINTER_WIDTH_PX - qrSize) / 2), y, qrSize))
      y += qrSize + 10
    }
  }

  y += 14
  parts.push(
    `<text x="${PRINTER_WIDTH_PX / 2}" y="${y + 18}" text-anchor="middle" font-size="21" font-weight="600">ขอบคุณที่อุดหนุน ${escapeXml(storeName)}</text>`,
  )
  y += 38

  // VOID Watermark stamped clearly across receipt body for monochrome thermal printing
  if (isVoided) {
    const stampY = Math.round(y * 0.42)
    const stampX = Math.round(PRINTER_WIDTH_PX / 2)
    parts.push(
      `<g transform="translate(${stampX}, ${stampY}) rotate(-14)">` +
        `<rect x="-150" y="-54" width="300" height="108" rx="12" fill="#ffffff" fill-opacity="0.88" stroke="#000000" stroke-width="6"/>` +
        `<text x="0" y="6" text-anchor="middle" font-size="54" font-weight="700" letter-spacing="6">VOID</text>` +
        `<text x="0" y="38" text-anchor="middle" font-size="22" font-weight="700">ยกเลิกบิลแล้ว</text>` +
      `</g>`,
    )
  }

  return wrapSvgDocument(y, parts.join(''))
}

function renderTestSvg(job: PrintJobRecord): string {
  const p = job.payload
  const storeName = String(p.store_name ?? 'หอมพริบพรี')
  const stLabel = String(p.station_label ?? p.station ?? 'เครื่องพิมพ์')
  const host = String(p.printer_host ?? '')
  const port = p.printer_port ? String(p.printer_port) : '9100'
  const who = String(p.requested_by ?? '')
  const at = formatDateTime(p.tested_at ?? job.created_at)

  const parts: string[] = []
  let y = 16
  parts.push(`<rect x="${PAD_X}" y="${y}" width="${INNER_W}" height="56" rx="8" fill="#000000"/>`)
  parts.push(`<text x="${PRINTER_WIDTH_PX / 2}" y="${y + 39}" text-anchor="middle" font-size="30" font-weight="700" fill="#ffffff">ทดสอบพิมพ์สำเร็จ</text>`)
  y += 78

  const rows = [
    `ร้าน: ${storeName}`,
    `สถานี: ${stLabel}`,
    host ? `ที่อยู่เครื่องพิมพ์: ${host}:${port}` : '',
    who ? `ผู้ทดสอบ: ${who}` : '',
    at ? `เวลา: ${at}` : '',
  ].filter(Boolean)

  for (const r of rows) {
    for (const rl of wrapThaiText(r, 32)) {
      parts.push(`<text x="${PAD_X}" y="${y + 20}" font-size="24" font-weight="600">${escapeXml(rl)}</text>`)
      y += 32
    }
  }

  y += 10
  parts.push(`<line x1="${PAD_X}" y1="${y}" x2="${PRINTER_WIDTH_PX - PAD_X}" y2="${y}" stroke="#000000" stroke-width="2"/>`)
  y += 26
  parts.push(`<text x="${PRINTER_WIDTH_PX / 2}" y="${y + 18}" text-anchor="middle" font-size="22" font-weight="600">ทดสอบภาษาไทย: ก ข ค ง จ ฉ ช · ฿1,250.00</text>`)
  y += 38

  // Simple 80mm alignment bar
  parts.push(`<rect x="${PAD_X}" y="${y}" width="28" height="14" fill="#000000"/>`)
  parts.push(`<rect x="${PRINTER_WIDTH_PX - PAD_X - 28}" y="${y}" width="28" height="14" fill="#000000"/>`)
  y += 30

  return wrapSvgDocument(y, parts.join(''))
}

export function buildJobSvg(job: PrintJobRecord): string {
  if (job.kind === 'receipt') return renderReceiptSvg(job)
  if (job.kind === 'test') return renderTestSvg(job)
  return renderKitchenTicketSvg(job)
}

/** Converts an RGBA pixel buffer (width * height * 4) into a packed 1-bit monochrome bitmap (1 = black). */
export function rgbaToMonochromeBitmap(rgba: Uint8Array, width: number, height: number, threshold = 180): MonochromeBitmap {
  const bytesPerRow = Math.ceil(width / 8)
  const out = new Uint8Array(bytesPerRow * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const r = rgba[idx] ?? 255
      const g = rgba[idx + 1] ?? 255
      const b = rgba[idx + 2] ?? 255
      const a = rgba[idx + 3] ?? 255
      const lum = 0.299 * r + 0.587 * g + 0.114 * b
      const composited = 255 - (255 - lum) * (a / 255)
      if (composited < threshold) {
        out[y * bytesPerRow + (x >> 3)]! |= 0x80 >> (x & 7)
      }
    }
  }
  return { width, height, data: out }
}

/** Renders a print job to PNG bytes and 1-bit monochrome bitmap using @resvg/resvg-js + pngjs. */
export function renderJobToRaster(job: PrintJobRecord, opts?: RenderOptions): { png: Buffer; bitmap: MonochromeBitmap; svg: string } {
  const svg = buildJobSvg(job)
  const fontPath = opts?.fontPath?.trim()
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: PRINTER_WIDTH_PX },
    background: '#ffffff',
    font: {
      loadSystemFonts: true,
      ...(fontPath ? { fontFiles: [fontPath] } : {}),
      defaultFontFamily: 'Leelawadee UI',
    },
  })
  const rendered = resvg.render()
  const pngBuffer = rendered.asPng()
  const decoded = PNG.sync.read(pngBuffer)
  const bitmap = rgbaToMonochromeBitmap(decoded.data, decoded.width, decoded.height)
  return { png: pngBuffer, bitmap, svg }
}
