// Account operations. These talk to Supabase directly because they cannot work offline:
// logging in, creating the store, PIN changes and staff management. Everything else goes
// through Dexie and the outbox.
import { db, engine, session } from '../../core'
import { clearBackoff } from '../../db/outbox'
import type { DeviceInfo, LocalUser, Profile, Role } from '../../db/schema'
import { checkPin, hashPin } from '../../lib/pinHash'
import { clientFor, forgetClient, loginClient } from './clients'

const PROFILE_COLUMNS = 'user_id,store_id,display_name,role,active,created_at,updated_at,synced_at'

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'เจ้าของ',
  cashier: 'แคชเชียร์',
  server: 'พนักงานเสิร์ฟ',
}

/** An error whose message is ready to show to staff */
export class UserError extends Error {}

function fail(e: { message?: string; code?: string; status?: number } | null, fallback: string): never {
  const msg = e?.message ?? ''
  if (/failed to fetch|network|load failed/i.test(msg)) {
    throw new UserError('เชื่อมต่ออินเทอร์เน็ตไม่ได้ ลองใหม่อีกครั้ง')
  }
  if (/invalid login credentials/i.test(msg)) throw new UserError('อีเมลหรือรหัสผ่านไม่ถูกต้อง')
  if (/email not confirmed/i.test(msg)) throw new UserError('อีเมลนี้ยังไม่ได้ยืนยัน')
  if (/no user with this email/i.test(msg)) throw new UserError('ไม่พบบัญชีที่ใช้อีเมลนี้ ต้องสร้างบัญชีใน Supabase ก่อน')
  if (/already belongs to a store/i.test(msg)) throw new UserError('บัญชีนี้อยู่ในร้านแล้ว')
  if (/current PIN is wrong/i.test(msg)) throw new UserError('PIN เดิมไม่ถูกต้อง')
  if (/profile already exists/i.test(msg)) throw new UserError('บัญชีนี้มีร้านอยู่แล้ว')
  throw new UserError(msg ? `${fallback} (${msg})` : fallback)
}

async function fetchProfile(userId: string): Promise<Profile | null> {
  const { data, error } = await clientFor(userId)
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) fail(error, 'โหลดข้อมูลผู้ใช้ไม่สำเร็จ')
  return (data as Profile | null) ?? null
}

/** Password login. Returns the profile, or null when the account is not attached to a store yet. */
export async function signIn(email: string, password: string): Promise<{ userId: string; profile: Profile | null }> {
  const { data, error } = await loginClient().auth.signInWithPassword({ email: email.trim(), password })
  if (error || !data.session || !data.user) fail(error, 'เข้าสู่ระบบไม่สำเร็จ')

  const userId = data.user.id
  const { error: setErr } = await clientFor(userId).auth.setSession({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  })
  if (setErr) fail(setErr, 'เข้าสู่ระบบไม่สำเร็จ')

  const profile = await fetchProfile(userId)
  if (profile) {
    if (!profile.active) {
      await dropSession(userId)
      throw new UserError('บัญชีนี้ถูกปิดการใช้งาน')
    }
    // One tablet belongs to one store
    const other = (await db.local_users.toArray()).find((u) => u.store_id !== profile.store_id)
    if (other) {
      await dropSession(userId)
      throw new UserError('บัญชีนี้อยู่คนละร้านกับเครื่องนี้')
    }
  }
  return { userId, profile }
}

export async function bootstrapStore(userId: string, storeName: string, displayName: string): Promise<Profile> {
  const { error } = await clientFor(userId).rpc('bootstrap_store', {
    p_store_name: storeName.trim(),
    p_display_name: displayName.trim(),
  })
  if (error) fail(error, 'สร้างร้านไม่สำเร็จ')
  const profile = await fetchProfile(userId)
  if (!profile) throw new UserError('สร้างร้านไม่สำเร็จ')
  return profile
}

export async function hasPin(userId: string): Promise<boolean> {
  const { data, error } = await clientFor(userId).rpc('has_my_pin')
  if (error) fail(error, 'ตรวจสอบ PIN ไม่สำเร็จ')
  return data === true
}

export async function setPin(userId: string, newPin: string, oldPin?: string): Promise<void> {
  const { error } = await clientFor(userId).rpc('set_my_pin', { p_new: newPin, p_old: oldPin ?? null })
  if (error) fail(error, 'ตั้ง PIN ไม่สำเร็จ')
  await cachePin(userId, newPin)
}

export type PinStatus = 'ok' | 'wrong' | 'locked' | 'unset' | 'no_profile'

export async function verifyPinRemote(userId: string, pin: string): Promise<PinStatus> {
  const { data, error } = await clientFor(userId).rpc('verify_my_pin', { p_pin: pin })
  if (error) fail(error, 'ตรวจสอบ PIN ไม่สำเร็จ')
  return data as PinStatus
}

async function cachePin(userId: string, pin: string): Promise<void> {
  const { salt, hash } = await hashPin(pin)
  await db.local_users.update(userId, { pin_salt: salt, pin_hash: hash })
}

/** Called once the password and PIN are both confirmed: remember the user on this tablet and unlock */
export async function completeLogin(profile: Profile, pin: string): Promise<void> {
  const { salt, hash } = await hashPin(pin)
  const user: LocalUser = {
    user_id: profile.user_id,
    store_id: profile.store_id,
    display_name: profile.display_name,
    role: profile.role,
    pin_salt: salt,
    pin_hash: hash,
  }
  await db.local_users.put(user)
  await clearBackoff(db) // rows that waited for this user's session can go now
  session.set(profile.user_id)
}

/**
 * Unlock with a PIN. The cached hash is checked first so this works offline and instantly.
 * If it does not match and the tablet is online, the server is asked: the PIN may have been
 * changed on another tablet.
 */
export async function unlock(userId: string, pin: string): Promise<PinStatus> {
  const user = await db.local_users.get(userId)
  if (!user) return 'no_profile'
  if (user.pin_salt && user.pin_hash && (await checkPin(pin, user.pin_salt, user.pin_hash))) {
    session.set(userId)
    return 'ok'
  }
  if (!navigator.onLine) return 'wrong'
  let status: PinStatus
  try {
    status = await verifyPinRemote(userId, pin)
  } catch {
    return 'wrong'
  }
  if (status === 'ok') {
    await cachePin(userId, pin)
    session.set(userId)
  }
  return status
}

export function lock(): void {
  session.set(null)
}

async function dropSession(userId: string): Promise<void> {
  // scope "local": end the session on this tablet only, not on the user's other devices
  await clientFor(userId).auth.signOut({ scope: 'local' }).catch(() => undefined)
  forgetClient(userId)
}

/** Remove a user from this tablet. Refused while they still have unsent changes. */
export async function removeUserFromDevice(userId: string): Promise<void> {
  const waiting = await db.outbox.filter((e) => e.actor_id === userId).count()
  if (waiting > 0) throw new UserError(`ยังมี ${waiting} รายการของผู้ใช้นี้ที่ยังไม่ได้ส่ง รอให้ซิงก์เสร็จก่อน`)
  await dropSession(userId)
  await db.local_users.delete(userId)
  if (session.get() === userId) session.set(null)
}

export async function cancelLogin(userId: string): Promise<void> {
  if (!(await db.local_users.get(userId))) await dropSession(userId)
}

// ----- Staff (owner only; enforced by the database) -----

export async function addStaff(email: string, displayName: string, role: Role): Promise<void> {
  const me = requireActive()
  const { error } = await clientFor(me).rpc('add_staff', {
    p_email: email.trim(),
    p_display_name: displayName.trim(),
    p_role: role,
  })
  if (error) fail(error, 'เพิ่มพนักงานไม่สำเร็จ')
  engine.kick()
}

export async function resetStaffPin(userId: string): Promise<void> {
  const me = requireActive()
  const { error } = await clientFor(me).rpc('reset_staff_pin', { p_user_id: userId })
  if (error) fail(error, 'รีเซ็ต PIN ไม่สำเร็จ')
  // Drop the cached copy here too, otherwise the old PIN would still unlock this tablet
  await db.local_users.update(userId, { pin_salt: null, pin_hash: null })
}

function requireActive(): string {
  const me = session.get()
  if (!me) throw new UserError('ยังไม่ได้ปลดล็อก')
  return me
}

// ----- Device -----

export async function getDevice(): Promise<DeviceInfo | null> {
  return ((await db.meta.get('device'))?.value as DeviceInfo | undefined) ?? null
}

export async function setDevice(device: DeviceInfo): Promise<void> {
  await db.meta.put({ key: 'device', value: device })
}
