import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  BarChart2,
  LineChart,
  Plus,
  RefreshCw,
  TrendingUp
} from 'lucide-react'
import type { AssetRecord, CurrencyCode, Market, OhlcvBarRecord } from '@shared/types/domain'
import { PRICE_SCALE } from '@shared/engine/money'
import { computeTechnicalIndicators } from '@shared/engine/technicalIndicators'
import { useLedgerText } from '@renderer/i18n'
import { useAppStore } from '../../stores/useAppStore'
import type {
  GildstepPublicKlineBar,
  GildstepPublicKlineResponse,
  GildstepSymbolSearchItem,
  PublicKlineInterval
} from '../../types/gildstepMarket'
import { Badge } from '../common/Badge'
import { SymbolSearchCombobox } from '../common/SymbolSearchCombobox'

export interface PublicKlineTarget {
  symbol: string
  name: string
  market: Market
  currency: CurrencyCode
  assetId?: string
  instrumentType?: string
  exchange?: string
  instrumentIdentityKey?: string
}

function stripSymbolVenueDecorators(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/^\^/, '')
    .replace(/^(SH|SZ|BJ)(?=\d{6}$)/, '')
    .replace(/\.(SS|SH|SZ|BJ|HK|US)$/i, '')
}

export function doesPublicKlineResponseMatchTarget(
  data: GildstepPublicKlineResponse | null,
  target: PublicKlineTarget,
  effectiveInterval: PublicKlineInterval
): boolean {
  if (!data) return false
  if (data.interval !== effectiveInterval) return false
  if (data.market !== target.market) return false

  const targetIsIndex = target.instrumentType === 'INDEX' || target.symbol.trim().startsWith('^')
  if (typeof data.isIndex === 'boolean' && data.isIndex !== targetIsIndex) {
    return false
  }

  const targetRaw = target.symbol.trim().toUpperCase()
  const respCandidates = [data.symbol, data.canonicalSymbol]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map((s) => s.trim().toUpperCase())

  if (respCandidates.includes(targetRaw)) return true

  const targetCore = stripSymbolVenueDecorators(targetRaw)
  return respCandidates.some((cand) => stripSymbolVenueDecorators(cand) === targetCore)
}

export interface PublicQuoteAndKlineWorkbenchProps {
  initialTarget?: PublicKlineTarget | null
  initialInterval?: PublicKlineInterval
  /** Optional deterministic initial payload (used in tests or SSR previews). */
  initialData?: GildstepPublicKlineResponse | null
}

const INTERVAL_OPTIONS: readonly PublicKlineInterval[] = [
  '5m',
  '15m',
  '30m',
  '1d',
  '1w',
  '1mo'
] as const

type PublicLookbackRange = '30d' | '60d' | '200d' | '250d' | 'all'
type PublicSubChartMode = 'vol' | 'macd' | 'rsi' | 'kdj'
type PublicExtraMaKey = 'ma10' | 'ma30' | 'ma60' | 'ma200' | 'ma250'

const PUBLIC_EXTRA_MA_SPECS: readonly { key: PublicExtraMaKey; label: string; color: string }[] = [
  { key: 'ma10', label: 'MA10', color: '#38BDF8' },
  { key: 'ma30', label: 'MA30', color: '#A78BFA' },
  { key: 'ma60', label: 'MA60', color: '#F59E0B' },
  { key: 'ma200', label: 'MA200', color: '#EC4899' },
  { key: 'ma250', label: 'MA250', color: '#10B981' }
]

const PUBLIC_LOOKBACK_OPTIONS: readonly { id: PublicLookbackRange; bars: number | null; labelKey: string }[] = [
  { id: '30d', bars: 30, labelKey: 'v1:r7.kline.range30d' },
  { id: '60d', bars: 60, labelKey: 'v1:r7.kline.range60d' },
  { id: '200d', bars: 200, labelKey: 'v1:r7.kline.range200d' },
  { id: '250d', bars: 250, labelKey: 'v1:r7.kline.range250d' },
  { id: 'all', bars: null, labelKey: 'v1:r7.kline.rangeAll' }
]

const PUBLIC_SUBCHART_OPTIONS: readonly { id: PublicSubChartMode; labelKey: string }[] = [
  { id: 'vol', labelKey: 'v1:r7.kline.subVol' },
  { id: 'macd', labelKey: 'v1:r7.kline.subMacd' },
  { id: 'rsi', labelKey: 'v1:r7.kline.subRsi' },
  { id: 'kdj', labelKey: 'v1:r7.kline.subKdj' }
]

const INDEX_CODE_TO_TARGET_SPEC: Readonly<
  Record<
    string,
    { symbol: string; market: Market; currency: CurrencyCode; instrumentType?: string; exchange?: string }
  >
> = {
  CSI300: { symbol: '000300.SS', market: 'CN_A', currency: 'CNY', instrumentType: 'INDEX', exchange: 'SH' },
  SSE: { symbol: '000001.SS', market: 'CN_A', currency: 'CNY', instrumentType: 'INDEX', exchange: 'SH' },
  HSI: { symbol: '^HSI', market: 'HK', currency: 'HKD', instrumentType: 'INDEX', exchange: 'HKEX' },
  HSTECH: { symbol: 'HSTECH.HK', market: 'HK', currency: 'HKD', instrumentType: 'INDEX', exchange: 'HKEX' },
  SP500: { symbol: '^GSPC', market: 'US', currency: 'USD', instrumentType: 'INDEX', exchange: 'INDEX' },
  NDX100: { symbol: '^NDX', market: 'US', currency: 'USD', instrumentType: 'INDEX', exchange: 'INDEX' },
  N225: { symbol: '^N225', market: 'JP', currency: 'JPY', instrumentType: 'INDEX', exchange: 'TSE' },
  GOLD_INTL: { symbol: 'XAUUSD', market: 'GOLD_INTL', currency: 'USD', instrumentType: 'commodity' }
}

function formatNumberCompact(val: number | null | undefined, decimals = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--'
  const abs = Math.abs(val)
  const useDec = abs > 0 && abs < 10 ? Math.max(decimals, 4) : decimals
  return val.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(2, useDec),
    maximumFractionDigits: useDec
  })
}

function formatScaledQuotePrice(
  scaled: number | null | undefined,
  market?: Market
): string {
  if (scaled === null || scaled === undefined || !Number.isFinite(scaled) || scaled <= 0) {
    return '--'
  }
  const value = scaled / PRICE_SCALE
  const decimals = market === 'CN_OTC_FUND' || value < 10 ? 4 : 2
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  })
}

function formatVolumeReadable(vol: number | null | undefined): string {
  if (vol === null || vol === undefined || !Number.isFinite(vol) || vol < 0) return '--'
  if (vol >= 1_000_000_000) return `${(vol / 1_000_000_000).toFixed(2)}B`
  if (vol >= 1_000_000) return `${(vol / 1_000_000).toFixed(2)}M`
  if (vol >= 10_000) return `${(vol / 1_000).toFixed(1)}K`
  return Math.round(vol).toLocaleString('en-US')
}

function computeMaSeries(bars: readonly GildstepPublicKlineBar[], period: number): Array<number | null> {
  const out: Array<number | null> = []
  let rolling = 0
  for (let i = 0; i < bars.length; i += 1) {
    rolling += bars[i].close
    if (i >= period) {
      rolling -= bars[i - period].close
    }
    out.push(i >= period - 1 ? rolling / period : null)
  }
  return out
}

const KLINE_MA_PREFS_KEY = 'gildstep.kline.maPrefs.v1'
function loadKlineMaPrefs(): { showMa5: boolean; showMa20: boolean } {
  if (typeof window === 'undefined') return { showMa5: true, showMa20: true }
  try {
    const raw = window.localStorage.getItem(KLINE_MA_PREFS_KEY)
    if (!raw) return { showMa5: true, showMa20: true }
    const p = JSON.parse(raw) as Partial<{ showMa5: boolean; showMa20: boolean }>
    return {
      showMa5: typeof p.showMa5 === 'boolean' ? p.showMa5 : true,
      showMa20: typeof p.showMa20 === 'boolean' ? p.showMa20 : true
    }
  } catch {
    return { showMa5: true, showMa20: true }
  }
}
function persistKlineMaPrefs(prefs: { showMa5: boolean; showMa20: boolean }): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(KLINE_MA_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // ignore storage errors
  }
}

export function PublicQuoteAndKlineWorkbench({
  initialTarget = null,
  initialInterval = '1d',
  initialData = null
}: PublicQuoteAndKlineWorkbenchProps) {
  const { t } = useTranslation('v1')
  const ledgerText = useLedgerText()
  const assets = useAppStore((s) => s.assets)
  const positions = useAppStore((s) => s.positions)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const focusGlobalIndexCode = useAppStore((s) => s.focusGlobalIndexCode)
  const setFocusGlobalIndexCode = useAppStore((s) => s.setFocusGlobalIndexCode)
  const openTransactionWithPrefill = useAppStore((s) => s.openTransactionWithPrefill)

  const benchmarkChips = useMemo<PublicKlineTarget[]>(
    () => [
      { symbol: '000300.SS', name: t('publicKline.benchmarkCsi300'), market: 'CN_A', currency: 'CNY', instrumentType: 'INDEX', exchange: 'SH' },
      { symbol: '000001.SS', name: t('publicKline.benchmarkSse'), market: 'CN_A', currency: 'CNY', instrumentType: 'INDEX', exchange: 'SH' },
      { symbol: '^HSI', name: t('publicKline.benchmarkHsi'), market: 'HK', currency: 'HKD', instrumentType: 'INDEX', exchange: 'HKEX' },
      { symbol: '^GSPC', name: t('publicKline.benchmarkSp500'), market: 'US', currency: 'USD', instrumentType: 'INDEX' },
      { symbol: '^NDX', name: t('publicKline.benchmarkNdx100'), market: 'US', currency: 'USD', instrumentType: 'INDEX' },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', market: 'US', currency: 'USD', instrumentType: 'stock' },
      { symbol: 'AAPL', name: 'Apple Inc.', market: 'US', currency: 'USD', instrumentType: 'stock' },
      { symbol: '600519', name: t('publicKline.benchmarkMaotai'), market: 'CN_A', currency: 'CNY', instrumentType: 'stock' },
      { symbol: '510300', name: t('publicKline.benchmarkCsi300Etf'), market: 'CN_ETF', currency: 'CNY', instrumentType: 'etf' },
      { symbol: '00700', name: t('publicKline.benchmarkTencent'), market: 'HK', currency: 'HKD', instrumentType: 'stock' }
    ],
    [t]
  )

  const holdingChips = useMemo<PublicKlineTarget[]>(() => {
    const seen = new Set<string>()
    const list: PublicKlineTarget[] = []
    for (const pos of positions) {
      if (pos.quantityScaled <= 0) continue
      const key = `${pos.asset.market}:${pos.asset.symbol.toUpperCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      list.push({
        symbol: pos.asset.symbol,
        name: ledgerText(pos.asset.name),
        market: pos.asset.market,
        currency: pos.asset.currency,
        assetId: pos.assetId
      })
      if (list.length >= 8) break
    }
    return list
  }, [ledgerText, positions])

  const defaultTarget = useMemo<PublicKlineTarget>(() => {
    if (initialTarget) return initialTarget
    if (holdingChips.length > 0) return holdingChips[0]
    return benchmarkChips[5] // NVIDIA Corp. (US)
  }, [benchmarkChips, holdingChips, initialTarget])

  const [target, setTarget] = useState<PublicKlineTarget>(defaultTarget)
  const [interval, setInterval] = useState<PublicKlineInterval>(initialInterval)
  const [chartMode, setChartMode] = useState<'candles' | 'line'>('candles')
  const [showMa5, setShowMa5] = useState<boolean>(() => loadKlineMaPrefs().showMa5)
  const [showMa20, setShowMa20] = useState<boolean>(() => loadKlineMaPrefs().showMa20)
  const [data, setData] = useState<GildstepPublicKlineResponse | null>(initialData)
  const [loading, setLoading] = useState(false)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const fetchSeqRef = useRef(0)

  const toggleMa5 = () => {
    setShowMa5((prev) => {
      const next = !prev
      persistKlineMaPrefs({ showMa5: next, showMa20 })
      return next
    })
  }

  const toggleMa20 = () => {
    setShowMa20((prev) => {
      const next = !prev
      persistKlineMaPrefs({ showMa5, showMa20: next })
      return next
    })
  }

  const [extraMaOn, setExtraMaOn] = useState<Record<PublicExtraMaKey, boolean>>({
    ma10: false,
    ma30: false,
    ma60: false,
    ma200: false,
    ma250: false
  })
  const [showBoll, setShowBoll] = useState(false)
  const [lookbackRange, setLookbackRange] = useState<PublicLookbackRange>('all')
  const [panOffset, setPanOffset] = useState(0)
  const [subChartMode, setSubChartMode] = useState<PublicSubChartMode>('vol')

  // Sync external initialTarget updates (e.g. clicking K-line button on a holding row)
  useEffect(() => {
    if (!initialTarget) return
    setTarget(initialTarget)
  }, [initialTarget])

  // Sync index click from WorkspaceContextHeader (CSI300 / SP500 / HSI / NDX100 / etc.)
  useEffect(() => {
    if (!focusGlobalIndexCode) return
    const code = focusGlobalIndexCode.toUpperCase()
    const spec = INDEX_CODE_TO_TARGET_SPEC[code]
    if (spec) {
      const label =
        code === 'CSI300'
          ? t('publicKline.benchmarkCsi300')
          : code === 'SSE'
            ? t('publicKline.benchmarkSse')
            : code === 'HSI'
              ? t('publicKline.benchmarkHsi')
              : code === 'HSTECH'
                ? t('wavec.dca.presetHstech')
                : code === 'SP500'
                  ? t('publicKline.benchmarkSp500')
                  : code === 'NDX100'
                    ? t('publicKline.benchmarkNdx100')
                    : code === 'GOLD_INTL'
                      ? t('wavec.dca.presetGold')
                      : 'Nikkei 225'
      setTarget({
        symbol: spec.symbol,
        name: label,
        market: spec.market,
        currency: spec.currency,
        instrumentType: spec.instrumentType,
        exchange: spec.exchange
      })
      setFocusGlobalIndexCode?.(null)
    }
  }, [focusGlobalIndexCode, setFocusGlobalIndexCode, t])

  const isOtcFundTarget = target.market === 'CN_OTC_FUND'
  const effectiveInterval: PublicKlineInterval =
    isOtcFundTarget && (interval === '5m' || interval === '15m' || interval === '30m')
      ? '1d'
      : interval

  useEffect(() => {
    if (isOtcFundTarget && (interval === '5m' || interval === '15m' || interval === '30m')) {
      setInterval('1d')
    }
  }, [interval, isOtcFundTarget])

  const loadKline = useCallback(
    async (reqTarget: PublicKlineTarget, reqInterval: PublicKlineInterval) => {
      const fetchFn = window.gildstepMarket?.fetchPublicKline
      if (typeof fetchFn !== 'function') return
      const seq = ++fetchSeqRef.current
      setLoading(true)
      setHoverIdx(null)
      setData((prev) =>
        doesPublicKlineResponseMatchTarget(prev, reqTarget, reqInterval) ? prev : null
      )
      try {
        const res = await fetchFn({
          symbol: reqTarget.symbol,
          market: reqTarget.market,
          interval: reqInterval,
          limit: 360,
          currency: reqTarget.currency,
          instrumentType: reqTarget.instrumentType,
          exchange: reqTarget.exchange,
          instrumentIdentityKey: reqTarget.instrumentIdentityKey
        })
        if (seq !== fetchSeqRef.current) return
        if (res && res.ok && res.data) {
          setData(res.data)
        } else {
          setData(null)
        }
      } catch {
        if (seq === fetchSeqRef.current) {
          setData(null)
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false)
        }
      }
    },
    []
  )

  useEffect(() => {
    if (
      initialData &&
      target.symbol === defaultTarget.symbol &&
      effectiveInterval === initialInterval
    ) {
      return
    }
    void loadKline(target, effectiveInterval)
  }, [defaultTarget.symbol, effectiveInterval, initialData, initialInterval, loadKline, target])

  const formatSourceBadge = (source: string | undefined, isOfficialBroker: boolean | undefined): string => {
    if (source === 'schwab_official') return t('tradeCalc.sourceSchwab')
    if (source === 'ibkr_official') return t('tradeCalc.sourceIbkr')
    if (source === 'yahoo_v8' || source === 'yahoo_v8_query2') return t('tradeCalc.sourcePublicYahoo')
    if (source === 'eastmoney_push2') return t('tradeCalc.sourcePublicEastmoney')
    if (source === 'eastmoney_otc_nav') return t('tradeCalc.sourcePublicNav')
    if (source === 'tencent_qt') return t('tradeCalc.sourcePublicTencent')
    return isOfficialBroker ? t('tradeCalc.sourceSchwab') : t('tradeCalc.sourcePublic')
  }

  const intervalLabel = (iv: PublicKlineInterval): string => {
    switch (iv) {
      case '5m':
        return t('publicKline.interval5m')
      case '15m':
        return t('publicKline.interval15m')
      case '30m':
        return t('publicKline.interval30m')
      case '1d':
        return t('publicKline.interval1d')
      case '1w':
        return t('publicKline.interval1w')
      case '1mo':
        return t('publicKline.interval1mo')
    }
  }

  // Strictly guard against stale previous-symbol OR previous-interval data leaking into chart or trade prefill
  const activeData = doesPublicKlineResponseMatchTarget(data, target, effectiveInterval)
    ? data
    : null

  // Compute ALL technical indicators (MA5..MA250, BOLL, MACD, RSI, KDJ) on full 360D+ history BEFORE lookback/pan slicing!
  const allBars = activeData?.bars ?? []
  const fullMa5 = useMemo(() => computeMaSeries(allBars, 5), [allBars])
  const fullMa20 = useMemo(() => computeMaSeries(allBars, 20), [allBars])
  const fullIndicatorSeries = useMemo(() => {
    if (allBars.length === 0) return []
    const ohlcv: OhlcvBarRecord[] = allBars.map((b, idx) => ({
      market: target.market,
      symbol: target.symbol,
      adjMode: 'qfq',
      barDate: b.timestamp || `${b.dateLabel}-${idx}`,
      openScaled: Math.round(b.open * PRICE_SCALE),
      highScaled: Math.round(b.high * PRICE_SCALE),
      lowScaled: Math.round(b.low * PRICE_SCALE),
      closeScaled: Math.round(b.close * PRICE_SCALE),
      adjCloseScaled: null,
      volume: b.volume,
      turnoverMinor: null,
      currency: target.currency,
      source: data?.source ?? 'public',
      fetchedAt: data?.fetchedAt ?? ''
    }))
    return computeTechnicalIndicators({
      symbol: target.symbol,
      market: target.market,
      bars: ohlcv
    }).series
  }, [allBars, data?.fetchedAt, data?.source, target.currency, target.market, target.symbol])

  const lookbackCount = useMemo(() => {
    const opt = PUBLIC_LOOKBACK_OPTIONS.find((o) => o.id === lookbackRange)
    return opt?.bars ?? null
  }, [lookbackRange])

  const sliceWindow = useMemo(() => {
    if (lookbackCount === null || allBars.length <= lookbackCount) {
      return { start: 0, end: allBars.length }
    }
    const maxOffset = Math.max(0, allBars.length - lookbackCount)
    const safeOffset = Math.max(0, Math.min(maxOffset, panOffset))
    const end = allBars.length - safeOffset
    const start = Math.max(0, end - lookbackCount)
    return { start, end }
  }, [allBars.length, lookbackCount, panOffset])

  const bars = useMemo(() => allBars.slice(sliceWindow.start, sliceWindow.end), [allBars, sliceWindow])
  const ma5 = useMemo(() => fullMa5.slice(sliceWindow.start, sliceWindow.end), [fullMa5, sliceWindow])
  const ma20 = useMemo(() => fullMa20.slice(sliceWindow.start, sliceWindow.end), [fullMa20, sliceWindow])
  const indicatorSlice = useMemo(
    () => fullIndicatorSeries.slice(sliceWindow.start, sliceWindow.end),
    [fullIndicatorSeries, sliceWindow]
  )
  const summary = activeData?.quoteSummary ?? null
  const displayCurrency = activeData?.currency ?? target.currency
  const changePct = summary?.changePct ?? null
  const lastPrice =
    summary?.lastPriceScaled && summary.lastPriceScaled > 0
      ? summary.lastPriceScaled / PRICE_SCALE
      : bars.length > 0
        ? bars[bars.length - 1].close
        : null
  const prevClose =
    summary?.prevCloseScaled && summary.prevCloseScaled > 0
      ? summary.prevCloseScaled / PRICE_SCALE
      : null
  const changeAmount =
    lastPrice !== null && prevClose !== null && prevClose > 0 ? lastPrice - prevClose : null

  const pnlToneColor =
    changePct === null || changePct === 0
      ? 'var(--ink-secondary)'
      : changePct > 0
        ? 'var(--pnl-up)'
        : 'var(--pnl-down)'

  const activeHoverIdx =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < bars.length
      ? hoverIdx
      : bars.length > 0
        ? bars.length - 1
        : null
  const activeHoverBar = activeHoverIdx !== null ? bars[activeHoverIdx] : null
  const activeMa5Val = activeHoverIdx !== null ? ma5[activeHoverIdx] : null
  const activeMa20Val = activeHoverIdx !== null ? ma20[activeHoverIdx] : null
  const activeIndicatorPt = activeHoverIdx !== null ? (indicatorSlice[activeHoverIdx] ?? null) : null
  const isFuturesRef = /=(?:F)$/i.test(target.symbol.trim())

  // Chart geometry constants (crisp responsive SVG viewBox)
  const SVG_W = 880
  const SVG_H = 344
  const PAD_L = 14
  const PAD_R = 68
  const PRICE_TOP = 18
  const PRICE_BOTTOM = 236
  const VOL_TOP = 252
  const VOL_BOTTOM = 314
  const PLOT_W = SVG_W - PAD_L - PAD_R

  const chartStats = useMemo(() => {
    if (bars.length === 0) return null
    let minP = Number.POSITIVE_INFINITY
    let maxP = Number.NEGATIVE_INFINITY
    let maxVol = 0
    for (let i = 0; i < bars.length; i += 1) {
      const b = bars[i]
      if (b.low < minP) minP = b.low
      if (b.high > maxP) maxP = b.high
      const m5 = showMa5 ? ma5[i] : null
      const m20 = showMa20 ? ma20[i] : null
      if (m5 !== null) {
        if (m5 < minP) minP = m5
        if (m5 > maxP) maxP = m5
      }
      if (m20 !== null) {
        if (m20 < minP) minP = m20
        if (m20 > maxP) maxP = m20
      }
      const ind = indicatorSlice[i]
      if (ind) {
        for (const spec of PUBLIC_EXTRA_MA_SPECS) {
          if (!extraMaOn[spec.key]) continue
          const v = ind[spec.key]
          if (v !== null && v !== undefined && Number.isFinite(v)) {
            if (v < minP) minP = v
            if (v > maxP) maxP = v
          }
        }
        if (showBoll) {
          if (ind.bollLower !== null && Number.isFinite(ind.bollLower) && ind.bollLower < minP) {
            minP = ind.bollLower
          }
          if (ind.bollUpper !== null && Number.isFinite(ind.bollUpper) && ind.bollUpper > maxP) {
            maxP = ind.bollUpper
          }
        }
      }
      if (b.volume !== null && b.volume > maxVol) {
        maxVol = b.volume
      }
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP)) return null
    const spread = maxP - minP
    const pad = spread > 0 ? spread * 0.08 : Math.max(maxP * 0.02, 0.01)
    let macdAbsMax = 0
    for (const ind of indicatorSlice) {
      for (const v of [ind.macdDif, ind.macdDea, ind.macdHist]) {
        if (v !== null && Number.isFinite(v)) {
          macdAbsMax = Math.max(macdAbsMax, Math.abs(v))
        }
      }
    }
    return {
      minP: Math.max(0, minP - pad),
      maxP: maxP + pad,
      maxVol,
      macdMax: macdAbsMax > 0 ? macdAbsMax * 1.12 : 1
    }
  }, [bars, extraMaOn, indicatorSlice, ma20, ma5, showBoll, showMa20, showMa5])

  const xForIndex = (idx: number): number => {
    if (bars.length <= 1) return PAD_L + PLOT_W / 2
    const step = PLOT_W / bars.length
    return PAD_L + step * (idx + 0.5)
  }

  const yForPrice = (price: number): number => {
    if (!chartStats || chartStats.maxP <= chartStats.minP) return (PRICE_TOP + PRICE_BOTTOM) / 2
    const ratio = (chartStats.maxP - price) / (chartStats.maxP - chartStats.minP)
    return PRICE_TOP + ratio * (PRICE_BOTTOM - PRICE_TOP)
  }

  const buildPolylinePoints = (values: ReadonlyArray<number | null>): string => {
    const pts: string[] = []
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i]
      if (v === null || !Number.isFinite(v)) continue
      pts.push(`${xForIndex(i).toFixed(1)},${yForPrice(v).toFixed(1)}`)
    }
    return pts.join(' ')
  }

  const handleSelectExistingAsset = (ast: AssetRecord) => {
    setTarget({
      symbol: ast.symbol,
      name: ledgerText(ast.name),
      market: ast.market,
      currency: ast.currency,
      assetId: ast.id
    })
  }

  const handleSelectCandidate = (cand: GildstepSymbolSearchItem) => {
    setTarget({
      symbol: cand.symbol,
      name: cand.name,
      market: cand.market,
      currency: cand.currency,
      assetId: cand.localAssetId
    })
  }

  const isNonTradableBenchmark =
    target.instrumentType === 'INDEX' ||
    target.symbol.trim().startsWith('^') ||
    activeData?.isIndex === true ||
    isFuturesRef

  const isLocalCustomHoldingTarget = Boolean(
    target.assetId ||
      assets.some(
        (a) =>
          a.symbol.trim().toUpperCase() === target.symbol.trim().toUpperCase() &&
          a.market === target.market
      )
  )
  const safeTargetDisplayName =
    privacyBlur && isLocalCustomHoldingTarget ? target.symbol : target.name

  const handleRecordTrade = () => {
    if (isNonTradableBenchmark) return
    openTransactionWithPrefill({
      assetId: target.assetId,
      symbol: target.symbol,
      name: safeTargetDisplayName,
      market: target.market,
      currency: displayCurrency,
      unitPriceScaled: summary?.lastPriceScaled ?? null,
      eventType: 'BUY'
    })
  }

  const candleWidth = bars.length > 0 ? Math.max(2, Math.min(12, (PLOT_W / bars.length) * 0.66)) : 6
  const xAxisTickIndices = useMemo(() => {
    if (bars.length === 0) return []
    if (bars.length <= 5) return bars.map((_, i) => i)
    const picks = new Set<number>([
      0,
      Math.floor((bars.length - 1) * 0.25),
      Math.floor((bars.length - 1) * 0.5),
      Math.floor((bars.length - 1) * 0.75),
      bars.length - 1
    ])
    return Array.from(picks).sort((a, b) => a - b)
  }, [bars])

  return (
    <section
      data-testid="public-quote-kline-workbench"
      className="flex flex-col gap-3.5"
    >
      {/* Top Selector & Quick Chips Panel */}
      <div className="fv-panel flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <TrendingUp size={15} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <h2 className="m-0 text-[14.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('publicKline.title')}
              </h2>
              <Badge tone={data?.isOfficialBroker ? 'accent' : 'ok'}>
                <span data-testid="public-kline-source-badge">
                  {formatSourceBadge(data?.source, data?.isOfficialBroker)}
                </span>
              </Badge>
            </div>
            <p className="mt-1 mb-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              {t('publicKline.subtitle')}
            </p>
          </div>

          <div className="w-full sm:w-[320px]">
            <SymbolSearchCombobox
              id="public-kline-symbol-search"
              assets={privacyBlur ? [] : assets}
              selectedAssetId={privacyBlur ? '' : (target.assetId ?? '')}
              selectedCandidate={
                !privacyBlur && target.assetId
                  ? null
                  : {
                      symbol: target.symbol,
                      name: safeTargetDisplayName,
                      market: target.market,
                      exchange: target.market,
                      assetClass: 'equity_us',
                      currency: target.currency,
                      pinyinFull: '',
                      pinyinInitials: '',
                      isLocalHolding: false,
                      isOnlineResult: false
                    }
              }
              privacyBlur={privacyBlur}
              onSelectExistingAsset={handleSelectExistingAsset}
              onSelectCandidate={handleSelectCandidate}
              onClear={() => setTarget(benchmarkChips[5])}
            />
          </div>
        </div>

        {/* Quick Chips: User Holdings (strictly hidden under privacyBlur) + Global Benchmarks / Flagships */}
        <div className="flex flex-col gap-2">
          {!privacyBlur && holdingChips.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                {t('publicKline.quickChipsHoldings')}:
              </span>
              {holdingChips.map((chip) => {
                const active =
                  chip.symbol.toUpperCase() === target.symbol.toUpperCase() &&
                  chip.market === target.market
                return (
                  <button
                    key={`hold:${chip.market}:${chip.symbol}`}
                    type="button"
                    data-testid={`public-kline-chip-${chip.symbol}`}
                    onClick={() => setTarget(chip)}
                    className="rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                      color: active ? 'var(--accent)' : 'var(--ink-secondary)'
                    }}
                  >
                    <span className="font-mono-num">{chip.symbol}</span>{' '}
                    <span className="opacity-85">{chip.name}</span>
                  </button>
                )
              })}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('publicKline.quickChipsBenchmarks')}:
            </span>
            {benchmarkChips.map((chip) => {
              const active =
                chip.symbol.toUpperCase() === target.symbol.toUpperCase() &&
                chip.market === target.market
              return (
                <button
                  key={`bm:${chip.market}:${chip.symbol}`}
                  type="button"
                  data-testid={`public-kline-chip-${chip.symbol.replace('^', '')}`}
                  onClick={() => setTarget(chip)}
                  className="rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                    color: active ? 'var(--accent)' : 'var(--ink-secondary)'
                  }}
                >
                  <span>{chip.name}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* Live Quote Header + Multi-Timeframe Chart Panel */}
      <div className="fv-panel flex flex-col gap-3.5 p-4">
        {/* Hero Quote Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--border-hairline)' }}>
          <div className="flex flex-wrap items-baseline gap-3">
            <div className="flex items-center gap-2">
              <span
                data-testid="public-kline-target-name"
                className="text-[16px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {safeTargetDisplayName}
              </span>
              <span
                className="rounded px-1.5 py-0.5 font-mono text-[11.5px] font-medium"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}
              >
                {target.symbol} · {t(`v1:r6.marketLabels.${target.market}`, { defaultValue: target.market })}
              </span>
              {isFuturesRef ? (
                <Badge tone="warn">{t('v1:r7.kline.futuresReferenceBadge')}</Badge>
              ) : null}
            </div>

            <div className="flex items-baseline gap-2.5">
              <span
                data-testid="public-kline-last-price"
                className="font-mono-num text-[24px] font-bold tracking-[-0.02em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                {displayCurrency}{' '}
                {summary?.lastPriceScaled
                  ? formatScaledQuotePrice(summary.lastPriceScaled, target.market)
                  : formatNumberCompact(lastPrice)}
              </span>
              {changePct !== null ? (
                <span
                  data-testid="public-kline-change-pct"
                  className="font-mono-num text-[13px] font-semibold"
                  style={{ color: pnlToneColor }}
                >
                  {changeAmount !== null
                    ? `${changeAmount > 0 ? '+' : ''}${formatNumberCompact(changeAmount)} (`
                    : ''}
                  {`${changePct > 0 ? '+' : ''}${changePct.toFixed(2)}%`}
                  {changeAmount !== null ? ')' : ''}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="public-kline-refresh-btn"
              disabled={loading}
              onClick={() => void loadKline(target, interval)}
              className="fv-btn !h-8 !px-2.5 !text-[12px]"
            >
              <RefreshCw size={13} strokeWidth={1.85} className={loading ? 'fv-spin' : ''} />
              <span>{t('publicKline.refreshBtn')}</span>
            </button>
            {!isNonTradableBenchmark ? (
              <button
                type="button"
                data-testid="public-kline-record-btn"
                onClick={handleRecordTrade}
                className="fv-btn fv-btn-primary !h-8 !px-3 !text-[12px]"
              >
                <Plus size={13.5} strokeWidth={2} />
                <span>{t('publicKline.recordTradeBtn')}</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* 6-Metric Quote Strip */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {[
            {
              label: t('publicKline.metricOpen'),
              value: formatScaledQuotePrice(summary?.openScaled, target.market)
            },
            {
              label: t('publicKline.metricHigh'),
              value: formatScaledQuotePrice(summary?.highScaled, target.market)
            },
            {
              label: t('publicKline.metricLow'),
              value: formatScaledQuotePrice(summary?.lowScaled, target.market)
            },
            {
              label: t('publicKline.metricPrevClose'),
              value: formatScaledQuotePrice(summary?.prevCloseScaled, target.market)
            },
            {
              label: t('publicKline.metricVolume'),
              value: formatVolumeReadable(summary?.volume)
            },
            {
              label: t('publicKline.metricWeek52'),
              value:
                summary?.week52LowScaled && summary?.week52HighScaled
                  ? `${formatScaledQuotePrice(summary.week52LowScaled, target.market)} – ${formatScaledQuotePrice(summary.week52HighScaled, target.market)}`
                  : '--'
            }
          ].map((item) => (
            <div
              key={item.label}
              className="flex flex-col gap-0.5 rounded-[8px] border px-2.5 py-2"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {item.label}
              </span>
              <span
                className="font-mono-num truncate text-[12.5px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {item.value}
              </span>
            </div>
          ))}
        </div>

        {/* Timeframe Selector, Style Toggle & OHLCV Hover Readout */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label={t('publicKline.intervalAria')}
              className="fv-segmented flex items-center gap-0.5 rounded-[8px] border p-0.5"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              {(isOtcFundTarget
                ? INTERVAL_OPTIONS.filter((iv) => iv === '1d' || iv === '1w' || iv === '1mo')
                : INTERVAL_OPTIONS
              ).map((iv) => (
                <button
                  key={iv}
                  type="button"
                  data-testid={`public-kline-interval-${iv}`}
                  aria-pressed={effectiveInterval === iv}
                  onClick={() => setInterval(iv)}
                  className="rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                  style={{
                    backgroundColor: effectiveInterval === iv ? 'var(--bg-surface)' : 'transparent',
                    color: effectiveInterval === iv ? 'var(--ink-primary)' : 'var(--ink-muted)'
                  }}
                >
                  {intervalLabel(iv)}
                </button>
              ))}
            </div>

            <div
              role="group"
              aria-label={t('publicKline.modeAria')}
              className="fv-segmented flex items-center gap-0.5 rounded-[8px] border p-0.5"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <button
                type="button"
                data-testid="public-kline-mode-candles"
                aria-pressed={chartMode === 'candles'}
                onClick={() => setChartMode('candles')}
                className="inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                style={{
                  backgroundColor: chartMode === 'candles' ? 'var(--bg-surface)' : 'transparent',
                  color: chartMode === 'candles' ? 'var(--ink-primary)' : 'var(--ink-muted)'
                }}
              >
                <BarChart2 size={12} strokeWidth={1.85} />
                <span>{t('publicKline.modeCandles')}</span>
              </button>
              <button
                type="button"
                data-testid="public-kline-mode-line"
                aria-pressed={chartMode === 'line'}
                onClick={() => setChartMode('line')}
                className="inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                style={{
                  backgroundColor: chartMode === 'line' ? 'var(--bg-surface)' : 'transparent',
                  color: chartMode === 'line' ? 'var(--ink-primary)' : 'var(--ink-muted)'
                }}
              >
                <LineChart size={12} strokeWidth={1.85} />
                <span>{t('publicKline.modeLine')}</span>
              </button>
            </div>
          </div>

          {/* Independent Clickable MA5..MA250, BOLL, Lookback & Sub-Chart Switcher */}
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] tabular-nums">
            <div className="fv-segmented" role="group">
              {PUBLIC_LOOKBACK_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`public-kline-range-${opt.id}`}
                  data-active={lookbackRange === opt.id ? 'true' : undefined}
                  aria-pressed={lookbackRange === opt.id}
                  onClick={() => {
                    setLookbackRange(opt.id)
                    setPanOffset(0)
                  }}
                  className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
                >
                  {t(opt.labelKey)}
                </button>
              ))}
            </div>
            {lookbackCount !== null && allBars.length > lookbackCount ? (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  data-testid="public-kline-pan-left"
                  title={t('v1:r7.kline.panLeft')}
                  onClick={() =>
                    setPanOffset((prev) =>
                      Math.min(
                        Math.max(0, allBars.length - lookbackCount),
                        prev + Math.max(5, Math.floor(lookbackCount / 4))
                      )
                    )
                  }
                  className="fv-btn !h-6 !px-1.5 !text-[10.5px]"
                >
                  &lt;
                </button>
                <button
                  type="button"
                  data-testid="public-kline-pan-right"
                  title={t('v1:r7.kline.panRight')}
                  disabled={panOffset === 0}
                  onClick={() =>
                    setPanOffset((prev) =>
                      Math.max(0, prev - Math.max(5, Math.floor(lookbackCount / 4)))
                    )
                  }
                  className="fv-btn !h-6 !px-1.5 !text-[10.5px]"
                >
                  &gt;
                </button>
              </div>
            ) : null}
            <div className="fv-segmented" role="group">
              {PUBLIC_SUBCHART_OPTIONS.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  data-testid={`public-kline-sub-${sub.id}`}
                  data-active={subChartMode === sub.id ? 'true' : undefined}
                  aria-pressed={subChartMode === sub.id}
                  onClick={() => setSubChartMode(sub.id)}
                  className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
                >
                  {t(sub.labelKey)}
                </button>
              ))}
            </div>
            <button
              type="button"
              data-testid="public-kline-toggle-ma5"
              aria-pressed={showMa5}
              onClick={toggleMa5}
              className="inline-flex h-6 items-center gap-1.5 rounded-full border px-2 font-mono text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: showMa5 ? 'rgba(214, 184, 114, 0.14)' : 'var(--bg-subtle)',
                borderColor: showMa5 ? '#D6B872' : 'var(--border-hairline)',
                color: showMa5 ? '#D6B872' : 'var(--ink-muted)'
              }}
            >
              <span className="inline-block h-0.5 w-2.5 rounded" style={{ backgroundColor: showMa5 ? '#D6B872' : 'var(--ink-muted)' }} />
              <span>{t('publicKline.ma5Legend')}</span>
              {showMa5 && activeMa5Val !== null ? (
                <span data-testid="public-kline-ma5-val">{formatNumberCompact(activeMa5Val)}</span>
              ) : null}
            </button>
            <button
              type="button"
              data-testid="public-kline-toggle-ma20"
              aria-pressed={showMa20}
              onClick={toggleMa20}
              className="inline-flex h-6 items-center gap-1.5 rounded-full border px-2 font-mono text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: showMa20 ? 'rgba(96, 165, 250, 0.14)' : 'var(--bg-subtle)',
                borderColor: showMa20 ? '#60A5FA' : 'var(--border-hairline)',
                color: showMa20 ? '#60A5FA' : 'var(--ink-muted)'
              }}
            >
              <span className="inline-block h-0.5 w-2.5 rounded" style={{ backgroundColor: showMa20 ? '#60A5FA' : 'var(--ink-muted)' }} />
              <span>{t('publicKline.ma20Legend')}</span>
              {showMa20 && activeMa20Val !== null ? (
                <span data-testid="public-kline-ma20-val">{formatNumberCompact(activeMa20Val)}</span>
              ) : null}
            </button>
            {PUBLIC_EXTRA_MA_SPECS.map((spec) => {
              const active = extraMaOn[spec.key]
              const val = activeIndicatorPt?.[spec.key] ?? null
              return (
                <button
                  key={spec.key}
                  type="button"
                  data-testid={`public-kline-toggle-${spec.key}`}
                  aria-pressed={active}
                  onClick={() =>
                    setExtraMaOn((prev) => ({ ...prev, [spec.key]: !prev[spec.key] }))
                  }
                  className="inline-flex h-6 items-center gap-1 rounded-full border px-2 font-mono text-[10.5px] font-medium transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    borderColor: active ? spec.color : 'var(--border-hairline)',
                    color: active ? spec.color : 'var(--ink-muted)'
                  }}
                >
                  <span>{spec.label}</span>
                  {active && val !== null ? <span>{formatNumberCompact(val)}</span> : null}
                </button>
              )
            })}
            <button
              type="button"
              data-testid="public-kline-toggle-boll"
              aria-pressed={showBoll}
              onClick={() => setShowBoll((v) => !v)}
              className="inline-flex h-6 items-center gap-1 rounded-full border px-2 font-mono text-[10.5px] font-medium transition-colors"
              style={{
                backgroundColor: showBoll ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                borderColor: showBoll ? 'var(--accent)' : 'var(--border-hairline)',
                color: showBoll ? 'var(--accent)' : 'var(--ink-muted)'
              }}
            >
              <span>{t('v1:r7.kline.boll')}</span>
            </button>
            {activeHoverBar ? (
              <span
                data-testid="public-kline-ohlcv-readout"
                className="font-mono-num flex flex-wrap items-center gap-2"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <span>
                  {t('publicKline.hoverDate')}: {activeHoverBar.dateLabel}
                </span>
                <span>
                  {t('publicKline.hoverOpen')} {formatNumberCompact(activeHoverBar.open)}
                </span>
                <span>
                  {t('publicKline.hoverHigh')} {formatNumberCompact(activeHoverBar.high)}
                </span>
                <span>
                  {t('publicKline.hoverLow')} {formatNumberCompact(activeHoverBar.low)}
                </span>
                <span>
                  {t('publicKline.hoverClose')} {formatNumberCompact(activeHoverBar.close)}
                </span>
                {activeHoverBar.volume !== null ? (
                  <span>
                    {t('publicKline.hoverVol')} {formatVolumeReadable(activeHoverBar.volume)}
                  </span>
                ) : null}
                {subChartMode === 'macd' && activeIndicatorPt ? (
                  <span>
                    MACD {formatNumberCompact(activeIndicatorPt.macdDif, 3)} /{' '}
                    {formatNumberCompact(activeIndicatorPt.macdDea, 3)}
                  </span>
                ) : subChartMode === 'rsi' && activeIndicatorPt ? (
                  <span>RSI14 {formatNumberCompact(activeIndicatorPt.rsi14, 1)}</span>
                ) : subChartMode === 'kdj' && activeIndicatorPt ? (
                  <span>
                    KDJ {formatNumberCompact(activeIndicatorPt.kdjK, 1)} /{' '}
                    {formatNumberCompact(activeIndicatorPt.kdjD, 1)} /{' '}
                    {formatNumberCompact(activeIndicatorPt.kdjJ, 1)}
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>
        </div>

        {/* Interactive SVG Candlestick / Trend Chart + Volume Histogram */}
        {loading && bars.length === 0 ? (
          <div
            className="flex h-[320px] items-center justify-center gap-2 rounded-[10px] border text-[12.5px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-muted)'
            }}
          >
            <RefreshCw size={14} strokeWidth={1.9} className="fv-spin" />
            <span>{t('publicKline.loading')}</span>
          </div>
        ) : bars.length === 0 || !chartStats ? (
          <div
            data-testid="public-kline-empty-state"
            className="flex h-[240px] flex-col items-center justify-center gap-2 rounded-[10px] border px-4 text-center text-[12.5px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-muted)'
            }}
          >
            <Activity size={18} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
            <span>{t('publicKline.emptyBars')}</span>
          </div>
        ) : (
          <div
            className="relative overflow-hidden rounded-[10px] border p-2"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <svg
              data-testid="public-kline-svg"
              viewBox={`0 0 ${SVG_W} ${SVG_H}`}
              className="block h-[332px] w-full select-none"
              onMouseLeave={() => setHoverIdx(null)}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                if (rect.width <= 0 || bars.length === 0) return
                const relX = ((e.clientX - rect.left) / rect.width) * SVG_W
                const normalized = (relX - PAD_L) / PLOT_W
                const idx = Math.max(
                  0,
                  Math.min(bars.length - 1, Math.floor(normalized * bars.length))
                )
                setHoverIdx(idx)
              }}
            >
              {/* Horizontal Price Gridlines + Right Y-Axis */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = PRICE_TOP + frac * (PRICE_BOTTOM - PRICE_TOP)
                const priceVal = chartStats.maxP - frac * (chartStats.maxP - chartStats.minP)
                return (
                  <g key={`grid-${frac}`}>
                    <line
                      x1={PAD_L}
                      x2={SVG_W - PAD_R}
                      y1={y}
                      y2={y}
                      stroke="var(--border-hairline)"
                      strokeDasharray="3 3"
                      strokeWidth={1}
                    />
                    <text
                      x={SVG_W - PAD_R + 6}
                      y={y + 3.5}
                      fontSize="10.5"
                      fill="var(--ink-muted)"
                      fontFamily="var(--font-mono)"
                    >
                      {formatNumberCompact(priceVal)}
                    </text>
                  </g>
                )
              })}

              {/* Divider between price pane and volume pane */}
              <line
                x1={PAD_L}
                x2={SVG_W - PAD_R}
                y1={VOL_TOP - 8}
                y2={VOL_TOP - 8}
                stroke="var(--border-hairline)"
                strokeWidth={1}
              />

              {/* Candles OR Line Mode */}
              {chartMode === 'candles' ? (
                bars.map((bar, i) => {
                  const x = xForIndex(i)
                  const isUp = bar.close >= bar.open
                  const color = isUp ? 'var(--pnl-up)' : 'var(--pnl-down)'
                  const yHigh = yForPrice(bar.high)
                  const yLow = yForPrice(bar.low)
                  const yOpen = yForPrice(bar.open)
                  const yClose = yForPrice(bar.close)
                  const bodyTop = Math.min(yOpen, yClose)
                  const bodyHeight = Math.max(1.5, Math.abs(yClose - yOpen))
                  return (
                    <g key={`c-${bar.timestamp}-${i}`}>
                      <line
                        x1={x}
                        x2={x}
                        y1={yHigh}
                        y2={yLow}
                        stroke={color}
                        strokeWidth={1.2}
                      />
                      <rect
                        x={x - candleWidth / 2}
                        y={bodyTop}
                        width={candleWidth}
                        height={bodyHeight}
                        fill={color}
                        rx={0.8}
                      />
                    </g>
                  )
                })
              ) : (
                <>
                  <polyline
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    points={buildPolylinePoints(bars.map((b) => b.close))}
                  />
                </>
              )}

              {/* Independent MA5, MA20, MA10/30/60/200/250 & BOLL(20,2) Overlays */}
              {showBoll && indicatorSlice.length > 1 ? (() => {
                const upperPts = buildPolylinePoints(indicatorSlice.map((p) => p.bollUpper))
                const midPts = buildPolylinePoints(indicatorSlice.map((p) => p.bollMid))
                const lowerPts = buildPolylinePoints(indicatorSlice.map((p) => p.bollLower))
                const bandUpper: string[] = []
                const bandLower: string[] = []
                for (let i = 0; i < indicatorSlice.length; i += 1) {
                  const u = indicatorSlice[i].bollUpper
                  const l = indicatorSlice[i].bollLower
                  if (u !== null && l !== null && Number.isFinite(u) && Number.isFinite(l)) {
                    const x = xForIndex(i).toFixed(1)
                    bandUpper.push(`${x},${yForPrice(u).toFixed(1)}`)
                    bandLower.push(`${x},${yForPrice(l).toFixed(1)}`)
                  }
                }
                const polyD = bandUpper.length >= 2 ? `M ${bandUpper.join(' L ')} L ${bandLower.reverse().join(' L ')} Z` : ''
                return (
                  <g data-testid="public-kline-boll-group">
                    {polyD ? <path d={polyD} fill="var(--accent)" fillOpacity={0.09} /> : null}
                    {upperPts ? <polyline fill="none" stroke="var(--accent)" strokeOpacity={0.65} strokeWidth={1} strokeDasharray="3 2" points={upperPts} /> : null}
                    {midPts ? <polyline fill="none" stroke="var(--accent)" strokeWidth={1.1} points={midPts} /> : null}
                    {lowerPts ? <polyline fill="none" stroke="var(--accent)" strokeOpacity={0.65} strokeWidth={1} strokeDasharray="3 2" points={lowerPts} /> : null}
                  </g>
                )
              })() : null}
              {showMa5 ? (
                <polyline
                  data-testid="public-kline-ma5-line"
                  fill="none"
                  stroke="#D6B872"
                  strokeWidth={1.25}
                  points={buildPolylinePoints(ma5)}
                />
              ) : null}
              {showMa20 ? (
                <polyline
                  data-testid="public-kline-ma20-line"
                  fill="none"
                  stroke="#60A5FA"
                  strokeWidth={1.25}
                  points={buildPolylinePoints(ma20)}
                />
              ) : null}
              {PUBLIC_EXTRA_MA_SPECS.map((spec) =>
                extraMaOn[spec.key] ? (
                  <polyline
                    key={`pub-ma-${spec.key}`}
                    data-testid={`public-kline-${spec.key}-line`}
                    fill="none"
                    stroke={spec.color}
                    strokeWidth={1.2}
                    points={buildPolylinePoints(indicatorSlice.map((p) => p[spec.key] ?? null))}
                  />
                ) : null
              )}

              {/* Bottom Sub-Chart Pane: VOL | MACD | RSI | KDJ */}
              {subChartMode === 'vol'
                ? chartStats.maxVol > 0
                  ? bars.map((bar, i) => {
                      if (bar.volume === null || bar.volume <= 0) return null
                      const x = xForIndex(i)
                      const h = (bar.volume / chartStats.maxVol) * (VOL_BOTTOM - VOL_TOP)
                      const isUp = bar.close >= bar.open
                      const color = isUp ? 'var(--pnl-up)' : 'var(--pnl-down)'
                      return (
                        <rect
                          key={`v-${bar.timestamp}-${i}`}
                          x={x - candleWidth / 2}
                          y={VOL_BOTTOM - h}
                          width={candleWidth}
                          height={Math.max(1, h)}
                          fill={color}
                          opacity={0.48}
                          rx={0.5}
                        />
                      )
                    })
                  : null
                : subChartMode === 'macd'
                  ? (() => {
                      const subH = VOL_BOTTOM - VOL_TOP
                      const mToY = (v: number) =>
                        VOL_TOP + ((chartStats.macdMax - v) / (chartStats.macdMax * 2)) * subH
                      const y0 = mToY(0)
                      const buildSubLine = (vals: Array<number | null>) =>
                        vals
                          .map((v, i) =>
                            v !== null && Number.isFinite(v) ? `${xForIndex(i).toFixed(1)},${mToY(v).toFixed(1)}` : null
                          )
                          .filter(Boolean)
                          .join(' ')
                      return (
                        <g data-testid="public-kline-sub-svg-macd">
                          <line x1={PAD_L} x2={SVG_W - PAD_R} y1={y0} y2={y0} stroke="var(--border-hairline)" strokeDasharray="2 2" />
                          {indicatorSlice.map((pt, i) => {
                            if (pt.macdHist === null || !Number.isFinite(pt.macdHist)) return null
                            const yv = mToY(pt.macdHist)
                            return (
                              <rect
                                key={`pmacd-${i}`}
                                x={xForIndex(i) - candleWidth / 2}
                                y={Math.min(yv, y0)}
                                width={candleWidth}
                                height={Math.max(1, Math.abs(yv - y0))}
                                fill={pt.macdHist >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'}
                                opacity={0.5}
                              />
                            )
                          })}
                          <polyline fill="none" stroke="#D6B872" strokeWidth={1.2} points={buildSubLine(indicatorSlice.map((p) => p.macdDif))} />
                          <polyline fill="none" stroke="#60A5FA" strokeWidth={1.2} points={buildSubLine(indicatorSlice.map((p) => p.macdDea))} />
                        </g>
                      )
                    })()
                  : (() => {
                      const subH = VOL_BOTTOM - VOL_TOP
                      const rsiToY = (v: number) =>
                        VOL_TOP + ((100 - Math.max(0, Math.min(100, v))) / 100) * subH
                      let kdjMin = 0
                      let kdjMax = 100
                      for (const pt of indicatorSlice) {
                        for (const v of [pt.kdjK, pt.kdjD, pt.kdjJ]) {
                          if (v !== null && v !== undefined && Number.isFinite(v)) {
                            if (v < kdjMin) kdjMin = v
                            if (v > kdjMax) kdjMax = v
                          }
                        }
                      }
                      const kdjSpan = Math.max(100, kdjMax - kdjMin)
                      const kdjPadMin = kdjMin < 0 ? kdjMin - kdjSpan * 0.05 : -5
                      const kdjPadMax = kdjMax > 100 ? kdjMax + kdjSpan * 0.05 : 105
                      const kdjToY = (v: number) =>
                        VOL_TOP + ((kdjPadMax - v) / Math.max(1, kdjPadMax - kdjPadMin)) * subH
                      const buildOscLine = (
                        vals: Array<number | null | undefined>,
                        toY: (v: number) => number
                      ) =>
                        vals
                          .map((v, i) =>
                            v !== null && v !== undefined && Number.isFinite(v)
                              ? `${xForIndex(i).toFixed(1)},${toY(v).toFixed(1)}`
                              : null
                          )
                          .filter(Boolean)
                          .join(' ')
                      return subChartMode === 'rsi' ? (
                        <g data-testid="public-kline-sub-svg-rsi">
                          {[70, 30].map((lvl) => (
                            <line key={`prsi-${lvl}`} x1={PAD_L} x2={SVG_W - PAD_R} y1={rsiToY(lvl)} y2={rsiToY(lvl)} stroke="var(--border-hairline)" strokeDasharray="3 3" />
                          ))}
                          <polyline fill="none" stroke="var(--accent)" strokeWidth={1.35} points={buildOscLine(indicatorSlice.map((p) => p.rsi14), rsiToY)} />
                        </g>
                      ) : (
                        <g data-testid="public-kline-sub-svg-kdj">
                          {[80, 20].map((lvl) => (
                            <line key={`pkdj-${lvl}`} x1={PAD_L} x2={SVG_W - PAD_R} y1={kdjToY(lvl)} y2={kdjToY(lvl)} stroke="var(--border-hairline)" strokeDasharray="3 3" />
                          ))}
                          <polyline fill="none" stroke="#D6B872" strokeWidth={1.2} points={buildOscLine(indicatorSlice.map((p) => p.kdjK), kdjToY)} />
                          <polyline fill="none" stroke="#60A5FA" strokeWidth={1.2} points={buildOscLine(indicatorSlice.map((p) => p.kdjD), kdjToY)} />
                          <polyline fill="none" stroke="#A78BFA" strokeWidth={1.2} points={buildOscLine(indicatorSlice.map((p) => p.kdjJ), kdjToY)} />
                        </g>
                      )
                    })()}

              {/* Hover Crosshair */}
              {hoverIdx !== null && hoverIdx >= 0 && hoverIdx < bars.length ? (
                <g pointerEvents="none">
                  <line
                    x1={xForIndex(hoverIdx)}
                    x2={xForIndex(hoverIdx)}
                    y1={PRICE_TOP}
                    y2={VOL_BOTTOM}
                    stroke="var(--ink-muted)"
                    strokeDasharray="3 3"
                    strokeWidth={1}
                  />
                  <line
                    x1={PAD_L}
                    x2={SVG_W - PAD_R}
                    y1={yForPrice(bars[hoverIdx].close)}
                    y2={yForPrice(bars[hoverIdx].close)}
                    stroke="var(--ink-muted)"
                    strokeDasharray="3 3"
                    strokeWidth={1}
                  />
                </g>
              ) : null}

              {/* Bottom X-Axis Date Labels */}
              {xAxisTickIndices.map((idx) => (
                <text
                  key={`x-${idx}`}
                  x={xForIndex(idx)}
                  y={SVG_H - 6}
                  textAnchor="middle"
                  fontSize="10.5"
                  fill="var(--ink-muted)"
                  fontFamily="var(--font-mono)"
                >
                  {bars[idx].dateLabel}
                </text>
              ))}
            </svg>
          </div>
        )}
      </div>
    </section>
  )
}
