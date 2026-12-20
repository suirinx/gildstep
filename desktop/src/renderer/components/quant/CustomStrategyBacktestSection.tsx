import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  GitCompareArrows,
  Play,
  SlidersHorizontal
} from 'lucide-react'
import {
  CartesianGrid,
  Line,
  LineChart as RechartsLineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import type {
  CustomStrategyBacktestExecutionMode,
  CustomStrategyOverfitRisk,
  Market,
  MergedDeclarativeStrategyDefinition
} from '@shared/types/domain'
import { getMarketLabels } from '@shared/engine/riskExposure'
import { formatDate, formatNumber, formatPercent, type AppLocale } from '@shared/i18n/runtime'
import { useSystemText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { DEFAULT_MASKED_PLACEHOLDER, MaskedValue } from '../common/MaskedValue'

const BACKTEST_MARKETS: readonly Market[] = [
  'US',
  'CN_A',
  'CN_ETF',
  'HK',
  'JP',
  'KR',
  'GOLD_CN',
  'GOLD_INTL',
  'CRYPTO'
]

export interface CustomStrategyBacktestSectionProps {
  mergedStrategies: MergedDeclarativeStrategyDefinition[]
  commissionBps: number
  slippageBps: number
}

function formatBpsPct(locale: AppLocale, bps: number | null | undefined, showSign = false): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const absFormatted = formatPercent(locale, Math.abs(bps) / 10_000, 2)
  if (bps < 0) return `-${absFormatted}`
  if (showSign && bps > 0) return `+${absFormatted}`
  return absFormatted
}

function formatDrawdownBps(locale: AppLocale, bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const absBps = Math.abs(bps)
  if (absBps === 0) return formatPercent(locale, 0, 2)
  return `-${formatPercent(locale, absBps / 10_000, 2)}`
}

function pnlColor(value: number | null | undefined): string {
  if (value === null || value === undefined || value === 0) return 'var(--ink-muted)'
  return value > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

function overfitRiskTone(risk: CustomStrategyOverfitRisk): BadgeTone {
  switch (risk) {
    case 'low':
      return 'ok'
    case 'moderate':
      return 'warn'
    case 'high':
      return 'danger'
    case 'insufficient_sample':
    default:
      return 'neutral'
  }
}

export function CustomStrategyBacktestSection({
  mergedStrategies,
  commissionBps,
  slippageBps
}: CustomStrategyBacktestSectionProps) {
  const { t } = useTranslation('intel')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const systemText = useSystemText()
  const marketLabels = useMemo(() => getMarketLabels(locale), [locale])

  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const positions = useAppStore((s) => s.positions)
  const watchlistItems = useAppStore((s) => s.watchlistItems)
  const customStrategyBacktest = useAppStore((s) => s.customStrategyBacktest)
  const runningCustomStrategyBacktest = useAppStore((s) => s.runningCustomStrategyBacktest)
  const customStrategyBacktestError = useAppStore((s) => s.customStrategyBacktestError)
  const runCustomStrategyBacktest = useAppStore((s) => s.runCustomStrategyBacktest)
  const pushToast = useAppStore((s) => s.pushToast)

  const quickPickItems = useMemo(() => {
    if (privacyBlur) return []
    const seen = new Set<string>()
    const list: Array<{ symbol: string; market: Market; label: string; bucket: 'holding' | 'watchlist' }> = []
    for (const pos of positions) {
      const sym = pos.asset.symbol.trim().toUpperCase()
      const key = `${pos.asset.market}:${sym}`
      if (!sym || seen.has(key)) continue
      seen.add(key)
      list.push({
        symbol: sym,
        market: pos.asset.market,
        label: sym,
        bucket: 'holding'
      })
    }
    for (const item of watchlistItems) {
      const sym = item.symbol.trim().toUpperCase()
      const key = `${item.market}:${sym}`
      if (!sym || seen.has(key)) continue
      seen.add(key)
      list.push({
        symbol: sym,
        market: item.market,
        label: sym,
        bucket: 'watchlist'
      })
    }
    return list.slice(0, 10)
  }, [positions, privacyBlur, watchlistItems])

  const [strategyId, setStrategyId] = useState<string>(
    () =>
      customStrategyBacktest?.strategyId ??
      mergedStrategies[0]?.strategyId ??
      'ma_golden_cross'
  )
  const [symbolDraft, setSymbolDraft] = useState<string>(
    () => customStrategyBacktest?.symbol ?? quickPickItems[0]?.symbol ?? 'SPY'
  )
  const [market, setMarket] = useState<Market>(
    () => customStrategyBacktest?.market ?? quickPickItems[0]?.market ?? 'US'
  )
  const [executionMode, setExecutionMode] = useState<CustomStrategyBacktestExecutionMode>(
    () => customStrategyBacktest?.executionMode ?? 'next_open'
  )
  const [stopLossDraft, setStopLossDraft] = useState<string>(() =>
    customStrategyBacktest?.stopLossPct != null ? String(customStrategyBacktest.stopLossPct) : ''
  )
  const [takeProfitDraft, setTakeProfitDraft] = useState<string>(() =>
    customStrategyBacktest?.takeProfitPct != null ? String(customStrategyBacktest.takeProfitPct) : ''
  )

  useEffect(() => {
    if (mergedStrategies.length > 0 && !mergedStrategies.some((s) => s.strategyId === strategyId)) {
      setStrategyId(mergedStrategies[0].strategyId)
    }
  }, [mergedStrategies, strategyId])

  const overfitRiskLabel = (risk: CustomStrategyOverfitRisk): string => {
    switch (risk) {
      case 'low':
        return t('customBtOverfitLow')
      case 'moderate':
        return t('customBtOverfitModerate')
      case 'high':
        return t('customBtOverfitHigh')
      case 'insufficient_sample':
      default:
        return t('customBtOverfitInsufficient')
    }
  }

  const parseOptionalPct = (raw: string): number | null => {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const parsed = Number.parseFloat(trimmed)
    if (!Number.isFinite(parsed) || parsed <= 0) return null
    return Math.min(99, Math.max(0.5, parsed))
  }

  const handleRunCustomBacktest = async () => {
    const cleanedSymbol = symbolDraft.trim().toUpperCase()
    if (!cleanedSymbol || !strategyId) return
    const res = await runCustomStrategyBacktest({
      strategyId,
      symbol: cleanedSymbol,
      market,
      executionMode,
      stopLossPct: parseOptionalPct(stopLossDraft),
      takeProfitPct: parseOptionalPct(takeProfitDraft),
      commissionBps,
      slippageBps
    })
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('settings:doctor.statusError'),
        description: res.message || ipcErrorText(res.error, locale)
      })
    }
  }

  const chartData = useMemo(() => {
    if (!customStrategyBacktest) return []
    return customStrategyBacktest.equityCurve.map((pt) => ({
      date: pt.date,
      shortDate: formatDate(locale, pt.date, { month: 'short', day: 'numeric' }),
      strategyNav: pt.strategyNav,
      benchmarkNav: pt.benchmarkNav
    }))
  }, [customStrategyBacktest, locale])

  const resultStrategyName = useMemo(() => {
    if (!customStrategyBacktest) return ''
    const matched = mergedStrategies.find((s) => s.strategyId === customStrategyBacktest.strategyId)
    if (matched) {
      return locale === 'en' ? matched.nameEn : matched.nameZh
    }
    return customStrategyBacktest.strategyName
  }, [customStrategyBacktest, locale, mergedStrategies])

  return (
    <section
      data-testid="custom-strategy-backtest-panel"
      className="fv-panel overflow-hidden !p-0"
    >
      {/* Header */}
      <div
        className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <SlidersHorizontal size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h3 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('customBtTitle')}
            </h3>
            <Badge tone="neutral">
              {t('customStratSummary', {
                builtin: mergedStrategies.filter((s) => s.source === 'builtin').length,
                custom: mergedStrategies.filter((s) => s.source === 'custom').length
              })}
            </Badge>
          </div>
          <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('customBtSubtitle')}
          </p>
        </div>
      </div>

      <div className="space-y-4 p-4">
        {/* Controls Row */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          {/* Strategy Select */}
          <label className="flex flex-col gap-1 text-[11.5px] md:col-span-4">
            <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('customBtStrategyLabel')}
            </span>
            <select
              data-testid="custom-bt-strategy-select"
              value={strategyId}
              onChange={(e) => setStrategyId(e.target.value)}
              className="fv-select !h-8 text-[12px]"
            >
              {mergedStrategies.map((strat) => {
                const name = locale === 'en' ? strat.nameEn : strat.nameZh
                const tag =
                  strat.source === 'custom'
                    ? t('customStratBadgeCustom')
                    : t('customStratBadgeBuiltin')
                return (
                  <option key={strat.strategyId} value={strat.strategyId}>
                    {name} ({tag})
                  </option>
                )
              })}
            </select>
          </label>

          {/* Symbol Input */}
          <label className="flex flex-col gap-1 text-[11.5px] md:col-span-2">
            <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('customBtSymbolLabel')}
            </span>
            <input
              type={privacyBlur ? 'password' : 'text'}
              data-testid="custom-bt-symbol-input"
              aria-label={t('customBtSymbolLabel')}
              maxLength={32}
              value={symbolDraft}
              onChange={(e) => setSymbolDraft(e.target.value)}
              placeholder={
                privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : t('customBtSymbolPlaceholder')
              }
              className="fv-input !h-8 font-mono text-[12px]"
            />
          </label>

          {/* Market Select */}
          <label className="flex flex-col gap-1 text-[11.5px] md:col-span-2">
            <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('customBtMarketLabel')}
            </span>
            <select
              data-testid="custom-bt-market-select"
              value={market}
              onChange={(e) => setMarket(e.target.value as Market)}
              className="fv-select !h-8 text-[12px]"
            >
              {BACKTEST_MARKETS.map((m) => (
                <option key={m} value={m}>
                  {marketLabels[m]}
                </option>
              ))}
            </select>
          </label>

          {/* Execution Mode Select */}
          <label className="flex flex-col gap-1 text-[11.5px] md:col-span-4">
            <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('customBtExecModeLabel')}
            </span>
            <select
              data-testid="custom-bt-exec-mode-select"
              value={executionMode}
              onChange={(e) =>
                setExecutionMode(e.target.value as CustomStrategyBacktestExecutionMode)
              }
              className="fv-select !h-8 text-[12px]"
            >
              <option value="next_open">{t('customBtExecNextOpen')}</option>
              <option value="same_close">{t('customBtExecSameClose')}</option>
            </select>
          </label>
        </div>

        {/* Optional Risk Controls + Quick-Pick + Run CTA */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-2.5">
            <label className="flex flex-col gap-1 text-[11.5px]">
              <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('customBtStopLossLabel')}
              </span>
              <input
                type="number"
                data-testid="custom-bt-stoploss-input"
                min={0}
                max={99}
                step={0.5}
                value={stopLossDraft}
                onChange={(e) => setStopLossDraft(e.target.value)}
                placeholder={t('optional')}
                className="fv-input !h-8 w-[108px] font-mono text-[12px] tabular-nums"
              />
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('customBtTakeProfitLabel')}
              </span>
              <input
                type="number"
                data-testid="custom-bt-takeprofit-input"
                min={0}
                max={500}
                step={0.5}
                value={takeProfitDraft}
                onChange={(e) => setTakeProfitDraft(e.target.value)}
                placeholder={t('optional')}
                className="fv-input !h-8 w-[108px] font-mono text-[12px] tabular-nums"
              />
            </label>

            {quickPickItems.length > 0 ? (
              <div
                data-testid="custom-bt-quick-pick"
                className="flex flex-wrap items-center gap-1.5 pb-0.5"
              >
                <span className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {t('customBtQuickPick')}:
                </span>
                <div className="fv-segmented flex-wrap">
                  {quickPickItems.map((item) => {
                    const active =
                      symbolDraft.trim().toUpperCase() === item.symbol && market === item.market
                    return (
                      <button
                        key={`${item.market}:${item.symbol}`}
                        type="button"
                        data-active={active ? 'true' : 'false'}
                        onClick={() => {
                          setSymbolDraft(item.symbol)
                          setMarket(item.market)
                        }}
                        className="fv-segmented-btn font-mono text-[11px]"
                      >
                        {item.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            data-testid="run-custom-backtest-btn"
            disabled={runningCustomStrategyBacktest || !symbolDraft.trim() || !strategyId}
            onClick={() => void handleRunCustomBacktest()}
            className="fv-btn fv-btn-primary !h-8 !px-3.5 !text-[12px]"
          >
            <Play size={12.5} strokeWidth={1.9} />
            <span>
              {runningCustomStrategyBacktest ? t('customBtRunning') : t('customBtRunBtn')}
            </span>
          </button>
        </div>

        {/* Error Alert */}
        {customStrategyBacktestError ? (
          <div
            role="alert"
            data-testid="custom-bt-error"
            className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
            <span>{systemText(customStrategyBacktestError)}</span>
          </div>
        ) : null}

        {/* Results Area */}
        {!customStrategyBacktest ? (
          <div
            data-testid="custom-bt-empty"
            className="rounded-[6px] border border-dashed px-4 py-6 text-center text-[12px]"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
          >
            {t('customBtEmpty')}
          </div>
        ) : (
          <div data-testid="custom-bt-results" className="space-y-3.5">
            {/* Result Meta Strip */}
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3.5 py-2 text-[11.5px]"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)'
              }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {resultStrategyName}
                </span>
                <Badge tone="accent">
                  <span className="font-mono">
                    <MaskedValue value={customStrategyBacktest.symbol} />
                  </span>
                </Badge>
                <Badge tone="neutral">{marketLabels[customStrategyBacktest.market]}</Badge>
                <Badge tone="neutral">
                  {customStrategyBacktest.executionMode === 'same_close'
                    ? t('customBtExecSameClose')
                    : t('customBtExecNextOpen')}
                </Badge>
                {customStrategyBacktest.stopLossPct !== null ? (
                  <Badge tone="warn">
                    {t('customBtSlTag', { pct: customStrategyBacktest.stopLossPct })}
                  </Badge>
                ) : null}
                {customStrategyBacktest.takeProfitPct !== null ? (
                  <Badge tone="ok">
                    {t('customBtTpTag', { pct: customStrategyBacktest.takeProfitPct })}
                  </Badge>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                {customStrategyBacktest.startDate && customStrategyBacktest.endDate ? (
                  <span>
                    {formatDate(locale, customStrategyBacktest.startDate)} →{' '}
                    {formatDate(locale, customStrategyBacktest.endDate)}
                  </span>
                ) : null}
                <span>
                  {t('customBtBarsMeta', { bars: customStrategyBacktest.barCount })}
                </span>
              </div>
            </div>

            {customStrategyBacktest.insufficientData ? (
              <div
                data-testid="custom-bt-insufficient"
                className="flex items-start gap-2 rounded-[6px] border px-3.5 py-2.5 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <AlertTriangle
                  size={14}
                  strokeWidth={1.85}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-warn)' }}
                />
                <div className="space-y-0.5">
                  <div className="font-semibold" style={{ color: 'var(--status-warn)' }}>
                    {t('customBtInsufficientTitle')}
                  </div>
                  {customStrategyBacktest.insufficientDataReason ? (
                    <div className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      {systemText(customStrategyBacktest.insufficientDataReason)}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : (
              <>
                {/* 7-KPI Summary Strip */}
                <div
                  data-testid="custom-bt-kpis"
                  className="grid grid-cols-2 divide-y rounded-[6px] border sm:grid-cols-4 lg:grid-cols-7 lg:divide-x lg:divide-y-0"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-surface)'
                  }}
                >
                  <div className="px-3 py-2.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtTotalReturn')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: pnlColor(customStrategyBacktest.summary.totalReturnBps) }}
                    >
                      {formatBpsPct(locale, customStrategyBacktest.summary.totalReturnBps, true)}
                    </div>
                  </div>

                  <div className="px-3 py-2.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtCagr')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: pnlColor(customStrategyBacktest.summary.cagrBps) }}
                    >
                      {formatBpsPct(locale, customStrategyBacktest.summary.cagrBps, true)}
                    </div>
                  </div>

                  <div className="px-3 py-2.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtMaxDd')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--status-danger)' }}
                    >
                      {formatDrawdownBps(locale, customStrategyBacktest.summary.maxDrawdownBps)}
                    </div>
                  </div>

                  <div className="px-3 py-2.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('quantBtSharpe')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {customStrategyBacktest.summary.sharpeRatio !== null
                        ? formatNumber(locale, customStrategyBacktest.summary.sharpeRatio, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2
                          })
                        : '--'}
                    </div>
                  </div>

                  <div className="px-3 py-2.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('customBtWinRate')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {formatPercent(locale, customStrategyBacktest.summary.winRatePct / 100, 1)}
                    </div>
                  </div>

                  <div className="px-3 py-2.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('customBtProfitFactor')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {customStrategyBacktest.summary.profitFactor !== null
                        ? formatNumber(locale, customStrategyBacktest.summary.profitFactor, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2
                          })
                        : '--'}
                    </div>
                  </div>

                  <div className="px-3 py-2.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('customBtTradesCount')}
                    </div>
                    <div
                      className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {customStrategyBacktest.summary.tradesCount}
                    </div>
                    {customStrategyBacktest.summary.tradesCount > 0 ? (
                      <div className="text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                        {t('customBtAvgHold', {
                          days: customStrategyBacktest.summary.avgHoldingDays.toFixed(1)
                        })}
                      </div>
                    ) : null}
                  </div>
                </div>

                {/* Normalized Recharts Dual-Line Equity Curve */}
                {chartData.length > 0 ? (
                  <div
                    data-testid="custom-bt-chart"
                    className="overflow-hidden rounded-[6px] border"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-surface)'
                    }}
                  >
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2 text-[11.5px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-chrome)'
                      }}
                    >
                      <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        <Activity size={13} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                        <span>{resultStrategyName}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px]">
                        <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--chart-primary)' }}>
                          <span
                            className="inline-block h-0.5 w-3.5"
                            style={{ backgroundColor: 'var(--chart-primary)' }}
                          />
                          <span>{t('customBtStrategyNav')}</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--chart-benchmark)' }}>
                          <span
                            className="inline-block h-0.5 w-3.5 border-t border-dashed"
                            style={{ borderColor: 'var(--chart-benchmark)' }}
                          />
                          <span>{t('customBtBenchmarkNav')}</span>
                        </span>
                      </div>
                    </div>

                    <div className="h-[224px] w-full px-2 py-2">
                      <ResponsiveContainer
                        width="100%"
                        height="100%"
                        initialDimension={{ width: 680, height: 210 }}
                      >
                        <RechartsLineChart
                          data={chartData}
                          margin={{ top: 8, right: 16, left: 4, bottom: 2 }}
                        >
                          <CartesianGrid
                            stroke="var(--border-hairline)"
                            strokeDasharray="3 3"
                            vertical={false}
                          />
                          <XAxis
                            dataKey="shortDate"
                            minTickGap={36}
                            interval="preserveStartEnd"
                            tick={{ fontSize: 10.5, fill: 'var(--ink-muted)' }}
                            axisLine={{ stroke: 'var(--border-hairline)' }}
                            tickLine={false}
                          />
                          <YAxis
                            width={52}
                            domain={['auto', 'auto']}
                            tick={{ fontSize: 10.5, fill: 'var(--ink-muted)' }}
                            axisLine={false}
                            tickLine={false}
                            tickFormatter={(val: number) => val.toFixed(1)}
                          />
                          <ReferenceLine
                            y={100}
                            stroke="var(--border-strong)"
                            strokeDasharray="3 3"
                          />
                          <Tooltip
                            content={({ active, payload }) => {
                              if (!active || !payload || payload.length === 0) return null
                              const row = payload[0]?.payload as (typeof chartData)[number] | undefined
                              if (!row) return null
                              return (
                                <div
                                  className="rounded-[6px] border px-3 py-2 text-[11.5px] tabular-nums"
                                  style={{
                                    backgroundColor: 'var(--bg-surface)',
                                    borderColor: 'var(--border-strong)',
                                    boxShadow: 'var(--shadow-popover)'
                                  }}
                                >
                                  <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                                    {formatDate(locale, row.date)}
                                  </div>
                                  <div className="mt-1 space-y-0.5 font-mono">
                                    <div style={{ color: 'var(--chart-primary)' }}>
                                      {t('customBtStrategyNav')}: {row.strategyNav.toFixed(2)}
                                    </div>
                                    <div style={{ color: 'var(--chart-benchmark)' }}>
                                      {t('customBtBenchmarkNav')}: {row.benchmarkNav.toFixed(2)}
                                    </div>
                                  </div>
                                </div>
                              )
                            }}
                          />
                          <Line
                            type="monotone"
                            dataKey="benchmarkNav"
                            name={t('customBtBenchmarkNav')}
                            stroke="var(--chart-benchmark)"
                            strokeWidth={1.6}
                            strokeDasharray="4 3"
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="strategyNav"
                            name={t('customBtStrategyNav')}
                            stroke="var(--chart-primary)"
                            strokeWidth={2}
                            dot={false}
                            isAnimationActive={false}
                          />
                        </RechartsLineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                ) : null}

                {/* Walk-Forward 70/30 Out-of-Sample Card */}
                <div
                  data-testid="custom-bt-walk-forward"
                  className="overflow-hidden rounded-[6px] border"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-surface)'
                  }}
                >
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-chrome)'
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <GitCompareArrows
                        size={14}
                        strokeWidth={1.85}
                        style={{ color: 'var(--accent)' }}
                      />
                      <span
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {t('customBtWfTitle')}
                      </span>
                      {customStrategyBacktest.walkForward.splitDate ? (
                        <Badge tone="neutral">
                          <span className="font-mono tabular-nums">
                            70/30 · {customStrategyBacktest.walkForward.splitDate}
                          </span>
                        </Badge>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {customStrategyBacktest.walkForward.degradationRatio !== null &&
                      Number.isFinite(customStrategyBacktest.walkForward.degradationRatio) ? (
                        <Badge tone="neutral">
                          <span className="font-mono tabular-nums">
                            OOS/IS{' '}
                            {formatNumber(locale, customStrategyBacktest.walkForward.degradationRatio, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2
                            })}
                            x
                          </span>
                        </Badge>
                      ) : null}
                      <span
                        data-testid="custom-bt-overfit-risk"
                        data-overfit-risk={customStrategyBacktest.walkForward.overfitRisk}
                      >
                        <Badge tone={overfitRiskTone(customStrategyBacktest.walkForward.overfitRisk)}>
                          {overfitRiskLabel(customStrategyBacktest.walkForward.overfitRisk)}
                        </Badge>
                      </span>
                    </div>
                  </div>

                  <div
                    className="grid grid-cols-1 divide-y md:grid-cols-2 md:divide-x md:divide-y-0"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    {/* In-Sample 70% */}
                    <div data-testid="custom-bt-wf-is" className="space-y-2 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {t('customBtWfInSample')}
                        </span>
                        <span className="font-mono text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                          {customStrategyBacktest.walkForward.inSample.startDate ?? '--'} →{' '}
                          {customStrategyBacktest.walkForward.inSample.endDate ?? '--'} ·{' '}
                          {t('customBtBarsMeta', {
                            bars: customStrategyBacktest.walkForward.inSample.barCount
                          })}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        <div>
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtTotalReturn')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                            style={{
                              color: pnlColor(customStrategyBacktest.walkForward.inSample.returnBps)
                            }}
                          >
                            {formatBpsPct(
                              locale,
                              customStrategyBacktest.walkForward.inSample.returnBps,
                              true
                            )}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtMaxDd')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                            style={{ color: 'var(--status-danger)' }}
                          >
                            {formatDrawdownBps(
                              locale,
                              customStrategyBacktest.walkForward.inSample.maxDrawdownBps
                            )}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtSharpe')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {customStrategyBacktest.walkForward.inSample.sharpeRatio !== null
                              ? formatNumber(
                                  locale,
                                  customStrategyBacktest.walkForward.inSample.sharpeRatio,
                                  { minimumFractionDigits: 2, maximumFractionDigits: 2 }
                                )
                              : '--'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('customBtWinRate')} / {t('customBtTradesCount')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {formatPercent(
                              locale,
                              customStrategyBacktest.walkForward.inSample.winRatePct / 100,
                              0
                            )}{' '}
                            / {customStrategyBacktest.walkForward.inSample.tradesCount}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Out-of-Sample 30% */}
                    <div data-testid="custom-bt-wf-oos" className="space-y-2 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {t('customBtWfOutSample')}
                        </span>
                        <span className="font-mono text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                          {customStrategyBacktest.walkForward.outOfSample.startDate ?? '--'} →{' '}
                          {customStrategyBacktest.walkForward.outOfSample.endDate ?? '--'} ·{' '}
                          {t('customBtBarsMeta', {
                            bars: customStrategyBacktest.walkForward.outOfSample.barCount
                          })}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        <div>
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtTotalReturn')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                            style={{
                              color: pnlColor(
                                customStrategyBacktest.walkForward.outOfSample.returnBps
                              )
                            }}
                          >
                            {formatBpsPct(
                              locale,
                              customStrategyBacktest.walkForward.outOfSample.returnBps,
                              true
                            )}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtMaxDd')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                            style={{ color: 'var(--status-danger)' }}
                          >
                            {formatDrawdownBps(
                              locale,
                              customStrategyBacktest.walkForward.outOfSample.maxDrawdownBps
                            )}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('quantBtSharpe')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {customStrategyBacktest.walkForward.outOfSample.sharpeRatio !== null
                              ? formatNumber(
                                  locale,
                                  customStrategyBacktest.walkForward.outOfSample.sharpeRatio,
                                  { minimumFractionDigits: 2, maximumFractionDigits: 2 }
                                )
                              : '--'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('customBtWinRate')} / {t('customBtTradesCount')}
                          </div>
                          <div
                            className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {formatPercent(
                              locale,
                              customStrategyBacktest.walkForward.outOfSample.winRatePct / 100,
                              0
                            )}{' '}
                            / {customStrategyBacktest.walkForward.outOfSample.tradesCount}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Bilingual Verdict Bar */}
                  <div
                    data-testid="custom-bt-wf-verdict"
                    className="border-t px-4 py-2.5 text-[11.5px] leading-relaxed"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-subtle)',
                      color: 'var(--ink-secondary)'
                    }}
                  >
                    <strong className="mr-1.5" style={{ color: 'var(--ink-primary)' }}>
                      {t('customBtWfVerdictLabel')}:
                    </strong>
                    <span>{customStrategyBacktest.walkForward.verdict}</span>
                  </div>
                </div>
              </>
            )}

            {/* Disclaimer */}
            <div
              className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11px]"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--ink-muted)'
              }}
            >
              <AlertTriangle size={13} strokeWidth={1.85} className="mt-0.5 shrink-0" />
              <span>{customStrategyBacktest.disclaimer || t('quantBtDisclaimer')}</span>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
