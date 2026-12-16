import type { AssetClass, CurrencyCode, Market } from '@shared/types/domain'
import type { IpcResult } from '@shared/types/ipc'

export interface GildstepSymbolSearchItem {
  symbol: string
  name: string
  nameEn?: string
  market: Market
  exchange: string
  assetClass: AssetClass
  currency: CurrencyCode
  pinyinFull: string
  pinyinInitials: string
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

export interface GildstepMarketBridge {
  searchSymbols: (input: {
    query: string
    allowOnline?: boolean
    limit?: number
  }) => Promise<IpcResult<GildstepSymbolSearchResponse>>
  fetchQdiiQuotaBoard: () => Promise<IpcResult<unknown>>
  exportCalendarIcs: (input: { filename?: string; icsContent: string }) => Promise<IpcResult<{ savedPath: string | null }>>
  setAdaptivePollIntervalSec: (input: { intervalSec: number }) => Promise<IpcResult<{ intervalSec: number }>>
  updateTraySummary: (input: GildstepTraySummaryPayload) => Promise<IpcResult<{ updated: boolean }>>
}

declare global {
  interface Window {
    gildstepMarket?: GildstepMarketBridge
  }
}
