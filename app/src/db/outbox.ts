import type { Remote, RemoteError } from './remote'
import type { PosDB } from './schema'
import { tableByName } from './tables'

const BASE_BACKOFF_MS = 2_000
export const MAX_BACKOFF_MS = 5 * 60_000

/** 2s, 4s, 8s ... capped at 5 minutes */
export function backoffMs(tries: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, tries - 1), MAX_BACKOFF_MS)
}

export interface PushResult {
  sent: number
  /** Entries the server refused during this pass (now in status "failed") */
  failed: number
  /** Set when the pass ended before the queue was empty */
  stopped?: { kind: 'waiting' } | { kind: RemoteError['kind']; actorId: string; message: string }
}

/**
 * Sends pending entries strictly in the order they were written. Later rows often depend on
 * earlier ones (a payment needs its order), so a temporary failure stops the whole pass
 * instead of skipping ahead. Only a row the server refuses for good is set aside as "failed".
 */
export async function pushOutbox(db: PosDB, remote: Remote, now: number = Date.now()): Promise<PushResult> {
  let sent = 0
  let failed = 0
  for (;;) {
    // The status index is ordered by primary key within one status, so this is the oldest entry
    const head = await db.outbox.where('status').equals('pending').first()
    if (!head || head.seq === undefined) return { sent, failed }
    if (head.next_try_at > now) return { sent, failed, stopped: { kind: 'waiting' } }

    let res
    try {
      res = await remote.write(head.actor_id, tableByName(head.table), head.op, head.row)
    } catch (e) {
      res = { ok: false, kind: 'network', message: e instanceof Error ? e.message : String(e) } as const
    }

    if (res.ok) {
      await db.outbox.delete(head.seq)
      sent++
      continue
    }
    if (res.kind === 'rejected') {
      await db.outbox.update(head.seq, { status: 'failed', last_error: res.message })
      failed++
      continue
    }
    const tries = head.tries + 1
    await db.outbox.update(head.seq, { tries, next_try_at: now + backoffMs(tries), last_error: res.message })
    return { sent, failed, stopped: { kind: res.kind, actorId: head.actor_id, message: res.message } }
  }
}

/** Put refused entries back in the queue (all of them, or one) */
export async function retryFailed(db: PosDB, seq?: number): Promise<void> {
  const patch = { status: 'pending' as const, tries: 0, next_try_at: 0 }
  if (seq !== undefined) await db.outbox.update(seq, patch)
  else await db.outbox.where('status').equals('failed').modify(patch)
}

/** Send waiting entries on the next pass, e.g. right after a user logs in again */
export async function clearBackoff(db: PosDB): Promise<void> {
  await db.outbox.where('status').equals('pending').modify({ next_try_at: 0 })
}
