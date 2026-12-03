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
/** `result` is what run_command returned (e.g. void_bill: refund_ids, duplicate) */
export type CommandResult = { ok: true; result?: Row | null } | RemoteError
export type FetchResult = { ok: true; rows: Row[] } | RemoteError
export type RealtimeState = 'live' | 'polling' | 'offline'

export interface RealtimeSubscription {
  unsubscribe(): void
}

export interface Remote {
  write(actorId: string, table: SyncTable, op: OutboxOp, row: Row): Promise<WriteResult>
  /** Rows with synced_at > since (all rows when since is null), oldest first, paged */
  fetchChanged(table: SyncTable, since: string | null, offset: number, limit: number): Promise<FetchResult>
  /**
   * Tell the server this tablet's clock (0005). The server keeps the difference to its own time,
   * which the owner's review screen uses to warn about a wrong tablet clock.
   */
  reportClock(deviceId: string, clientNow: string): Promise<WriteResult>
  /**
   * Run one command (0007 run_command) with the session of the user who made it. The server does
   * every step in one transaction; a resend of the same command id returns the stored result.
   */
  runCommand(actorId: string, cmd: Row): Promise<CommandResult>
  /**
   * Subscribe to server-side change notifications for the active store so KDS and other tablets
   * pull promptly instead of waiting for the polling interval.
   */
  subscribeChanges?(
    storeId: string,
    onEvent: () => void,
    onStatus: (connected: boolean) => void,
  ): RealtimeSubscription
}
