import { describe, expect, it, vi } from 'vitest'
import {
  createBarcodeScanner,
  findRetailMenuByBarcode,
  findStockItemByBarcode,
  type BarcodeStockItemLike,
  type RetailMenuItemLike,
} from './barcode'

describe('createBarcodeScanner', () => {
  it('emits scanned barcode on fast keystrokes ending with Enter and prevents default', () => {
    const onScan = vi.fn()
    const scanner = createBarcodeScanner({ onScan, maxIntervalMs: 60, minLength: 4 })
    const preventDefault = vi.fn()

    let t = 1000
    for (const ch of '8850123456789') {
      expect(scanner.handleKeyDown({ key: ch, timeStamp: t })).toBe(false)
      t += 15
    }
    expect(scanner.handleKeyDown({ key: 'Enter', timeStamp: t, preventDefault })).toBe(true)
    expect(onScan).toHaveBeenCalledTimes(1)
    expect(onScan).toHaveBeenCalledWith('8850123456789')
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(scanner.getBuffer()).toBe('')
  })

  it('ignores slow human typing and resets stale prefix before fast scan', () => {
    const onScan = vi.fn()
    const scanner = createBarcodeScanner({ onScan, maxIntervalMs: 60, minLength: 4 })

    // Human types slowly (120ms apart) -> never forms a 4-char fast buffer
    expect(scanner.handleKeyDown({ key: 'a', timeStamp: 100 })).toBe(false)
    expect(scanner.handleKeyDown({ key: 'b', timeStamp: 220 })).toBe(false)
    expect(scanner.handleKeyDown({ key: 'c', timeStamp: 340 })).toBe(false)
    expect(scanner.handleKeyDown({ key: 'd', timeStamp: 460 })).toBe(false)
    expect(scanner.handleKeyDown({ key: 'Enter', timeStamp: 500 })).toBe(false)
    expect(onScan).not.toHaveBeenCalled()

    // One slow stray key 'x' followed 200ms later by fast scan '1234' -> emits '1234' without 'x'
    scanner.handleKeyDown({ key: 'x', timeStamp: 1000 })
    scanner.handleKeyDown({ key: '1', timeStamp: 1200 })
    scanner.handleKeyDown({ key: '2', timeStamp: 1220 })
    scanner.handleKeyDown({ key: '3', timeStamp: 1240 })
    scanner.handleKeyDown({ key: '4', timeStamp: 1260 })
    expect(scanner.handleKeyDown({ key: 'Enter', timeStamp: 1280 })).toBe(true)
    expect(onScan).toHaveBeenCalledWith('1234')
  })

  it('enforces minLength, handles Shift keys, and clears on Escape or timeout before Enter', () => {
    const onScan = vi.fn()
    const scanner = createBarcodeScanner({ onScan, maxIntervalMs: 50, minLength: 4 })

    // Too short (3 chars)
    scanner.handleKeyDown({ key: '1', timeStamp: 100 })
    scanner.handleKeyDown({ key: '2', timeStamp: 110 })
    scanner.handleKeyDown({ key: '3', timeStamp: 120 })
    expect(scanner.handleKeyDown({ key: 'Enter', timeStamp: 130 })).toBe(false)
    expect(onScan).not.toHaveBeenCalled()

    // Shift key in middle does not clear buffer
    scanner.handleKeyDown({ key: 'Shift', timeStamp: 200 })
    scanner.handleKeyDown({ key: 'A', timeStamp: 210 })
    scanner.handleKeyDown({ key: 'B', timeStamp: 220 })
    scanner.handleKeyDown({ key: 'Shift', timeStamp: 230 })
    scanner.handleKeyDown({ key: 'C', timeStamp: 240 })
    scanner.handleKeyDown({ key: '1', timeStamp: 250 })
    expect(scanner.handleKeyDown({ key: 'Enter', timeStamp: 260 })).toBe(true)
    expect(onScan).toHaveBeenLastCalledWith('ABC1')

    // Escape clears buffer
    scanner.handleKeyDown({ key: '9', timeStamp: 300 })
    scanner.handleKeyDown({ key: '8', timeStamp: 310 })
    scanner.handleKeyDown({ key: 'Escape', timeStamp: 320 })
    expect(scanner.getBuffer()).toBe('')

    // Enter arriving too late after buffer drops it
    scanner.handleKeyDown({ key: '1', timeStamp: 400 })
    scanner.handleKeyDown({ key: '2', timeStamp: 410 })
    scanner.handleKeyDown({ key: '3', timeStamp: 420 })
    scanner.handleKeyDown({ key: '4', timeStamp: 430 })
    expect(scanner.handleKeyDown({ key: 'Enter', timeStamp: 550 })).toBe(false)
    expect(onScan).toHaveBeenCalledTimes(1)
  })

  it('ignores editable targets by default unless allowInEditable is true', () => {
    const onScan = vi.fn()
    const blocked = createBarcodeScanner({ onScan })
    const inputTarget = { tagName: 'INPUT' }

    let t = 100
    for (const ch of '88509999') {
      blocked.handleKeyDown({ key: ch, timeStamp: t, target: inputTarget })
      t += 10
    }
    expect(blocked.handleKeyDown({ key: 'Enter', timeStamp: t, target: inputTarget })).toBe(false)
    expect(onScan).not.toHaveBeenCalled()

    // contentEditable also ignored
    blocked.handleKeyDown({ key: '1', timeStamp: 500, target: { isContentEditable: true } })
    expect(blocked.getBuffer()).toBe('')

    // allowInEditable: true captures inside INPUT
    const allowed = createBarcodeScanner({ onScan, allowInEditable: true })
    t = 100
    for (const ch of '88509999') {
      allowed.handleKeyDown({ key: ch, timeStamp: t, target: inputTarget })
      t += 10
    }
    expect(allowed.handleKeyDown({ key: 'Enter', timeStamp: t, target: inputTarget })).toBe(true)
    expect(onScan).toHaveBeenCalledWith('88509999')
  })
})

describe('findRetailMenuByBarcode', () => {
  const stockItems: BarcodeStockItemLike[] = [
    { id: 's-cake', barcode: '  8850001112223  ', active: true, deleted_at: null },
    { id: 's-bean', barcode: '8850000000001', active: true, deleted_at: null },
    { id: 's-inactive', barcode: '8850009999999', active: false, deleted_at: null },
    { id: 's-deleted', barcode: '8850008888888', active: true, deleted_at: '2026-12-01T00:00:00Z' },
    { id: 's-offmenu', barcode: '8850007777777', active: true, deleted_at: null },
  ]
  const menuItems: RetailMenuItemLike[] = [
    { id: 'm-cake', kind: 'retail', retail_stock_item_id: 's-cake', active: true, deleted_at: null },
    // 'made' menu item referencing s-bean (must never match retail lookup)
    { id: 'm-latte', kind: 'made', retail_stock_item_id: 's-bean', active: true, deleted_at: null },
    { id: 'm-inactive', kind: 'retail', retail_stock_item_id: 's-offmenu', active: false, deleted_at: null },
    { id: 'm-deleted', kind: 'retail', retail_stock_item_id: 's-offmenu', active: true, deleted_at: '2026-12-01T00:00:00Z' },
  ]

  it('matches trimmed barcode to active retail menu item only', () => {
    expect(findRetailMenuByBarcode('8850001112223', stockItems, menuItems)?.id).toBe('m-cake')
    expect(findRetailMenuByBarcode(' 8850001112223 ', stockItems, menuItems)?.id).toBe('m-cake')
    expect(findStockItemByBarcode('8850001112223', stockItems)?.id).toBe('s-cake')

    // Excludes non-retail, inactive, deleted, empty, or unknown codes
    expect(findRetailMenuByBarcode('8850000000001', stockItems, menuItems)).toBeNull()
    expect(findRetailMenuByBarcode('8850009999999', stockItems, menuItems)).toBeNull()
    expect(findRetailMenuByBarcode('8850008888888', stockItems, menuItems)).toBeNull()
    expect(findRetailMenuByBarcode('8850007777777', stockItems, menuItems)).toBeNull()
    expect(findRetailMenuByBarcode('   ', stockItems, menuItems)).toBeNull()
    expect(findRetailMenuByBarcode('000000', stockItems, menuItems)).toBeNull()
  })
})
