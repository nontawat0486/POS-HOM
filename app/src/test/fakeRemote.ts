import type { CommandResult, FetchResult, RealtimeSubscription, Remote, WriteResult } from '../db/remote'
import type { OutboxOp, Row } from '../db/schema'
import { PosDB } from '../db/schema'
import { rowKey, type SyncTable } from '../db/tables'

export interface WriteCall {
  actorId: string
  table: string
  op: OutboxOp
  row: Row
}

/**
 * In-memory stand-in for Supabase. Writes follow the same rules as the real ops
 * (upsert overwrites, insert ignores duplicates, update needs an existing row).
 */
export class FakeRemote implements Remote {
  calls: WriteCall[] = []
  fetches: { table: string; since: string | null; offset: number }[] = []
  data = new Map<string, Map<string, Row>>()
  /** Runs before each write is applied; return an error to refuse it */
  beforeWrite: (call: WriteCall, n: number) => WriteResult | undefined = () => undefined
  /** Runs after a write was applied; return an error to simulate a lost response */
  afterWrite: (call: WriteCall, n: number) => WriteResult | undefined = () => undefined
  fetchError: FetchResult | null = null

  rows(table: string): Row[] {
    return [...(this.data.get(table)?.values() ?? [])]
  }

  seed(t: SyncTable, rows: Row[]): void {
    const m = this.data.get(t.name) ?? new Map<string, Row>()
    for (const r of rows) m.set(rowKey(t, r), r)
    this.data.set(t.name, m)
  }

  async write(actorId: string, t: SyncTable, op: OutboxOp, row: Row): Promise<WriteResult> {
    const call = { actorId, table: t.name, op, row }
    this.calls.push(call)
    const n = this.calls.length
    const refused = this.beforeWrite(call, n)
    if (refused) return refused

    const m = this.data.get(t.name) ?? new Map<string, Row>()
    this.data.set(t.name, m)
    const key = rowKey(t, row)
    if (op === 'insert') {
      if (!m.has(key)) m.set(key, row)
    } else if (op === 'update') {
      const cur = m.get(key)
      if (!cur) return { ok: false, kind: 'rejected', message: 'no row updated' }
      m.set(key, { ...cur, ...row })
    } else {
      m.set(key, row)
    }
    return this.afterWrite(call, n) ?? { ok: true }
  }

  /** A command is recorded like a write (table "commands", op "command"); the hooks apply to it too */
  /** What run_command returns for a command (none by default) */
  commandResult: (cmd: Row) => Row | undefined = () => undefined

  async runCommand(actorId: string, cmd: Row): Promise<CommandResult> {
    const call = { actorId, table: 'commands', op: 'command' as const, row: cmd }
    this.calls.push(call)
    const n = this.calls.length
    const refused = this.beforeWrite(call, n)
    if (refused) return refused
    const m = this.data.get('commands') ?? new Map<string, Row>()
    this.data.set('commands', m)
    if (!m.has(String(cmd.id))) m.set(String(cmd.id), cmd)
    return this.afterWrite(call, n) ?? { ok: true, result: this.commandResult(cmd) }
  }

  clocks: { deviceId: string; clientNow: string }[] = []
  clockError: WriteResult | null = null

  async reportClock(deviceId: string, clientNow: string): Promise<WriteResult> {
    this.clocks.push({ deviceId, clientNow })
    return this.clockError ?? { ok: true }
  }

  async fetchChanged(t: SyncTable, since: string | null, offset: number, limit: number): Promise<FetchResult> {
    this.fetches.push({ table: t.name, since, offset })
    if (this.fetchError) return this.fetchError
    const all = this.rows(t.name)
      .filter((r) => since === null || Date.parse(r.synced_at as string) > Date.parse(since))
      .sort((a, b) => Date.parse(a.synced_at as string) - Date.parse(b.synced_at as string))
    return { ok: true, rows: all.slice(offset, offset + limit) }
  }

  realtimeSubs: {
    storeId: string
    onEvent: () => void
    onStatus: (connected: boolean) => void
    unsubscribed: boolean
  }[] = []

  subscribeChanges(
    storeId: string,
    onEvent: () => void,
    onStatus: (connected: boolean) => void,
  ): RealtimeSubscription {
    const entry = { storeId, onEvent, onStatus, unsubscribed: false }
    this.realtimeSubs.push(entry)
    return {
      unsubscribe() {
        entry.unsubscribed = true
      },
    }
  }
}

let n = 0
/** A fresh, empty database per test */
export function freshDb(): PosDB {
  return new PosDB(`test-${Date.now()}-${n++}`)
}

export const NETWORK_DOWN = { ok: false, kind: 'network', message: 'Failed to fetch' } as const
