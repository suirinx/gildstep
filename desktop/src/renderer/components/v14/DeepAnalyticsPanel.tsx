import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  Coins,
  Layers,
  RefreshCw,
  Scale,
  ShieldAlert,
  SlidersHorizontal,
  TrendingUp
} from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import type { CurrencyCode, ViewScope } from '@shared/types/domain'
import type {
  DividendCalendarV14Result,
  LumpSumVsDcaSimulationResult,
  ThreeFactorAttributionResult,
  TwrrBenchmarkOverlayResponse,
  V14BenchmarkSymbol,
  V14DividendTaxPresetId,
  V14StressScenarioInput,
  WhatIfStressResult
} from '@shared/types/v14Contracts'
import { currencyMinorFactor } from '@shared/engine/money'
import { formatMoney } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue, maskAmountText } from '../common/MaskedValue'

export interface DeepAnalyticsPanelProps {
  viewScope: ViewScope
  groupScopeKey: string
}

type AnalyticsSubTab = 'overlay' | 'attribution' | 'dividend' | 'sandbox'

const BENCHMARKS: readonly { symbol: V14BenchmarkSymbol; labelKey: string }[] = [
  { symbol: '^GSPC', labelKey: 'analytics.bmSp500' },
  { symbol: '^NDX', labelKey: 'analytics.bmNdx100' },
  { symbol: '000300.SH', labelKey: 'analytics.bmCsi300' }
] as const

const TAX_PRESETS: readonly { id: V14DividendTaxPresetId; labelKey: string }[] = [
  { id: 'us_treaty_10', labelKey: 'analytics.taxUsTreaty10' },
  { id: 'us_nra_30', labelKey: 'analytics.taxUsNra30' },
  { id: 'hk_h_share_10', labelKey: 'analytics.taxHkHShare10' },
  { id: 'cn_a_exempt_0', labelKey: 'analytics.taxCnExempt0' },
  { id: 'custom', labelKey: 'analytics.taxCustom' }
] as const

function formatBps(bps: number | null | undefined, showSign = true): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const pct = bps / 100
  const prefix = showSign && pct > 0 ? '+' : ''
  return `${prefix}${pct.toFixed(2)}%`
}

function formatSignedMinor(minor: number, currency: CurrencyCode): string {
  const abs = formatMoney(Math.abs(minor), currency, { showSymbol: true })
  if (minor > 0) return `+${abs}`
  if (minor < 0) return `-${abs}`
  return abs
}

export function DeepAnalyticsPanel({ viewScope, groupScopeKey }: DeepAnalyticsPanelProps) {
  const { t } = useTranslation('v14')
  const settings = useAppStore((s) => s.settings)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const baseCurrency: CurrencyCode = settings?.baseCurrency ?? 'CNY'

  const [subTab, setSubTab] = useState<AnalyticsSubTab>('overlay')

  // 1. TWRR vs MWRR & Benchmark Overlay state
  const [benchmarkSymbol, setBenchmarkSymbol] = useState<V14BenchmarkSymbol>('^GSPC')
  const [fxAdjusted, setFxAdjusted] = useState(false)
  const [overlayData, setOverlayData] = useState<TwrrBenchmarkOverlayResponse | null>(null)
  const [loadingOverlay, setLoadingOverlay] = useState(false)

  // 2. 3-Factor Attribution state
  const [attrData, setAttrData] = useState<ThreeFactorAttributionResult | null>(null)
  const [loadingAttr, setLoadingAttr] = useState(false)

  // 3. 24M Dividend Calendar & YoC state
  const [taxPreset, setTaxPreset] = useState<V14DividendTaxPresetId>('us_treaty_10')
  const [customTaxBps, setCustomTaxBps] = useState('1500')
  const [divData, setDivData] = useState<DividendCalendarV14Result | null>(null)
  const [loadingDiv, setLoadingDiv] = useState(false)

  // 4. What-If Stress Test & Lump-Sum vs DCA Sandbox state
  const [usShockPct, setUsShockPct] = useState(-20)
  const [cnShockPct, setCnShockPct] = useState(-10)
  const [hkShockPct, setHkShockPct] = useState(-15)
  const [usdFxShockPct, setUsdFxShockPct] = useState(-5)
  const [hkdFxShockPct, setHkdFxShockPct] = useState(-5)
  const [scenarioId, setScenarioId] = useState('nasdaq_drop_usd_weak')
  const [stressResult, setStressResult] = useState<WhatIfStressResult | null>(null)
  const [runningStress, setRunningStress] = useState(false)

  const [deployMajorStr, setDeployMajorStr] = useState('100000')
  const [dcaMonths, setDcaMonths] = useState(6)
  const [dcaFeeBps, setDcaFeeBps] = useState('10')
  const [dcaMonthlyRetBps, setDcaMonthlyRetBps] = useState('60')
  const [dcaResult, setDcaResult] = useState<LumpSumVsDcaSimulationResult | null>(null)
  const [runningDca, setRunningDca] = useState(false)

  const [errorText, setErrorText] = useState<string | null>(null)

  const loadOverlay = useCallback(
    async (refreshOnline = false) => {
      const api = window.folioApi
      if (!api || typeof api.getTwrrBenchmarkOverlay !== 'function') return
      setLoadingOverlay(true)
      setErrorText(null)
      try {
        const res = await api.getTwrrBenchmarkOverlay({
          scope: viewScope,
          groupScopeKey,
          benchmarkSymbol,
          fxAdjusted,
          refreshOnline
        })
        if (res.ok) {
          setOverlayData(res.data)
        } else {
          setErrorText(t('analytics.loadError'))
        }
      } catch {
        setErrorText(t('analytics.loadError'))
      } finally {
        setLoadingOverlay(false)
      }
    },
    [benchmarkSymbol, fxAdjusted, groupScopeKey, t, viewScope]
  )

  const loadAttribution = useCallback(async () => {
    const api = window.folioApi
    if (!api || typeof api.getThreeFactorAttribution !== 'function') return
    setLoadingAttr(true)
    setErrorText(null)
    try {
      const res = await api.getThreeFactorAttribution({
        scope: viewScope,
        groupScopeKey
      })
      if (res.ok) {
        setAttrData(res.data)
      } else {
        setErrorText(t('analytics.loadError'))
      }
    } catch {
      setErrorText(t('analytics.loadError'))
    } finally {
      setLoadingAttr(false)
    }
  }, [groupScopeKey, t, viewScope])

  const loadDividend = useCallback(async () => {
    const api = window.folioApi
    if (!api || typeof api.getDividendCalendarV14 !== 'function') return
    setLoadingDiv(true)
    setErrorText(null)
    try {
      const parsedBps = Math.max(0, Math.min(10_000, Number.parseInt(customTaxBps, 10) || 0))
      const res = await api.getDividendCalendarV14({
        defaultTaxPreset: taxPreset,
        ...(taxPreset === 'custom' ? { customTaxRateBps: parsedBps } : {})
      })
      if (res.ok) {
        setDivData(res.data)
      } else {
        setErrorText(t('analytics.loadError'))
      }
    } catch {
      setErrorText(t('analytics.loadError'))
    } finally {
      setLoadingDiv(false)
    }
  }, [customTaxBps, t, taxPreset])

  const runStress = useCallback(
    async (overrideScenario?: V14StressScenarioInput) => {
      const api = window.folioApi
      if (!api || typeof api.runWhatIfStress !== 'function') return
      setRunningStress(true)
      setErrorText(null)
      try {
        const scenario: V14StressScenarioInput = overrideScenario ?? {
          scenarioId,
          marketShockBps: {
            US: usShockPct * 100,
            CN_A: cnShockPct * 100,
            CN_ETF: cnShockPct * 100,
            CN_OTC_FUND: cnShockPct * 100,
            HK: hkShockPct * 100
          },
          fxShockBpsByCurrency: {
            USD: usdFxShockPct * 100,
            HKD: hkdFxShockPct * 100
          }
        }
        const res = await api.runWhatIfStress({
          scenario,
          scope: viewScope,
          groupScopeKey
        })
        if (res.ok) {
          setStressResult(res.data)
        } else {
          setErrorText(t('analytics.loadError'))
        }
      } catch {
        setErrorText(t('analytics.loadError'))
      } finally {
        setRunningStress(false)
      }
    },
    [cnShockPct, groupScopeKey, hkShockPct, hkdFxShockPct, scenarioId, t, usShockPct, usdFxShockPct, viewScope]
  )

  const runDcaSimulation = useCallback(async () => {
    const api = window.folioApi
    if (!api || typeof api.simulateLumpSumVsDca !== 'function') return
    setRunningDca(true)
    setErrorText(null)
    try {
      const majorVal = Math.max(100, Number.parseFloat(deployMajorStr) || 100_000)
      const minorFactor = currencyMinorFactor(baseCurrency)
      const deployAmountBaseMinor = Math.round(majorVal * minorFactor)
      const feeBpsNum = Math.max(0, Math.min(500, Number.parseInt(dcaFeeBps, 10) || 0))
      const retBpsNum = Math.max(-2000, Math.min(2000, Number.parseInt(dcaMonthlyRetBps, 10) || 0))
      const res = await api.simulateLumpSumVsDca({
        deployAmountBaseMinor,
        monthsN: dcaMonths,
        feeBps: feeBpsNum,
        cashMonthlyReturnBps: 15,
        monthlyReturnBpsByBucket: {
          equity_cn: retBpsNum,
          equity_hk: retBpsNum,
          equity_us: retBpsNum,
          equity_global: retBpsNum,
          etf: retBpsNum,
          mutual_fund: retBpsNum,
          cash: retBpsNum,
          fixed_income: retBpsNum,
          gold: retBpsNum,
          crypto: retBpsNum,
          bank_wealth: retBpsNum,
          real_estate: retBpsNum,
          other: retBpsNum,
          stock: retBpsNum,
          fund: retBpsNum,
          bond: retBpsNum,
          core_equity: retBpsNum
        },
        scope: viewScope,
        groupScopeKey
      })
      if (res.ok) {
        setDcaResult(res.data)
      } else {
        setErrorText(t('analytics.loadError'))
      }
    } catch {
      setErrorText(t('analytics.loadError'))
    } finally {
      setRunningDca(false)
    }
  }, [baseCurrency, dcaFeeBps, dcaMonthlyRetBps, dcaMonths, deployMajorStr, groupScopeKey, t, viewScope])

  const runStressRef = useRef(runStress)
  const runDcaRef = useRef(runDcaSimulation)
  runStressRef.current = runStress
  runDcaRef.current = runDcaSimulation

  useEffect(() => {
    if (subTab === 'overlay') void loadOverlay(false)
    else if (subTab === 'attribution') void loadAttribution()
    else if (subTab === 'dividend') void loadDividend()
    else if (subTab === 'sandbox') {
      void runStressRef.current()
      void runDcaRef.current()
    }
  }, [groupScopeKey, loadAttribution, loadDividend, loadOverlay, subTab, viewScope])

  const applyStressPreset = (preset: 'nasdaq' | 'global' | 'cnhk' | 'fx') => {
    if (preset === 'nasdaq') {
      setScenarioId('nasdaq_drop_usd_weak')
      setUsShockPct(-20)
      setCnShockPct(-5)
      setHkShockPct(-10)
      setUsdFxShockPct(-5)
      setHkdFxShockPct(-5)
      void runStress({
        scenarioId: 'nasdaq_drop_usd_weak',
        marketShockBps: { US: -2000, CN_A: -500, CN_ETF: -500, CN_OTC_FUND: -500, HK: -1000 },
        fxShockBpsByCurrency: { USD: -500, HKD: -500 }
      })
    } else if (preset === 'global') {
      setScenarioId('global_drawdown_25')
      setUsShockPct(-25)
      setCnShockPct(-25)
      setHkShockPct(-25)
      setUsdFxShockPct(0)
      setHkdFxShockPct(0)
      void runStress({
        scenarioId: 'global_drawdown_25',
        marketShockBps: { US: -2500, CN_A: -2500, CN_ETF: -2500, CN_OTC_FUND: -2500, HK: -2500 },
        fxShockBpsByCurrency: { USD: 0, HKD: 0 }
      })
    } else if (preset === 'cnhk') {
      setScenarioId('cn_hk_equity_15')
      setUsShockPct(0)
      setCnShockPct(-15)
      setHkShockPct(-15)
      setUsdFxShockPct(0)
      setHkdFxShockPct(0)
      void runStress({
        scenarioId: 'cn_hk_equity_15',
        marketShockBps: { US: 0, CN_A: -1500, CN_ETF: -1500, CN_OTC_FUND: -1500, HK: -1500 },
        fxShockBpsByCurrency: { USD: 0, HKD: 0 }
      })
    } else {
      setScenarioId('usd_hkd_fx_8')
      setUsShockPct(0)
      setCnShockPct(0)
      setHkShockPct(0)
      setUsdFxShockPct(-8)
      setHkdFxShockPct(-8)
      void runStress({
        scenarioId: 'usd_hkd_fx_8',
        marketShockBps: { US: 0, CN_A: 0, CN_ETF: 0, CN_OTC_FUND: 0, HK: 0 },
        fxShockBpsByCurrency: { USD: -800, HKD: -800 }
      })
    }
  }

  const divChartData = useMemo(() => {
    if (!divData) return []
    const factor = currencyMinorFactor(divData.baseCurrency)
    return divData.monthBuckets24m.map((b) => ({
      month: b.monthKey.slice(2),
      monthKey: b.monthKey,
      received: b.receivedNetBaseMinor / factor,
      announced: b.announcedNetBaseMinor / factor,
      estimated: b.estimatedNetBaseMinor / factor,
      receivedMinor: b.receivedNetBaseMinor,
      announcedMinor: b.announcedNetBaseMinor,
      estimatedMinor: b.estimatedNetBaseMinor
    }))
  }, [divData])

  const overlayPoints = overlayData?.overlay.overlayPoints ?? []
  const effectiveAttrCurrency = attrData?.baseCurrency ?? baseCurrency
  const effectiveDivCurrency = divData?.baseCurrency ?? baseCurrency

  const localizeDegradedReason = (reason: string | null | undefined): string => {
    switch (reason) {
      case 'benchmark_feed_offline':
        return t('analytics.degradedReasonMap.benchmark_feed_offline')
      case 'no_cached_benchmark_points':
        return t('analytics.degradedReasonMap.no_cached_benchmark_points')
      case 'benchmark_series_unavailable':
        return t('analytics.degradedReasonMap.benchmark_series_unavailable')
      case 'no_common_start_date':
        return t('analytics.degradedReasonMap.no_common_start_date')
      case 'offline':
        return t('analytics.degradedReasonMap.offline')
      default:
        return t('analytics.degradedReasonMap.unknown')
    }
  }

  const localizeMwrrStatus = (status: string | null | undefined): string => {
    switch (status) {
      case 'too_short':
        return t('analytics.mwrrStatusMap.too_short')
      case 'insufficient_cashflows':
        return t('analytics.mwrrStatusMap.insufficient_cashflows')
      case 'no_unique_root':
        return t('analytics.mwrrStatusMap.no_unique_root')
      case 'missing_valuation':
        return t('analytics.mwrrStatusMap.missing_valuation')
      case 'incomplete_cashflow_history':
        return t('analytics.mwrrStatusMap.incomplete_cashflow_history')
      default:
        return t('analytics.mwrrStatusMap.unknown')
    }
  }

  return (
    <section
      data-testid="v14-deep-analytics-panel"
      className="flex flex-col gap-4"
    >
      {/* Sub-Navigation Pills */}
      <div className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div>
          <h2 className="m-0 text-[15px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('analytics.sectionTitle')}
          </h2>
          <p className="m-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('analytics.sectionSubtitle')}
          </p>
        </div>

        <div className="fv-segmented flex-wrap">
          <button
            type="button"
            data-testid="v14-analytics-subtab-overlay"
            data-active={subTab === 'overlay' ? 'true' : 'false'}
            onClick={() => setSubTab('overlay')}
            className="fv-segmented-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <TrendingUp size={12.5} strokeWidth={1.85} />
            <span>{t('analytics.subTabOverlay')}</span>
          </button>
          <button
            type="button"
            data-testid="v14-analytics-subtab-attribution"
            data-active={subTab === 'attribution' ? 'true' : 'false'}
            onClick={() => setSubTab('attribution')}
            className="fv-segmented-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <Layers size={12.5} strokeWidth={1.85} />
            <span>{t('analytics.subTabAttribution')}</span>
          </button>
          <button
            type="button"
            data-testid="v14-analytics-subtab-dividend"
            data-active={subTab === 'dividend' ? 'true' : 'false'}
            onClick={() => setSubTab('dividend')}
            className="fv-segmented-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <Coins size={12.5} strokeWidth={1.85} />
            <span>{t('analytics.subTabDividend')}</span>
          </button>
          <button
            type="button"
            data-testid="v14-analytics-subtab-sandbox"
            data-active={subTab === 'sandbox' ? 'true' : 'false'}
            onClick={() => setSubTab('sandbox')}
            className="fv-segmented-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <SlidersHorizontal size={12.5} strokeWidth={1.85} />
            <span>{t('analytics.subTabSandbox')}</span>
          </button>
        </div>
      </div>

      {errorText ? (
        <div
          className="flex items-center gap-2 rounded-[8px] border px-3.5 py-2.5 text-[12px]"
          style={{
            backgroundColor: 'var(--status-danger-soft)',
            borderColor: 'var(--status-danger-border)',
            color: 'var(--status-danger)'
          }}
        >
          <AlertTriangle size={14} strokeWidth={1.9} />
          <span>{errorText}</span>
        </div>
      ) : null}

      {/* 1. TWRR vs MWRR + Benchmark Overlay */}
      {subTab === 'overlay' ? (
        <div
          data-testid="v14-twrr-benchmark-card"
          className="fv-panel flex flex-col gap-4 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('analytics.benchmarkLabel')}:
              </span>
              {BENCHMARKS.map((bm) => (
                <button
                  key={bm.symbol}
                  type="button"
                  data-testid={`v14-benchmark-btn-${bm.symbol.replace(/[^a-zA-Z0-9]/g, '')}`}
                  aria-pressed={benchmarkSymbol === bm.symbol}
                  onClick={() => setBenchmarkSymbol(bm.symbol)}
                  className={
                    benchmarkSymbol === bm.symbol
                      ? 'fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]'
                      : 'fv-btn !h-7 !px-2.5 !text-[11.5px]'
                  }
                >
                  {t(bm.labelKey)}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label
                className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <input
                  type="checkbox"
                  data-testid="v14-benchmark-fx-toggle"
                  checked={fxAdjusted}
                  onChange={(e) => setFxAdjusted(e.target.checked)}
                />
                <span>{t('analytics.fxAdjusted')}</span>
              </label>

              {overlayData ? (
                <Badge
                  tone={
                    overlayData.benchmarkSource === 'live_fetched'
                      ? 'ok'
                      : overlayData.benchmarkSource === 'cached_local'
                        ? 'accent'
                        : 'warn'
                  }
                >
                  {overlayData.benchmarkSource === 'live_fetched'
                    ? t('analytics.sourceLive')
                    : overlayData.benchmarkSource === 'cached_local'
                      ? t('analytics.sourceCached')
                      : t('analytics.sourceOffline')}
                </Badge>
              ) : null}

              <button
                type="button"
                data-testid="v14-benchmark-refresh-btn"
                disabled={loadingOverlay}
                onClick={() => void loadOverlay(true)}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <RefreshCw size={12} strokeWidth={1.85} className={loadingOverlay ? 'fv-spin' : ''} />
                <span>{loadingOverlay ? t('analytics.refreshing') : t('analytics.refreshOnline')}</span>
              </button>
            </div>
          </div>

          {overlayData &&
          (overlayData.benchmarkSource === 'degraded_offline' || overlayData.degradedReason) ? (
            <div
              data-testid="v14-benchmark-degraded-banner"
              className="flex items-start gap-2 rounded-[8px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" style={{ color: 'var(--status-warn)' }} />
              <span>
                {t('analytics.degradedBanner', {
                  reason: localizeDegradedReason(
                    overlayData.degradedReason ?? overlayData.overlay.degradedReason ?? 'offline'
                  )
                })}
              </span>
            </div>
          ) : null}

          {/* 6-Metric KPI Strip */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            <div
              className="rounded-[8px] border px-3 py-2.5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('analytics.kpiTwrr')}
              </div>
              <div
                className="mt-1 font-mono text-[15px] font-semibold tabular-nums"
                style={{
                  color:
                    (overlayData?.overlay.cumulativeTwrBps ?? overlayData?.mwrr.cumulativeTwrBps ?? 0) >= 0
                      ? 'var(--pnl-up)'
                      : 'var(--pnl-down)'
                }}
              >
                {formatBps(overlayData?.overlay.cumulativeTwrBps ?? overlayData?.mwrr.cumulativeTwrBps)}
              </div>
            </div>

            <div
              className="rounded-[8px] border px-3 py-2.5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('analytics.kpiBenchmark')}
              </div>
              <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                {formatBps(overlayData?.overlay.benchmarkReturnBps)}
              </div>
            </div>

            <div
              className="rounded-[8px] border px-3 py-2.5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('analytics.kpiAlpha')}
              </div>
              <div
                className="mt-1 font-mono text-[15px] font-semibold tabular-nums"
                style={{
                  color:
                    (overlayData?.overlay.excessReturnBps ?? 0) >= 0
                      ? 'var(--pnl-up)'
                      : 'var(--pnl-down)'
                }}
              >
                {formatBps(overlayData?.overlay.excessReturnBps)}
              </div>
            </div>

            <div
              className="rounded-[8px] border px-3 py-2.5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('analytics.kpiMwrr')}
              </div>
              <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                {overlayData?.mwrr.xirr.status === 'ok'
                  ? formatBps(overlayData.mwrr.xirr.mwrrBps)
                  : '--'}
              </div>
              {overlayData && overlayData.mwrr.xirr.status !== 'ok' ? (
                <div className="mt-0.5 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('analytics.mwrrGated', { status: localizeMwrrStatus(overlayData.mwrr.xirr.status) })}
                </div>
              ) : null}
            </div>

            <div
              className="rounded-[8px] border px-3 py-2.5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              title={t('analytics.timingGapHint')}
            >
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('analytics.kpiTimingGap')}
              </div>
              <div
                className="mt-1 font-mono text-[15px] font-semibold tabular-nums"
                style={{
                  color:
                    (overlayData?.mwrr.timingGapBps ?? 0) >= 0
                      ? 'var(--pnl-up)'
                      : 'var(--pnl-down)'
                }}
              >
                {formatBps(overlayData?.mwrr.timingGapBps)}
              </div>
            </div>

            <div
              className="rounded-[8px] border px-3 py-2.5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('analytics.kpiMaxDrawdown')}
              </div>
              <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums" style={{ color: 'var(--status-warn)' }}>
                {overlayData?.overlay.maxDrawdownBps !== null &&
                overlayData?.overlay.maxDrawdownBps !== undefined
                  ? `-${(overlayData.overlay.maxDrawdownBps / 100).toFixed(2)}%`
                  : '--'}
              </div>
            </div>
          </div>

          {overlayData?.overlay.commonStartDate ? (
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('analytics.commonStart', { date: overlayData.overlay.commonStartDate })}
            </div>
          ) : null}

          <div className="h-[240px] w-full">
            {overlayPoints.length >= 2 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={overlayPoints} margin={{ top: 8, right: 12, left: 4, bottom: 4 }}>
                  <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="date"
                    minTickGap={36}
                    tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                    axisLine={{ stroke: 'var(--border-hairline)' }}
                    tickLine={false}
                  />
                  <YAxis
                    width={54}
                    domain={['auto', 'auto']}
                    tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <ReferenceLine y={100} stroke="var(--border-strong)" strokeDasharray="4 4" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      fontSize: '12px'
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11.5px' }} />
                  <Line
                    type="monotone"
                    dataKey="portfolioBase100"
                    name={t('analytics.curvePortfolio')}
                    stroke="var(--chart-primary, var(--accent))"
                    strokeWidth={2}
                    dot={false}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="benchmarkBase100"
                    name={t('analytics.curveBenchmark')}
                    stroke="var(--chart-benchmark, var(--ink-muted))"
                    strokeWidth={1.7}
                    strokeDasharray="5 4"
                    dot={false}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div
                className="flex h-full items-center justify-center rounded-[8px] border border-dashed px-4 text-center text-[12px]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
              >
                {t('analytics.noOverlayData')}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* 2. 3-Factor Return Attribution Card */}
      {subTab === 'attribution' ? (
        <div
          data-testid="v14-three-factor-attribution-card"
          className="fv-panel flex flex-col gap-4 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('analytics.attrTitle')}
              </h3>
              <p className="m-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('analytics.attrFormula')}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {attrData?.totals.conservationExact ? (
                <Badge tone="ok">
                  <CheckCircle2 size={11} strokeWidth={2} />
                  <span>{t('analytics.attrExactBadge')}</span>
                </Badge>
              ) : null}
              <button
                type="button"
                disabled={loadingAttr}
                onClick={() => void loadAttribution()}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <RefreshCw size={12} strokeWidth={1.85} className={loadingAttr ? 'fv-spin' : ''} />
              </button>
            </div>
          </div>

          {attrData ? (
            <>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                <div
                  className="rounded-[8px] border px-3 py-2.5"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.attrPricePnl')}
                  </div>
                  <div
                    className="mt-1 font-mono text-[14px] font-semibold tabular-nums"
                    style={{
                      color: attrData.totals.pricePnlMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
                    }}
                  >
                    <MaskedValue value={formatSignedMinor(attrData.totals.pricePnlMinor, effectiveAttrCurrency)} />
                  </div>
                </div>

                <div
                  className="rounded-[8px] border px-3 py-2.5"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.attrFxPnl')}
                  </div>
                  <div
                    className="mt-1 font-mono text-[14px] font-semibold tabular-nums"
                    style={{
                      color: attrData.totals.fxPnlMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
                    }}
                  >
                    <MaskedValue value={formatSignedMinor(attrData.totals.fxPnlMinor, effectiveAttrCurrency)} />
                  </div>
                </div>

                <div
                  className="rounded-[8px] border px-3 py-2.5"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.attrDividendNet')}
                  </div>
                  <div className="mt-1 font-mono text-[14px] font-semibold tabular-nums" style={{ color: 'var(--pnl-up)' }}>
                    <MaskedValue value={formatSignedMinor(attrData.totals.dividendNetMinor, effectiveAttrCurrency)} />
                  </div>
                </div>

                <div
                  className="rounded-[8px] border px-3 py-2.5"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.attrFees')}
                  </div>
                  <div className="mt-1 font-mono text-[14px] font-semibold tabular-nums" style={{ color: 'var(--status-warn)' }}>
                    <MaskedValue value={formatSignedMinor(-attrData.totals.feeMinor, effectiveAttrCurrency)} />
                  </div>
                </div>

                <div
                  className="rounded-[8px] border px-3 py-2.5"
                  style={{ backgroundColor: 'var(--accent-soft)', borderColor: 'var(--accent-border)' }}
                >
                  <div className="text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('analytics.attrTotalPnl')}
                  </div>
                  <div
                    className="mt-1 font-mono text-[15px] font-semibold tabular-nums"
                    style={{
                      color: attrData.totals.totalPnlMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
                    }}
                  >
                    <MaskedValue value={formatSignedMinor(attrData.totals.totalPnlMinor, effectiveAttrCurrency)} />
                  </div>
                </div>
              </div>

              {attrData.holdings.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[12px] tabular-nums">
                    <thead>
                      <tr className="border-b text-left" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                        <th className="py-2 pr-3 font-medium">{t('analytics.attrColSymbol')}</th>
                        <th className="py-2 pr-3 text-right font-medium">{t('analytics.attrPricePnl')}</th>
                        <th className="py-2 pr-3 text-right font-medium">{t('analytics.attrFxPnl')}</th>
                        <th className="py-2 pr-3 text-right font-medium">{t('analytics.attrDividendNet')}</th>
                        <th className="py-2 pr-3 text-right font-medium">{t('analytics.attrFees')}</th>
                        <th className="py-2 text-right font-medium">{t('analytics.attrTotalPnl')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {attrData.holdings.map((h) => (
                        <tr
                          key={`${h.symbol}-${h.currency}`}
                          className="border-b last:border-b-0"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          <td className="py-2 pr-3 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {h.symbol}{' '}
                            <span className="font-normal text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {h.currency}
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-right font-mono">
                            <MaskedValue value={formatSignedMinor(h.pricePnlMinor, effectiveAttrCurrency)} />
                          </td>
                          <td className="py-2 pr-3 text-right font-mono">
                            <MaskedValue value={formatSignedMinor(h.fxPnlMinor, effectiveAttrCurrency)} />
                          </td>
                          <td className="py-2 pr-3 text-right font-mono">
                            <MaskedValue value={formatSignedMinor(h.dividendNetMinor, effectiveAttrCurrency)} />
                          </td>
                          <td className="py-2 pr-3 text-right font-mono">
                            <MaskedValue value={formatSignedMinor(-h.feeMinor, effectiveAttrCurrency)} />
                          </td>
                          <td
                            className="py-2 text-right font-mono font-semibold"
                            style={{ color: h.totalPnlMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}
                          >
                            <MaskedValue value={formatSignedMinor(h.totalPnlMinor, effectiveAttrCurrency)} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="m-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('analytics.attrEmpty')}
                </p>
              )}
            </>
          ) : null}
        </div>
      ) : null}

      {/* 3. 24-Month Dividend Calendar & Yield on Cost */}
      {subTab === 'dividend' ? (
        <div
          data-testid="v14-dividend-calendar-card"
          className="fv-panel flex flex-col gap-4 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <CalendarDays size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h3 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('analytics.divTitle')}
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('analytics.divTaxPresetLabel')}
              </label>
              <select
                data-testid="v14-div-tax-preset-select"
                value={taxPreset}
                onChange={(e) => setTaxPreset(e.target.value as V14DividendTaxPresetId)}
                className="fv-select !h-7 !text-[11.5px]"
              >
                {TAX_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {t(p.labelKey)}
                  </option>
                ))}
              </select>
              {taxPreset === 'custom' ? (
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={customTaxBps}
                  onChange={(e) => setCustomTaxBps(e.target.value)}
                  aria-label={t('analytics.customTaxBps')}
                  className="fv-input !h-7 w-24 !text-[11.5px]"
                />
              ) : null}
              <button
                type="button"
                disabled={loadingDiv}
                onClick={() => void loadDividend()}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <RefreshCw size={12} strokeWidth={1.85} className={loadingDiv ? 'fv-spin' : ''} />
              </button>
            </div>
          </div>

          {divData ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div
                  className="rounded-[8px] border px-3.5 py-3"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.divTrailing12m')}
                  </div>
                  <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                    <MaskedValue value={formatMoney(divData.totalReceived12mBaseMinor, effectiveDivCurrency, { showSymbol: true })} />
                  </div>
                </div>

                <div
                  className="rounded-[8px] border px-3.5 py-3"
                  style={{ backgroundColor: 'var(--accent-soft)', borderColor: 'var(--accent-border)' }}
                >
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                    {t('analytics.divProjected12m')}
                  </div>
                  <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums" style={{ color: 'var(--accent)' }}>
                    <MaskedValue value={formatMoney(divData.totalForecast12mNetBaseMinor, effectiveDivCurrency, { showSymbol: true })} />
                  </div>
                </div>
              </div>

              <div className="h-[220px] w-full">
                {divChartData.some((d) => d.received > 0 || d.announced > 0 || d.estimated > 0) ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={divChartData} margin={{ top: 8, right: 8, left: 4, bottom: 2 }}>
                      <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="month" tick={{ fontSize: 10.5, fill: 'var(--ink-muted)' }} tickLine={false} />
                      <YAxis
                        width={56}
                        tick={{ fontSize: 10.5, fill: 'var(--ink-muted)' }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={(val: number) =>
                          maskAmountText(String(Math.round(val)), privacyBlur)
                        }
                      />
                      <Tooltip
                        formatter={(value: unknown) => {
                          const num = typeof value === 'number' ? value : 0
                          const minor = Math.round(num * currencyMinorFactor(effectiveDivCurrency))
                          return maskAmountText(
                            formatMoney(minor, effectiveDivCurrency, { showSymbol: true }),
                            privacyBlur
                          )
                        }}
                        contentStyle={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                          fontSize: '12px'
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '11.5px' }} />
                      <Bar
                        dataKey="received"
                        stackId="div"
                        name={t('analytics.divLegendReceived')}
                        fill="var(--status-ok)"
                        isAnimationActive={false}
                      />
                      <Bar
                        dataKey="announced"
                        stackId="div"
                        name={t('analytics.divLegendAnnounced')}
                        fill="var(--accent)"
                        isAnimationActive={false}
                      />
                      <Bar
                        dataKey="estimated"
                        stackId="div"
                        name={t('analytics.divLegendEstimated')}
                        fill="var(--ink-muted)"
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div
                    className="flex h-full items-center justify-center rounded-[8px] border border-dashed px-4 text-center text-[12px]"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                  >
                    {t('analytics.divEmpty')}
                  </div>
                )}
              </div>

              {divData.yocSummaries.length > 0 ? (
                <div className="space-y-2">
                  <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('analytics.divYocTitle')}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[12px] tabular-nums">
                      <thead>
                        <tr className="border-b text-left" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                          <th className="py-1.5 pr-3 font-medium">{t('analytics.divColSymbol')}</th>
                          <th className="py-1.5 pr-3 text-right font-medium">{t('analytics.divColTtmNet')}</th>
                          <th className="py-1.5 pr-3 text-right font-medium">{t('analytics.divColYocGross')}</th>
                          <th className="py-1.5 pr-3 text-right font-medium">{t('analytics.divColYocNet')}</th>
                          <th className="py-1.5 text-right font-medium">{t('analytics.divColForward12m')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {divData.yocSummaries.map((row) => (
                          <tr
                            key={row.assetId}
                            className="border-b last:border-b-0"
                            style={{ borderColor: 'var(--border-hairline)' }}
                          >
                            <td className="py-1.5 pr-3 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                              {row.symbol}
                            </td>
                            <td className="py-1.5 pr-3 text-right font-mono">
                              <MaskedValue value={formatMoney(row.ttmRegularNetMinor, row.currency, { showSymbol: true })} />
                            </td>
                            <td className="py-1.5 pr-3 text-right font-mono">
                              {formatBps(row.yocGrossBps, false)}
                            </td>
                            <td className="py-1.5 pr-3 text-right font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                              {formatBps(row.yocNetBps, false)}
                            </td>
                            <td className="py-1.5 text-right font-mono">
                              {row.forward12mEstimatedNetMinor !== null ? (
                                <MaskedValue
                                  value={formatMoney(row.forward12mEstimatedNetMinor, row.currency, {
                                    showSymbol: true
                                  })}
                                />
                              ) : (
                                '--'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {/* 4. Interactive What-If Stress Test & Lump-Sum vs N-Month DCA Sandbox */}
      {subTab === 'sandbox' ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {/* Stress Test Card */}
          <div
            data-testid="v14-whatif-stress-card"
            className="fv-panel flex flex-col gap-3.5 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity size={15} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
                <h3 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('analytics.stressTitle')}
                </h3>
              </div>
              {stressResult ? (
                <Badge tone={stressResult.triggersCashShortfall ? 'danger' : 'ok'}>
                  {stressResult.triggersCashShortfall ? (
                    <ShieldAlert size={11} strokeWidth={2} />
                  ) : (
                    <CheckCircle2 size={11} strokeWidth={2} />
                  )}
                  <span>
                    {stressResult.triggersCashShortfall
                      ? t('analytics.stressShortfallWarn')
                      : t('analytics.stressLiquidityOk')}
                  </span>
                </Badge>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                data-testid="v14-stress-preset-nasdaq"
                onClick={() => applyStressPreset('nasdaq')}
                className="fv-btn !h-7 !px-2.5 !text-[11px]"
              >
                {t('analytics.stressPresetNasdaq')}
              </button>
              <button
                type="button"
                data-testid="v14-stress-preset-global"
                onClick={() => applyStressPreset('global')}
                className="fv-btn !h-7 !px-2.5 !text-[11px]"
              >
                {t('analytics.stressPresetGlobal')}
              </button>
              <button
                type="button"
                onClick={() => applyStressPreset('cnhk')}
                className="fv-btn !h-7 !px-2.5 !text-[11px]"
              >
                {t('analytics.stressPresetCnHk')}
              </button>
              <button
                type="button"
                onClick={() => applyStressPreset('fx')}
                className="fv-btn !h-7 !px-2.5 !text-[11px]"
              >
                {t('analytics.stressPresetFx')}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {[
                { id: 'us', label: t('analytics.stressSliderUs'), val: usShockPct, set: setUsShockPct },
                { id: 'cn', label: t('analytics.stressSliderCn'), val: cnShockPct, set: setCnShockPct },
                { id: 'hk', label: t('analytics.stressSliderHk'), val: hkShockPct, set: setHkShockPct },
                { id: 'usd', label: t('analytics.stressSliderUsdFx'), val: usdFxShockPct, set: setUsdFxShockPct },
                { id: 'hkd', label: t('analytics.stressSliderHkdFx'), val: hkdFxShockPct, set: setHkdFxShockPct }
              ].map((slider) => (
                <label key={slider.id} className="flex flex-col gap-1 text-[11.5px]">
                  <div className="flex items-center justify-between">
                    <span style={{ color: 'var(--ink-secondary)' }}>{slider.label}</span>
                    <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                      {slider.val > 0 ? `+${slider.val}%` : `${slider.val}%`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-60}
                    max={30}
                    step={1}
                    value={slider.val}
                    onChange={(e) => {
                      setScenarioId('custom_slider')
                      slider.set(Number(e.target.value))
                    }}
                  />
                </label>
              ))}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                data-testid="v14-stress-run-btn"
                disabled={runningStress}
                onClick={() => void runStress()}
                className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
              >
                {t('analytics.stressRunBtn')}
              </button>
            </div>

            {stressResult ? (
              <div className="space-y-3 border-t pt-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <div className="rounded-[6px] border px-2.5 py-2" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('analytics.stressShockedNw')}</div>
                    <div className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums">
                      <MaskedValue value={formatMoney(stressResult.shockedNetWorthBaseMinor, baseCurrency, { showSymbol: true })} />
                    </div>
                  </div>
                  <div className="rounded-[6px] border px-2.5 py-2" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('analytics.stressDelta')}</div>
                    <div
                      className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                      style={{ color: stressResult.totalDeltaMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}
                    >
                      <MaskedValue value={formatSignedMinor(stressResult.totalDeltaMinor, baseCurrency)} />
                    </div>
                  </div>
                  <div className="rounded-[6px] border px-2.5 py-2" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('analytics.stressInvestableCash')}</div>
                    <div className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums">
                      <MaskedValue value={formatMoney(stressResult.shockedInvestableCashMinor, baseCurrency, { showSymbol: true })} />
                    </div>
                  </div>
                </div>

                {stressResult.holdings.length > 0 ? (
                  <div className="max-h-[180px] overflow-y-auto">
                    <table className="w-full border-collapse text-[11.5px] tabular-nums">
                      <thead>
                        <tr className="border-b text-left" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                          <th className="py-1 pr-2 font-medium">{t('analytics.stressColHolding')}</th>
                          <th className="py-1 pr-2 text-right font-medium">{t('analytics.stressColShocks')}</th>
                          <th className="py-1 text-right font-medium">{t('analytics.stressColImpact')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stressResult.holdings.slice(0, 12).map((h, idx) => (
                          <tr key={`${h.symbol}-${idx}`} className="border-b last:border-b-0" style={{ borderColor: 'var(--border-hairline)' }}>
                            <td className="py-1 pr-2 font-semibold">{h.symbol}</td>
                            <td className="py-1 pr-2 text-right font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {formatBps(h.appliedPriceShockBps)} / {formatBps(h.appliedFxShockBps)}
                            </td>
                            <td
                              className="py-1 text-right font-mono"
                              style={{ color: h.deltaBaseMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}
                            >
                              <MaskedValue value={formatSignedMinor(h.deltaBaseMinor, baseCurrency)} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Lump-Sum vs N-Month DCA Sandbox Card */}
          <div
            data-testid="v14-lumpsum-dca-card"
            className="fv-panel flex flex-col gap-3.5 p-4"
          >
            <div className="flex items-center gap-2">
              <Scale size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h3 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('analytics.dcaTitle')}
              </h3>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-[11.5px]">
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {t('analytics.dcaDeployAmount', { currency: baseCurrency })}
                </span>
                <input
                  type={privacyBlur ? 'password' : 'number'}
                  min={100}
                  step={1000}
                  value={deployMajorStr}
                  onChange={(e) => setDeployMajorStr(e.target.value)}
                  className="fv-input !h-8 !text-[12px]"
                />
              </label>

              <label className="flex flex-col gap-1 text-[11.5px]">
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--ink-secondary)' }}>{t('analytics.dcaMonths')}</span>
                  <span className="font-mono font-semibold">{dcaMonths}</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={24}
                  step={1}
                  value={dcaMonths}
                  onChange={(e) => setDcaMonths(Number(e.target.value))}
                />
              </label>

              <label className="flex flex-col gap-1 text-[11.5px]">
                <span style={{ color: 'var(--ink-secondary)' }}>{t('analytics.dcaFeeBps')}</span>
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={dcaFeeBps}
                  onChange={(e) => setDcaFeeBps(e.target.value)}
                  className="fv-input !h-8 !text-[12px]"
                />
              </label>

              <label className="flex flex-col gap-1 text-[11.5px]">
                <span style={{ color: 'var(--ink-secondary)' }}>{t('analytics.dcaMonthlyReturnBps')}</span>
                <input
                  type="number"
                  min={-2000}
                  max={2000}
                  value={dcaMonthlyRetBps}
                  onChange={(e) => setDcaMonthlyRetBps(e.target.value)}
                  className="fv-input !h-8 !text-[12px]"
                />
              </label>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                data-testid="v14-dca-run-btn"
                disabled={runningDca}
                onClick={() => void runDcaSimulation()}
                className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
              >
                <BarChart3 size={12} strokeWidth={1.9} />
                <span>{t('analytics.dcaRunBtn')}</span>
              </button>
            </div>

            {dcaResult ? (
              <div className="space-y-3 border-t pt-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                    <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {t('analytics.dcaLumpSumCard')}
                    </div>
                    <div className="mt-1.5 space-y-1 text-[11.5px] tabular-nums">
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.dcaEndingValue')}</span>
                        <span className="font-mono font-semibold">
                          <MaskedValue value={formatMoney(dcaResult.lumpSum.endingTotalBaseMinor, baseCurrency, { showSymbol: true })} />
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.dcaTotalFees')}</span>
                        <span className="font-mono">
                          <MaskedValue value={formatMoney(dcaResult.lumpSum.totalFeesBaseMinor, baseCurrency, { showSymbol: true })} />
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.dcaFinalDrift')}</span>
                        <span className="font-mono">{formatBps(dcaResult.lumpSum.finalMaxDriftBps, false)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--accent-soft)', borderColor: 'var(--accent-border)' }}>
                    <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {t('analytics.dcaScheduleCard', { months: dcaResult.dca.monthsN })}
                    </div>
                    <div className="mt-1.5 space-y-1 text-[11.5px] tabular-nums">
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.dcaEndingValue')}</span>
                        <span className="font-mono font-semibold">
                          <MaskedValue value={formatMoney(dcaResult.dca.endingTotalBaseMinor, baseCurrency, { showSymbol: true })} />
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.dcaTotalFees')}</span>
                        <span className="font-mono">
                          <MaskedValue value={formatMoney(dcaResult.dca.totalFeesBaseMinor, baseCurrency, { showSymbol: true })} />
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.dcaFinalDrift')}</span>
                        <span className="font-mono">{formatBps(dcaResult.dca.finalMaxDriftBps, false)}</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                >
                  <span style={{ color: 'var(--ink-secondary)' }}>{t('analytics.dcaComparisonDelta')}</span>
                  <span
                    className="font-mono font-semibold tabular-nums"
                    style={{
                      color:
                        dcaResult.comparison.endingValueDeltaDcaMinusLumpSumMinor >= 0
                          ? 'var(--pnl-up)'
                          : 'var(--pnl-down)'
                    }}
                  >
                    <MaskedValue
                      value={formatSignedMinor(
                        dcaResult.comparison.endingValueDeltaDcaMinusLumpSumMinor,
                        baseCurrency
                      )}
                    />
                  </span>
                </div>

                <div className="max-h-[160px] overflow-y-auto">
                  <table className="w-full border-collapse text-[11.5px] tabular-nums">
                    <thead>
                      <tr className="border-b text-left" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                        <th className="py-1 pr-2 font-medium">{t('analytics.dcaColMonth')}</th>
                        <th className="py-1 pr-2 text-right font-medium">{t('analytics.dcaColInstallment')}</th>
                        <th className="py-1 pr-2 text-right font-medium">{t('analytics.dcaColInvested')}</th>
                        <th className="py-1 text-right font-medium">{t('analytics.dcaColDrift')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dcaResult.dca.convergenceCurve.map((pt) => (
                        <tr key={pt.month} className="border-b last:border-b-0" style={{ borderColor: 'var(--border-hairline)' }}>
                          <td className="py-1 pr-2 font-mono">M{pt.month}</td>
                          <td className="py-1 pr-2 text-right font-mono">
                            <MaskedValue value={formatMoney(pt.installmentMinor, baseCurrency, { showSymbol: true })} />
                          </td>
                          <td className="py-1 pr-2 text-right font-mono">
                            <MaskedValue value={formatMoney(pt.investedPortfolioBaseMinor, baseCurrency, { showSymbol: true })} />
                          </td>
                          <td className="py-1 text-right font-mono">{formatBps(pt.endOfMonthMaxDriftBps, false)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  )
}
