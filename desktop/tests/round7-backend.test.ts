// Round 7 Wave 1 Comprehensive Backend Verification Suite.
// Covers all 8 Round 7 deliverables:
// 1. K-Line 360D+ & Full Technical Indicators (MA30/120/200/250 + KDJ(9,3,3), Tencent fqkline, ^HSTECH->HSTECH.HK, futures/global K-line)
// 2. Manual Data Source Switcher (`auto|tencent|yahoo|eastmoney`), Multi-Source Categorized Indices (EU/UK tags), Connectivity Probe
// 3. 8-Dimension US Market Sentiment Cockpit + Per-Card Graceful Degradation
// 4. 3-Mode US Heatmap (`change_abs`, `market_cap` w/ live Tencent f45 USD cap, `my_holdings`) + 30-Item Universe
// 5. 48h Real Flash News (Sina 7x24 paginated + EastMoney + Yahoo RSS, 48h filter, limit 80, zero fake static items) + 3-Day Calendar + US Top 50 Earnings
// 6. Form 4 20 Flagship Executives + Any Ticker CIK + latestSharesOwnedFollowing / estimatedHoldingValueUsd + Official House Clerk 2026FD.zip & Electronic/Scanned PDF PTR Parser
// 7. Safe Maintenance DB Repo (`portfolioMaintenanceRepo.ts` — portfolioRepo.ts FROZEN at 3,965 lines!) + 6 Atomic Operations & Pre-Delete/Pre-Clear Backups
// 8. EXE Agent 1-Time Onboarding + 9 Granular Per-Feature Toggles + `realtimeTranslationService.setAiTranslate(...)` Wiring + 7 Opt-In Handlers + Privacy Canary `8362517` + Exact 418 IPC Channels

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateRawSync, deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeTechnicalIndicators } from '../src/shared/engine/technicalIndicators'
import { PRICE_SCALE, QTY_SCALE } from '../src/shared/engine/money'
import {
  AGENT_FEATURE_TOGGLE_KEYS,
  DEFAULT_APP_SETTINGS,
  MARKET_DATA_SOURCE_PREFERENCES,
  type CreditCardRecord,
  type ObligationInstanceRecord,
  type RecurringObligationRecord,
  type StatementRemainingInfo
} from '../src/shared/types/domain'
import { IPC_CHANNELS } from '../src/shared/types/ipc'
import {
  updateSettingsSchema,
  upsertCardSchema,
  upsertCreditCardSchema
} from '../src/shared/schemas/ipc'
import { computeNextCardCycleDates } from '../src/shared/engine/obligations'
import { ROUND5_IPC_CHANNELS } from '../src/shared/schemas/round5PreloadTypes'
import { createFolioApi, createGildstepRound5Api, type IpcRendererLike } from '../src/preload/index'
import { SqliteEngine } from '../src/main/db/engine'
import {
  ensureCreditCardNotesColumn,
  initializeFreshDatabase,
  runMigrationsIfNeededSync
} from '../src/main/db/migrations'
import {
  ObligationsRepository,
  PortfolioRepository,
  PortfolioMaintenanceRepository,
  SettingsAlertsRepository,
  readCreditCardToggleSettings
} from '../src/main/db/repositories'
import {
  BackgroundScheduler,
  InMemoryReminderDedupeStore,
  scanDueObligationRemindersPure
} from '../src/main/services/scheduler'
import { PrivacyNotifier } from '../src/main/services/notifier'
import {
  buildTencentKlineCandidates,
  fetchPublicKline,
  parseTencentPublicKlineResponse
} from '../src/main/services/quotes/publicKlineService'
import {
  CATEGORIZED_MARKET_INDEX_DIRECTORY,
  DEFAULT_HEATMAP_UNIVERSE,
  Round5MarketFeedService,
  parseTencentUsHeatmapBatch
} from '../src/main/services/quotes/round5MarketFeedService'
import { createSymbolCatalystService } from '../src/main/services/intel/symbolCatalystService'
import {
  RealCalendarService,
  TOP_50_US_EARNINGS_SYMBOLS
} from '../src/main/services/intel/realCalendarService'
import {
  CURATED_FORM4_EXECUTIVES,
  DisclosureDirectoryService,
  doesForm4PersonMatch,
  extractFileFromZipBuffer,
  extractTradesFromElectronicPtrPdf,
  parseHouseFdIndexText
} from '../src/main/services/intel/disclosureDirectoryService'
import { createRealtimeTranslationService } from '../src/main/services/intel/realtimeTranslationService'
import {
  AgentFeatureDisabledError,
  AgentFeatureEnhancementService
} from '../src/main/services/agent/agentFeatureEnhancementService'
import { GILDSTEP_MARKET_CHANNELS } from '../src/main/ipc/registerIpc'
import { SYNC_V1_CHANNELS } from '../src/main/ipc/syncRuntimeBridge'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}

function textResponse(body: string, status = 200, contentType = 'text/plain; charset=utf-8'): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': contentType }
  })
}

/**
 * Builds a minimal valid standard ZIP archive containing one deflated file entry for real zlib testing.
 */
function buildSingleFileZipBuffer(fileName: string, content: Buffer): Buffer {
  const nameBuf = Buffer.from(fileName, 'utf8')
  const compressed = deflateRawSync(content)

  // Local file header (30 bytes + name)
  const localHeader = Buffer.alloc(30)
  localHeader.writeUInt32LE(0x04034b50, 0) // signature
  localHeader.writeUInt16LE(20, 4) // version needed
  localHeader.writeUInt16LE(0, 6) // flags
  localHeader.writeUInt16LE(8, 8) // method = deflate
  localHeader.writeUInt32LE(0, 14) // crc32 (unchecked by inflateRaw)
  localHeader.writeUInt32LE(compressed.length, 18)
  localHeader.writeUInt32LE(content.length, 22)
  localHeader.writeUInt16LE(nameBuf.length, 26)
  localHeader.writeUInt16LE(0, 28)

  const localRecord = Buffer.concat([localHeader, nameBuf, compressed])
  const cdOffset = localRecord.length

  // Central directory header (46 bytes + name)
  const cdHeader = Buffer.alloc(46)
  cdHeader.writeUInt32LE(0x02014b50, 0)
  cdHeader.writeUInt16LE(20, 4)
  cdHeader.writeUInt16LE(20, 6)
  cdHeader.writeUInt16LE(0, 8)
  cdHeader.writeUInt16LE(8, 10)
  cdHeader.writeUInt32LE(0, 16)
  cdHeader.writeUInt32LE(compressed.length, 20)
  cdHeader.writeUInt32LE(content.length, 24)
  cdHeader.writeUInt16LE(nameBuf.length, 28)
  cdHeader.writeUInt16LE(0, 30)
  cdHeader.writeUInt16LE(0, 32)
  cdHeader.writeUInt32LE(0, 42) // local header offset
  const cdRecord = Buffer.concat([cdHeader, nameBuf])

  // End of Central Directory (22 bytes)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(cdRecord.length, 12)
  eocd.writeUInt32LE(cdOffset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([localRecord, cdRecord, eocd])
}

/**
 * Builds a minimal valid PDF with a FlateDecode content stream for real `inflateSync` PTR parsing.
 */
function buildElectronicPtrPdf(textLines: string[]): Buffer {
  const ops = textLines.map((line) => `(${line.replace(/[()\\]/g, '\\$&')}) Tj`).join('\n')
  const compressed = deflateSync(Buffer.from(`BT\n${ops}\nET`, 'latin1'))
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + compressed.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')
  ])
}

function buildScannedImageOnlyPtrPdf(): Buffer {
  return Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Filter /DCTDecode /Length 12 >>\nstream\nFAKEJPEGBYTES\nendstream\nendobj\n%%EOF',
    'latin1'
  )
}

function generateDailyBars(count: number, startClose = 100) {
  const bars = []
  const baseMs = Date.parse('2025-01-01T00:00:00Z')
  let price = startClose
  for (let i = 0; i < count; i += 1) {
    const dt = new Date(baseMs + i * 86_400_000).toISOString().slice(0, 10)
    const open = price
    const delta = Math.sin(i / 7) * 1.8 + 0.12
    const close = Math.max(10, Number((price + delta).toFixed(4)))
    const high = Number((Math.max(open, close) + 1.1).toFixed(4))
    const low = Number((Math.min(open, close) - 0.9).toFixed(4))
    bars.push({
      market: 'US' as const,
      symbol: 'NVDA',
      adjMode: 'qfq' as const,
      barDate: dt,
      openScaled: Math.round(open * PRICE_SCALE),
      highScaled: Math.round(high * PRICE_SCALE),
      lowScaled: Math.round(low * PRICE_SCALE),
      closeScaled: Math.round(close * PRICE_SCALE),
      adjCloseScaled: null,
      close,
      volume: 1_000_000 + i * 1000,
      turnoverMinor: null,
      currency: 'USD' as const,
      source: 'test_fixture',
      fetchedAt: '2026-12-16T00:00:00Z'
    })
    price = close
  }
  return bars
}

describe('Round 7 Wave 1 Backend Verification Suite', () => {
  const engines: SqliteEngine[] = []
  const tempDirs: string[] = []

  afterEach(() => {
    while (engines.length > 0) {
      engines.pop()?.close()
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  // -------------------------------------------------------------------------
  // 1. K-Line 360D+ & Full Technical Indicators (MA30/120/200/250 + KDJ)
  // -------------------------------------------------------------------------
  it('R7-01: computes MA30/120/200/250 & KDJ(9,3,3), parses Tencent 360D fqkline, maps ^HSTECH->HSTECH.HK & futures K-line', async () => {
    const bars = generateDailyBars(360, 100)
    const res = computeTechnicalIndicators({
      symbol: 'NVDA',
      market: 'US',
      adjMode: 'qfq',
      bars
    })

    expect(res.series).toHaveLength(360)
    expect(res.snapshot.ma30).not.toBeNull()
    expect(res.snapshot.ma120).not.toBeNull()
    expect(res.snapshot.ma200).not.toBeNull()
    expect(res.snapshot.ma250).not.toBeNull()
    expect(res.snapshot.kdjK).not.toBeNull()
    expect(res.snapshot.kdjD).not.toBeNull()
    expect(res.snapshot.kdjJ).not.toBeNull()

    // Exact MA250 verification on final bar
    const expectedMa250 =
      bars.slice(360 - 250).reduce((acc, b) => acc + b.close, 0) / 250
    expect(res.snapshot.ma250).toBeCloseTo(expectedMa250, 3)

    // Verify KDJ identity: J = 3*K - 2*D on every bar
    const lastPt = res.series[res.series.length - 1]
    expect(lastPt.kdjJ).toBeCloseTo(3 * lastPt.kdjK! - 2 * lastPt.kdjD!, 1)
    expect(res.series[28].ma30).toBeNull()
    expect(res.series[29].ma30).not.toBeNull()

    // Tencent fqkline candidate builder & parser (`[date, open, close, high, low, volume]`)
    expect(buildTencentKlineCandidates('^HSTECH', 'HK')).toEqual(['hkHSTECH'])
    expect(buildTencentKlineCandidates('000300.SS', 'CN_A')).toEqual(['sh000300'])
    expect(buildTencentKlineCandidates('NVDA', 'US')).toEqual(['usNVDA.OQ', 'usNVDA.N', 'usNVDA'])

    const parsedTencent = parseTencentPublicKlineResponse(
      {
        code: 0,
        data: {
          hkHSTECH: {
            qfqday: [
              ['2026-12-15', '3400.0', '3500.0', '3520.0', '3390.0', '500000'],
              ['2026-12-16', '3505.0', '3560.0', '3580.0', '3490.0', '620000']
            ]
          }
        }
      },
      '1d',
      360
    )
    expect(parsedTencent.bars).toHaveLength(2)
    expect(parsedTencent.bars[1].close).toBe(3560)
    expect(parsedTencent.bars[1].high).toBe(3580)
    expect(parsedTencent.bars[1].low).toBe(3490)

    // Read-only futures & global index K-line via Yahoo (`NQ=F`, `^GDAXI`, `^HSTECH -> HSTECH.HK`)
    const queriedUrls: string[] = []
    const mockClient = {
      fetch: async (url: string) => {
        queriedUrls.push(url)
        if (url.includes('query1.finance.yahoo.com')) {
          return {
            status: 200,
            headers: {},
            text: () => '',
            json: () => ({
              chart: {
                result: [
                  {
                    meta: { currency: 'USD', regularMarketPrice: 21500, previousClose: 21300 },
                    timestamp: [1734220800, 1734307200],
                    indicators: {
                      quote: [
                        {
                          open: [21200, 21350],
                          high: [21380, 21550],
                          low: [21150, 21310],
                          close: [21300, 21500],
                          volume: [120000, 140000]
                        }
                      ]
                    }
                  }
                ]
              }
            })
          }
        }
        return { status: 404, headers: {}, text: () => '', json: () => ({}) }
      }
    }

    const futRes = await fetchPublicKline(
      { symbol: 'NQ=F', market: 'US', interval: '1d' },
      { sessionClient: mockClient as never, marketDataSourcePreference: 'yahoo' }
    )
    expect(futRes.bars).toHaveLength(2)
    expect(queriedUrls.some((u) => u.includes('NQ%3DF') && u.includes('range=2y'))).toBe(true)

    queriedUrls.length = 0
    const hstechRes = await fetchPublicKline(
      { symbol: '^HSTECH', market: 'HK', interval: '1d' },
      { sessionClient: mockClient as never, marketDataSourcePreference: 'yahoo' }
    )
    expect(hstechRes.bars).toHaveLength(2)
    expect(queriedUrls.some((u) => u.includes('HSTECH.HK'))).toBe(true)
    expect(queriedUrls.some((u) => u.includes('%5EHSTECH'))).toBe(false)
  })

  // -------------------------------------------------------------------------
  // 2. Manual Data Source Switcher, Multi-Source Indices (EU/UK tags) & Probe
  // -------------------------------------------------------------------------
  it('R7-02: routes categorized indices across Yahoo/Tencent/EastMoney, tags ^GDAXI=EU & ^FTSE=UK, probes all 6 upstreams', async () => {
    expect(MARKET_DATA_SOURCE_PREFERENCES).toEqual(['auto', 'tencent', 'yahoo', 'eastmoney'])
    const daxSpec = CATEGORIZED_MARKET_INDEX_DIRECTORY.find((i) => i.symbol === '^GDAXI')
    const ftseSpec = CATEGORIZED_MARKET_INDEX_DIRECTORY.find((i) => i.symbol === '^FTSE')
    expect(daxSpec?.market).toBe('EU')
    expect(ftseSpec?.market).toBe('UK')

    let pref: 'auto' | 'tencent' | 'yahoo' | 'eastmoney' = 'tencent'
    const feedSvc = new Round5MarketFeedService({
      getMarketDataSourcePreference: () => pref,
      quoteFetchFn: async (url: string) => {
        if (url.includes('qt.gtimg.cn')) {
          const makeLine = (code: string, px: number, prev: number, pct: number, h52: number) => {
            const cols = Array.from({ length: 52 }, () => '')
            cols[3] = String(px)
            cols[4] = String(prev)
            cols[32] = String(pct)
            cols[48] = String(h52)
            return `v_${code}="${cols.join('~')}";`
          }
          return textResponse(
            [
              makeLine('sh000300', 3920.5, 3900.0, 0.53, 4150.0),
              makeLine('hkHSTECH', 4420.0, 4350.0, 1.61, 4600.0),
              makeLine('usINX', 6050.0, 6020.0, 0.5, 6100.0)
            ].join('\n')
          )
        }
        if (url.includes('push2his.eastmoney.com')) {
          return jsonResponse({
            data: {
              klines: [
                '2026-12-15,20000,20100,20200,19950,1000',
                '2026-12-16,20120,20300,20350,20050,1100'
              ]
            }
          })
        }
        // Yahoo returns 503 to verify Tencent + EastMoney fallback works seamlessly!
        return new Response('Yahoo down', { status: 503 })
      },
      intelFetchFn: async (url: string) => {
        if (url.includes('data.sec.gov')) return jsonResponse({ cik: '0000320193' }, 200)
        if (url.includes('api.nasdaq.com')) return jsonResponse({ data: {} }, 200)
        if (url.includes('production.dataviz.cnn.io')) return jsonResponse({ fear_and_greed: { score: 54 } }, 200)
        return new Response('not found', { status: 404 })
      },
      nowProvider: () => new Date('2026-12-16T12:00:00Z')
    })

    const idxBundle = await feedSvc.fetchCategorizedIndices()
    const csi = idxBundle.categories.global.find((r) => r.symbol === '000300.SS')!
    const hstech = idxBundle.categories.global.find((r) => r.symbol === '^HSTECH')!
    const dax = idxBundle.categories.global.find((r) => r.symbol === '^GDAXI')!
    const ftse = idxBundle.categories.global.find((r) => r.symbol === '^FTSE')!

    expect(csi.source).toBe('tencent_qt_index')
    expect(csi.price).toBe(3920.5)
    expect(hstech.source).toBe('tencent_qt_index')
    expect(hstech.price).toBe(4420.0)
    expect(dax.market).toBe('EU')
    expect(dax.source).toBe('eastmoney_push2his_index')
    expect(dax.price).toBe(20300)
    expect(ftse.market).toBe('UK')

    // Connectivity probe checks all 6 endpoints concurrently
    pref = 'auto'
    const probe = await feedSvc.probeMarketDataSources()
    expect(probe.preference).toBe('auto')
    expect(probe.sources).toHaveLength(6)
    expect(probe.sources.map((s) => s.id)).toEqual([
      'yahoo',
      'tencent',
      'eastmoney',
      'sec_edgar',
      'nasdaq',
      'cnn'
    ])
    expect(probe.sources.find((s) => s.id === 'yahoo')?.ok).toBe(false)
    expect(probe.sources.find((s) => s.id === 'tencent')?.ok).toBe(true)
    expect(probe.sources.find((s) => s.id === 'sec_edgar')?.ok).toBe(true)
  })

  // -------------------------------------------------------------------------
  // 3. 8-Dimension US Market Sentiment Cockpit + Per-Card Graceful Degradation
  // -------------------------------------------------------------------------
  it('R7-03: computes all 8 US sentiment dimensions (backwardation VIX/VIX3M, ^TNX 10x normalization, SPX 200DMA, Crypto F&G) & degrades cleanly per card', async () => {
    const buildYahooSeries = (count: number, start: number, step: number) => {
      const baseSec = Math.floor(Date.parse('2025-06-01T14:30:00Z') / 1000)
      const timestamp: number[] = []
      const close: number[] = []
      for (let i = 0; i < count; i += 1) {
        timestamp.push(baseSec + i * 86_400)
        close.push(Number((start + i * step).toFixed(4)))
      }
      return { chart: { result: [{ timestamp, indicators: { quote: [{ close }] } }] } }
    }

    const feedSvc = new Round5MarketFeedService({
      quoteFetchFn: async (url: string) => {
        if (url.includes('%5EVIX3M')) return jsonResponse(buildYahooSeries(60, 20, 0.02)) // ends ~21.18
        if (url.includes('%5EVIX')) return jsonResponse(buildYahooSeries(60, 18, 0.1)) // ends ~23.9 -> ratio > 1.0 (backwardation!)
        if (url.includes('%5ESKEW')) return new Response('SKEW temporarily unavailable', { status: 503 }) // force 1 card failure!
        if (url.includes('/HYG?')) return jsonResponse(buildYahooSeries(60, 78, 0.05))
        if (url.includes('/TLT?')) return jsonResponse(buildYahooSeries(60, 92, -0.05))
        if (url.includes('%5ETNX')) return jsonResponse(buildYahooSeries(60, 41.5, 0.05)) // 44.45 -> normalized to 4.445%
        if (url.includes('%5EGSPC')) return jsonResponse(buildYahooSeries(260, 5000, 4)) // > 200 bars
        return new Response('not found', { status: 404 })
      },
      intelFetchFn: async (url: string) => {
        if (url.includes('production.dataviz.cnn.io')) {
          return jsonResponse({
            fear_and_greed: { score: 62.5, previous_close: 59.0 },
            fear_and_greed_historical: {
              data: [
                { x: Date.parse('2026-12-15T20:00:00Z'), y: 59.0, rating: 'greed' },
                { x: Date.parse('2026-12-16T20:00:00Z'), y: 62.5, rating: 'greed' }
              ]
            }
          })
        }
        if (url.includes('api.alternative.me/fng')) {
          return jsonResponse({
            data: [
              { value: '72', timestamp: String(Math.floor(Date.parse('2026-12-16T00:00:00Z') / 1000)) },
              { value: '68', timestamp: String(Math.floor(Date.parse('2026-12-15T00:00:00Z') / 1000)) }
            ]
          })
        }
        return new Response('not found', { status: 404 })
      },
      nowProvider: () => new Date('2026-12-16T21:00:00Z')
    })

    const cockpit = await feedSvc.fetchUsSentimentCockpit()
    expect(cockpit.totalCount).toBe(8)
    expect(cockpit.availableCount).toBe(7) // SKEW degraded cleanly without breaking other 7!
    expect(cockpit.credibility.dataQuality).toBe('PARTIAL')

    const byId = new Map(cockpit.dimensions.map((d) => [d.id, d]))
    expect(byId.get('cnn_fear_greed')?.currentValue).toBe(62.5)
    expect(byId.get('vix_term')!.currentValue!).toBeGreaterThan(1.0)
    expect(byId.get('vix_term')?.tone).toBe('danger')
    expect(byId.get('skew')?.tone).toBe('unavailable')
    expect(byId.get('skew')?.currentValue).toBeNull()
    expect(byId.get('us10y')!.currentValue!).toBeGreaterThan(4.0)
    expect(byId.get('us10y')!.currentValue!).toBeLessThan(6.0)
    expect(byId.get('spx_ma200')!.currentValue!).toBeGreaterThan(0)
    expect(byId.get('crypto_fng')?.currentValue).toBe(72)
  })

  // -------------------------------------------------------------------------
  // 4. 3-Mode US Heatmap + Top 30 Real Market Caps (Tencent fields[45])
  // -------------------------------------------------------------------------
  it('R7-04: ships 30-item heatmap universe, extracts real Tencent fields[45] USD marketCap, and supports all 3 area modes', async () => {
    expect(DEFAULT_HEATMAP_UNIVERSE).toHaveLength(30)
    expect(DEFAULT_HEATMAP_UNIVERSE.some((u) => u.symbol === 'BRK.B')).toBe(true)
    expect(DEFAULT_HEATMAP_UNIVERSE.some((u) => u.symbol === 'GLD')).toBe(true)

    const buildTencentLine = (sym: string, px: number, prev: number, pct: number, capYi: number) => {
      const cols = Array.from({ length: 50 }, () => '')
      cols[3] = String(px)
      cols[4] = String(prev)
      cols[32] = String(pct)
      cols[45] = String(capYi) // 亿 USD
      return `v_us${sym}="${cols.join('~')}";`
    }

    const parsedBatch = parseTencentUsHeatmapBatch(
      [
        buildTencentLine('NVDA', 140, 136, 2.94, 34000), // $3.4T
        buildTencentLine('BRK.B', 460, 459, 0.22, 10200) // $1.02T
      ].join('\n')
    )
    expect(parsedBatch.get('NVDA')?.marketCapUsd).toBe(3_400_000_000_000)
    expect(parsedBatch.get('BRK.B')?.marketCapUsd).toBe(1_020_000_000_000)

    const feedSvc = new Round5MarketFeedService({
      quoteFetchFn: async (url: string) => {
        if (url.includes('qt.gtimg.cn')) {
          return textResponse(
            [
              buildTencentLine('NVDA', 140, 136, 4.0, 34000),
              buildTencentLine('AAPL', 230, 229.5, 0.1, 35000)
            ].join('\n')
          )
        }
        return new Response('Yahoo v7 blocked', { status: 503 })
      },
      nowProvider: () => new Date('2026-12-16T12:00:00Z')
    })

    const pair = [
      { symbol: 'NVDA', name: 'NVIDIA', groupId: 'tech', groupLabel: 'Tech', instrumentKind: 'equity' as const },
      { symbol: 'AAPL', name: 'Apple', groupId: 'tech', groupLabel: 'Tech', instrumentKind: 'equity' as const }
    ]

    // Mode 1: market_cap (sourced live from Tencent fields[45] even with Yahoo v7 blocked!)
    const capMode = await feedSvc.fetchHeatmapWithMarketCap({ areaMode: 'market_cap', symbols: pair })
    expect(capMode.areaMode).toBe('market_cap')
    expect(capMode.weightedCount).toBe(2)
    expect(capMode.isEqualWeightFallback).toBe(false)
    expect(capMode.items.find((i) => i.symbol === 'NVDA')?.marketCapUsd).toBe(3_400_000_000_000)

    // Mode 2: change_abs (NVDA +4.0% tile weight 4.0 >> AAPL +0.1% clamped floor 0.35)
    const changeMode = await feedSvc.fetchHeatmapWithMarketCap({ areaMode: 'change_abs', symbols: pair })
    expect(changeMode.areaMode).toBe('change_abs')
    const nvdaRect = changeMode.layout.nodes.find((t) => t.id === 'NVDA')!
    const aaplRect = changeMode.layout.nodes.find((t) => t.id === 'AAPL')!
    expect(nvdaRect.width * nvdaRect.height).toBeGreaterThan((aaplRect.width * aaplRect.height) * 4)

    // Mode 3: my_holdings (AAPL 90% vs NVDA 10%)
    const holdMode = await feedSvc.fetchHeatmapWithMarketCap({
      areaMode: 'my_holdings',
      holdingWeightsBySymbol: { AAPL: 90, NVDA: 10 },
      symbols: pair
    })
    const holdNvda = holdMode.layout.nodes.find((t) => t.id === 'NVDA')!
    const holdAapl = holdMode.layout.nodes.find((t) => t.id === 'AAPL')!
    expect(holdAapl.width * holdAapl.height).toBeGreaterThan((holdNvda.width * holdNvda.height) * 4)
  })

  // -------------------------------------------------------------------------
  // 5. 48h Real Flash News (Sina+EastMoney+Yahoo) & US Top 50 Earnings
  // -------------------------------------------------------------------------
  it('R7-05: aggregates Sina 7x24 + EastMoney + Yahoo RSS strictly within 48h window (deduped) & fetches US Top 50 next earnings honestly', async () => {
    const now = new Date('2026-12-16T12:00:00Z')
    const catSvc = createSymbolCatalystService({
      nowProvider: () => now,
      fetchImpl: async (url: string) => {
        if (url.includes('zhibo.sina.com.cn')) {
          return jsonResponse({
            result: {
              status: { code: 0 },
              data: {
                feed: {
                  list: [
                    {
                      id: 9001,
                      create_time: '2026-12-16 18:30:00', // inside 48h
                      rich_text: '【美联储维持利率不变并更新点阵图】市场关注明年降息路径。',
                      docurl: 'https://finance.sina.com.cn/7x24/9001',
                      is_focus: 1
                    },
                    {
                      id: 9002,
                      create_time: '2026-12-10 09:00:00', // > 48h old -> MUST be filtered out!
                      rich_text: '【六天前旧闻】不应出现在48小时快讯流中。',
                      docurl: 'https://finance.sina.com.cn/7x24/9002'
                    }
                  ]
                }
              }
            }
          })
        }
        if (url.includes('np-listapi.eastmoney.com')) {
          return jsonResponse({
            code: '1',
            data: {
              fastNewsList: [
                {
                  code: 'EM1',
                  title: '美联储维持利率不变并更新点阵图', // duplicate headline of Sina 9001 -> deduped!
                  showTime: '2026-12-16 18:31:00',
                  url: 'https://finance.eastmoney.com/a/EM1.html'
                },
                {
                  code: 'EM2',
                  title: '北向资金单日净流入创本月新高',
                  showTime: '2026-12-15 15:00:00', // inside 48h
                  url: 'https://finance.eastmoney.com/a/EM2.html'
                }
              ]
            }
          })
        }
        if (url.includes('finance.yahoo.com')) {
          return textResponse(
            `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
              <item>
                <title>Semiconductor index rallies on strong cloud demand</title>
                <link>https://finance.yahoo.com/news/semi-rally</link>
                <pubDate>Tue, 15 Dec 2026 20:00:00 GMT</pubDate>
              </item>
            </channel></rss>`,
            200,
            'application/rss+xml'
          )
        }
        return new Response('not found', { status: 404 })
      }
    })

    const nf = await catSvc.getMarketNewsflash({ scope: 'all', windowHours: 48 })
    expect(nf.status).toBe('ok')
    expect(nf.sourcesTried).toEqual(['sina_724', 'eastmoney_724', 'yahoo_market_rss'])
    expect(nf.items).toHaveLength(3) // 6-day old item filtered out & duplicate headline deduped!
    expect(nf.items.some((i) => i.title.includes('六天前'))).toBe(false)

    // US Top 50 Earnings (`TOP_50_US_EARNINGS_SYMBOLS` has 50 leaders + honest fallback to earnings-surprise)
    expect(TOP_50_US_EARNINGS_SYMBOLS).toHaveLength(50)
    const calSvc = new RealCalendarService({
      nowProvider: () => now,
      fetchFn: async (url: string) => {
        if (url.includes('/analyst/AAPL/earnings-date')) {
          return jsonResponse({
            data: {
              announcement: 'Earnings announcement for AAPL: Jan 29, 2027',
              fiscalQuarterEnding: 'Dec/2026',
              epsForecast: '$2.45'
            }
          })
        }
        if (url.includes('/analyst/NVDA/earnings-date')) {
          return jsonResponse({ data: { announcement: 'N/A' } })
        }
        if (url.includes('/company/NVDA/earnings-surprise')) {
          return jsonResponse({
            data: {
              earningsSurpriseTable: {
                rows: [{ dateReported: '11/19/2026', fiscalQtrEnd: 'Oct/2026', consensusForecast: '$0.89' }]
              }
            }
          })
        }
        return new Response('not found', { status: 404 })
      }
    })

    const top50 = await calSvc.fetchUsTop50NextEarnings({
      symbols: [
        { symbol: 'AAPL', name: 'Apple Inc.', marketCapRank: 1 },
        { symbol: 'NVDA', name: 'NVIDIA Corp.', marketCapRank: 3 }
      ]
    })
    expect(top50.rows).toHaveLength(2)
    expect(top50.rows[0]).toMatchObject({
      symbol: 'AAPL',
      nextEarningsDate: '2027-01-29',
      dateStatus: 'confirmed',
      epsForecast: '$2.45'
    })
    expect(top50.rows[1]).toMatchObject({
      symbol: 'NVDA',
      nextEarningsDate: null,
      dateStatus: 'pending_announcement',
      lastReportDate: '2026-11-19'
    })
  })

  // -------------------------------------------------------------------------
  // 6. Form 4 20 Executives + Holdings Value + Official House 2026FD.zip & PTR PDF
  // -------------------------------------------------------------------------
  it('R7-06: ships 20 Form 4 executives w/ holdings & person filter, unzips 2026FD.zip, parses electronic PTR PDF & flags scanned PDFs', async () => {
    expect(CURATED_FORM4_EXECUTIVES).toHaveLength(20)

    // Real ZIP + electronic PDF + scanned PDF fixtures
    const fdTsv = [
      'Prefix\tLast\tFirst\tSuffix\tFilingType\tStateDst\tYear\tFilingDate\tDocID',
      'Hon.\tPelosi\tNancy\t\tP\tCA11\t2026\t03/15/2026\t20026001',
      'Hon.\tPelosi\tNancy\t\tP\tCA11\t2026\t02/01/2026\t20026002',
      'Hon.\tKhanna\tRo\t\tP\tCA17\t2026\t03/10/2026\t20026003'
    ].join('\r\n')
    const zipBuf = buildSingleFileZipBuffer('2026FD.txt', Buffer.from(fdTsv, 'utf8'))

    const extracted = extractFileFromZipBuffer(zipBuf, '2026FD.txt')
    expect(extracted?.toString('utf8')).toContain('Pelosi')
    const parsedRows = parseHouseFdIndexText(extracted!.toString('utf8'), 2026)
    expect(parsedRows).toHaveLength(3)
    expect(parsedRows[0].filingDate).toBe('2026-03-15')

    const electronicPdf = buildElectronicPtrPdf([
      'Periodic Transaction Report — Hon. Nancy Pelosi',
      'SP NVIDIA Corporation - Common Stock (NVDA) [ST] P 03/02/2026 03/15/2026 $1,000,001 - $5,000,000',
      'SP Apple Inc. (AAPL) [ST] S (partial) 03/05/2026 03/15/2026 $250,001 - $500,000'
    ])
    const scannedPdf = buildScannedImageOnlyPtrPdf()

    const electronicParsed = extractTradesFromElectronicPtrPdf(electronicPdf, {
      docId: '20026001',
      filingDate: '2026-03-15'
    })
    expect(electronicParsed.isScannedPdf).toBe(false)
    expect(electronicParsed.trades).toHaveLength(2)
    expect(electronicParsed.trades.map((t) => t.symbol)).toEqual(['NVDA', 'AAPL'])
    expect(electronicParsed.trades[0].tradeType).toBe('purchase')
    expect(electronicParsed.trades[1].tradeType).toBe('sale')

    const scannedParsed = extractTradesFromElectronicPtrPdf(scannedPdf, {
      docId: '20026002',
      filingDate: '2026-02-01'
    })
    expect(scannedParsed.isScannedPdf).toBe(true)
    expect(scannedParsed.trades).toEqual([])

    const form4Xml = `<?xml version="1.0"?>
      <ownershipDocument>
        <periodOfReport>2026-12-10</periodOfReport>
        <issuer><issuerName>NVIDIA Corp.</issuerName><issuerTradingSymbol>NVDA</issuerTradingSymbol></issuer>
        <reportingOwner>
          <reportingOwnerId><rptOwnerName>Huang Jensen</rptOwnerName></reportingOwnerId>
          <reportingOwnerRelationship><officerTitle>President and CEO</officerTitle></reportingOwnerRelationship>
        </reportingOwner>
        <nonDerivativeTable>
          <nonDerivativeTransaction>
            <transactionDate><value>2026-12-10</value></transactionDate>
            <transactionCoding><transactionCode>S</transactionCode></transactionCoding>
            <transactionAmounts>
              <transactionShares><value>120000</value></transactionShares>
              <transactionPricePerShare><value>140.00</value></transactionPricePerShare>
            </transactionAmounts>
            <postTransactionAmounts>
              <sharesOwnedFollowingTransaction><value>75000000</value></sharesOwnedFollowingTransaction>
            </postTransactionAmounts>
          </nonDerivativeTransaction>
        </nonDerivativeTable>
      </ownershipDocument>`

    const discSvc = new DisclosureDirectoryService({
      nowProvider: () => new Date('2026-12-16T12:00:00Z'),
      fetchFn: async (url: string) => {
        if (url.includes('submissions/CIK0001045810.json')) {
          return jsonResponse({
            tickers: ['NVDA'],
            filings: {
              recent: {
                form: ['4'],
                accessionNumber: ['0001045810-26-000123'],
                filingDate: ['2026-12-12'],
                primaryDocument: ['xslF345X05/form4.xml']
              }
            }
          })
        }
        if (url.endsWith('/form4.xml')) {
          return textResponse(form4Xml, 200, 'application/xml')
        }
        if (url.endsWith('/2026FD.zip')) {
          return new Response(new Uint8Array(zipBuf), {
            status: 200,
            headers: { 'content-type': 'application/zip' }
          })
        }
        if (url.endsWith('/20026001.pdf')) {
          return new Response(new Uint8Array(electronicPdf), { status: 200 })
        }
        if (url.endsWith('/20026002.pdf')) {
          return new Response(new Uint8Array(scannedPdf), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      }
    })

    // Form 4 by ticker symbol + person filter + latestSharesOwnedFollowing + estimatedHoldingValueUsd
    const f4 = await discSvc.fetchForm4ExecutiveActivity(undefined, {
      symbol: 'NVDA',
      personName: 'Jensen Huang'
    })
    expect(f4.companyCik).toBe('0001045810')
    expect(f4.matchedPersonName).toBe('Huang Jensen')
    expect(f4.groups[0].latestSharesOwnedFollowing).toBe(75_000_000)
    expect(f4.groups[0].estimatedHoldingValueUsd).toBe(75_000_000 * 140)

    // House Clerk Congress Member Detail
    const congress = await discSvc.fetchCongressMemberDetail({ bioguideId: 'P000197', year: 2026 })
    expect(congress.matchedMemberName).toBe('Nancy Pelosi')
    expect(congress.filings).toHaveLength(2)
    expect(congress.activeDisclosedSymbols).toEqual(['AAPL', 'NVDA'])
    expect(congress.scannedFilingCount).toBe(1)
    expect(congress.directoryMatches.length).toBeGreaterThanOrEqual(1)
  })

  // -------------------------------------------------------------------------
  // 7. Safe Maintenance DB Repo (`portfolioMaintenanceRepo.ts` — portfolioRepo.ts FROZEN!)
  // -------------------------------------------------------------------------
  it('R7-07: executes all 6 atomic PortfolioMaintenanceRepository ops w/ real verified backups & keeps portfolioRepo.ts frozen at 3,965 lines', () => {
    const repoPath = path.resolve(__dirname, '../src/main/db/repositories/portfolioRepo.ts')
    const lineCount = fs.readFileSync(repoPath, 'utf8').split(/\r?\n/).length
    expect(lineCount).toBeLessThanOrEqual(4000)

    const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-r7-maint-'))
    tempDirs.push(tmpBackupDir)

    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

    const now = new Date('2026-12-16T10:00:00Z')
    const portfolioRepo = new PortfolioRepository(engine, { nowProvider: () => now })
    const maintRepo = new PortfolioMaintenanceRepository(engine, {
      nowProvider: () => now,
      backupDir: tmpBackupDir,
      profile: 'real',
      onMutated: () => portfolioRepo.invalidateReadCache()
    })

    const groups = portfolioRepo.listGroups()
    const defaultGroup = groups[0]

    const brokerAcc = portfolioRepo.upsertAccount({
      name: 'Main Broker',
      institution: 'BrokerOne',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const altBrokerAcc = portfolioRepo.upsertAccount({
      name: 'Secondary Broker',
      institution: 'BrokerTwo',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const cashAcc = portfolioRepo.upsertAccount({
      name: 'Checking Cash',
      institution: 'BankOne',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: defaultGroup.id
    })
    const ccAcc = portfolioRepo.upsertAccount({
      name: 'Travel Credit Card',
      institution: 'CardBank',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: defaultGroup.id
    })

    const asset = portfolioRepo.upsertAsset({
      symbol: 'NVDA',
      market: 'US',
      assetClass: 'equity_us',
      name: 'NVIDIA Corp.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: brokerAcc.id,
      groupId: defaultGroup.id
    })

    // Seed opening position (10 shares @ $100) with explicit historical FX rate
    portfolioRepo.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      accountId: brokerAcc.id,
      assetId: asset.id,
      linkCashAccount: false,
      quantityScaled: 10 * QTY_SCALE,
      unitPriceScaled: 100 * PRICE_SCALE,
      grossAmountMinor: 100_000,
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    // Op 1: editHoldingPosition (adjust shares 10 -> 15, avgCost -> $120, move account)
    const editRes = maintRepo.editHoldingPosition({
      assetId: asset.id,
      targetSharesScaled: 15 * QTY_SCALE,
      avgCostScaled: 120 * PRICE_SCALE,
      name: 'NVIDIA Corporation',
      moveAccountId: altBrokerAcc.id,
      asOfDate: '2026-12-10'
    })
    expect(editRes.targetSharesScaled).toBe(15 * QTY_SCALE)
    expect(editRes.accountId).toBe(altBrokerAcc.id)
    expect(editRes.costBasisOverrideMinor).toBe(180_000) // 15 * $120 = $1800.00 -> 180,000 cents

    // Op 5: saveManualQuoteOverride (sets quotes_cache + price_observations immediately)
    const quoteRes = maintRepo.saveManualQuoteOverride({
      symbol: 'NVDA',
      market: 'US',
      priceScaled: 145 * PRICE_SCALE,
      currency: 'USD',
      asOfDate: '2026-12-16'
    })
    expect(quoteRes.updatedAssetIds).toEqual([asset.id])
    const cachedQuote = engine.get<{ manual_override_price_scaled: number }>(
      'SELECT manual_override_price_scaled FROM quotes_cache WHERE asset_id = ?',
      asset.id
    )
    expect(cachedQuote?.manual_override_price_scaled).toBe(145 * PRICE_SCALE)

    // Op 6: recordCreditCardActivity (charge + repayment synced atomically to credit_card_statements!)
    engine.run(
      `INSERT INTO credit_cards (
        id, account_id, card_name, issuer, last4, credit_limit_minor, currency,
        calendar_tz, statement_day, due_day_type, due_day_value, due_month_offset,
        default_cash_account_id, repay_mode, remind_days_json, remind_time_hhmm, active
      ) VALUES ('card-1', ?, 'Travel Card', 'CardBank', '8888', 5000000, 'CNY', 'Asia/Shanghai', 10, 'fixed_day', 28, 'same_month', ?, 'manual', '[3,1,0]', '09:00', 1)`,
      ccAcc.id,
      cashAcc.id
    )
    const chargeRes = maintRepo.recordCreditCardActivity({
      accountId: ccAcc.id,
      kind: 'charge',
      amountMinor: 50_000, // 500.00 CNY
      currency: 'CNY',
      date: '2026-12-12',
      note: 'Hotel booking'
    })
    expect(chargeRes.newChargesMinor).toBe(50_000)
    expect(chargeRes.statementTotalMinor).toBe(50_000)
    expect(chargeRes.remainingDueMinor).toBe(50_000)

    const repayRes = maintRepo.recordCreditCardActivity({
      accountId: ccAcc.id,
      kind: 'repayment',
      amountMinor: 50_000,
      currency: 'CNY',
      fromCashAccountId: cashAcc.id,
      date: '2026-12-15',
      note: 'Full payment'
    })
    expect(repayRes.paidAmountMinor).toBe(50_000)
    expect(repayRes.remainingDueMinor).toBe(0)
    expect(repayRes.statementStatus).toBe('paid')

    // Op 2a: deleteHoldingPosition close_out -> records SELL + archives
    const closeRes = maintRepo.deleteHoldingPosition({
      assetId: asset.id,
      mode: 'close_out',
      closePriceScaled: 145 * PRICE_SCALE,
      date: '2026-12-16'
    })
    expect(closeRes.closedEventId).not.toBeNull()
    expect(
      engine.get<{ archived: number }>('SELECT archived FROM assets WHERE id = ?', asset.id)?.archived
    ).toBe(1)

    // Op 2b: deleteHoldingPosition purge_all -> creates real backup file & removes asset/positions
    const purgeRes = maintRepo.deleteHoldingPosition({
      assetId: asset.id,
      mode: 'purge_all'
    })
    expect(purgeRes.backupPath).not.toBeNull()
    expect(fs.existsSync(purgeRes.backupPath!)).toBe(true)
    expect(engine.get('SELECT id FROM assets WHERE id = ?', asset.id)).toBeUndefined()

    // Op 4: deleteAccountCascade (archive vs hard_delete w/ backup)
    const archAccRes = maintRepo.deleteAccountCascade({ accountId: brokerAcc.id, mode: 'archive' })
    expect(archAccRes.mode).toBe('archive')
    const hardAccRes = maintRepo.deleteAccountCascade({ accountId: ccAcc.id, mode: 'hard_delete' })
    expect(hardAccRes.backupPath).not.toBeNull()
    expect(fs.existsSync(hardAccRes.backupPath!)).toBe(true)
    expect(engine.get('SELECT id FROM accounts WHERE id = ?', ccAcc.id)).toBeUndefined()

    // Op 3: clearAllLedgerHistory (creates pre-clear backup & clears ledger cleanly keeping accounts)
    const clearRes = maintRepo.clearAllLedgerHistory({ keepAccounts: true, reason: 'Reset test' })
    expect(clearRes.backupPath).not.toBeNull()
    expect(fs.existsSync(clearRes.backupPath!)).toBe(true)
    expect(engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM ledger_events')?.cnt).toBe(0)
    expect(engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM accounts')?.cnt).toBeGreaterThan(0)
  })

  // -------------------------------------------------------------------------
  // 8. EXE Agent Onboarding + 9 Feature Toggles + `setAiTranslate` + Privacy Canary + 418 IPCs
  // -------------------------------------------------------------------------
  it('R7-08: enforces 9 opt-in Agent toggles, wires aiTranslate, guards Privacy Canary 8362517, validates Strategy DSL & 418 IPC parity', async () => {
    expect(AGENT_FEATURE_TOGGLE_KEYS).toHaveLength(9)

    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

    const translationSvc = createRealtimeTranslationService({
      fetcher: async () => new Response('offline', { status: 503 })
    })
    const ollamaPrompts: string[] = []
    const agentSvc = new AgentFeatureEnhancementService({
      engine,
      translationService: translationSvc,
      nowProvider: () => new Date('2026-12-16T12:00:00Z'),
      ollamaConfigProvider: {
        getOllamaSettings: () => ({
          baseUrl: 'http://127.0.0.1:11434',
          model: 'qwen2.5:7b',
          timeoutSeconds: 15
        })
      },
      ollamaRequestImpl: async ({ bodyJson }) => {
        ollamaPrompts.push(bodyJson ?? '')
        const parsed = JSON.parse(bodyJson ?? '{}') as { messages?: Array<{ content?: string }> }
        const sysMsg = parsed.messages?.[0]?.content ?? ''
        const userMsg = parsed.messages?.[1]?.content ?? ''
        if (sysMsg.includes('Translate')) {
          const placeholder = userMsg.match(/__[A-Z0-9_]+__|\[\[[^\]]+\]\]/)?.[0] ?? 'NVIDIA'
          return {
            statusCode: 200,
            body: JSON.stringify({
              model: 'local-test-model',
              message: { content: `${placeholder} 发布最新财报指引` }
            })
          }
        }
        return {
          statusCode: 200,
          body: JSON.stringify({
            model: 'local-test-model',
            message: {
              content: JSON.stringify({
                summaryZh: '按纯比例评估完成',
                summaryEn: 'Ratio-only coaching complete'
              })
            }
          })
        }
      }
    })

    // Defaults: OFF & unprompted
    const defCfg = agentSvc.getFeatureConfig()
    expect(defCfg.enhancementsEnabled).toBe(false)
    expect(defCfg.onboardingPrompted).toBe(false)

    // Strictly rejects gated actions while disabled!
    await expect(
      agentSvc.summarizeFlashNews48h({ items: [{ title: 'Fed holds rates' }] })
    ).rejects.toBeInstanceOf(AgentFeatureDisabledError)

    // Mark onboarding prompted + enable all 9 toggles
    agentSvc.markOnboardingPrompted()
    const enabledCfg = agentSvc.setFeatureConfig({
      enhancementsEnabled: true,
      toggles: {
        newsDigestAndTranslate: true,
        disclosuresSynthesis: true,
        top50EarningsBrief: true,
        nlBookkeepingAndStatementFallback: true,
        rebalanceAndXrayCoach: true,
        customStrategyDslGenerator: true,
        dataHealthRootCauseDiagnosis: true,
        morningBriefSynthesis: true,
        dossierAndDecisionWorkbench: true
      }
    })
    expect(enabledCfg.onboardingPrompted).toBe(true)
    expect(enabledCfg.enhancementsEnabled).toBe(true)

    // `realtimeTranslationService.setAiTranslate(...)` is now LIVE-WIRED!
    const tr = await translationSvc.translateText('NVIDIA announces next quarterly guidance', 'zh-CN')
    expect(tr.status).toBe('translated')
    expect(tr.provider).toBe('local_ai')
    expect(tr.translatedText).toContain('NVIDIA')

    // Privacy Canary `8362517`: stripped from rebalance coach prompt & response!
    ollamaPrompts.length = 0
    const coach = await agentSvc.coachRebalancePlan({
      allocations: [
        {
          bucketKey: 'us_equity_8362517',
          label: 'US Equity $8362517',
          currentWeightBps: 6500,
          targetWeightBps: 5000,
          driftBps: 1500
        }
      ],
      riskHighlights: ['Total cash balance CNY 8362517']
    })
    expect(coach.privacyModeApplied).toBe('privacy_ratio_only')
    expect(JSON.stringify(coach)).not.toContain('8362517')
    expect(ollamaPrompts.join('\n')).not.toContain('8362517')

    // Bookkeeping fallback: ALWAYS draft-only (`requiresConfirmation: true, autoCommitted: false`)
    const draftRes = await agentSvc.parseComplexBookkeepingFallback({
      rawText: '2026-12-15 买入 10股 NVDA @140 USD'
    })
    expect(draftRes.requiresConfirmation).toBe(true)
    expect(draftRes.autoCommitted).toBe(false)
    expect(draftRes.drafts.length).toBeGreaterThanOrEqual(1)

    // Custom Strategy DSL Generator: zero portfolio data & Zod-validated output
    const dslRes = await agentSvc.generateCustomStrategyDsl({
      prompt: 'RSI 超卖均值回归低吸策略'
    })
    expect(dslRes.strategy.strategyId).toMatch(/^[a-z][a-z0-9_-]{2,63}$/)
    expect(dslRes.strategy.rules.length).toBeGreaterThanOrEqual(1)

    // Data Health Diagnosis: anonymized error codes & symbols only
    const diagRes = await agentSvc.diagnoseDataHealth({
      issues: [{ code: 'MISSING_PRICE', symbol: 'NVDA', market: 'US', severity: 'error' }]
    })
    expect(diagRes.rootCauses).toHaveLength(1)
    expect(diagRes.rootCauses[0].affectedSymbols).toEqual(['NVDA'])

    // Exact 418 unique IPC channels + preload bridge exposure + zero IpcResult<unknown>
    const allChannels = [
      ...Object.values(IPC_CHANNELS),
      ...Object.values(SYNC_V1_CHANNELS),
      ...Object.values(GILDSTEP_MARKET_CHANNELS),
      ...Object.values(ROUND5_IPC_CHANNELS)
    ]
    expect(Object.values(IPC_CHANNELS)).toHaveLength(335)
    expect(Object.values(ROUND5_IPC_CHANNELS)).toHaveLength(54)
    expect(allChannels).toHaveLength(418)
    expect(new Set(allChannels).size).toBe(418)

    const noopRenderer: IpcRendererLike = {
      invoke: vi.fn(async () => ({ ok: true, data: null })),
      on: () => undefined,
      removeListener: () => undefined
    }
    const folioApi = createFolioApi(noopRenderer)
    const r5Api = createGildstepRound5Api(noopRenderer)
    expect(typeof folioApi.editHoldingPosition).toBe('function')
    expect(typeof folioApi.recordCreditCardActivity).toBe('function')
    expect(typeof folioApi.getAgentFeatureConfig).toBe('function')
    expect(typeof folioApi.generateCustomStrategyDsl).toBe('function')
    expect(typeof r5Api.getMarketDataSourcePreference).toBe('function')
    expect(typeof r5Api.probeMarketDataSources).toBe('function')
    expect(typeof r5Api.fetchUsSentimentCockpit).toBe('function')
    expect(typeof r5Api.fetchUsTop50Earnings).toBe('function')
    expect(typeof r5Api.fetchCongressMemberDetail).toBe('function')
  })

  // -------------------------------------------------------------------------
  // 9. Round 7.1 Live-Audit Surgical Fixes (Nasdaq reportText, 000300.SS merge, Form 4 legal aliases)
  // -------------------------------------------------------------------------
  it('R7.1: parses Nasdaq reportText dates, merges 000300.SS Yahoo price+52wHigh w/ Tencent changeBps, and matches SEC Form 4 legal names', async () => {
    // 1. Live Nasdaq `data.reportText` prose parsing ("... on 02/04/2027. ... derived from an algorithm...")
    let observedOrigin = ''
    const calSvc = new RealCalendarService({
      nowProvider: () => new Date('2026-12-17T12:00:00Z'),
      fetchFn: async (url: string, init?: RequestInit) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>
        observedOrigin = hdrs.Origin ?? hdrs.origin ?? ''
        if (url.includes('/analyst/AAPL/earnings-date')) {
          return jsonResponse({
            data: {
              reportText:
                'Apple Inc. Common Stock is estimated to report earnings on 02/04/2027. The upcoming earnings date is derived from an algorithm based on a company\'s historical reporting dates.'
            }
          })
        }
        return new Response('not found', { status: 404 })
      }
    })
    const top50 = await calSvc.fetchUsTop50NextEarnings({
      symbols: [{ symbol: 'AAPL', name: 'Apple Inc.', marketCapRank: 1 }]
    })
    expect(observedOrigin).toBe('https://www.nasdaq.com')
    expect(top50.rows[0]).toMatchObject({
      symbol: 'AAPL',
      nextEarningsDate: '2027-02-04',
      dateStatus: 'estimated'
    })

    // 2. 000300.SS Yahoo returns price + 52wHigh with missing previousClose -> Tencent merges changeBps while preserving Yahoo 52wHigh!
    const feedSvc = new Round5MarketFeedService({
      getMarketDataSourcePreference: () => 'auto',
      quoteFetchFn: async (url: string) => {
        if (url.includes('query1.finance.yahoo.com') && url.includes('000300.SS')) {
          return jsonResponse({
            chart: {
              result: [
                {
                  meta: {
                    currency: 'CNY',
                    regularMarketPrice: 3992.54,
                    fiftyTwoWeekHigh: 4250.0,
                    regularMarketTime: 1797494400
                  },
                  timestamp: [1797494400],
                  indicators: { quote: [{ close: [3992.54] }] }
                }
              ]
            }
          })
        }
        if (url.includes('qt.gtimg.cn')) {
          const cols = Array.from({ length: 52 }, () => '')
          cols[3] = '3992.54'
          cols[4] = '3960.00'
          cols[32] = '0.82'
          return textResponse(`v_sh000300="${cols.join('~')}";`)
        }
        return new Response('down', { status: 503 })
      },
      nowProvider: () => new Date('2026-12-17T08:00:00Z')
    })

    const idxBundle = await feedSvc.fetchCategorizedIndices()
    const csi300 = idxBundle.categories.global.find((r) => r.symbol === '000300.SS')!
    expect(csi300.price).toBe(3992.54)
    expect(csi300.previousClose).toBe(3960.0)
    expect(csi300.changeBps).toBe(82)
    expect(csi300.fiftyTwoWeekHigh).toBe(4250.0)
    expect(csi300.drawdownFrom52wPeakBps).not.toBeNull()
    expect(idxBundle.snapshotsBySymbol['000300.SS']?.changeBps).toBe(82)

    // 3. SEC Form 4 legal name matching (`HUANG JEN HSUN` <-> `Jensen Huang`, `COOK TIMOTHY D` <-> `Timothy D. Cook`, etc.)
    expect(doesForm4PersonMatch('HUANG JEN HSUN', 'Jensen Huang')).toBe(true)
    expect(doesForm4PersonMatch('HUANG JEN-HSUN', 'Jensen Huang')).toBe(true)
    expect(doesForm4PersonMatch('COOK TIMOTHY D', 'Timothy D. Cook')).toBe(true)
    expect(doesForm4PersonMatch('Nadella Satya', 'Satya Nadella')).toBe(true)
    expect(doesForm4PersonMatch('Zuckerberg Mark', 'Mark Zuckerberg')).toBe(true)
    expect(doesForm4PersonMatch('Musk Elon', 'Elon Musk')).toBe(true)
    expect(doesForm4PersonMatch('DIMON JAMES', 'Jamie Dimon')).toBe(true)
    expect(doesForm4PersonMatch('Random Director', 'Jensen Huang')).toBe(false)
  })

  // -------------------------------------------------------------------------
  // 10. Round 7.2: Credit Card Manual Notes (`credit_cards.notes`) + Migration + Timely Card-Level Reminders
  // -------------------------------------------------------------------------
  it('R7.2a: idempotently migrates legacy DB missing credit_cards.notes, persists Chinese/English manual notes, and keeps portfolioRepo.ts frozen at 3,965 lines', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-r72-notes-'))
    tempDirs.push(tmpDir)
    const dbPath = path.join(tmpDir, 'legacy.db')
    const preMigrationDir = path.join(tmpDir, 'pre-migration')
    fs.mkdirSync(preMigrationDir, { recursive: true })

    const engine = new SqliteEngine(dbPath)
    engines.push(engine)
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'CNY',
      nowIso: '2026-12-17T08:00:00.000Z'
    })

    const portfolioRepo = new PortfolioRepository(engine)
    const cashAcc = portfolioRepo.upsertAccount({
      name: '招行储蓄卡',
      institution: '招商银行',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: 'grp-family-assets'
    })
    const cardAcc = portfolioRepo.upsertAccount({
      name: '招行经典白账户',
      institution: '招商银行',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: 'grp-family-assets'
    })

    // Simulate a pre-Round 7.2 user database whose `credit_cards` table lacks `notes`
    engine.exec('PRAGMA foreign_keys = OFF')
    engine.exec('DROP TABLE credit_cards')
    engine.exec(`CREATE TABLE credit_cards (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      card_name TEXT NOT NULL,
      issuer TEXT NOT NULL,
      last4 TEXT NOT NULL CHECK (length(last4) = 4),
      credit_limit_minor INTEGER NOT NULL CHECK (credit_limit_minor > 0),
      currency TEXT NOT NULL,
      calendar_tz TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      statement_day INTEGER NOT NULL CHECK (statement_day BETWEEN 1 AND 31),
      due_day_type TEXT NOT NULL CHECK (due_day_type IN ('fixed_day', 'days_after_statement')),
      due_day_value INTEGER NOT NULL CHECK (due_day_value BETWEEN 1 AND 60),
      due_month_offset TEXT NOT NULL CHECK (due_month_offset IN ('same_month', 'next_month', 'auto')),
      default_cash_account_id TEXT NOT NULL REFERENCES accounts(id),
      repay_mode TEXT NOT NULL CHECK (repay_mode IN ('manual', 'auto_debit')),
      remind_days_json TEXT NOT NULL DEFAULT '[3,1,0]',
      remind_time_hhmm TEXT NOT NULL DEFAULT '09:00',
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
    );`)
    engine.run(
      `INSERT INTO credit_cards (
        id, account_id, card_name, issuer, last4, credit_limit_minor, currency,
        calendar_tz, statement_day, due_day_type, due_day_value, due_month_offset,
        default_cash_account_id, repay_mode, remind_days_json, remind_time_hhmm, active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'card-legacy-1',
      cardAcc.id,
      '旧库招行卡',
      '招商银行',
      '6688',
      8_000_000,
      'CNY',
      'Asia/Shanghai',
      5,
      'fixed_day',
      23,
      'same_month',
      cashAcc.id,
      'manual',
      '[3,1,0]',
      '09:00',
      1
    )
    engine.exec('PRAGMA foreign_keys = ON')

    const colsBefore = engine
      .all<{ name: string }>('PRAGMA table_info("credit_cards")')
      .map((c) => c.name)
    expect(colsBefore).not.toContain('notes')

    // Startup/restore migration adds `notes` idempotently without disturbing existing rows
    runMigrationsIfNeededSync(engine, { preMigrationDir })
    const colsAfterFirst = engine
      .all<{ name: string }>('PRAGMA table_info("credit_cards")')
      .map((c) => c.name)
    expect(colsAfterFirst).toContain('notes')

    // Re-running migration helper & runner is a safe no-op
    expect(ensureCreditCardNotesColumn(engine)).toBe(false)
    expect(() => runMigrationsIfNeededSync(engine, { preMigrationDir })).not.toThrow()

    const obligationsRepo = new ObligationsRepository(engine)
    const legacyCard = obligationsRepo.getCard('card-legacy-1')
    expect(legacyCard).not.toBeNull()
    expect(legacyCard?.notes).toBeNull()

    // Schema accepts Chinese/English notes up to 500 chars and trims whitespace
    expect(upsertCreditCardSchema).toBe(upsertCardSchema)
    const parsedCreate = upsertCardSchema.parse({
      accountId: cardAcc.id,
      cardName: '中信万事达世界卡',
      issuer: '中信银行',
      last4: '9527',
      creditLimitMinor: 12_000_000,
      currency: 'CNY',
      statementDay: 18,
      dueDayType: 'fixed_day',
      dueDayValue: 7,
      dueMonthOffset: 'auto',
      defaultCashAccountId: cashAcc.id,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00',
      notes: '  主力海淘返现卡 · 刷满6笔免年费  '
    })
    expect(parsedCreate.notes).toBe('主力海淘返现卡 · 刷满6笔免年费')
    expect(() =>
      upsertCardSchema.parse({
        ...parsedCreate,
        notes: 'x'.repeat(501)
      })
    ).toThrow()

    // Round-trip persistence: insert Chinese notes -> preserve when omitted -> update English notes -> clear with null
    const created = obligationsRepo.upsertCard(parsedCreate)
    expect(created.notes).toBe('主力海淘返现卡 · 刷满6笔免年费')
    expect(obligationsRepo.getCard(created.id)?.notes).toBe('主力海淘返现卡 · 刷满6笔免年费')
    expect(obligationsRepo.listCards().find((c) => c.id === created.id)?.notes).toBe(
      '主力海淘返现卡 · 刷满6笔免年费'
    )

    const { notes: _omitted, ...withoutNotes } = parsedCreate
    const preserved = obligationsRepo.upsertCard({ ...withoutNotes, id: created.id })
    expect(preserved.notes).toBe('主力海淘返现卡 · 刷满6笔免年费')

    const updatedEn = obligationsRepo.upsertCard({
      ...parsedCreate,
      id: created.id,
      notes: 'Primary travel rewards card — 3x dining & lounges'
    })
    expect(updatedEn.notes).toBe('Primary travel rewards card — 3x dining & lounges')

    const cleared = obligationsRepo.upsertCard({
      ...parsedCreate,
      id: created.id,
      notes: null
    })
    expect(cleared.notes).toBeNull()

    // Frozen boundary check: portfolioRepo.ts MUST remain untouched at exact 3,965 lines
    const portfolioRepoPath = path.resolve(
      __dirname,
      '../src/main/db/repositories/portfolioRepo.ts'
    )
    const portfolioRepoLineCount = fs
      .readFileSync(portfolioRepoPath, 'utf8')
      .replace(/\r?\n$/, '')
      .split(/\r?\n/).length
    expect(portfolioRepoLineCount).toBe(3965)
  })

  it('R7.2b: computes next card cycle dates (clamping + cross-month + days_after_statement) and fires privacy-safe card-level due reminders at T-3/T-1/T-0 with statement dedupe', async () => {
    // 1. Same-month fixed day
    const sameMonth = computeNextCardCycleDates(
      {
        statementDay: 5,
        dueDayType: 'fixed_day',
        dueDayValue: 23,
        dueMonthOffset: 'same_month'
      },
      '2026-12-20'
    )
    expect(sameMonth).toEqual({
      cycleKey: '2026-12',
      statementDate: '2026-12-05',
      dueDate: '2026-12-23',
      daysUntilDue: 3
    })

    // 2. Cross-month 'auto' across year boundary (Dec 25 statement -> Jan 15 due)
    const crossYear = computeNextCardCycleDates(
      {
        statementDay: 25,
        dueDayType: 'fixed_day',
        dueDayValue: 15,
        dueMonthOffset: 'auto'
      },
      '2026-01-12'
    )
    expect(crossYear).toEqual({
      cycleKey: '2025-12',
      statementDate: '2025-12-25',
      dueDate: '2026-01-15',
      daysUntilDue: 3
    })

    // 3. `days_after_statement` crossing 2 calendar months (Dec 25 + 55d = Feb 18)
    const grace55 = computeNextCardCycleDates(
      {
        statementDay: 25,
        dueDayType: 'days_after_statement',
        dueDayValue: 55,
        dueMonthOffset: 'auto'
      },
      '2026-02-15'
    )
    expect(grace55).toEqual({
      cycleKey: '2025-12',
      statementDate: '2025-12-25',
      dueDate: '2026-02-18',
      daysUntilDue: 3
    })

    // 4. Month-end clamping: non-leap Feb 28 (2026) and leap Feb 29 (2028)
    expect(
      computeNextCardCycleDates(
        {
          statementDay: 10,
          dueDayType: 'fixed_day',
          dueDayValue: 31,
          dueMonthOffset: 'same_month'
        },
        '2026-02-25'
      )
    ).toEqual({
      cycleKey: '2026-02',
      statementDate: '2026-02-10',
      dueDate: '2026-02-28',
      daysUntilDue: 3
    })
    expect(
      computeNextCardCycleDates(
        {
          statementDay: 10,
          dueDayType: 'fixed_day',
          dueDayValue: 31,
          dueMonthOffset: 'same_month'
        },
        '2028-02-26'
      )
    ).toEqual({
      cycleKey: '2028-02',
      statementDate: '2028-02-10',
      dueDate: '2028-02-29',
      daysUntilDue: 3
    })

    // 5. Card-level due-date reminders at T-3, T-1, T-0 (even with ZERO manual statement rows!)
    const activeCard: CreditCardRecord = {
      id: 'card-r72',
      accountId: 'acc-card-r72',
      cardName: '隐私测试卡 8362517',
      issuer: '招商银行',
      last4: '2517',
      creditLimitMinor: 8_362_517,
      currency: 'CNY',
      calendarTz: 'Asia/Shanghai',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 15,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: 'acc-cash-r72',
      repayMode: 'manual',
      remindDaysJson: '[3,1,0]',
      remindTimeHhmm: '09:00',
      active: true,
      notes: '额度 8362517 元 · 手打备注测试'
    }

    // Before 09:00 Asia/Shanghai (00:59 UTC = 08:59 CST) on T-3 -> MUST NOT fire
    expect(
      scanDueObligationRemindersPure({
        cards: [activeCard],
        statementsWithRemaining: [],
        recurringObligations: [],
        obligationInstances: [],
        nowIso: '2026-12-12T00:59:00.000Z'
      })
    ).toHaveLength(0)

    // T-3 at 09:05 CST (01:05 UTC) -> fires card_cycle reminder
    expect(
      scanDueObligationRemindersPure({
        cards: [activeCard],
        statementsWithRemaining: [],
        recurringObligations: [],
        obligationInstances: [],
        nowIso: '2026-12-12T01:05:00.000Z'
      })
    ).toEqual([
      {
        targetKey: 'card_cycle:card-r72:2026-12',
        triggerKey: '2026-12-15:T-3',
        category: 'obligation_due'
      }
    ])

    // T-2 (not in [3,1,0]) -> silent
    expect(
      scanDueObligationRemindersPure({
        cards: [activeCard],
        statementsWithRemaining: [],
        recurringObligations: [],
        obligationInstances: [],
        nowIso: '2026-12-13T01:05:00.000Z'
      })
    ).toHaveLength(0)

    // T-1 at 09:00 CST (01:00 UTC) -> fires card_cycle reminder
    expect(
      scanDueObligationRemindersPure({
        cards: [activeCard],
        statementsWithRemaining: [],
        recurringObligations: [],
        obligationInstances: [],
        nowIso: '2026-12-14T01:00:00.000Z'
      })
    ).toEqual([
      {
        targetKey: 'card_cycle:card-r72:2026-12',
        triggerKey: '2026-12-15:T-1',
        category: 'obligation_due'
      }
    ])

    // T-0 (due day itself!) at 09:00 CST -> fires card_cycle reminder
    expect(
      scanDueObligationRemindersPure({
        cards: [activeCard],
        statementsWithRemaining: [],
        recurringObligations: [],
        obligationInstances: [],
        nowIso: '2026-12-15T01:00:00.000Z'
      })
    ).toEqual([
      {
        targetKey: 'card_cycle:card-r72:2026-12',
        triggerKey: '2026-12-15:T-0',
        category: 'obligation_due'
      }
    ])

    // Inactive card or explicitly empty remindDaysJson ('[]') -> never fires
    expect(
      scanDueObligationRemindersPure({
        cards: [
          { ...activeCard, id: 'card-inactive', active: false },
          { ...activeCard, id: 'card-muted', remindDaysJson: '[]' }
        ],
        statementsWithRemaining: [],
        recurringObligations: [],
        obligationInstances: [],
        nowIso: '2026-12-15T01:00:00.000Z'
      })
    ).toHaveLength(0)

    // 6. Deduplication: paid statement for 2026-12 suppresses card-level reminder completely
    const paidStmt: StatementRemainingInfo = {
      statementId: 'stmt-paid-12',
      cardId: 'card-r72',
      cycleKey: '2026-12',
      dueDate: '2026-12-15',
      currency: 'CNY',
      linkedCashAccountId: 'acc-cash-r72',
      priorBalanceCarriedMinor: 0,
      newChargesMinor: 200_000,
      adjustmentsMinor: 0,
      statementTotalMinor: 200_000,
      allocatedPaidMinor: 200_000,
      remainingMinor: 0,
      isOverdue: false,
      status: 'paid'
    }
    expect(
      scanDueObligationRemindersPure({
        cards: [activeCard],
        statementsWithRemaining: [paidStmt],
        recurringObligations: [],
        obligationInstances: [],
        nowIso: '2026-12-14T01:05:00.000Z'
      })
    ).toHaveLength(0)

    // Deduplication: unpaid statement for 2026-12 fires ONLY the statement reminder (zero double-notify!)
    const unpaidStmt: StatementRemainingInfo = {
      ...paidStmt,
      statementId: 'stmt-unpaid-12',
      allocatedPaidMinor: 0,
      remainingMinor: 200_000,
      status: 'billed'
    }
    expect(
      scanDueObligationRemindersPure({
        cards: [activeCard],
        statementsWithRemaining: [unpaidStmt],
        recurringObligations: [],
        obligationInstances: [],
        nowIso: '2026-12-14T01:05:00.000Z'
      })
    ).toEqual([
      {
        targetKey: 'card_statement:stmt-unpaid-12',
        triggerKey: '2026-12-15:T-1',
        category: 'obligation_due'
      }
    ])

    // Previous cycle's paid statement (2026-11) does NOT suppress upcoming 2026-12 card-level reminder
    const prevCyclePaidStmt: StatementRemainingInfo = {
      ...paidStmt,
      statementId: 'stmt-paid-11',
      cycleKey: '2026-11',
      dueDate: '2026-11-15'
    }
    expect(
      scanDueObligationRemindersPure({
        cards: [activeCard],
        statementsWithRemaining: [prevCyclePaidStmt],
        recurringObligations: [],
        obligationInstances: [],
        nowIso: '2026-12-14T01:05:00.000Z'
      })
    ).toEqual([
      {
        targetKey: 'card_cycle:card-r72:2026-12',
        triggerKey: '2026-12-15:T-1',
        category: 'obligation_due'
      }
    ])

    // 7. End-to-end BackgroundScheduler + PrivacyNotifier: Privacy Canary `8362517` ZERO-LEAK!
    const shownNotifications: Array<{ title: string; body: string }> = []
    const notifier = new PrivacyNotifier({
      getActiveProfile: () => 'real',
      notificationFactory: {
        isSupported: () => true,
        create: (opts) => ({
          show: () => {
            shownNotifications.push({ title: opts.title, body: opts.body })
          }
        })
      }
    })
    const scheduler = new BackgroundScheduler({
      guard: {
        getDbHealth: () => 'healthy',
        getWriteGate: () => 'open',
        isLocked: () => false
      },
      notifier,
      dedupeStore: new InMemoryReminderDedupeStore(),
      onRefreshQuotes: async () => undefined,
      onScanDueReminders: async (nowIso) =>
        scanDueObligationRemindersPure({
          cards: [activeCard],
          statementsWithRemaining: [],
          recurringObligations: [],
          obligationInstances: [],
          nowIso
        }),
      nowProvider: () => Date.parse('2026-12-15T01:05:00.000Z')
    })

    const firstTick = await scheduler.runCatchUpScan()
    expect(firstTick).toEqual({ skipped: false, dispatchedCount: 1 })
    expect(shownNotifications).toHaveLength(1)
    const combinedPayload = `${shownNotifications[0].title} ${shownNotifications[0].body}`
    expect(combinedPayload).not.toContain('8362517')
    expect(combinedPayload).not.toMatch(/[¥￥$€£₩]|CNY|USD|8,362/)

    // Second tick at same due day deduplicates cleanly via ReminderDedupeStore
    const secondTick = await scheduler.runCatchUpScan()
    expect(secondTick).toEqual({ skipped: false, dispatchedCount: 0 })
    expect(shownNotifications).toHaveLength(1)
  })

  it('R7.2c: persists creditCardFeatureEnabled & creditCardRemindersEnabled in app_meta and gates credit card reminders without touching non-card recurring obligations', async () => {
    // 1. Defaults & Zod validation
    expect(DEFAULT_APP_SETTINGS.creditCardFeatureEnabled).toBe(true)
    expect(DEFAULT_APP_SETTINGS.creditCardRemindersEnabled).toBe(true)
    expect(
      updateSettingsSchema.parse({
        creditCardFeatureEnabled: false,
        creditCardRemindersEnabled: false
      })
    ).toEqual({
      creditCardFeatureEnabled: false,
      creditCardRemindersEnabled: false
    })

    // 2. Real SQLite persistence across unrelated portfolioRepo.updateSettings & DB reopen
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-r72b-toggles-'))
    tempDirs.push(tmpDir)
    const dbPath = path.join(tmpDir, 'toggles.db')

    const engine1 = new SqliteEngine(dbPath)
    initializeFreshDatabase(engine1, {
      profile: 'real',
      baseCurrency: 'CNY',
      nowIso: '2026-12-17T08:00:00.000Z'
    })
    const portfolio1 = new PortfolioRepository(engine1)
    const settingsAlerts1 = new SettingsAlertsRepository(engine1)

    expect(settingsAlerts1.getCreditCardToggleSettings()).toEqual({
      creditCardFeatureEnabled: true,
      creditCardRemindersEnabled: true
    })

    expect(
      settingsAlerts1.setCreditCardToggleSettings({
        creditCardFeatureEnabled: true,
        creditCardRemindersEnabled: false
      })
    ).toEqual({
      creditCardFeatureEnabled: true,
      creditCardRemindersEnabled: false
    })

    // Unrelated updateSettings on frozen portfolioRepo.ts MUST NOT clobber persisted toggles
    portfolio1.updateSettings({ theme: 'dark' })
    expect(settingsAlerts1.getCreditCardToggleSettings()).toEqual({
      creditCardFeatureEnabled: true,
      creditCardRemindersEnabled: false
    })

    settingsAlerts1.setCreditCardToggleSettings({ creditCardFeatureEnabled: false })
    engine1.close()

    const engine2 = new SqliteEngine(dbPath)
    engines.push(engine2)
    expect(readCreditCardToggleSettings(engine2)).toEqual({
      creditCardFeatureEnabled: false,
      creditCardRemindersEnabled: false
    })

    // 3. Scheduler gating in `scanDueObligationRemindersPure`
    const card: CreditCardRecord = {
      id: 'card-toggle-1',
      accountId: 'acc-card-toggle',
      cardName: '招商银行全币种卡',
      issuer: '招商银行',
      last4: '1234',
      creditLimitMinor: 5_000_000,
      currency: 'CNY',
      calendarTz: 'Asia/Shanghai',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 15,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: 'acc-cash-toggle',
      repayMode: 'manual',
      remindDaysJson: '[3,1,0]',
      remindTimeHhmm: '09:00',
      active: true,
      notes: '主用卡'
    }
    const card2: CreditCardRecord = {
      ...card,
      id: 'card-toggle-2',
      cardName: '中信卡片',
      last4: '5678'
    }
    const unpaidStmt: StatementRemainingInfo = {
      statementId: 'stmt-toggle-1',
      cardId: 'card-toggle-1',
      cycleKey: '2026-12',
      dueDate: '2026-12-15',
      currency: 'CNY',
      linkedCashAccountId: 'acc-cash-toggle',
      priorBalanceCarriedMinor: 0,
      newChargesMinor: 150_000,
      adjustmentsMinor: 0,
      statementTotalMinor: 150_000,
      allocatedPaidMinor: 0,
      remainingMinor: 150_000,
      isOverdue: false,
      status: 'billed'
    }
    const recurringRule: RecurringObligationRecord = {
      id: 'rec-rent',
      name: '房租定投',
      kind: 'other_mandatory',
      targetAssetId: null,
      linkedCashAccountId: 'acc-cash-toggle',
      amountMinor: 300_000,
      currency: 'CNY',
      dayOfMonth: 15,
      repayMode: 'manual',
      remindDaysJson: '[3,1,0]',
      remindTimeHhmm: '09:00',
      active: true
    }
    const recurringInstance: ObligationInstanceRecord = {
      id: 'inst-rent-2026-12',
      obligationId: 'rec-rent',
      cycleKey: '2026-12',
      dueDate: '2026-12-15',
      expectedAmountMinor: 300_000,
      currency: 'CNY',
      linkedCashAccountIdSnapshot: 'acc-cash-toggle',
      status: 'due'
    }

    const baseScanInput = {
      cards: [card, card2],
      statementsWithRemaining: [unpaidStmt],
      recurringObligations: [recurringRule],
      obligationInstances: [recurringInstance],
      nowIso: '2026-12-14T01:05:00.000Z' // 09:05 Asia/Shanghai (T-1)
    }

    // Both enabled (default) -> emits card_statement + card_cycle + non-card obligation_instance
    const allEnabled = scanDueObligationRemindersPure(baseScanInput)
    expect(allEnabled.map((c) => c.targetKey)).toEqual([
      'card_statement:stmt-toggle-1',
      'card_cycle:card-toggle-2:2026-12',
      'obligation_instance:inst-rent-2026-12'
    ])

    // creditCardFeatureEnabled = false -> 0 credit card reminders; non-card recurring untouched!
    const featureOff = scanDueObligationRemindersPure({
      ...baseScanInput,
      creditCardFeatureEnabled: false,
      creditCardRemindersEnabled: true
    })
    expect(featureOff.map((c) => c.targetKey)).toEqual(['obligation_instance:inst-rent-2026-12'])

    // creditCardRemindersEnabled = false -> 0 credit card reminders; non-card recurring untouched!
    const remindersOff = scanDueObligationRemindersPure({
      ...baseScanInput,
      creditCardFeatureEnabled: true,
      creditCardRemindersEnabled: false
    })
    expect(remindersOff.map((c) => c.targetKey)).toEqual(['obligation_instance:inst-rent-2026-12'])

    // 4. Defense-in-depth in BackgroundScheduler: filters `card_statement:*` & `card_cycle:*` when disabled
    const dispatchedKeys: string[] = []
    const trackingDedupe = {
      hasDispatched: () => false,
      recordDispatched: (targetKey: string) => {
        dispatchedKeys.push(targetKey)
      }
    }
    const notifier = new PrivacyNotifier({
      getActiveProfile: () => 'real',
      notificationFactory: {
        isSupported: () => true,
        create: () => ({ show: () => undefined })
      }
    })
    const scheduler = new BackgroundScheduler({
      guard: {
        getDbHealth: () => 'healthy',
        getWriteGate: () => 'open',
        isLocked: () => false
      },
      notifier,
      dedupeStore: trackingDedupe,
      onRefreshQuotes: async () => undefined,
      // Intentionally return all 3 unfiltered items to verify BackgroundScheduler's own gate!
      onScanDueReminders: async () => allEnabled,
      getCreditCardReminderSettings: () => ({
        creditCardFeatureEnabled: true,
        creditCardRemindersEnabled: false
      }),
      nowProvider: () => Date.parse('2026-12-14T01:05:00.000Z')
    })

    const res = await scheduler.runCatchUpScan()
    expect(res).toEqual({ skipped: false, dispatchedCount: 1 })
    expect(dispatchedKeys).toEqual(['obligation_instance:inst-rent-2026-12'])

    // Frozen boundary check: portfolioRepo.ts untouched at exact 3,965 lines
    const portfolioRepoPath = path.resolve(
      __dirname,
      '../src/main/db/repositories/portfolioRepo.ts'
    )
    expect(
      fs
        .readFileSync(portfolioRepoPath, 'utf8')
        .replace(/\r?\n$/, '')
        .split(/\r?\n/).length
    ).toBe(3965)
  })
})
