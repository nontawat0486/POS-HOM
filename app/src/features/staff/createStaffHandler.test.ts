import { describe, expect, it, vi } from 'vitest'
import {
  handleCreateStaff,
  type AdminSupabaseClient,
  type CreateStaffDeps,
  type UserAuthClient,
} from '../../../../supabase/functions/create-staff/handler'

interface MockOptions {
  caller?: Record<string, unknown> | null
  callerErr?: { message: string } | null
  triggerReady?: boolean | null
  triggerErr?: { message: string; code?: string } | null
  existing?: Record<string, unknown> | null
  existErr?: { message: string } | null
  createUserResult?: { data: { user: { id: string } | null }; error: { message?: string; code?: string } | null }
  raceExisting?: Record<string, unknown> | null
  verifyProfile?: Record<string, unknown> | null
  verifyProfileErr?: { message: string } | null
  deleteUserResult?: { error: { message: string } | null }
}

function makeDeps(opts: MockOptions = {}) {
  const getUser = vi.fn().mockResolvedValue({
    data: { user: { id: 'owner-1' } },
    error: null,
  })

  let eqCall = 0
  let ilikeCall = 0

  const rpc = vi.fn().mockResolvedValue({
    data: opts.triggerReady !== undefined ? opts.triggerReady : true,
    error: opts.triggerErr ?? null,
  })

  const createUser = vi.fn().mockResolvedValue(
    opts.createUserResult ?? {
      data: { user: { id: 'staff-1' } },
      error: null,
    },
  )

  const deleteUser = vi.fn().mockResolvedValue(opts.deleteUserResult ?? { error: null })

  const admin: AdminSupabaseClient = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: vi.fn().mockImplementation(async () => {
            eqCall++
            if (eqCall === 1) {
              return {
                data: opts.caller !== undefined ? opts.caller : { store_id: 'store-1', role: 'owner', active: true },
                error: opts.callerErr ?? null,
              }
            }
            return {
              data: opts.verifyProfile !== undefined ? opts.verifyProfile : { user_id: 'staff-1' },
              error: opts.verifyProfileErr ?? null,
            }
          }),
        }),
        ilike: () => ({
          limit: () => ({
            maybeSingle: vi.fn().mockImplementation(async () => {
              ilikeCall++
              if (ilikeCall === 1) {
                return { data: opts.existing ?? null, error: opts.existErr ?? null }
              }
              return { data: opts.raceExisting ?? null, error: null }
            }),
          }),
        }),
      }),
    }),
    rpc,
    auth: {
      admin: {
        createUser,
        deleteUser,
      },
    },
  }

  const userClient: UserAuthClient = { auth: { getUser } }
  const deps: CreateStaffDeps = {
    createUserClient: () => userClient,
    createAdminClient: () => admin,
  }

  return { deps, rpc, createUser, deleteUser }
}

function makeRequest(body: Record<string, unknown> = {}) {
  return new Request('https://example.supabase.co/functions/v1/create-staff', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer test-jwt',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      first_name: 'น้อย',
      last_name: 'สุขใจ',
      display_name: 'น้อย',
      username: 'noi',
      password: 'password123',
      role: 'cashier',
      ...body,
    }),
  })
}

describe('create-staff handler', () => {
  it('refuses before calling createUser when migration 0010 RPC is missing (error)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deps, rpc, createUser } = makeDeps({
      triggerReady: null,
      triggerErr: { message: 'Could not find the function public.staff_profile_trigger_ready', code: 'PGRST202' },
    })

    const res = await handleCreateStaff(makeRequest(), deps)
    const body = (await res.json()) as { code: string; error: string }

    expect(res.status).toBe(503)
    expect(body.code).toBe('profile_trigger_missing')
    expect(rpc).toHaveBeenCalledWith('staff_profile_trigger_ready')
    expect(createUser).not.toHaveBeenCalled()
    errSpy.mockRestore()
  })

  it('refuses before calling createUser when migration 0010 trigger is disabled (false)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deps, createUser } = makeDeps({ triggerReady: false })

    const res = await handleCreateStaff(makeRequest(), deps)
    const body = (await res.json()) as { code: string }

    expect(res.status).toBe(503)
    expect(body.code).toBe('profile_trigger_missing')
    expect(createUser).not.toHaveBeenCalled()
    errSpy.mockRestore()
  })

  it('does not return 201 when reading profiles after createUser returns an error', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deps, createUser, deleteUser } = makeDeps({
      verifyProfile: null,
      verifyProfileErr: { message: 'connection reset' },
    })

    const res = await handleCreateStaff(makeRequest(), deps)
    const body = (await res.json()) as { code: string }

    expect(res.status).toBe(500)
    expect(res.status).not.toBe(201)
    expect(body.code).toBe('profile_verify_failed')
    expect(createUser).toHaveBeenCalledTimes(1)
    expect(deleteUser).not.toHaveBeenCalled()
    errSpy.mockRestore()
  })

  it('does not return 201 and logs deleteUser SDK error when profile is missing after createUser', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deps, deleteUser } = makeDeps({
      verifyProfile: null,
      verifyProfileErr: null,
      deleteUserResult: { error: { message: 'auth service unavailable' } },
    })

    const res = await handleCreateStaff(makeRequest(), deps)
    const body = (await res.json()) as { code: string }

    expect(res.status).toBe(500)
    expect(body.code).toBe('profile_trigger_missing')
    expect(deleteUser).toHaveBeenCalledWith('staff-1')
    expect(errSpy).toHaveBeenCalledWith(
      'create-staff: failed to delete orphan auth user',
      'staff-1',
      'auth service unavailable',
    )
    errSpy.mockRestore()
  })

  it('returns 201 when migration 0010 is ready and created profile is verified', async () => {
    const { deps, rpc, createUser, deleteUser } = makeDeps()

    const res = await handleCreateStaff(makeRequest({ username: ' Noi ', display_name: '' }), deps)
    const body = (await res.json()) as Record<string, unknown>

    expect(res.status).toBe(201)
    expect(rpc).toHaveBeenCalledWith('staff_profile_trigger_ready')
    expect(createUser).toHaveBeenCalledWith({
      email: 'noi@homprippri.local',
      password: 'password123',
      email_confirm: true,
      app_metadata: {
        staff_profile: {
          store_id: 'store-1',
          username: 'noi',
          first_name: 'น้อย',
          last_name: 'สุขใจ',
          display_name: 'น้อย',
          role: 'cashier',
        },
      },
    })
    expect(deleteUser).not.toHaveBeenCalled()
    expect(body).toEqual({
      user_id: 'staff-1',
      username: 'noi',
      first_name: 'น้อย',
      last_name: 'สุขใจ',
      display_name: 'น้อย',
      role: 'cashier',
    })
  })

  it('returns 409 username_taken without calling createUser when username already exists', async () => {
    const { deps, createUser } = makeDeps({ existing: { user_id: 'old-1' } })

    const res = await handleCreateStaff(makeRequest(), deps)
    const body = (await res.json()) as { code: string }

    expect(res.status).toBe(409)
    expect(body.code).toBe('username_taken')
    expect(createUser).not.toHaveBeenCalled()
  })

  it('returns 403 forbidden for non-owner without calling readiness RPC or createUser', async () => {
    const { deps, rpc, createUser } = makeDeps({
      caller: { store_id: 'store-1', role: 'cashier', active: true },
    })

    const res = await handleCreateStaff(makeRequest(), deps)
    const body = (await res.json()) as { code: string }

    expect(res.status).toBe(403)
    expect(body.code).toBe('forbidden')
    expect(rpc).not.toHaveBeenCalled()
    expect(createUser).not.toHaveBeenCalled()
  })
})
