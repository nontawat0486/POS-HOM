export const STAFF_EMAIL_DOMAIN = 'homprippri.local'

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase()
}

export function validateUsername(raw: string): string | null {
  const u = normalizeUsername(raw)
  if (!u) return 'กรุณากรอกชื่อผู้ใช้'
  if (u.length < 3) return 'ชื่อผู้ใช้ต้องมีอย่างน้อย 3 ตัวอักษร'
  if (u.length > 32) return 'ชื่อผู้ใช้ต้องไม่เกิน 32 ตัวอักษร'
  if (!/^[a-z0-9]/.test(u)) return 'ชื่อผู้ใช้ต้องขึ้นต้นด้วยตัวอักษรภาษาอังกฤษหรือตัวเลข'
  if (/[^a-z0-9._-]/.test(u)) {
    return 'ชื่อผู้ใช้ใช้ได้เฉพาะตัวอักษรภาษาอังกฤษ ตัวเลข จุด ขีดล่าง หรือขีดกลาง'
  }
  if (u.includes('..')) return 'ชื่อผู้ใช้ห้ามมีจุดติดกัน'
  if (u.endsWith('.')) return 'ชื่อผู้ใช้ห้ามลงท้ายด้วยจุด'
  if (!USERNAME_RE.test(u)) return 'ชื่อผู้ใช้ไม่ถูกต้อง'
  return null
}

export function validateStaffPassword(raw: string): string | null {
  if (!raw) return 'กรุณากรอกรหัสผ่าน'
  if (raw.length < 6) return 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร'
  if (new TextEncoder().encode(raw).length > 72) return 'รหัสผ่านยาวเกินไป กรุณาตั้งให้สั้นลง'
  return null
}

export function loginIdentifierToEmail(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  if (trimmed.includes('@')) return trimmed
  return `${normalizeUsername(trimmed)}@${STAFF_EMAIL_DOMAIN}`
}
