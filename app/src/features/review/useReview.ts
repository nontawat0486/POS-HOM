import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../core'
import type { Device, LocalUser, PosDB, Profile, Row } from '../../db/schema'
import { blockedOrderIds, groupFailed, isKept, openBillCount, type Lookup } from './review'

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

const addId = (set: Set<string>, v: unknown) => {
  if (typeof v === 'string' && v) set.add(v)
}

async function bulkByIds<T>(source: PosDB, table: string, ids: Set<string>): Promise<T[]> {
  if (ids.size === 0) return []
  return (await source.table(table).bulkGet([...ids])).filter(Boolean) as T[]
}

/**
 * Load only the rows referenced by open/kept conflicts and failed outbox entries, avoiding full
 * scans of growing tables like orders and order_lines.
 */
export async function loadLookup(source: PosDB): Promise<Lookup> {
  const [conflicts, failed] = await Promise.all([
    source.sync_conflicts.toArray(),
    source.outbox.where('status').equals('failed').toArray(),
  ])
  const active = conflicts.filter((c) => c.status === 'open' || isKept(c))

  const orderIds = new Set<string>()
  const lineIds = new Set<string>()
  const menuIds = new Set<string>()
  const variantIds = new Set<string>()
  const tableIds = new Set<string>()
  const deviceIds = new Set<string>()
  const userIds = new Set<string>()

  for (const c of active) {
    addId(orderIds, c.order_id)
    if (c.table_name === 'orders') addId(orderIds, c.row_id)
    if (c.table_name === 'order_lines') addId(lineIds, c.row_id)
    if (c.column_name === 'menu_item_id') {
      addId(menuIds, c.winner_value)
      addId(menuIds, c.loser_value)
    } else if (c.column_name === 'variant_id') {
      addId(variantIds, c.winner_value)
      addId(variantIds, c.loser_value)
    } else if (c.column_name === 'table_id') {
      addId(tableIds, c.winner_value)
      addId(tableIds, c.loser_value)
    }
    addId(deviceIds, c.winner_device_id)
    addId(deviceIds, c.loser_device_id)
    addId(userIds, c.winner_by)
    addId(userIds, c.loser_by)
    addId(userIds, c.reviewed_by)
  }

  for (const e of failed) {
    if (e.table === 'orders') addId(orderIds, e.key)
    else addId(orderIds, e.row.order_id)
    if (e.table === 'order_lines') addId(lineIds, e.key)
    else if (e.table === 'order_line_modifiers') addId(lineIds, e.row.order_line_id)
    if (e.table === 'menu_items') addId(menuIds, e.key)
    else addId(menuIds, e.row.menu_item_id)
    if (e.table === 'item_variants') addId(variantIds, e.key)
    else addId(variantIds, e.row.variant_id)
    if (e.table === 'dining_tables') addId(tableIds, e.key)
    else addId(tableIds, e.row.table_id)
    if (e.table === 'devices') addId(deviceIds, e.key)
    else {
      addId(deviceIds, e.row.updated_device_id)
      addId(deviceIds, e.row.device_id)
    }
    addId(userIds, e.actor_id)
  }

  const [orders, billLines] = await Promise.all([
    bulkByIds<Row>(source, 'orders', orderIds),
    orderIds.size ? (source.table('order_lines').where('order_id').anyOf([...orderIds]).toArray() as Promise<Row[]>) : Promise.resolve([]),
  ])
  const lineMap = byId(billLines)
  const missingLineIds = new Set([...lineIds].filter((id) => !lineMap.has(id)))
  for (const l of await bulkByIds<Row>(source, 'order_lines', missingLineIds)) lineMap.set(String(l.id), l)

  for (const o of orders) {
    addId(tableIds, o.table_id)
    addId(deviceIds, o.updated_device_id)
    addId(userIds, o.updated_by)
  }
  for (const l of lineMap.values()) {
    addId(menuIds, l.menu_item_id)
    addId(variantIds, l.variant_id)
    addId(deviceIds, l.updated_device_id)
    addId(userIds, l.updated_by)
  }

  const [menuItems, variants, tables, devices, profiles, localUsers] = await Promise.all([
    bulkByIds<Row>(source, 'menu_items', menuIds),
    bulkByIds<Row>(source, 'item_variants', variantIds),
    bulkByIds<Row>(source, 'dining_tables', tableIds),
    bulkByIds<Device>(source, 'devices', deviceIds),
    bulkByIds<Profile>(source, 'profiles', userIds),
    bulkByIds<LocalUser>(source, 'local_users', userIds),
  ])

  const names = new Map<string, string>()
  for (const u of localUsers) if (u.display_name?.trim()) names.set(u.user_id, u.display_name)
  for (const p of profiles) if (p.display_name?.trim()) names.set(p.user_id, p.display_name)

  return {
    orders: byId(orders),
    lines: lineMap,
    menuItems: byId(menuItems),
    variants: byId(variants),
    tables: byId(tables),
    devices: new Map(devices.map((d) => [d.id, d.code])),
    names,
    blockedOrders: blockedOrderIds(failed, lineMap),
  }
}

/** Everything the review cards look up, read from this tablet's copy */
export function useLookup(): Lookup | undefined {
  return useLiveQuery(() => loadLookup(db), [])
}
