import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { db, engine, session } from './core'
import type { LocalUser, PosDB } from './db/schema'
import type { SyncStatus } from './db/syncEngine'

export function useActiveUserId(): string | null {
  return useSyncExternalStore(session.subscribe, session.get)
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(engine.subscribe, engine.getStatus)
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}

/**
 * Users who can unlock this tablet. Name and role follow the synced profile when there is one,
 * and people the owner has deactivated disappear. undefined while loading.
 */
export function useDeviceUsers(): LocalUser[] | undefined {
  return useLiveQuery(async () => {
    const [users, profiles] = await Promise.all([db.local_users.toArray(), db.profiles.toArray()])
    const byId = new Map(profiles.map((p) => [p.user_id, p]))
    return users
      .filter((u) => byId.get(u.user_id)?.active !== false)
      .map((u) => {
        const p = byId.get(u.user_id)
        return p ? { ...u, display_name: p.display_name, role: p.role } : u
      })
      .sort((a, b) => a.display_name.localeCompare(b.display_name, 'th'))
  }, [])
}

export function useActiveUser(): LocalUser | null {
  const id = useActiveUserId()
  const users = useDeviceUsers()
  return users?.find((u) => u.user_id === id) ?? null
}

/** Display name for a single user id from synced profile or local_users, null when unknown/blank */
export async function resolveUserName(source: PosDB, userId: string | undefined): Promise<string | null> {
  if (!userId) return null
  const [p, u] = await Promise.all([source.profiles.get(userId), source.local_users.get(userId)])
  return p?.display_name?.trim() || u?.display_name?.trim() || null
}

export function useUserName(userId: string | undefined): string | null | undefined {
  return useLiveQuery(() => resolveUserName(db, userId), [userId])
}
