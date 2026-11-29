// Store logo, initial-letter avatar and role chip (brand.md §1, §6).
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../core'
import type { Role } from '../db/schema'
import { ROLE_LABEL } from '../features/auth/authService'

/**
 * The one place the logo file is named. Temporary file until the owner sends the original
 * (brand.md §1): replace app/public/brand/logo.png, keep the name, size and position.
 */
export const LOGO_SRC = '/brand/logo.png'

/** Alt text is the store name from the system (brand.md §1) */
function useStoreName(): string | undefined {
  return useLiveQuery(async () => (await db.stores.toCollection().first())?.name, [])
}

/** On light backgrounds only; never stretched or recoloured */
export function Logo({ width, className }: { width?: number; className?: string }) {
  const name = useStoreName()
  return <img className={className ?? 'logo'} src={LOGO_SRC} alt={name ?? 'โลโก้ร้าน'} style={width ? { width } : undefined} />
}

// Thai leading vowels are written before the consonant they belong to: "เอก" starts with "เอ"
const LEADING_VOWELS = 'เแโใไ'

/** First letter of a name for the avatar circle */
export function initialOf(name: string): string {
  const chars = Array.from(name.trim())
  const first = chars[0] ?? '?'
  return LEADING_VOWELS.includes(first) && chars[1] ? first + chars[1] : first
}

export function Avatar({ name, small }: { name: string; small?: boolean }) {
  return (
    <span className={small ? 'avatar sm' : 'avatar'} aria-hidden="true">
      {initialOf(name)}
    </span>
  )
}

/** Colour helps, the word says it: owner = gold tint, cashier = brand tint, server = grey */
export function RoleChip({ role }: { role: Role }) {
  const cls = role === 'owner' ? 'role role-owner' : role === 'cashier' ? 'role role-cashier' : 'role'
  return <span className={cls}>{ROLE_LABEL[role]}</span>
}
