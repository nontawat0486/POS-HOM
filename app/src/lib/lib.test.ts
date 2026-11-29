import { describe, expect, it } from 'vitest'
import { formatBaht, toBaht, toSatang } from './money'
import { checkPin, hashPin, isValidPin } from './pinHash'
import { uuidv7 } from './uuid'

describe('uuidv7', () => {
  it('has the v7 layout', () => {
    const id = uuidv7()
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('starts with the timestamp', () => {
    const now = Date.now() + 60_000 // ahead of any id made so far, so the clock field is exactly this
    const id = uuidv7(now)
    expect(parseInt(id.replace(/-/g, '').slice(0, 12), 16)).toBe(now)
  })

  it('is unique and sorts in creation order, even within one millisecond', () => {
    const now = Date.now() + 120_000
    const ids = Array.from({ length: 5000 }, () => uuidv7(now))
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort()).toEqual(ids)
  })

  it('never goes backwards when the clock does', () => {
    const a = uuidv7(Date.now() + 180_000)
    const b = uuidv7(Date.now() - 180_000)
    expect(b > a).toBe(true)
  })
})

describe('money', () => {
  it('converts baht to satang without float drift', () => {
    expect(toSatang(55)).toBe(5500)
    expect(toSatang('120.50')).toBe(12050)
    expect(toSatang(1.15)).toBe(115)
    expect(toSatang(0.1) + toSatang(0.2)).toBe(30)
    expect(toSatang(-10.25)).toBe(-1025)
  })

  it('converts back for the database', () => {
    expect(toBaht(12050)).toBe(120.5)
    expect(() => toBaht(1.5)).toThrow()
  })

  it('formats for display', () => {
    expect(formatBaht(0)).toBe('0.00')
    expect(formatBaht(5)).toBe('0.05')
    expect(formatBaht(123456789)).toBe('1,234,567.89')
    expect(formatBaht(-150050)).toBe('-1,500.50')
  })

  it('rejects junk', () => {
    expect(() => toSatang('abc')).toThrow()
  })
})

describe('pinHash', () => {
  it('accepts only 4 to 6 digits', () => {
    expect(['1234', '12345', '123456'].every(isValidPin)).toBe(true)
    expect(['123', '1234567', '12a4', '', ' 1234'].some(isValidPin)).toBe(false)
  })

  it('verifies the right PIN and rejects a wrong one', async () => {
    const { salt, hash } = await hashPin('4821')
    expect(await checkPin('4821', salt, hash)).toBe(true)
    expect(await checkPin('4822', salt, hash)).toBe(false)
  })

  it('salts each hash', async () => {
    const a = await hashPin('4821')
    const b = await hashPin('4821')
    expect(a.hash).not.toBe(b.hash)
    expect(a.hash).not.toContain('4821')
  })
})
