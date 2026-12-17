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
import type { AssetRecord, CurrencyCode, Market } from '@shared/types/domain'
import { PRICE_SCALE } from '@shared/engine/money'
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

const INDEX_CODE_TO_TARGET_SPEC: Readonly<
  Record<
    string,
    { symbol: string; market: Market; currency: CurrencyCode }
  >
> = {
  CSI300: { symbol: '000300', market: 'CN_A', currency: 'CNY' },
  SSE: { symbol: '000001', market: 'CN_A', currency: 'CNY' },
  HSI: { symbol: '^HSI', market: 'HK', currency: 'HKD' },
  HSTECH: { symbol: '^HSTECH', market: 'HK', currency: 'HKD' },
  SP500: { symbol: '^GSPC', market: 'US', currency: 'USD' },
  NDX100: { symbol: '^NDX', market: 'US', currency: 'USD' },
  N225: { symbol: '^N225', market: 'JP', currency: 'JPY' },
  GOLD_INTL: { symbol: 'XAUUSD', market: 'GOLD_INTL', currency: 'USD' }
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
      { symbol: '000300', name: t('publicKline.benchmarkCsi300'), market: 'CN_A', currency: 'CNY' },
      { symbol: '000001', name: t('publicKline.benchmarkSse'), market: 'CN_A', currency: 'CNY' },
      { symbol: '^HSI', name: t('publicKline.benchmarkHsi'), market: 'HK', currency: 'HKD' },
      { symbol: '^GSPC', name: t('publicKline.benchmarkSp500'), market: 'US', currency: 'USD' },
      { symbol: '^NDX', name: t('publicKline.benchmarkNdx100'), market: 'US', currency: 'USD' },
      { symbol: 'NVDA', name: 'NVIDIA Corp.', market: 'US', currency: 'USD' },
      { symbol: 'AAPL', name: 'Apple Inc.', market: 'US', currency: 'USD' },
      { symbol: '600519', name: t('publicKline.benchmarkMaotai'), market: 'CN_A', currency: 'CNY' },
      { symbol: '510300', name: t('publicKline.benchmarkCsi300Etf'), market: 'CN_ETF', currency: 'CNY' },
      { symbol: '00700', name: t('publicKline.benchmarkTencent'), market: 'HK', currency: 'HKD' }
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
        currency: spec.currency
      })
      setFocusGlobalIndexCode?.(null)
    }
  }, [focusGlobalIndexCode, setFocusGlobalIndexCode, t])

  const loadKline = useCallback(
    async (reqTarget: PublicKlineTarget, reqInterval: PublicKlineInterval) => {
      const fetchFn = window.gildstepMarket?.fetchPublicKline
      if (typeof fetchFn !== 'function') return
      const seq = ++fetchSeqRef.current
      setLoading(true)
      setHoverIdx(null)
      try {
        const res = await fetchFn({
          symbol: reqTarget.symbol,
          market: reqTarget.market,
          interval: reqInterval,
          limit: 120,
          currency: reqTarget.currency
        })
        if (seq !== fetchSeqRef.current) return
        if (res && res.ok && res.data) {
          setData(res.data)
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
    if (initialData && target.symbol === defaultTarget.symbol && interval === initialInterval) {
      return
    }
    void loadKline(target, interval)
  }, [defaultTarget.symbol, initialData, initialInterval, interval, loadKline, target])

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

  // Compute MAs on full history before slicing display range so early visible bars carry accurate MAs!
  const allBars = data?.bars ?? []
  const fullMa5 = useMemo(() => computeMaSeries(allBars, 5), [allBars])
  const fullMa20 = useMemo(() => computeMaSeries(allBars, 20), [allBars])
  const sliceStart = allBars.length > 120 ? allBars.length - 120 : 0
  const bars = useMemo(() => allBars.slice(sliceStart), [allBars, sliceStart])
  const ma5 = useMemo(() => fullMa5.slice(sliceStart), [fullMa5, sliceStart])
  const ma20 = useMemo(() => fullMa20.slice(sliceStart), [fullMa20, sliceStart])
  const summary = data?.quoteSummary ?? null
  const displayCurrency = data?.currency ?? target.currency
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
      if (b.volume !== null && b.volume > maxVol) {
        maxVol = b.volume
      }
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP)) return null
    const spread = maxP - minP
    const pad = spread > 0 ? spread * 0.08 : Math.max(maxP * 0.02, 0.01)
    return {
      minP: Math.max(0, minP - pad),
      maxP: maxP + pad,
      maxVol
    }
  }, [bars, ma20, ma5, showMa20, showMa5])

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

  const handleRecordTrade = () => {
    openTransactionWithPrefill({
      assetId: target.assetId,
      symbol: target.symbol,
      name: target.name,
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
              assets={assets}
              selectedAssetId={target.assetId ?? ''}
              selectedCandidate={
                target.assetId
                  ? null
                  : {
                      symbol: target.symbol,
                      name: target.name,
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

        {/* Quick Chips: User Holdings + Global Benchmarks / Flagships */}
        <div className="flex flex-col gap-2">
          {holdingChips.length > 0 ? (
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
              <span className="text-[16px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {target.name}
              </span>
              <span
                className="rounded px-1.5 py-0.5 font-mono text-[11.5px] font-medium"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}
              >
                {target.symbol} · {target.market}
              </span>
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
            <button
              type="button"
              data-testid="public-kline-record-btn"
              onClick={handleRecordTrade}
              className="fv-btn fv-btn-primary !h-8 !px-3 !text-[12px]"
            >
              <Plus size={13.5} strokeWidth={2} />
              <span>{t('publicKline.recordTradeBtn')}</span>
            </button>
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
              {INTERVAL_OPTIONS.map((iv) => (
                <button
                  key={iv}
                  type="button"
                  data-testid={`public-kline-interval-${iv}`}
                  aria-pressed={interval === iv}
                  onClick={() => setInterval(iv)}
                  className="rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                  style={{
                    backgroundColor: interval === iv ? 'var(--bg-surface)' : 'transparent',
                    color: interval === iv ? 'var(--ink-primary)' : 'var(--ink-muted)'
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

          {/* Independent Clickable MA5 / MA20 Toggle Pills & Hover Bar OHLCV */}
          <div className="flex flex-wrap items-center gap-2.5 text-[11.5px] tabular-nums">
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

              {/* Independent MA5 & MA20 Overlays */}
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

              {/* Bottom Volume Histogram */}
              {chartStats.maxVol > 0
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
                : null}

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
