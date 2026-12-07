// Minimal QR Code encoder (ISO/IEC 18004, model 2) for the printed GR (OPS-11).
//
// Byte mode only, error correction level M, versions 1-40, automatic mask choice. It turns a short text
// (the GR's existing QR payload) into a square of dark/light modules; the caller draws them (no canvas,
// no DOM, no dependency). The algorithm follows the public QR specification as laid out in Project
// Nayuki's reference implementation; qrCode.test.ts pins its output to that implementation's symbols.

export interface QrMatrix {
  /** Modules per side, without the quiet zone. */
  size: number
  version: number
  mask: number
  /** modules[y][x]: true = dark. */
  modules: boolean[][]
}

export interface QrOptions {
  /** Force a mask pattern 0-7 (tests only). Default: the lowest-penalty mask. */
  mask?: number
  /** Smallest version to use (tests only). Default 1. */
  minVersion?: number
}

// Level M rows of the specification's capacity tables, indexed by version (index 0 unused).
const ECC_CODEWORDS_PER_BLOCK_M = [
  -1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28,
  28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
]
const NUM_ECC_BLOCKS_M = [
  -1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33,
  35, 37, 38, 40, 43, 45, 47, 49,
]
const ECL_M_FORMAT_BITS = 0

const PENALTY_N1 = 3
const PENALTY_N2 = 3
const PENALTY_N3 = 40
const PENALTY_N4 = 10

function getBit(x: number, i: number): boolean {
  return ((x >>> i) & 1) !== 0
}

function numRawDataModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2
    result -= (25 * numAlign - 10) * numAlign - 55
    if (ver >= 7) result -= 36
  }
  return result
}

function numDataCodewords(ver: number): number {
  return Math.floor(numRawDataModules(ver) / 8) - ECC_CODEWORDS_PER_BLOCK_M[ver] * NUM_ECC_BLOCKS_M[ver]
}

function alignmentPositions(ver: number, size: number): number[] {
  if (ver === 1) return []
  const numAlign = Math.floor(ver / 7) + 2
  const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2
  const result = [6]
  for (let pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos)
  return result
}

// ---- Reed-Solomon over GF(2^8) with polynomial 0x11D ----
function gfMultiply(x: number, y: number): number {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d)
    z ^= ((y >>> i) & 1) * x
  }
  return z & 0xff
}

function rsDivisor(degree: number): number[] {
  const result: number[] = new Array(degree).fill(0)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j], root)
      if (j + 1 < result.length) result[j] ^= result[j + 1]
    }
    root = gfMultiply(root, 0x02)
  }
  return result
}

function rsRemainder(data: number[], divisor: number[]): number[] {
  const result: number[] = divisor.map(() => 0)
  for (const b of data) {
    const factor = b ^ (result.shift() as number)
    result.push(0)
    divisor.forEach((coef, i) => {
      result[i] ^= gfMultiply(coef, factor)
    })
  }
  return result
}

function addEccAndInterleave(data: number[], ver: number): number[] {
  const numBlocks = NUM_ECC_BLOCKS_M[ver]
  const blockEccLen = ECC_CODEWORDS_PER_BLOCK_M[ver]
  const rawCodewords = Math.floor(numRawDataModules(ver) / 8)
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks)
  const shortBlockLen = Math.floor(rawCodewords / numBlocks)
  const divisor = rsDivisor(blockEccLen)
  const blocks: number[][] = []
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = data.slice(k, k + shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1))
    k += dat.length
    const ecc = rsRemainder(dat, divisor)
    if (i < numShortBlocks) dat.push(0)
    blocks.push(dat.concat(ecc))
  }
  const result: number[] = []
  for (let i = 0; i < blocks[0].length; i++) {
    blocks.forEach((block, j) => {
      if (i !== shortBlockLen - blockEccLen || j >= numShortBlocks) result.push(block[i])
    })
  }
  return result
}

class Grid {
  readonly modules: boolean[][]
  readonly isFunction: boolean[][]
  constructor(readonly size: number) {
    this.modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
    this.isFunction = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  }
  setFunction(x: number, y: number, dark: boolean): void {
    this.modules[y][x] = dark
    this.isFunction[y][x] = true
  }
}

function drawFormatBits(g: Grid, mask: number): void {
  const data = (ECL_M_FORMAT_BITS << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  const bits = ((data << 10) | rem) ^ 0x5412
  const size = g.size
  for (let i = 0; i <= 5; i++) g.setFunction(8, i, getBit(bits, i))
  g.setFunction(8, 7, getBit(bits, 6))
  g.setFunction(8, 8, getBit(bits, 7))
  g.setFunction(7, 8, getBit(bits, 8))
  for (let i = 9; i < 15; i++) g.setFunction(14 - i, 8, getBit(bits, i))
  for (let i = 0; i < 8; i++) g.setFunction(size - 1 - i, 8, getBit(bits, i))
  for (let i = 8; i < 15; i++) g.setFunction(8, size - 15 + i, getBit(bits, i))
  g.setFunction(8, size - 8, true) // always dark
}

function drawVersion(g: Grid, ver: number): void {
  if (ver < 7) return
  let rem = ver
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  const bits = (ver << 12) | rem
  for (let i = 0; i < 18; i++) {
    const bit = getBit(bits, i)
    const a = g.size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    g.setFunction(a, b, bit)
    g.setFunction(b, a, bit)
  }
}

function drawFunctionPatterns(g: Grid, ver: number): void {
  const size = g.size
  for (let i = 0; i < size; i++) {
    g.setFunction(6, i, i % 2 === 0)
    g.setFunction(i, 6, i % 2 === 0)
  }
  const finder = (x: number, y: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        const xx = x + dx
        const yy = y + dy
        if (xx >= 0 && xx < size && yy >= 0 && yy < size) g.setFunction(xx, yy, dist !== 2 && dist !== 4)
      }
    }
  }
  finder(3, 3)
  finder(size - 4, 3)
  finder(3, size - 4)
  const align = alignmentPositions(ver, size)
  const n = align.length
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          g.setFunction(align[i] + dx, align[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }
  drawFormatBits(g, 0) // placeholder, redrawn with the chosen mask
  drawVersion(g, ver)
}

function drawCodewords(g: Grid, data: number[]): void {
  const size = g.size
  let i = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        if (!g.isFunction[y][x] && i < data.length * 8) {
          g.modules[y][x] = getBit(data[i >>> 3], 7 - (i & 7))
          i++
        }
      }
    }
  }
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0
    case 1: return y % 2 === 0
    case 2: return x % 3 === 0
    case 3: return (x + y) % 3 === 0
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    default: return ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0
  }
}

function applyMask(g: Grid, mask: number): void {
  for (let y = 0; y < g.size; y++) {
    for (let x = 0; x < g.size; x++) {
      if (!g.isFunction[y][x] && maskBit(mask, x, y)) g.modules[y][x] = !g.modules[y][x]
    }
  }
}

function penaltyScore(m: boolean[][]): number {
  const size = m.length
  let result = 0
  const line = (get: (i: number) => boolean) => {
    let score = 0
    let runColor = get(0)
    let run = 1
    for (let i = 1; i < size; i++) {
      const c = get(i)
      if (c === runColor) {
        run++
      } else {
        if (run >= 5) score += PENALTY_N1 + (run - 5)
        runColor = c
        run = 1
      }
    }
    if (run >= 5) score += PENALTY_N1 + (run - 5)
    // Finder-like 1:1:3:1:1 with four light modules on one side (outside the symbol counts as light).
    const at = (i: number) => (i >= 0 && i < size ? get(i) : false)
    for (let i = -4; i < size; i++) {
      const core = at(i) && !at(i + 1) && at(i + 2) && at(i + 3) && at(i + 4) && !at(i + 5) && at(i + 6)
      if (!core) continue
      const before = !at(i - 1) && !at(i - 2) && !at(i - 3) && !at(i - 4)
      const after = !at(i + 7) && !at(i + 8) && !at(i + 9) && !at(i + 10)
      if (before || after) score += PENALTY_N3
    }
    return score
  }
  for (let y = 0; y < size; y++) result += line((x) => m[y][x])
  for (let x = 0; x < size; x++) result += line((y) => m[y][x])
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = m[y][x]
      if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) result += PENALTY_N2
    }
  }
  let dark = 0
  for (const row of m) for (const c of row) if (c) dark++
  const total = size * size
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1
  result += Math.max(0, k) * PENALTY_N4
  return result
}

/** Encodes text (UTF-8, byte mode, level M) as a QR symbol. Throws when it does not fit version 40. */
export function encodeQr(text: string, options: QrOptions = {}): QrMatrix {
  const bytes = Array.from(new TextEncoder().encode(text))
  let ver = Math.max(1, Math.min(40, options.minVersion ?? 1))
  for (; ; ver++) {
    if (ver > 40) throw new Error('QR payload too long')
    const ccBits = ver <= 9 ? 8 : 16
    if (bytes.length < 1 << ccBits && 4 + ccBits + bytes.length * 8 <= numDataCodewords(ver) * 8) break
  }

  const capacityBits = numDataCodewords(ver) * 8
  const bits: number[] = []
  const append = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }
  append(0x4, 4)
  append(bytes.length, ver <= 9 ? 8 : 16)
  for (const b of bytes) append(b, 8)
  append(0, Math.min(4, capacityBits - bits.length))
  append(0, (8 - (bits.length % 8)) % 8)
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) append(pad, 8)

  const data: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    data.push(byte)
  }

  const size = ver * 4 + 17
  const g = new Grid(size)
  drawFunctionPatterns(g, ver)
  drawCodewords(g, addEccAndInterleave(data, ver))

  let mask = options.mask ?? -1
  if (mask < 0 || mask > 7) {
    let best = Infinity
    for (let candidate = 0; candidate < 8; candidate++) {
      applyMask(g, candidate)
      drawFormatBits(g, candidate)
      const score = penaltyScore(g.modules)
      if (score < best) {
        best = score
        mask = candidate
      }
      applyMask(g, candidate) // XOR undoes it
    }
  }
  applyMask(g, mask)
  drawFormatBits(g, mask)
  return { size, version: ver, mask, modules: g.modules.map((row) => row.slice()) }
}
