import { describe, expect, it } from 'vitest'
import { pushOutbox } from '../../db/outbox'
import { saveRow, saveRows, stampLww } from '../../db/repo'
import type { SyncConflict } from '../../db/schema'
import { reportDeviceClock } from '../../db/syncEngine'
import { FakeRemote, freshDb } from '../../test/fakeRemote'
import {
  CLOCK_WARN_MS,
  DISCARD_REASON,
  REVERT_REASON,
  bahtText,
  blockedOrderIds,
  buildBillCards,
  discardFailedGroup,
  entryIcon,
  entryTitle,
  fieldLabel,
  formatValue,
  groupFailed,
  mineCount,
  openBillCount,
  refusedReason,
  revertPlan,
  revertState,
  reviewItems,
  saveError,
  type Lookup,
} from './review'
import { loadLookup } from './useReview'

const NOW = Date.parse('2026-11-29T08:00:00Z')
const devA = 'dev-a'
const devB = 'dev-b'

function lookup(over: Partial<Lookup> = {}): Lookup {
  return {
    orders: new Map([
      ['o1', { id: 'o1', bill_no: 'A-261129-0042', channel: 'dine_in', table_id: 't5', status: 'open', discount_total: 50 }],
      ['o2', { id: 'o2', bill_no: 'B-261129-0017', channel: 'takeaway', status: 'paid', discount_total: 0 }],
    ]),
    lines: new Map([
      ['l1', { id: 'l1', order_id: 'o1', menu_item_id: 'm1', qty: 2, unit_price: 200, status: 'new' }],
      ['l2', { id: 'l2', order_id: 'o1', menu_item_id: 'm1', qty: 1, unit_price: 50, status: 'voided' }],
      ['l3', { id: 'l3', order_id: 'o1', menu_item_id: 'm2', qty: 1, unit_price: 50, status: 'sent' }],
    ]),
    menuItems: new Map([
      ['m1', { id: 'm1', name: 'ข้าวผัดกุ้ง' }],
      ['m2', { id: 'm2', name: 'ลาเต้เย็น' }],
    ]),
    variants: new Map([['v1', { id: 'v1', menu_item_id: 'm2', name: 'แก้วใหญ่' }]]),
    tables: new Map([['t5', { id: 't5', name: '5' }]]),
    devices: new Map([
      [devA, 'A'],
      [devB, 'B'],
    ]),
    names: new Map([
      ['u-chai', 'ลุงชัย'],
      ['u-sri', 'สมศรี'],
      ['u-owner', 'สมชาย'],
    ]),
    blockedOrders: new Set(),
    ...over,
  }
}

function conflict(over: Partial<SyncConflict>): SyncConflict {
  return {
    id: 'c1',
    store_id: 's1',
    table_name: 'orders',
    row_id: 'o1',
    order_id: 'o1',
    column_name: 'discount_total',
    winner_value: 50,
    loser_value: 0,
    winner_updated_at: '2026-11-29T07:05:00Z',
    loser_updated_at: '2026-11-29T07:02:00Z',
    winner_by: 'u-sri',
    loser_by: 'u-chai',
    winner_device_id: devB,
    loser_device_id: devA,
    winner_clock_skew_ms: 1_000,
    loser_clock_skew_ms: -2_000,
    detected_at: '2026-11-29T07:07:00Z',
    status: 'open',
    reviewed_by: null,
    reviewed_at: null,
    ...over,
  }
}

describe('edit metadata on orders / order_lines', () => {
  it('lists only the columns the user changed, and moves updated_at past the version seen', () => {
    const current = { id: 'o1', status: 'open', discount_total: 0, note: null, updated_at: '2026-11-29T09:00:00.000Z' }
    // This tablet's clock is an hour behind the version it saw
    const row = stampLww({ ...current, discount_total: 10 }, current, 'u1', devA, Date.parse('2026-11-29T08:00:00Z'))
    expect(row).toMatchObject({
      discount_total: 10,
      base_updated_at: '2026-11-29T09:00:00.000Z',
      updated_at: '2026-11-29T09:00:00.001Z',
      updated_by: 'u1',
      updated_device_id: devA,
      changed_cols: ['discount_total'],
    })
  })

  it('a new row has no base and no changed columns', () => {
    expect(stampLww({ id: 'o1', status: 'open' }, undefined, 'u1', null, NOW)).toMatchObject({
      base_updated_at: null,
      changed_cols: [],
      updated_at: new Date(NOW).toISOString(),
    })
  })

  it('saveRow stamps the registered device and the actor, other tables are left alone', async () => {
    const db = freshDb()
    await db.meta.put({ key: 'device', value: { id: devA, code: 'A', name: null } })
    await saveRow(db, { actorId: 'u1' }, 'orders', { id: 'o1', status: 'open' })
    await saveRow(db, { actorId: 'u2' }, 'orders', { id: 'o1', status: 'open', customer_name: 'ป้าแดง' })
    await saveRow(db, { actorId: 'u1' }, 'categories', { id: 'c1', name: 'กาแฟ' })
    const [first, second, cat] = await db.outbox.toArray()
    expect(first?.row).toMatchObject({ updated_device_id: devA, updated_by: 'u1', changed_cols: [] })
    expect(second?.row).toMatchObject({ base_updated_at: first?.row.updated_at, updated_by: 'u2', changed_cols: ['customer_name'] })
    expect(cat?.row).toEqual({ id: 'c1', name: 'กาแฟ' })
  })

  it('an explicit insert is stamped too, in Dexie and in the outbox', async () => {
    const db = freshDb()
    await db.meta.put({ key: 'device', value: { id: devA, code: 'A', name: null } })
    await saveRow(db, { actorId: 'u1' }, 'order_lines', { id: 'l1', order_id: 'o1', qty: 1 }, 'insert')
    const [entry] = await db.outbox.toArray()
    const stamp = { updated_device_id: devA, updated_by: 'u1', base_updated_at: null, changed_cols: [] }
    expect(entry?.op).toBe('insert')
    expect(entry?.row).toMatchObject(stamp)
    expect(typeof entry?.row.updated_at).toBe('string')
    expect(await db.table('order_lines').get('l1')).toMatchObject({ ...stamp, updated_at: entry?.row.updated_at })
  })
})

describe('tablet clock report', () => {
  it('sends the tablet time with the registered device', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    expect(await reportDeviceClock(db, remote, NOW)).toBe(false) // no device yet
    await db.meta.put({ key: 'device', value: { id: devA, code: 'A', name: null } })
    expect(await reportDeviceClock(db, remote, NOW)).toBe(true)
    expect(remote.clocks).toEqual([{ deviceId: devA, clientNow: new Date(NOW).toISOString() }])
  })

  it('a failed report never breaks the sync', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    await db.meta.put({ key: 'device', value: { id: devA, code: 'A', name: null } })
    remote.clockError = { ok: false, kind: 'network', message: 'Failed to fetch' }
    expect(await reportDeviceClock(db, remote, NOW)).toBe(false)
  })
})

describe('bill cards', () => {
  it('groups conflicts per bill, newest bill first, with Thai labels and values', () => {
    const cards = buildBillCards(
      [
        conflict({ id: 'c1' }),
        conflict({
          id: 'c2',
          table_name: 'order_lines',
          row_id: 'l1',
          column_name: 'qty',
          winner_value: 2,
          loser_value: 3,
        }),
        conflict({
          id: 'c3',
          order_id: 'o2',
          row_id: 'o2',
          column_name: 'customer_name',
          winner_value: null,
          loser_value: 'ป้าแดง',
          detected_at: '2026-11-29T07:30:00Z',
        }),
      ],
      lookup(),
      'open',
      NOW,
    )
    expect(cards.map((c) => c.title)).toEqual(['บิล B-261129-0017 · กลับบ้าน', 'บิล A-261129-0042 · โต๊ะ 5'])
    const [, first] = cards
    expect(first?.subtitle).toMatch(/^แก้ซ้อนกัน 2 ช่อง · พบเมื่อ /)
    expect(first?.fields.map((f) => [f.label, f.inUse.value, f.replaced.value])).toEqual([
      ['ส่วนลด', '50 บาท', '0 บาท'],
      ['ข้าวผัดกุ้ง · จำนวน', '2', '3'],
    ])
    expect(first?.fields[0]?.inUse.who).toMatch(/^เครื่อง B · สมศรี · /)
    expect(first?.fields[0]?.replaced.who).toMatch(/^เครื่อง A · ลุงชัย · /)
    expect(cards[0]?.fields[0]?.inUse.value).toBe('(ไม่มี)')
    expect(openBillCount([conflict({ id: 'a' }), conflict({ id: 'b', column_name: 'qty' }), conflict({ id: 'c', order_id: 'o2' })])).toBe(2)
  })

  it('warns when a tablet clock is more than 5 minutes off', () => {
    const off = CLOCK_WARN_MS + 1
    const [one] = buildBillCards([conflict({ loser_clock_skew_ms: -off })], lookup(), 'open', NOW)
    expect(one?.clockWarning).toBe('นาฬิกาเครื่อง A อาจไม่ตรง ค่าที่ใช้อยู่อาจไม่ใช่ค่าที่แก้ทีหลังจริง')
    const [both] = buildBillCards([conflict({ loser_clock_skew_ms: off, winner_clock_skew_ms: off })], lookup(), 'open', NOW)
    expect(both?.clockWarning).toBe('นาฬิกาเครื่อง A และ B อาจไม่ตรง ค่าที่ใช้อยู่อาจไม่ใช่ค่าที่แก้ทีหลังจริง')
    const [none] = buildBillCards([conflict({ loser_clock_skew_ms: null })], lookup(), 'open', NOW)
    expect(none?.clockWarning).toBeNull()
  })

  it('reviewed cards stay 30 days and say who handled them', () => {
    const recent = conflict({ id: 'c1', status: 'reviewed', reviewed_by: 'u-owner', reviewed_at: '2026-11-20T07:00:00Z' })
    const reverted = conflict({
      id: 'c2',
      column_name: 'customer_name',
      status: 'reverted',
      reviewed_by: 'u-owner',
      reviewed_at: '2026-11-29T07:20:00Z',
      winner_value: null,
      loser_value: 'ป้าแดง',
    })
    const old = conflict({ id: 'c3', order_id: 'o2', status: 'reviewed', reviewed_by: 'u-owner', reviewed_at: '2026-10-01T07:00:00Z' })
    expect(buildBillCards([recent, reverted, old], lookup(), 'open', NOW)).toEqual([])
    const done = buildBillCards([recent, reverted, old], lookup(), 'done', NOW)
    expect(done).toHaveLength(1)
    expect(done[0]?.doneLines.some((l) => l.icon === 'check' && l.text.startsWith('ตรวจแล้วโดย สมชาย · '))).toBe(true)
    expect(done[0]?.doneLines.some((l) => l.icon === 'undo' && l.text.startsWith('เปลี่ยนเป็นค่าที่ถูกแทนที่โดย สมชาย · '))).toBe(true)
    expect(done[0]?.handled).toEqual([])
    // After "use this value instead" the replaced value is the one in use
    const field = done[0]?.fields.find((f) => f.conflict.id === 'c2')
    expect([field?.inUse.value, field?.replaced.value]).toEqual(['ป้าแดง', '(ไม่มี)'])
    expect(field?.inUse.who).toMatch(/^เปลี่ยนโดย สมชาย · /)
  })

  it('a bill handled in part stays one card under "ยังไม่ตรวจ", the handled field folded', () => {
    const list = [
      conflict({ id: 'c1', status: 'reverted', reviewed_by: 'u-owner', reviewed_at: '2026-11-29T07:15:00Z' }),
      conflict({ id: 'c2', table_name: 'order_lines', row_id: 'l1', column_name: 'qty', winner_value: 2, loser_value: 3 }),
    ]
    const open = buildBillCards(list, lookup(), 'open', NOW)
    expect(open).toHaveLength(1)
    expect(buildBillCards(list, lookup(), 'done', NOW)).toEqual([])
    const [card] = open
    // Counts every field of the bill, not only the ones left
    expect(card?.subtitle).toMatch(/^แก้ซ้อนกัน 2 ช่อง · /)
    expect(card?.fields.map((f) => f.conflict.id)).toEqual(['c2'])
    expect(card?.openIds).toEqual(['c2'])
    expect(card?.handled).toHaveLength(1)
    expect(card?.handled[0]?.text).toBe('ส่วนลด: เปลี่ยนเป็น 0 บาทแล้ว')
    expect(card?.handled[0]?.by).toMatch(/^· สมชาย \d{2}:\d{2}$/)
    // Once every field is handled the card moves to "ตรวจแล้ว"
    const all = [list[0] as SyncConflict, { ...(list[1] as SyncConflict), status: 'reviewed' as const, reviewed_by: 'u-owner', reviewed_at: '2026-11-29T07:16:00Z' }]
    expect(buildBillCards(all, lookup(), 'open', NOW)).toEqual([])
    expect(buildBillCards(all, lookup(), 'done', NOW)).toHaveLength(1)
  })
})

describe('"ใช้ค่านี้แทน" availability', () => {
  const L = lookup()
  it.each([
    [conflict({ column_name: 'status' }), 'สถานะบิลย้อนกลับไม่ได้'],
    [conflict({ order_id: 'o2', row_id: 'o2' }), 'ใช้ไม่ได้ บิลนี้ปิดไปแล้ว'],
    [conflict({ table_name: 'order_lines', row_id: 'l3', column_name: 'qty' }), 'ใช้ไม่ได้ ส่งครัวแล้ว'],
    [conflict({ table_name: 'order_lines', row_id: 'l2', column_name: 'qty' }), 'ใช้ไม่ได้ รายการนี้ถูกยกเลิกแล้ว'],
  ])('is off with a reason', (c, reason) => {
    expect(revertState(c, L)).toEqual({ allowed: false, reason })
  })

  it('is on for an open bill and a line not yet sent', () => {
    expect(revertState(conflict({}), L)).toEqual({ allowed: true })
    expect(revertState(conflict({ table_name: 'order_lines', row_id: 'l1', column_name: 'note' }), L)).toEqual({ allowed: true })
  })

  it('is off while the bill has a refused or held change, and when the bill is not on this tablet', () => {
    const blocked = lookup({ blockedOrders: new Set(['o1']) })
    const reason = 'ใช้ไม่ได้ บิลนี้มีรายการส่งไม่ผ่าน ดูแท็บ “ส่งไม่ผ่าน” ก่อน'
    expect(revertState(conflict({}), blocked)).toEqual({ allowed: false, reason })
    expect(revertState(conflict({ table_name: 'order_lines', row_id: 'l1', column_name: 'qty' }), blocked)).toEqual({ allowed: false, reason })
    expect(revertState(conflict({ order_id: 'o9', row_id: 'o9' }), L)).toEqual({ allowed: false, reason: 'ใช้ไม่ได้ ยังไม่มีบิลนี้ในเครื่อง' })
  })

  it('is off for a column this screen cannot set back, which still has a Thai label', () => {
    const reason = 'ช่องนี้เปลี่ยนจากหน้านี้ไม่ได้ ให้แก้ที่บิล'
    for (const [table_name, row_id, column_name, label] of [
      ['orders', 'o1', 'deleted_at', 'การลบบิล'],
      ['orders', 'o1', 'pickup_at', 'เวลารับของ'],
      ['order_lines', 'l1', 'deleted_at', 'ข้าวผัดกุ้ง · การลบรายการ'],
      ['order_lines', 'l1', 'unit_price', 'ข้าวผัดกุ้ง · ราคาต่อหน่วย'],
      ['order_lines', 'l1', 'status', 'ข้าวผัดกุ้ง · สถานะรายการ'],
      ['orders', 'o1', 'opened_by', 'ข้อมูลอื่น'],
    ] as const) {
      const c = conflict({ table_name, row_id, column_name })
      expect(revertState(c, L)).toEqual({ allowed: false, reason })
      expect(fieldLabel(c, L)).toBe(label)
      expect(fieldLabel(c, L)).not.toMatch(/[a-z_]{3,}/)
    }
    const del = conflict({ column_name: 'deleted_at' })
    expect(formatValue(del, '2026-11-29T07:00:00Z', L)).toBe('ลบแล้ว')
    expect(formatValue(conflict({ table_name: 'order_lines', row_id: 'l1', column_name: 'status' }), 'ready', L)).toBe('ทำเสร็จแล้ว')
  })

  it('finds the bills with refused or held changes from the bill, its lines and line options', () => {
    const base = { actor_id: 'u1', created_at: '', tries: 0, next_try_at: 0, op: 'upsert' as const, status: 'failed' as const }
    const ids = blockedOrderIds(
      [
        { ...base, seq: 1, table: 'orders', key: 'o1', row: { id: 'o1' } },
        { ...base, seq: 2, table: 'order_lines', key: 'l9', row: { id: 'l9', order_id: 'o2' }, blocked_by: 1 },
        { ...base, seq: 3, table: 'order_line_modifiers', key: 'm1', row: { id: 'm1', order_line_id: 'l3' } },
        { ...base, seq: 4, table: 'sync_conflicts', key: 'c1', row: { id: 'c1' } },
        { ...base, seq: 5, table: 'orders', key: 'o7', row: { id: 'o7' }, status: 'pending' },
      ],
      lookup().lines,
    )
    // o1: the bill; o2: a line; l3 belongs to o1; a pending entry does not count
    expect([...ids].sort()).toEqual(['o1', 'o2'])
  })
})

describe('"ใช้ค่านี้แทน" confirm and save', () => {
  const owner = { id: 'u-owner', name: 'สมชาย' }

  it('shows the change and the new bill total from the lines', () => {
    const plan = revertPlan(conflict({}), lookup(), owner, 's1', NOW)
    // Lines: 2 x 200 (l1) + 1 x 50 (l3); l2 is voided
    expect(plan).toMatchObject({
      title: 'เปลี่ยนส่วนลดของบิลนี้?',
      subtitle: 'บิล A-261129-0042 · โต๊ะ 5',
      change: { label: 'ส่วนลด', from: '50 บาท', to: '0 บาท' },
      net: { from: '400 บาท', to: '450 บาท' },
      warning: null,
      confirmLabel: 'ยืนยัน ใช้ 0 บาท',
    })
  })

  it('saves from the rows as they are now, not as they were when the dialog opened', () => {
    const opened = lookup()
    const plan = revertPlan(conflict({}), opened, owner, 's1', NOW)
    // A pull brings another edit of the bill while the dialog is open
    const now = lookup()
    now.orders.set('o1', { ...now.orders.get('o1'), customer_name: 'ป้าแดง' })
    const saved = revertPlan(plan.conflict, now, owner, 's1', NOW).items[0]
    expect(saved?.row).toMatchObject({ id: 'o1', discount_total: 0, customer_name: 'ป้าแดง' })
  })

  it('the quantity button says it is a quantity', () => {
    const plan = revertPlan(
      conflict({ table_name: 'order_lines', row_id: 'l1', column_name: 'qty', winner_value: 2, loser_value: 3 }),
      lookup(),
      owner,
      's1',
      NOW,
    )
    expect(plan.title).toBe('เปลี่ยนจำนวนของข้าวผัดกุ้ง?')
    expect(plan.confirmLabel).toBe('ยืนยัน ใช้จำนวน 3')
    // 3 x 200 + 50 - 50 discount
    expect(plan.net).toEqual({ from: '400 บาท', to: '600 บาท' })
  })

  it('warns when the field was changed again after the conflict', () => {
    const L = lookup()
    const order = L.orders.get('o1') ?? {}
    L.orders.set('o1', { ...order, discount_total: 30, updated_device_id: devA, updated_by: 'u-chai', updated_at: '2026-11-29T07:20:00Z' })
    const plan = revertPlan(conflict({}), L, owner, 's1', NOW)
    expect(plan.change).toEqual({ label: 'ส่วนลด', from: '30 บาท', to: '0 บาท' })
    expect(plan.net).toEqual({ from: '420 บาท', to: '450 บาท' })
    expect(plan.warning).toMatch(/^หลังจากนั้นมีคนแก้ช่องนี้อีก ตอนนี้เป็น 30 บาท \(เครื่อง A · ลุงชัย · .+\) ถ้ายืนยัน จะเปลี่ยนจาก 30 บาท เป็น 0 บาท$/)
  })

  it('a line title names the menu item; no total line when the money does not change', () => {
    const plan = revertPlan(
      conflict({ table_name: 'order_lines', row_id: 'l1', column_name: 'note', winner_value: null, loser_value: 'ไม่ใส่ผัก' }),
      lookup(),
      owner,
      's1',
      NOW,
    )
    expect(plan.title).toBe('เปลี่ยนหมายเหตุของข้าวผัดกุ้ง?')
    expect(plan.confirmLabel).toBe('ยืนยัน ใช้ ไม่ใส่ผัก')
    expect(plan.net).toBeNull()
  })

  it('refuses to build a plan when the button is off', () => {
    expect(() => revertPlan(conflict({ column_name: 'status' }), lookup(), owner, 's1', NOW)).toThrow('สถานะบิลย้อนกลับไม่ได้')
  })

  it('saves the value, audit_log and the review together, in that order', async () => {
    const db = freshDb()
    const L = lookup()
    await db.table('orders').put(L.orders.get('o1'))
    await db.sync_conflicts.put(conflict({}))
    const plan = revertPlan(conflict({}), L, owner, 's1', NOW)
    await saveRows(db, { actorId: owner.id }, plan.items)

    expect(await db.table('orders').get('o1')).toMatchObject({ discount_total: 0 })
    expect(await db.sync_conflicts.get('c1')).toMatchObject({ status: 'reverted', reviewed_by: 'u-owner' })
    const entries = await db.outbox.toArray()
    expect(entries.map((e) => [e.table, e.op])).toEqual([
      ['orders', 'upsert'],
      ['audit_log', 'insert'],
      ['sync_conflicts', 'update'],
    ])
    expect(entries[0]?.row).toMatchObject({ changed_cols: ['discount_total'], updated_by: 'u-owner' })
    expect(entries[1]?.row).toMatchObject({
      action: 'use_replaced_value',
      ref_table: 'orders',
      ref_id: 'o1',
      reason: REVERT_REASON,
      actor_id: 'u-owner',
      detail: { conflict_id: 'c1', column: 'discount_total', from: 50, to: 0 },
    })
    expect(new Set(entries.map((e) => e.batch)).size).toBe(1)
  })
})

describe('"ตรวจแล้ว" works offline and can be undone', () => {
  it('marks reviewed locally and queues the patch; undo opens it again', async () => {
    const db = freshDb()
    await db.sync_conflicts.bulkPut([conflict({ id: 'c1' }), conflict({ id: 'c2', column_name: 'qty' })])
    await saveRows(db, { actorId: 'u-owner' }, reviewItems(['c1', 'c2'], 'reviewed', 'u-owner', NOW))
    expect((await db.sync_conflicts.toArray()).map((c) => c.status)).toEqual(['reviewed', 'reviewed'])
    await saveRows(db, { actorId: 'u-owner' }, reviewItems(['c1', 'c2'], 'open', 'u-owner', NOW))
    expect(await db.sync_conflicts.get('c1')).toMatchObject({ status: 'open', reviewed_by: null, reviewed_at: null })
    const sent = new FakeRemote()
    sent.seed({ name: 'sync_conflicts', pk: ['id'] }, [{ ...conflict({ id: 'c1' }) }, { ...conflict({ id: 'c2' }) }])
    expect(await pushOutbox(db, sent)).toEqual({ sent: 4, failed: 0 })
    expect(sent.calls[0]).toMatchObject({ op: 'update', row: { id: 'c1', status: 'reviewed', reviewed_by: 'u-owner' } })
  })
})

describe('"ส่งไม่ผ่าน" cards', () => {
  const base = { actor_id: 'u1', created_at: '', tries: 0, next_try_at: 0, op: 'upsert' as const, status: 'failed' as const }

  it('one card per cause, held entries under it, payments cannot be discarded', () => {
    const groups = groupFailed([
      { ...base, seq: 1, table: 'orders', key: 'o1', row: { id: 'o1' }, last_error: '42501: nope' },
      { ...base, seq: 2, table: 'order_lines', key: 'l1', row: { id: 'l1', order_id: 'o1' }, blocked_by: 1 },
      { ...base, seq: 3, table: 'payments', key: 'p1', row: { id: 'p1', order_id: 'o1' }, blocked_by: 1 },
      { ...base, seq: 4, table: 'orders', key: 'o9', row: { id: 'o9' } },
      // Its cause is no longer failed: it counts as a cause itself
      { ...base, seq: 5, table: 'order_lines', key: 'l9', row: { id: 'l9' }, blocked_by: 99 },
    ])
    expect(groups.map((g) => [g.root.seq, g.held.map((h) => h.seq), g.canDiscard])).toEqual([
      [1, [2, 3], false],
      [4, [], true],
      [5, [], true],
    ])
  })

  it('titles and icons have no emoji; held entries count the ones the current user made', () => {
    const L = lookup()
    const discount = { ...base, seq: 1, table: 'orders', key: 'o1', row: { id: 'o1', changed_cols: ['discount_total'] } }
    const pay = { ...base, seq: 2, table: 'payments', key: 'p1', row: { id: 'p1', order_id: 'o2', amount: 185 } }
    const note = { ...base, seq: 3, table: 'audit_log', key: 'a1', row: { id: 'a1' }, actor_id: 'u-owner', blocked_by: 1 }
    expect([entryTitle(discount, L), entryIcon(discount)]).toEqual(['แก้ส่วนลด · บิล A-261129-0042', 'tag'])
    expect([entryTitle(pay, L), entryIcon(pay)]).toEqual(['การรับชำระ · บิล B-261129-0017 · 185 บาท', 'cash'])
    expect([entryTitle(note, L), entryIcon(note)]).toEqual(['บันทึกการแก้ไข', 'list'])
    const [group] = groupFailed([discount, note])
    expect(group && mineCount(group, 'u-owner')).toBe(1)
    expect(group && mineCount(group, 'u-x')).toBe(0)
  })

  it('a failed save says so in Thai, with the system text kept apart', () => {
    expect(saveError(new Error('QuotaExceededError'))).toEqual({
      text: 'บันทึกไม่สำเร็จ ลองอีกครั้ง',
      tech: 'ข้อความจากระบบ: QuotaExceededError',
    })
  })

  it('says why in plain Thai and keeps the server text for unknown causes', () => {
    expect(refusedReason('bill A-1 is already paid')).toEqual({ text: 'บิลนี้ถูกปิดไปแล้วจากอีกเครื่อง', tech: null })
    expect(refusedReason('42501: only owner/cashier can change a discount')).toEqual({ text: 'ผู้ใช้นี้ไม่มีสิทธิ์ทำรายการนี้', tech: null })
    expect(refusedReason('P0001: order is not open')).toEqual({ text: 'เซิร์ฟเวอร์ไม่รับ', tech: 'ข้อความจากระบบ: P0001: order is not open' })
  })

  it('a locked bill (0006) says the bill is closed, not that the user lacks the right', () => {
    const msg = (s: string) => `55000: bill_locked: bill A-260101-0005 is ${s} and cannot be changed (customer_name)`
    expect(refusedReason(msg('paid'))).toEqual({ text: 'บิลนี้ชำระเงินแล้ว แก้ไม่ได้', tech: null })
    expect(refusedReason(msg('cancelled'))).toEqual({ text: 'บิลนี้ยกเลิกแล้ว แก้ไม่ได้', tech: null })
    expect(refusedReason(msg('voided'))).toEqual({ text: 'บิลนี้ Void แล้ว แก้ไม่ได้', tech: null })
    expect(refusedReason('55000: bill_locked: bill A-1 is voided and cannot take a payment').text).toBe('บิลนี้ Void แล้ว แก้ไม่ได้')
    // BILL_LIFECYCLE codes (0006, 0007)
    expect(refusedReason('55000: void_needs_paid: bill A-1 is open, only a paid bill can be voided').text).toBe('บิลนี้ยังไม่ได้ชำระ Void ไม่ได้')
    expect(refusedReason('55000: line_locked: line on bill A-1 is sent and only its status can move forward (note)').text).toBe('รายการนี้ส่งครัวแล้ว แก้ไม่ได้')
    expect(refusedReason('55000: cancel_has_payment: bill A-1 has taken a payment').text).toBe('บิลนี้รับเงินแล้ว ยกเลิกไม่ได้')
    expect(refusedReason('55000: bill_must_start_open: a new bill starts open, not paid').text).toBe('บิลใหม่ต้องเริ่มเป็นบิลเปิดก่อน')
    expect(refusedReason('42501: only owner/cashier can void a bill').text).toBe('ผู้ใช้นี้ไม่มีสิทธิ์ทำรายการนี้')
  })

  it('names a menu item and a size instead of showing its id (Reviewer r2 C)', () => {
    const L = lookup()
    const menu = conflict({ table_name: 'order_lines', row_id: 'l3', column_name: 'menu_item_id' })
    const size = conflict({ table_name: 'order_lines', row_id: 'l3', column_name: 'variant_id' })
    expect(formatValue(menu, 'm2', L)).toBe('ลาเต้เย็น')
    expect(formatValue(size, 'v1', L)).toBe('แก้วใหญ่')
    expect(formatValue(menu, 'gone', L)).toBe('(ไม่พบเมนู)')
    expect(formatValue(size, null, L)).toBe('(ไม่มี)')
  })

  it('titles a refund as money given back', () => {
    const refund = { table: 'payments', key: 'r1', op: 'insert', row: { id: 'r1', order_id: 'o2', amount: -185, kind: 'refund' }, actor_id: 'u-owner', created_at: '', tries: 0, status: 'failed', next_try_at: 0 } as const
    expect(entryTitle({ ...refund, row: { ...refund.row } }, lookup())).toBe('การคืนเงิน · บิล B-261129-0017 · 185 บาท')
  })

  it('"ยกเลิกรายการนี้" drops the change and the held ones, logs it, and pulls the table again', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = (c) => (c.table === 'orders' ? { ok: false, kind: 'rejected', message: '42501: nope' } : undefined)
    await saveRow(db, { actorId: 'u1' }, 'orders', { id: 'o1', bill_no: 'A-1', discount_total: 10 })
    await saveRow(db, { actorId: 'u1' }, 'order_lines', { id: 'l1', order_id: 'o1', qty: 1 })
    await db.sync_state.put({ table: 'orders', cursor: '2026-11-29T00:00:00Z' })
    await pushOutbox(db, remote)

    // l1 was pulled from the server before: it stays until the pull overwrites it
    await db.table('order_lines').update('l1', { synced_at: '2026-11-29T00:00:00Z' })
    expect(await discardFailedGroup(db, { actorId: 'u-owner', storeId: 's1' }, 1, NOW)).toBe(2)
    expect(await db.table('orders').get('o1')).toBeUndefined()
    expect(await db.table('order_lines').get('l1')).toBeTruthy()
    expect(await db.sync_state.get('orders')).toEqual({ table: 'orders', cursor: null })
    const left = await db.outbox.toArray()
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ table: 'audit_log', status: 'pending' })
    expect(left[0]?.row).toMatchObject({
      action: 'discard_refused_change',
      reason: DISCARD_REASON,
      actor_id: 'u-owner',
      ref_table: 'orders',
      ref_id: 'o1',
    })
    expect((left[0]?.row.detail as { entries: unknown[] }).entries).toHaveLength(2)
  })

  it('never discards a group with a payment', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = (c) => (c.table === 'orders' ? { ok: false, kind: 'rejected', message: 'nope' } : undefined)
    await saveRow(db, { actorId: 'u1' }, 'orders', { id: 'o1' })
    await saveRow(db, { actorId: 'u1' }, 'payments', { id: 'p1', order_id: 'o1', amount: 90 })
    await pushOutbox(db, remote)
    await expect(discardFailedGroup(db, { actorId: 'u-owner', storeId: 's1' }, 1, NOW)).rejects.toThrow(/payments/)
    expect(await db.outbox.count()).toBe(2)
    expect(await db.table('payments').get('p1')).toBeTruthy()
  })

  it('formats baht without .00 for whole amounts', () => {
    expect([bahtText(50), bahtText('1234.5'), bahtText(0)]).toEqual(['50 บาท', '1,234.50 บาท', '0 บาท'])
  })

  it('"ยกเลิกรายการนี้" rewinds the cursor to synced_at when known, and never moves an earlier cursor forward', async () => {
    const db = freshDb()
    const remote = new FakeRemote()
    remote.beforeWrite = () => ({ ok: false, kind: 'rejected', message: '42501: nope' })
    await saveRow(db, { actorId: 'u1' }, 'orders', { id: 'o1', bill_no: 'A-1', synced_at: '2026-11-29T00:05:00Z' })
    await saveRow(db, { actorId: 'u1' }, 'orders', { id: 'o2', bill_no: 'A-2', synced_at: '2026-11-29T00:10:00Z' })
    await db.sync_state.put({ table: 'orders', cursor: '2026-11-29T01:00:00Z' })
    await pushOutbox(db, remote)

    await discardFailedGroup(db, { actorId: 'u-owner', storeId: 's1' }, 1, NOW)
    expect(await db.sync_state.get('orders')).toEqual({ table: 'orders', cursor: '2026-11-29T00:05:00Z' })

    // Rewinding a second entry with a newer synced_at must not push the cursor forward past 00:05
    await discardFailedGroup(db, { actorId: 'u-owner', storeId: 's1' }, 2, NOW)
    expect(await db.sync_state.get('orders')).toEqual({ table: 'orders', cursor: '2026-11-29T00:05:00Z' })
  })
})

describe('loadLookup (Reviewer item 9)', () => {
  it('loads only referenced orders and lines instead of scanning entire tables', async () => {
    const db = freshDb()
    await db.table('orders').bulkPut([
      ...Array.from({ length: 50 }, (_, i) => ({ id: `other-o-${i}`, bill_no: `X-${i}`, table_id: 'other-t' })),
      { id: 'o1', bill_no: 'A-1', channel: 'dine_in', table_id: 't1', status: 'open', discount_total: 0 },
    ])
    await db.table('order_lines').bulkPut([
      ...Array.from({ length: 50 }, (_, i) => ({ id: `other-l-${i}`, order_id: `other-o-${i}`, menu_item_id: 'other-m', qty: 1 })),
      { id: 'l1', order_id: 'o1', menu_item_id: 'm1', variant_id: 'v1', qty: 1, unit_price: 50, status: 'new' },
      { id: 'l2', order_id: 'o1', menu_item_id: 'm2', qty: 2, unit_price: 40, status: 'sent' },
      { id: 'l9', order_id: 'o9', menu_item_id: 'm1', qty: 1, unit_price: 50, status: 'new' },
    ])
    await db.table('menu_items').bulkPut([
      { id: 'm1', name: 'ชาไทย' },
      { id: 'm2', name: 'โกโก้' },
      { id: 'other-m', name: 'ไม่เกี่ยว' },
    ])
    await db.table('item_variants').put({ id: 'v1', name: 'เย็น' })
    await db.table('dining_tables').bulkPut([
      { id: 't1', name: '1' },
      { id: 'other-t', name: '99' },
    ])
    await db.devices.bulkPut([
      { id: 'dev-a', store_id: 's1', code: 'A', name: null, created_at: '', updated_at: '', deleted_at: null },
      { id: 'dev-b', store_id: 's1', code: 'B', name: null, created_at: '', updated_at: '', deleted_at: null },
    ])
    await db.local_users.put({ user_id: 'u1', store_id: 's1', display_name: 'สมศรี', role: 'server', pin_salt: null, pin_hash: null })
    await db.profiles.bulkPut([
      { user_id: 'u1', store_id: 's1', display_name: 'สมศรี (ใหม่)', username: null, first_name: null, last_name: null, role: 'server', active: true, created_at: '', updated_at: '' },
      { user_id: 'u-null', store_id: 's1', display_name: null as unknown as string, username: null, first_name: null, last_name: null, role: 'server', active: true, created_at: '', updated_at: '' },
    ])
    await db.sync_conflicts.put(conflict({ winner_by: 'u1', loser_by: null, winner_device_id: 'dev-a', loser_device_id: null }))
    await db.outbox.bulkAdd([
      {
        table: 'order_line_modifiers',
        key: 'olm1',
        op: 'insert',
        row: { id: 'olm1', order_line_id: 'l9' },
        actor_id: 'u1',
        created_at: '',
        tries: 0,
        status: 'failed',
        next_try_at: 0,
      },
      {
        table: 'devices',
        key: 'dev-b',
        op: 'upsert',
        row: { id: 'dev-b', code: 'B' },
        actor_id: 'u-null',
        created_at: '',
        tries: 0,
        status: 'failed',
        next_try_at: 0,
      },
    ])

    let orderReads = 0
    let lineReads = 0
    db.table('orders').hook('reading', (r) => {
      orderReads++
      return r
    })
    db.table('order_lines').hook('reading', (r) => {
      lineReads++
      return r
    })

    const L = await loadLookup(db)
    expect(orderReads).toBe(1)
    expect(lineReads).toBe(3)
    expect(L.orders.size).toBe(1)
    expect([...L.lines.keys()].sort()).toEqual(['l1', 'l2', 'l9'])
    expect(L.menuItems.size).toBe(2)
    expect(L.tables.size).toBe(1)
    expect(L.devices.get('dev-a')).toBe('A')
    expect(L.devices.get('dev-b')).toBe('B')
    expect(L.names.get('u1')).toBe('สมศรี (ใหม่)')
    expect(L.names.has('u-null')).toBe(false)
    expect([...L.blockedOrders]).toEqual(['o9'])
  })
})
