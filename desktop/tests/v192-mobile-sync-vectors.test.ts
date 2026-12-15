import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MOBILE_DRAFT_MAX_BYTES,
  MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS,
  type MobileDraftPayloadV1,
  type MobileProjectionPayloadV1
} from '../src/shared/types/domain'
import {
  MobileSyncCodecError,
  decodeHfdraft,
  decodeHfproj,
  encodeHfdraft,
  encodeHfproj,
  fromHex,
  isValidMobileDraftFileName,
  parseMobilePairingUri,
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
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'
import { DesktopSyncRuntime } from '../src/main/ipc/syncRuntimeBridge'
import {
  deriveScryptKey,
  deriveSubkeys,
  unwrapMasterKeyWithPassphrase
} from '../src/main/services/sync'
import { IPC_CHANNELS } from '../src/shared/types/ipc'
import { createFolioApi, type IpcRendererLike } from '../src/preload/index'

const SYNC_GOLDEN_VECTORS_PATH = path.resolve(
  __dirname,
  '../../docs/sync-crypto-golden-vectors.json'
)

interface SyncCryptoGoldenVectorsFile {
  specVersion: string
  syncProtocolVersion: number
  scryptKdf: Array<{
    id: string
    passphrase: string
    saltHex: string
    expectedKeyHex: string
  }>
  hkdfSubkeys: {
    ledgerIdHex: string
    epoch1: {
      keyEpoch: number
      vaultMasterKeyHex: string
      opEncKeyHex: string
      checkpointEncKeyHex: string
      backupEncKeyHex: string
      deviceMgmtSubkeyHex: string
    }
  }
  passphraseMasterKeyEnvelopeEpoch1: {
    ledgerIdHex: string
    keyEpoch: number
    passphrase: string
    vaultMasterKeyHex: string
    envelope: {
      saltHex: string
      saltBase64: string
      ivHex: string
      ivBase64: string
      ciphertextWithTagBase64: string
    }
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

describe('v1.9.2 -> v1.0.0 Sync Crypto Golden Vectors, Codec Guards, QR, Presets & SQLite Maintenance', () => {
  it('matches docs/sync-crypto-golden-vectors.json byte-for-byte for scrypt, HKDF subkeys, and AES-GCM master-key envelope', () => {
    expect(fs.existsSync(SYNC_GOLDEN_VECTORS_PATH)).toBe(true)
    const vectors = JSON.parse(
      fs.readFileSync(SYNC_GOLDEN_VECTORS_PATH, 'utf-8')
    ) as SyncCryptoGoldenVectorsFile

    // 1. scrypt KDF golden vectors (ASCII + UTF-8 CJK)
    for (const vec of vectors.scryptKdf) {
      const derived = deriveScryptKey(vec.passphrase, fromHex(vec.saltHex))
      expect(toHex(derived)).toBe(vec.expectedKeyHex)
    }

    // 2. HKDF-SHA256 epoch 1 subkeys
    const hkdfVec = vectors.hkdfSubkeys
    const derivedSubkeys = deriveSubkeys(
      fromHex(hkdfVec.epoch1.vaultMasterKeyHex),
      hkdfVec.ledgerIdHex
    )
    expect(toHex(derivedSubkeys.opEncKey)).toBe(hkdfVec.epoch1.opEncKeyHex)
    expect(toHex(derivedSubkeys.checkpointEncKey)).toBe(hkdfVec.epoch1.checkpointEncKeyHex)
    expect(toHex(derivedSubkeys.backupEncKey)).toBe(hkdfVec.epoch1.backupEncKeyHex)
    expect(toHex(derivedSubkeys.deviceMgmtSubkey)).toBe(hkdfVec.epoch1.deviceMgmtSubkeyHex)

    // 3. Passphrase-wrapped VaultMasterKey envelope unwrap
    const envVec = vectors.passphraseMasterKeyEnvelopeEpoch1
    const unwrapped = unwrapMasterKeyWithPassphrase(
      {
        kdf: 'scrypt',
        scryptN: 16384,
        scryptR: 8,
        scryptP: 1,
        keyLen: 32,
        saltBase64: envVec.envelope.saltBase64,
        ivBase64: envVec.envelope.ivBase64,
        ciphertextWithTagBase64: envVec.envelope.ciphertextWithTagBase64
      },
      envVec.passphrase,
      envVec.ledgerIdHex,
      envVec.keyEpoch
    )
    expect(toHex(unwrapped)).toBe(envVec.vaultMasterKeyHex)
  })

  it('rejects AAD/ciphertext/tag tampering, wrong passphrase, >256 KiB drafts, path-traversal filenames, and leaky projection manifests', () => {
    const passphrase = 'gildstep-codec-hardening-passphrase!'
    const sampleProjectionPayload: MobileProjectionPayloadV1 = {
      payloadVersion: 1,
      generatedAt: '2026-12-16T08:00:00.000Z',
      asOfDate: '2026-12-16',
      baseCurrency: 'CNY',
      displayCurrency: 'CNY',
      privacyDefaultMasked: true,
      overview: {
        netWorthBaseMinor: 120_000_00,
        totalAssetsBaseMinor: 120_000_00,
        portfolioMarketValueBaseMinor: 100_000_00,
        totalLiabilitiesBaseMinor: 0,
        dailyChangeBaseMinor: 500_00,
        dailyChangeRatioBps: 42,
        dailyChangeIsStale: false,
        fromDate: '2026-12-15',
        toDate: '2026-12-16',
        missingFxCurrencies: []
      },
      cashMetrics: {
        cashTotalBaseMinor: 20_000_00,
        cashFrozenBaseMinor: 0,
        creditCardUnpaidBaseMinor: 0,
        mandatoryDue30dBaseMinor: 0,
        trueInvestableCashBaseMinor: 20_000_00,
        reserveWindowDays: 30,
        missingFxCurrencies: []
      },
      accounts: [],
      holdings: [],
      obligationsUpcoming: [],
      fxRatesSnapshot: [],
      acknowledgedDraftIds: []
    }
    const sampleDraftPayload: MobileDraftPayloadV1 = {
      draftId: '11111111-2222-4333-8444-555555555555',
      idempotencyKey: 'idem-codec-1',
      deviceId: 'android01',
      createdAt: '2026-12-16T08:01:00.000Z',
      baseLedgerRevision: 3,
      draftKind: 'transaction_draft',
      payload: {
        eventType: 'BUY',
        eventDate: '2026-12-16',
        accountRefId: 'acc-1',
        symbol: 'AAPL',
        market: 'US',
        quantityScaled: toScaledQty('5'),
        priceScaled: toScaledPrice('225'),
        amountMinor: 112500,
        currency: 'USD',
        note: 'Test buy'
      }
    }

    const encodedProj = encodeHfproj({
      passphrase,
      payload: sampleProjectionPayload,
      sourceLedgerRevision: 3,
      sourceLedgerSha256: 'a'.repeat(64),
      compression: 'gzip',
      createdAt: '2026-12-16T08:00:00.000Z'
    })
    const decodedProj = decodeHfproj(encodedProj.frame, passphrase)
    expect(decodedProj.payload).toEqual(sampleProjectionPayload)

    const encodedDraft = encodeHfdraft({
      passphrase,
      payload: sampleDraftPayload,
      seq: 1,
      createdAt: '2026-12-16T08:01:00.000Z'
    })
    expect(isValidMobileDraftFileName(encodedDraft.fileName)).toBe(true)
    expect(decodeHfdraft(encodedDraft.frame, passphrase).payload).toEqual(sampleDraftPayload)

    // Wrong passphrase
    expect(() => decodeHfproj(encodedProj.frame, 'wrong-passphrase')).toThrow(MobileSyncCodecError)
    expect(() => decodeHfdraft(encodedDraft.frame, 'wrong-passphrase')).toThrow(MobileSyncCodecError)

    // Tampered magic
    const badMagicProj = new Uint8Array(encodedProj.frame)
    badMagicProj[0] ^= 0x01
    expect(() => decodeHfproj(badMagicProj, passphrase)).toThrow(
      expect.objectContaining({ code: 'INVALID_MAGIC' })
    )

    // Tampered AAD header JSON
    const tamperedAadProj = new Uint8Array(encodedProj.frame)
    const headerSliceStr = Buffer.from(
      tamperedAadProj.subarray(10, 10 + encodedProj.headerJsonBytes.byteLength)
    ).toString('utf-8')
    const tsPos = headerSliceStr.indexOf('2026-12-16')
    expect(tsPos).toBeGreaterThan(0)
    tamperedAadProj[10 + tsPos + 9] = '7'.charCodeAt(0)
    expect(() => decodeHfproj(tamperedAadProj, passphrase)).toThrow(
      expect.objectContaining({ code: 'DECRYPT_FAILED' })
    )

    // Tampered ciphertext byte & AuthTag
    const tamperedCtDraft = new Uint8Array(encodedDraft.frame)
    tamperedCtDraft[encodedDraft.aadBytes.byteLength + 4] ^= 0xff
    expect(() => decodeHfdraft(tamperedCtDraft, passphrase)).toThrow(
      expect.objectContaining({ code: 'DECRYPT_FAILED' })
    )
    const tamperedTagDraft = new Uint8Array(encodedDraft.frame)
    tamperedTagDraft[tamperedTagDraft.length - 1] ^= 0x80
    expect(() => decodeHfdraft(tamperedTagDraft, passphrase)).toThrow(
      expect.objectContaining({ code: 'DECRYPT_FAILED' })
    )

    // > 256 KiB draft rejection on BOTH decode and encode
    const oversizeBuf = new Uint8Array(MOBILE_DRAFT_MAX_BYTES + 1)
    expect(() => decodeHfdraft(oversizeBuf, passphrase)).toThrow(
      expect.objectContaining({ code: 'FILE_TOO_LARGE' })
    )
    expect(() =>
      encodeHfdraft({
        passphrase,
        seq: 99,
        payload: {
          ...sampleDraftPayload,
          payload: {
            ...sampleDraftPayload.payload,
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

    // Extra sensitive key in projection manifest MUST be rejected
    const baseManifest = {
      formatVersion: 1,
      packageKind: 'mobile_readonly_projection',
      app: 'Gildstep',
      profile: 'real',
      projectionSchemaVersion: 1,
      sourceLedgerSchemaVersion: 1,
      revision: 1,
      sourceLedgerSha256: 'a'.repeat(64),
      deviceId: 'dev-desktop-1',
      deviceName: 'Desktop-1234',
      updatedAt: '2026-12-16T08:00:00.000Z',
      latestFile: 'gildstep-mobile-proj-r000001-20261216-080000-abcdef012345.gsproj',
      sha256: 'b'.repeat(64),
      sizeBytes: 1024,
      kdf: 'scrypt',
      cipher: 'aes-256-gcm'
    }
    const validManifest = validateMobileProjectionManifest(baseManifest)
    expect(Object.keys(validManifest).sort()).toEqual(
      [...MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS].sort()
    )
    for (const leakyKey of ['netWorthBaseMinor', 'accounts', 'holdings', 'hostname', 'passphrase']) {
      expect(() =>
        validateMobileProjectionManifest({
          ...baseManifest,
          [leakyKey]: 'LEAKED'
        })
      ).toThrow(expect.objectContaining({ code: 'MANIFEST_EXTRA_KEY' }))
    }
  })

  it('builds strictly zero-secret pairing URI and valid ISO/IEC 18004 scannable QR matrix', async () => {
    const tmpRoot = makeTempDir('gs-v192-pairing-qr-')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = openRealDb(storagePaths.realDbPath)

    const runtime = new DesktopSyncRuntime({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage: createMockSafeStorage(),
      getEngine: () => engine,
      isLocked: () => false,
      isDbReadOnly: () => false
    })

    const passphraseCanary = 'CANARY-PASSPHRASE-DO-NOT-LEAK'
    const webdavPwdCanary = 'CANARY-DAV-PASSWORD-DO-NOT-LEAK'
    const webdavUserCanary = 'canary-secret-user'
    const customHostCanary = 'CANARY-CUSTOM-DEVICE-LABEL'

    await runtime.updateLegacySettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com:8443/cloud/dav',
      webdavUsername: webdavUserCanary,
      webdavPassword: webdavPwdCanary,
      webdavRemoteDir: 'Gildstep-Sync',
      deviceName: customHostCanary
    })

    const pairing = runtime.getLegacyMobilePairingPayload()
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
    expect(qrMatrix.modules[4 * qrMatrix.version + 9][8]).toBe(true)
    expect(qrMatrix.modules[3][3]).toBe(true)
    expect(qrMatrix.modules[3][qrMatrix.size - 4]).toBe(true)
    expect(qrMatrix.modules[qrMatrix.size - 4][3]).toBe(true)
    if (qrMatrix.version >= 7) {
      expect(readVersionBitsBottomLeft(qrMatrix.modules)).toBe(
        computeQrVersionBits(qrMatrix.version)
      )
    }

    const decodedFromQr = decodeQrBytePayloadM(qrMatrix.modules, qrMatrix.version)
    expect(decodedFromQr).toBe(pairing.uri)

    const longUri = 'gildstep://pair/v1?v=1&app=io.github.suirinx.gildstep&ch=webdav&dn=Desktop-ABCD&cs=scrypt-16384-8-1-aes-256-gcm&wo=https%3A%2F%2Fnas-long-subdomain.example.org%3A8443&wp=%2Fremote.php%2Fdav%2Ffiles%2Fvault%2Fgildstep&wd=Gildstep-Sync-2026-Archive'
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
