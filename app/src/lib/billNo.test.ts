import { describe, expect, it } from 'vitest'
import { freshDb } from '../test/fakeRemote'
import { dateStampYYMMDD, formatBillNo, nextBillNo } from './billNo'

describe('billNo', () => {
  it('formats {deviceCode}-{YYMMDD}-{4-digit seq}', () => {
    const d = new Date(2026, 11, 2, 10, 30, 0)
    expect(dateStampYYMMDD(d)).toBe('261202')
    expect(formatBillNo('A', 1, d)).toBe('A-261202-0001')
    expect(formatBillNo('B', 42, d)).toBe('B-261202-0042')
    expect(() => formatBillNo('', 1, d)).toThrow()
    expect(() => formatBillNo('A', 0, d)).toThrow()
  })

  it('increments per-device counter in Dexie meta and resets on a new day', async () => {
    const db = freshDb()
    const day1 = new Date(2026, 11, 2, 9, 0, 0)
    const day2 = new Date(2026, 11, 3, 9, 0, 0)

    expect(await nextBillNo(db, 'A', day1)).toBe('A-261202-0001')
    expect(await nextBillNo(db, 'A', day1)).toBe('A-261202-0002')
    expect(await nextBillNo(db, 'B', day1)).toBe('B-261202-0001')

    expect(await nextBillNo(db, 'A', day2)).toBe('A-261203-0001')
    expect(await nextBillNo(db, 'A', day2)).toBe('A-261203-0002')
  })

  it('avoids colliding with existing orders already in Dexie for the same day', async () => {
    const db = freshDb()
    const day = new Date(2026, 11, 2, 12, 0, 0)
    await db.table('orders').put({ id: 'o1', bill_no: 'A-261202-0005', status: 'open' })
    expect(await nextBillNo(db, 'A', day)).toBe('A-261202-0006')
  })
})
