import { pushOutbox } from './outbox'
import { pullAll } from './pull'
import type { Remote, RemoteError } from './remote'
import type { DeviceInfo, PosDB } from './schema'

/** Send this tablet's clock to the server (needs a registered device and a logged-in user) */
export async function reportDeviceClock(db: PosDB, remote: Remote, now: number = Date.now()): Promise<boolean> {
  const device = (await db.meta.get('device'))?.value as DeviceInfo | undefined
  if (!device?.id) return false
  try {
    return (await remote.reportClock(device.id, new Date(now).toISOString())).ok
  } catch {
    return false
  }
}

export interface SyncStatus {
  running: boolean
  /** Epoch ms of the last pass in which both push and pull finished */
  lastSyncAt: number | null
  /** Why the last pass did not finish; null when it did */
  problem: { kind: RemoteError['kind']; message: string; actorId?: string } | null
}

export interface SyncEngineOptions {
  isOnline: () => boolean
  /** Pull needs a logged-in user; skip it while the tablet is locked */
  canPull: () => boolean
  /** Active user whose session pull uses, so an auth error names who must log in again */
  pullUserId?: () => string | null
  intervalMs?: number
}

export class SyncEngine {
  private status: SyncStatus = { running: false, lastSyncAt: null, problem: null }
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  private kickTimer: ReturnType<typeof setTimeout> | null = null
  private runAgain = false

  constructor(
    private db: PosDB,
    private remote: Remote,
    private opts: SyncEngineOptions,
  ) {}

  getStatus = (): SyncStatus => this.status

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.runOnce(), this.opts.intervalMs ?? 15_000)
    void this.runOnce()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.kickTimer) clearTimeout(this.kickTimer)
    this.timer = null
    this.kickTimer = null
  }

  /** Ask for a pass soon (after a local write, on reconnect, after login) */
  kick(): void {
    if (this.kickTimer) return
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null
      void this.runOnce()
    }, 250)
  }

  async runOnce(): Promise<void> {
    if (this.status.running) {
      this.runAgain = true
      return
    }
    if (!this.opts.isOnline()) return
    this.set({ running: true })
    let problem: SyncStatus['problem'] = null
    try {
      // Clock report first, so a conflict found by this push compares against a fresh offset.
      // It never blocks the sync.
      if (this.opts.canPull()) await reportDeviceClock(this.db, this.remote)
      const pushed = await pushOutbox(this.db, this.remote)
      if (pushed.stopped && pushed.stopped.kind !== 'waiting') problem = pushed.stopped

      // With the network down there is no point trying to pull as well
      if (problem?.kind !== 'network' && this.opts.canPull()) {
        const pullActor = this.opts.pullUserId?.() ?? undefined
        const pulled = await pullAll(this.db, this.remote)
        if (!pulled.ok && !problem) {
          problem = {
            kind: pulled.kind,
            message: pulled.message,
            ...(pulled.kind === 'auth' && pullActor ? { actorId: pullActor } : {}),
          }
        }
      }
    } catch (e) {
      problem = { kind: 'network', message: e instanceof Error ? e.message : String(e) }
    }
    this.set({
      running: false,
      problem,
      lastSyncAt: problem ? this.status.lastSyncAt : Date.now(),
    })
    if (this.runAgain) {
      this.runAgain = false
      this.kick()
    }
  }

  private set(patch: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...patch }
    for (const fn of this.listeners) fn()
  }
}
