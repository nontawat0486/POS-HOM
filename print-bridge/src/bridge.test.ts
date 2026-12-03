import type { SupabaseClient } from '@supabase/supabase-js'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  PrintBridge,
  STALE_TICKET_REASON,
  STUCK_PRINTING_REASON,
  createSupabaseBridgeStore,
  isAllowedPrinterHost,
  jobStation,
  resolvePrinterTarget,
  type BridgeStore,
  type StoreKdsConfig,
} from './bridge.js'
import {
  ESC_CUT_PARTIAL,
  ESC_DRAWER_KICK,
  ESC_INIT,
  PRINTER_WIDTH_PX,
  buildEscPosPrintPayload,
  encodeRasterGsV0,
  sendTcp9100,
} from './escpos.js'
import { buildJobSvg, renderJobToRaster, rgbaToMonochromeBitmap, wrapThaiText, type PrintJobRecord } from './raster.js'

const STORE = 'store-1'

describe('ESC/POS GS v 0 raster encoder', () => {
  it('encodes 1-bit monochrome bitmap with GS v 0 header, feed, partial cut, and optional drawer kick', () => {
    // 16px wide (2 bytes/row) x 3 rows
    const data = new Uint8Array([0xff, 0x00, 0xaa, 0x55, 0x01, 0x80])
    const buf = buildEscPosPrintPayload(
      { width: 16, height: 3, data },
      { feedLines: 3, cut: true, cashDrawerKick: true },
    )

    // Starts with ESC @
    expect(buf.subarray(0, 2)).toEqual(ESC_INIT)
    // GS v 0 m=0 xL=2 xH=0 yL=3 yH=0
    expect(buf.subarray(2, 10)).toEqual(Buffer.from([0x1d, 0x76, 0x30, 0x00, 0x02, 0x00, 0x03, 0x00]))
    expect(buf.subarray(10, 16)).toEqual(Buffer.from(data))
    // ESC d 3 + GS V 66 0 + ESC p 0 25 250
    expect(buf.subarray(16, 19)).toEqual(Buffer.from([0x1b, 0x64, 0x03]))
    expect(buf.subarray(19, 23)).toEqual(ESC_CUT_PARTIAL)
    expect(buf.subarray(23, 28)).toEqual(ESC_DRAWER_KICK)
  })

  it('splits tall bitmaps into multiple GS v 0 bands safely', () => {
    const height = 5
    const bytesPerRow = 72 // 576px
    const data = new Uint8Array(bytesPerRow * height).fill(0x81)
    const encoded = encodeRasterGsV0({ width: 576, height, data }, 2)
    // Expect 3 bands: 2 rows, 2 rows, 1 row
    const band1Len = 8 + bytesPerRow * 2
    const band2Len = 8 + bytesPerRow * 2
    const band3Len = 8 + bytesPerRow * 1
    expect(encoded.length).toBe(band1Len + band2Len + band3Len)
    expect(encoded[6]).toBe(2) // yL = 2
    expect(encoded[band1Len + 6]).toBe(2)
    expect(encoded[band1Len + band2Len + 6]).toBe(1)
  })

  it('resolves immediately once socket.write flushes without peer TCP FIN and ignores late socket errors', async () => {
    const received: Buffer[] = []
    const serverSockets: net.Socket[] = []
    const server = net.createServer((sock) => {
      serverSockets.push(sock)
      // Deliberately NEVER call sock.end() — mimic thermal printers that hold TCP 9100 open
      sock.on('data', (chunk) => received.push(chunk))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as net.AddressInfo
    try {
      const payload = Buffer.from([0x1b, 0x40, 0x48, 0x49])
      const t0 = Date.now()
      // timeoutMs is 2000ms; if sendTcp9100 waited for peer FIN, this would hang 2000ms and reject
      await sendTcp9100('127.0.0.1', addr.port, payload, 2_000)
      expect(Date.now() - t0).toBeLessThan(1_000)
      await vi.waitFor(() => expect(Buffer.concat(received)).toEqual(payload))

      // Trigger a late RST/abort after sendTcp9100 already resolved — must not crash process
      for (const s of serverSockets) s.resetAndDestroy()
      await new Promise((r) => setTimeout(r, 25))
    } finally {
      for (const s of serverSockets) if (!s.destroyed) s.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    await expect(sendTcp9100('', 9100, Buffer.from([0x1b]), 500)).rejects.toThrow('empty')
  })
})

describe('Thai SVG & raster bitmap rendering', () => {
  it('wraps Thai text cleanly and packs RGBA pixels to 1-bit monochrome bitmap', () => {
    const wrapped = wrapThaiText('ข้าวผัดกุ้งจานใหญ่ พิเศษ ไข่ดาว ไม่ใส่ผักชีและต้นหอม', 20)
    expect(wrapped.length).toBeGreaterThanOrEqual(2)

    // 8x1 pixels: alternating dark/light
    const rgba = new Uint8Array(8 * 4)
    for (let x = 0; x < 8; x++) {
      const val = x % 2 === 0 ? 0 : 255
      rgba[x * 4] = val
      rgba[x * 4 + 1] = val
      rgba[x * 4 + 2] = val
      rgba[x * 4 + 3] = 255
    }
    const bmp = rgbaToMonochromeBitmap(rgba, 8, 1)
    expect(bmp.data[0]).toBe(0b10101010)
  })

  it('renders kitchen ticket, customer receipt with PromptPay QR, VOID receipt watermark, and test print', () => {
    const kitchenJob: PrintJobRecord = {
      id: 'pj-k1',
      store_id: STORE,
      kind: 'kitchen_ticket',
      station: 'kitchen',
      order_id: 'o1',
      status: 'pending',
      payload: {
        station: 'kitchen',
        station_label: 'ครัว',
        heading: 'โต๊ะ T2',
        bill_no: 'A-261203-0001',
        sent_at: '2026-12-03T12:00:00Z',
        sent_by_name: 'สมศรี',
        items: [{ qty: 2, name: 'ข้าวผัดกุ้ง', variant: 'จานใหญ่', modifiers: ['เผ็ดน้อย', 'หมายเหตุ: ไข่ดาว'] }],
      },
    }
    const kRaster = renderJobToRaster(kitchenJob)
    expect(kRaster.bitmap.width).toBe(PRINTER_WIDTH_PX)
    expect(kRaster.bitmap.height).toBeGreaterThan(150)
    expect(kRaster.bitmap.data.some((b) => b !== 0)).toBe(true)
    expect(kRaster.png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const qrReceipt: PrintJobRecord = {
      id: 'pj-r1',
      store_id: STORE,
      kind: 'receipt',
      station: 'receipt',
      order_id: 'o1',
      status: 'pending',
      payload: {
        store_name: 'หอมพริบพรี',
        bill_no: 'A-261203-0001',
        heading: 'โต๊ะ T2',
        status: 'paid',
        closed_at: '2026-12-03T12:30:00Z',
        cashier_name: 'น้อย',
        items: [{ title: 'ลาเต้เย็น (แก้วใหญ่) × 1', subtitle: 'นมโอ๊ต (+฿10)', amount: 75 }],
        subtotal: 75,
        discount: 0,
        total: 75,
        promptpay_qr_payload: '00020101021229370016A000000677010111011300668123456785303764540575.005802TH6304ABCD',
        payments: [{ method: 'promptpay', kind: 'payment', amount: 75 }],
      },
    }
    const rSvg = buildJobSvg(qrReceipt)
    expect(rSvg).toContain('สแกนจ่าย PromptPay')
    expect(rSvg).toContain('shape-rendering="crispEdges"')
    const rRaster = renderJobToRaster(qrReceipt)
    expect(rRaster.bitmap.width).toBe(PRINTER_WIDTH_PX)
    expect(rRaster.bitmap.height).toBeGreaterThan(400)

    const voidReceipt: PrintJobRecord = {
      id: 'pj-r2',
      store_id: STORE,
      kind: 'receipt',
      station: 'receipt',
      order_id: 'o2',
      status: 'pending',
      payload: {
        store_name: 'หอมพริบพรี',
        bill_no: 'A-261203-0002',
        heading: 'สั่งกลับบ้าน',
        status: 'voided',
        closed_at: '2026-12-03T12:35:00Z',
        cashier_name: 'น้อย',
        items: [{ title: 'กะเพราหมูสับ × 1', subtitle: '', amount: 60 }],
        subtotal: 60,
        discount: 0,
        total: 60,
        payments: [
          { method: 'cash', kind: 'payment', amount: 60 },
          { method: 'cash', kind: 'refund', amount: -60 },
        ],
        void_info: { reason: 'ลูกค้ายกเลิก', voided_by_name: 'สมชาย', voided_at: '2026-12-03T12:40:00Z' },
      },
    }
    const vSvg = buildJobSvg(voidReceipt)
    expect(vSvg).toContain('VOID')
    expect(vSvg).toContain('ยกเลิกบิลแล้ว')
    expect(vSvg).toContain('ยอดสุทธิหลังยกเลิกบิล')
    expect(vSvg).not.toContain('ยอดสุทธิหลัง Void')
    expect(renderJobToRaster(voidReceipt).bitmap.data.some((b) => b !== 0)).toBe(true)

    // XML-invalid control chars in customer/item text are stripped before SVG rendering
    const dirtyJob: PrintJobRecord = {
      id: 'pj-ctrl',
      store_id: STORE,
      kind: 'kitchen_ticket',
      station: 'kitchen',
      status: 'pending',
      payload: {
        heading: 'โต๊ะ\x00 T3\x07',
        bill_no: 'A-261203-0003\x1F',
        sent_by_name: 'สมศรี\x08',
        items: [{ qty: 1, name: 'ผัด\x0Bกะเพรา\x0C', modifiers: ['เผ็ด\x0Eน้อย\x7F'] }],
      },
    }
    const dirtyRaster = renderJobToRaster(dirtyJob)
    expect(dirtyRaster.svg).not.toMatch(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/)
    expect(dirtyRaster.bitmap.width).toBe(PRINTER_WIDTH_PX)

    const testJob: PrintJobRecord = {
      id: 'pj-t1',
      store_id: STORE,
      kind: 'test',
      station: 'bar',
      order_id: null,
      status: 'pending',
      payload: {
        station: 'bar',
        station_label: 'บาร์',
        store_name: 'หอมพริบพรี',
        printer_host: '192.168.1.51',
        printer_port: 9100,
        requested_by: 'สมชาย',
      },
    }
    expect(renderJobToRaster(testJob).bitmap.width).toBe(PRINTER_WIDTH_PX)
  })
})

describe('PrintBridge job processing & status updates', () => {
  it('enforces SSRF guards (ignores payload host/port, private LAN IPv4 / .local only, port 9100 only)', () => {
    const cfg: StoreKdsConfig = {
      kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: 9100 },
      bar: { mode: 'both', printer_host: '', printer_port: 9100 },
      receipt: { enabled: true, printer_host: 'epson-front.local', printer_port: 9100 },
    }
    expect(jobStation({ kind: 'bar_ticket', payload: {} })).toBe('bar')
    expect(resolvePrinterTarget({ kind: 'kitchen_ticket', payload: {} }, cfg)).toEqual({
      host: '192.168.1.50',
      port: 9100,
    })
    expect(resolvePrinterTarget({ kind: 'receipt', payload: {} }, cfg)).toEqual({
      host: 'epson-front.local',
      port: 9100,
    })

    // Test print job MUST ignore payload.printer_host / printer_port (never SSRF via test payload)
    expect(
      resolvePrinterTarget(
        {
          kind: 'test',
          station: 'kitchen',
          payload: { printer_host: '169.254.169.254', printer_port: 80 },
        },
        cfg,
      ),
    ).toEqual({ host: '192.168.1.50', port: 9100 })
    expect(() =>
      resolvePrinterTarget(
        { kind: 'test', station: 'bar', payload: { printer_host: '192.168.1.99', printer_port: 9100 } },
        cfg,
      ),
    ).toThrow('bar')

    // Env overrides take precedence over store config, still subject to LAN + port 9100 check
    expect(
      resolvePrinterTarget(
        { kind: 'bar_ticket', payload: {} },
        cfg,
        { bar: { host: '10.20.30.40', port: 9100 } },
      ),
    ).toEqual({ host: '10.20.30.40', port: 9100 })

    // Allowed host classes
    for (const okHost of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.0.10', '127.0.0.1', 'bar-printer.local']) {
      expect(isAllowedPrinterHost(okHost)).toBe(true)
    }
    // Disallowed hosts (public IP, cloud metadata, boundary outside 172.16-31, octal, arbitrary DNS, IPv6)
    for (const badHost of [
      '8.8.8.8',
      '169.254.169.254',
      '172.15.0.1',
      '172.32.0.1',
      '192.169.1.1',
      '0.0.0.0',
      '010.0.0.1',
      'evil.com',
      '169.254.169.254.nip.io',
      '.local',
      '[::1]',
    ]) {
      expect(isAllowedPrinterHost(badHost)).toBe(false)
      expect(() =>
        resolvePrinterTarget(
          { kind: 'kitchen_ticket', payload: {} },
          { kitchen: { mode: 'both', printer_host: badHost, printer_port: 9100 } },
        ),
      ).toThrow('วงเครือข่ายร้าน')
    }

    // Strict port 9100 only
    for (const badPort of [9101, 22, 80, 6379]) {
      expect(() =>
        resolvePrinterTarget(
          { kind: 'kitchen_ticket', payload: {} },
          { kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: badPort } },
        ),
      ).toThrow('9100')
      expect(() =>
        resolvePrinterTarget(
          { kind: 'kitchen_ticket', payload: {} },
          cfg,
          { kitchen: { host: '192.168.1.50', port: badPort } },
        ),
      ).toThrow('9100')
    }
  })

  it('marks printed on success, retries transient TCP, separates markPrinted failure, and writes .png/.bin in DRY_RUN', async () => {
    const printed: string[] = []
    const failed: { id: string; err: string }[] = []
    const claimedIds: string[] = []
    let jobs: PrintJobRecord[] = [
      {
        id: 'job-ok',
        store_id: STORE,
        kind: 'kitchen_ticket',
        station: 'kitchen',
        status: 'pending',
        payload: { heading: 'โต๊ะ T1', bill_no: 'A-1', items: [{ qty: 1, name: 'ข้าวผัดกุ้ง', modifiers: [] }] },
      },
      {
        id: 'job-no-host',
        store_id: STORE,
        kind: 'bar_ticket',
        station: 'bar',
        status: 'pending',
        payload: { heading: 'โต๊ะ T1', bill_no: 'A-1', items: [{ qty: 1, name: 'ลาเต้', modifiers: [] }] },
      },
      {
        id: 'job-tcp-err',
        store_id: STORE,
        kind: 'receipt',
        station: 'receipt',
        status: 'pending',
        payload: { store_name: 'หอมพริบพรี', bill_no: 'A-1', items: [], subtotal: 0, discount: 0, total: 0, payments: [] },
      },
    ]

    const store: BridgeStore = {
      async getStoreConfig() {
        return {
          kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: 9100 },
          bar: { mode: 'both', printer_host: '', printer_port: 9100 },
          receipt: { enabled: true, printer_host: '192.168.1.40', printer_port: 9100 },
        }
      },
      async listPendingJobs() {
        return jobs
      },
      async claimJob(_storeId, jobId) {
        claimedIds.push(jobId)
        return true
      },
      async markPrinted(id) {
        printed.push(id)
      },
      async markFailed(id, err) {
        failed.push({ id, err })
      },
    }

    const sendTcp = vi.fn(async (host: string, _port: number, _data: Buffer) => {
      if (host === '192.168.1.40') throw new Error('ECONNREFUSED')
    })

    const bridge = new PrintBridge({
      storeId: STORE,
      store,
      sendTcp,
      retryDelayMs: 1,
      logger: { info: () => undefined, error: () => undefined },
    })

    const res = await bridge.processOnce()
    expect(res).toEqual({ printed: 1, failed: 2 })
    expect(claimedIds.sort()).toEqual(['job-no-host', 'job-ok', 'job-tcp-err'])
    expect(printed).toEqual(['job-ok'])
    expect(failed.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'job-no-host', err: expect.stringContaining('bar') },
      { id: 'job-tcp-err', err: 'ECONNREFUSED' },
    ])
    // 1 try for job-ok + 3 attempts (1 + 2 retries) for job-tcp-err
    expect(sendTcp).toHaveBeenCalledTimes(4)
    expect(sendTcp.mock.calls.find((c) => c[0] === '192.168.1.50')?.[2].subarray(0, 2)).toEqual(ESC_INIT)

    // DRY_RUN=1 writes .png and .bin previews without TCP
    const tmpDir = await mkdtemp(join(tmpdir(), 'pos-dry-run-'))
    try {
      const dryPrinted: string[] = []
      jobs = [
        {
          id: 'job-dry',
          store_id: STORE,
          kind: 'test',
          station: 'kitchen',
          status: 'pending',
          payload: { store_name: 'หอมพริบพรี', station: 'kitchen', station_label: 'ครัว' },
        },
      ]
      const dryBridge = new PrintBridge({
        storeId: STORE,
        store: { ...store, markPrinted: async (id) => { dryPrinted.push(id) } },
        dryRun: true,
        dryRunDir: tmpDir,
        retryDelayMs: 1,
        logger: { info: () => undefined, error: () => undefined },
      })
      expect(await dryBridge.processOnce()).toEqual({ printed: 1, failed: 0 })
      expect(dryPrinted).toEqual(['job-dry'])
      const files = (await readdir(tmpDir)).sort()
      expect(files).toEqual(['job-dry-test.bin', 'job-dry-test.png'])
      const bin = await readFile(join(tmpDir, 'job-dry-test.bin'))
      expect(bin.subarray(0, 2)).toEqual(ESC_INIT)
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('skips unclaimed jobs, recovers on TCP retry, and never marks failed when markPrinted fails after TCP success', async () => {
    const failedCalls: string[] = []
    const logs: string[] = []
    let tcpAttempts = 0
    const statusById = new Map<string, string>([
      ['already-claimed', 'printing'],
      ['flaky-then-ok', 'pending'],
      ['db-update-err', 'pending'],
    ])
    const jobs: PrintJobRecord[] = [
      {
        id: 'already-claimed',
        store_id: STORE,
        kind: 'kitchen_ticket',
        station: 'kitchen',
        status: 'pending',
        payload: { heading: 'โต๊ะ T1', bill_no: 'A-1', items: [{ qty: 1, name: 'ข้าวผัด', modifiers: [] }] },
      },
      {
        id: 'flaky-then-ok',
        store_id: STORE,
        kind: 'kitchen_ticket',
        station: 'kitchen',
        status: 'pending',
        payload: { heading: 'โต๊ะ T2', bill_no: 'A-2', items: [{ qty: 1, name: 'ต้มยำ', modifiers: [] }] },
      },
      {
        id: 'db-update-err',
        store_id: STORE,
        kind: 'receipt',
        station: 'receipt',
        status: 'pending',
        payload: { store_name: 'หอมพริบพรี', bill_no: 'A-3', items: [], subtotal: 0, discount: 0, total: 0, payments: [] },
      },
    ]

    const bridge = new PrintBridge({
      storeId: STORE,
      retryDelayMs: 1,
      sendTcp: async (host) => {
        if (host === '192.168.1.50') {
          tcpAttempts++
          if (tcpAttempts < 3) throw new Error('ETIMEDOUT')
        }
      },
      store: {
        async getStoreConfig() {
          return {
            kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: 9100 },
            receipt: { enabled: true, printer_host: '192.168.1.40', printer_port: 9100 },
          }
        },
        async listPendingJobs() {
          return jobs
        },
        async claimJob(_storeId, jobId) {
          if (statusById.get(jobId) !== 'pending') return false
          statusById.set(jobId, 'printing')
          return true
        },
        async markPrinted(jobId) {
          if (jobId === 'db-update-err') throw new Error('Supabase 503')
          statusById.set(jobId, 'printed')
        },
        async markFailed(jobId) {
          failedCalls.push(jobId)
          statusById.set(jobId, 'failed')
        },
      },
      logger: { info: () => undefined, error: (m) => logs.push(m) },
    })

    const res = await bridge.processOnce()
    expect(res).toEqual({ printed: 2, failed: 0 })
    expect(tcpAttempts).toBe(3) // 2 failed attempts + 1 success on 3rd attempt
    expect(statusById.get('already-claimed')).toBe('printing')
    expect(statusById.get('flaky-then-ok')).toBe('printed')
    expect(statusById.get('db-update-err')).toBe('printing') // never reset or marked failed
    expect(failedCalls).toEqual([])
    expect(logs.some((l) => l.includes('db-update-err') && l.includes('Supabase 503'))).toBe(true)
  })

  it('processes stations independently so a blocked bar printer never blocks kitchen or receipt tickets', async () => {
    let releaseBar!: () => void
    const barHold = new Promise<void>((resolve) => {
      releaseBar = resolve
    })
    const printed: string[] = []
    const jobs: PrintJobRecord[] = [
      {
        id: 'bar-stuck',
        store_id: STORE,
        kind: 'bar_ticket',
        station: 'bar',
        status: 'pending',
        payload: { heading: 'โต๊ะ T1', bill_no: 'A-1', items: [{ qty: 1, name: 'ชาไทย', modifiers: [] }] },
      },
      {
        id: 'kitchen-fast-1',
        store_id: STORE,
        kind: 'kitchen_ticket',
        station: 'kitchen',
        status: 'pending',
        payload: { heading: 'โต๊ะ T1', bill_no: 'A-1', items: [{ qty: 1, name: 'กะเพรา', modifiers: [] }] },
      },
      {
        id: 'receipt-fast',
        store_id: STORE,
        kind: 'receipt',
        station: 'receipt',
        status: 'pending',
        payload: { store_name: 'หอมพริบพรี', bill_no: 'A-1', items: [], subtotal: 0, discount: 0, total: 0, payments: [] },
      },
    ]
    const claimed = new Set<string>()

    const bridge = new PrintBridge({
      storeId: STORE,
      retryDelayMs: 1,
      sendTcp: async (host) => {
        if (host === '192.168.1.51') await barHold
      },
      store: {
        async getStoreConfig() {
          return {
            kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: 9100 },
            bar: { mode: 'both', printer_host: '192.168.1.51', printer_port: 9100 },
            receipt: { enabled: true, printer_host: '192.168.1.40', printer_port: 9100 },
          }
        },
        async listPendingJobs() {
          return jobs.filter((j) => !claimed.has(j.id))
        },
        async claimJob(_storeId, jobId) {
          if (claimed.has(jobId)) return false
          claimed.add(jobId)
          return true
        },
        async markPrinted(jobId) {
          printed.push(jobId)
        },
        async markFailed() {},
      },
      logger: { info: () => undefined, error: () => undefined },
    })

    const firstRun = bridge.processOnce()
    // Kitchen and receipt must finish IMMEDIATELY even while bar is still blocked
    await vi.waitFor(() => expect(printed).toEqual(['kitchen-fast-1', 'receipt-fast']))

    // Second tick arrives while bar is STILL stuck: kitchen-fast-2 must ALSO print immediately
    jobs.push({
      id: 'kitchen-fast-2',
      store_id: STORE,
      kind: 'kitchen_ticket',
      station: 'kitchen',
      status: 'pending',
      payload: { heading: 'โต๊ะ T2', bill_no: 'A-2', items: [{ qty: 1, name: 'ข้าวผัด', modifiers: [] }] },
    })
    await bridge.processOnce()
    expect(printed).toContain('kitchen-fast-2')
    expect(printed).not.toContain('bar-stuck')

    releaseBar()
    await firstRun
    expect(printed).toContain('bar-stuck')
  })

  it('skips and marks stale kitchen/bar tickets failed with Thai reason while printing fresh tickets and old receipts', async () => {
    const nowMs = Date.parse('2026-12-03T12:30:00Z')
    const minsAgo = (m: number) => new Date(nowMs - m * 60_000).toISOString()
    const printed: string[] = []
    const failed: { id: string; err: string }[] = []

    const jobs: PrintJobRecord[] = [
      {
        id: 'stale-kitchen',
        store_id: STORE,
        kind: 'kitchen_ticket',
        station: 'kitchen',
        status: 'pending',
        created_at: minsAgo(20),
        payload: { heading: 'โต๊ะ T1', bill_no: 'A-1', items: [{ qty: 1, name: 'ข้าวผัด', modifiers: [] }] },
      },
      {
        id: 'stale-bar',
        store_id: STORE,
        kind: 'bar_ticket',
        station: 'bar',
        status: 'pending',
        created_at: minsAgo(16),
        payload: { heading: 'โต๊ะ T1', bill_no: 'A-1', items: [{ qty: 1, name: 'ชาเย็น', modifiers: [] }] },
      },
      {
        id: 'fresh-kitchen',
        store_id: STORE,
        kind: 'kitchen_ticket',
        station: 'kitchen',
        status: 'pending',
        created_at: minsAgo(10),
        payload: { heading: 'โต๊ะ T2', bill_no: 'A-2', items: [{ qty: 1, name: 'ต้มยำ', modifiers: [] }] },
      },
      {
        id: 'old-receipt-still-prints',
        store_id: STORE,
        kind: 'receipt',
        station: 'receipt',
        status: 'pending',
        created_at: minsAgo(30),
        payload: { store_name: 'หอมพริบพรี', bill_no: 'A-1', items: [], subtotal: 0, discount: 0, total: 0, payments: [] },
      },
    ]
    const sendTcp = vi.fn(async () => undefined)

    const bridge = new PrintBridge({
      storeId: STORE,
      maxTicketAgeMinutes: 15,
      now: () => nowMs,
      sendTcp,
      store: {
        async getStoreConfig() {
          return {
            kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: 9100 },
            bar: { mode: 'both', printer_host: '192.168.1.51', printer_port: 9100 },
            receipt: { enabled: true, printer_host: '192.168.1.40', printer_port: 9100 },
          }
        },
        async listPendingJobs() {
          return jobs
        },
        async claimJob() {
          return true
        },
        async markPrinted(id) {
          printed.push(id)
        },
        async markFailed(id, err) {
          failed.push({ id, err })
        },
      },
      logger: { info: () => undefined, error: () => undefined },
    })

    const res = await bridge.processOnce()
    expect(res).toEqual({ printed: 2, failed: 2 })
    expect(printed.sort()).toEqual(['fresh-kitchen', 'old-receipt-still-prints'])
    expect(failed.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'stale-bar', err: STALE_TICKET_REASON },
      { id: 'stale-kitchen', err: STALE_TICKET_REASON },
    ])
    expect(sendTcp).toHaveBeenCalledTimes(2)
  })

  it('uses server synced_at over skewed tablet created_at for stale ticket cutoff and recovers stuck printing jobs', async () => {
    const nowMs = Date.parse('2026-12-03T12:30:00Z')
    const minsAgo = (m: number) => new Date(nowMs - m * 60_000).toISOString()
    const printed: string[] = []
    const failed: { id: string; err: string }[] = []

    const pendingJobs: PrintJobRecord[] = [
      {
        // Tablet clock skewed 90m behind, but server synced_at is 5m ago -> MUST print (not stale)
        id: 'skewed-fresh-kitchen',
        store_id: STORE,
        kind: 'kitchen_ticket',
        station: 'kitchen',
        status: 'pending',
        created_at: minsAgo(90),
        synced_at: minsAgo(5),
        payload: { heading: 'โต๊ะ T1', bill_no: 'A-1', items: [{ qty: 1, name: 'ข้าวผัด', modifiers: [] }] },
      },
      {
        // Server synced_at is 20m ago (> 15m) -> MUST be marked stale even if tablet created_at was recent
        id: 'server-stale-bar',
        store_id: STORE,
        kind: 'bar_ticket',
        station: 'bar',
        status: 'pending',
        created_at: minsAgo(2),
        synced_at: minsAgo(20),
        payload: { heading: 'โต๊ะ T1', bill_no: 'A-1', items: [{ qty: 1, name: 'ชาเย็น', modifiers: [] }] },
      },
    ]

    const printingJobs: PrintJobRecord[] = [
      {
        // Stuck > 2 min by server synced_at -> must recover to 'failed' with Thai reason
        id: 'stuck-by-synced',
        store_id: STORE,
        kind: 'kitchen_ticket',
        station: 'kitchen',
        status: 'printing',
        created_at: minsAgo(1),
        synced_at: minsAgo(3),
        payload: { heading: 'โต๊ะ T2', bill_no: 'A-2', items: [] },
      },
      {
        // Stuck > 2 min falling back to created_at when synced_at absent
        id: 'stuck-by-created',
        store_id: STORE,
        kind: 'bar_ticket',
        station: 'bar',
        status: 'printing',
        created_at: minsAgo(4),
        payload: { heading: 'โต๊ะ T3', bill_no: 'A-3', items: [] },
      },
      {
        // Still within 2 min window -> must NOT be touched
        id: 'active-fresh-printing',
        store_id: STORE,
        kind: 'kitchen_ticket',
        station: 'kitchen',
        status: 'printing',
        created_at: minsAgo(10),
        synced_at: minsAgo(1),
        payload: { heading: 'โต๊ะ T4', bill_no: 'A-4', items: [] },
      },
    ]

    const bridge = new PrintBridge({
      storeId: STORE,
      maxTicketAgeMinutes: 15,
      stuckPrintingMinutes: 2,
      now: () => nowMs,
      sendTcp: async () => undefined,
      store: {
        async getStoreConfig() {
          return {
            kitchen: { mode: 'both', printer_host: '192.168.1.50', printer_port: 9100 },
            bar: { mode: 'both', printer_host: '192.168.1.51', printer_port: 9100 },
          }
        },
        async listPendingJobs() {
          return pendingJobs
        },
        async listPrintingJobs() {
          return printingJobs
        },
        async claimJob() {
          return true
        },
        async markPrinted(id) {
          printed.push(id)
        },
        async markFailed(id, err) {
          failed.push({ id, err })
        },
      },
      logger: { info: () => undefined, error: () => undefined },
    })

    const res = await bridge.processOnce()
    expect(res).toEqual({ printed: 1, failed: 3 })
    expect(printed).toEqual(['skewed-fresh-kitchen'])
    expect(failed.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'server-stale-bar', err: STALE_TICKET_REASON },
      { id: 'stuck-by-created', err: STUCK_PRINTING_REASON },
      { id: 'stuck-by-synced', err: STUCK_PRINTING_REASON },
    ])

    // Verify Supabase store query includes synced_at and guards markFailed with status='printing'
    const selectCalls: string[] = []
    const eqCalls: [string, unknown][] = []
    const chain: Record<string, unknown> = {}
    for (const m of ['eq', 'is', 'order', 'limit']) {
      chain[m] = (...args: unknown[]) => {
        if (m === 'eq') eqCalls.push([String(args[0]), args[1]])
        return chain
      }
    }
    chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null })
    const mockSupabase = {
      from: () => ({
        select: (cols: string) => {
          selectCalls.push(cols)
          return chain
        },
        update: () => chain,
      }),
    } as unknown as SupabaseClient

    const sbStore = createSupabaseBridgeStore(mockSupabase)
    await sbStore.listPendingJobs(STORE)
    await sbStore.listPrintingJobs?.(STORE)
    await sbStore.markFailed('pj-x', 'boom')
    expect(selectCalls[0]).toContain('synced_at')
    expect(selectCalls[1]).toContain('synced_at')
    expect(eqCalls).toContainEqual(['status', 'pending'])
    expect(eqCalls.filter(([k, v]) => k === 'status' && v === 'printing')).toHaveLength(2)
  })

  it('triggers on Realtime event, kicks drawer only on non-voided cash receipt, and cleans up on stop()', async () => {
    let rtCallback: (() => void) | null = null
    const unsub = vi.fn()
    const printed: string[] = []
    const pendingJobs: PrintJobRecord[] = [
      {
        id: 'cash-rcpt',
        store_id: STORE,
        kind: 'receipt',
        station: 'receipt',
        status: 'pending',
        payload: {
          store_name: 'หอมพริบพรี',
          bill_no: 'A-1',
          status: 'paid',
          items: [],
          subtotal: 50,
          discount: 0,
          total: 50,
          payments: [{ method: 'cash', kind: 'payment', amount: 50 }],
        },
      },
    ]

    const sendTcp = vi.fn(async (_h: string, _p: number, _d: Buffer) => undefined)
    const bridge = new PrintBridge({
      storeId: STORE,
      store: {
        async getStoreConfig() {
          return { receipt: { enabled: true, printer_host: '192.168.1.40', printer_port: 9100 } }
        },
        async listPendingJobs() {
          return pendingJobs.filter((j) => !printed.includes(j.id))
        },
        async claimJob() {
          return true
        },
        async markPrinted(id) {
          printed.push(id)
        },
        async markFailed() {},
        subscribePendingJobs(_storeId, onEvent) {
          rtCallback = onEvent
          return unsub
        },
      },
      sendTcp,
      cashDrawerKick: true,
      pollIntervalMs: 60_000,
      logger: { info: () => undefined, error: () => undefined },
    })

    bridge.start()
    await vi.waitFor(() => expect(printed).toEqual(['cash-rcpt']))
    const sentBuf = sendTcp.mock.calls[0]?.[2]
    expect(sentBuf?.subarray(-5)).toEqual(ESC_DRAWER_KICK)

    // New VOID receipt arrives via Realtime -> no drawer kick
    pendingJobs.push({
      id: 'void-rcpt',
      store_id: STORE,
      kind: 'receipt',
      station: 'receipt',
      status: 'pending',
      payload: {
        store_name: 'หอมพริบพรี',
        bill_no: 'A-2',
        status: 'voided',
        items: [],
        subtotal: 50,
        discount: 0,
        total: 50,
        payments: [
          { method: 'cash', kind: 'payment', amount: 50 },
          { method: 'cash', kind: 'refund', amount: -50 },
        ],
      },
    })
    rtCallback!()
    await vi.waitFor(() => expect(printed).toEqual(['cash-rcpt', 'void-rcpt']))
    const voidBuf = sendTcp.mock.calls[1]?.[2]
    expect(voidBuf?.subarray(-4)).toEqual(ESC_CUT_PARTIAL)

    bridge.stop()
    expect(unsub).toHaveBeenCalledTimes(1)
  })
})
