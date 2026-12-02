import { describe, expect, it } from 'vitest'
import { buildPromptPayPayload, crc16CcittFalse, encodeQrMatrix, formatPromptPayTarget, renderQrSvg } from './promptpay'

describe('promptpay EMVCo payload & CRC-16/CCITT-FALSE', () => {
  it('computes standard CRC-16/CCITT-FALSE check vector', () => {
    expect(crc16CcittFalse('123456789')).toBe('29B1')
  })

  it('normalizes phone, national_id, and ewallet targets', () => {
    expect(formatPromptPayTarget('081-234-5678', 'phone')).toEqual({ subTag: '01', value: '0066812345678' })
    expect(formatPromptPayTarget('66812345678', 'phone')).toEqual({ subTag: '01', value: '0066812345678' })
    expect(formatPromptPayTarget('1-2345-67890-12-3', 'national_id')).toEqual({ subTag: '02', value: '1234567890123' })
    expect(formatPromptPayTarget('123456789012345', 'ewallet')).toEqual({ subTag: '03', value: '123456789012345' })
    expect(() => formatPromptPayTarget('12345', 'phone')).toThrow()
    expect(() => formatPromptPayTarget('12345', 'national_id')).toThrow()
    expect(() => formatPromptPayTarget('12345', 'ewallet')).toThrow()
  })

  it('builds valid EMVCo TLV payloads with verified CRC for phone, national_id, and ewallet', () => {
    const phoneStatic = buildPromptPayPayload({ id: '0812345678', kind: 'phone' })
    expect(phoneStatic.startsWith('00020101021129370016A0000006770101110113006681234567853037645802TH6304')).toBe(true)
    expect(phoneStatic.slice(-4)).toBe(crc16CcittFalse(phoneStatic.slice(0, -4)))

    const phoneAmt = buildPromptPayPayload({ id: '0812345678', kind: 'phone', amountSatang: 24550 })
    expect(phoneAmt).toBe(
      '00020101021229370016A0000006770101110113006681234567853037645406245.505802TH6304' +
        crc16CcittFalse('00020101021229370016A0000006770101110113006681234567853037645406245.505802TH6304'),
    )
    expect(phoneAmt).not.toContain(',')

    const largeAmt = buildPromptPayPayload({ id: '1234567890123', kind: 'national_id', amountSatang: 123450 })
    expect(largeAmt).toContain('02131234567890123')
    expect(largeAmt).toContain('54071234.50')
    expect(largeAmt.slice(-4)).toBe(crc16CcittFalse(largeAmt.slice(0, -4)))

    const ewallet = buildPromptPayPayload({ id: '123456789012345', kind: 'ewallet', amountSatang: 5000 })
    expect(ewallet).toContain('29390016A0000006770101110315123456789012345')
    expect(ewallet).toContain('540550.00')
    expect(ewallet.slice(-4)).toBe(crc16CcittFalse(ewallet.slice(0, -4)))
  })

  it('encodes scannable QR matrix and SVG with finder patterns and quiet zone', () => {
    const payload = buildPromptPayPayload({ id: '0812345678', kind: 'phone', amountSatang: 24500 })
    const matrix = encodeQrMatrix(payload)
    const size = matrix.length
    expect((size - 21) % 4).toBe(0)
    expect(size).toBeGreaterThanOrEqual(33)
    // Top-left 7x7 finder outer border & center
    expect(matrix[0]?.[0]).toBe(true)
    expect(matrix[0]?.[6]).toBe(true)
    expect(matrix[6]?.[0]).toBe(true)
    expect(matrix[1]?.[1]).toBe(false)
    expect(matrix[3]?.[3]).toBe(true)
    // Mandatory dark module at (size - 8, 8)
    expect(matrix[size - 8]?.[8]).toBe(true)

    const svg = renderQrSvg(payload, { size: 220 })
    expect(svg).toContain('<svg ')
    expect(svg).toContain(`viewBox="0 0 ${size + 8} ${size + 8}"`)
    expect(svg).toContain('<path ')
  })
})
