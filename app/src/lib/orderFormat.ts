export function formatTimeHHMM(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function formatThaiDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return `${d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' })} ${formatTimeHHMM(iso)}`
}

export function isTodayLocal(iso: string | null | undefined, now: Date = new Date()): boolean {
  if (!iso) return false
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return false
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
}

export function elapsedMinutes(iso: string | null | undefined, nowMs: number = Date.now()): number {
  if (!iso) return 0
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 0
  return Math.max(0, Math.floor((nowMs - t) / 60_000))
}

export function tableTitle(tableName: string | undefined): string {
  if (!tableName) return 'ทานที่ร้าน'
  return `โต๊ะ ${tableName}`
}

export function channelBadgeLabel(channel: string): string {
  if (channel === 'dine_in') return 'ทานที่ร้าน'
  if (channel === 'takeaway') return 'สั่งกลับบ้าน'
  return 'สั่งล่วงหน้า'
}

export function orderHeading(
  order: { channel?: unknown; table_id?: unknown; customer_name?: unknown; pickup_at?: unknown },
  tablesById: ReadonlyMap<string, { name: string }>,
): string {
  if (order.channel === 'dine_in') {
    const tbl = typeof order.table_id === 'string' ? tablesById.get(order.table_id) : undefined
    return tableTitle(tbl?.name)
  }
  const customer = typeof order.customer_name === 'string' ? order.customer_name.trim() : ''
  if (order.channel === 'preorder') {
    const time = typeof order.pickup_at === 'string' && order.pickup_at ? `รับ ${formatTimeHHMM(order.pickup_at)}` : ''
    return ['สั่งล่วงหน้า', time, customer].filter(Boolean).join(' · ')
  }
  return ['สั่งกลับบ้าน', customer].filter(Boolean).join(' · ')
}
