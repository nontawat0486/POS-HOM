import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

export const isConfigured = Boolean(url && key)

const clients = new Map<string, SupabaseClient>()

/**
 * One client per staff member. Each keeps its own session under its own storage key, so
 * several people stay logged in on one tablet and every request carries the right JWT for RLS.
 */
export function clientFor(userId: string): SupabaseClient {
  let c = clients.get(userId)
  if (!c) {
    c = createClient(url as string, key as string, {
      auth: {
        storageKey: `pos-auth-${userId}`,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    })
    clients.set(userId, c)
  }
  return c
}

/** Throwaway client for the password form, before the user id is known */
export function loginClient(): SupabaseClient {
  return createClient(url as string, key as string, {
    auth: { storageKey: 'pos-auth-login', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

export function forgetClient(userId: string): void {
  clients.delete(userId)
}
