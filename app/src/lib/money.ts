// Money is integer satang everywhere in code. Baht (2 decimals) only at the DB edge and on screen.

export function toSatang(baht: number | string): number {
  const n = typeof baht === 'string' ? Number(baht) : baht
  if (!Number.isFinite(n)) throw new Error(`not a money amount: ${String(baht)}`)
  return Math.round(n * 100)
}

/** For writing a numeric(10,2) column. */
export function toBaht(satang: number): number {
  assertSatang(satang)
  return satang / 100
}

/** "1,234.50" */
export function formatBaht(satang: number): string {
  assertSatang(satang)
  const abs = Math.abs(satang)
  const whole = Math.trunc(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const frac = (abs % 100).toString().padStart(2, '0')
  return `${satang < 0 ? '-' : ''}${whole}.${frac}`
}

function assertSatang(satang: number): void {
  if (!Number.isInteger(satang)) throw new Error(`satang must be an integer: ${satang}`)
}
