import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildEscPosPrintPayload, sendTcp9100 } from './escpos.js'
import { renderJobToRaster, type PrintJobRecord } from './raster.js'

export type StationTarget = 'kitchen' | 'bar' | 'receipt'

const STATIONS: readonly StationTarget[] = ['kitchen', 'bar', 'receipt']
export const DEFAULT_MAX_TICKET_AGE_MINUTES = 15
export const DEFAULT_STUCK_PRINTING_MINUTES = 2
export const DEFAULT_MAX_TCP_RETRIES = 2
export const DEFAULT_RETRY_DELAY_MS = 300
export const STALE_TICKET_REASON = 'ใบสั่งเก่าเกินกำหนด'
export const STUCK_PRINTING_REASON = 'การพิมพ์ค้างเกินกำหนด กรุณาตรวจสอบเครื่องพิมพ์'

export interface PrinterTarget {
  host: string
  port: number
}

export interface StoreKdsConfig {
  kitchen?: { mode?: string; printer_host?: string; printer_port?: number }
  bar?: { mode?: string; printer_host?: string; printer_port?: number }
  receipt?: { enabled?: boolean; printer_host?: string; printer_port?: number }
}

export interface EnvPrinterOverrides {
  kitchen?: Partial<PrinterTarget>
  bar?: Partial<PrinterTarget>
  receipt?: Partial<PrinterTarget>
}

export interface BridgeStore {
  getStoreConfig(storeId: string): Promise<StoreKdsConfig | null>
  listPendingJobs(storeId: string): Promise<PrintJobRecord[]>
  listPrintingJobs?(storeId: string): Promise<PrintJobRecord[]>
  claimJob(storeId: string, jobId: string): Promise<boolean>
  markPrinted(jobId: string, printedAtIso: string): Promise<void>
  markFailed(jobId: string, errorMessage: string): Promise<void>
  subscribePendingJobs?(storeId: string, onEvent: () => void): () => void
}

export interface PrintBridgeOptions {
  storeId: string
  store: BridgeStore
  sendTcp?: (host: string, port: number, data: Buffer) => Promise<void>
  dryRun?: boolean
  dryRunDir?: string
  cashDrawerKick?: boolean
  fontPath?: string
  envOverrides?: EnvPrinterOverrides
  pollIntervalMs?: number
  maxTicketAgeMinutes?: number
  stuckPrintingMinutes?: number
  maxTcpRetries?: number
  retryDelayMs?: number
  now?: () => number
  logger?: { info: (msg: string) => void; error: (msg: string) => void }
}

export function jobStation(job: Pick<PrintJobRecord, 'kind' | 'station' | 'payload'>): StationTarget {
  const s = job.station ?? job.payload?.station
  if (s === 'kitchen' || s === 'bar' || s === 'receipt') return s
  if (job.kind === 'bar_ticket') return 'bar'
  if (job.kind === 'kitchen_ticket') return 'kitchen'
  return 'receipt'
}

const LOCAL_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.local$/i

export function isAllowedPrinterHost(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (m) {
    const octets = m.slice(1, 5)
    const nums = octets.map(Number)
    if (octets.some((o, i) => String(nums[i]) !== o || nums[i]! < 0 || nums[i]! > 255)) return false
    const [a, b, c, d] = nums as [number, number, number, number]
    if (a === 10) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    return a === 127 && b === 0 && c === 0 && d === 1
  }
  return LOCAL_HOST_RE.test(host)
}

export function resolvePrinterTarget(
  job: Pick<PrintJobRecord, 'kind' | 'station' | 'payload'>,
  config: StoreKdsConfig | null,
  envOverrides?: EnvPrinterOverrides,
): PrinterTarget {
  const station = jobStation(job)
  const envHost = envOverrides?.[station]?.host?.trim() ?? ''
  const envPort = envOverrides?.[station]?.port

  const cfgStation = config?.[station]
  const cfgHost = typeof cfgStation?.printer_host === 'string' ? cfgStation.printer_host.trim() : ''
  const cfgPort = cfgStation?.printer_port

  // Never trust job.payload.printer_host or printer_port (SSRF prevention, even for kind = 'test')
  const host = envHost || cfgHost
  if (!host) {
    throw new Error(`ไม่ได้ตั้งค่าที่อยู่เครื่องพิมพ์สำหรับสถานี ${station}`)
  }
  if (!isAllowedPrinterHost(host)) {
    throw new Error(`ที่อยู่เครื่องพิมพ์ไม่อยู่ในวงเครือข่ายร้านสำหรับสถานี ${station} (${host})`)
  }

  const rawPort = envHost
    ? (envPort ?? 9100)
    : envPort !== undefined
      ? envPort
      : cfgPort === undefined || cfgPort === null || String(cfgPort).trim() === ''
        ? 9100
        : Number(cfgPort)
  if (rawPort !== 9100) {
    throw new Error(`พอร์ตเครื่องพิมพ์สถานี ${station} ต้องเป็น 9100 เท่านั้น`)
  }
  return { host, port: 9100 }
}

function jobTimestampMs(job: PrintJobRecord, fallback?: unknown): number | null {
  const rawTs =
    typeof job.synced_at === 'string' && job.synced_at
      ? job.synced_at
      : typeof job.created_at === 'string' && job.created_at
        ? job.created_at
        : typeof fallback === 'string' && fallback
          ? fallback
          : null
  if (!rawTs) return null
  const ts = Date.parse(rawTs)
  return Number.isFinite(ts) ? ts : null
}

function isTicketStale(job: PrintJobRecord, nowMs: number, maxAgeMinutes: number): boolean {
  if (job.kind !== 'kitchen_ticket' && job.kind !== 'bar_ticket') return false
  if (!Number.isFinite(maxAgeMinutes) || maxAgeMinutes <= 0) return false
  const ts = jobTimestampMs(job, job.payload?.sent_at)
  return ts !== null && nowMs - ts > maxAgeMinutes * 60_000
}

function shouldKickDrawer(job: PrintJobRecord, enabled: boolean): boolean {
  if (!enabled || job.kind !== 'receipt') return false
  if (job.payload?.status === 'voided' || job.payload?.status === 'cancelled') return false
  const payments = Array.isArray(job.payload?.payments) ? (job.payload.payments as Record<string, unknown>[]) : []
  return payments.some((p) => p.method === 'cash' && p.kind !== 'refund')
}

export class PrintBridge {
  private timer: ReturnType<typeof setInterval> | null = null
  private unsubRealtime: (() => void) | null = null
  private stopped = false
  private recovering = false
  private stationRunning: Record<StationTarget, boolean> = { kitchen: false, bar: false, receipt: false }
  private stationRunAgain: Record<StationTarget, boolean> = { kitchen: false, bar: false, receipt: false }
  private recentlyPrinted = new Set<string>()
  private activeJobIds = new Set<string>()
  private sendTcp: (host: string, port: number, data: Buffer) => Promise<void>
  private log: { info: (msg: string) => void; error: (msg: string) => void }
  private maxTicketAgeMinutes: number
  private stuckPrintingMinutes: number
  private maxTcpRetries: number
  private retryDelayMs: number
  private now: () => number

  constructor(private opts: PrintBridgeOptions) {
    this.sendTcp = opts.sendTcp ?? ((host, port, data) => sendTcp9100(host, port, data))
    this.log = opts.logger ?? {
      info: (m) => console.log(`[print-bridge] ${m}`),
      error: (m) => console.error(`[print-bridge] ${m}`),
    }
    this.maxTicketAgeMinutes = opts.maxTicketAgeMinutes ?? DEFAULT_MAX_TICKET_AGE_MINUTES
    this.stuckPrintingMinutes = opts.stuckPrintingMinutes ?? DEFAULT_STUCK_PRINTING_MINUTES
    this.maxTcpRetries = Math.max(0, opts.maxTcpRetries ?? DEFAULT_MAX_TCP_RETRIES)
    this.retryDelayMs = Math.max(0, opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS)
    this.now = opts.now ?? Date.now
  }

  start(): void {
    if (this.timer) return
    this.stopped = false
    const runSafe = () => {
      void this.processOnce().catch((err) => {
        this.log.error(`Poll failed: ${err instanceof Error ? err.message : String(err)}`)
      })
    }
    const interval = this.opts.pollIntervalMs ?? 5_000
    this.timer = setInterval(runSafe, interval)
    if (this.opts.store.subscribePendingJobs) {
      this.unsubRealtime = this.opts.store.subscribePendingJobs(this.opts.storeId, runSafe)
    }
    runSafe()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.unsubRealtime) {
      this.unsubRealtime()
      this.unsubRealtime = null
    }
  }

  private async sendWithRetry(host: string, port: number, data: Buffer): Promise<void> {
    let lastErr: unknown
    for (let attempt = 0; attempt <= this.maxTcpRetries; attempt++) {
      try {
        await this.sendTcp(host, port, data)
        return
      } catch (err) {
        lastErr = err
        if (attempt < this.maxTcpRetries && this.retryDelayMs > 0) {
          await new Promise((r) => setTimeout(r, this.retryDelayMs))
        }
      }
    }
    throw lastErr
  }

  private async processStationOnce(station: StationTarget): Promise<void> {
    const [config, pending] = await Promise.all([
      this.opts.store.getStoreConfig(this.opts.storeId),
      this.opts.store.listPendingJobs(this.opts.storeId),
    ])
    await this.processStationJobs(
      station,
      pending.filter((job) => jobStation(job) === station),
      config,
    )
  }

  private async processStationJobs(
    station: StationTarget,
    jobs: PrintJobRecord[],
    config: StoreKdsConfig | null,
  ): Promise<{ printed: number; failed: number }> {
    if (this.stationRunning[station]) {
      if (jobs.length > 0) this.stationRunAgain[station] = true
      return { printed: 0, failed: 0 }
    }
    if (jobs.length === 0) return { printed: 0, failed: 0 }

    this.stationRunning[station] = true
    let printed = 0
    let failed = 0
    try {
      for (const job of jobs) {
        if (this.recentlyPrinted.has(job.id)) continue

        let claimed = false
        try {
          claimed = await this.opts.store.claimJob(this.opts.storeId, job.id)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          this.log.error(`Failed to claim ${job.id} (${job.kind}): ${message}`)
          continue
        }
        if (!claimed) continue

        this.activeJobIds.add(job.id)
        try {
          if (isTicketStale(job, this.now(), this.maxTicketAgeMinutes)) {
            this.log.error(`Skipped stale ${job.id} (${job.kind}): ${STALE_TICKET_REASON}`)
            await this.opts.store.markFailed(job.id, STALE_TICKET_REASON).catch((e) => {
              this.log.error(`Unable to mark stale job failed (${job.id}): ${e instanceof Error ? e.message : String(e)}`)
            })
            failed++
            continue
          }

          try {
            const { png, bitmap } = renderJobToRaster(job, { fontPath: this.opts.fontPath })
            const escposBuf = buildEscPosPrintPayload(bitmap, {
              cashDrawerKick: shouldKickDrawer(job, Boolean(this.opts.cashDrawerKick)),
            })

            if (this.opts.dryRun) {
              const dir = this.opts.dryRunDir ?? './dry-run-output'
              await mkdir(dir, { recursive: true })
              const base = `${job.id}-${job.kind}`
              await Promise.all([
                writeFile(join(dir, `${base}.png`), png),
                writeFile(join(dir, `${base}.bin`), escposBuf),
              ])
              this.log.info(`DRY_RUN saved ${base}.png & ${base}.bin`)
            } else {
              const target = resolvePrinterTarget(job, config, this.opts.envOverrides)
              await this.sendWithRetry(target.host, target.port, escposBuf)
              this.log.info(`Printed ${job.id} (${job.kind}) -> ${target.host}:${target.port}`)
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            this.log.error(`Failed ${job.id} (${job.kind}): ${message}`)
            await this.opts.store.markFailed(job.id, message).catch((e) => {
              this.log.error(`Unable to mark job failed (${job.id}): ${e instanceof Error ? e.message : String(e)}`)
            })
            failed++
            continue
          }

          // Print succeeded: track locally and update DB; never mark failed if DB status update fails
          if (this.recentlyPrinted.size >= 500) this.recentlyPrinted.clear()
          this.recentlyPrinted.add(job.id)
          printed++
          try {
            await this.opts.store.markPrinted(job.id, new Date(this.now()).toISOString())
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            this.log.error(`Printed ${job.id} (${job.kind}) but failed to mark printed: ${message}`)
          }
        } finally {
          this.activeJobIds.delete(job.id)
        }
      }
    } finally {
      this.stationRunning[station] = false
      if (this.stationRunAgain[station] && !this.stopped) {
        this.stationRunAgain[station] = false
        void this.processStationOnce(station).catch((err) => {
          this.log.error(`Station ${station} follow-up failed: ${err instanceof Error ? err.message : String(err)}`)
        })
      }
    }
    return { printed, failed }
  }

  async recoverStuckPrintingJobs(): Promise<number> {
    if (this.recovering || !this.opts.store.listPrintingJobs) return 0
    if (!Number.isFinite(this.stuckPrintingMinutes) || this.stuckPrintingMinutes <= 0) return 0
    this.recovering = true
    let recovered = 0
    try {
      const printing = await this.opts.store.listPrintingJobs(this.opts.storeId)
      const nowMs = this.now()
      const maxMs = this.stuckPrintingMinutes * 60_000
      for (const job of printing) {
        if (this.activeJobIds.has(job.id)) continue
        const ts = jobTimestampMs(job)
        if (ts === null || nowMs - ts <= maxMs) continue
        this.log.error(`Recovered stuck printing job ${job.id} (${job.kind}): ${STUCK_PRINTING_REASON}`)
        try {
          await this.opts.store.markFailed(job.id, STUCK_PRINTING_REASON)
          recovered++
        } catch (err) {
          this.log.error(
            `Unable to mark stuck job failed (${job.id}): ${err instanceof Error ? err.message : String(err)}`,
          )
        }
      }
    } finally {
      this.recovering = false
    }
    return recovered
  }

  async processOnce(): Promise<{ printed: number; failed: number }> {
    let stuckFailed = 0
    try {
      stuckFailed = await this.recoverStuckPrintingJobs()
    } catch (err) {
      this.log.error(`Stuck job recovery failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    const [config, pending] = await Promise.all([
      this.opts.store.getStoreConfig(this.opts.storeId),
      this.opts.store.listPendingJobs(this.opts.storeId),
    ])
    const results = await Promise.all(
      STATIONS.map((station) =>
        this.processStationJobs(
          station,
          pending.filter((job) => jobStation(job) === station),
          config,
        ),
      ),
    )
    return results.reduce(
      (acc, r) => ({ printed: acc.printed + r.printed, failed: acc.failed + r.failed }),
      { printed: 0, failed: stuckFailed },
    )
  }
}

export function createSupabaseBridgeStore(client: SupabaseClient): BridgeStore {
  async function listJobsByStatus(storeId: string, status: 'pending' | 'printing'): Promise<PrintJobRecord[]> {
    const { data, error } = await client
      .from('print_jobs')
      .select('id, store_id, kind, station, order_id, payload, status, created_at, synced_at')
      .eq('store_id', storeId)
      .eq('status', status)
      .is('deleted_at', null)
      .order('created_at', { ascending: true })
      .limit(50)
    if (error) throw new Error(`Failed to list ${status} print_jobs: ${error.message}`)
    return (data ?? []) as PrintJobRecord[]
  }

  return {
    async getStoreConfig(storeId) {
      const { data, error } = await client
        .from('stores')
        .select('kds_config')
        .eq('id', storeId)
        .maybeSingle()
      if (error) throw new Error(`Failed to fetch store config: ${error.message}`)
      return (data?.kds_config as StoreKdsConfig | null) ?? null
    },

    listPendingJobs(storeId) {
      return listJobsByStatus(storeId, 'pending')
    },

    listPrintingJobs(storeId) {
      return listJobsByStatus(storeId, 'printing')
    },

    async claimJob(storeId, jobId) {
      const { data, error } = await client
        .from('print_jobs')
        .update({ status: 'printing' })
        .eq('id', jobId)
        .eq('store_id', storeId)
        .eq('status', 'pending')
        .is('deleted_at', null)
        .select('id')
        .maybeSingle()
      if (error) throw new Error(`Failed to claim print job: ${error.message}`)
      return Boolean(data?.id)
    },

    async markPrinted(jobId, printedAtIso) {
      const { error } = await client
        .from('print_jobs')
        .update({ status: 'printed', printed_at: printedAtIso, error: null })
        .eq('id', jobId)
      if (error) throw new Error(`Failed to mark print job printed: ${error.message}`)
    },

    async markFailed(jobId, errorMessage) {
      const { error } = await client
        .from('print_jobs')
        .update({ status: 'failed', error: errorMessage.slice(0, 500) })
        .eq('id', jobId)
        .eq('status', 'printing')
      if (error) throw new Error(`Failed to mark print job failed: ${error.message}`)
    },

    subscribePendingJobs(storeId, onEvent) {
      const channel = client
        .channel(`print-bridge-${storeId}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'print_jobs',
            filter: `store_id=eq.${storeId}`,
          },
          () => onEvent(),
        )
        .subscribe()
      return () => {
        void client.removeChannel(channel)
      }
    },
  }
}
