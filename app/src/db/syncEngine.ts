import { pushOutbox } from './outbox'
import { pullAll } from './pull'
import type { RealtimeState, RealtimeSubscription, Remote, RemoteError } from './remote'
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
  /** Connection state for automatic updates ('live' = Realtime active, 'polling' = 15s fallback, 'offline' = no network) */
  realtime: RealtimeState
}

export interface SyncEngineOptions {
  isOnline: () => boolean
  /** Pull needs a logged-in user; skip it while the tablet is locked */
  canPull: () => boolean
  /** Active user whose session pull uses, so an auth error names who must log in again */
  pullUserId?: () => string | null
  /** Active store id for scoping Realtime postgres_changes subscriptions */
  storeId?: () => string | null
  intervalMs?: number
  realtimeDebounceMs?: number
}

export class SyncEngine {
  private status: SyncStatus
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  private kickTimer: ReturnType<typeof setTimeout> | null = null
  private realtimeTimer: ReturnType<typeof setTimeout> | null = null
  private realtimeSub: RealtimeSubscription | null = null
  private realtimeKey: string | null = null
  private started = false
  private runAgain = false

  constructor(
    private db: PosDB,
    private remote: Remote,
    private opts: SyncEngineOptions,
  ) {
    this.status = {
      running: false,
      lastSyncAt: null,
      problem: null,
      realtime: opts.isOnline() ? 'polling' : 'offline',
    }
  }

  getStatus = (): SyncStatus => this.status

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  start(): void {
    if (this.timer) return
    this.started = true
    this.timer = setInterval(() => void this.runOnce(), this.opts.intervalMs ?? 15_000)
    this.refreshRealtime()
    void this.runOnce()
  }

  stop(): void {
    this.started = false
    if (this.timer) clearInterval(this.timer)
    if (this.kickTimer) clearTimeout(this.kickTimer)
    this.timer = null
    this.kickTimer = null
    this.teardownRealtime()
    const nextRt: RealtimeState = this.opts.isOnline() ? 'polling' : 'offline'
    if (this.status.realtime !== nextRt) this.set({ realtime: nextRt })
  }

  /** Re-evaluate Realtime subscription after login/lock/user-switch or network status change. */
  refreshRealtime(): void {
    const online = this.opts.isOnline()
    const storeId = this.opts.storeId?.() ?? null
    const userId = this.opts.pullUserId?.() ?? null
    if (!this.started || !online || !this.opts.canPull() || !storeId || !this.remote.subscribeChanges) {
      this.teardownRealtime()
      const nextRt: RealtimeState = online ? 'polling' : 'offline'
      if (this.status.realtime !== nextRt) this.set({ realtime: nextRt })
      return
    }

    const key = `${userId ?? ''}|${storeId}`
    if (this.realtimeSub && this.realtimeKey === key) return

    this.teardownRealtime()
    this.realtimeKey = key
    if (this.status.realtime !== 'polling') this.set({ realtime: 'polling' })

    const debounceMs = this.opts.realtimeDebounceMs ?? 300
    const sub = this.remote.subscribeChanges(
      storeId,
      () => {
        if (!this.started || this.realtimeKey !== key) return
        if (this.realtimeTimer) clearTimeout(this.realtimeTimer)
        this.realtimeTimer = setTimeout(() => {
          this.realtimeTimer = null
          if (this.started && this.opts.isOnline() && this.opts.canPull()) {
            this.kick()
          }
        }, debounceMs)
      },
      (connected) => {
        if (!this.started || this.realtimeKey !== key) return
        const nextRt: RealtimeState = !this.opts.isOnline() ? 'offline' : connected ? 'live' : 'polling'
        if (this.status.realtime !== nextRt) this.set({ realtime: nextRt })
      },
    )
    if (this.realtimeKey !== key || !this.started) {
      sub.unsubscribe()
      return
    }
    this.realtimeSub = sub
  }

  private teardownRealtime(): void {
    if (this.realtimeTimer) {
      clearTimeout(this.realtimeTimer)
      this.realtimeTimer = null
    }
    this.realtimeKey = null
    if (this.realtimeSub) {
      const sub = this.realtimeSub
      this.realtimeSub = null
      sub.unsubscribe()
    }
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
    if (!this.opts.isOnline()) {
      this.teardownRealtime()
      if (this.status.realtime !== 'offline') this.set({ realtime: 'offline' })
      return
    }
    if (this.status.realtime === 'offline') {
      this.refreshRealtime()
    }
    if (this.status.running) {
      this.runAgain = true
      return
    }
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
