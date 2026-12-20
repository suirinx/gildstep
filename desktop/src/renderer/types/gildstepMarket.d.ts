import type {
  AssetClass,
  BrokerLiveConfigSnapshot,
  BrokerPriceHistoryInterval,
  BrokerPriceHistoryResponse,
  CurrencyCode,
  Market
} from '@shared/types/domain'
import type {
  ConceptThemePerformanceItem,
  CongressTradeDisclosure,
  FearGreedSnapshot,
  InsiderForm4Disclosure,
  Institutional13FInstitution,
  MonthlyReturnsMatrixResult,
  UsHeatmapCategory
} from '@shared/engine/marketIntelligencePack'
import type { IpcResult } from '@shared/types/ipc'
import type { GildstepRound5Api } from '@shared/schemas/round5PreloadTypes'

export interface GildstepSymbolSearchItem {
  symbol: string
  name: string
  nameZh?: string
  nameEn?: string
  market: Market
  exchange: string
  assetClass: AssetClass
  currency: CurrencyCode
  pinyinFull: string
  pinyinInitials: string
  searchAliases?: readonly string[]
  isLocalHolding: boolean
  localAssetId?: string
  isOnlineResult: boolean
  lastPriceScaled?: number | null
  categoryHint?: string
}

export interface GildstepSymbolSearchResponse {
  query: string
  localResults: GildstepSymbolSearchItem[]
  onlineResults: GildstepSymbolSearchItem[]
  merged: GildstepSymbolSearchItem[]
  onlineAttempted: boolean
  onlineError: string | null
  elapsedMs: number
}

export interface GildstepTraySummaryPayload {
  totalText: string
  todayPnlText: string
  privacyBlur: boolean
  qdiiEstimateText?: string | null
  qdiiSessionLabel?: string | null
}

export interface GildstepTranslatedItemOutput {
  id: string
  originalTitle: string
  originalSummary: string | null
  translatedTitle: string
  translatedSummary: string | null
  translationLocale: 'zh-CN' | 'en'
  translationStatus: 'native' | 'l1_template' | 'cached' | 'translated' | 'untranslated'
}

export type PublicKlineInterval = '5m' | '15m' | '30m' | '1d' | '1w' | '1mo'

export interface GildstepSingleQuoteResult {
  symbol: string
  market: Market
  currency: CurrencyCode
  priceScaled: number | null
  prevCloseScaled: number | null
  changePct: number | null
  openScaled: number | null
  highScaled: number | null
  lowScaled: number | null
  volume: number | null
  week52HighScaled: number | null
  week52LowScaled: number | null
  source: string
  isOfficialBroker: boolean
  observedAt: string | null
  fxToBaseMicros: number | null
  isIndex?: boolean
  canonicalSymbol?: string
}

export interface GildstepPublicKlineBar {
  timestamp: string
  dateLabel: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
}

export interface GildstepPublicKlineQuoteSummary {
  lastPriceScaled: number | null
  prevCloseScaled: number | null
  changePct: number | null
  openScaled: number | null
  highScaled: number | null
  lowScaled: number | null
  volume: number | null
  week52HighScaled: number | null
  week52LowScaled: number | null
  observedAt: string | null
}

export interface GildstepPublicKlineResponse {
  symbol: string
  market: Market
  interval: PublicKlineInterval
  currency: CurrencyCode
  source: string
  isOfficialBroker: boolean
  quoteSummary: GildstepPublicKlineQuoteSummary
  bars: GildstepPublicKlineBar[]
  fetchedAt: string
  isIndex?: boolean
  canonicalSymbol?: string
}

export interface GildstepRadarIndexQuoteCard {
  symbol: string
  nameZh: string
  nameEn: string
  shortLabelZh: string
  shortLabelEn: string
  market: Market
  currency: 'USD'
  price: number | null
  prevClose: number | null
  changePct: number | null
  changeBps: number | null
  isReferenceFuturesOnly: boolean
  observedAt: string | null
  source: string
}

export interface GildstepRadarHeatmapTile {
  symbol: string
  name: string
  category: UsHeatmapCategory
  monogram: string
  accentColor: string
  isEtf: boolean
  price: number | null
  prevClose: number | null
  changeBps: number | null
  changePct: number | null
  sessionMode: 'current' | 'last_close'
  source: string
}

export interface GildstepMarketRadarSnapshot {
  fetchedAt: string
  sessionMode: 'current' | 'last_close'
  usBenchmarks: GildstepRadarIndexQuoteCard[]
  usIndexFutures: GildstepRadarIndexQuoteCard[]
  fearGreed: FearGreedSnapshot
  heatmapTiles: GildstepRadarHeatmapTile[]
  conceptThemes: ConceptThemePerformanceItem[]
  monthlyMatrixSymbol: '^NDX' | '^XNDX' | '^GSPC'
  monthlyMatrices: {
    '^NDX': MonthlyReturnsMatrixResult
    '^XNDX'?: MonthlyReturnsMatrixResult
    '^GSPC': MonthlyReturnsMatrixResult
  }
  disclosures13f: readonly Institutional13FInstitution[]
  congressDisclosures: readonly CongressTradeDisclosure[]
  insiderForm4Disclosures: readonly InsiderForm4Disclosure[]
  hotQdiiEstimates: Array<{
    fundCode: string
    fundName: string
    fundNameZh?: string
    fundNameEn?: string
    quoteKind: 'reference_estimate'
    isOfficialNav: false
    session: 'pre_market' | 'intraday' | 'after_hours' | 'overnight' | 'close_estimate'
    estimatedNavScaled: number
    prevOfficialNavScaled: number
    estimatedChangeBps: number
    estimatedHoldingPnlMinor: number
    holdingReturnBps: number
    ytdReturnBps: number
    coverageBps: number
    disclosureDate: string
    fxPair: string
    fxChangeBps: number
    asOfBeijingTime: string
    officialNavStatus: 'pending' | 'updated'
    isUsdShare?: boolean
    dataQuality?: 'CONFIRMED' | 'REALTIME_ESTIMATE' | 'DELAYED' | 'CACHED' | 'PARTIAL' | 'UNAVAILABLE'
    unavailableReason?: string | null
  }>
  liveUsQuotesBySymbol?: Record<string, { price: number; changeBps: number; changePct: number }>
  usdCnyFx?: {
    rate: number | null
    changeBps: number | null
    observedAt: string | null
    source: string
  }
  offlineFallback: boolean
}

export interface GildstepSaveManualDisclosureInput {
  fundCode: string
  fundName?: string
  disclosureDate: string
  holdings: Array<{
    underlyingSymbol: string
    underlyingName: string
    weightBps: number
    market?: Market | null
    sector?: string
    region?: string
  }>
}

export interface GildstepPublicCalendarResponse {
  events: Array<{
    id: string
    title: string
    date: string
    startTimeUtc?: string
    endTimeUtc?: string
    kind: 'earnings' | 'dividend' | 'ex_dividend' | 'macro' | 'holiday' | 'ipo' | 'fund_report'
    market?: string
    symbol?: string
    description?: string
    source: string
    sourceUrl?: string
    verified: boolean
    dataQuality: 'CONFIRMED' | 'REALTIME_ESTIMATE' | 'DELAYED' | 'CACHED' | 'PARTIAL' | 'UNAVAILABLE'
  }>
  dataQuality: 'CONFIRMED' | 'REALTIME_ESTIMATE' | 'DELAYED' | 'CACHED' | 'PARTIAL' | 'UNAVAILABLE'
  sourcesTried: string[]
  unavailableReason: string | null
  fetchedAt: string
}

export interface GildstepRealDcaSeriesResponse {
  ok: boolean
  presetId: 'nasdaq100' | 'sp500' | 'csi300' | 'gold' | 'hstech'
  symbol: string
  benchmarkCurrency: CurrencyCode
  baseCurrency: CurrencyCode
  interval: '1d' | '1wk'
  source: string
  dataQuality: 'CONFIRMED' | 'DELAYED' | 'CACHED' | 'PARTIAL' | 'UNAVAILABLE'
  bars: Array<{ date: string; close: number }>
  fxBars: Array<{ date: string; rate: number }>
  fxPair: string | null
  unavailableReason: string | null
  fetchedAt: string
}

export interface GildstepMarketBridge {
  searchSymbols: (input: {
    query: string
    allowOnline?: boolean
    limit?: number
    locale?: 'zh-CN' | 'en'
  }) => Promise<IpcResult<GildstepSymbolSearchResponse>>
  fetchQdiiQuotaBoard: (input?: { fundCodes?: string[] }) => Promise<IpcResult<unknown>>
  exportCalendarIcs: (input: { filename?: string; icsContent: string }) => Promise<IpcResult<{ savedPath: string | null }>>
  setAdaptivePollIntervalSec: (input: { intervalSec: number }) => Promise<IpcResult<{ intervalSec: number }>>
  updateTraySummary: (input: GildstepTraySummaryPayload) => Promise<IpcResult<{ updated: boolean }>>
  translateIntelItems: (input: {
    targetLocale: 'zh-CN' | 'en'
    items: Array<{ id: string; title: string; summary?: string }>
  }) => Promise<IpcResult<GildstepTranslatedItemOutput[]>>
  setBrokerReadOnlyLock: (input: {
    readOnlyLock: boolean
    confirmPhrase?: string | null
    liveTradingBetaEnabled?: boolean
    acknowledgePendingCheckId?: string | null
  }) => Promise<IpcResult<BrokerLiveConfigSnapshot>>
  getBrokerPriceHistory: (input: {
    provider: 'ibkr' | 'schwab'
    symbol: string
    interval: BrokerPriceHistoryInterval
    range?: string
    includeExtendedHours?: boolean
  }) => Promise<IpcResult<BrokerPriceHistoryResponse>>
  fetchSingleQuote: (input: {
    symbol: string
    market: Market
    currency?: CurrencyCode
    instrumentType?: string
    exchange?: string
    instrumentIdentityKey?: string
  }) => Promise<IpcResult<GildstepSingleQuoteResult>>
  fetchPublicKline: (input: {
    symbol: string
    market: Market
    interval: PublicKlineInterval
    limit?: number
    currency?: CurrencyCode
    instrumentType?: string
    exchange?: string
    instrumentIdentityKey?: string
  }) => Promise<IpcResult<GildstepPublicKlineResponse>>
  getMarketRadarSnapshot: (input?: {
    sessionMode?: 'current' | 'last_close'
    monthlyMatrixSymbol?: '^NDX' | '^XNDX' | '^GSPC'
    forceRefresh?: boolean
    locale?: 'zh-CN' | 'en'
  }) => Promise<IpcResult<GildstepMarketRadarSnapshot>>
  saveManualFundDisclosure: (
    input: GildstepSaveManualDisclosureInput
  ) => Promise<IpcResult<GildstepSaveManualDisclosureInput & { source: 'user_calibrated'; updatedAt: string }>>
  fetchPublicMarketCalendar: (input?: {
    daysAhead?: number
  }) => Promise<IpcResult<GildstepPublicCalendarResponse>>
  fetchRealDcaSeries: (input: {
    presetId: 'nasdaq100' | 'sp500' | 'csi300' | 'gold' | 'hstech'
    years: 1 | 2 | 3 | 5 | 10
    frequency: 'daily_trading_day' | 'weekly' | 'biweekly' | 'monthly'
    baseCurrency: CurrencyCode
  }) => Promise<IpcResult<GildstepRealDcaSeriesResponse>>
}

declare global {
  interface Window {
    gildstepMarket?: GildstepMarketBridge
    gildstepRound5?: GildstepRound5Api
  }
}
