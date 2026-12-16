// Round 5 Batch 1 (P0-04): Real Historical DCA Price & FX Series Loader.
// STRICT REDLINES:
// 1. ZERO synthetic sin/cos waveforms or fabricated price paths.
// 2. Runs strictly through MarketQuotePolicy (`quoteSessionClient` — ZERO naked global fetch).
// 3. Uses spot/index/ETF symbols only (GLD for gold — NEVER futures contracts).
// 4. Rejects cross-currency backtests honestly when historical FX is unavailable (ZERO 1:1 fallback).

import type { CurrencyCode } from '../../../shared/types/domain'
import type { QuoteSessionClient } from './sessionClient'

export type RealDcaPresetId = 'nasdaq100' | 'sp500' | 'csi300' | 'gold' | 'hstech'
export type RealDcaWindowYears = 1 | 2 | 3 | 5 | 10
export type RealDcaFrequency = 'daily_trading_day' | 'weekly' | 'biweekly' | 'monthly'

export interface RealDcaPriceBar {
  date: string // YYYY-MM-DD
  close: number
}

export interface RealDcaFxBar {
  date: string // YYYY-MM-DD
  rate: number // quote-currency -> baseCurrency multiplier
}

export interface RealDcaSeriesResponse {
  ok: boolean
  presetId: RealDcaPresetId
  symbol: string
  benchmarkCurrency: CurrencyCode
  baseCurrency: CurrencyCode
  interval: '1d' | '1wk'
  source: string
  dataQuality: 'CONFIRMED' | 'DELAYED' | 'CACHED' | 'PARTIAL' | 'UNAVAILABLE'
  bars: RealDcaPriceBar[]
  fxBars: RealDcaFxBar[]
  fxPair: string | null
  unavailableReason: string | null
  fetchedAt: string
}

interface PresetBenchmarkSpec {
  yahooSymbol: string
  currency: CurrencyCode
}

export const REAL_DCA_PRESET_SPECS: Readonly<Record<RealDcaPresetId, PresetBenchmarkSpec>> = {
  nasdaq100: { yahooSymbol: '^NDX', currency: 'USD' },
  sp500: { yahooSymbol: '^GSPC', currency: 'USD' },
  csi300: { yahooSymbol: '000300.SS', currency: 'CNY' },
  // Spot gold ETF (NEVER futures GC=F)
  gold: { yahooSymbol: 'GLD', currency: 'USD' },
  hstech: { yahooSymbol: '3033.HK', currency: 'HKD' }
}

interface YahooChartResp {
  chart?: {
    result?: Array<{
      timestamp?: Array<number | null>
      indicators?: {
        adjclose?: Array<{ adjclose?: Array<number | null> }>
        quote?: Array<{ close?: Array<number | null> }>
      }
    }>
  }
}

export function parseYahooHistoricalCloseBars(payload: unknown): RealDcaPriceBar[] {
  if (!payload || typeof payload !== 'object') return []
  const result = (payload as YahooChartResp).chart?.result?.[0]
  if (!result) return []
  const timestamps = result.timestamp ?? []
  const adjCloses = result.indicators?.adjclose?.[0]?.adjclose ?? []
  const rawCloses = result.indicators?.quote?.[0]?.close ?? []
  const byDate = new Map<string, number>()

  for (let i = 0; i < timestamps.length; i += 1) {
    const ts = timestamps[i]
    const adj = adjCloses[i]
    const close = typeof adj === 'number' && Number.isFinite(adj) && adj > 0 ? adj : rawCloses[i]
    if (
      typeof ts !== 'number' ||
      !Number.isFinite(ts) ||
      typeof close !== 'number' ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue
    }
    const iso = new Date(ts * 1000).toISOString().slice(0, 10)
    byDate.set(iso, close)
  }

  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }))
}

function buildYahooFxTicker(fromCurrency: CurrencyCode, toCurrency: CurrencyCode): string {
  if (fromCurrency === 'USD') {
    return `${toCurrency}=X`
  }
  return `${fromCurrency}${toCurrency}=X`
}

async function fetchYahooSeries(
  sessionClient: QuoteSessionClient,
  yahooSymbol: string,
  interval: '1d' | '1wk',
  range: string,
  signal?: AbortSignal
): Promise<RealDcaPriceBar[]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${interval}&range=${encodeURIComponent(range)}&includeAdjustedClose=true`
  const resp = await sessionClient.fetch(url, {
    timeoutMs: 6_500,
    signal,
    headers: { Accept: 'application/json' }
  })
  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`HTTP_${resp.status}`)
  }
  return parseYahooHistoricalCloseBars(resp.json())
}

export async function fetchRealDcaHistoricalSeries(options: {
  sessionClient: QuoteSessionClient
  presetId: RealDcaPresetId
  years: RealDcaWindowYears
  frequency: RealDcaFrequency
  baseCurrency: CurrencyCode
  nowProvider?: () => Date
  signal?: AbortSignal
}): Promise<RealDcaSeriesResponse> {
  const nowIso = (options.nowProvider ?? (() => new Date()))().toISOString()
  const spec = REAL_DCA_PRESET_SPECS[options.presetId] ?? REAL_DCA_PRESET_SPECS.nasdaq100
  const interval: '1d' | '1wk' =
    options.frequency === 'daily_trading_day' || options.years <= 3 ? '1d' : '1wk'
  const range = `${options.years}y`
  const needsFx = spec.currency !== options.baseCurrency
  const fxPair = needsFx ? `${spec.currency}/${options.baseCurrency}` : null

  try {
    const bars = await fetchYahooSeries(
      options.sessionClient,
      spec.yahooSymbol,
      interval,
      range,
      options.signal
    )
    if (bars.length < 2) {
      return {
        ok: false,
        presetId: options.presetId,
        symbol: spec.yahooSymbol,
        benchmarkCurrency: spec.currency,
        baseCurrency: options.baseCurrency,
        interval,
        source: 'yahoo_v8',
        dataQuality: 'UNAVAILABLE',
        bars: [],
        fxBars: [],
        fxPair,
        unavailableReason: 'INSUFFICIENT_HISTORICAL_BARS',
        fetchedAt: nowIso
      }
    }

    let fxBars: RealDcaFxBar[] = []
    if (needsFx) {
      try {
        const directTicker = buildYahooFxTicker(spec.currency, options.baseCurrency)
        const directBars = await fetchYahooSeries(
          options.sessionClient,
          directTicker,
          interval,
          range,
          options.signal
        )
        if (directBars.length > 0) {
          fxBars = directBars.map((b) => ({ date: b.date, rate: b.close }))
        } else {
          // Try inverse pair (e.g. CNY->USD via CNY=X inverted)
          const inverseTicker = buildYahooFxTicker(options.baseCurrency, spec.currency)
          const invBars = await fetchYahooSeries(
            options.sessionClient,
            inverseTicker,
            interval,
            range,
            options.signal
          )
          fxBars = invBars
            .filter((b) => b.close > 0)
            .map((b) => ({ date: b.date, rate: 1 / b.close }))
        }
      } catch {
        fxBars = []
      }

      if (fxBars.length === 0) {
        return {
          ok: false,
          presetId: options.presetId,
          symbol: spec.yahooSymbol,
          benchmarkCurrency: spec.currency,
          baseCurrency: options.baseCurrency,
          interval,
          source: 'yahoo_v8',
          dataQuality: 'UNAVAILABLE',
          bars: [],
          fxBars: [],
          fxPair,
          unavailableReason: `MISSING_HISTORICAL_FX:${fxPair}`,
          fetchedAt: nowIso
        }
      }
    }

    return {
      ok: true,
      presetId: options.presetId,
      symbol: spec.yahooSymbol,
      benchmarkCurrency: spec.currency,
      baseCurrency: options.baseCurrency,
      interval,
      source: 'yahoo_v8',
      dataQuality: 'CONFIRMED',
      bars,
      fxBars,
      fxPair,
      unavailableReason: null,
      fetchedAt: nowIso
    }
  } catch (err) {
    return {
      ok: false,
      presetId: options.presetId,
      symbol: spec.yahooSymbol,
      benchmarkCurrency: spec.currency,
      baseCurrency: options.baseCurrency,
      interval,
      source: 'yahoo_v8',
      dataQuality: 'UNAVAILABLE',
      bars: [],
      fxBars: [],
      fxPair,
      unavailableReason: err instanceof Error ? err.message : 'HISTORICAL_SERIES_UNAVAILABLE',
      fetchedAt: nowIso
    }
  }
}
