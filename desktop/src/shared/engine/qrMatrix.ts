// Zero-dependency deterministic pure-TypeScript ISO/IEC 18004 QR Code matrix generator
// (Byte Mode, Versions 1..15, ECC Level L & M, full Reed-Solomon GF(256), 8-mask penalty scoring).
// Supports compact pairing URIs up to 412 UTF-8 bytes at ECC Level M (520 bytes at Level L).
// Zero Electron / DOM / Node dependencies.

import type { QrMatrix } from '../types/domain'

export type QrErrorCorrectionLevel = 'L' | 'M'

interface QrVersionEcSpec {
  readonly totalCodewords: number
  readonly ecPerBlock: number
  readonly g1Blocks: number
  readonly g1DataCw: number
  readonly g2Blocks: number
  readonly g2DataCw: number
}

// ISO/IEC 18004 Table 9 — ECC Level M (Versions 1..15)
const VERSION_SPEC_M: Readonly<Record<number, QrVersionEcSpec>> = {
  1: { totalCodewords: 26, ecPerBlock: 10, g1Blocks: 1, g1DataCw: 16, g2Blocks: 0, g2DataCw: 0 },
  2: { totalCodewords: 44, ecPerBlock: 16, g1Blocks: 1, g1DataCw: 28, g2Blocks: 0, g2DataCw: 0 },
  3: { totalCodewords: 70, ecPerBlock: 26, g1Blocks: 1, g1DataCw: 44, g2Blocks: 0, g2DataCw: 0 },
  4: { totalCodewords: 100, ecPerBlock: 18, g1Blocks: 2, g1DataCw: 32, g2Blocks: 0, g2DataCw: 0 },
  5: { totalCodewords: 134, ecPerBlock: 24, g1Blocks: 2, g1DataCw: 43, g2Blocks: 0, g2DataCw: 0 },
  6: { totalCodewords: 172, ecPerBlock: 16, g1Blocks: 4, g1DataCw: 27, g2Blocks: 0, g2DataCw: 0 },
  7: { totalCodewords: 196, ecPerBlock: 18, g1Blocks: 4, g1DataCw: 31, g2Blocks: 0, g2DataCw: 0 },
  8: { totalCodewords: 242, ecPerBlock: 22, g1Blocks: 2, g1DataCw: 38, g2Blocks: 2, g2DataCw: 39 },
  9: { totalCodewords: 292, ecPerBlock: 22, g1Blocks: 3, g1DataCw: 36, g2Blocks: 2, g2DataCw: 37 },
  10: { totalCodewords: 346, ecPerBlock: 26, g1Blocks: 4, g1DataCw: 43, g2Blocks: 1, g2DataCw: 44 },
  11: { totalCodewords: 404, ecPerBlock: 30, g1Blocks: 1, g1DataCw: 50, g2Blocks: 4, g2DataCw: 51 },
  12: { totalCodewords: 466, ecPerBlock: 22, g1Blocks: 6, g1DataCw: 36, g2Blocks: 2, g2DataCw: 37 },
  13: { totalCodewords: 532, ecPerBlock: 22, g1Blocks: 8, g1DataCw: 37, g2Blocks: 1, g2DataCw: 38 },
  14: { totalCodewords: 581, ecPerBlock: 24, g1Blocks: 4, g1DataCw: 40, g2Blocks: 5, g2DataCw: 41 },
  15: { totalCodewords: 655, ecPerBlock: 24, g1Blocks: 5, g1DataCw: 41, g2Blocks: 5, g2DataCw: 42 }
}

// ISO/IEC 18004 Table 9 — ECC Level L (Versions 1..15)
const VERSION_SPEC_L: Readonly<Record<number, QrVersionEcSpec>> = {
  1: { totalCodewords: 26, ecPerBlock: 7, g1Blocks: 1, g1DataCw: 19, g2Blocks: 0, g2DataCw: 0 },
  2: { totalCodewords: 44, ecPerBlock: 10, g1Blocks: 1, g1DataCw: 34, g2Blocks: 0, g2DataCw: 0 },
  3: { totalCodewords: 70, ecPerBlock: 15, g1Blocks: 1, g1DataCw: 55, g2Blocks: 0, g2DataCw: 0 },
  4: { totalCodewords: 100, ecPerBlock: 20, g1Blocks: 1, g1DataCw: 80, g2Blocks: 0, g2DataCw: 0 },
  5: { totalCodewords: 134, ecPerBlock: 26, g1Blocks: 1, g1DataCw: 108, g2Blocks: 0, g2DataCw: 0 },
  6: { totalCodewords: 172, ecPerBlock: 18, g1Blocks: 2, g1DataCw: 68, g2Blocks: 0, g2DataCw: 0 },
  7: { totalCodewords: 196, ecPerBlock: 20, g1Blocks: 2, g1DataCw: 78, g2Blocks: 0, g2DataCw: 0 },
  8: { totalCodewords: 242, ecPerBlock: 24, g1Blocks: 2, g1DataCw: 97, g2Blocks: 0, g2DataCw: 0 },
  9: { totalCodewords: 292, ecPerBlock: 30, g1Blocks: 2, g1DataCw: 116, g2Blocks: 0, g2DataCw: 0 },
  10: { totalCodewords: 346, ecPerBlock: 18, g1Blocks: 2, g1DataCw: 68, g2Blocks: 2, g2DataCw: 69 },
  11: { totalCodewords: 404, ecPerBlock: 20, g1Blocks: 4, g1DataCw: 81, g2Blocks: 0, g2DataCw: 0 },
  12: { totalCodewords: 466, ecPerBlock: 24, g1Blocks: 2, g1DataCw: 92, g2Blocks: 2, g2DataCw: 93 },
  13: { totalCodewords: 532, ecPerBlock: 26, g1Blocks: 4, g1DataCw: 107, g2Blocks: 0, g2DataCw: 0 },
  14: { totalCodewords: 581, ecPerBlock: 30, g1Blocks: 3, g1DataCw: 115, g2Blocks: 1, g2DataCw: 116 },
  15: { totalCodewords: 655, ecPerBlock: 22, g1Blocks: 5, g1DataCw: 87, g2Blocks: 1, g2DataCw: 88 }
}

// ISO/IEC 18004 Annex E Table E.1 — Alignment pattern coordinates (Versions 1..15)
const ALIGNMENT_CENTERS: Readonly<Record<number, readonly number[]>> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
  15: [6, 26, 48, 70]
}

const MIN_QR_VERSION = 1
const MAX_QR_VERSION = 15

// ---------------------------------------------------------------------------
// GF(256) Arithmetic (Primitive Polynomial x^8 + x^4 + x^3 + x^2 + 1 = 0x11D)
// ---------------------------------------------------------------------------

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)

;(() => {
  let x = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) {
      x ^= 0x11d
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
})()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function buildRsGeneratorPoly(ecDegree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < ecDegree; i += 1) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function computeRsRemainder(data: Uint8Array, ecDegree: number): Uint8Array {
  const gen = buildRsGeneratorPoly(ecDegree)
  const rem = new Uint8Array(ecDegree)
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0]
    for (let j = 0; j < ecDegree - 1; j += 1) {
      rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor)
    }
    rem[ecDegree - 1] = gfMul(gen[ecDegree], factor)
  }
  return rem
}

// ---------------------------------------------------------------------------
// Bitstream Encoding, Block Splitting & Interleaving
// ---------------------------------------------------------------------------

function getVersionSpec(version: number, level: QrErrorCorrectionLevel): QrVersionEcSpec {
  const table = level === 'L' ? VERSION_SPEC_L : VERSION_SPEC_M
  return table[version]
}

function totalDataCodewords(spec: QrVersionEcSpec): number {
  return spec.g1Blocks * spec.g1DataCw + spec.g2Blocks * spec.g2DataCw
}

function selectVersionForByteLength(byteLen: number, level: QrErrorCorrectionLevel): number {
  for (let v = MIN_QR_VERSION; v <= MAX_QR_VERSION; v += 1) {
    const spec = getVersionSpec(v, level)
    const countBits = v <= 9 ? 8 : 16
    const requiredBits = 4 + countBits + byteLen * 8
    const capacityBits = totalDataCodewords(spec) * 8
    if (requiredBits <= capacityBits) {
      return v
    }
  }
  throw new Error(
    `QR payload (${byteLen} UTF-8 bytes) exceeds Version ${MAX_QR_VERSION} capacity at ECC level ${level}`
  )
}

function encodeByteModeDataCodewords(
  bytes: Uint8Array,
  version: number,
  dataCapacityBytes: number
): Uint8Array {
  const bits: number[] = []
  const pushBits = (val: number, bitCount: number): void => {
    for (let i = bitCount - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1)
    }
  }

  // Mode indicator: Byte mode = 0100
  pushBits(0b0100, 4)
  // Character count indicator: 8 bits for v1..9, 16 bits for v10..26
  pushBits(bytes.byteLength, version <= 9 ? 8 : 16)
  for (let i = 0; i < bytes.byteLength; i += 1) {
    pushBits(bytes[i], 8)
  }

  const capacityBits = dataCapacityBytes * 8
  const terminatorLen = Math.min(4, capacityBits - bits.length)
  for (let i = 0; i < terminatorLen; i += 1) {
    bits.push(0)
  }
  while (bits.length % 8 !== 0) {
    bits.push(0)
  }

  const out = new Uint8Array(dataCapacityBytes)
  const filledBytes = bits.length / 8
  for (let i = 0; i < filledBytes; i += 1) {
    let b = 0
    for (let bit = 0; bit < 8; bit += 1) {
      b = (b << 1) | bits[i * 8 + bit]
    }
    out[i] = b
  }

  // Pad codewords alternating 0xEC, 0x11
  for (let i = filledBytes; i < dataCapacityBytes; i += 1) {
    out[i] = (i - filledBytes) % 2 === 0 ? 0xec : 0x11
  }
  return out
}

function buildInterleavedBitStream(dataCodewords: Uint8Array, spec: QrVersionEcSpec): number[] {
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []

  let offset = 0
  for (let b = 0; b < spec.g1Blocks; b += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.g1DataCw)
    dataBlocks.push(block)
    ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock))
    offset += spec.g1DataCw
  }
  for (let b = 0; b < spec.g2Blocks; b += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.g2DataCw)
    dataBlocks.push(block)
    ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock))
    offset += spec.g2DataCw
  }

  const maxDataLen = Math.max(spec.g1DataCw, spec.g2DataCw)
  const finalCodewords: number[] = []

  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      if (i < dataBlocks[b].length) {
        finalCodewords.push(dataBlocks[b][i])
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < ecBlocks.length; b += 1) {
      finalCodewords.push(ecBlocks[b][i])
    }
  }

  const bits: number[] = []
  for (const cw of finalCodewords) {
    for (let shift = 7; shift >= 0; shift -= 1) {
      bits.push((cw >>> shift) & 1)
    }
  }
  return bits
}

// ---------------------------------------------------------------------------
// BCH Format & Version Information Encoders (ISO/IEC 18004 Annex C & D)
// ---------------------------------------------------------------------------

export function computeQrFormatBits(level: QrErrorCorrectionLevel, maskPattern: number): number {
  // ISO/IEC 18004 Table 12: L = 01, M = 00
  const ecIndicator = level === 'L' ? 0b01 : 0b00
  const data = (ecIndicator << 3) | (maskPattern & 0b111)
  let rem = data << 10
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >>> bit) & 1) {
      rem ^= 0x537 << (bit - 10)
    }
  }
  return ((data << 10) | rem) ^ 0x5412
}

export function computeQrVersionBits(version: number): number {
  let rem = version << 12
  for (let bit = 17; bit >= 12; bit -= 1) {
    if ((rem >>> bit) & 1) {
      rem ^= 0x1f25 << (bit - 12)
    }
  }
  return (version << 12) | rem
}

// ---------------------------------------------------------------------------
// Matrix Construction, Masking & ISO/IEC 18004 Penalty Scoring
// ---------------------------------------------------------------------------

function createBlankGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array<boolean>(size).fill(false))
}

function drawFinderWithSeparator(
  modules: boolean[][],
  isFunction: boolean[][],
  topRow: number,
  leftCol: number
): void {
  const size = modules.length
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = topRow + dr
      const c = leftCol + dc
      if (r < 0 || r >= size || c < 0 || c >= size) continue
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
      const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6
      const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
      modules[r][c] = inOuter && (isBorder || isCenter)
      isFunction[r][c] = true
    }
  }
}

function drawAlignmentPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  centerRow: number,
  centerCol: number
): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const r = centerRow + dr
      const c = centerCol + dc
      const dist = Math.max(Math.abs(dr), Math.abs(dc))
      modules[r][c] = dist === 0 || dist === 2
      isFunction[r][c] = true
    }
  }
}

function placeFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  version: number
): void {
  const size = modules.length

  // 1. Finder patterns + 1-module white separators
  drawFinderWithSeparator(modules, isFunction, 0, 0)
  drawFinderWithSeparator(modules, isFunction, 0, size - 7)
  drawFinderWithSeparator(modules, isFunction, size - 7, 0)

  // 2. Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0
    if (!isFunction[6][i]) {
      modules[6][i] = dark
      isFunction[6][i] = true
    }
    if (!isFunction[i][6]) {
      modules[i][6] = dark
      isFunction[i][6] = true
    }
  }

  // 3. Alignment patterns
  const centers = ALIGNMENT_CENTERS[version]
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      const isTopLeft = i === 0 && j === 0
      const isTopRight = i === 0 && j === centers.length - 1
      const isBottomLeft = i === centers.length - 1 && j === 0
      if (isTopLeft || isTopRight || isBottomLeft) continue
      drawAlignmentPattern(modules, isFunction, centers[i], centers[j])
    }
  }

  // 4. Reserve format information modules + fixed dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      isFunction[8][i] = true
      isFunction[i][8] = true
    }
  }
  for (let i = 0; i < 8; i += 1) {
    isFunction[8][size - 1 - i] = true
  }
  for (let i = 0; i < 7; i += 1) {
    isFunction[size - 1 - i][8] = true
  }
  // Fixed dark module at (4 * version + 9, 8)
  modules[4 * version + 9][8] = true
  isFunction[4 * version + 9][8] = true

  // 5. Version information blocks (Versions >= 7)
  if (version >= 7) {
    const verBits = computeQrVersionBits(version)
    for (let i = 0; i < 18; i += 1) {
      const bit = ((verBits >>> i) & 1) === 1
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      modules[a][b] = bit
      isFunction[a][b] = true
      modules[b][a] = bit
      isFunction[b][a] = true
    }
  }
}

function writeFormatInfo(
  modules: boolean[][],
  level: QrErrorCorrectionLevel,
  maskPattern: number
): void {
  const size = modules.length
  const bits = computeQrFormatBits(level, maskPattern)
  const bitAt = (idx: number): boolean => ((bits >>> idx) & 1) === 1

  // Copy 1 (around top-left finder): bit 0 at (0,8) .. bit 14 at (8,0)
  for (let i = 0; i <= 5; i += 1) {
    modules[i][8] = bitAt(i)
  }
  modules[7][8] = bitAt(6)
  modules[8][8] = bitAt(7)
  modules[8][7] = bitAt(8)
  for (let i = 9; i <= 14; i += 1) {
    modules[8][14 - i] = bitAt(i)
  }

  // Copy 2 (top-right & bottom-left): bit 0 at (8, size-1) .. bit 14 at (size-1, 8)
  for (let i = 0; i <= 7; i += 1) {
    modules[8][size - 1 - i] = bitAt(i)
  }
  for (let i = 8; i <= 14; i += 1) {
    modules[size - 15 + i][8] = bitAt(i)
  }
}

function placeDataBits(modules: boolean[][], isFunction: boolean[][], bits: readonly number[]): void {
  const size = modules.length
  let bitIdx = 0
  let upward = true

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5
    }
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step
      for (let dc = 0; dc < 2; dc += 1) {
        const c = rightCol - dc
        if (isFunction[r][c]) continue
        modules[r][c] = bitIdx < bits.length ? bits[bitIdx] === 1 : false
        bitIdx += 1
      }
    }
    upward = !upward
  }
}

function maskCondition(maskPattern: number, row: number, col: number): boolean {
  switch (maskPattern) {
    case 0:
      return (row + col) % 2 === 0
    case 1:
      return row % 2 === 0
    case 2:
      return col % 3 === 0
    case 3:
      return (row + col) % 3 === 0
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
    default:
      return false
  }
}

function applyMaskClone(
  baseModules: boolean[][],
  isFunction: boolean[][],
  maskPattern: number
): boolean[][] {
  const size = baseModules.length
  const out = createBlankGrid(size)
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const flip = !isFunction[r][c] && maskCondition(maskPattern, r, c)
      out[r][c] = flip ? !baseModules[r][c] : baseModules[r][c]
    }
  }
  return out
}

function evaluatePenaltyScore(modules: boolean[][]): number {
  const size = modules.length
  let score = 0

  // Rule 1: Runs of >= 5 same-color modules in rows and columns
  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r][0]
    let runLen = 1
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5)
        runColor = modules[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5)
  }

  for (let c = 0; c < size; c += 1) {
    let runColor = modules[0][c]
    let runLen = 1
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5)
        runColor = modules[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5)
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c]
      if (modules[r][c + 1] === v && modules[r + 1][c] === v && modules[r + 1][c + 1] === v) {
        score += 3
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const matchesFinderLike = (line: readonly boolean[], start: number): boolean => {
    const p1 =
      line[start] &&
      !line[start + 1] &&
      line[start + 2] &&
      line[start + 3] &&
      line[start + 4] &&
      !line[start + 5] &&
      line[start + 6] &&
      !line[start + 7] &&
      !line[start + 8] &&
      !line[start + 9] &&
      !line[start + 10]
    const p2 =
      !line[start] &&
      !line[start + 1] &&
      !line[start + 2] &&
      !line[start + 3] &&
      line[start + 4] &&
      !line[start + 5] &&
      line[start + 6] &&
      line[start + 7] &&
      line[start + 8] &&
      !line[start + 9] &&
      line[start + 10]
    return p1 || p2
  }

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c <= size - 11; c += 1) {
      if (matchesFinderLike(modules[r], c)) score += 40
    }
  }
  const colBuf = new Array<boolean>(size)
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r < size; r += 1) colBuf[r] = modules[r][c]
    for (let r = 0; r <= size - 11; r += 1) {
      if (matchesFinderLike(colBuf, r)) score += 40
    }
  }

  // Rule 4: Dark/light ratio balance
  let darkCount = 0
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) darkCount += 1
    }
  }
  const total = size * size
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total)
  score += k * 10

  return score
}

const utf8Encoder = new TextEncoder()

/**
 * Deterministically generates a standards-compliant ISO/IEC 18004 QR Code boolean matrix
 * (`true` = dark module, `false` = light module) for compact UTF-8 strings / pairing URIs.
 */
export function generateQrMatrix(
  text: string,
  level: QrErrorCorrectionLevel = 'M'
): QrMatrix {
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('QR payload text must be a non-empty string')
  }
  const bytes = utf8Encoder.encode(text)
  const version = selectVersionForByteLength(bytes.byteLength, level)
  const spec = getVersionSpec(version, level)
  const dataCapacity = totalDataCodewords(spec)
  const dataCodewords = encodeByteModeDataCodewords(bytes, version, dataCapacity)
  const bitStream = buildInterleavedBitStream(dataCodewords, spec)

  const size = 21 + 4 * (version - 1)
  const baseModules = createBlankGrid(size)
  const isFunction = createBlankGrid(size)

  placeFunctionPatterns(baseModules, isFunction, version)
  placeDataBits(baseModules, isFunction, bitStream)

  let bestModules: boolean[][] | null = null
  let bestScore = Number.POSITIVE_INFINITY

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = applyMaskClone(baseModules, isFunction, mask)
    writeFormatInfo(candidate, level, mask)
    const score = evaluatePenaltyScore(candidate)
    if (score < bestScore) {
      bestScore = score
      bestModules = candidate
    }
  }

  return {
    version,
    size,
    modules: bestModules!
  }
}
