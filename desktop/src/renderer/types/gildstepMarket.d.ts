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
  monthlyMatrixSymbol: '^NDX' | '^GSPC'
  monthlyMatrices: {
    '^NDX': MonthlyReturnsMatrixResult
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
  }>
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

export interface GildstepMarketBridge {
  searchSymbols: (input: {
    query: string
    allowOnline?: boolean
    limit?: number
    locale?: 'zh-CN' | 'en'
  }) => Promise<IpcResult<GildstepSymbolSearchResponse>>
  fetchQdiiQuotaBoard: () => Promise<IpcResult<unknown>>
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
  }) => Promise<IpcResult<GildstepSingleQuoteResult>>
  fetchPublicKline: (input: {
    symbol: string
    market: Market
    interval: PublicKlineInterval
    limit?: number
    currency?: CurrencyCode
  }) => Promise<IpcResult<GildstepPublicKlineResponse>>
  getMarketRadarSnapshot: (input?: {
    sessionMode?: 'current' | 'last_close'
    monthlyMatrixSymbol?: '^NDX' | '^GSPC'
    forceRefresh?: boolean
    locale?: 'zh-CN' | 'en'
  }) => Promise<IpcResult<GildstepMarketRadarSnapshot>>
  saveManualFundDisclosure: (
    input: GildstepSaveManualDisclosureInput
  ) => Promise<IpcResult<GildstepSaveManualDisclosureInput & { source: 'user_calibrated'; updatedAt: string }>>
}

declare global {
  interface Window {
    gildstepMarket?: GildstepMarketBridge
  }
}
