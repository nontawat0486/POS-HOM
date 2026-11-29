// UUIDv7 (RFC 9562): 48-bit unix ms, then a 12-bit counter so ids made in the same
// millisecond on one device still sort in creation order.
let lastMs = 0
let counter = 0

export function uuidv7(now: number = Date.now()): string {
  const rnd = crypto.getRandomValues(new Uint8Array(10))
  if (now > lastMs) {
    lastMs = now
    // Start in the lower half so there is room to count up within the millisecond
    counter = (((rnd[0] ?? 0) << 8) | (rnd[1] ?? 0)) & 0x7ff
  } else if (++counter > 0xfff) {
    lastMs += 1
    counter = 0
  }

  const b = new Uint8Array(16)
  let ms = lastMs
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256
    ms = Math.floor(ms / 256)
  }
  b[6] = 0x70 | (counter >> 8)
  b[7] = counter & 0xff
  b[8] = 0x80 | ((rnd[2] ?? 0) & 0x3f)
  for (let i = 9; i < 16; i++) b[i] = rnd[i - 6] ?? 0

  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
