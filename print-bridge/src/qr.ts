// Minimal pure-TS QR encoder (ISO/IEC 18004, Versions 1-10, Byte mode, ECC M) for 80mm receipt PromptPay QR.

const QR_M_SPECS: readonly [number, number, number, number, number, number][] = [
  [26, 10, 1, 16, 0, 0],
  [44, 16, 1, 28, 0, 0],
  [70, 26, 1, 44, 0, 0],
  [100, 18, 2, 32, 0, 0],
  [134, 24, 2, 43, 0, 0],
  [172, 16, 4, 27, 0, 0],
  [196, 18, 4, 31, 0, 0],
  [242, 22, 2, 38, 2, 39],
  [292, 22, 3, 36, 2, 37],
  [346, 26, 4, 43, 1, 44],
]

const ALIGN_CENTERS: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x = x & 0x80 ? ((x << 1) ^ 0x11d) & 0xff : x << 1
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!
}

function rsGenerator(ecLen: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < ecLen; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]!
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen)
  const buf = new Uint8Array(data.length + ecLen)
  buf.set(data)
  for (let i = 0; i < data.length; i++) {
    const coef = buf[i]!
    if (coef === 0) continue
    for (let j = 1; j < gen.length; j++) buf[i + j] = buf[i + j]! ^ gfMul(gen[j]!, coef)
  }
  return buf.slice(data.length)
}

function bchBits(data: number, poly: number, dataBits: number, polyDeg: number): number {
  let v = data << polyDeg
  const top = 1 << (dataBits + polyDeg - 1)
  for (let shift = dataBits - 1; shift >= 0; shift--) {
    if (v & (top >> (dataBits - 1 - shift))) v ^= poly << shift
  }
  return (data << polyDeg) | v
}

function encodeCodewords(bytes: Uint8Array): { version: number; codewords: Uint8Array } {
  let version = -1
  for (let v = 1; v <= QR_M_SPECS.length; v++) {
    const [, , g1b, g1d, g2b, g2d] = QR_M_SPECS[v - 1]!
    const totalData = g1b * g1d + g2b * g2d
    const countBits = v >= 10 ? 16 : 8
    const capacityBytes = Math.floor((totalData * 8 - 4 - countBits) / 8)
    if (bytes.length <= capacityBytes) {
      version = v
      break
    }
  }
  if (version === -1) throw new Error('QR payload exceeds version 10 capacity')

  const [, ecPerBlock, g1b, g1d, g2b, g2d] = QR_M_SPECS[version - 1]!
  const totalData = g1b * g1d + g2b * g2d
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1)
  }

  pushBits(0b0100, 4)
  pushBits(bytes.length, version >= 10 ? 16 : 8)
  for (const b of bytes) pushBits(b, 8)
  const term = Math.min(4, totalData * 8 - bits.length)
  for (let i = 0; i < term; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(totalData)
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j]!
    data[i] = b
  }
  for (let i = bits.length / 8, pad = 0; i < totalData; i++, pad++) {
    data[i] = pad % 2 === 0 ? 0xec : 0x11
  }

  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (let i = 0; i < g1b; i++) {
    const blk = data.slice(offset, offset + g1d)
    offset += g1d
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecPerBlock))
  }
  for (let i = 0; i < g2b; i++) {
    const blk = data.slice(offset, offset + g2d)
    offset += g2d
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecPerBlock))
  }

  const out: number[] = []
  const maxD = g2b > 0 ? g2d : g1d
  for (let i = 0; i < maxD; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]!)
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) out.push(blk[i]!)
  }
  return { version, codewords: Uint8Array.from(out) }
}

function createFunctionMatrix(version: number): { size: number; modules: boolean[][]; fixed: boolean[][] } {
  const size = 21 + (version - 1) * 4
  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const fixed = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    modules[r]![c] = dark
    fixed[r]![c] = true
  }

  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark =
          inBox && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setFixed(top + dr, left + dc, dark)
      }
    }
  }
  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0)
    setFixed(i, 6, i % 2 === 0)
  }

  const centers = ALIGN_CENTERS[version - 1]!
  for (const r of centers) {
    for (const c of centers) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 8) || (r >= size - 8 && c <= 8)) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFixed(r + dr, c + dc, Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0))
        }
      }
    }
  }

  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFixed(8, i, false)
      setFixed(i, 8, false)
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFixed(8, i, false)
    setFixed(i, 8, false)
  }
  setFixed(size - 8, 8, true)

  if (version >= 7) {
    const vBits = bchBits(version, 0x1f25, 6, 12)
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        const bit = Boolean((vBits >> (i * 3 + j)) & 1)
        setFixed(size - 11 + j, i, bit)
        setFixed(i, size - 11 + j, bit)
      }
    }
  }

  return { size, modules, fixed }
}

function applyFormat(modules: boolean[][], size: number, mask: number) {
  const formatBits = bchBits(mask, 0x537, 5, 10) ^ 0x5412
  const bit = (idx: number) => Boolean((formatBits >> idx) & 1)
  const c1: [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ]
  for (let i = 0; i < 15; i++) {
    const [r, c] = c1[i]!
    modules[r]![c] = bit(14 - i)
  }
  for (let i = 0; i < 7; i++) modules[size - 1 - i]![8] = bit(14 - i)
  for (let i = 0; i < 8; i++) modules[8]![size - 8 + i] = bit(7 - i)
}

function maskCond(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0
    case 1: return r % 2 === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

function penaltyScore(m: boolean[][], size: number): number {
  let score = 0
  const linePenalty = (get: (i: number) => boolean) => {
    let run = 1
    let cur = get(0)
    for (let i = 1; i < size; i++) {
      const next = get(i)
      if (next === cur) run++
      else {
        if (run >= 5) score += 3 + (run - 5)
        cur = next
        run = 1
      }
    }
    if (run >= 5) score += 3 + (run - 5)
    for (let i = 0; i <= size - 11; i++) {
      let mask11 = 0
      for (let k = 0; k < 11; k++) mask11 = (mask11 << 1) | (get(i + k) ? 1 : 0)
      if (mask11 === 0b10111010000 || mask11 === 0b00001011101) score += 40
    }
  }
  for (let r = 0; r < size; r++) linePenalty((c) => m[r]![c]!)
  for (let c = 0; c < size; c++) linePenalty((r) => m[r]![c]!)
  return score
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text)
  const { version, codewords } = encodeCodewords(bytes)
  const { size, modules: base, fixed } = createFunctionMatrix(version)

  let bitIdx = 0
  const totalBits = codewords.length * 8
  let dir = -1
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--
    for (let step = 0; step < size; step++) {
      const r = dir === -1 ? size - 1 - step : step
      for (const c of [col, col - 1]) {
        if (fixed[r]![c]) continue
        const bit = bitIdx < totalBits ? Boolean((codewords[bitIdx >> 3]! >> (7 - (bitIdx & 7))) & 1) : false
        base[r]![c] = bit
        bitIdx++
      }
    }
    dir = -dir
  }

  let bestMatrix = base
  let bestScore = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (fixed[r]![c] ? val : maskCond(mask, r, c) ? !val : val)),
    )
    applyFormat(candidate, size, mask)
    const s = penaltyScore(candidate, size)
    if (s < bestScore) {
      bestScore = s
      bestMatrix = candidate
    }
  }
  return bestMatrix
}

/** Renders an embedded `<g>` / `<svg>` QR snippet centered at `(x, y)` with width/height `sizePx`. */
export function buildQrSvgMarkup(text: string, x: number, y: number, sizePx: number): string {
  const matrix = encodeQrMatrix(text)
  const quiet = 4
  const n = matrix.length
  const total = n + quiet * 2
  const paths: string[] = []
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r]![c]) paths.push(`M${c + quiet},${r + quiet}h1v1h-1z`)
    }
  }
  return `<svg x="${x}" y="${y}" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path fill="#000000" d="${paths.join('')}"/></svg>`
}
