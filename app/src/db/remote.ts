import type { OutboxOp, Row } from './schema'
import type { SyncTable } from './tables'

/**
 * network:  could not reach the server, or it failed temporarily. Retry later.
 * auth:     the actor has no valid session on this device. Retry after they log in again.
 * rejected: the server refused the row (RLS, constraint, trigger). Retrying will not help.
 */
export interface RemoteError {
  ok: false
  kind: 'network' | 'auth' | 'rejected'
  message: string
}

export type WriteResult = { ok: true } | RemoteError
export type FetchResult = { ok: true; rows: Row[] } | RemoteError

export interface Remote {
  write(actorId: string, table: SyncTable, op: OutboxOp, row: Row): Promise<WriteResult>
  /** Rows with synced_at > since (all rows when since is null), oldest first, paged */
  fetchChanged(table: SyncTable, since: string | null, offset: number, limit: number): Promise<FetchResult>
}
