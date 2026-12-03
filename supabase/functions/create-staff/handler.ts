const STAFF_EMAIL_DOMAIN = 'homprippri.local'
const MAX_NAME_LEN = 80
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/

export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

interface DbErrorLike {
  message?: string
  code?: string
}

interface QueryResult<T> {
  data: T | null
  error: DbErrorLike | null
}

interface ProfilesSelectBuilder {
  eq(column: string, value: string): {
    maybeSingle(): Promise<QueryResult<Record<string, unknown>>>
  }
  ilike(column: string, pattern: string): {
    limit(count: number): {
      maybeSingle(): Promise<QueryResult<Record<string, unknown>>>
    }
  }
}

export interface UserAuthClient {
  auth: {
    getUser(): Promise<{ data: { user: { id: string } | null }; error: DbErrorLike | null }>
  }
}

export interface AdminSupabaseClient {
  from(table: 'profiles'): {
    select(columns: string): ProfilesSelectBuilder
  }
  rpc(fn: 'staff_profile_trigger_ready'): Promise<QueryResult<boolean>>
  auth: {
    admin: {
      createUser(attrs: {
        email: string
        password: string
        email_confirm: boolean
        app_metadata: {
          staff_profile: {
            store_id: string
            username: string
            first_name: string
            last_name: string
            display_name: string
            role: 'cashier' | 'server'
          }
        }
      }): Promise<{ data: { user: { id: string } | null }; error: DbErrorLike | null }>
      deleteUser(id: string): Promise<{ data?: unknown; error: DbErrorLike | null }>
    }
  }
}

export interface CreateStaffDeps {
  createUserClient(token: string): UserAuthClient
  createAdminClient(): AdminSupabaseClient
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function validateUsername(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'กรุณากรอกชื่อผู้ใช้' }
  const u = raw.trim().toLowerCase()
  if (!u) return { ok: false, error: 'กรุณากรอกชื่อผู้ใช้' }
  if (u.length < 3) return { ok: false, error: 'ชื่อผู้ใช้ต้องมีอย่างน้อย 3 ตัวอักษร' }
  if (u.length > 32) return { ok: false, error: 'ชื่อผู้ใช้ต้องไม่เกิน 32 ตัวอักษร' }
  if (!USERNAME_RE.test(u) || u.includes('..') || u.endsWith('.')) {
    return {
      ok: false,
      error: 'ชื่อผู้ใช้ใช้ได้เฉพาะตัวอังกฤษและตัวเลข ขึ้นต้นด้วยตัวอังกฤษหรือตัวเลข ห้ามมีจุดติดกันหรือลงท้ายด้วยจุด',
    }
  }
  return { ok: true, value: u }
}

function validateName(raw: unknown, label: string): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: `กรุณากรอก${label}` }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: `กรุณากรอก${label}` }
  if (trimmed.length > MAX_NAME_LEN) return { ok: false, error: `${label}ต้องไม่เกิน ${MAX_NAME_LEN} ตัวอักษร` }
  return { ok: true, value: trimmed }
}

function escapeLike(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

export async function handleCreateStaff(req: Request, deps: CreateStaffDeps): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (req.method !== 'POST') {
    return json(405, { error: 'Method not allowed', code: 'method_not_allowed' })
  }

  const authHeader = req.headers.get('Authorization') ?? ''
  const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i)
  const token = tokenMatch?.[1]?.trim() ?? ''
  if (!token) {
    return json(401, { error: 'กรุณาเข้าสู่ระบบใหม่', code: 'unauthorized' })
  }

  const userClient = deps.createUserClient(token)
  const { data: authData, error: authErr } = await userClient.auth.getUser()
  if (authErr || !authData.user) {
    return json(401, { error: 'กรุณาเข้าสู่ระบบใหม่', code: 'unauthorized' })
  }

  const admin = deps.createAdminClient()

  const { data: caller, error: callerErr } = await admin
    .from('profiles')
    .select('store_id, role, active')
    .eq('user_id', authData.user.id)
    .maybeSingle()

  if (callerErr) {
    return json(500, { error: 'ตรวจสอบสิทธิ์ไม่สำเร็จ', code: 'db_error' })
  }
  const callerStoreId = typeof caller?.store_id === 'string' ? caller.store_id : ''
  if (!caller || !callerStoreId || caller.active !== true || caller.role !== 'owner') {
    return json(403, { error: 'เฉพาะเจ้าของร้านเท่านั้นที่เพิ่มพนักงานได้', code: 'forbidden' })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json(400, { error: 'ข้อมูลไม่ถูกต้อง', code: 'invalid_input' })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json(400, { error: 'ข้อมูลไม่ถูกต้อง', code: 'invalid_input' })
  }
  const input = body as Record<string, unknown>

  const firstRes = validateName(input.first_name, 'ชื่อจริง')
  if (!firstRes.ok) return json(400, { error: firstRes.error, code: 'invalid_input' })

  const lastRes = validateName(input.last_name, 'นามสกุล')
  if (!lastRes.ok) return json(400, { error: lastRes.error, code: 'invalid_input' })

  let displayName = firstRes.value
  if (input.display_name !== undefined && input.display_name !== null) {
    if (typeof input.display_name !== 'string') {
      return json(400, { error: 'ชื่อที่แสดงไม่ถูกต้อง', code: 'invalid_input' })
    }
    const trimmedDisplay = input.display_name.trim()
    if (trimmedDisplay.length > MAX_NAME_LEN) {
      return json(400, { error: `ชื่อที่แสดงต้องไม่เกิน ${MAX_NAME_LEN} ตัวอักษร`, code: 'invalid_input' })
    }
    if (trimmedDisplay) displayName = trimmedDisplay
  }

  const usernameRes = validateUsername(input.username)
  if (!usernameRes.ok) return json(400, { error: usernameRes.error, code: 'invalid_input' })

  if (typeof input.password !== 'string' || !input.password) {
    return json(400, { error: 'กรุณากรอกรหัสผ่าน', code: 'invalid_input' })
  }
  if (input.password.length < 6) {
    return json(400, { error: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร', code: 'invalid_input' })
  }
  if (new TextEncoder().encode(input.password).length > 72) {
    return json(400, { error: 'รหัสผ่านยาวเกินไป กรุณาตั้งให้สั้นลง', code: 'invalid_input' })
  }

  if (input.role !== 'cashier' && input.role !== 'server') {
    return json(400, { error: 'บทบาทต้องเป็นแคชเชียร์หรือพนักงานเสิร์ฟ', code: 'invalid_input' })
  }

  const username = usernameRes.value
  const role = input.role

  // Confirm migration 0010 trigger is installed and enabled BEFORE calling createUser,
  // so an out-of-order deploy or rollback never creates an orphan auth.users account.
  const { data: triggerReady, error: triggerErr } = await admin.rpc('staff_profile_trigger_ready')
  if (triggerErr || triggerReady !== true) {
    console.error('create-staff: migration 0010 trigger not ready', triggerErr?.message ?? triggerReady)
    return json(503, {
      error: 'ระบบฐานข้อมูลยังไม่พร้อมสำหรับสร้างพนักงาน กรุณาอัปเดตฐานข้อมูลก่อน',
      code: 'profile_trigger_missing',
    })
  }

  const { data: existing, error: existErr } = await admin
    .from('profiles')
    .select('user_id')
    .ilike('username', escapeLike(username))
    .limit(1)
    .maybeSingle()

  if (existErr) {
    return json(500, { error: 'ตรวจสอบชื่อผู้ใช้ไม่สำเร็จ', code: 'db_error' })
  }
  if (existing) {
    return json(409, { error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว', code: 'username_taken' })
  }

  const email = `${username}@${STAFF_EMAIL_DOMAIN}`
  // Profile is created atomically inside auth.users' transaction via trigger 0010_staff_profile_trigger.sql
  // reading admin-only raw_app_meta_data.staff_profile, so any profile error rolls back auth.users too.
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password: input.password,
    email_confirm: true,
    app_metadata: {
      staff_profile: {
        store_id: callerStoreId,
        username,
        first_name: firstRes.value,
        last_name: lastRes.value,
        display_name: displayName,
        role,
      },
    },
  })

  if (createErr || !created.user) {
    const errMsg = createErr?.message ?? ''
    const errCode = createErr?.code
    if (
      errCode === 'email_exists' ||
      errCode === 'user_already_exists' ||
      /already.*(registered|exists)|duplicate|profiles_username_uq/i.test(errMsg)
    ) {
      return json(409, { error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว', code: 'username_taken' })
    }
    if (errCode === 'weak_password') {
      return json(400, { error: 'รหัสผ่านไม่ผ่านเกณฑ์ความปลอดภัย ลองตั้งรหัสผ่านให้เดายากขึ้น', code: 'weak_password' })
    }
    if (/password/i.test(errMsg)) {
      return json(400, { error: 'รหัสผ่านไม่ถูกต้องตามเกณฑ์ ลองตั้งรหัสผ่านใหม่', code: errCode ?? 'invalid_password' })
    }
    // GoTrue wraps DB trigger errors as a generic 500 message; re-check username collision for a clean 409.
    const { data: raceExisting } = await admin
      .from('profiles')
      .select('user_id')
      .ilike('username', escapeLike(username))
      .limit(1)
      .maybeSingle()
    if (raceExisting) {
      return json(409, { error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว', code: 'username_taken' })
    }
    return json(500, { error: 'สร้างบัญชีผู้ใช้ไม่สำเร็จ', code: errCode ?? 'auth_error' })
  }

  const userId = created.user.id
  const { data: createdProfile, error: profileCheckErr } = await admin
    .from('profiles')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle()

  if (profileCheckErr) {
    console.error('create-staff: failed to verify created profile for user', userId, profileCheckErr.message)
    return json(500, {
      error: 'ตรวจสอบข้อมูลพนักงานหลังสร้างไม่สำเร็จ กรุณารีเฟรชรายชื่อพนักงานเพื่อตรวจสอบ',
      code: 'profile_verify_failed',
    })
  }

  if (!createdProfile) {
    console.error('create-staff: profile missing after createUser for user', userId)
    try {
      const { error: cleanupErr } = await admin.auth.admin.deleteUser(userId)
      if (cleanupErr) {
        console.error('create-staff: failed to delete orphan auth user', userId, cleanupErr.message)
      }
    } catch (cleanupEx) {
      console.error('create-staff: exception deleting orphan auth user', userId, cleanupEx)
    }
    return json(500, {
      error: 'ระบบฐานข้อมูลยังไม่พร้อมสำหรับสร้างพนักงาน กรุณาอัปเดตฐานข้อมูลก่อน',
      code: 'profile_trigger_missing',
    })
  }

  return json(201, {
    user_id: userId,
    username,
    first_name: firstRes.value,
    last_name: lastRes.value,
    display_name: displayName,
    role,
  })
}
