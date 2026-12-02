// Void of a paid bill: the void_bill command (0007, docs/BILL_LIFECYCLE.md 5.2-5.4). A paid bill
// cannot be edited; the only way back is a void. The server does every step in one transaction
// (audit_log, status, a refund of every payment it has, the copy in voided_bills) and never
// returns stock (the food was made, CLAUDE.md rule 5).
import type { CommandUndo, Row } from '../db/schema'
import { toBaht, toSatang } from './money'
import { isPayment } from './payments'
import { uuidv7 } from './uuid'

export interface VoidInput {
  order: Row
  /** Every payments row of the bill on this tablet */
  payments: Row[]
  reason: string
  actorId: string
  deviceId: string | null
  /** How PromptPay payments go back (ก5); cash is always refunded as cash */
  promptpayRefundMethod?: 'promptpay' | 'cash'
  now?: Date
}

/** A command and what it changes on this tablet until the server's rows arrive (5.3) */
export interface QueuedCommand {
  cmd: Row
  /** Rows written on this tablet only (no outbox entry of their own) */
  effects: { table: string; row: Row }[]
  undo: CommandUndo
  /** Additional outbox parent refs ("table|key") this command depends on */
  parents?: string[]
}

export function buildVoidCommand(input: VoidInput): QueuedCommand {
  const { order, actorId } = input
  const reason = input.reason.trim()
  if (order.status !== 'paid') throw new Error('only a paid bill can be voided')
  if (!reason) throw new Error('a void needs a reason')
  const ofBill = input.payments.filter((p) => p.order_id === order.id)
  if (ofBill.some((p) => !isPayment(p))) throw new Error('this bill already has a refund')

  const at = (input.now ?? new Date()).toISOString()
  const pp = input.promptpayRefundMethod ?? 'promptpay'
  const refunds: Row[] = ofBill.map((p) => ({
    id: uuidv7(),
    store_id: order.store_id,
    order_id: order.id,
    method: p.method === 'promptpay' ? pp : p.method,
    amount: toBaht(-toSatang(p.amount as number | string)),
    kind: 'refund',
    refund_of: p.id,
    confirmed_by: actorId,
    created_at: at,
  }))

  const cmd: Row = {
    id: uuidv7(),
    type: 'void_bill',
    store_id: order.store_id,
    device_id: input.deviceId,
    actor_id: actorId,
    created_at: at,
    order_id: order.id,
    reason,
    promptpay_refund_method: pp,
    refunds: refunds.map((r) => ({ payment_id: r.refund_of, refund_id: r.id })),
  }

  return {
    cmd,
    effects: [
      // "Void แล้ว (รอส่ง)": no more edits on this tablet
      { table: 'orders', row: { ...order, status: 'voided' } },
      // So the shift's expected cash is right while offline
      ...refunds.map((row) => ({ table: 'payments', row })),
    ],
    undo: {
      put: [{ table: 'orders', row: order }],
      del: refunds.map((r) => ({ table: 'payments', key: String(r.id) })),
    },
  }
}
