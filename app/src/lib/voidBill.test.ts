import { describe, expect, it } from 'vitest'
import { pushOutbox } from '../db/outbox'
import { pullTable } from '../db/pull'
import { queueCommand, saveRow, voidPaidBill } from '../db/repo'
import type { Row } from '../db/schema'
import { tableByName } from '../db/tables'
import { FakeRemote, freshDb } from '../test/fakeRemote'
import { expectedCashSatang, netPaidSatang } from './payments'
import { buildVoidCommand } from './voidBill'

const order: Row = { id: 'o1', store_id: 's1', bill_no: 'A-261129-0042', status: 'paid', total: 100, updated_at: '2026-11-29T08:00:00.000Z' }
const payments: Row[] = [
  { id: 'p1', store_id: 's1', order_id: 'o1', method: 'cash', amount: 60.1, kind: 'payment' },
  { id: 'p2', store_id: 's1', order_id: 'o1', method: 'promptpay', amount: '39.90' },
]
const base = { order, payments, reason: ' ลูกค้าขอยกเลิก ', actorId: 'u-cash', deviceId: 'dev-a', now: new Date('2026-11-29T09:00:00Z') }

async function paidBillDb() {
  const db = freshDb()
  await db.table('orders').put(order)
  await db.table('payments').bulkPut([...payments, { id: 'p9', order_id: 'other', method: 'cash', amount: 5 }])
  await db.meta.put({ key: 'device', value: { id: 'dev-a', code: 'A', name: 'A' } })
  return db
}

describe('void_bill command (BILL_LIFECYCLE 5.2-5.4)', () => {
  it('is one command with the refunds the tablet made, PromptPay refunded as PromptPay by default', () => {
    const { cmd, effects } = buildVoidCommand(base)
    expect(cmd).toMatchObject({
      type: 'void_bill', store_id: 's1', order_id: 'o1', actor_id: 'u-cash', device_id: 'dev-a',
      reason: 'ลูกค้าขอยกเลิก', promptpay_refund_method: 'promptpay', created_at: '2026-11-29T09:00:00.000Z',
    })
    const refunds = effects.filter((e) => e.table === 'payments').map((e) => e.row)
    expect(cmd.refunds).toEqual(refunds.map((r) => ({ payment_id: r.refund_of, refund_id: r.id })))
    expect(refunds[0]).toMatchObject({ kind: 'refund', refund_of: 'p1', method: 'cash', amount: -60.1 })
    expect(refunds[1]).toMatchObject({ kind: 'refund', refund_of: 'p2', method: 'promptpay', amount: -39.9 })
    expect(effects[0]).toEqual({ table: 'orders', row: { ...order, status: 'voided' } })
  })

  it('refunds PromptPay as cash when chosen (ก5), cash stays cash', () => {
    const { effects } = buildVoidCommand({ ...base, promptpayRefundMethod: 'cash' })
    expect(effects.filter((e) => e.table === 'payments').map((e) => e.row.method)).toEqual(['cash', 'cash'])
  })

  it('leaves the bill at 0 and takes cash refunds off the drawer while offline (ก3)', () => {
    const refunds = buildVoidCommand(base).effects.filter((e) => e.table === 'payments').map((e) => e.row)
    expect(netPaidSatang([...payments, ...refunds])).toBe(0)
    expect(expectedCashSatang(50000, [...payments, ...refunds])).toBe(50000)
    expect(expectedCashSatang(50000, payments)).toBe(56010)
  })

  it('refuses an open bill, an empty reason and a bill already refunded', () => {
    expect(() => buildVoidCommand({ ...base, order: { ...order, status: 'open' } })).toThrow('only a paid bill')
    expect(() => buildVoidCommand({ ...base, reason: '   ' })).toThrow('needs a reason')
    const refunded = [...payments, { id: 'r', order_id: 'o1', method: 'cash', amount: -60.1, kind: 'refund', refund_of: 'p1' }]
    expect(() => buildVoidCommand({ ...base, payments: refunded })).toThrow('already has a refund')
  })

  it('queues one outbox entry (op command) with the changes on this tablet in one transaction', async () => {
    const db = await paidBillDb()
    await voidPaidBill(db, { actorId: 'u-cash' }, 'o1', 'ลูกค้าขอยกเลิก')
    const out = await db.outbox.toArray()
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ table: 'commands', op: 'command', actor_id: 'u-cash', status: 'pending' })
    expect(out[0]?.parents).toEqual(['orders|o1', 'payments|p1', 'payments|p2'])
    expect(out[0]?.touches).toHaveLength(3)
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('voided')
    expect(await db.table('payments').where('order_id').equals('o1').count()).toBe(4)
    expect(await db.table('voided_bills').count()).toBe(0)
    expect(out.some((e) => e.table === 'stock_movements')).toBe(false)
    await expect(voidPaidBill(db, { actorId: 'u-cash' }, 'o1', 'ซ้ำ')).rejects.toThrow()
  })

  it('is sent with run_command and the actor session; pull leaves the bill alone until then', async () => {
    const db = await paidBillDb()
    await voidPaidBill(db, { actorId: 'u-cash' }, 'o1', 'ลูกค้าขอยกเลิก')
    const remote = new FakeRemote()
    remote.seed(tableByName('orders'), [{ ...order, synced_at: '2026-11-29T08:00:01Z' }])
    await pullTable(db, remote, tableByName('orders'))
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('voided')

    const res = await pushOutbox(db, remote)
    expect(res).toEqual({ sent: 1, failed: 0 })
    expect(remote.calls).toHaveLength(1)
    expect(remote.calls[0]).toMatchObject({ actorId: 'u-cash', table: 'commands', op: 'command', row: { type: 'void_bill', order_id: 'o1' } })
    // Sent: the next pull brings the server's rows
    await db.sync_state.clear()
    await pullTable(db, remote, tableByName('orders'))
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('paid')
  })

  it('Q7: a duplicate void (another tablet voided first) drops this tablet\'s own refunds', async () => {
    const db = await paidBillDb()
    await voidPaidBill(db, { actorId: 'u-cash' }, 'o1', 'ลูกค้าขอยกเลิก')
    const remote = new FakeRemote()
    // The server already has tablet A's void: its refunds RA1/RA2, none of this tablet's ids
    const ra: Row[] = [
      { id: 'ra1', store_id: 's1', order_id: 'o1', method: 'cash', amount: -60.1, kind: 'refund', refund_of: 'p1', synced_at: '2026-11-29T09:00:01Z' },
      { id: 'ra2', store_id: 's1', order_id: 'o1', method: 'promptpay', amount: -39.9, kind: 'refund', refund_of: 'p2', synced_at: '2026-11-29T09:00:01Z' },
    ]
    remote.seed(tableByName('payments'), [...payments.map((p) => ({ ...p, synced_at: '2026-11-29T08:00:01Z' })), ...ra])
    remote.seed(tableByName('orders'), [{ ...order, status: 'voided', synced_at: '2026-11-29T09:00:01Z' }])
    remote.commandResult = () => ({ order_id: 'o1', status: 'voided', duplicate: true, refund_ids: [] })

    expect(await pushOutbox(db, remote)).toEqual({ sent: 1, failed: 0 })
    expect(await db.table('payments').where('order_id').equals('o1').filter((p) => p.kind === 'refund').count()).toBe(0)
    await db.sync_state.clear()
    await pullTable(db, remote, tableByName('payments'))
    await pullTable(db, remote, tableByName('orders'))
    const ofBill = (await db.table('payments').where('order_id').equals('o1').toArray()) as Row[]
    expect(ofBill.map((p) => p.id).sort()).toEqual(['p1', 'p2', 'ra1', 'ra2'])
    expect(netPaidSatang(ofBill)).toBe(0)
    expect(expectedCashSatang(50000, ofBill)).toBe(50000)
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('voided')
  })

  it('a void the server ran keeps the refunds it made with this tablet\'s ids', async () => {
    const db = await paidBillDb()
    await voidPaidBill(db, { actorId: 'u-cash' }, 'o1', 'ลูกค้าขอยกเลิก')
    const remote = new FakeRemote()
    remote.commandResult = (cmd) => ({ duplicate: false, refund_ids: (cmd.refunds as Row[]).map((r) => r.refund_id) })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 1, failed: 0 })
    expect(await db.table('payments').where('order_id').equals('o1').filter((p) => p.kind === 'refund').count()).toBe(2)
  })

  it('refused: shown as failed and its changes come off this tablet (5.4)', async () => {
    const db = await paidBillDb()
    await voidPaidBill(db, { actorId: 'u-cash' }, 'o1', 'ลูกค้าขอยกเลิก')
    const remote = new FakeRemote()
    remote.beforeWrite = () => ({ ok: false, kind: 'rejected', message: '55000: void_needs_paid: bill A-1 is open' })
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 1 })
    const [e] = await db.outbox.toArray()
    expect(e).toMatchObject({ status: 'failed', last_error: '55000: void_needs_paid: bill A-1 is open' })
    expect(e?.undo).toBeUndefined()
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('paid')
    expect(await db.table('payments').where('order_id').equals('o1').count()).toBe(2)
  })

  it('held behind a refused row of its bill: not sent, its changes come off too', async () => {
    const db = await paidBillDb()
    await saveRow(db, { actorId: 'u-cash' }, 'payments', { id: 'p3', store_id: 's1', order_id: 'o1', method: 'cash', amount: 5, kind: 'payment' })
    await voidPaidBill(db, { actorId: 'u-cash' }, 'o1', 'ลูกค้าขอยกเลิก')
    const remote = new FakeRemote()
    remote.beforeWrite = (c) => (c.table === 'payments' ? { ok: false, kind: 'rejected', message: 'bill_locked: bill A-1 is paid' } : undefined)
    expect(await pushOutbox(db, remote)).toEqual({ sent: 0, failed: 2 })
    expect(remote.calls.map((c) => c.table)).toEqual(['payments'])
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('paid')
    expect(await db.table('payments').where('order_id').equals('o1').filter((p) => p.kind === 'refund').count()).toBe(0)
  })

  it('a network failure keeps the command and its changes for the next pass', async () => {
    const db = await paidBillDb()
    await voidPaidBill(db, { actorId: 'u-cash' }, 'o1', 'ลูกค้าขอยกเลิก')
    const remote = new FakeRemote()
    remote.beforeWrite = () => ({ ok: false, kind: 'network', message: 'Failed to fetch' })
    expect((await pushOutbox(db, remote)).stopped?.kind).toBe('network')
    expect((await db.outbox.toArray())[0]).toMatchObject({ status: 'pending', tries: 1 })
    expect(((await db.table('orders').get('o1')) as Row).status).toBe('voided')
  })

  it('commands and voided_bills cannot be written as rows', async () => {
    const db = freshDb()
    await expect(saveRow(db, { actorId: 'u' }, 'voided_bills', { id: 'v', order_id: 'o1' })).rejects.toThrow('server only')
    await expect(saveRow(db, { actorId: 'u' }, 'commands', { id: 'c', order_id: 'o1' })).rejects.toThrow('server only')
    await expect(queueCommand(db, { actorId: 'u' }, { cmd: { id: 'c2', type: 'void_bill', order_id: 'o1' }, effects: [], undo: { put: [], del: [] } })).resolves.toBeUndefined()
  })
})
