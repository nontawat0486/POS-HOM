// Payment provider boundary (rule 11): PromptPay currently runs Type A (local EMVCo QR +
// manual cashier confirmation); swap implementation here later for an automated gateway.
import { buildPromptPayPayload, type PromptPayKind } from './promptpay'

export interface PromptPayChargeRequest {
  storeName: string
  promptpayId: string
  promptpayKind: PromptPayKind
  amountSatang: number
  billNo: string
}

export interface PromptPayChargeSession {
  provider: 'manual'
  qrPayload: string
  amountSatang: number
}

export interface PaymentConfirmation {
  method: 'cash' | 'promptpay'
  amountSatang: number
  tenderedSatang?: number
  promptpayRef?: string
}

export interface PaymentProvider {
  readonly kind: 'manual' | 'gateway'
  createPromptPayCharge(req: PromptPayChargeRequest): PromptPayChargeSession
  confirmManualPromptPay(amountSatang: number, promptpayRef?: string): PaymentConfirmation
  confirmCash(amountSatang: number, tenderedSatang: number): PaymentConfirmation
}

/** Change in satang (negative = still short). Both arguments must be integer satang. */
export function calcCashChangeSatang(dueSatang: number, tenderedSatang: number): number {
  if (!Number.isInteger(dueSatang) || !Number.isInteger(tenderedSatang)) {
    throw new Error('satang amounts must be integers')
  }
  return tenderedSatang - dueSatang
}

export class ManualPromptPayProvider implements PaymentProvider {
  readonly kind = 'manual' as const

  createPromptPayCharge(req: PromptPayChargeRequest): PromptPayChargeSession {
    if (!Number.isInteger(req.amountSatang) || req.amountSatang <= 0) {
      throw new Error('PromptPay amount must be positive satang')
    }
    const qrPayload = buildPromptPayPayload({
      id: req.promptpayId,
      kind: req.promptpayKind,
      amountSatang: req.amountSatang,
    })
    return {
      provider: 'manual',
      qrPayload,
      amountSatang: req.amountSatang,
    }
  }

  confirmManualPromptPay(amountSatang: number, promptpayRef?: string): PaymentConfirmation {
    if (!Number.isInteger(amountSatang) || amountSatang <= 0) {
      throw new Error('PromptPay amount must be positive satang')
    }
    const ref = promptpayRef?.trim()
    return {
      method: 'promptpay',
      amountSatang,
      ...(ref ? { promptpayRef: ref } : {}),
    }
  }

  confirmCash(amountSatang: number, tenderedSatang: number): PaymentConfirmation {
    if (!Number.isInteger(amountSatang) || amountSatang <= 0) {
      throw new Error('cash payment amount must be positive satang')
    }
    if (!Number.isInteger(tenderedSatang) || tenderedSatang < amountSatang) {
      throw new Error('cash tendered is less than amount due')
    }
    return {
      method: 'cash',
      amountSatang,
      tenderedSatang,
    }
  }
}

export const paymentProvider: PaymentProvider = new ManualPromptPayProvider()
