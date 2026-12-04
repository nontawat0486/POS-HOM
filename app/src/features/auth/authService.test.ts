import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, engine, session } from '../../core'
import { UserError, createStaff, removeUserFromDevice, setPin, setStaffActive, signIn, validateCreateStaffInput } from './authService'

const mockSignInWithPassword = vi.fn()
const mockSetSession = vi.fn()
const mockMaybeSingle = vi.fn()
const mockInvoke = vi.fn()
const mockUpdateSelect = vi.fn()
const mockRpc = vi.fn()

vi.mock('./clients', () => ({
  isConfigured: true,
  forgetClient: vi.fn(),
  loginClient: () => ({
    auth: {
      signInWithPassword: mockSignInWithPassword,
    },
  }),
  clientFor: () => ({
    auth: {
      setSession: mockSetSession,
      signOut: vi.fn().mockResolvedValue({}),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: mockMaybeSingle,
        }),
      }),
      update: (patch: unknown) => ({
        eq: (col: string, val: string) => ({
          select: (cols: string) => mockUpdateSelect(patch, col, val, cols),
        }),
      }),
    }),
    rpc: mockRpc,
    functions: {
      invoke: mockInvoke,
    },
  }),
}))

describe('authService username login & createStaff', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    session.set(null)
    await db.local_users.clear()
    await db.profiles.clear()
    await db.outbox.clear()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    session.set(null)
    await db.outbox.clear()
  })

  it('signs in with username mapped to @homprippri.local and preserves email when @ is present', async () => {
    const profile = {
      user_id: 'u1',
      store_id: 's1',
      display_name: 'สมชาย',
      username: 'somchai',
      first_name: 'สมชาย',
      last_name: 'ใจดี',
      role: 'cashier' as const,
      active: true,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    mockSignInWithPassword.mockResolvedValue({
      data: { user: { id: 'u1' }, session: { access_token: 'at', refresh_token: 'rt' } },
      error: null,
    })
    mockSetSession.mockResolvedValue({ error: null })
    mockMaybeSingle.mockResolvedValue({ data: profile, error: null })

    const res1 = await signIn('  SomChai  ', 'secret123')
    expect(mockSignInWithPassword).toHaveBeenLastCalledWith({
      email: 'somchai@homprippri.local',
      password: 'secret123',
    })
    expect(res1.profile?.username).toBe('somchai')

    await signIn('  owner@shop.com ', 'secret123')
    expect(mockSignInWithPassword).toHaveBeenLastCalledWith({
      email: 'owner@shop.com',
      password: 'secret123',
    })
  })

  it('maps invalid login credentials to the Thai username/email/password message', async () => {
    mockSignInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: 'Invalid login credentials' },
    })

    await expect(signIn('somchai', 'wrong')).rejects.toThrow(new UserError('ชื่อผู้ใช้ อีเมล หรือรหัสผ่านไม่ถูกต้อง'))
  })

  it('validates createStaff input client-side before calling Edge Function', async () => {
    session.set('owner-1')
    expect(
      validateCreateStaffInput({
        firstName: ' ',
        lastName: 'ใจดี',
        username: 'somchai',
        password: 'password123',
        role: 'server',
      }),
    ).toBe('กรุณากรอกชื่อจริง')

    await expect(
      createStaff({
        firstName: 'สมชาย',
        lastName: 'ใจดี',
        username: 'ab',
        password: 'password123',
        role: 'server',
      }),
    ).rejects.toThrow(UserError)
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  it('invokes create-staff with normalized payload, defaults display_name to first_name, and kicks sync', async () => {
    session.set('owner-1')
    const kickSpy = vi.spyOn(engine, 'kick').mockImplementation(() => {})
    const created = {
      user_id: 'u-new',
      username: 'noi',
      first_name: 'น้อย',
      last_name: 'สุขใจ',
      display_name: 'น้อย',
      role: 'cashier' as const,
    }
    mockInvoke.mockResolvedValue({ data: created, error: null })

    const res = await createStaff({
      firstName: ' น้อย ',
      lastName: ' สุขใจ ',
      displayName: '   ',
      username: ' Noi ',
      password: 'password123',
      role: 'cashier',
    })

    expect(mockInvoke).toHaveBeenCalledWith('create-staff', {
      body: {
        username: 'noi',
        password: 'password123',
        first_name: 'น้อย',
        last_name: 'สุขใจ',
        display_name: 'น้อย',
        role: 'cashier',
      },
    })
    expect(res).toEqual(created)
    expect(kickSpy).toHaveBeenCalledTimes(1)
  })

  it('maps FunctionsHttpError JSON and network errors cleanly to Thai UserError', async () => {
    session.set('owner-1')
    const valid = {
      firstName: 'สมศรี',
      lastName: 'มานะ',
      username: 'somsri',
      password: 'password123',
      role: 'server' as const,
    }

    mockInvoke.mockResolvedValueOnce({
      data: null,
      error: new FunctionsHttpError(
        new Response(JSON.stringify({ error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว', code: 'username_taken' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    })
    await expect(createStaff(valid)).rejects.toThrow(new UserError('ชื่อผู้ใช้นี้มีอยู่แล้ว'))

    mockInvoke.mockResolvedValueOnce({
      data: null,
      error: new FunctionsHttpError(new Response('Unauthorized', { status: 401 })),
    })
    await expect(createStaff(valid)).rejects.toThrow(new UserError('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง'))

    mockInvoke.mockResolvedValueOnce({
      data: null,
      error: new FunctionsFetchError(new TypeError('Failed to fetch')),
    })
    await expect(createStaff(valid)).rejects.toThrow(new UserError('เชื่อมต่ออินเทอร์เน็ตไม่ได้ ลองใหม่อีกครั้ง'))
  })

  it('signs in directly using the exact username shown on StaffPage after createStaff', async () => {
    session.set('owner-1')
    vi.spyOn(engine, 'kick').mockImplementation(() => {})
    const created = {
      user_id: 'u-noi',
      username: 'noi',
      first_name: 'น้อย',
      last_name: 'สุขใจ',
      display_name: 'น้อย',
      role: 'cashier' as const,
    }
    mockInvoke.mockResolvedValueOnce({ data: created, error: null })
    const res = await createStaff({
      firstName: 'น้อย',
      lastName: 'สุขใจ',
      username: 'noi',
      password: 'password123',
      role: 'cashier',
    })

    const { formatStaffDetails } = await import('../staff/StaffPage')
    const displayedUsername = formatStaffDetails(res).split(' · ')[1] ?? ''
    expect(displayedUsername).toBe('noi')

    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: { id: 'u-noi' }, session: { access_token: 'at', refresh_token: 'rt' } },
      error: null,
    })
    mockSetSession.mockResolvedValueOnce({ error: null })
    mockMaybeSingle.mockResolvedValueOnce({
      data: {
        ...created,
        store_id: 's1',
        active: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      error: null,
    })

    const signed = await signIn(displayedUsername, 'password123')
    expect(mockSignInWithPassword).toHaveBeenLastCalledWith({
      email: 'noi@homprippri.local',
      password: 'password123',
    })
    expect(signed.profile?.username).toBe('noi')
  })
})

describe('authService self-PIN, staff active toggle, and device user removal', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    session.set(null)
    await db.local_users.clear()
    await db.profiles.clear()
    await db.outbox.clear()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    session.set(null)
    await db.local_users.clear()
    await db.profiles.clear()
    await db.outbox.clear()
  })

  it('changes own PIN with oldPin and maps wrong current PIN error to Thai', async () => {
    await db.local_users.put({
      user_id: 'u1',
      store_id: 's1',
      display_name: 'สมชาย',
      role: 'owner',
      pin_salt: null,
      pin_hash: null,
    })

    mockRpc.mockResolvedValueOnce({ error: { message: 'current PIN is wrong' } })
    await expect(setPin('u1', '5678', '0000')).rejects.toThrow(new UserError('PIN เดิมไม่ถูกต้อง'))

    mockRpc.mockResolvedValueOnce({ error: null })
    await setPin('u1', '5678', '1234')
    expect(mockRpc).toHaveBeenLastCalledWith('set_my_pin', { p_new: '5678', p_old: '1234' })
    const updated = await db.local_users.get('u1')
    expect(updated?.pin_hash).toBeTruthy()
    expect(updated?.pin_salt).toBeTruthy()
  })

  it('deactivates staff, removes local_users when safe, keeps local_users when outbox pending, and refuses self-deactivation', async () => {
    session.set('owner-1')
    const kickSpy = vi.spyOn(engine, 'kick').mockImplementation(() => {})

    await expect(setStaffActive('owner-1', false)).rejects.toThrow(
      new UserError('ไม่สามารถปิดการใช้งานบัญชีของตัวเองได้'),
    )

    await db.profiles.put({
      user_id: 'staff-1',
      store_id: 's1',
      display_name: 'น้อย',
      username: 'noi',
      first_name: 'น้อย',
      last_name: 'สุขใจ',
      role: 'cashier',
      active: true,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    })
    await db.local_users.put({
      user_id: 'staff-1',
      store_id: 's1',
      display_name: 'น้อย',
      role: 'cashier',
      pin_salt: 's',
      pin_hash: 'h',
    })

    // No unsent outbox entries -> removes from local_users and marks profile inactive
    mockUpdateSelect.mockResolvedValueOnce({ data: [{ user_id: 'staff-1' }], error: null })
    await setStaffActive('staff-1', false)
    expect(mockUpdateSelect).toHaveBeenLastCalledWith({ active: false }, 'user_id', 'staff-1', 'user_id')
    expect((await db.profiles.get('staff-1'))?.active).toBe(false)
    expect(await db.local_users.get('staff-1')).toBeUndefined()
    expect(kickSpy).toHaveBeenCalledTimes(1)

    // Reactivate
    mockUpdateSelect.mockResolvedValueOnce({ data: [{ user_id: 'staff-1' }], error: null })
    await setStaffActive('staff-1', true)
    expect((await db.profiles.get('staff-1'))?.active).toBe(true)

    // Deactivate while staff-1 has unsent outbox entry -> marks profile inactive, keeps local_users
    await db.local_users.put({
      user_id: 'staff-1',
      store_id: 's1',
      display_name: 'น้อย',
      role: 'cashier',
      pin_salt: 's',
      pin_hash: 'h',
    })
    await db.outbox.add({
      table: 'orders',
      key: 'o1',
      op: 'upsert',
      row: { id: 'o1' },
      actor_id: 'staff-1',
      created_at: '',
      tries: 0,
      status: 'pending',
      next_try_at: 0,
    })
    mockUpdateSelect.mockResolvedValueOnce({ data: [{ user_id: 'staff-1' }], error: null })
    await setStaffActive('staff-1', false)
    expect((await db.profiles.get('staff-1'))?.active).toBe(false)
    expect(await db.local_users.get('staff-1')).toBeTruthy()
  })

  it('removes user from device only when they have no unsent outbox items', async () => {
    await db.local_users.put({
      user_id: 'u-srv',
      store_id: 's1',
      display_name: 'สมศรี',
      role: 'server',
      pin_salt: 's',
      pin_hash: 'h',
    })
    const seq = await db.outbox.add({
      table: 'orders',
      key: 'o9',
      op: 'upsert',
      row: { id: 'o9' },
      actor_id: 'u-srv',
      created_at: '',
      tries: 0,
      status: 'pending',
      next_try_at: 0,
    })

    await expect(removeUserFromDevice('u-srv')).rejects.toThrow(
      new UserError('ยังมี 1 รายการของผู้ใช้นี้ที่ยังไม่ได้ส่ง รอให้ส่งข้อมูลเสร็จก่อน'),
    )
    expect(await db.local_users.get('u-srv')).toBeTruthy()

    await db.outbox.delete(seq)
    await removeUserFromDevice('u-srv')
    expect(await db.local_users.get('u-srv')).toBeUndefined()
  })
})
