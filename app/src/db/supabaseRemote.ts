import type { SupabaseClient } from '@supabase/supabase-js'
import type { CommandResult, FetchResult, RealtimeSubscription, Remote, RemoteError, WriteResult } from './remote'
import type { Row } from './schema'
import type { SyncTable } from './tables'

const REALTIME_TABLES = ['orders', 'order_lines', 'order_line_modifiers', 'print_jobs'] as const
let rtSeq = 0

interface ApiError {
  message?: string
  code?: string
  name?: string
}

/** Decide whether a failed request is worth retrying. Exported for tests. */
export function classifyError(error: ApiError, status: number | undefined): RemoteError {
  const message = [error.code, error.message].filter(Boolean).join(': ') || `HTTP ${status ?? '?'}`
  const text = `${error.name ?? ''} ${error.message ?? ''}`
  if (!status || /failed to fetch|networkerror|load failed|fetch failed|timeout|AuthRetryableFetchError/i.test(text)) {
    return { ok: false, kind: 'network', message }
  }
  if (status === 401 || error.code === 'PGRST301' || error.code === 'PGRST303') {
    return { ok: false, kind: 'auth', message }
  }
  if (status >= 500 || status === 408 || status === 429) return { ok: false, kind: 'network', message }
  return { ok: false, kind: 'rejected', message }
}

export interface SupabaseRemoteOptions {
  /** Client holding this user's session, or null if they never logged in on this device */
  clientFor: (userId: string) => SupabaseClient | null
  /** Whose session to read with; null while the tablet is locked */
  pullUserId: () => string | null
}

export function createSupabaseRemote(opts: SupabaseRemoteOptions): Remote {
  async function ready(userId: string | null): Promise<SupabaseClient | RemoteError> {
    const client = userId ? opts.clientFor(userId) : null
    if (!client) return { ok: false, kind: 'auth', message: 'no session on this device' }
    const { data, error } = await client.auth.getSession()
    if (error) {
      // A session problem is never the row's fault: either the network is down or the user must log in again
      const c = classifyError(error, (error as { status?: number }).status)
      return c.kind === 'network' ? c : { ok: false, kind: 'auth', message: c.message }
    }
    if (!data.session) return { ok: false, kind: 'auth', message: 'session expired' }
    return client
  }

  return {
    async write(actorId, t, op, row): Promise<WriteResult> {
      try {
        const client = await ready(actorId)
        if ('ok' in client) return client

        // synced_at belongs to the server
        const { synced_at: _ignored, ...body } = row as Row & { synced_at?: unknown }
        const onConflict = t.pk.join(',')

        if (op === 'update') {
          const patch: Row = { ...body }
          for (const k of t.pk) delete patch[k]
          let q = client.from(t.name).update(patch)
          for (const k of t.pk) q = q.eq(k, row[k] as string)
          // RLS hides rows instead of raising, so an update that matched nothing must be detected here
          const { data, error, status } = await q.select(onConflict)
          if (error) return classifyError(error, status)
          if (!data || data.length === 0) {
            return { ok: false, kind: 'rejected', message: 'no row updated (not permitted or missing)' }
          }
          return { ok: true }
        }

        const { error, status } = await client
          .from(t.name)
          .upsert(body, { onConflict, ignoreDuplicates: op === 'insert' })
        return error ? classifyError(error, status) : { ok: true }
      } catch (e) {
        return { ok: false, kind: 'network', message: e instanceof Error ? e.message : String(e) }
      }
    },

    async reportClock(deviceId, clientNow): Promise<WriteResult> {
      try {
        const client = await ready(opts.pullUserId())
        if ('ok' in client) return client
        const { error, status } = await client.rpc('report_device_clock', {
          p_device_id: deviceId,
          p_client_now: clientNow,
        })
        return error ? classifyError(error, status) : { ok: true }
      } catch (e) {
        return { ok: false, kind: 'network', message: e instanceof Error ? e.message : String(e) }
      }
    },

    async runCommand(actorId, cmd): Promise<CommandResult> {
      try {
        const client = await ready(actorId)
        if ('ok' in client) return client
        const { data, error, status } = await client.rpc('run_command', { p_cmd: cmd })
        if (error) return classifyError(error, status)
        return { ok: true, result: data && typeof data === 'object' ? (data as Row) : null }
      } catch (e) {
        return { ok: false, kind: 'network', message: e instanceof Error ? e.message : String(e) }
      }
    },

    async fetchChanged(t, since, offset, limit): Promise<FetchResult> {
      try {
        const client = await ready(opts.pullUserId())
        if ('ok' in client) return client

        let q = client.from(t.name).select(t.columns ?? '*')
        if (since) q = q.gt('synced_at', since)
        q = q.order('synced_at', { ascending: true })
        for (const k of t.pk) q = q.order(k, { ascending: true })
        const { data, error, status } = await q.range(offset, offset + limit - 1)
        if (error) return classifyError(error, status)
        return { ok: true, rows: (data ?? []) as unknown as Row[] }
      } catch (e) {
        return { ok: false, kind: 'network', message: e instanceof Error ? e.message : String(e) }
      }
    },

    subscribeChanges(storeId, onEvent, onStatus): RealtimeSubscription {
      const userId = opts.pullUserId()
      const client = userId ? opts.clientFor(userId) : null
      if (!client || !storeId) {
        onStatus(false)
        return { unsubscribe: () => undefined }
      }

      let disposed = false
      const channelName = `pos-store-${storeId}-${++rtSeq}`
      let channel = client.channel(channelName)
      const filter = `store_id=eq.${storeId}`
      for (const table of REALTIME_TABLES) {
        channel = channel.on(
          'postgres_changes',
          { event: '*', schema: 'public', table, filter },
          () => {
            if (!disposed) onEvent()
          },
        )
      }

      void client.auth
        .getSession()
        .then(({ data }) => {
          if (disposed) return
          if (data.session?.access_token) {
            void client.realtime.setAuth(data.session.access_token)
          }
          channel.subscribe((status) => {
            if (!disposed) onStatus(status === 'SUBSCRIBED')
          })
        })
        .catch(() => {
          if (!disposed) onStatus(false)
        })

      return {
        unsubscribe() {
          if (disposed) return
          disposed = true
          void client.removeChannel(channel)
        },
      }
    },
  }
}
