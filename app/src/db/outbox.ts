import type { Remote, RemoteError } from './remote'
import type { OutboxEntry, PosDB, Row } from './schema'
import { ANY, parentRefs, rowKey, rowRef, tableByName } from './tables'

const BASE_BACKOFF_MS = 2_000
export const MAX_BACKOFF_MS = 5 * 60_000

/** 2s, 4s, 8s ... capped at 5 minutes */
export function backoffMs(tries: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, tries - 1), MAX_BACKOFF_MS)
}

export interface PushResult {
  sent: number
  /**
   * Entries set aside as "failed" during this pass: refused by the server, or held unsent
   * behind a refused entry
   */
  failed: number
  /** Set when the pass ended before the queue was empty */
  stopped?: { kind: 'waiting' } | { kind: RemoteError['kind']; actorId: string; message: string }
}

/**
 * Shown to staff on the sync issues page for an entry held behind a refused one. The refused
 * entry always has a lower seq, so it is listed above (the root seq itself is kept in blocked_by).
 */
export const HELD_MESSAGE = 'พักไว้ก่อน รอรายการด้านบนที่ส่งไม่ผ่าน'

/**
 * seq of the refused entry `head` must wait for, if any. `head` is held when an earlier failed
 * entry (refused, or itself held) changes the same row, is a row `head` points at, or belongs
 * to the same batch. Sending it anyway would fail on the missing parent, or apply half of a
 * change the server refused (e.g. a stock cut for a line that never reached "sent").
 *
 * Only entries written before `head` count, so the cause is always listed above it and a
 * retried old row never waits for a newer one. A held entry whose own cause is no longer
 * failed counts as its own cause.
 *
 * `head` is the oldest pending entry, so every entry still in the outbox with a lower seq has
 * failed (the others were sent and deleted). Each check therefore only needs the oldest entry
 * of a row, or the entry just before `head` for a batch: about one read per check, however
 * long the queue or the list of failures is.
 */
async function blockerOf(db: PosDB, head: OutboxEntry & { seq: number }): Promise<number | undefined> {
  const isEarlierFailure = (e: OutboxEntry | undefined): e is OutboxEntry & { seq: number } =>
    e !== undefined && e.status === 'failed' && e.seq !== undefined && e.seq < head.seq

  const rootOf = async (e: OutboxEntry & { seq: number }): Promise<number> => {
    if (e.blocked_by === undefined) return e.seq
    return isEarlierFailure(await db.outbox.get(e.blocked_by)) ? e.blocked_by : e.seq
  }

  // Entries written before `parents` existed (and not upgraded) fall back to the payload
  const parents = head.parents ?? (head.op === 'command' ? [] : parentRefs(tableByName(head.table), head.row))
  for (const ref of [rowRef(head.table, head.key), ...parents]) {
    const [table, key] = splitRowRef(ref)
    const hit =
      key === ANY
        ? // Parent unknown (old queue entries only): any earlier failure in that table counts
          await db.outbox
            .where('seq')
            .below(head.seq)
            .filter((e) => table === ANY || e.table === table)
            .first()
        : await db.outbox.where('[table+key]').equals([table, key]).first()
    if (isEarlierFailure(hit)) return rootOf(hit)
  }

  if (head.batch) {
    // A batch is written in one transaction, so its entries have consecutive seqs: an earlier
    // entry of the batch still in the outbox is the one right before head
    const prev = await db.outbox.where('seq').below(head.seq).last()
    if (prev?.batch === head.batch && isEarlierFailure(prev)) return rootOf(prev)
  }

  // An earlier failed command whose optimistic touches overlap what this entry reads or modifies
  const touchNeed = new Set([rowRef(head.table, head.key), ...parents, ...(head.touches ?? [])])
  const failedCmd = await db.outbox
    .where('status')
    .equals('failed')
    .filter(
      (e) =>
        e.seq !== undefined &&
        e.seq < head.seq &&
        e.op === 'command' &&
        (e.touches ?? []).some((t) => touchNeed.has(t)),
    )
    .first()
  if (failedCmd && failedCmd.seq !== undefined) return rootOf({ ...failedCmd, seq: failedCmd.seq })
  return undefined
}

/**
 * A command the server refused (or that is held behind a refused entry) changed nothing there,
 * so its changes on this tablet are taken back: the rows it changed get their old copy, the rows
 * it added are removed, and the next pull brings the server's rows (BILL_LIFECYCLE 5.4).
 * Runs once per entry (undo is cleared in the same transaction). Not a command: nothing to do.
 */
export async function undoCommand(db: PosDB, seq: number): Promise<void> {
  const peek = await db.outbox.get(seq)
  if (peek?.op !== 'command' || !peek.undo) return
  const tables = [...new Set([...peek.undo.put.map((p) => p.table), ...peek.undo.del.map((d) => d.table)])]
  await db.transaction('rw', [db.outbox, ...tables.map((t) => db.table(t))], async () => {
    const e = await db.outbox.get(seq)
    if (e?.op !== 'command' || !e.undo) return
    const earlierRestored = new Set<string>()
    const failedCmds = await db.outbox
      .where('status')
      .equals('failed')
      .filter((x) => x.seq !== undefined && x.seq < seq && x.op === 'command' && x.undo === undefined)
      .toArray()
    for (const fc of failedCmds) {
      for (const ref of fc.touches ?? []) earlierRestored.add(ref)
    }
    for (const d of e.undo.del) {
      const t = tableByName(d.table)
      await db.table(d.table).delete(t.pk.length === 1 ? d.key : d.key.split('|'))
    }
    for (const p of e.undo.put) {
      const ref = rowRef(p.table, rowKey(tableByName(p.table), p.row))
      if (!earlierRestored.has(ref)) await db.table(p.table).put(p.row)
    }
    await db.outbox.update(seq, { undo: undefined })
  })
}

/**
 * Ids of the rows a command created on the server, by table, from what run_command returned.
 * Undefined for a table means the result does not say (an older result): keep those rows.
 */
function createdByServer(result: Row | null | undefined): Record<string, Set<string>> {
  const out: Record<string, Set<string>> = {}
  if (!result) return out
  if (Array.isArray(result.refund_ids)) out.payments = new Set(result.refund_ids.map(String))
  else if (Array.isArray(result.payment_ids)) out.payments = new Set(result.payment_ids.map(String))
  const movIds = Array.isArray(result.movement_ids)
    ? result.movement_ids
    : Array.isArray(result.return_movement_ids)
      ? result.return_movement_ids
      : null
  if (movIds) out.stock_movements = new Set(movIds.map(String))
  return out
}

/**
 * A command the server ran: its outbox entry goes, and so do the rows this tablet added for it
 * (undo.del) that the server did not create. Q7: a second void_bill of the same bill succeeds
 * without a refund (refund_ids []), so this tablet's own refunds would never be replaced by a pull
 * and would count the refund twice. The server's rows arrive with the next pull.
 */
export async function settleCommand(db: PosDB, seq: number, result: Row | null | undefined): Promise<void> {
  const peek = await db.outbox.get(seq)
  const created = createdByServer(result)
  const drop = (peek?.undo?.del ?? []).filter((d) => created[d.table] !== undefined && !created[d.table]!.has(d.key))
  const tables = [...new Set(drop.map((d) => d.table))]
  await db.transaction('rw', [db.outbox, ...tables.map((t) => db.table(t))], async () => {
    for (const d of drop) {
      const t = tableByName(d.table)
      await db.table(d.table).delete(t.pk.length === 1 ? d.key : d.key.split('|'))
    }
    await db.outbox.delete(seq)
  })
}

function splitRowRef(ref: string): [string, string] {
  const i = ref.indexOf('|')
  return [ref.slice(0, i), ref.slice(i + 1)]
}
/**
 * Sends pending entries strictly in the order they were written. Later rows often depend on
 * earlier ones (a payment needs its order), so a temporary failure stops the whole pass
 * instead of skipping ahead. A row the server refuses for good is set aside as "failed";
 * rows that depend on it are set aside with it (blocked_by) and the rest of the queue goes on.
 */
export async function pushOutbox(db: PosDB, remote: Remote, now: number = Date.now()): Promise<PushResult> {
  let sent = 0
  let failed = 0

  for (;;) {
    // Pick the head and decide whether to hold it in one transaction, reading the failed entries
    // fresh each time: a "retry" pressed during the pass is then seen at once, never half-way
    const next = await db.transaction('rw', db.outbox, async () => {
      // The status index is ordered by primary key within one status, so this is the oldest entry
      const head = await db.outbox.where('status').equals('pending').first()
      if (!head || head.seq === undefined) return null
      const root = await blockerOf(db, { ...head, seq: head.seq })
      if (root === undefined) return { ...head, seq: head.seq }
      await db.outbox.update(head.seq, { status: 'failed', blocked_by: root, last_error: HELD_MESSAGE })
      return head.seq
    })
    if (next === null) return { sent, failed }
    if (typeof next === 'number') {
      // A held command will not run now: its changes come off this tablet (BILL_LIFECYCLE 5.4)
      await undoCommand(db, next)
      failed++
      continue
    }
    const head = next

    if (head.next_try_at > now) return { sent, failed, stopped: { kind: 'waiting' } }

    let res
    try {
      res =
        head.op === 'command'
          ? await remote.runCommand(head.actor_id, head.row)
          : await remote.write(head.actor_id, tableByName(head.table), head.op, head.row)
    } catch (e) {
      res = { ok: false, kind: 'network', message: e instanceof Error ? e.message : String(e) } as const
    }

    if (res.ok) {
      if (head.op === 'command') await settleCommand(db, head.seq, 'result' in res ? (res.result as Row | null | undefined) : undefined)
      else await db.outbox.delete(head.seq)
      sent++
      continue
    }
    if (res.kind === 'rejected') {
      await db.outbox.update(head.seq, { status: 'failed', last_error: res.message })
      await undoCommand(db, head.seq)
      failed++
      continue
    }
    const tries = head.tries + 1
    await db.outbox.update(head.seq, { tries, next_try_at: now + backoffMs(tries), last_error: res.message })
    return { sent, failed, stopped: { kind: res.kind, actorId: head.actor_id, message: res.message } }
  }
}

/**
 * Put refused entries back in the queue: all of them, or one together with the entries held
 * behind it. They are resent in their original order; anything still depending on a refused
 * entry is held again.
 */
export async function retryFailed(db: PosDB, seq?: number): Promise<void> {
  const patch = { status: 'pending' as const, tries: 0, next_try_at: 0, blocked_by: undefined }
  const failed = db.outbox.where('status').equals('failed')
  if (seq === undefined) await failed.modify(patch)
  else await failed.and((e) => e.seq === seq || e.blocked_by === seq).modify(patch)
}

/** Send waiting entries on the next pass, e.g. right after a user logs in again */
export async function clearBackoff(db: PosDB): Promise<void> {
  await db.outbox.where('status').equals('pending').modify({ next_try_at: 0 })
}
