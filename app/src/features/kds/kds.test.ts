import { describe, expect, it } from 'vitest'
import {
  advanceKdsLine,
  db as coreDb,
  enqueueTestPrint,
  markTicketReady,
  saveStationSettings,
  session,
} from '../../core'
import { DEFAULT_KDS_CONFIG, type Row, type Store } from '../../db/schema'
import { seedPreview } from '../../dev/preview'
import { freshDb } from '../../test/fakeRemote'
import {
  KdsBillClosedError,
  advanceKdsLineInDb,
  buildDoneTickets,
  buildKdsTickets,
  buildStationPrintJobsForSend,
  buildTestPrintJob,
  enqueueTestPrintInDb,
  isAllowedPrinterHost,
  loadKdsSnapshot,
  markTicketReadyInDb,
  recentFailedKitchenPrintJobs,
  saveStationSettingsInDb,
  validateKdsConfigPrinters,
  validatePrinterHostPort,
} from './kds'

const S = 'store-kds'
const SERVER = 'u-server'
const OWNER = 'u-owner'
const BASE_MS = Date.parse('2026-12-03T12:20:00Z')
const ago = (mins: number) => new Date(BASE_MS - mins * 60_000).toISOString()

function baseFixtures() {
  const store: Store = {
    id: S,
    name: 'หอมพริบพรี',
    promptpay_id: null,
    promptpay_kind: null,
    vat_registered: false,
    kds_config: DEFAULT_KDS_CONFIG,
    created_at: ago(120),
  }
  const categories: Row[] = [
    { id: 'c-kit', store_id: S, name: 'อาหาร', station: 'kitchen', deleted_at: null },
    { id: 'c-bar', store_id: S, name: 'เครื่องดื่ม', station: 'bar', deleted_at: null },
    { id: 'c-none', store_id: S, name: 'น้ำขวด', station: 'none', deleted_at: null },
  ]
  const menuItems: Row[] = [
    { id: 'm-rice', store_id: S, category_id: 'c-kit', name: 'ข้าวผัดกุ้ง' },
    { id: 'm-soup', store_id: S, category_id: 'c-kit', name: 'ต้มยำกุ้ง' },
    { id: 'm-latte', store_id: S, category_id: 'c-bar', name: 'ลาเต้เย็น' },
    { id: 'm-water', store_id: S, category_id: 'c-none', name: 'น้ำดื่ม' },
  ]
  const variants: Row[] = [{ id: 'v-lg', store_id: S, menu_item_id: 'm-latte', name: 'แก้วใหญ่' }]
  const modifiers: Row[] = [
    { id: 'mod-oat', store_id: S, name: 'นมโอ๊ต' },
    { id: 'mod-sweet', store_id: S, name: 'หวานน้อย' },
  ]
  const tables: Row[] = [
    { id: 't1', store_id: S, name: 'T1', deleted_at: null },
    { id: 't2', store_id: S, name: 'T2', deleted_at: null },
  ]
  return { store, categories, menuItems, variants, modifiers, tables }
}

describe('KDS queue grouping, FIFO sorting & Q10 strict guard', () => {
  it('groups sent/preparing lines by order_id + station, sorts FIFO, excludes none categories, and enforces Q10', () => {
    const f = baseFixtures()
    const orders: Row[] = [
      { id: 'o-open-1', store_id: S, bill_no: 'A-1', channel: 'dine_in', table_id: 't2', status: 'open', deleted_at: null },
      { id: 'o-open-2', store_id: S, bill_no: 'A-2', channel: 'takeaway', customer_name: 'คุณเอ', status: 'open', deleted_at: null },
      // Q10: non-open or soft-deleted bills must NEVER show up on KDS
      { id: 'o-paid', store_id: S, bill_no: 'A-3', channel: 'dine_in', table_id: 't1', status: 'paid', deleted_at: null },
      { id: 'o-cancelled', store_id: S, bill_no: 'A-4', channel: 'takeaway', status: 'cancelled', deleted_at: null },
      { id: 'o-voided', store_id: S, bill_no: 'A-5', channel: 'takeaway', status: 'voided', deleted_at: null },
      { id: 'o-deleted', store_id: S, bill_no: 'A-6', channel: 'takeaway', status: 'open', deleted_at: ago(1) },
    ]
    const lines: Row[] = [
      // o-open-1 has both kitchen (16m -> urgent) and bar (11m -> warn), plus 'none' (excluded) and 'voided' (excluded)
      { id: 'l1', order_id: 'o-open-1', menu_item_id: 'm-rice', qty: 2, spice: 'เผ็ดน้อย', note: 'ไข่ดาว', status: 'preparing', sent_at: ago(16) },
      { id: 'l2', order_id: 'o-open-1', menu_item_id: 'm-latte', variant_id: 'v-lg', qty: 1, sweetness: 'หวานน้อย', status: 'sent', sent_at: ago(11) },
      { id: 'l3', order_id: 'o-open-1', menu_item_id: 'm-water', qty: 1, status: 'sent', sent_at: ago(16) },
      { id: 'l4', order_id: 'o-open-1', menu_item_id: 'm-soup', qty: 1, status: 'voided', sent_at: ago(16) },
      { id: 'l5', order_id: 'o-open-1', menu_item_id: 'm-soup', qty: 1, status: 'new' },
      // o-open-2 kitchen sent 3m ago -> normal
      { id: 'l6', order_id: 'o-open-2', menu_item_id: 'm-soup', qty: 1, status: 'sent', sent_at: ago(3) },
      // Q10 closed/deleted orders with lingering sent/preparing lines -> must be hidden
      { id: 'l7', order_id: 'o-paid', menu_item_id: 'm-rice', qty: 1, status: 'sent', sent_at: ago(20) },
      { id: 'l8', order_id: 'o-cancelled', menu_item_id: 'm-rice', qty: 1, status: 'preparing', sent_at: ago(20) },
      { id: 'l9', order_id: 'o-voided', menu_item_id: 'm-latte', qty: 1, status: 'sent', sent_at: ago(20) },
      { id: 'l10', order_id: 'o-deleted', menu_item_id: 'm-rice', qty: 1, status: 'sent', sent_at: ago(20) },
    ]
    const lineModifiers: Row[] = [
      { id: 'olm1', order_line_id: 'l2', modifier_id: 'mod-oat', deleted_at: null },
      { id: 'olm2', order_line_id: 'l2', modifier_id: 'mod-sweet', deleted_at: null },
    ]

    const tickets = buildKdsTickets({
      orders,
      lines,
      lineModifiers,
      categories: f.categories,
      menuItems: f.menuItems,
      variants: f.variants,
      modifiers: f.modifiers,
      tables: f.tables,
      nowMs: BASE_MS,
    })

    // Expect 3 tickets FIFO: o-open-1 kitchen (16m), o-open-1 bar (11m), o-open-2 kitchen (3m)
    expect(tickets.map((t) => t.ticketKey)).toEqual(['o-open-1:kitchen', 'o-open-1:bar', 'o-open-2:kitchen'])
    expect(tickets[0]).toMatchObject({
      station: 'kitchen',
      heading: 'โต๊ะ T2',
      waitMinutes: 16,
      urgency: 'urgent',
    })
    expect(tickets[0]?.lines[0]?.pills).toEqual(['เผ็ดน้อย', 'หมายเหตุ: ไข่ดาว'])
    expect(tickets[1]).toMatchObject({
      station: 'bar',
      waitMinutes: 11,
      urgency: 'warn',
    })
    // Deduplicates 'หวานน้อย' when both modifier and sweetness carry it
    expect(tickets[1]?.lines[0]).toMatchObject({
      itemName: 'ลาเต้เย็น',
      variantName: 'แก้วใหญ่',
      pills: ['นมโอ๊ต', 'หวานน้อย'],
    })
    expect(tickets[2]).toMatchObject({
      station: 'kitchen',
      heading: 'สั่งกลับบ้าน · คุณเอ',
      waitMinutes: 3,
      urgency: 'normal',
    })
  })

  it('refuses KDS status mutations when parent bill is not open or is deleted (Q10)', async () => {
    const f = baseFixtures()
    const db = freshDb()
    await db.table('categories').bulkPut(f.categories)
    await db.table('menu_items').bulkPut(f.menuItems)
    await db.table('orders').bulkPut([
      { id: 'o-open', store_id: S, bill_no: 'A-1', status: 'open', deleted_at: null },
      { id: 'o-paid', store_id: S, bill_no: 'A-2', status: 'paid', deleted_at: null },
      { id: 'o-voided', store_id: S, bill_no: 'A-3', status: 'voided', deleted_at: null },
      { id: 'o-del', store_id: S, bill_no: 'A-4', status: 'open', deleted_at: ago(1) },
    ])
    await db.table('order_lines').bulkPut([
      { id: 'l-ok-1', store_id: S, order_id: 'o-open', menu_item_id: 'm-rice', qty: 1, status: 'sent', sent_at: ago(5) },
      { id: 'l-ok-2', store_id: S, order_id: 'o-open', menu_item_id: 'm-soup', qty: 1, status: 'preparing', sent_at: ago(5) },
      { id: 'l-ok-bar', store_id: S, order_id: 'o-open', menu_item_id: 'm-latte', qty: 1, status: 'sent', sent_at: ago(5) },
      { id: 'l-paid', store_id: S, order_id: 'o-paid', menu_item_id: 'm-rice', qty: 1, status: 'sent', sent_at: ago(10) },
      { id: 'l-voided', store_id: S, order_id: 'o-voided', menu_item_id: 'm-rice', qty: 1, status: 'preparing', sent_at: ago(10) },
      { id: 'l-del', store_id: S, order_id: 'o-del', menu_item_id: 'm-rice', qty: 1, status: 'sent', sent_at: ago(10) },
    ])

    // Q10 refusals leave lines and outbox untouched
    await expect(advanceKdsLineInDb(db, { actorId: SERVER }, 'l-paid')).rejects.toThrow(KdsBillClosedError)
    await expect(advanceKdsLineInDb(db, { actorId: SERVER }, 'l-voided')).rejects.toThrow(KdsBillClosedError)
    await expect(advanceKdsLineInDb(db, { actorId: SERVER }, 'l-del')).rejects.toThrow(KdsBillClosedError)
    await expect(markTicketReadyInDb(db, { actorId: SERVER }, 'o-paid', 'kitchen')).rejects.toThrow(KdsBillClosedError)
    expect(await db.outbox.count()).toBe(0)

    // Open bill moves forward: sent -> preparing -> ready
    expect(await advanceKdsLineInDb(db, { actorId: SERVER }, 'l-ok-1')).toBe('preparing')
    expect(((await db.table('order_lines').get('l-ok-1')) as Row).status).toBe('preparing')

    // markTicketReady marks only kitchen lines on o-open ready, leaving bar line intact
    expect(await markTicketReadyInDb(db, { actorId: SERVER }, 'o-open', 'kitchen')).toBe(2)
    expect(((await db.table('order_lines').get('l-ok-1')) as Row).status).toBe('ready')
    expect(((await db.table('order_lines').get('l-ok-2')) as Row).status).toBe('ready')
    expect(((await db.table('order_lines').get('l-ok-bar')) as Row).status).toBe('sent')
  })

  it('builds read-only done tickets for ready/served items finished within the last 30 minutes', () => {
    const f = baseFixtures()
    const orders: Row[] = [
      { id: 'o1', store_id: S, bill_no: 'A-1', channel: 'dine_in', table_id: 't1', status: 'open', deleted_at: null },
      { id: 'o2', store_id: S, bill_no: 'A-2', channel: 'takeaway', customer_name: 'คุณบี', status: 'paid', deleted_at: null },
      { id: 'o3', store_id: S, bill_no: 'A-3', channel: 'takeaway', status: 'cancelled', deleted_at: null },
    ]
    const lines: Row[] = [
      { id: 'd1', order_id: 'o1', menu_item_id: 'm-rice', qty: 1, status: 'ready', sent_at: ago(15), updated_at: ago(5) },
      { id: 'd2', order_id: 'o2', menu_item_id: 'm-latte', qty: 2, status: 'served', sent_at: ago(20), updated_at: ago(12) },
      // > 30 minutes ago -> excluded
      { id: 'd-old', order_id: 'o2', menu_item_id: 'm-rice', qty: 1, status: 'served', sent_at: ago(45), updated_at: ago(35) },
      // Cancelled bill -> excluded
      { id: 'd-can', order_id: 'o3', menu_item_id: 'm-rice', qty: 1, status: 'ready', sent_at: ago(10), updated_at: ago(2) },
      // 'none' category -> excluded
      { id: 'd-none', order_id: 'o1', menu_item_id: 'm-water', qty: 1, status: 'served', sent_at: ago(5), updated_at: ago(1) },
    ]

    const done = buildDoneTickets({
      orders,
      lines,
      lineModifiers: [],
      categories: f.categories,
      menuItems: f.menuItems,
      variants: f.variants,
      modifiers: f.modifiers,
      tables: f.tables,
      nowMs: BASE_MS,
    })

    expect(done.map((d) => d.ticketKey)).toEqual(['o1:kitchen', 'o2:bar'])
    expect(done[0]).toMatchObject({ allServed: false, durationMinutes: 10, summary: '1× ข้าวผัดกุ้ง' })
    expect(done[1]).toMatchObject({ allServed: true, durationMinutes: 8, summary: '2× ลาเต้เย็น' })
  })
})

describe('KDS print job builders, station settings & role guards', () => {
  it('builds station print jobs respecting mode (kds vs print vs both) and test print jobs', () => {
    const f = baseFixtures()
    const order: Row = { id: 'o1', store_id: S, bill_no: 'A-10', channel: 'dine_in', table_id: 't1', status: 'open' }
    const sentLines: Row[] = [
      { id: 'l1', order_id: 'o1', menu_item_id: 'm-rice', qty: 2, status: 'sent' },
      { id: 'l2', order_id: 'o1', menu_item_id: 'm-latte', qty: 1, status: 'sent' },
      { id: 'l3', order_id: 'o1', menu_item_id: 'm-water', qty: 1, status: 'sent' },
    ]

    const jobsBothKds = buildStationPrintJobsForSend({
      order,
      sentLines,
      lineModifiers: [],
      categories: f.categories,
      menuItems: f.menuItems,
      variants: f.variants,
      modifiers: f.modifiers,
      tables: f.tables,
      store: {
        ...f.store,
        kds_config: {
          kitchen: { mode: 'kds', printer_host: '192.168.1.50', printer_port: 9100 },
          bar: { mode: 'print', printer_host: '192.168.1.51', printer_port: 9100 },
          receipt: { enabled: true, printer_host: '', printer_port: 9100 },
        },
      },
      sentByName: 'สมศรี',
      nowIso: ago(0),
    })
    expect(jobsBothKds).toHaveLength(1)
    expect(jobsBothKds[0]).toMatchObject({ kind: 'bar_ticket', station: 'bar', order_id: 'o1' })

    expect(() =>
      buildTestPrintJob({
        storeId: S,
        storeName: 'หอมพริบพรี',
        station: 'kitchen',
        printerHost: '  ',
        printerPort: 9100,
        actorName: 'สมชาย',
      }),
    ).toThrow('ที่อยู่เครื่องพิมพ์')

    const testJob = buildTestPrintJob({
      storeId: S,
      storeName: 'หอมพริบพรี',
      station: 'receipt',
      printerHost: '192.168.1.40',
      printerPort: 9100,
      actorName: 'สมชาย',
    })
    expect(testJob).toMatchObject({
      kind: 'test',
      station: 'receipt',
      order_id: null,
      status: 'pending',
    })
  })

  it('saves only changed categories + stores.kds_config in one batch and gates owner-only settings in core.ts', async () => {
    const f = baseFixtures()
    const db = freshDb()
    await db.stores.put(f.store)
    await db.table('categories').bulkPut(f.categories)

    const catStations = new Map<string, 'kitchen' | 'bar' | 'none'>([
      ['c-kit', 'kitchen'], // unchanged
      ['c-bar', 'none'], // changed
      ['c-none', 'none'], // unchanged
    ])
    const nextConfig = {
      kitchen: { mode: 'both' as const, printer_host: '192.168.1.50', printer_port: 9100 },
      bar: { mode: 'kds' as const, printer_host: '', printer_port: 9100 },
      receipt: { enabled: false, printer_host: '192.168.1.40', printer_port: 9100 },
    }

    await saveStationSettingsInDb(db, { actorId: OWNER }, { store: f.store, categories: f.categories, nextConfig, categoryStations: catStations })
    const outbox = await db.outbox.toArray()
    expect(outbox).toHaveLength(2)
    expect(outbox.map((e) => e.table)).toEqual(['categories', 'stores'])
    expect(outbox[0]?.batch).toBeTruthy()
    expect(outbox[0]?.batch).toBe(outbox[1]?.batch)
    expect((await db.stores.get(S))?.kds_config?.receipt.enabled).toBe(false)

    // core.ts role guards: server can advance/complete KDS tickets, but only owner can save settings / enqueue test print
    await coreDb.local_users.bulkPut([
      { user_id: SERVER, store_id: S, display_name: 'สมศรี', role: 'server', pin_salt: null, pin_hash: null },
      { user_id: OWNER, store_id: S, display_name: 'สมชาย', role: 'owner', pin_salt: null, pin_hash: null },
    ])
    await coreDb.stores.put(f.store)
    await coreDb.table('orders').put({ id: 'o-core', store_id: S, bill_no: 'A-C1', status: 'open', deleted_at: null })
    await coreDb.table('order_lines').put({ id: 'l-core', store_id: S, order_id: 'o-core', menu_item_id: 'm-rice', qty: 1, status: 'sent', sent_at: ago(2) })

    session.set(SERVER)
    await expect(saveStationSettings({ store: f.store, categories: [], nextConfig, categoryStations: new Map() })).rejects.toThrow('เจ้าของร้าน')
    await expect(enqueueTestPrint({ storeId: S, storeName: 'หอมพริบพรี', station: 'kitchen', printerHost: '192.168.1.50', printerPort: 9100, actorName: 'สมศรี' })).rejects.toThrow('เจ้าของร้าน')
    await expect(advanceKdsLine('l-core')).resolves.toBe('preparing')
    await expect(markTicketReady('o-core', 'kitchen')).resolves.toBe(1)

    session.set(OWNER)
    await expect(enqueueTestPrint({ storeId: S, storeName: 'หอมพริบพรี', station: 'kitchen', printerHost: '192.168.1.50', printerPort: 9100, actorName: 'สมชาย' })).resolves.toMatchObject({ kind: 'test' })
    session.set(null)
  })

  it('seeds Step 5 KDS preview fixtures across kitchen & bar (16m, 11m, 3m) and recent done tickets', async () => {
    const db = freshDb()
    await seedPreview(db)
    const snap = await loadKdsSnapshot(db)
    expect(snap.store?.kds_config).toEqual(DEFAULT_KDS_CONFIG)

    const tickets = buildKdsTickets({ ...snap })
    expect(tickets.some((t) => t.station === 'kitchen' && t.urgency === 'urgent' && t.waitMinutes >= 15)).toBe(true)
    expect(tickets.some((t) => t.station === 'bar' && t.urgency === 'warn' && t.waitMinutes >= 10)).toBe(true)
    expect(tickets.some((t) => t.station === 'kitchen' && t.urgency === 'normal' && t.waitMinutes <= 5)).toBe(true)

    const done = buildDoneTickets({ ...snap })
    expect(done.some((d) => d.station === 'kitchen')).toBe(true)
    expect(done.some((d) => d.station === 'bar')).toBe(true)
  })

  it('filters recent failed kitchen/bar print_jobs for KDS warning banner', () => {
    const jobs: Row[] = [
      { id: 'f-kit', kind: 'kitchen_ticket', status: 'failed', updated_at: ago(10), deleted_at: null },
      { id: 'f-bar', kind: 'bar_ticket', status: 'failed', created_at: ago(45), deleted_at: null },
      { id: 'f-rcpt', kind: 'receipt', status: 'failed', updated_at: ago(5), deleted_at: null },
      { id: 'f-test', kind: 'test', status: 'failed', updated_at: ago(5), deleted_at: null },
      { id: 'f-old', kind: 'kitchen_ticket', status: 'failed', updated_at: ago(180), deleted_at: null },
      { id: 'f-del', kind: 'kitchen_ticket', status: 'failed', updated_at: ago(5), deleted_at: ago(1) },
      { id: 'ok-kit', kind: 'kitchen_ticket', status: 'printed', updated_at: ago(5), deleted_at: null },
      { id: 'ing-kit', kind: 'kitchen_ticket', status: 'printing', updated_at: ago(5), deleted_at: null },
    ]
    expect(recentFailedKitchenPrintJobs(jobs, BASE_MS).map((j) => j.id)).toEqual(['f-kit', 'f-bar'])
  })

  it('enforces LAN/.local host and port 9100 SSRF rules and auto-saves tested host into stores.kds_config in same batch', async () => {
    for (const okHost of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.50', '127.0.0.1', 'kitchen.local']) {
      expect(isAllowedPrinterHost(okHost)).toBe(true)
      expect(validatePrinterHostPort(okHost, 9100)).toBeNull()
    }
    for (const badHost of ['8.8.8.8', '169.254.169.254', '172.15.0.1', '172.32.0.1', '192.169.1.1', '010.0.0.1', 'evil.com', '.local', '[::1]']) {
      expect(isAllowedPrinterHost(badHost)).toBe(false)
      expect(validatePrinterHostPort(badHost, 9100)).toBe('ที่อยู่เครื่องพิมพ์ต้องเป็นไอพีในวง LAN ของร้าน (เช่น 192.168.1.50)')
    }
    expect(validatePrinterHostPort('192.168.1.50', 9101)).toBe('พอร์ตเครื่องพิมพ์รองรับเฉพาะ 9100')
    expect(validatePrinterHostPort('', 9100, { allowEmptyHost: true })).toBeNull()
    expect(validatePrinterHostPort('', 80, { allowEmptyHost: true })).toBe('พอร์ตเครื่องพิมพ์รองรับเฉพาะ 9100')

    const f = baseFixtures()
    const db = freshDb()
    await db.stores.put(f.store)

    // saveStationSettingsInDb rejects public IP & non-9100 ports
    expect(
      validateKdsConfigPrinters({
        ...DEFAULT_KDS_CONFIG,
        kitchen: { mode: 'both', printer_host: '8.8.8.8', printer_port: 9100 },
      }),
    ).toContain('ที่อยู่เครื่องพิมพ์ต้องเป็นไอพีในวง LAN ของร้าน')
    await expect(
      saveStationSettingsInDb(
        db,
        { actorId: OWNER },
        {
          store: f.store,
          categories: [],
          nextConfig: {
            ...DEFAULT_KDS_CONFIG,
            bar: { mode: 'both', printer_host: '169.254.169.254', printer_port: 9100 },
          },
          categoryStations: new Map(),
        },
      ),
    ).rejects.toThrow('ที่อยู่เครื่องพิมพ์ต้องเป็นไอพีในวง LAN ของร้าน')
    await expect(
      saveStationSettingsInDb(
        db,
        { actorId: OWNER },
        {
          store: f.store,
          categories: [],
          nextConfig: {
            ...DEFAULT_KDS_CONFIG,
            kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: 9101 },
          },
          categoryStations: new Map(),
        },
      ),
    ).rejects.toThrow('พอร์ตเครื่องพิมพ์รองรับเฉพาะ 9100')

    // Test print auto-saves validated host into stores.kds_config BEFORE print_jobs in the same batch
    const job = await enqueueTestPrintInDb(db, { actorId: OWNER }, {
      storeId: S,
      storeName: 'หอมพริบพรี',
      station: 'kitchen',
      printerHost: '192.168.1.55',
      printerPort: 9100,
      actorName: 'สมชาย',
    })
    expect((await db.stores.get(S))?.kds_config?.kitchen.printer_host).toBe('192.168.1.55')
    const outbox = await db.outbox.toArray()
    expect(outbox).toHaveLength(2)
    expect(outbox.map((e) => [e.table, e.op])).toEqual([
      ['stores', 'update'],
      ['print_jobs', 'insert'],
    ])
    expect(outbox[0]?.batch).toBeTruthy()
    expect(outbox[0]?.batch).toBe(outbox[1]?.batch)
    expect(outbox[1]?.key).toBe(job.id)

    // Subsequent test print with same host only queues print_jobs (no redundant stores patch)
    await enqueueTestPrintInDb(db, { actorId: OWNER }, {
      storeId: S,
      storeName: 'หอมพริบพรี',
      station: 'kitchen',
      printerHost: '192.168.1.55',
      printerPort: 9100,
      actorName: 'สมชาย',
    })
    expect((await db.outbox.toArray()).slice(2).map((e) => e.table)).toEqual(['print_jobs'])
  })
})
