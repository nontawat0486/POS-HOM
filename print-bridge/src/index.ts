import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import {
  DEFAULT_MAX_TICKET_AGE_MINUTES,
  DEFAULT_STUCK_PRINTING_MINUTES,
  PrintBridge,
  createSupabaseBridgeStore,
  type EnvPrinterOverrides,
} from './bridge.js'

function loadDotEnvIfPresent(): void {
  const envPath = resolve(process.cwd(), '.env')
  if (!existsSync(envPath)) return
  const raw = readFileSync(envPath, 'utf8')
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let val = trimmed.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (process.env[key] === undefined) process.env[key] = val
  }
}

function requiredEnv(name: string): string {
  const v = process.env[name]?.trim()
  if (!v) {
    console.error(`[print-bridge] Missing required env var: ${name}`)
    process.exit(1)
  }
  return v
}

function optionalPort(name: string): number | undefined {
  const raw = process.env[name]?.trim()
  if (!raw) return undefined
  const n = Number(raw)
  return Number.isInteger(n) ? n : -1
}

function optionalPositiveNumber(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

loadDotEnvIfPresent()

const supabaseUrl = requiredEnv('SUPABASE_URL')
const serviceRoleKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY')
const storeId = requiredEnv('STORE_ID')

const envOverrides: EnvPrinterOverrides = {
  kitchen: {
    host: process.env.KITCHEN_PRINTER_HOST?.trim() || undefined,
    port: optionalPort('KITCHEN_PRINTER_PORT'),
  },
  bar: {
    host: process.env.BAR_PRINTER_HOST?.trim() || undefined,
    port: optionalPort('BAR_PRINTER_PORT'),
  },
  receipt: {
    host: process.env.RECEIPT_PRINTER_HOST?.trim() || undefined,
    port: optionalPort('RECEIPT_PRINTER_PORT'),
  },
}

const client = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const bridge = new PrintBridge({
  storeId,
  store: createSupabaseBridgeStore(client),
  dryRun: process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true',
  dryRunDir: process.env.DRY_RUN_DIR?.trim() || './dry-run-output',
  cashDrawerKick: process.env.CASH_DRAWER_KICK === '1' || process.env.CASH_DRAWER_KICK === 'true',
  fontPath: process.env.PRINT_FONT_PATH?.trim() || undefined,
  maxTicketAgeMinutes: optionalPositiveNumber('MAX_TICKET_AGE_MINUTES', DEFAULT_MAX_TICKET_AGE_MINUTES),
  stuckPrintingMinutes: optionalPositiveNumber('STUCK_PRINTING_MINUTES', DEFAULT_STUCK_PRINTING_MINUTES),
  envOverrides,
})

bridge.start()
console.log(`[print-bridge] Listening for print_jobs (store=${storeId}, dryRun=${process.env.DRY_RUN === '1'})`)

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    bridge.stop()
    process.exit(0)
  })
}
