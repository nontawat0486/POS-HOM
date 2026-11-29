// Offline PIN cache. The server keeps the real hash (bcrypt); this copy only lets a tablet
// unlock a user's session without network. A 4-6 digit PIN cannot resist offline guessing by
// someone who extracts IndexedDB, so the tablet itself must be kept physically safe.

const ITERATIONS = 100_000

export function isValidPin(pin: string): boolean {
  return /^[0-9]{4,6}$/.test(pin)
}

export async function hashPin(pin: string, saltHex?: string): Promise<{ salt: string; hash: string }> {
  const salt = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: ITERATIONS },
    key,
    256,
  )
  return { salt: toHex(salt), hash: toHex(new Uint8Array(bits)) }
}

export async function checkPin(pin: string, salt: string, hash: string): Promise<boolean> {
  const got = (await hashPin(pin, salt)).hash
  if (got.length !== hash.length) return false
  let diff = 0
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ hash.charCodeAt(i)
  return diff === 0
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}
