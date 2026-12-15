import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MOBILE_DRAFT_INBOX_DIR,
  MOBILE_DRAFT_MAX_BYTES,
  MOBILE_PROJECTION_DIR,
  MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS,
  MOBILE_PROJECTION_MANIFEST_FILENAME,
  type MobileDraftPayloadV1,
  type MobileProjectionPayloadV1
} from '../src/shared/types/domain'
import {
  MobileSyncCodecError,
  decodeHfdraft,
  decodeHfproj,
  deriveMobileSyncKey,
  encodeHfdraft,
  encodeHfproj,
  fromBase64Strict,
  fromHex,
  isValidMobileDraftFileName,
  parseMobilePairingUri,
  toBase64,
  toHex,
  validateMobileProjectionManifest
} from '../src/shared/engine/mobileSyncCodec'
import {
  computeQrFormatBits,
  computeQrVersionBits,
  generateQrMatrix
} from '../src/shared/engine/qrMatrix'
import {
  IMPORT_PRESETS,
  detectImportPreset,
  normalizePresetTable,
  parseDelimitedTable
} from '../src/shared/engine/importPresets'
import { buildCsvImportPreview } from '../src/shared/engine/csv'
import { toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from '../src/shared/engine/money'
import { SqliteEngine, runSqliteMaintenance } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../src/main/db/profiles'
import { createRepositories } from '../src/main/db/repositories'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'
import {
  SYNC_MANIFEST_FILENAME,
  SyncMirrorError,
  SyncMirrorService,
  type WebdavFetchFn
} from '../src/main/services/sync/syncMirrorService'
import { IPC_CHANNELS } from '../src/shared/types/ipc'
import { createFolioApi, type IpcRendererLike } from '../src/preload/index'

const GOLDEN_VECTORS_PATH = path.resolve(
  __dirname,
  '../../docs/mobile-crypto-golden-vectors.json'
)

interface GoldenVectorsFile {
  schemaVersion: number
  hfproj: {
    passphrase: string
    saltHex: string
    saltBase64: string
    ivHex: string
    ivBase64: string
    derivedKeyHex: string
    headerJsonByteLength: number
    aadByteLength: number
    header: Record<string, unknown>
    headerJsonUtf8: string
    aadHex: string
    payload: MobileProjectionPayloadV1
    payloadJsonUtf8: string
    ciphertextHex: string
    authTagHex: string
    frameBase64: string
    frameSha256: string
    frameSizeBytes: number
    manifest: Record<string, unknown>
  }
  hfdraft: {
    passphrase: string
    saltHex: string
    saltBase64: string
    ivHex: string
    ivBase64: string
    derivedKeyHex: string
    fileName: string
    headerJsonByteLength: number
    aadByteLength: number
    header: Record<string, unknown>
    headerJsonUtf8: string
    aadHex: string
    payload: MobileDraftPayloadV1
    payloadJsonUtf8: string
    ciphertextHex: string
    authTagHex: string
    frameBase64: string
    frameSha256: string
    frameSizeBytes: number
  }
}

function createMockSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const str = buf.toString('utf-8')
      if (!str.startsWith('enc:')) throw new Error('corrupt')
      return str.slice(4)
    }
  }
}

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function openRealDb(dbPath: string): SqliteEngine {
  const engine = new SqliteEngine(dbPath)
  openEngines.push(engine)
  initializeFreshDatabase(engine, { profile: 'real' })
  return engine
}

afterEach(() => {
  while (openEngines.length > 0) {
    try {
      openEngines.pop()?.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

// Independent QR matrix reader/verifier to prove ISO/IEC 18004 compliance end-to-end
function readFormatBitsCopy1(modules: boolean[][]): number {
  let bits = 0
  const coords: Array<[number, number]> = [
    [0, 8],
    [1, 8],
    [2, 8],
    [3, 8],
    [4, 8],
    [5, 8],
    [7, 8],
    [8, 8],
    [8, 7],
    [8, 5],
    [8, 4],
    [8, 3],
    [8, 2],
    [8, 1],
    [8, 0]
  ]
  for (let i = 0; i < 15; i += 1) {
    if (modules[coords[i][0]][coords[i][1]]) {
      bits |= 1 << i
    }
  }
  return bits
}

function readFormatBitsCopy2(modules: boolean[][]): number {
  const size = modules.length
  let bits = 0
  for (let i = 0; i <= 7; i += 1) {
    if (modules[8][size - 1 - i]) bits |= 1 << i
  }
  for (let i = 8; i <= 14; i += 1) {
    if (modules[size - 15 + i][8]) bits |= 1 << i
  }
  return bits
}

function readVersionBitsBottomLeft(modules: boolean[][]): number {
  const size = modules.length
  let bits = 0
  for (let i = 0; i < 18; i += 1) {
    const r = size - 11 + (i % 3)
    const c = Math.floor(i / 3)
    if (modules[r][c]) bits |= 1 << i
  }
  return bits
}

function decodeQrBytePayloadM(modules: boolean[][], version: number): string {
  const size = modules.length
  const fmt1 = readFormatBitsCopy1(modules)
  const fmt2 = readFormatBitsCopy2(modules)
  expect(fmt1).toBe(fmt2)

  // Recover mask pattern by matching against valid BCH format codewords for Level M
  let maskPattern = -1
  for (let m = 0; m < 8; m += 1) {
    if (computeQrFormatBits('M', m) === fmt1) {
      maskPattern = m
      break
    }
  }
  expect(maskPattern).toBeGreaterThanOrEqual(0)

  const ALIGN: Record<number, number[]> = {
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
  const SPEC_M: Record<number, [number, number, number, number, number]> = {
    1: [10, 1, 16, 0, 0],
    2: [16, 1, 28, 0, 0],
    3: [26, 1, 44, 0, 0],
    4: [18, 2, 32, 0, 0],
    5: [24, 2, 43, 0, 0],
    6: [16, 4, 27, 0, 0],
    7: [18, 4, 31, 0, 0],
    8: [22, 2, 38, 2, 39],
    9: [22, 3, 36, 2, 37],
    10: [26, 4, 43, 1, 44],
    11: [30, 1, 50, 4, 51],
    12: [22, 6, 36, 2, 37],
    13: [22, 8, 37, 1, 38],
    14: [24, 4, 40, 5, 41],
    15: [24, 5, 41, 5, 42]
  }

  // Mark function modules identically to ISO/IEC 18004
  const fn = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const markRect = (r0: number, c0: number, h: number, w: number) => {
    for (let r = r0; r < r0 + h; r += 1) {
      for (let c = c0; c < c0 + w; c += 1) {
        if (r >= 0 && r < size && c >= 0 && c < size) fn[r][c] = true
      }
    }
  }
  markRect(0, 0, 9, 9)
  markRect(0, size - 8, 9, 8)
  markRect(size - 8, 0, 8, 9)
  for (let i = 0; i < size; i += 1) {
    fn[6][i] = true
    fn[i][6] = true
  }
  const centers = ALIGN[version]
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue
      }
      markRect(centers[i] - 2, centers[j] - 2, 5, 5)
    }
  }
  if (version >= 7) {
    markRect(size - 11, 0, 3, 6)
    markRect(0, size - 11, 6, 3)
  }

  const maskHit = (r: number, c: number): boolean => {
    switch (maskPattern) {
      case 0:
        return (r + c) % 2 === 0
      case 1:
        return r % 2 === 0
      case 2:
        return c % 3 === 0
      case 3:
        return (r + c) % 3 === 0
      case 4:
        return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
      case 5:
        return ((r * c) % 2) + ((r * c) % 3) === 0
      case 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
      case 7:
        return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
      default:
        return false
    }
  }

  const rawBits: number[] = []
  let upward = true
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step
      for (let dc = 0; dc < 2; dc += 1) {
        const c = rightCol - dc
        if (fn[r][c]) continue
        const bit = modules[r][c] !== maskHit(r, c) ? 1 : 0
        rawBits.push(bit)
      }
    }
    upward = !upward
  }

  const [ecPerBlock, g1Blocks, g1DataCw, g2Blocks, g2DataCw] = SPEC_M[version]
  const totalBlocks = g1Blocks + g2Blocks
  const totalDataCw = g1Blocks * g1DataCw + g2Blocks * g2DataCw
  const totalCw = totalDataCw + totalBlocks * ecPerBlock
  const codewords: number[] = []
  for (let i = 0; i < totalCw; i += 1) {
    let b = 0
    for (let bit = 0; bit < 8; bit += 1) {
      b = (b << 1) | rawBits[i * 8 + bit]
    }
    codewords.push(b)
  }

  // Deinterleave data blocks and EC blocks
  const blockDataLens = [
    ...Array<number>(g1Blocks).fill(g1DataCw),
    ...Array<number>(g2Blocks).fill(g2DataCw)
  ]
  const dataBlocks: number[][] = Array.from({ length: totalBlocks }, () => [])
  const ecBlocks: number[][] = Array.from({ length: totalBlocks }, () => [])
  let idx = 0
  const maxDataLen = Math.max(g1DataCw, g2DataCw)
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      if (i < blockDataLens[b]) dataBlocks[b].push(codewords[idx++])
    }
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      ecBlocks[b].push(codewords[idx++])
    }
  }

  // Verify Reed-Solomon syndromes === 0 for every block (proves 100% valid ECC codewords!)
  const exp = new Uint8Array(512)
  const log = new Uint8Array(256)
  let x = 1
  for (let i = 0; i < 255; i += 1) {
    exp[i] = x
    log[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) exp[i] = exp[i - 255]
  const gfMul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : exp[log[a] + log[b]])

  for (let b = 0; b < totalBlocks; b += 1) {
    const cw = [...dataBlocks[b], ...ecBlocks[b]]
    for (let s = 0; s < ecPerBlock; s += 1) {
      let acc = 0
      const alpha = exp[s]
      for (const byte of cw) {
        acc = gfMul(acc, alpha) ^ byte
      }
      expect(acc).toBe(0)
    }
  }

  // Reconstruct data bitstream & extract Byte Mode UTF-8 string
  const flatData = dataBlocks.flat()
  const dataBits: number[] = []
  for (const byte of flatData) {
    for (let shift = 7; shift >= 0; shift -= 1) dataBits.push((byte >>> shift) & 1)
  }
  let pos = 0
  const readBits = (n: number): number => {
    let v = 0
    for (let i = 0; i < n; i += 1) v = (v << 1) | dataBits[pos++]
    return v
  }
  expect(readBits(4)).toBe(0b0100) // Byte mode
  const byteLen = readBits(version <= 9 ? 8 : 16)
  const outBytes = new Uint8Array(byteLen)
  for (let i = 0; i < byteLen; i += 1) outBytes[i] = readBits(8)
  return new TextDecoder('utf-8', { fatal: true }).decode(outBytes)
}

describe('v1.9.2 Mobile Companion Sync Engine, Golden Crypto Vectors, QR, Presets & SQLite Maintenance', () => {
  it('matches docs/mobile-crypto-golden-vectors.json byte-for-byte for both GSPROJ v1 and GSDRAFT v1', () => {
    expect(fs.existsSync(GOLDEN_VECTORS_PATH)).toBe(true)
    const vectors = JSON.parse(fs.readFileSync(GOLDEN_VECTORS_PATH, 'utf-8')) as GoldenVectorsFile

    // 1. GSPROJ golden vector
    const projSalt = fromHex(vectors.gsproj.saltHex)
    const projIv = fromHex(vectors.gsproj.ivHex)
    expect(toHex(deriveMobileSyncKey(vectors.gsproj.passphrase, projSalt))).toBe(
      vectors.gsproj.derivedKeyHex
    )

    const encodedProj = encodeHfproj({
      passphrase: vectors.gsproj.passphrase,
      payload: vectors.gsproj.payload,
      sourceLedgerRevision: Number(vectors.gsproj.header.sourceLedgerRevision),
      sourceLedgerSha256: String(vectors.gsproj.header.sourceLedgerSha256),
      compression: 'none',
      salt: projSalt,
      iv: projIv,
      createdAt: String(vectors.gsproj.header.createdAt)
    })

    expect(encodedProj.headerJsonBytes.byteLength).toBe(vectors.gsproj.headerJsonByteLength)
    expect(encodedProj.aadBytes.byteLength).toBe(10 + vectors.gsproj.headerJsonByteLength)
    expect(encodedProj.aadBytes.byteLength).toBe(vectors.gsproj.aadByteLength)
    expect(toHex(encodedProj.aadBytes)).toBe(vectors.gsproj.aadHex)
    expect(toHex(encodedProj.ciphertext)).toBe(vectors.gsproj.ciphertextHex)
    expect(toHex(encodedProj.authTag)).toBe(vectors.gsproj.authTagHex)
    expect(toBase64(encodedProj.frame)).toBe(vectors.gsproj.frameBase64)
    expect(encodedProj.sha256).toBe(vectors.gsproj.frameSha256)
    expect(encodedProj.sizeBytes).toBe(vectors.gsproj.frameSizeBytes)

    const decodedProj = decodeHfproj(
      fromBase64Strict(vectors.gsproj.frameBase64),
      vectors.gsproj.passphrase
    )
    expect(decodedProj.header).toEqual(vectors.gsproj.header)
    expect(decodedProj.payload).toEqual(vectors.gsproj.payload)
    expect(decodedProj.sha256).toBe(vectors.gsproj.frameSha256)

    // Verify golden manifest validates against strict 16-key allowlist
    const validManifest = validateMobileProjectionManifest(vectors.gsproj.manifest)
    expect(Object.keys(validManifest).sort()).toEqual(
      [...MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS].sort()
    )

    // Verify optional gzip compression round-trip for GSPROJ
    const gzProj = encodeHfproj({
      passphrase: vectors.gsproj.passphrase,
      payload: vectors.gsproj.payload,
      sourceLedgerRevision: 9,
      sourceLedgerSha256: String(vectors.gsproj.header.sourceLedgerSha256),
      compression: 'gzip'
    })
    const gzDecoded = decodeHfproj(gzProj.frame, vectors.gsproj.passphrase)
    expect(gzDecoded.header.compression).toBe('gzip')
    expect(gzDecoded.payload).toEqual(vectors.gsproj.payload)

    // 2. GSDRAFT golden vector
    const draftSalt = fromHex(vectors.gsdraft.saltHex)
    const draftIv = fromHex(vectors.gsdraft.ivHex)
    expect(toHex(deriveMobileSyncKey(vectors.gsdraft.passphrase, draftSalt))).toBe(
      vectors.gsdraft.derivedKeyHex
    )

    const encodedDraft = encodeHfdraft({
      passphrase: vectors.gsdraft.passphrase,
      payload: vectors.gsdraft.payload,
      seq: Number(vectors.gsdraft.header.seq),
      salt: draftSalt,
      iv: draftIv,
      createdAt: String(vectors.gsdraft.header.createdAt)
    })

    expect(encodedDraft.headerJsonBytes.byteLength).toBe(vectors.gsdraft.headerJsonByteLength)
    expect(encodedDraft.aadBytes.byteLength).toBe(11 + vectors.gsdraft.headerJsonByteLength)
    expect(encodedDraft.aadBytes.byteLength).toBe(vectors.gsdraft.aadByteLength)
    expect(toHex(encodedDraft.aadBytes)).toBe(vectors.gsdraft.aadHex)
    expect(toHex(encodedDraft.ciphertext)).toBe(vectors.gsdraft.ciphertextHex)
    expect(toHex(encodedDraft.authTag)).toBe(vectors.gsdraft.authTagHex)
    expect(toBase64(encodedDraft.frame)).toBe(vectors.gsdraft.frameBase64)
    expect(encodedDraft.sha256).toBe(vectors.gsdraft.frameSha256)
    expect(encodedDraft.sizeBytes).toBe(vectors.gsdraft.frameSizeBytes)
    expect(encodedDraft.fileName).toBe(vectors.gsdraft.fileName)
    expect(isValidMobileDraftFileName(encodedDraft.fileName)).toBe(true)

    const decodedDraft = decodeHfdraft(
      fromBase64Strict(vectors.gsdraft.frameBase64),
      vectors.gsdraft.passphrase
    )
    expect(decodedDraft.header).toEqual(vectors.gsdraft.header)
    expect(decodedDraft.payload).toEqual(vectors.gsdraft.payload)
    expect(decodedDraft.sha256).toBe(vectors.gsdraft.frameSha256)
  })

  it('rejects AAD/ciphertext/tag tampering, wrong passphrase, >256 KiB drafts, path-traversal filenames, and leaky projection manifests', () => {
    const vectors = JSON.parse(fs.readFileSync(GOLDEN_VECTORS_PATH, 'utf-8')) as GoldenVectorsFile
    const projFrame = fromBase64Strict(vectors.gsproj.frameBase64)
    const draftFrame = fromBase64Strict(vectors.gsdraft.frameBase64)

    // Wrong passphrase
    expect(() => decodeHfproj(projFrame, 'wrong-passphrase')).toThrow(MobileSyncCodecError)
    expect(() => decodeHfdraft(draftFrame, 'wrong-passphrase')).toThrow(MobileSyncCodecError)

    // Tampered magic
    const badMagicProj = new Uint8Array(projFrame)
    badMagicProj[0] ^= 0x01
    expect(() => decodeHfproj(badMagicProj, vectors.gsproj.passphrase)).toThrow(
      expect.objectContaining({ code: 'INVALID_MAGIC' })
    )

    // Tampered AAD header JSON (flipping digit inside createdAt timestamp, still valid JSON!)
    const tamperedAadProj = new Uint8Array(projFrame)
    const headerSliceStr = Buffer.from(
      tamperedAadProj.subarray(10, 10 + vectors.gsproj.headerJsonByteLength)
    ).toString('utf-8')
    const tsPos = headerSliceStr.indexOf('2026-12-15')
    expect(tsPos).toBeGreaterThan(0)
    tamperedAadProj[10 + tsPos + 9] = '6'.charCodeAt(0) // 2026-12-15 -> 2026-12-16
    expect(() => decodeHfproj(tamperedAadProj, vectors.gsproj.passphrase)).toThrow(
      expect.objectContaining({ code: 'DECRYPT_FAILED' })
    )

    // Tampered ciphertext byte
    const tamperedCtDraft = new Uint8Array(draftFrame)
    tamperedCtDraft[vectors.gsdraft.aadByteLength + 4] ^= 0xff
    expect(() => decodeHfdraft(tamperedCtDraft, vectors.gsdraft.passphrase)).toThrow(
      expect.objectContaining({ code: 'DECRYPT_FAILED' })
    )

    // Tampered 16-byte AuthTag
    const tamperedTagDraft = new Uint8Array(draftFrame)
    tamperedTagDraft[tamperedTagDraft.length - 1] ^= 0x80
    expect(() => decodeHfdraft(tamperedTagDraft, vectors.gsdraft.passphrase)).toThrow(
      expect.objectContaining({ code: 'DECRYPT_FAILED' })
    )

    // > 256 KiB draft rejection on BOTH decode and encode
    const oversizeBuf = new Uint8Array(MOBILE_DRAFT_MAX_BYTES + 1)
    expect(() => decodeHfdraft(oversizeBuf, vectors.gsdraft.passphrase)).toThrow(
      expect.objectContaining({ code: 'FILE_TOO_LARGE' })
    )
    expect(() =>
      encodeHfdraft({
        passphrase: vectors.gsdraft.passphrase,
        seq: 99,
        payload: {
          ...vectors.gsdraft.payload,
          payload: {
            ...vectors.gsdraft.payload.payload,
            note: 'X'.repeat(MOBILE_DRAFT_MAX_BYTES)
          }
        }
      })
    ).toThrow(expect.objectContaining({ code: 'FILE_TOO_LARGE' }))

    // Path traversal & sensitive-text draft filenames rejected strictly
    expect(isValidMobileDraftFileName('../draft-dev-android-9f2a1c3b-00000001-a1b2c3d4e5f6.gsdraft')).toBe(false)
    expect(isValidMobileDraftFileName('sub/draft-dev-android-9f2a1c3b-00000001-a1b2c3d4e5f6.gsdraft')).toBe(false)
    expect(isValidMobileDraftFileName('draft-short-00000001-a1b2c3d4e5f6.gsdraft')).toBe(false)
    expect(isValidMobileDraftFileName('draft-dev-android-9f2a1c3b-00000001-AAPL-500000.gsdraft')).toBe(false)
    expect(isValidMobileDraftFileName('draft-dev-android-9f2a1c3b-00000001-a1b2c3d4e5f6.json')).toBe(false)

    // Extra sensitive key in mobile/projection-manifest.json MUST be rejected
    for (const leakyKey of ['netWorthBaseMinor', 'accounts', 'holdings', 'hostname', 'passphrase']) {
      expect(() =>
        validateMobileProjectionManifest({
          ...vectors.gsproj.manifest,
          [leakyKey]: 'LEAKED'
        })
      ).toThrow(expect.objectContaining({ code: 'MANIFEST_EXTRA_KEY' }))
    }
  })

  it('executes full end-to-end folder push -> .gsproj emission -> inbox/*.gsdraft scan/dedup/commit -> acknowledgedDraftIds in next .gsproj, and blocks demo profile', async () => {
    const tmpRoot = makeTempDir('hf-v192-mobile-e2e-')
    const syncDir = path.join(tmpRoot, 'Syncthing-Gildstep')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)

    const engine = openRealDb(storagePaths.realDbPath)
    const repos = createRepositories(engine)
    const groups = repos.portfolio.listGroups()
    const brokerAcc = repos.portfolio.upsertAccount({
      name: 'CANARY-ACCOUNT-ALPHA',
      institution: 'EASTMONEY',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: groups[0].id
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-10',
      accountId: brokerAcc.id,
      linkCashAccount: true,
      grossAmountMinor: 5_000_000, // 50,000 CNY
      currency: 'CNY',
      note: 'Initial seed deposit'
    })

    const passphrase = 'v192-e2e-strong-passphrase'
    const svc = new SyncMirrorService({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage: createMockSafeStorage()
    })
    await svc.updateSettings({
      enabled: true,
      mode: 'folder',
      folderPath: syncDir,
      deviceName: 'CANARY-LOCAL-PC-HOSTNAME',
      syncPassphrase: passphrase,
      publishMobileProjection: true
    })

    // 1. Demo profile MUST NEVER publish .gsproj or touch inbox!
    await expect(
      svc.publishMobileProjectionNow({ engine, activeProfile: 'demo' })
    ).rejects.toThrow(SyncMirrorError)
    await expect(
      svc.scanMobileDraftInbox({ activeProfile: 'demo' })
    ).rejects.toThrow(SyncMirrorError)
    await expect(
      svc.commitMobileDraftInboxItems({
        engine,
        activeProfile: 'demo',
        draftIds: ['11111111-1111-4111-8111-111111111111']
      })
    ).rejects.toThrow(SyncMirrorError)
    await expect(
      svc.dismissMobileDraftInboxItem({
        activeProfile: 'demo',
        draftId: '11111111-1111-4111-8111-111111111111'
      })
    ).rejects.toThrow(SyncMirrorError)

    // 2. Real-profile push automatically emits .gsbackup + mobile/projection-manifest.json + .gsproj
    const push1 = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
    expect(push1.status).toBe('pushed')
    expect(push1.mobileProjection?.status).toBe('published')

    const projManifestPath = path.join(
      syncDir,
      MOBILE_PROJECTION_DIR,
      MOBILE_PROJECTION_MANIFEST_FILENAME
    )
    expect(fs.existsSync(path.join(syncDir, SYNC_MANIFEST_FILENAME))).toBe(true)
    expect(fs.existsSync(projManifestPath)).toBe(true)

    const rawProjManifest = fs.readFileSync(projManifestPath, 'utf-8')
    expect(rawProjManifest).not.toContain('CANARY-ACCOUNT-ALPHA')
    expect(rawProjManifest).not.toContain('CANARY-LOCAL-PC-HOSTNAME')
    expect(rawProjManifest).not.toContain(passphrase)
    expect(rawProjManifest).not.toContain('5000000')

    const parsedProjManifest = validateMobileProjectionManifest(rawProjManifest)
    expect(Object.keys(parsedProjManifest).sort()).toEqual(
      [...MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS].sort()
    )
    expect(parsedProjManifest.deviceName).toMatch(/^Desktop-[0-9A-F]{4}$/)

    const projBinPath = path.join(syncDir, MOBILE_PROJECTION_DIR, parsedProjManifest.latestFile)
    const projDecoded1 = decodeHfproj(fs.readFileSync(projBinPath), passphrase)
    expect(projDecoded1.payload.privacyDefaultMasked).toBe(true)
    expect(projDecoded1.payload.accounts.some((a) => a.name === 'CANARY-ACCOUNT-ALPHA')).toBe(true)
    expect(projDecoded1.payload.acknowledgedDraftIds).toEqual([])

    // 3. Create encrypted drafts in inbox/: 1 trade + 1 duplicate-idempotencyKey trade + 1 journal + 1 bogus filename
    const inboxDir = path.join(syncDir, MOBILE_DRAFT_INBOX_DIR)
    fs.mkdirSync(inboxDir, { recursive: true })

    const tradeDraftId = 'aaaaaaaa-1111-4222-8333-444444444444'
    const dupTradeDraftId = 'bbbbbbbb-1111-4222-8333-444444444444'
    const journalDraftId = 'cccccccc-1111-4222-8333-444444444444'
    const sharedIdemKey = 'mobile-idem-buy-510300-001'

    const d1 = encodeHfdraft({
      passphrase,
      seq: 1,
      payload: {
        draftId: tradeDraftId,
        idempotencyKey: sharedIdemKey,
        deviceId: 'dev-android-pixel9',
        createdAt: '2026-12-15T10:00:00.000Z',
        baseLedgerRevision: 1,
        draftKind: 'transaction_draft',
        payload: {
          eventDate: '2026-12-15',
          currency: 'CNY',
          amountMinor: 400_000, // 4,000 CNY
          eventType: 'BUY',
          symbol: '510300',
          market: 'CN_ETF',
          quantityScaled: toScaledQty('1000'),
          unitPriceScaled: toScaledPrice('4.00'),
          feeMinor: 100,
          taxMinor: 0,
          accountRefId: brokerAcc.id,
          note: 'Mobile ETF buy'
        }
      }
    })
    const d1Dup = encodeHfdraft({
      passphrase,
      seq: 2,
      payload: {
        draftId: dupTradeDraftId,
        idempotencyKey: sharedIdemKey, // Same idempotencyKey!
        deviceId: 'dev-android-pixel9',
        createdAt: '2026-12-15T10:01:00.000Z',
        baseLedgerRevision: 1,
        draftKind: 'transaction_draft',
        payload: {
          eventDate: '2026-12-15',
          currency: 'CNY',
          amountMinor: 400_000,
          eventType: 'BUY',
          symbol: '510300',
          market: 'CN_ETF',
          quantityScaled: toScaledQty('1000'),
          unitPriceScaled: toScaledPrice('4.00'),
          accountRefId: brokerAcc.id,
          note: 'Duplicate retry'
        }
      }
    })
    const d2Journal = encodeHfdraft({
      passphrase,
      seq: 3,
      payload: {
        draftId: journalDraftId,
        idempotencyKey: 'mobile-idem-journal-002',
        deviceId: 'dev-android-pixel9',
        createdAt: '2026-12-15T10:05:00.000Z',
        baseLedgerRevision: 1,
        draftKind: 'journal_note_draft',
        payload: {
          eventDate: '2026-12-15',
          currency: 'CNY',
          amountMinor: 0,
          symbol: '510300',
          strategyTag: 'core_etf_dca',
          note: 'Holding steady through volatility'
        }
      }
    })

    fs.writeFileSync(path.join(inboxDir, d1.fileName), d1.frame)
    fs.writeFileSync(path.join(inboxDir, d1Dup.fileName), d1Dup.frame)
    fs.writeFileSync(path.join(inboxDir, d2Journal.fileName), d2Journal.frame)
    fs.writeFileSync(path.join(inboxDir, 'evil-leak-510300.gsdraft'), Buffer.from('bad'))

    // 4. Scan inbox -> deduplicates by idempotencyKey & rejects bad filename
    const scan1 = await svc.scanMobileDraftInbox({ activeProfile: 'real', engine })
    expect(scan1.pendingCount).toBe(2)
    expect(scan1.duplicateSkippedCount).toBe(1)
    expect(scan1.items.map((i) => i.draftId)).toEqual([tradeDraftId, journalDraftId])
    expect(scan1.rejectedFiles.some((r) => r.reasonCode === 'INVALID_FILENAME')).toBe(true)
    expect(scan1.rejectedFiles.some((r) => r.reasonCode === 'DUPLICATE_IDEMPOTENCY_KEY')).toBe(true)

    // 5. Commit both atomically into SQLite (verifies pre-write backup & ledger insertion)
    const commitRes = await svc.commitMobileDraftInboxItems({
      engine,
      activeProfile: 'real',
      draftIds: [tradeDraftId, journalDraftId],
      defaultAccountId: brokerAcc.id
    })
    expect(commitRes.committedCount).toBe(2)
    expect(commitRes.skippedDuplicateCount).toBe(0)
    expect(commitRes.preWriteBackupPath).toBeTruthy()
    expect(fs.existsSync(commitRes.preWriteBackupPath!)).toBe(true)
    expect(commitRes.acknowledgedDraftIds).toContain(tradeDraftId)
    expect(commitRes.acknowledgedDraftIds).toContain(journalDraftId)

    // Verify SQLite now has the committed trade position and journal!
    const positionsAfter = repos.portfolio.listPositions({ scope: 'net_worth' })
    expect(positionsAfter.some((p) => p.asset.symbol === '510300')).toBe(true)
    const journalsAfter = repos.settingsAlerts.listJournals()
    expect(journalsAfter.some((j) => j.thesis.includes('Holding steady'))).toBe(true)

    // Re-scanning skips already-committed drafts (even the dup file still in inbox!)
    const scan2 = await svc.scanMobileDraftInbox({ activeProfile: 'real', engine })
    expect(scan2.pendingCount).toBe(0)
    expect(scan2.duplicateSkippedCount).toBeGreaterThanOrEqual(1)

    // 6. Next push embeds acknowledgedDraftIds strictly INSIDE encrypted .gsproj (NEVER in manifest!)
    const push2 = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
    expect(push2.status).toBe('pushed')
    expect(push2.mobileProjection?.status).toBe('published')
    expect(push2.mobileProjection?.acknowledgedDraftCount).toBe(2)

    const rawProjManifest2 = fs.readFileSync(projManifestPath, 'utf-8')
    expect(rawProjManifest2).not.toContain(tradeDraftId)
    expect(rawProjManifest2).not.toContain(journalDraftId)

    const projManifest2 = validateMobileProjectionManifest(rawProjManifest2)
    const projDecoded2 = decodeHfproj(
      fs.readFileSync(path.join(syncDir, MOBILE_PROJECTION_DIR, projManifest2.latestFile)),
      passphrase
    )
    expect(projDecoded2.payload.acknowledgedDraftIds).toContain(tradeDraftId)
    expect(projDecoded2.payload.acknowledgedDraftIds).toContain(journalDraftId)
    expect(projDecoded2.payload.holdings.some((h) => h.symbol === '510300')).toBe(true)
  })

  it('publishes WebDAV mobile projection with snapshot-first PUT order when enabled', async () => {
    const tmpRoot = makeTempDir('hf-v192-webdav-proj-')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = openRealDb(storagePaths.realDbPath)

    const putUrls: string[] = []
    const davStore = new Map<string, Buffer>()
    const mockFetch: WebdavFetchFn = async (url, init) => {
      if (init.method === 'MKCOL') {
        return { ok: true, status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      }
      if (init.method === 'GET') {
        const hit = davStore.get(url)
        if (!hit) {
          return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
        }
        return {
          ok: true,
          status: 200,
          text: async () => hit.toString('utf-8'),
          arrayBuffer: async () => hit.buffer.slice(hit.byteOffset, hit.byteOffset + hit.byteLength) as ArrayBuffer
        }
      }
      if (init.method === 'PUT') {
        putUrls.push(url)
        const buf =
          typeof init.body === 'string'
            ? Buffer.from(init.body, 'utf-8')
            : Buffer.from(init.body ?? new Uint8Array())
        davStore.set(url, buf)
        return { ok: true, status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      }
      return { ok: false, status: 405, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    }

    const svc = new SyncMirrorService({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage: createMockSafeStorage(),
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      webdavFetchImpl: mockFetch
    })
    await svc.updateSettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com/remote.php/dav',
      webdavUsername: 'alice',
      webdavPassword: 'secret-dav-password',
      webdavRemoteDir: 'Gildstep-Sync',
      syncPassphrase: 'webdav-mobile-proj-pass',
      publishMobileProjection: true
    })

    const res = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
    expect(res.status).toBe('pushed')
    expect(res.mobileProjection?.status).toBe('published')

    // 4 PUTs: .gsbackup -> sync-manifest -> mobile/.gsproj -> mobile/projection-manifest.json
    expect(putUrls).toHaveLength(4)
    expect(putUrls[0]).toMatch(/\.gsbackup$/)
    expect(putUrls[1]).toMatch(/gildstep-sync-manifest\.json$/)
    expect(putUrls[2]).toMatch(/\/mobile\/gildstep-mobile-proj-.*\.gsproj$/)
    expect(putUrls[3]).toMatch(/\/mobile\/projection-manifest\.json$/)
  })

  it('builds strictly zero-secret pairing URI and valid ISO/IEC 18004 scannable QR matrix', async () => {
    const tmpRoot = makeTempDir('hf-v192-pairing-qr-')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)

    const svc = new SyncMirrorService({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage: createMockSafeStorage(),
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
    })

    const passphraseCanary = 'CANARY-PASSPHRASE-DO-NOT-LEAK'
    const webdavPwdCanary = 'CANARY-DAV-PASSWORD-DO-NOT-LEAK'
    const webdavUserCanary = 'canary-secret-user'
    const customHostCanary = 'CANARY-CUSTOM-DEVICE-LABEL'

    await svc.updateSettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com:8443/cloud/dav',
      webdavUsername: webdavUserCanary,
      webdavPassword: webdavPwdCanary,
      webdavRemoteDir: 'Gildstep-Sync',
      deviceName: customHostCanary,
      syncPassphrase: passphraseCanary
    })

    const pairing = svc.getMobilePairingPayload()
    const serialized = `${pairing.uri} ${JSON.stringify(pairing.sanitizedMeta)}`

    // Strict zero-secret assertions
    expect(serialized).not.toContain(passphraseCanary)
    expect(serialized).not.toContain(webdavPwdCanary)
    expect(serialized).not.toContain(webdavUserCanary)
    expect(serialized).not.toContain(customHostCanary)

    expect(pairing.sanitizedMeta.deviceName).toMatch(/^Desktop-[0-9A-F]{4}$/)
    expect(pairing.sanitizedMeta.webdavOrigin).toBe('https://dav.example.com:8443')
    expect(pairing.sanitizedMeta.webdavBasePath).toBe('/cloud/dav')
    expect(pairing.sanitizedMeta.passphraseRequiredOnDevice).toBe(true)

    // URI round-trip validation
    const reparsed = parseMobilePairingUri(pairing.uri)
    expect(reparsed).toEqual(pairing.sanitizedMeta)

    // Full ISO/IEC 18004 QR Matrix structural + BCH + Reed-Solomon syndrome + round-trip decode check!
    const { qrMatrix } = pairing
    expect(qrMatrix.size).toBe(21 + 4 * (qrMatrix.version - 1))
    expect(qrMatrix.modules).toHaveLength(qrMatrix.size)
    expect(qrMatrix.modules.every((row) => row.length === qrMatrix.size)).toBe(true)

    // Fixed dark module at (4*version + 9, 8)
    expect(qrMatrix.modules[4 * qrMatrix.version + 9][8]).toBe(true)
    // Finder center modules at (3,3), (3, size-4), (size-4, 3)
    expect(qrMatrix.modules[3][3]).toBe(true)
    expect(qrMatrix.modules[3][qrMatrix.size - 4]).toBe(true)
    expect(qrMatrix.modules[qrMatrix.size - 4][3]).toBe(true)
    // Version BCH check if version >= 7
    if (qrMatrix.version >= 7) {
      expect(readVersionBitsBottomLeft(qrMatrix.modules)).toBe(
        computeQrVersionBits(qrMatrix.version)
      )
    }

    // Round-trip decode UTF-8 payload directly from QR modules & verify RS syndromes === 0!
    const decodedFromQr = decodeQrBytePayloadM(qrMatrix.modules, qrMatrix.version)
    expect(decodedFromQr).toBe(pairing.uri)

    // Also verify longer ~250-char URI encodes & decodes cleanly at Version 11+!
    const longUri = `gildstep://pair/v1?v=1&app=io.github.suirinx.gildstep&ch=webdav&dn=Desktop-ABCD&cs=scrypt-16384-8-1-aes-256-gcm&wo=https%3A%2F%2Fnas-long-subdomain.example.org%3A8443&wp=%2Fremote.php%2Fdav%2Ffiles%2Fvault%2Fgildstep&wd=Gildstep-Sync-2026-Archive`
    expect(longUri.length).toBeGreaterThan(240)
    const longQr = generateQrMatrix(longUri, 'M')
    expect(longQr.version).toBeGreaterThanOrEqual(7)
    expect(readVersionBitsBottomLeft(longQr.modules)).toBe(computeQrVersionBits(longQr.version))
    expect(decodeQrBytePayloadM(longQr.modules, longQr.version)).toBe(longUri)
  })

  it('auto-detects and accurately parses Eastmoney, 10jqka, Tiantian Fund, Alipay Wealth, Futu/Moomoo, and Tiger Brokers CSV presets', () => {
    // 1. Eastmoney (东方财富)
    const eastmoneyCsv = [
      '成交日期,成交时间,证券代码,证券名称,买卖标志,成交价格,成交数量,成交金额,资金发生数,佣金,印花税,过户费,股东代码,合同编号',
      '20261210,09:35:00,SH600519,贵州茅台,证券买入,1520.00,100,152000.00,-152031.52,30.00,0.00,1.52,A123456789,EM-001'
    ].join('\n')
    const emParsed = parseDelimitedTable(eastmoneyCsv)
    expect(detectImportPreset(emParsed.headers, emParsed.rows).presetId).toBe('eastmoney_cn')
    const emNorm = normalizePresetTable('eastmoney_cn', emParsed.headers, emParsed.rows, {
      targetAccountId: 'acc-em'
    })
    expect(emNorm.normalizedRows).toHaveLength(1)
    expect(emNorm.normalizedRows[0]).toMatchObject({
      eventDate: '2026-12-10',
      eventType: 'BUY',
      symbol: '600519',
      currency: 'CNY',
      grossAmountMinor: toMinorUnits('152000.00', 'CNY'),
      feeMinor: toMinorUnits('31.52', 'CNY'),
      institutionCode: 'EASTMONEY'
    })

    // 2. Tonghuashun 10jqka (同花顺)
    const thsCsv = [
      '成交日期,证券代码,证券名称,操作,成交数量,成交均价,成交金额,发生金额,手续费,印花税,过户费,股东账户,交易所名称,合同编号',
      '2026-12-11,SZ000858,五粮液,卖出,200,145.50,29100.00,29065.09,5.82,29.10,0.29,0123456789,深圳A股,THS-001'
    ].join('\n')
    const thsParsed = parseDelimitedTable(thsCsv)
    expect(detectImportPreset(thsParsed.headers, thsParsed.rows).presetId).toBe('tonghuashun_cn')
    const thsNorm = normalizePresetTable('tonghuashun_cn', thsParsed.headers, thsParsed.rows, {
      targetAccountId: 'acc-ths'
    })
    expect(thsNorm.normalizedRows).toHaveLength(1)
    expect(thsNorm.normalizedRows[0]).toMatchObject({
      eventDate: '2026-12-11',
      eventType: 'SELL',
      symbol: '000858',
      grossAmountMinor: toMinorUnits('29100.00', 'CNY'),
      feeMinor: toMinorUnits('6.11', 'CNY'),
      taxMinor: toMinorUnits('29.10', 'CNY'),
      institutionCode: 'THS_10JQKA'
    })

    // 3. Tiantian Fund (天天基金)
    const ttCsv = [
      '申请日期,确认日期,基金代码,基金名称,业务类型,订单状态,确认金额(元),确认份额(份),确认净值,手续费(元),交易渠道,申请编号',
      '2026-12-08,2026-12-09,110011,易方达中小盘,定投申购,确认成功,1000.00,250.00,4.0000,1.50,活期宝,TT-001',
      '2026-12-10,,110011,易方达中小盘,申购,待确认,500.00,,,0.75,活期宝,TT-002'
    ].join('\n')
    const ttParsed = parseDelimitedTable(ttCsv)
    expect(detectImportPreset(ttParsed.headers, ttParsed.rows).presetId).toBe('tiantian_fund')
    const ttNorm = normalizePresetTable('tiantian_fund', ttParsed.headers, ttParsed.rows, {
      targetAccountId: 'acc-tt'
    })
    expect(ttNorm.normalizedRows).toHaveLength(2)
    expect(ttNorm.normalizedRows[0]).toMatchObject({
      eventDate: '2026-12-09',
      eventType: 'FUND_SUBSCRIBE_CONFIRM',
      symbol: '110011',
      feeMinor: toMinorUnits('1.50', 'CNY'),
      institutionCode: 'TIANTIAN_FUND'
    })
    expect(ttNorm.normalizedRows[1].eventType).toBe('FUND_SUBSCRIBE_PENDING')

    // 4. Alipay Wealth (支付宝基金/理财)
    const alipayWealthCsv = [
      '交易日期,产品代码,产品名称,交易类型,交易状态,理财金额,确认份额,确认净值,手续费,支付宝交易号',
      '2026-12-12,000198,天弘余额宝,买入理财,交易成功,2000.00,2000.00,1.0000,0.00,ZFB-001',
      '2026-12-13,000198,天弘余额宝,收益发放,交易成功,1.25,0,0,0.00,ZFB-002'
    ].join('\n')
    const awParsed = parseDelimitedTable(alipayWealthCsv)
    expect(detectImportPreset(awParsed.headers, awParsed.rows).presetId).toBe('alipay_fund')
    const awNorm = normalizePresetTable('alipay_fund', awParsed.headers, awParsed.rows, {
      targetAccountId: 'acc-alipay'
    })
    expect(awNorm.normalizedRows.map((r) => r.eventType)).toEqual([
      'FUND_SUBSCRIBE_CONFIRM',
      'DIVIDEND'
    ])

    // 5. Futu / Moomoo English Export
    const moomooEnCsv = [
      'Fill Time,Side,Market,Code,Name,Fill Qty,Fill Price,Fill Amount,Currency,Commission,Platform Fee,Settlement Fee,Order ID',
      '2026-12-12 09:30:05,BUY,US,US.NVDA,NVIDIA,10,140.50,1405.00,USD,0.00,0.99,0.03,MM-001'
    ].join('\n')
    const mmParsed = parseDelimitedTable(moomooEnCsv)
    expect(detectImportPreset(mmParsed.headers, mmParsed.rows).presetId).toBe('futu_cn')
    const mmPreview = buildCsvImportPreview({
      rawText: moomooEnCsv,
      targetAccountId: 'acc-moomoo',
      baseCurrency: 'CNY',
      historicalFxLookup: (cur, date) =>
        cur === 'USD' ? { rateMicros: toFxMicros('7.2500'), rateDate: date, source: 'fx_obs' } : null
    })
    expect(mmPreview.validRows).toHaveLength(1)
    expect(mmPreview.validRows[0]).toMatchObject({
      symbol: 'NVDA',
      eventType: 'BUY',
      currency: 'USD',
      feeMinor: toMinorUnits('1.02', 'USD')
    })

    // 6. Tiger Brokers (老虎证券 CN + option rejection)
    const tigerCsv = [
      '成交时间,交易方向,交易市场,交易类别,标的,名称,成交数量,成交均价,成交金额,结算币种,佣金,平台费,SEC费,清算费,印花税,订单编号',
      '2026-12-12 21:35:00,买入,美股,STK,AAPL,Apple,5,230.00,1150.00,USD,0.99,1.00,0.03,0.02,0.00,TG-001',
      '2026-12-12 10:15:00,卖出,港股,STK,700.HK,腾讯控股,100,415.00,41500.00,HKD,12.00,15.00,0,2.00,41.50,TG-002',
      '2026-12-12 22:00:00,买入,美股,OPT,AAPL261218C240,AAPL Call,1,5.00,500.00,USD,0.65,0.35,0,0,0,TG-003'
    ].join('\n')
    const tgParsed = parseDelimitedTable(tigerCsv)
    expect(detectImportPreset(tgParsed.headers, tgParsed.rows).presetId).toBe('tiger_brokers')
    const tgNorm = normalizePresetTable('tiger_brokers', tgParsed.headers, tgParsed.rows, {
      targetAccountId: 'acc-tiger'
    })
    expect(tgNorm.normalizedRows).toHaveLength(2)
    expect(tgNorm.normalizedRows[0]).toMatchObject({
      symbol: 'AAPL',
      eventType: 'BUY',
      currency: 'USD',
      feeMinor: toMinorUnits('2.04', 'USD'),
      institutionCode: 'TIGER'
    })
    expect(tgNorm.normalizedRows[1]).toMatchObject({
      symbol: '00700',
      eventType: 'SELL',
      currency: 'HKD',
      feeMinor: toMinorUnits('29.00', 'HKD'),
      taxMinor: toMinorUnits('41.50', 'HKD')
    })
    expect(tgNorm.rejectedRows).toHaveLength(1)
    expect(tgNorm.rejectedRows[0].errorCode).toBe('UNSUPPORTED_ASSET')

    // Every registered preset's sampleHeaders self-detects to its own ID
    for (const [id, def] of Object.entries(IMPORT_PRESETS)) {
      expect(detectImportPreset(def.sampleHeaders).presetId).toBe(id)
    }
  })

  it('runs SQLite maintenance (integrity_check, wal_checkpoint TRUNCATE, optimize, VACUUM) and reclaims bloated space', () => {
    const tmpRoot = makeTempDir('hf-v192-sqlite-maint-')
    const dbPath = path.join(tmpRoot, 'gildstep.db')
    const engine = openRealDb(dbPath)

    // Create significant page bloat then delete it so VACUUM + WAL TRUNCATE reclaim real disk bytes
    const bigBlob = 'A'.repeat(2048)
    engine.transaction(() => {
      for (let i = 0; i < 400; i += 1) {
        engine.run(
          `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, '2026-12-15T00:00:00.000Z')`,
          `bloat_key_${i}`,
          JSON.stringify(bigBlob)
        )
      }
    })
    engine.checkpoint('FULL')
    engine.run(`DELETE FROM app_meta WHERE key LIKE 'bloat_key_%'`)

    const fixedNow = new Date('2026-12-15T12:00:00.000Z')
    const result = runSqliteMaintenance(engine, { now: fixedNow })

    expect(result.ok).toBe(true)
    expect(result.integrityCheck).toBe('ok')
    expect(result.integrityMessages).toEqual(['ok'])
    expect(result.dbBytesBefore).toBeGreaterThan(0)
    expect(result.dbBytesAfter).toBeGreaterThan(0)
    expect(result.dbBytesAfter).toBeLessThan(result.dbBytesBefore)
    expect(result.reclaimedBytes).toBe(result.dbBytesBefore - result.dbBytesAfter)
    expect(result.reclaimedBytes).toBeGreaterThan(500_000)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
    expect(result.ranAt).toBe(fixedNow.toISOString())
  })

  it('wires all 6 new v1.9.2 IPC channels through preload createFolioApi', async () => {
    const invoked: string[] = []
    const mockIpc: IpcRendererLike = {
      invoke: async (channel) => {
        invoked.push(channel)
        return { ok: true, data: {} }
      },
      on: () => {},
      removeListener: () => {}
    }
    const api = createFolioApi(mockIpc)

    await api.publishMobileProjectionNow()
    await api.getMobilePairingPayload()
    await api.scanMobileDraftInbox()
    await api.commitMobileDraftInboxItems({ draftIds: ['11111111-1111-4111-8111-111111111111'] })
    await api.dismissMobileDraftInboxItem({ draftId: '11111111-1111-4111-8111-111111111111' })
    await api.runSqliteMaintenance()

    expect(invoked).toEqual([
      IPC_CHANNELS.SYNC_PUBLISH_MOBILE_PROJECTION,
      IPC_CHANNELS.SYNC_GET_MOBILE_PAIRING_PAYLOAD,
      IPC_CHANNELS.SYNC_SCAN_MOBILE_DRAFT_INBOX,
      IPC_CHANNELS.SYNC_COMMIT_MOBILE_DRAFT_INBOX,
      IPC_CHANNELS.SYNC_DISMISS_MOBILE_DRAFT_INBOX,
      IPC_CHANNELS.BACKUP_RUN_SQLITE_MAINTENANCE
    ])
  })
})
