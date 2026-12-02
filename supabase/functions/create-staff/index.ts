import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'

const STAFF_EMAIL_DOMAIN = 'homprippri.local'
const MAX_NAME_LEN = 80
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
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
    return { ok: false, error: 'ชื่อผู้ใช้ใช้ได้เฉพาะตัวอังกฤษและตัวเลข ขึ้นต้นด้วยตัวอังกฤษหรือตัวเลข ห้ามมีจุดติดกันหรือลงท้ายด้วยจุด' }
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

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (req.method !== 'POST') {
    return json(405, { error: 'Method not allowed', code: 'method_not_allowed' })
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return json(500, { error: 'Server configuration error', code: 'server_error' })
  }

  const authHeader = req.headers.get('Authorization') ?? ''
  const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i)
  const token = tokenMatch?.[1]?.trim() ?? ''
  if (!token) {
    return json(401, { error: 'กรุณาเข้าสู่ระบบใหม่', code: 'unauthorized' })
  }

  const userClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: authData, error: authErr } = await userClient.auth.getUser()
  if (authErr || !authData.user) {
    return json(401, { error: 'กรุณาเข้าสู่ระบบใหม่', code: 'unauthorized' })
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const { data: caller, error: callerErr } = await admin
    .from('profiles')
    .select('store_id, role, active')
    .eq('user_id', authData.user.id)
    .maybeSingle()

  if (callerErr) {
    return json(500, { error: 'ตรวจสอบสิทธิ์ไม่สำเร็จ', code: 'db_error' })
  }
  if (!caller || !caller.active || caller.role !== 'owner') {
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
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password: input.password,
    email_confirm: true,
  })

  if (createErr || !created.user) {
    const errMsg = createErr?.message ?? ''
    const errCode = (createErr as { code?: string } | null)?.code
    if (
      errCode === 'email_exists' ||
      errCode === 'user_already_exists' ||
      /already.*(registered|exists)|duplicate/i.test(errMsg)
    ) {
      return json(409, { error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว', code: 'username_taken' })
    }
    if (errCode === 'weak_password') {
      return json(400, { error: 'รหัสผ่านไม่ผ่านเกณฑ์ความปลอดภัย ลองตั้งรหัสผ่านให้เดายากขึ้น', code: 'weak_password' })
    }
    if (/password/i.test(errMsg)) {
      return json(400, { error: 'รหัสผ่านไม่ถูกต้องตามเกณฑ์ ลองตั้งรหัสผ่านใหม่', code: errCode ?? 'invalid_password' })
    }
    return json(500, { error: 'สร้างบัญชีผู้ใช้ไม่สำเร็จ', code: errCode ?? 'auth_error' })
  }

  const userId = created.user.id
  const { error: insertErr } = await admin.from('profiles').insert({
    user_id: userId,
    store_id: caller.store_id,
    username,
    first_name: firstRes.value,
    last_name: lastRes.value,
    display_name: displayName,
    role,
    active: true,
  })

  if (insertErr) {
    try {
      const { error: cleanupErr } = await admin.auth.admin.deleteUser(userId)
      if (cleanupErr) {
        console.error('create-staff: failed to delete orphan auth user', userId, cleanupErr.message)
      }
    } catch (cleanupEx) {
      console.error('create-staff: exception deleting orphan auth user', userId, cleanupEx)
    }
    if (insertErr.code === '23505') {
      return json(409, { error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว', code: 'username_taken' })
    }
    return json(500, { error: 'บันทึกข้อมูลพนักงานไม่สำเร็จ', code: insertErr.code ?? 'db_error' })
  }

  return json(201, {
    user_id: userId,
    username,
    first_name: firstRes.value,
    last_name: lastRes.value,
    display_name: displayName,
    role,
  })
})
