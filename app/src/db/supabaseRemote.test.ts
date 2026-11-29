import { describe, expect, it } from 'vitest'
import { classifyError } from './supabaseRemote'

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
