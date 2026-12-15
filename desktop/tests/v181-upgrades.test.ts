import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Hoisted mock for Electron so preload's `clampZoomFactor` can be tested safely in Node Vitest.
vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: vi.fn()
  },
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn()
  },
  webFrame: {
    setZoomFactor: vi.fn(),
    getZoomFactor: vi.fn(() => 1)
  }
}))

import { APP_VERSION } from '../src/main/appVersion'
import { SqliteEngine, WriteGate } from '../src/main/db/engine'
import { MarketCacheDb } from '../src/main/db/marketCacheDb'
import { PortfolioRepository } from '../src/main/db/repositories/portfolioRepo'
import { createAppUpdaterService } from '../src/main/services/appUpdaterService'
import { seedIsolatedDemoDatabase } from '../src/main/services/demoSeed'
import {
  EXCHANGE_CATALYST_MARKETS,
  SymbolCatalystService,
  isExchangeCatalystMarket
} from '../src/main/services/intel/symbolCatalystService'
import { OhlcvService } from '../src/main/services/quotes/ohlcvService'
import {
  QuoteSessionClient,
  type ElectronSessionLike
} from '../src/main/services/quotes/sessionClient'
import {
  GITHUB_RELEASES_LATEST_URL,
  createUpdateCheckService
} from '../src/main/services/updateCheckService'
import {
  MAX_UI_ZOOM_FACTOR,
  MIN_UI_ZOOM_FACTOR,
  clampZoomFactor
} from '../src/preload/index'
import { computeStockSplitRatioMicros } from '../src/shared/engine/ledger'
import { DEFAULT_APP_SETTINGS } from '../src/shared/types/domain'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const openCaches: MarketCacheDb[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

function trackCache(cache: MarketCacheDb): MarketCacheDb {
  openCaches.push(cache)
  return cache
}

function makeOfflineSession(): ElectronSessionLike {
  return {
    fetch: vi.fn(async () => {
      throw new Error('Offline in unit test')
    }),
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined)
  }
}

afterEach(() => {
  while (openEngines.length > 0) {
    try {
      openEngines.pop()?.close()
    } catch {
      // ignore close errors on cleanup
    }
  }
  while (openCaches.length > 0) {
    try {
      openCaches.pop()?.close()
    } catch {
      // ignore close errors on cleanup
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('v1.8.1 Global Market Trends Snapshot', () => {
  it('returns all 8 global indices with Base-100 normalization, MA20/MA60, and offline fallback from benchmark_points', () => {
    const tmpDir = makeTempDir('hf-v181-trends-')
    const demoDbPath = path.join(tmpDir, 'demo.db')
    const cacheDbPath = path.join(tmpDir, 'market-cache.db')

    seedIsolatedDemoDatabase(demoDbPath)
    const engine = trackEngine(new SqliteEngine(demoDbPath))
    const repo = new PortfolioRepository(engine, {
      writeGate: new WriteGate(),
      nowProvider: () => new Date('2026-12-15T08:00:00Z')
    })

    // Leave market-cache.db completely empty to verify deterministic offline fallback to benchmark_points
    const cacheDb = trackCache(new MarketCacheDb(cacheDbPath))
    const sessionClient = new QuoteSessionClient({
      session: makeOfflineSession(),
      initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })
    const ohlcvService = new OhlcvService({
      cacheDb,
      sessionClient,
      nowProvider: () => new Date('2026-12-15T08:00:00Z')
    })

    const fallbackBenchmarkPoints = repo.getBenchmarkPointsMapForRegime({ limitPerBenchmark: 180 })
    const snapshot = ohlcvService.getGlobalMarketTrendsSnapshot({
      rangeDays: 90,
      locale: 'en',
      fallbackBenchmarkPoints
    })

    expect(snapshot.indices).toHaveLength(8)
    const expectedCodes = ['CSI300', 'SSE', 'HSI', 'HSTECH', 'SP500', 'NDX100', 'N225', 'GOLD_INTL']
    expect(snapshot.indices.map((idx) => idx.code)).toEqual(expectedCodes)

    for (const item of snapshot.indices) {
      expect(item.series.length).toBeGreaterThanOrEqual(60)
      expect(item.latestClose).not.toBeNull()
      expect(item.prevClose).not.toBeNull()
      expect(item.dayChangePct).not.toBeNull()
      expect(item.rangeReturnPct).not.toBeNull()
      expect(item.ma20).not.toBeNull()
      expect(item.ma60).not.toBeNull()
      expect(typeof item.aboveMa20).toBe('boolean')
      expect(typeof item.aboveMa60).toBe('boolean')
      expect(item.volatility60dPct).not.toBeNull()
      // First point in range MUST normalize to Base 100
      expect(item.series[0]?.normalized).toBeCloseTo(100, 4)
      // Last point normalized matches (lastClose / firstClose) * 100
      const firstClose = item.series[0].close
      const lastPoint = item.series[item.series.length - 1]
      expect(lastPoint.normalized).toBeCloseTo((lastPoint.close / firstClose) * 100, 2)
    }
  })
})

describe('v1.8.1 Corporate Action Stock Split & Reverse Split', () => {
  it('validates computeStockSplitRatioMicros including 1:1 and non-positive rejection', () => {
    expect(computeStockSplitRatioMicros(4, 1)).toBe(4_000_000)
    expect(computeStockSplitRatioMicros(10, 1)).toBe(10_000_000)
    expect(computeStockSplitRatioMicros(1, 2)).toBe(500_000)
    expect(computeStockSplitRatioMicros(1, 5)).toBe(200_000)
    expect(computeStockSplitRatioMicros(3, 2)).toBe(1_500_000)

    expect(() => computeStockSplitRatioMicros(1, 1)).toThrow(/1:1|equal|identity/i)
    expect(() => computeStockSplitRatioMicros(5, 5)).toThrow(/1:1|equal|identity/i)
    expect(() => computeStockSplitRatioMicros(0, 1)).toThrow(/positive|greater/i)
    expect(() => computeStockSplitRatioMicros(2, 0)).toThrow(/positive|greater/i)
    expect(() => computeStockSplitRatioMicros(-2, 1)).toThrow(/positive|greater/i)
  })

  it('applies forward 4:1 split and reverse 1:2 split with strict cost-basis invariance, 0 external cashflow, and full reversal', () => {
    const tmpDir = makeTempDir('hf-v181-split-')
    const demoDbPath = path.join(tmpDir, 'demo.db')
    seedIsolatedDemoDatabase(demoDbPath)

    const engine = trackEngine(new SqliteEngine(demoDbPath))
    const repo = new PortfolioRepository(engine, {
      writeGate: new WriteGate(),
      nowProvider: () => new Date('2026-12-15T08:00:00Z')
    })

    const initialPositions = repo.listPositions({ scope: 'net_worth' })
    const aaplBefore = initialPositions.find((p) => p.asset.symbol === 'AAPL')
    const homeBefore = initialPositions.find((p) => p.asset.symbol === 'HOME-DEMO-01')
    expect(aaplBefore).toBeDefined()
    expect(aaplBefore!.recentPriceSeries?.length).toBe(30)
    expect(homeBefore?.recentPriceSeries).toBeUndefined()

    const aaplId = aaplBefore!.assetId
    const origQty = aaplBefore!.quantityScaled
    const origCostBasis = aaplBefore!.costBasisMinor
    const origCashBalances = repo.listCashBalances()

    // 1:1 split MUST be rejected without mutating ledger
    expect(() =>
      repo.applyStockSplit({
        assetId: aaplId,
        eventDate: '2026-12-14',
        ratioNumerator: 1,
        ratioDenominator: 1,
        note: 'invalid 1:1'
      })
    ).toThrow()

    // Forward 4:1 split
    const forwardRes = repo.applyStockSplit({
      assetId: aaplId,
      eventDate: '2026-12-14',
      ratioNumerator: 4,
      ratioDenominator: 1,
      note: '4-for-1 forward split'
    })
    expect(forwardRes.event.event.eventType).toBe('SPLIT')
    expect(forwardRes.previousQuantityScaled).toBe(origQty)
    expect(forwardRes.newQuantityScaled).toBe(origQty * 4)
    expect(forwardRes.costBasisMinor).toBe(origCostBasis)
    expect(forwardRes.event.cashEntries).toHaveLength(0)

    const aaplAfterForward = repo
      .listPositions({ scope: 'investment' })
      .find((p) => p.assetId === aaplId)
    expect(aaplAfterForward!.quantityScaled).toBe(origQty * 4)
    expect(aaplAfterForward!.costBasisMinor).toBe(origCostBasis)
    // Cash balances MUST be strictly unchanged (zero external cashflow)
    expect(repo.listCashBalances()).toEqual(origCashBalances)

    // Reverse 1:2 split on top of 4:1 -> net 2x original quantity, cost basis still invariant
    const reverseRes = repo.applyStockSplit({
      assetId: aaplId,
      eventDate: '2026-12-15',
      ratioNumerator: 1,
      ratioDenominator: 2,
      note: '1-for-2 reverse split'
    })
    expect(reverseRes.newQuantityScaled).toBe(origQty * 2)
    expect(reverseRes.costBasisMinor).toBe(origCostBasis)

    // Reversing both split events restores the exact pre-split position
    repo.reverseEvent(reverseRes.eventId, 'undo reverse split')
    repo.reverseEvent(forwardRes.eventId, 'undo forward split')
    const aaplRestored = repo
      .listPositions({ scope: 'investment' })
      .find((p) => p.assetId === aaplId)
    expect(aaplRestored!.quantityScaled).toBe(origQty)
    expect(aaplRestored!.costBasisMinor).toBe(origCostBasis)
    expect(repo.listCashBalances()).toEqual(origCashBalances)
  })
})

describe('v1.8.1 Non-Standard Asset Catalysts (Calm Not-Applicable Status)', () => {
  it('returns status not_applicable with zero degradedReason and zero network calls for non-exchange markets', async () => {
    expect(Array.from(EXCHANGE_CATALYST_MARKETS).sort()).toEqual([
      'CN_A',
      'CN_ETF',
      'HK',
      'JP',
      'KR',
      'US'
    ])
    expect(isExchangeCatalystMarket('CN_A')).toBe(true)
    expect(isExchangeCatalystMarket('US')).toBe(true)
    expect(isExchangeCatalystMarket('NON_STANDARD')).toBe(false)
    expect(isExchangeCatalystMarket('CASH_FI')).toBe(false)
    expect(isExchangeCatalystMarket('CN_OTC_FUND')).toBe(false)
    expect(isExchangeCatalystMarket('GOLD_CN')).toBe(false)
    expect(isExchangeCatalystMarket('CRYPTO')).toBe(false)

    const fetchSpy = vi.fn(async () => {
      throw new Error('Network should never be invoked for non-standard asset catalysts')
    })
    const svc = new SymbolCatalystService({
      fetchImpl: fetchSpy,
      nowProvider: () => new Date('2026-12-15T08:00:00Z')
    })

    const homeRes = await svc.getSymbolCatalysts({
      symbol: 'HOME-DEMO-01',
      market: 'NON_STANDARD'
    })
    expect(homeRes.status).toBe('not_applicable')
    expect(homeRes.degradedReason).toBeNull()
    expect(homeRes.items).toEqual([])
    expect(homeRes.sourcesTried).toEqual([])

    const cdRes = await svc.getSymbolCatalysts({
      symbol: 'CMB-CD-3Y',
      market: 'CASH_FI'
    })
    expect(cdRes.status).toBe('not_applicable')
    expect(cdRes.degradedReason).toBeNull()
    expect(cdRes.items).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('v1.8.1 Updater Version Source (APP_VERSION, Never Electron Runtime Version)', () => {
  it('reports APP_VERSION in both updateCheckService and appUpdaterService without ever reporting Electron 45.x', async () => {
    const tmpDir = makeTempDir('hf-v181-updater-')
    const securityDir = path.join(tmpDir, 'security')
    const updatesDir = path.join(tmpDir, 'updates')
    fs.mkdirSync(securityDir, { recursive: true })
    fs.mkdirSync(updatesDir, { recursive: true })

    const updateCheckService = createUpdateCheckService({
      // Deliberately omit getCurrentVersion so it must default to APP_VERSION (never process.versions.electron)
      fetchJson: async () => ({
        status: 200,
        finalUrl: GITHUB_RELEASES_LATEST_URL,
        bodyText: JSON.stringify({
          tag_name: `v${APP_VERSION}`,
          name: `Gildstep v${APP_VERSION}`,
          html_url: `https://github.com/suirinx/gildstep/releases/tag/v${APP_VERSION}`,
          published_at: '2026-12-15T00:00:00Z',
          body: 'Release highlights',
          draft: false,
          assets: []
        })
      }),
      now: () => new Date('2026-12-15T08:00:00Z')
    })

    const checkRes = await updateCheckService.checkForUpdate({ force: true })
    expect(checkRes.currentVersion).toBe(APP_VERSION)
    expect(checkRes.currentVersion).not.toBe('45.7.0')
    expect(checkRes.status).toBe('up_to_date')
    expect(checkRes.updateAvailable).toBe(false)

    const appUpdater = createAppUpdaterService({
      securityDir,
      updatesDir,
      isPortableRuntime: () => false,
      checkForUpdate: (input) => updateCheckService.checkForUpdate(input),
      now: () => new Date('2026-12-15T08:00:00Z')
    })

    const updaterCheck = await appUpdater.checkForUpdate({ force: true })
    expect(updaterCheck.currentVersion).toBe(APP_VERSION)
    expect(updaterCheck.currentVersion).not.toBe('45.7.0')
    expect(appUpdater.getState().lastCheck?.currentVersion).toBe(APP_VERSION)
  })
})

describe('v1.8.1 UI Zoom Factor Clamping & Minimize-to-Tray Persistence', () => {
  it('clamps preload UI zoom factor strictly within [0.8, 1.4] and rejects NaN/Infinity', () => {
    expect(clampZoomFactor(0.5)).toBe(MIN_UI_ZOOM_FACTOR)
    expect(clampZoomFactor(0.8)).toBe(0.8)
    expect(clampZoomFactor(1.1)).toBe(1.1)
    expect(clampZoomFactor(1.4)).toBe(1.4)
    expect(clampZoomFactor(2.5)).toBe(MAX_UI_ZOOM_FACTOR)
    expect(clampZoomFactor(Number.NaN)).toBe(1)
    expect(clampZoomFactor(Number.POSITIVE_INFINITY)).toBe(1)
  })

  it('defaults minimizeToTray to false and persists updates cleanly in SQLite settings', () => {
    expect(DEFAULT_APP_SETTINGS.minimizeToTray).toBe(false)

    const tmpDir = makeTempDir('hf-v181-tray-')
    const demoDbPath = path.join(tmpDir, 'demo.db')
    seedIsolatedDemoDatabase(demoDbPath)

    const engine = trackEngine(new SqliteEngine(demoDbPath))
    const repo = new PortfolioRepository(engine, {
      writeGate: new WriteGate(),
      nowProvider: () => new Date('2026-12-15T08:00:00Z')
    })

    expect(repo.getSettings().minimizeToTray).toBe(false)
    const enabled = repo.updateSettings({ minimizeToTray: true })
    expect(enabled.minimizeToTray).toBe(true)
    expect(repo.getSettings().minimizeToTray).toBe(true)

    const disabled = repo.updateSettings({ minimizeToTray: false })
    expect(disabled.minimizeToTray).toBe(false)
    expect(repo.getSettings().minimizeToTray).toBe(false)
  })
})
