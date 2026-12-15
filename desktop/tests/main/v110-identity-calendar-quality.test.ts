import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computeChipDistributionPure } from '../../src/shared/engine/chipDistribution'
import {
  areSameInstrument,
  buildEastMoneySecidFromIdentity,
  buildYahooSymbolFromIdentity,
  normalizeInstrumentIdentity
} from '../../src/shared/engine/instrumentIdentity'
import {
  detectSplitLikeDailyJumps,
  getLatestClosedTradeDate,
  isDailyBarConfirmed,
  isTradingHoliday
} from '../../src/shared/engine/marketCalendar'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import {
  BUILTIN_INSTRUMENT_CATALOG,
  resolveInstrumentQueryPure
} from '../../src/shared/engine/nameToCodeResolver'
import {
  computeTradingBehaviorReviewPure,
  makeBehaviorSeriesKey,
  type BehaviorTradeInput
} from '../../src/shared/engine/tradingBehavior'
import type { CurrencyCode, Market, OhlcvBarRecord } from '../../src/shared/types/domain'
// @ts-expect-error ESM script module without separate .d.ts declaration
import { readAsarHeaderSync, verifyAsarEntryNonEmpty } from '../../scripts/smoke-packaged-electron.mjs'

const EMOJI_RE = /\p{Extended_Pictographic}/u
const HAN_RE = /[\u4e00-\u9fff]/
const tempDirs: string[] = []

function makeTempDir(prefix = 'hf-v110-b-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    } catch {
      // ignore cleanup error on Windows
    }
  }
})

function makeWeekdayDates(count: number, startIso = '2026-01-05'): string[] {
  const [y, m, d] = startIso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const out: string[] = []
  while (out.length < count) {
    const dow = dt.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      out.push(dt.toISOString().slice(0, 10))
    }
    dt.setUTCDate(dt.getUTCDate() + 1)
  }
  return out
}

function makeBar(
  barDate: string,
  close: number,
  options: {
    open?: number
    high?: number
    low?: number
    volume?: number | null
    turnoverRatePct?: number | null
    market?: Market
    symbol?: string
    currency?: CurrencyCode
  } = {}
): OhlcvBarRecord {
  const open = options.open ?? close
  const high = options.high ?? Math.max(open, close) * 1.01
  const low = options.low ?? Math.min(open, close) * 0.99
  return {
    market: options.market ?? 'CN_A',
    symbol: options.symbol ?? '600519',
    adjMode: 'qfq',
    barDate,
    openScaled: toScaledPrice(open),
    highScaled: toScaledPrice(high),
    lowScaled: toScaledPrice(low),
    closeScaled: toScaledPrice(close),
    adjCloseScaled: toScaledPrice(close),
    volume: options.volume === undefined ? 1_000_000 : options.volume,
    turnoverMinor: null,
    turnoverRatePct: options.turnoverRatePct,
    currency: options.currency ?? 'CNY',
    source: 'test_fixture',
    fetchedAt: '2026-12-12T10:00:00.000Z'
  }
}

function makeTrade(overrides: Partial<BehaviorTradeInput> & {
  eventId: string
  eventType: 'BUY' | 'SELL'
  eventDate: string
  unitPriceScaled: number
}): BehaviorTradeInput {
  return {
    seqInDay: 1,
    assetId: 'asset-1',
    instrumentId: 'inst-1',
    symbol: '600519',
    market: 'CN_A',
    currency: 'CNY',
    quantityScaled: toScaledQty(100),
    grossAmountMinor: toMinorUnits(10_000, 'CNY'),
    grossAmountBaseMinor: toMinorUnits(10_000, 'CNY'),
    feeMinor: toMinorUnits(10, 'CNY'),
    taxMinor: 0,
    feeAndTaxBaseMinor: toMinorUnits(10, 'CNY'),
    hasJournal: false,
    emotionTag: null,
    strategyTag: null,
    ...overrides
  }
}

/**
 * Builds a valid Chromium-Pickle binary `.asar` archive with zero external dependencies
 * for testing `smoke-packaged-electron.mjs`'s pure Node `fs` ASAR parser.
 */
function buildSyntheticAsar(headerObj: Record<string, unknown>, payloadBuf: Buffer): Buffer {
  const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8')
  const alignedJsonLen = jsonBuf.length + ((4 - (jsonBuf.length % 4)) % 4)
  const headerPayloadSize = 4 + alignedJsonLen
  const headerPickle = Buffer.alloc(4 + headerPayloadSize)
  headerPickle.writeUInt32LE(headerPayloadSize, 0)
  headerPickle.writeInt32LE(jsonBuf.length, 4)
  jsonBuf.copy(headerPickle, 8)

  const sizePickle = Buffer.alloc(8)
  sizePickle.writeUInt32LE(4, 0)
  sizePickle.writeUInt32LE(headerPickle.length, 4)

  return Buffer.concat([sizePickle, headerPickle, payloadBuf])
}

// ---------------------------------------------------------------------------
// 1. Unified Instrument Identity (P1-14 & P1-29)
// ---------------------------------------------------------------------------

describe('v1.1.0 Unified Instrument Identity (P1-14 & P1-29)', () => {
  it('strictly isolates CN index 000922 (SH) from CN stock 000922 (SZ) and preserves CN exchange routing', () => {
    const idx = normalizeInstrumentIdentity({ symbol: '000922', market: 'CN_A', isIndex: true })
    const stk = normalizeInstrumentIdentity({ symbol: '000922', market: 'CN_A', isIndex: false })

    expect(idx).toMatchObject({
      market: 'CN_A',
      exchange: 'SH',
      instrumentType: 'index',
      canonicalSymbol: '000922',
      displaySymbol: '000922',
      identityKey: 'CN_A:SH:index:000922'
    })
    expect(stk).toMatchObject({
      market: 'CN_A',
      exchange: 'SZ',
      instrumentType: 'stock',
      canonicalSymbol: '000922',
      displaySymbol: '000922',
      identityKey: 'CN_A:SZ:stock:000922'
    })
    expect(idx.identityKey).not.toBe(stk.identityKey)
    expect(
      areSameInstrument(
        { symbol: '000922', market: 'CN_A', isIndex: true },
        { symbol: '000922', market: 'CN_A', isIndex: false }
      )
    ).toBe(false)

    expect(buildEastMoneySecidFromIdentity(idx)).toBe('1.000922')
    expect(buildEastMoneySecidFromIdentity(stk)).toBe('0.000922')

    // SSE Composite index (SH) vs Ping An Bank stock (SZ) on 000001
    expect(
      normalizeInstrumentIdentity({ symbol: '000001', market: 'CN_A', instrumentType: 'index' })
        .identityKey
    ).toBe('CN_A:SH:index:000001')
    expect(
      normalizeInstrumentIdentity({ symbol: '000001', market: 'CN_A' }).identityKey
    ).toBe('CN_A:SZ:stock:000001')

    // SZ index 399006, SH ETF 510300, BJ 920001
    expect(
      normalizeInstrumentIdentity({ symbol: '399006', market: 'CN_A', isIndex: true }).identityKey
    ).toBe('CN_A:SZ:index:399006')
    expect(
      normalizeInstrumentIdentity({ symbol: 'SH510300', market: 'CN_ETF' }).identityKey
    ).toBe('CN_ETF:SH:etf:510300')
    expect(
      normalizeInstrumentIdentity({ symbol: '920001', market: 'CN_A' }).identityKey
    ).toBe('CN_A:BJ:stock:920001')
  })

  it('normalizes JP 7203.T and 7203 identically across renderer and main (P1-29)', () => {
    const withSuffix = normalizeInstrumentIdentity({ symbol: '7203.T', market: 'JP' })
    const bare = normalizeInstrumentIdentity({ symbol: '7203', market: 'JP' })
    const prefixed = normalizeInstrumentIdentity({ symbol: 'TYO:7203', market: 'JP' })

    const expected = {
      market: 'JP',
      exchange: 'TSE',
      instrumentType: 'stock',
      canonicalSymbol: '7203',
      displaySymbol: '7203.T',
      identityKey: 'JP:TSE:stock:7203'
    }
    expect(withSuffix).toMatchObject(expected)
    expect(bare).toMatchObject(expected)
    expect(prefixed).toMatchObject(expected)
    expect(
      areSameInstrument({ symbol: '7203.T', market: 'JP' }, { symbol: '7203', market: 'JP' })
    ).toBe(true)
    expect(buildYahooSymbolFromIdentity(bare)).toBe('7203.T')
  })

  it('normalizes KR KRX/KOSDAQ, HK 5-digit zero padding, US share-class dots, Gold, and Crypto cleanly', () => {
    const samsung = normalizeInstrumentIdentity({ symbol: '005930.KS', market: 'KR' })
    const samsungBare = normalizeInstrumentIdentity({ symbol: '005930', market: 'KR' })
    const ecopro = normalizeInstrumentIdentity({ symbol: '247540.KQ', market: 'KR' })
    expect(samsung.exchange).toBe('KRX')
    expect(samsung.identityKey).toBe('KR:KRX:stock:005930')
    expect(samsung.displaySymbol).toBe('005930.KS')
    expect(areSameInstrument({ symbol: '005930.KS', market: 'KR' }, { symbol: '005930', market: 'KR' })).toBe(true)
    expect(samsungBare.identityKey).toBe(samsung.identityKey)
    expect(ecopro.exchange).toBe('KOSDAQ')
    expect(ecopro.identityKey).toBe('KR:KOSDAQ:stock:247540')
    expect(ecopro.displaySymbol).toBe('247540.KQ')
    expect(
      areSameInstrument({ symbol: '005930.KS', market: 'KR' }, { symbol: '005930.KQ', market: 'KR' })
    ).toBe(false)

    // HK 5-digit zero padding
    expect(normalizeInstrumentIdentity({ symbol: '700', market: 'HK' }).canonicalSymbol).toBe('00700')
    expect(
      areSameInstrument({ symbol: '700', market: 'HK' }, { symbol: '0700.HK', market: 'HK' })
    ).toBe(true)
    expect(
      areSameInstrument({ symbol: 'HK.00700', market: 'HK' }, { symbol: '00700', market: 'HK' })
    ).toBe(true)

    // US class dot & never stripping US from USO
    const brkDot = normalizeInstrumentIdentity({ symbol: 'brk.b', market: 'US' })
    const brkHyphen = normalizeInstrumentIdentity({ symbol: 'US.BRK-B', market: 'US' })
    expect(brkDot.canonicalSymbol).toBe('BRK.B')
    expect(brkDot.identityKey).toBe('US:US:stock:BRK.B')
    expect(brkHyphen.identityKey).toBe('US:US:stock:BRK.B')
    expect(normalizeInstrumentIdentity({ symbol: 'USO', market: 'US' }).canonicalSymbol).toBe('USO')

    // Gold & Crypto
    expect(normalizeInstrumentIdentity({ symbol: 'AU9999', market: 'GOLD_CN' }).identityKey).toBe(
      'GOLD_CN:SGE:gold:AU99.99'
    )
    expect(normalizeInstrumentIdentity({ symbol: 'XAUUSD', market: 'GOLD_INTL' }).identityKey).toBe(
      'GOLD_INTL:LBMA:gold:XAU'
    )
    expect(normalizeInstrumentIdentity({ symbol: 'BTC-USDT', market: 'CRYPTO' }).identityKey).toBe(
      'CRYPTO:CRYPTO:crypto:BTC'
    )
  })
})

// ---------------------------------------------------------------------------
// 2. Market Holiday, Close-Buffer Confirmation & Split-Jump Calendar (P1-15 & P1-20)
// ---------------------------------------------------------------------------

describe('v1.1.0 Market Holiday, Close Confirmation & Split-Jump Calendar (P1-15 & P1-20)', () => {
  it('distinguishes intraday unconfirmed vs post-close confirmed daily bars across CN, HK, US (DST), JP, KR, and CRYPTO', () => {
    // Wed 2026-06-17 in Asia/Shanghai (UTC+8):
    // 14:30 CST = 06:30 UTC (before 15:05 close buffer -> unconfirmed)
    const cnIntraday = new Date('2026-06-17T06:30:00Z')
    // 15:06 CST = 07:06 UTC (past 15:05 close buffer -> confirmed)
    const cnPostClose = new Date('2026-06-17T07:06:00Z')

    expect(isDailyBarConfirmed('CN_A', '2026-06-17', cnIntraday)).toBe(false)
    expect(isDailyBarConfirmed('CN_A', '2026-06-17', cnPostClose)).toBe(true)
    expect(isDailyBarConfirmed('CN_A', '2026-06-16', cnIntraday)).toBe(true)
    expect(isDailyBarConfirmed('CN_A', '2026-06-18', cnPostClose)).toBe(false)

    // HK close 16:10 HKT (UTC+8): 16:05 HKT = 08:05 UTC (false), 16:10 HKT = 08:10 UTC (true)
    expect(isDailyBarConfirmed('HK', '2026-06-17', new Date('2026-06-17T08:05:00Z'))).toBe(false)
    expect(isDailyBarConfirmed('HK', '2026-06-17', new Date('2026-06-17T08:10:00Z'))).toBe(true)

    // US close 16:15 EDT in summer (UTC-4): 15:50 EDT = 19:50 UTC (false), 16:20 EDT = 20:20 UTC (true)
    expect(isDailyBarConfirmed('US', '2026-06-17', new Date('2026-06-17T19:50:00Z'))).toBe(false)
    expect(isDailyBarConfirmed('US', '2026-06-17', new Date('2026-06-17T20:20:00Z'))).toBe(true)
    // US close 16:15 EST in winter (UTC-5): 20:50 UTC = 15:50 EST (false), 21:20 UTC = 16:20 EST (true)
    expect(isDailyBarConfirmed('US', '2026-01-14', new Date('2026-01-14T20:50:00Z'))).toBe(false)
    expect(isDailyBarConfirmed('US', '2026-01-14', new Date('2026-01-14T21:20:00Z'))).toBe(true)

    // JP & KR close 15:35 JST/KST (UTC+9): 06:30 UTC = 15:30 (false), 06:36 UTC = 15:36 (true)
    expect(isDailyBarConfirmed('JP', '2026-06-17', new Date('2026-06-17T06:30:00Z'))).toBe(false)
    expect(isDailyBarConfirmed('JP', '2026-06-17', new Date('2026-06-17T06:36:00Z'))).toBe(true)
    expect(isDailyBarConfirmed('KR', '2026-06-17', new Date('2026-06-17T06:30:00Z'))).toBe(false)
    expect(isDailyBarConfirmed('KR', '2026-06-17', new Date('2026-06-17T06:36:00Z'))).toBe(true)

    // CRYPTO UTC close
    expect(isDailyBarConfirmed('CRYPTO', '2026-06-17', new Date('2026-06-17T12:00:00Z'))).toBe(false)
    expect(isDailyBarConfirmed('CRYPTO', '2026-06-17', new Date('2026-06-17T23:59:30Z'))).toBe(true)
    expect(isDailyBarConfirmed('CRYPTO', '2026-06-16', new Date('2026-06-17T00:05:00Z'))).toBe(true)
  })

  it('recognizes 2025-2027 public exchange holidays and rolls back getLatestClosedTradeDate past holidays and weekends', () => {
    expect(isTradingHoliday('CN_A', '2025-10-01')).toBe(true)
    expect(isTradingHoliday('CN_ETF', '2026-10-05')).toBe(true)
    expect(isTradingHoliday('CN_A', '2027-02-08')).toBe(true)
    expect(isTradingHoliday('HK', '2026-04-03')).toBe(true)
    expect(isTradingHoliday('US', '2026-11-26')).toBe(true)
    expect(isTradingHoliday('JP', '2026-09-22')).toBe(true)
    expect(isTradingHoliday('KR', '2026-09-25')).toBe(true)
    expect(isTradingHoliday('CN_A', '2026-09-30')).toBe(false)

    // CN National Day holiday rollback: Mon 2026-10-05 -> rolls back past Oct 5, 4(Sun), 3(Sat), 2(hol), 1(hol) -> 2026-09-30!
    expect(getLatestClosedTradeDate('CN_A', new Date('2026-10-05T09:00:00Z'))).toBe('2026-09-30')

    // CN Spring Festival rollback: Thu 2026-02-19 -> rolls back to Fri 2026-02-13!
    expect(getLatestClosedTradeDate('CN_ETF', new Date('2026-02-19T08:00:00Z'))).toBe('2026-02-13')

    // Mon 2026-06-15 before CN close (14:00 CST = 06:00 UTC) -> rolls back past weekend to Fri 2026-06-12
    expect(getLatestClosedTradeDate('CN_A', new Date('2026-06-15T06:00:00Z'))).toBe('2026-06-12')
    // Same Monday after CN close (15:10 CST = 07:10 UTC) -> returns 2026-06-15
    expect(getLatestClosedTradeDate('CN_A', new Date('2026-06-15T07:10:00Z'))).toBe('2026-06-15')

    // US Thanksgiving 2026-11-26 (Thu) -> rolls back to Wed 2026-11-25
    expect(getLatestClosedTradeDate('US', new Date('2026-11-26T22:00:00Z'))).toBe('2026-11-25')
  })

  it('detects unadjusted split-like discontinuities (>= 38% drop or >= 80% jump) while ignoring normal moves', () => {
    const bars = [
      { barDate: '2026-03-02', close: 100 },
      { barDate: '2026-03-03', close: 112 }, // +12% normal volatile rally
      { barDate: '2026-03-04', close: 90 }, // -19.6% ChiNext/STAR limit-down (not split)
      { barDate: '2026-03-05', close: 45 }, // -50% (2-for-1 unadjusted split!)
      { barDate: '2026-03-06', close: 46 },
      { barDate: '2026-03-09', close: 92 } // +100% (1-for-2 reverse split!)
    ]

    // Pass reversed to verify chronological sorting
    const findings = detectSplitLikeDailyJumps([...bars].reverse())
    expect(findings).toHaveLength(2)
    expect(findings[0]).toEqual({
      barDate: '2026-03-05',
      prevDate: '2026-03-04',
      jumpRatio: -0.5
    })
    expect(findings[1]).toEqual({
      barDate: '2026-03-09',
      prevDate: '2026-03-06',
      jumpRatio: 1
    })

    // Custom thresholdRatio
    const customFindings = detectSplitLikeDailyJumps(
      [
        { barDate: '2026-04-01', close: 100 },
        { barDate: '2026-04-02', close: 70 } // -30%
      ],
      { thresholdRatio: 0.25 }
    )
    expect(customFindings).toHaveLength(1)
    expect(customFindings[0].jumpRatio).toBe(-0.3)
  })
})

// ---------------------------------------------------------------------------
// 3. Bilingual Name-to-Code Resolver
// ---------------------------------------------------------------------------

describe('v1.1.0 Bilingual Name-to-Code Resolver', () => {
  it('maintains 120+ curated bilingual instruments and resolves 茅台, Nvidia, 丰田, 三星, 腾讯, and ETF aliases accurately', () => {
    expect(BUILTIN_INSTRUMENT_CATALOG.length).toBeGreaterThanOrEqual(120)

    const moutai = resolveInstrumentQueryPure({ query: '茅台' })
    expect(moutai[0]).toMatchObject({
      symbol: '600519',
      canonicalSymbol: '600519',
      market: 'CN_A',
      exchange: 'SH',
      matchedBy: 'builtin_catalog'
    })

    const nvidia = resolveInstrumentQueryPure({ query: 'nvidia' })
    expect(nvidia[0]).toMatchObject({
      symbol: 'NVDA',
      canonicalSymbol: 'NVDA',
      market: 'US',
      currency: 'USD'
    })

    const toyota = resolveInstrumentQueryPure({ query: '丰田' })
    expect(toyota[0]).toMatchObject({
      symbol: '7203.T',
      canonicalSymbol: '7203',
      market: 'JP',
      exchange: 'TSE',
      currency: 'JPY'
    })

    const samsung = resolveInstrumentQueryPure({ query: '三星' })
    expect(samsung[0]).toMatchObject({
      symbol: '005930.KS',
      canonicalSymbol: '005930',
      market: 'KR',
      exchange: 'KRX',
      currency: 'KRW'
    })

    const tencent = resolveInstrumentQueryPure({ query: 'Tencent' })
    expect(tencent[0]).toMatchObject({
      symbol: '00700',
      canonicalSymbol: '00700',
      market: 'HK',
      exchange: 'HKEX'
    })

    const goldEtf = resolveInstrumentQueryPure({ query: '黄金ETF', market: 'CN_ETF' })
    expect(goldEtf[0]).toMatchObject({
      symbol: '518880',
      market: 'CN_ETF'
    })

    expect(resolveInstrumentQueryPure({ query: 'NONEXISTENT_XYZ_99999' })).toEqual([])
  })

  it('ranks exact symbol > local_asset > local_watchlist > builtin_catalog, dedupes by identityKey, and respects limit', () => {
    // 7203 in localAssets and 7203.T in builtin catalog MUST dedupe to 1 match with exact symbol match first!
    const exactJp = resolveInstrumentQueryPure({
      query: '7203',
      localAssets: [{ symbol: '7203', market: 'JP', name: '我的丰田持仓' }],
      localWatchlist: [{ symbol: '7203.T', market: 'JP', name: '关注丰田' }]
    })
    expect(exactJp).toHaveLength(1)
    expect(exactJp[0]).toMatchObject({
      symbol: '7203.T',
      canonicalSymbol: '7203',
      market: 'JP',
      matchedBy: 'symbol',
      confidence: 'exact',
      nameEn: 'Toyota Motor'
    })

    // Local asset name beats watchlist name beats builtin catalog
    const tiered = resolveInstrumentQueryPure({
      query: '核心',
      localAssets: [{ symbol: '600519', market: 'CN_A', name: '核心消费茅台' }],
      localWatchlist: [{ symbol: '300750', market: 'CN_A', name: '核心电池宁德' }],
      limit: 5
    })
    expect(tiered[0].matchedBy).toBe('local_asset')
    expect(tiered[0].canonicalSymbol).toBe('600519')
    expect(tiered[1].matchedBy).toBe('local_watchlist')
    expect(tiered[1].canonicalSymbol).toBe('300750')

    // Querying 000001 returns BOTH CN_A:SZ:stock:000001 and CN_A:SH:index:000001 (distinct identityKeys!)
    const dual000001 = resolveInstrumentQueryPure({ query: '000001', market: 'CN_A' })
    expect(dual000001.map((m) => `${m.exchange}:${m.instrumentType}`)).toEqual([
      'SZ:stock',
      'SH:index'
    ])

    // Limit enforcement
    const capped = resolveInstrumentQueryPure({ query: 'ETF', limit: 3 })
    expect(capped).toHaveLength(3)
  })
})

// ---------------------------------------------------------------------------
// 4. CYQ Zero-Volume Freeze & f61 Exchange Turnover Rate (P1-21)
// ---------------------------------------------------------------------------

describe('v1.1.0 CYQ Zero-Volume Freeze & f61 Turnover Rate (P1-21)', () => {
  it('freezes prior chip distribution intact on zero/null volume bars and counts zeroVolumeSkippedBars', () => {
    const dates = makeWeekdayDates(30, '2026-01-05')
    const activeBars = dates.slice(0, 20).map((d, idx) =>
      makeBar(d, 10 + Math.sin(idx / 3) * 0.3, {
        open: 10,
        high: 10.4,
        low: 9.6,
        volume: 1_500_000
      })
    )
    const baseline = computeChipDistributionPure({
      symbol: '600519',
      market: 'CN_A',
      bars: activeBars,
      bucketCount: 40
    })
    expect(baseline.chipState).not.toBe('insufficient')
    expect(baseline.zeroVolumeSkippedBars).toBe(0)
    expect(baseline.turnoverSource).toBe('relative_volume')

    // Append 5 suspended bars (volume 0 and null) at the same last close
    const lastClose = activeBars[activeBars.length - 1].closeScaled / 1_000_000
    const withSuspended = [
      ...activeBars,
      makeBar(dates[20], lastClose, { open: lastClose, high: lastClose, low: lastClose, volume: 0 }),
      makeBar(dates[21], lastClose, { open: lastClose, high: lastClose, low: lastClose, volume: null }),
      makeBar(dates[22], lastClose, { open: lastClose, high: lastClose, low: lastClose, volume: 0 }),
      makeBar(dates[23], lastClose, { open: lastClose, high: lastClose, low: lastClose, volume: null }),
      makeBar(dates[24], lastClose, { open: lastClose, high: lastClose, low: lastClose, volume: 0 })
    ]

    const frozen = computeChipDistributionPure({
      symbol: '600519',
      market: 'CN_A',
      bars: withSuspended,
      bucketCount: 40
    })

    expect(frozen.zeroVolumeSkippedBars).toBe(5)
    expect(frozen.turnoverSource).toBe('relative_volume')
    expect(frozen.avgCostPrice).toBe(baseline.avgCostPrice)
    expect(frozen.winnerRatioPct).toBe(baseline.winnerRatioPct)
    expect(frozen.concentration90Pct).toBe(baseline.concentration90Pct)
    expect(frozen.bins).toEqual(baseline.bins)
  })

  it('returns insufficient with null metrics, empty bins, and turnoverSource=unavailable when ALL bars have zero/missing volume', () => {
    const dates = makeWeekdayDates(15, '2026-01-05')
    const allZeroVolBars = dates.map((d, idx) =>
      makeBar(d, 15 + idx * 0.1, { volume: idx % 2 === 0 ? 0 : null })
    )

    const res = computeChipDistributionPure({
      symbol: '000001',
      market: 'CN_A',
      bars: allZeroVolBars
    })

    expect(res.chipState).toBe('insufficient')
    expect(res.winnerRatioPct).toBeNull()
    expect(res.avgCostPrice).toBeNull()
    expect(res.bins).toEqual([])
    expect(res.turnoverSource).toBe('unavailable')
    expect(res.zeroVolumeSkippedBars).toBe(15)
  })

  it('uses EastMoney f61 turnoverRatePct (clamped to [0.2%, 65%]) and reports turnoverSource=exchange_turnover', () => {
    const dates = makeWeekdayDates(25, '2026-01-05')
    // 15 bars at base 10.0, then 10 bars at higher price 20.0
    const buildSeries = (highTurnoverPct: number): OhlcvBarRecord[] =>
      dates.map((d, idx) => {
        const price = idx < 15 ? 10 : 20
        return makeBar(d, price, {
          open: price,
          high: price + 0.2,
          low: price - 0.2,
          volume: 1_000_000,
          turnoverRatePct: idx < 15 ? 5 : highTurnoverPct
        })
      })

    const lowTurnRes = computeChipDistributionPure({
      symbol: '300750',
      market: 'CN_A',
      bars: buildSeries(1.0) // 1% daily turnover on the 20.0 rally -> old 10.0 chips remain sticky
    })
    const highTurnRes = computeChipDistributionPure({
      symbol: '300750',
      market: 'CN_A',
      bars: buildSeries(30.0) // 30% daily turnover on the 20.0 rally -> cost migrates rapidly to ~20.0
    })

    expect(lowTurnRes.turnoverSource).toBe('exchange_turnover')
    expect(highTurnRes.turnoverSource).toBe('exchange_turnover')
    expect(lowTurnRes.zeroVolumeSkippedBars).toBe(0)
    expect(highTurnRes.avgCostPrice!).toBeGreaterThan(lowTurnRes.avgCostPrice! + 5)

    // Extreme f61 values (>65% and <0.2%) clamp safely and preserve 100% normalized bin mass
    const extremeTurnRes = computeChipDistributionPure({
      symbol: '300750',
      market: 'CN_A',
      bars: buildSeries(150.0)
    })
    expect(extremeTurnRes.turnoverSource).toBe('exchange_turnover')
    expect(extremeTurnRes.bins.reduce((s, b) => s + b.chipPct, 0)).toBeCloseTo(100, 1)
  })

  it('initializes chip mass cleanly when leading bars have zero/missing volume before active bars begin', () => {
    const dates = makeWeekdayDates(12, '2026-02-02')
    const bars: OhlcvBarRecord[] = [
      makeBar(dates[0], 10, { volume: 0 }),
      makeBar(dates[1], 10, { volume: null }),
      ...dates.slice(2).map((d) => makeBar(d, 10, { open: 9.9, high: 10.2, low: 9.8, volume: 800_000 }))
    ]

    const res = computeChipDistributionPure({
      symbol: '600036',
      market: 'CN_A',
      bars,
      bucketCount: 30
    })

    expect(res.chipState).not.toBe('insufficient')
    expect(res.zeroVolumeSkippedBars).toBe(2)
    expect(res.turnoverSource).toBe('relative_volume')
    expect(res.bins.reduce((s, b) => s + b.chipPct, 0)).toBeCloseTo(100, 1)
    expect(res.avgCostPrice!).toBeCloseTo(10, 1)
  })
})

// ---------------------------------------------------------------------------
// 5. Trading Behavior Split-Mismatch Guard & Pre-Window FIFO Sells (P1-13)
// ---------------------------------------------------------------------------

describe('v1.1.0 Trading Behavior Split-Mismatch Guard & Pre-Window FIFO Sells (P1-13)', () => {
  it('skips distorted forward return & chase-buy scoring when raw trade price diverges >25% from nearest OHLCV bar (split/qfq mismatch)', () => {
    const dates = makeWeekdayDates(40, '2026-01-05')
    // Post-split qfq OHLCV sits steadily around 100 (after a 2:1 split)
    const bars = dates.map((d) => makeBar(d, 100, { market: 'US', symbol: 'NVDA', currency: 'USD' }))
    const ohlcvMap = new Map([[makeBehaviorSeriesKey('US', 'NVDA'), bars]])

    // Raw ledger BUY recorded pre-split at $200 (100% higher than qfq close $100 -> would look like fake -50% crash & fake chase buy!)
    const preSplitBuy = makeTrade({
      eventId: 'ev-split-buy',
      eventType: 'BUY',
      eventDate: dates[6],
      symbol: 'NVDA',
      market: 'US',
      currency: 'USD',
      unitPriceScaled: toScaledPrice(200),
      hasJournal: true,
      emotionTag: 'Calm',
      strategyTag: 'Core'
    })

    const resEn = computeTradingBehaviorReviewPure(
      {
        asOfDate: dates[39],
        scope: 'net_worth',
        baseCurrency: 'USD',
        trades: [preSplitBuy],
        ohlcvBarsByKey: ohlcvMap
      },
      'en'
    )

    expect(resEn.adjustmentMismatchCount).toBe(1)
    expect(resEn.frictionAudit.adjustmentMismatchCount).toBe(1)
    // Distorted forward returns and chase-buy MUST be skipped (no fake -5000 bps loss!)
    expect(resEn.buyOutcomes['5d'].evaluatedCount).toBe(0)
    expect(resEn.buyOutcomes['20d'].evaluatedCount).toBe(0)
    expect(resEn.buyOutcomes['20d'].avgReturnBps).toBeNull()
    expect(resEn.frictionAudit.chaseBuyRatioPct).toBeNull()
    expect(resEn.tagMatrix[0].evaluated20dCount).toBe(0)
    expect(resEn.topInsights.some((s) => s.includes('25%'))).toBe(true)
    for (const s of resEn.topInsights) {
      expect(HAN_RE.test(s)).toBe(false)
      expect(EMOJI_RE.test(s)).toBe(false)
    }

    const resZh = computeTradingBehaviorReviewPure(
      {
        asOfDate: dates[39],
        scope: 'net_worth',
        baseCurrency: 'USD',
        trades: [preSplitBuy],
        ohlcvBarsByKey: ohlcvMap
      },
      'zh-CN'
    )
    expect(resZh.adjustmentMismatchCount).toBe(1)
    expect(resZh.topInsights.some((s) => s.includes('25%') && s.includes('个人'))).toBe(true)
    expect(resZh.topInsights.every((s) => !s.includes('家庭') && !EMOJI_RE.test(s))).toBe(true)
  })

  it('incorporates ALL pre-window BUY and SELL events in FIFO lot tracking so closed old lots never inflate holding days', () => {
    // 2025-01-05 BUY 100 -> 2025-01-15 SELL 100 (closed long before fromDate = 2026-01-01!)
    // 2026-01-05 BUY 100 -> 2026-01-15 SELL 100 (true holding period = 10 days!)
    const allTrades: BehaviorTradeInput[] = [
      makeTrade({
        eventId: 'pre-buy',
        eventType: 'BUY',
        eventDate: '2025-01-05',
        assetId: 'asset-a',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(100)
      }),
      makeTrade({
        eventId: 'pre-sell',
        eventType: 'SELL',
        eventDate: '2025-01-15',
        assetId: 'asset-a',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(105)
      }),
      makeTrade({
        eventId: 'win-buy',
        eventType: 'BUY',
        eventDate: '2026-01-05',
        assetId: 'asset-a',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(110)
      }),
      makeTrade({
        eventId: 'win-sell',
        eventType: 'SELL',
        eventDate: '2026-01-15',
        assetId: 'asset-a',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(120)
      })
    ]

    // Path A: passing full trade list with `fromDate: '2026-01-01'`
    const viaFromDate = computeTradingBehaviorReviewPure(
      {
        asOfDate: '2026-03-01',
        fromDate: '2026-01-01',
        scope: 'net_worth',
        baseCurrency: 'CNY',
        trades: allTrades
      },
      'en'
    )
    expect(viaFromDate.frictionAudit.totalTrades).toBe(2)
    expect(viaFromDate.frictionAudit.buyCount).toBe(1)
    expect(viaFromDate.frictionAudit.sellCount).toBe(1)
    expect(viaFromDate.frictionAudit.avgHoldingDaysEstimate).toBe(10)

    // Path B: passing pre-window BUY + SELL explicitly via `priorTradeHistory`
    const viaPriorHistory = computeTradingBehaviorReviewPure(
      {
        asOfDate: '2026-03-01',
        scope: 'net_worth',
        baseCurrency: 'CNY',
        trades: allTrades.slice(2),
        priorTradeHistory: [
          {
            assetId: 'asset-a',
            eventType: 'BUY',
            eventDate: '2025-01-05',
            seqInDay: 1,
            quantityScaled: toScaledQty(100)
          },
          {
            assetId: 'asset-a',
            eventType: 'SELL',
            eventDate: '2025-01-15',
            seqInDay: 1,
            quantityScaled: toScaledQty(100)
          }
        ]
      },
      'en'
    )
    expect(viaPriorHistory.frictionAudit.avgHoldingDaysEstimate).toBe(10)
  })

  it('handles ±3 day anchor lookup for split-mismatch guard without blocking legitimate <=25% trades and supports partial pre-window FIFO sells', () => {
    const dates = makeWeekdayDates(40, '2026-01-05')
    // Remove exact bar on dates[6] so anchor must match nearest bar within ±3 calendar days (dates[5])
    const bars = dates
      .filter((_, idx) => idx !== 6)
      .map((d, idx) => makeBar(d, idx >= 24 ? 120 : 100, { market: 'US', symbol: 'AAPL', currency: 'USD' }))
    const ohlcvMap = new Map([[makeBehaviorSeriesKey('US', 'AAPL'), bars]])

    const mismatchedTrade = makeTrade({
      eventId: 'ev-mismatch-near',
      eventType: 'BUY',
      eventDate: dates[6],
      symbol: 'AAPL',
      market: 'US',
      currency: 'USD',
      unitPriceScaled: toScaledPrice(150) // +50% above nearest bar 100 -> skipped!
    })
    const validTrade = makeTrade({
      eventId: 'ev-valid-chase',
      eventType: 'BUY',
      eventDate: dates[7],
      symbol: 'AAPL',
      market: 'US',
      currency: 'USD',
      unitPriceScaled: toScaledPrice(110) // +10% above MA5=100 (within 25% guard) -> valid chase buy!
    })

    const res = computeTradingBehaviorReviewPure(
      {
        asOfDate: dates[39],
        scope: 'net_worth',
        baseCurrency: 'USD',
        trades: [mismatchedTrade, validTrade],
        ohlcvBarsByKey: ohlcvMap
      },
      'en'
    )

    expect(res.adjustmentMismatchCount).toBe(1)
    expect(res.buyOutcomes['20d'].sampleCount).toBe(2)
    expect(res.buyOutcomes['20d'].evaluatedCount).toBe(1) // only validTrade evaluated
    expect(res.buyOutcomes['20d'].avgReturnBps).toBe(909) // 110 -> 120 = +909 bps
    expect(res.frictionAudit.chaseBuyRatioPct).toBe(100) // 1 of 1 checkable buy was chase

    // Partial pre-window sell: 2025-12-01 BUY 100, 2025-12-10 SELL 60 (40 remain from Dec 1),
    // 2026-01-01 BUY 60, 2026-01-11 SELL 100 -> 40 @ 41d + 60 @ 10d = (1640 + 600)/100 = 22.4 days
    const partialRes = computeTradingBehaviorReviewPure(
      {
        asOfDate: '2026-02-01',
        fromDate: '2026-01-01',
        scope: 'net_worth',
        baseCurrency: 'CNY',
        trades: [
          makeTrade({ eventId: 'p1', eventType: 'BUY', eventDate: '2025-12-01', quantityScaled: toScaledQty(100), unitPriceScaled: toScaledPrice(10) }),
          makeTrade({ eventId: 'p2', eventType: 'SELL', eventDate: '2025-12-10', quantityScaled: toScaledQty(60), unitPriceScaled: toScaledPrice(11) }),
          makeTrade({ eventId: 'w1', eventType: 'BUY', eventDate: '2026-01-01', quantityScaled: toScaledQty(60), unitPriceScaled: toScaledPrice(11) }),
          makeTrade({ eventId: 'w2', eventType: 'SELL', eventDate: '2026-01-11', quantityScaled: toScaledQty(100), unitPriceScaled: toScaledPrice(12) })
        ]
      },
      'en'
    )
    expect(partialRes.frictionAudit.avgHoldingDaysEstimate).toBe(22.4)
  })
})

// ---------------------------------------------------------------------------
// 6. Packaged Smoke Probe ASAR Worker Entry Verification (P2-01)
// ---------------------------------------------------------------------------

describe('v1.1.0 Packaged Smoke Probe Pure-Node ASAR Worker Verification (P2-01)', () => {
  it('verifies non-empty out/main/quant-backtest-worker.js inside app.asar and rejects missing, empty, or truncated entries', () => {
    const dir = makeTempDir('hf-v110-asar-')

    // 1. Valid ASAR containing non-empty out/main/quant-backtest-worker.js
    const workerCode = Buffer.from('console.log("quant-backtest-worker ready");\n', 'utf8')
    const validHeader = {
      files: {
        out: {
          files: {
            main: {
              files: {
                'index.js': { size: 4, offset: '0' },
                'quant-backtest-worker.js': { size: workerCode.length, offset: '4' }
              }
            }
          }
        }
      }
    }
    const validPayload = Buffer.concat([Buffer.from('init', 'utf8'), workerCode])
    const validAsarPath = path.join(dir, 'valid.asar')
    fs.writeFileSync(validAsarPath, buildSyntheticAsar(validHeader, validPayload))

    const parsed = readAsarHeaderSync(validAsarPath)
    expect(parsed.header.files).toBeDefined()
    const verified = verifyAsarEntryNonEmpty(validAsarPath, 'out/main/quant-backtest-worker.js')
    expect(verified).toEqual({ size: workerCode.length, unpacked: false, offset: 4 })

    // 2. Missing worker entry fails cleanly
    const missingHeader = {
      files: {
        out: {
          files: {
            main: {
              files: {
                'index.js': { size: 4, offset: '0' }
              }
            }
          }
        }
      }
    }
    const missingAsarPath = path.join(dir, 'missing.asar')
    fs.writeFileSync(missingAsarPath, buildSyntheticAsar(missingHeader, Buffer.from('init', 'utf8')))
    expect(() =>
      verifyAsarEntryNonEmpty(missingAsarPath, 'out/main/quant-backtest-worker.js')
    ).toThrow(/Required ASAR entry missing/i)

    // 3. Empty (0-byte) worker entry fails cleanly
    const emptyHeader = {
      files: {
        out: {
          files: {
            main: {
              files: {
                'quant-backtest-worker.js': { size: 0, offset: '0' }
              }
            }
          }
        }
      }
    }
    const emptyAsarPath = path.join(dir, 'empty.asar')
    fs.writeFileSync(emptyAsarPath, buildSyntheticAsar(emptyHeader, Buffer.alloc(0)))
    expect(() =>
      verifyAsarEntryNonEmpty(emptyAsarPath, 'out/main/quant-backtest-worker.js')
    ).toThrow(/empty/i)

    // 4. Truncated archive (offset + size > archiveBytes) fails cleanly
    const truncatedAsarPath = path.join(dir, 'truncated.asar')
    fs.writeFileSync(truncatedAsarPath, buildSyntheticAsar(validHeader, Buffer.from('tiny', 'utf8')))
    expect(() =>
      verifyAsarEntryNonEmpty(truncatedAsarPath, 'out/main/quant-backtest-worker.js')
    ).toThrow(/exceeds archive bounds/i)
  })
})
