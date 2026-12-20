// Zero-dependency pure TypeScript/Node PKZIP archive builder & reader for Gildstep v1.9.5
// Portable Readable Data Bundle Export.
// Uses IEEE 802.3 CRC-32 + raw DEFLATE (`node:zlib`) with UTF-8 filename flag (bit 11 = 0x0800).
// Zero static `node:*` imports so this module compiles cleanly under both tsconfig.web.json and tsconfig.node.json.

import type {
  AccountRecord,
  AppSettings,
  AssetRecord,
  ProfileId,
  WatchlistItemRecord,
  WealthGoalRecord
} from '../types/domain'
import { exportRowsToSafeCsv } from './csvFingerprint'
import { fromMinorUnits, fromScaledPrice, fromScaledQty } from './money'

interface NodeZlibBuiltin {
  deflateRawSync: (input: Uint8Array, options?: { level?: number }) => Uint8Array
  inflateRawSync: (input: Uint8Array, options?: { maxOutputLength?: number }) => Uint8Array
}

interface NodeCryptoBuiltin {
  createHash: (algorithm: string) => {
    update: (data: Uint8Array) => { digest: (encoding: 'hex') => string }
  }
}

function getNodeBuiltin<T>(moduleId: string): T {
  const proc = (
    globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }
  ).process
  const mod = proc?.getBuiltinModule?.(moduleId) as T | undefined
  if (!mod) {
    throw new Error(`Built-in Node module "${moduleId}" is unavailable in this runtime`)
  }
  return mod
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: true })

// Precomputed IEEE 802.3 CRC-32 table (polynomial 0xEDB88320)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()))
  const month = date.getUTCMonth() + 1
  const day = date.getUTCDate()
  const hours = date.getUTCHours()
  const minutes = date.getUTCMinutes()
  const seconds = Math.floor(date.getUTCSeconds() / 2)
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f)
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f)
  return { dosTime, dosDate }
}

function writeU16LE(view: DataView, offset: number, val: number): void {
  view.setUint16(offset, val & 0xffff, true)
}

function writeU32LE(view: DataView, offset: number, val: number): void {
  view.setUint32(offset, val >>> 0, true)
}

function concatUint8Arrays(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const c of chunks) total += c.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

export interface ZipInputEntry {
  name: string
  data: Uint8Array | string
  compress?: boolean
}

/**
 * Builds a standards-compliant PKZIP archive (Deflate/Store + IEEE CRC-32 + UTF-8 flags)
 * with zero third-party npm dependencies.
 */
export function buildZipArchive(
  entries: readonly ZipInputEntry[],
  options?: { modifiedAt?: Date }
): Uint8Array {
  const zlibMod = getNodeBuiltin<NodeZlibBuiltin>('node:zlib')
  const { dosTime, dosDate } = toDosDateTime(options?.modifiedAt ?? new Date())

  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let localOffset = 0

  for (const entry of entries) {
    const cleanName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!cleanName || cleanName.includes('..')) {
      throw new Error(`Unsafe ZIP entry name: ${entry.name}`)
    }
    const nameBytes = textEncoder.encode(cleanName)
    const rawBytes =
      typeof entry.data === 'string' ? textEncoder.encode(entry.data) : new Uint8Array(entry.data)
    const crc = computeCrc32(rawBytes)

    let method = 0 // STORE
    let payloadBytes: Uint8Array = rawBytes
    if (entry.compress !== false && rawBytes.byteLength > 0) {
      const deflated = zlibMod.deflateRawSync(rawBytes, { level: 6 })
      const deflatedView = Uint8Array.from(deflated)
      if (deflatedView.byteLength < rawBytes.byteLength) {
        method = 8 // DEFLATE
        payloadBytes = deflatedView
      }
    }

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.byteLength)
    const lhv = new DataView(localHeader.buffer)
    writeU32LE(lhv, 0, 0x04034b50) // Local file header signature
    writeU16LE(lhv, 4, 20) // Version needed to extract (2.0)
    writeU16LE(lhv, 6, 0x0800) // General purpose bit flag: UTF-8 filename
    writeU16LE(lhv, 8, method)
    writeU16LE(lhv, 10, dosTime)
    writeU16LE(lhv, 12, dosDate)
    writeU32LE(lhv, 14, crc)
    writeU32LE(lhv, 18, payloadBytes.byteLength)
    writeU32LE(lhv, 22, rawBytes.byteLength)
    writeU16LE(lhv, 26, nameBytes.byteLength)
    writeU16LE(lhv, 28, 0) // Extra field length
    localHeader.set(nameBytes, 30)

    localParts.push(localHeader, payloadBytes)

    // Central Directory Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.byteLength)
    const chv = new DataView(centralHeader.buffer)
    writeU32LE(chv, 0, 0x02014b50) // Central file header signature
    writeU16LE(chv, 4, 20) // Version made by
    writeU16LE(chv, 6, 20) // Version needed
    writeU16LE(chv, 8, 0x0800) // UTF-8 filename flag
    writeU16LE(chv, 10, method)
    writeU16LE(chv, 12, dosTime)
    writeU16LE(chv, 14, dosDate)
    writeU32LE(chv, 16, crc)
    writeU32LE(chv, 20, payloadBytes.byteLength)
    writeU32LE(chv, 24, rawBytes.byteLength)
    writeU16LE(chv, 28, nameBytes.byteLength)
    writeU16LE(chv, 30, 0) // Extra length
    writeU16LE(chv, 32, 0) // Comment length
    writeU16LE(chv, 34, 0) // Disk number start
    writeU16LE(chv, 36, 0) // Internal file attributes
    writeU32LE(chv, 38, 0) // External file attributes
    writeU32LE(chv, 42, localOffset)
    centralHeader.set(nameBytes, 46)

    centralParts.push(centralHeader)
    localOffset += localHeader.byteLength + payloadBytes.byteLength
  }

  const centralDirBytes = concatUint8Arrays(centralParts)

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22)
  const eocdv = new DataView(eocd.buffer)
  writeU32LE(eocdv, 0, 0x06054b50) // EOCD signature
  writeU16LE(eocdv, 4, 0) // Number of this disk
  writeU16LE(eocdv, 6, 0) // Disk where central dir starts
  writeU16LE(eocdv, 8, entries.length)
  writeU16LE(eocdv, 10, entries.length)
  writeU32LE(eocdv, 12, centralDirBytes.byteLength)
  writeU32LE(eocdv, 16, localOffset)
  writeU16LE(eocdv, 20, 0) // Comment length

  return concatUint8Arrays([...localParts, centralDirBytes, eocd])
}

/**
 * Pure PKZIP reader & CRC-32 verifier (validates EOCD, Central Directory, inflate, and checksums).
 */
export function readZipArchiveEntries(
  zipBytes: Uint8Array,
  options?: { maxEntryBytes?: number }
): Map<string, Uint8Array> {
  const zlibMod = getNodeBuiltin<NodeZlibBuiltin>('node:zlib')
  const maxEntryBytes = options?.maxEntryBytes ?? 64 * 1024 * 1024
  if (zipBytes.byteLength < 22) {
    throw new Error('Invalid ZIP archive: shorter than EOCD record')
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength)

  // Locate EOCD signature scanning backward up to 65557 bytes
  let eocdOffset = -1
  const minPos = Math.max(0, zipBytes.byteLength - 65557)
  for (let pos = zipBytes.byteLength - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocdOffset = pos
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: EOCD signature not found')
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const centralSize = view.getUint32(eocdOffset + 12, true)
  const centralOffset = view.getUint32(eocdOffset + 16, true)
  if (centralOffset + centralSize > eocdOffset) {
    throw new Error('Invalid ZIP archive: central directory out of bounds')
  }

  const result = new Map<string, Uint8Array>()
  let cursor = centralOffset

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > centralOffset + centralSize) {
      throw new Error('Invalid ZIP archive: truncated central directory entry')
    }
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: bad central directory signature')
    }
    const method = view.getUint16(cursor + 10, true)
    const expectedCrc = view.getUint32(cursor + 16, true)
    const compSize = view.getUint32(cursor + 20, true)
    const uncompSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localOff = view.getUint32(cursor + 42, true)

    const name = textDecoder.decode(zipBytes.subarray(cursor + 46, cursor + 46 + nameLen))
    cursor += 46 + nameLen + extraLen + commentLen

    if (localOff + 30 > zipBytes.byteLength || view.getUint32(localOff, true) !== 0x04034b50) {
      throw new Error(`Invalid ZIP archive: bad local file header for ${name}`)
    }
    const localNameLen = view.getUint16(localOff + 26, true)
    const localExtraLen = view.getUint16(localOff + 28, true)
    const dataStart = localOff + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compSize
    if (dataEnd > zipBytes.byteLength) {
      throw new Error(`Invalid ZIP archive: truncated payload for ${name}`)
    }
    if (uncompSize > maxEntryBytes) {
      throw new Error(`ZIP entry ${name} exceeds maxEntryBytes safety cap`)
    }

    const compressedSlice = zipBytes.subarray(dataStart, dataEnd)
    let raw: Uint8Array
    if (method === 0) {
      raw = new Uint8Array(compressedSlice)
    } else if (method === 8) {
      const inflated = zlibMod.inflateRawSync(compressedSlice, { maxOutputLength: maxEntryBytes })
      raw = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength)
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`)
    }

    if (raw.byteLength !== uncompSize) {
      throw new Error(`ZIP uncompressed size mismatch for ${name}`)
    }
    const actualCrc = computeCrc32(raw)
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP CRC-32 mismatch for ${name}`)
    }
    result.set(name, raw)
  }

  return result
}

export interface PortableExportLedgerRow {
  eventId: string
  eventDate: string
  eventType: string
  accountId: string | null
  accountName: string | null
  symbol: string | null
  assetName: string | null
  market: string | null
  quantityDeltaScaled: number | null
  unitPriceScaled: number | null
  grossAmountMinor: number
  feeMinor: number
  taxMinor: number
  currency: AccountRecord['defaultCurrency']
  source: string
  isReversed: boolean
  note: string | null
}

export interface BuildPortableBundleInput {
  appVersion: string
  profile: ProfileId
  exportedAt: string
  settings: AppSettings
  accounts: readonly AccountRecord[]
  assets: readonly AssetRecord[]
  ledgerRows: readonly PortableExportLedgerRow[]
  goals: readonly WealthGoalRecord[]
  watchlist: readonly WatchlistItemRecord[]
}

export interface BuiltPortableBundle {
  zipBytes: Uint8Array
  entries: string[]
  sizeBytes: number
}

/**
 * Packages a strictly secret-free, human-readable portable ZIP bundle containing:
 * `manifest.json`, `accounts.csv`, `assets.csv`, `ledger_events.csv`,
 * `goals.json`, `watchlist.json`, and sanitized `preferences.json`.
 * STRICTLY ZERO PINs, passphrases, proxy credentials, or API/OAuth tokens!
 */
export function buildPortableReadableZipBundle(
  input: BuildPortableBundleInput
): BuiltPortableBundle {
  const cryptoMod = getNodeBuiltin<NodeCryptoBuiltin>('node:crypto')

  const accountsCsv = exportRowsToSafeCsv(
    [
      'id',
      'name',
      'institution',
      'accountType',
      'defaultCurrency',
      'isLiquidCash',
      'includeInInvestment',
      'groupId',
      'archived',
      'notes'
    ],
    input.accounts.map((a) => [
      a.id,
      a.name,
      a.institution,
      a.accountType,
      a.defaultCurrency,
      a.isLiquidCash ? 'true' : 'false',
      a.includeInInvestment ? 'true' : 'false',
      a.groupId,
      a.archived ? 'true' : 'false',
      a.notes ?? ''
    ])
  )

  const assetsCsv = exportRowsToSafeCsv(
    [
      'id',
      'symbol',
      'name',
      'market',
      'assetClass',
      'currency',
      'priceUnit',
      'quoteMode',
      'trackingMode',
      'accountId',
      'groupId',
      'includeInInvestment',
      'archived'
    ],
    input.assets.map((a) => [
      a.id,
      a.symbol,
      a.name,
      a.market,
      a.assetClass,
      a.currency,
      a.priceUnit,
      a.quoteMode,
      a.trackingMode,
      a.accountId,
      a.groupId ?? '',
      a.includeInInvestment ? 'true' : 'false',
      a.archived ? 'true' : 'false'
    ])
  )

  const ledgerCsv = exportRowsToSafeCsv(
    [
      'eventId',
      'eventDate',
      'eventType',
      'accountId',
      'accountName',
      'symbol',
      'assetName',
      'market',
      'quantity',
      'unitPrice',
      'grossAmount',
      'fee',
      'tax',
      'currency',
      'source',
      'isReversed',
      'note'
    ],
    input.ledgerRows.map((r) => [
      r.eventId,
      r.eventDate,
      r.eventType,
      r.accountId ?? '',
      r.accountName ?? '',
      r.symbol ?? '',
      r.assetName ?? '',
      r.market ?? '',
      r.quantityDeltaScaled !== null ? fromScaledQty(r.quantityDeltaScaled) : '',
      r.unitPriceScaled !== null ? fromScaledPrice(r.unitPriceScaled) : '',
      fromMinorUnits(r.grossAmountMinor, r.currency),
      fromMinorUnits(r.feeMinor, r.currency),
      fromMinorUnits(r.taxMinor, r.currency),
      r.currency,
      r.source,
      r.isReversed ? 'true' : 'false',
      r.note ?? ''
    ])
  )

  const goalsJson = JSON.stringify(
    input.goals.map((g) => ({
      id: g.id,
      name: g.name,
      category: g.category,
      targetAmountMinor: g.targetAmountMinor,
      currency: g.currency,
      targetDate: g.targetDate,
      linkedAccountIds: g.linkedAccountIds,
      linkedGroupId: g.linkedGroupId,
      monthlyContributionMinor: g.monthlyContributionMinor,
      expectedAnnualReturnBps: g.expectedAnnualReturnBps,
      notes: g.notes,
      archived: g.archived,
      createdAt: g.createdAt,
      updatedAt: g.updatedAt
    })),
    null,
    2
  )

  const watchlistJson = JSON.stringify(
    input.watchlist.map((w) => ({
      id: w.id,
      symbol: w.symbol,
      market: w.market,
      name: w.name,
      currency: w.currency,
      assetClass: w.assetClass,
      targetBuyPriceScaled: w.targetBuyPriceScaled,
      drawdownFromHighBps: w.drawdownFromHighBps,
      thesisNote: w.thesisNote,
      strategyTag: w.strategyTag,
      latestPriceScaled: w.latestPriceScaled,
      latestQuoteAt: w.latestQuoteAt
    })),
    null,
    2
  )

  // Strictly allowlisted non-secret display preferences (ZERO PINs, passphrases, tokens, or proxy auth!)
  const safePreferences = {
    schemaVersion: input.settings.schemaVersion,
    baseCurrency: input.settings.baseCurrency,
    displayCurrency: input.settings.displayCurrency,
    colorConvention: input.settings.colorConvention,
    theme: input.settings.theme,
    quoteRefreshIntervalMinutes: input.settings.quoteRefreshIntervalMinutes,
    privacyBlurDefault: input.settings.privacyBlurDefault,
    privacyBlurOnUnfocus: input.settings.privacyBlurOnUnfocus,
    autoLockIdleMinutes: input.settings.autoLockIdleMinutes,
    lockOnSystemSleep: input.settings.lockOnSystemSleep,
    obligationReserveWindowDays: input.settings.obligationReserveWindowDays,
    minimizeToTray: Boolean(input.settings.minimizeToTray)
  }
  const preferencesJson = JSON.stringify(safePreferences, null, 2)

  const contentEntries: Array<{ name: string; bytes: Uint8Array }> = [
    { name: 'accounts.csv', bytes: textEncoder.encode(accountsCsv) },
    { name: 'assets.csv', bytes: textEncoder.encode(assetsCsv) },
    { name: 'ledger_events.csv', bytes: textEncoder.encode(ledgerCsv) },
    { name: 'goals.json', bytes: textEncoder.encode(goalsJson) },
    { name: 'watchlist.json', bytes: textEncoder.encode(watchlistJson) },
    { name: 'preferences.json', bytes: textEncoder.encode(preferencesJson) }
  ]

  const manifestObj = {
    format: 'gildstep_portable_bundle',
    formatVersion: 1,
    app: 'Gildstep',
    appVersion: input.appVersion,
    profile: input.profile,
    baseCurrency: input.settings.baseCurrency,
    exportedAt: input.exportedAt,
    containsSecrets: false,
    counts: {
      accounts: input.accounts.length,
      assets: input.assets.length,
      ledgerEvents: input.ledgerRows.length,
      goals: input.goals.length,
      watchlist: input.watchlist.length
    },
    files: contentEntries.map((e) => ({
      name: e.name,
      sizeBytes: e.bytes.byteLength,
      sha256: cryptoMod.createHash('sha256').update(e.bytes).digest('hex')
    }))
  }
  const manifestBytes = textEncoder.encode(JSON.stringify(manifestObj, null, 2))

  const allZipEntries: ZipInputEntry[] = [
    { name: 'manifest.json', data: manifestBytes },
    ...contentEntries.map((e) => ({ name: e.name, data: e.bytes }))
  ]

  const modifiedAt = Number.isFinite(Date.parse(input.exportedAt))
    ? new Date(input.exportedAt)
    : new Date()
  const zipBytes = buildZipArchive(allZipEntries, { modifiedAt })

  return {
    zipBytes,
    entries: allZipEntries.map((e) => e.name),
    sizeBytes: zipBytes.byteLength
  }
}
