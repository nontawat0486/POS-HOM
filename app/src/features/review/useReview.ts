import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../core'
import type { Row } from '../../db/schema'
import { blockedOrderIds, groupFailed, openBillCount, type Lookup } from './review'

/** Numbers for the owner's "🔔 รอตรวจ" badge: bills edited twice, plus refused changes (causes only) */
export function useReviewCounts(): { conflictBills: number; failedGroups: number; total: number } {
  const counts = useLiveQuery(async () => {
    const [open, failed] = await Promise.all([
      db.sync_conflicts.where('status').equals('open').toArray(),
      db.outbox.where('status').equals('failed').toArray(),
    ])
    return { conflictBills: openBillCount(open), failedGroups: groupFailed(failed).length }
  }, [])
  const conflictBills = counts?.conflictBills ?? 0
  const failedGroups = counts?.failedGroups ?? 0
  return { conflictBills, failedGroups, total: conflictBills + failedGroups }
}

const byId = (rows: Row[], key = 'id') => new Map(rows.map((r) => [String(r[key]), r]))

/** Everything the review cards look up, read from this tablet's copy */
export function useLookup(): Lookup | undefined {
  return useLiveQuery(async () => {
    const [orders, lines, menuItems, variants, tables, devices, profiles, localUsers, failed] = await Promise.all([
      db.table('orders').toArray(),
      db.table('order_lines').toArray(),
      db.table('menu_items').toArray(),
      db.table('item_variants').toArray(),
      db.table('dining_tables').toArray(),
      db.devices.toArray(),
      db.profiles.toArray(),
      db.local_users.toArray(),
      db.outbox.where('status').equals('failed').toArray(),
    ])
    const names = new Map<string, string>()
    for (const u of localUsers) names.set(u.user_id, u.display_name)
    for (const p of profiles) names.set(p.user_id, p.display_name)
    const lineMap = byId(lines as Row[])
    return {
      orders: byId(orders as Row[]),
      lines: lineMap,
      menuItems: byId(menuItems as Row[]),
      variants: byId(variants as Row[]),
      tables: byId(tables as Row[]),
      devices: new Map(devices.map((d) => [d.id, d.code])),
      names,
      blockedOrders: blockedOrderIds(failed, lineMap),
    }
  }, [])
}
