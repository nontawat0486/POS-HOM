import net from 'node:net'

/** Printable width in dots for 80mm thermal paper @ 203 dpi (72 bytes/row). */
export const PRINTER_WIDTH_PX = 576
export const MAX_RASTER_BAND_HEIGHT = 1024

export const ESC_INIT = Buffer.from([0x1b, 0x40])
export const ESC_CUT_PARTIAL = Buffer.from([0x1d, 0x56, 0x42, 0x00])
export const ESC_DRAWER_KICK = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa])

export interface MonochromeBitmap {
  width: number
  height: number
  /** Packed 1-bit MSB-first rows (1 = black dot, 0 = white), length = Math.ceil(width / 8) * height */
  data: Uint8Array
}

export function feedLines(lines: number): Buffer {
  const n = Math.max(0, Math.min(255, Math.round(lines)))
  return Buffer.from([0x1b, 0x64, n])
}

/**
 * Encodes a 1-bit monochrome bitmap into one or more ESC/POS `GS v 0` raster blocks.
 * Format per block: 1D 76 30 m xL xH yL yH [packed row bytes]
 */
export function encodeRasterGsV0(bitmap: MonochromeBitmap, maxBandHeight = MAX_RASTER_BAND_HEIGHT): Buffer {
  const { width, height, data } = bitmap
  if (!Number.isInteger(width) || width <= 0) throw new Error(`Invalid bitmap width: ${width}`)
  if (!Number.isInteger(height) || height <= 0) throw new Error(`Invalid bitmap height: ${height}`)
  const bytesPerRow = Math.ceil(width / 8)
  if (data.length !== bytesPerRow * height) {
    throw new Error(`Bitmap length mismatch: got ${data.length}, expected ${bytesPerRow * height}`)
  }

  const bandH = Math.max(1, maxBandHeight)
  const chunks: Buffer[] = []
  const xL = bytesPerRow & 0xff
  const xH = (bytesPerRow >> 8) & 0xff

  for (let y = 0; y < height; y += bandH) {
    const sliceRows = Math.min(bandH, height - y)
    const yL = sliceRows & 0xff
    const yH = (sliceRows >> 8) & 0xff
    const header = Buffer.from([0x1d, 0x76, 0x30, 0x00, xL, xH, yL, yH])
    const startByte = y * bytesPerRow
    const endByte = startByte + sliceRows * bytesPerRow
    chunks.push(header, Buffer.from(data.subarray(startByte, endByte)))
  }
  return Buffer.concat(chunks)
}

export interface EscPosBuildOptions {
  feedLines?: number
  cut?: boolean
  cashDrawerKick?: boolean
}

/** Builds a complete ESC/POS print buffer: init + GS v 0 raster + feed + partial cut (+ optional cash drawer kick). */
export function buildEscPosPrintPayload(bitmap: MonochromeBitmap, opts?: EscPosBuildOptions): Buffer {
  const parts: Buffer[] = [
    ESC_INIT,
    encodeRasterGsV0(bitmap),
    feedLines(opts?.feedLines ?? 4),
  ]
  if (opts?.cut !== false) parts.push(ESC_CUT_PARTIAL)
  if (opts?.cashDrawerKick) parts.push(ESC_DRAWER_KICK)
  return Buffer.concat(parts)
}

/** Sends a raw ESC/POS buffer over raw TCP 9100 to a LAN thermal printer with timeout. */
export function sendTcp9100(host: string, port: number, data: Buffer, timeoutMs = 5_000): Promise<void> {
  const cleanHost = host.trim()
  if (!cleanHost) return Promise.reject(new Error('Printer host is empty'))
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.reject(new Error(`Invalid printer port: ${port}`))
  }

  return new Promise((resolve, reject) => {
    const socket = new net.Socket()
    let settled = false

    const settleError = (err: Error) => {
      if (settled) return
      settled = true
      socket.setTimeout(0)
      // Keep an error listener attached after settling so late socket errors cannot crash Node
      socket.on('error', () => {})
      if (!socket.destroyed) socket.destroy()
      reject(err)
    }

    const settleOk = () => {
      if (settled) return
      settled = true
      socket.setTimeout(0)
      socket.on('error', () => {})
      socket.end()
      // Ensure printers that never send TCP FIN cannot leak half-open sockets
      const closeTimer = setTimeout(() => {
        if (!socket.destroyed) socket.destroy()
      }, 2000)
      closeTimer.unref()
      socket.once('close', () => clearTimeout(closeTimer))
      resolve()
    }

    socket.setTimeout(timeoutMs)
    socket.once('timeout', () => {
      settleError(new Error(`Printer connection timed out (${cleanHost}:${port})`))
    })
    socket.once('error', (err) => {
      settleError(new Error(`Printer connection failed (${cleanHost}:${port}): ${err.message}`))
    })
    socket.once('close', (hadError) => {
      settleError(
        new Error(`Printer closed before completing (${cleanHost}:${port})${hadError ? ' (socket error)' : ''}`),
      )
    })

    socket.connect(port, cleanHost, () => {
      socket.write(data, (err) => {
        if (err) {
          settleError(new Error(`Failed to send print data (${cleanHost}:${port}): ${err.message}`))
          return
        }
        settleOk()
      })
    })
  })
}
