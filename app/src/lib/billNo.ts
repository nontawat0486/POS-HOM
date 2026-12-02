import type { PosDB, Row } from '../db/schema'

interface BillSeqMeta {
  day: string
  seq: number
}

/** Local wall date formatted as YYMMDD (e.g. 261202 for 2026-12-02). */
export function dateStampYYMMDD(now: Date = new Date()): string {
  const yy = String(now.getFullYear() % 100).padStart(2, '0')
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return `${yy}${mm}${dd}`
}

/** Formats `{deviceCode}-{YYMMDD}-{4-digit seq}`, e.g. `A-261202-0001` (rule 7). */
export function formatBillNo(deviceCode: string, seq: number, now: Date = new Date()): string {
  const code = deviceCode.trim()
  if (!code) throw new Error('deviceCode is required')
  if (!Number.isInteger(seq) || seq < 1 || seq > 9999) {
    throw new Error(`bill sequence must be 1..9999: ${seq}`)
  }
  return `${code}-${dateStampYYMMDD(now)}-${String(seq).padStart(4, '0')}`
}

/**
 * Allocates the next per-device bill number for today, persisting the counter in Dexie `meta`
 * (resets daily) and guarding against existing orders with the same daily prefix.
 */
export async function nextBillNo(db: PosDB, deviceCode: string, now: Date = new Date()): Promise<string> {
  const code = deviceCode.trim()
  if (!code) throw new Error('deviceCode is required')
  const day = dateStampYYMMDD(now)
  const prefix = `${code}-${day}-`
  const metaKey = `bill_seq:${code}`

  return db.transaction('rw', db.meta, db.table('orders'), async () => {
    const saved = (await db.meta.get(metaKey))?.value as BillSeqMeta | undefined
    let highest = saved?.day === day && Number.isInteger(saved.seq) ? saved.seq : 0

    const existing = (await db.table('orders').where('bill_no').startsWith(prefix).toArray()) as Row[]
    for (const o of existing) {
      const no = typeof o.bill_no === 'string' ? o.bill_no : ''
      if (!no.startsWith(prefix)) continue
      const suffix = Number.parseInt(no.slice(prefix.length), 10)
      if (Number.isInteger(suffix) && suffix > highest) highest = suffix
    }

    const next = highest + 1
    await db.meta.put({ key: metaKey, value: { day, seq: next } satisfies BillSeqMeta })
    return formatBillNo(code, next, now)
  })
}
