// Pure keyboard-wedge barcode scanner & retail item matching helpers (Step 6).

export interface BarcodeTargetLike {
  tagName?: string
  isContentEditable?: boolean
  contentEditable?: string
}

export interface BarcodeKeyEvent {
  key: string
  timeStamp?: number
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  target?: BarcodeTargetLike | EventTarget | null
  preventDefault?: () => void
}

export interface BarcodeScannerOptions {
  onScan: (barcode: string) => void
  /** Max gap in ms between scanner keystrokes (default 60ms). */
  maxIntervalMs?: number
  /** Minimum scanned characters before Enter emits a scan (default 4). */
  minLength?: number
  /** Allow capturing scans while focus is inside an editable input/textarea/select/contentEditable (default false). */
  allowInEditable?: boolean
  /** Clock fallback when `event.timeStamp` is absent. */
  now?: () => number
}

export interface BarcodeScanner {
  handleKeyDown: (event: BarcodeKeyEvent) => boolean
  reset: () => void
  getBuffer: () => string
}

export interface BarcodeStockItemLike {
  id: string
  barcode?: string | null
  active?: boolean
  deleted_at?: string | null
}

export interface RetailMenuItemLike {
  id: string
  kind: 'made' | 'retail' | string
  retail_stock_item_id: string | null
  active?: boolean
  deleted_at?: string | null
}

const IGNORED_MODIFIER_KEYS = new Set(['Shift', 'CapsLock', 'NumLock', 'ScrollLock'])

export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: unknown; isContentEditable?: unknown; contentEditable?: unknown }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable === true) return true
  return el.contentEditable === 'true'
}

/**
 * Keyboard-wedge barcode buffer: captures rapid printable keystrokes terminated by Enter,
 * ignoring normal slow human typing and editable fields (unless `allowInEditable` is true).
 */
export function createBarcodeScanner(options: BarcodeScannerOptions): BarcodeScanner {
  const maxIntervalMs = options.maxIntervalMs ?? 60
  const minLength = options.minLength ?? 4
  const allowInEditable = options.allowInEditable ?? false
  const clock = options.now ?? (() => Date.now())

  let buffer = ''
  let lastKeyAt: number | null = null

  function reset(): void {
    buffer = ''
    lastKeyAt = null
  }

  function handleKeyDown(event: BarcodeKeyEvent): boolean {
    if (event.ctrlKey || event.altKey || event.metaKey) {
      reset()
      return false
    }
    if (!allowInEditable && isEditableTarget(event.target)) {
      reset()
      return false
    }
    if (IGNORED_MODIFIER_KEYS.has(event.key)) {
      return false
    }

    const ts =
      typeof event.timeStamp === 'number' && Number.isFinite(event.timeStamp) ? event.timeStamp : clock()

    if (event.key === 'Enter') {
      const withinInterval = lastKeyAt !== null && ts - lastKeyAt <= maxIntervalMs
      const code = buffer.trim()
      reset()
      if (withinInterval && code.length >= minLength) {
        event.preventDefault?.()
        options.onScan(code)
        return true
      }
      return false
    }

    if (event.key.length === 1) {
      if (lastKeyAt !== null && ts - lastKeyAt > maxIntervalMs) {
        // Previous key was slow/stale; treat this key as the start of a potential scan
        buffer = event.key
      } else {
        buffer += event.key
      }
      lastKeyAt = ts
      return false
    }

    reset()
    return false
  }

  return {
    handleKeyDown,
    reset,
    getBuffer: () => buffer,
  }
}

/** Finds an active, non-deleted stock item matching `barcode` (trimmed). */
export function findStockItemByBarcode<S extends BarcodeStockItemLike>(
  barcode: string,
  stockItems: readonly S[],
): S | null {
  const code = barcode.trim()
  if (!code) return null
  return (
    stockItems.find(
      (s) => !s.deleted_at && s.active !== false && typeof s.barcode === 'string' && s.barcode.trim() === code,
    ) ?? null
  )
}

/**
 * Matches an active retail menu item (`kind === 'retail'` and `retail_stock_item_id === stockItem.id`)
 * via an active stock item whose trimmed `barcode` equals the scanned code.
 */
export function findRetailMenuByBarcode<M extends RetailMenuItemLike>(
  barcode: string,
  stockItems: readonly BarcodeStockItemLike[],
  menuItems: readonly M[],
): M | null {
  const code = barcode.trim()
  if (!code) return null

  const matchingStockIds = new Set<string>()
  for (const s of stockItems) {
    if (!s.deleted_at && s.active !== false && typeof s.barcode === 'string' && s.barcode.trim() === code) {
      matchingStockIds.add(s.id)
    }
  }
  if (matchingStockIds.size === 0) return null

  return (
    menuItems.find(
      (m) =>
        !m.deleted_at &&
        m.active !== false &&
        m.kind === 'retail' &&
        m.retail_stock_item_id !== null &&
        matchingStockIds.has(m.retail_stock_item_id),
    ) ?? null
  )
}
