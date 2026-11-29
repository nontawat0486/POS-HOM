// Payment totals (0006). payments is append-only: a refund is its own row with a negative amount
// (kind 'refund'), so plain sums already net refunds out.
import type { Row } from '../db/schema'
import { toSatang } from './money'

/** Money kept from a bill, in satang: payments minus refunds (0 for a voided bill) */
export function netPaidSatang(payments: Row[]): number {
  return payments.reduce((sum, p) => sum + toSatang(p.amount as number | string), 0)
}

/**
 * Cash that should be in the drawer at shift close, in satang: opening cash plus every cash row
 * of the shift. A cash refund is negative, so it comes off the shift it is made in.
 */
export function expectedCashSatang(openingCashSatang: number, shiftPayments: Row[]): number {
  return shiftPayments
    .filter((p) => p.method === 'cash')
    .reduce((sum, p) => sum + toSatang(p.amount as number | string), openingCashSatang)
}

/** A row taken from the customer (rows written before 0006 have no kind) */
export function isPayment(p: Row): boolean {
  return (p.kind ?? 'payment') === 'payment'
}
