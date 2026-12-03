import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { classifyError, createSupabaseRemote } from './supabaseRemote'
import { defaultOp, tableByName } from './tables'

describe('classifyError', () => {
  it('retries when the request never reached the server', () => {
    expect(classifyError({ message: 'TypeError: Failed to fetch' }, 0).kind).toBe('network')
    expect(classifyError({ message: 'Load failed' }, undefined).kind).toBe('network')
    expect(classifyError({ name: 'AuthRetryableFetchError', message: '' }, 0).kind).toBe('network')
  })

  it('retries on temporary server trouble', () => {
    expect(classifyError({ message: 'bad gateway' }, 502).kind).toBe('network')
    expect(classifyError({ message: 'slow down' }, 429).kind).toBe('network')
  })

  it('asks for a new login when the token is not accepted', () => {
    expect(classifyError({ code: 'PGRST301', message: 'JWT expired' }, 401).kind).toBe('auth')
  })

  it('gives up on rows the database refuses', () => {
    const rls = classifyError({ code: '42501', message: 'new row violates row-level security policy' }, 403)
    expect(rls).toEqual({ ok: false, kind: 'rejected', message: '42501: new row violates row-level security policy' })
    expect(classifyError({ code: '23503', message: 'foreign key violation' }, 409).kind).toBe('rejected')
    expect(classifyError({ code: 'P0001', message: 'bill A-261113-0001 is already paid' }, 400).kind).toBe('rejected')
  })
})

describe('print_jobs insert / ignoreDuplicates push behavior', () => {
  it('defaults print_jobs to insert and pushes with ignoreDuplicates: true (ON CONFLICT DO NOTHING)', async () => {
    const t = tableByName('print_jobs')
    expect(defaultOp(t)).toBe('insert')

    const upsert = vi.fn(async () => ({ error: null, status: 201 }))
    const mockClient = {
      auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } }, error: null }) },
      from: vi.fn(() => ({ upsert })),
    } as unknown as SupabaseClient

    const remote = createSupabaseRemote({
      clientFor: () => mockClient,
      pullUserId: () => 'u1',
    })

    const res = await remote.write('u1', t, defaultOp(t), {
      id: 'pj-1',
      store_id: 's1',
      kind: 'kitchen_ticket',
      status: 'pending',
      payload: {},
      synced_at: '2026-12-03T00:00:00Z',
    })
    expect(res).toEqual({ ok: true })
    expect(upsert).toHaveBeenCalledWith(
      expect.not.objectContaining({ synced_at: expect.anything() }),
      { onConflict: 'id', ignoreDuplicates: true },
    )
  })
})
