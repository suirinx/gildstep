import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Compass,
  Gauge,
  Globe,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Target
} from 'lucide-react'
import type {
  BenchmarkPulseItem,
  MacroRiskIndicatorCode,
  MacroRiskIndicatorItem,
  MarketRegimeLabel,
  TodayFocusCategory,
  TodayFocusItem,
  TodayFocusSeverity
} from '@shared/types/domain'
import { PRICE_SCALE } from '@shared/engine/money'
import { buildTodayFocusSummary } from '@shared/engine/todayFocus'
import { formatDate, formatNumber, formatPercent, type AppLocale } from '@shared/i18n/runtime'
import { useSystemText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

const CORE_PULSE_ORDER = ['CSI300', 'HSI', 'SP500', 'NDX100', 'N225', 'KOSPI'] as const
const MACRO_RISK_ORDER: readonly MacroRiskIndicatorCode[] = [
  'VIX',
  'US10Y',
  'DXY',
  'CSI500',
  'CHINEXT',
  'STAR50'
]

type MacroStressLevel = MacroRiskIndicatorItem['stressLevel']

function sortMacroItems(items: readonly MacroRiskIndicatorItem[]): MacroRiskIndicatorItem[] {
  const rankMap = new Map<string, number>(MACRO_RISK_ORDER.map((code, idx) => [code, idx]))
  const available = items.filter(
    (item) => item.value !== null || item.stressLevel !== 'unavailable'
  )
  const source = available.length > 0 ? available : [...items]
  return [...source].sort((a, b) => {
    const aRank = rankMap.get(a.code) ?? 99
    const bRank = rankMap.get(b.code) ?? 99
    if (aRank !== bRank) return aRank - bRank
    return a.code.localeCompare(b.code)
  })
}

function formatMacroValue(locale: AppLocale, item: MacroRiskIndicatorItem): string {
  if (item.value === null || !Number.isFinite(item.value)) return '--'
  const formatted = formatNumber(locale, item.value, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
  return item.unit === 'pct' ? `${formatted}%` : formatted
}

function formatMacroChangePct(locale: AppLocale, changePct: number | null): string | null {
  if (changePct === null || !Number.isFinite(changePct)) return null
  const absPct = formatPercent(locale, Math.abs(changePct) / 100, 2)
  if (changePct > 0) return `+${absPct}`
  if (changePct < 0) return `-${absPct}`
  return absPct
}

function macroStressTone(level: MacroStressLevel): BadgeTone {
  switch (level) {
    case 'calm':
      return 'ok'
    case 'elevated':
      return 'warn'
    case 'stress':
      return 'danger'
    default:
      return 'neutral'
  }
}

function macroStressBorderColor(level: MacroStressLevel): string {
  switch (level) {
    case 'calm':
      return 'var(--status-ok-border)'
    case 'elevated':
      return 'var(--status-warn-border)'
    case 'stress':
      return 'var(--status-danger-border)'
    default:
      return 'var(--border-hairline)'
  }
}

function macroStressDotColor(level: MacroStressLevel): string {
  switch (level) {
    case 'calm':
      return 'var(--status-ok)'
    case 'elevated':
      return 'var(--status-warn)'
    case 'stress':
      return 'var(--status-danger)'
    default:
      return 'var(--ink-muted)'
  }
}

function sortPulseItems(items: readonly BenchmarkPulseItem[]): BenchmarkPulseItem[] {
  const rankMap = new Map<string, number>(
    CORE_PULSE_ORDER.map((code, idx) => [code, idx])
  )
  const core = items.filter((item) => rankMap.has(item.code.toUpperCase()))
  const source = core.length > 0 ? core : [...items]
  return [...source]
    .sort((a, b) => {
      const aRank = rankMap.get(a.code.toUpperCase()) ?? 99
      const bRank = rankMap.get(b.code.toUpperCase()) ?? 99
      if (aRank !== bRank) return aRank - bRank
      return a.code.localeCompare(b.code)
    })
    .slice(0, 6)
}

function formatIndexLevel(locale: AppLocale, valueScaled: number | null): string {
  if (valueScaled === null || !Number.isFinite(valueScaled) || valueScaled <= 0) return '--'
  return formatNumber(locale, valueScaled / PRICE_SCALE, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
}

function formatChangeBps(locale: AppLocale, changeBps: number | null): string {
  if (changeBps === null || !Number.isFinite(changeBps)) return '--'
  const absPct = formatPercent(locale, Math.abs(changeBps) / 10_000, 2)
  if (changeBps > 0) return `+${absPct}`
  if (changeBps < 0) return `-${absPct}`
  return absPct
}

function changeColor(changeBps: number | null): string {
  if (changeBps === null || changeBps === 0) return 'var(--ink-muted)'
  return changeBps > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

function severityTone(severity: TodayFocusSeverity): BadgeTone {
  switch (severity) {
    case 'danger':
      return 'danger'
    case 'warn':
      return 'warn'
    case 'accent':
      return 'accent'
    default:
      return 'ok'
  }
}

function categoryIcon(category: TodayFocusCategory) {
  switch (category) {
    case 'shortfall':
      return AlertTriangle
    case 'risk':
      return ShieldAlert
    case 'watchlist':
      return Target
    case 'signal':
      return Sparkles
    case 'data_quality':
      return Activity
    default:
      return Compass
  }
}

function regimeTone(regime: MarketRegimeLabel): BadgeTone {
  switch (regime) {
    case 'risk_on':
      return 'ok'
    case 'balanced':
      return 'accent'
    case 'cautious':
      return 'warn'
    case 'risk_off':
      return 'danger'
    default:
      return 'neutral'
  }
}

export function TodayFocusPanel() {
  const { t } = useTranslation('overview')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const systemText = useSystemText()

  const benchmarkPulse = useAppStore((s) => s.benchmarkPulse)
  const marketRegime = useAppStore((s) => s.marketRegime)
  const macroRiskIndicators = useAppStore((s) => s.macroRiskIndicators)
  const loadingBenchmarkPulse = useAppStore((s) => s.loadingBenchmarkPulse)
  const loadingMacroRisk = useAppStore((s) => s.loadingMacroRisk)
  const refreshingBenchmarks = useAppStore((s) => s.refreshingBenchmarks)
  const cashMetrics = useAppStore((s) => s.cashMetrics)
  const riskExposure = useAppStore((s) => s.riskExposure)
  const watchlistItems = useAppStore((s) => s.watchlistItems)
  const watchlistNextActions = useAppStore((s) => s.watchlistNextActions)
  const decisionSignals = useAppStore((s) => s.decisionSignals)
  const waterfallAndHealth = useAppStore((s) => s.waterfallAndHealth)
  const positions = useAppStore((s) => s.positions)
  const overview = useAppStore((s) => s.overview)

  const loadBenchmarkPulse = useAppStore((s) => s.loadBenchmarkPulse)
  const loadMarketRegime = useAppStore((s) => s.loadMarketRegime)
  const loadMacroRiskIndicators = useAppStore((s) => s.loadMacroRiskIndicators)
  const refreshBenchmarks = useAppStore((s) => s.refreshBenchmarks)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const openDataDoctor = useAppStore((s) => s.openDataDoctor)
  const setActiveView = useAppStore((s) => s.setActiveView)

  const mountLoadedRef = useRef(false)
  const regimeMountLoadedRef = useRef(false)
  const macroMountLoadedRef = useRef(false)

  useEffect(() => {
    if (benchmarkPulse.length === 0 && !mountLoadedRef.current) {
      mountLoadedRef.current = true
      void loadBenchmarkPulse()
    }
  }, [benchmarkPulse.length, loadBenchmarkPulse])

  useEffect(() => {
    if (marketRegime === null && !regimeMountLoadedRef.current) {
      regimeMountLoadedRef.current = true
      void loadMarketRegime()
    }
  }, [marketRegime, loadMarketRegime])

  useEffect(() => {
    if (macroRiskIndicators === null && !macroMountLoadedRef.current) {
      macroMountLoadedRef.current = true
      void loadMacroRiskIndicators()
    }
  }, [macroRiskIndicators, loadMacroRiskIndicators])

  const pulseItems = useMemo(() => sortPulseItems(benchmarkPulse), [benchmarkPulse])
  const macroItems = useMemo(
    () => sortMacroItems(macroRiskIndicators?.items ?? []),
    [macroRiskIndicators]
  )

  const dataHealth = waterfallAndHealth?.dataHealth ?? null
  const missingPriceCount =
    dataHealth?.missingPriceCount ??
    positions.filter((p) => p.missingPrice && p.quantityScaled > 0).length
  const missingFxCount =
    dataHealth?.missingFxCount ?? (overview?.missingFxCurrencies?.length ?? 0)
  const staleQuoteCount = dataHealth?.staleQuoteCount ?? 0

  const focusSummary = useMemo(
    () =>
      buildTodayFocusSummary({
        shortfalls: cashMetrics?.accountShortfalls ?? [],
        riskExposure,
        watchlistItems,
        watchlistNextActions,
        decisionSignals,
        missingPriceCount,
        missingFxCount,
        staleQuoteCount,
        locale,
        t: (key, params) => String(t(key as never, params as never))
      }),
    [
      cashMetrics?.accountShortfalls,
      decisionSignals,
      locale,
      missingFxCount,
      missingPriceCount,
      riskExposure,
      staleQuoteCount,
      t,
      watchlistItems,
      watchlistNextActions
    ]
  )

  const handleRefreshIndices = async () => {
    await refreshBenchmarks()
    await Promise.all([
      loadBenchmarkPulse(),
      loadMarketRegime(),
      loadMacroRiskIndicators({ forceRefresh: true })
    ])
  }

  const macroStressLabel = (level: MacroStressLevel): string | null => {
    switch (level) {
      case 'calm':
        return t('focus.macroCalm')
      case 'elevated':
        return t('focus.macroElevated')
      case 'stress':
        return t('focus.macroStress')
      default:
        return null
    }
  }

  const resolvedRegime: MarketRegimeLabel = marketRegime?.regime ?? 'insufficient'
  const regimeBreadth = Math.round(marketRegime?.breadthPct ?? 0)
  const regimeLabel =
    resolvedRegime === 'risk_on'
      ? t('focus.regimeRiskOn', { breadth: regimeBreadth })
      : resolvedRegime === 'balanced'
        ? t('focus.regimeBalanced', { breadth: regimeBreadth })
        : resolvedRegime === 'cautious'
          ? t('focus.regimeCautious', { breadth: regimeBreadth })
          : resolvedRegime === 'risk_off'
            ? t('focus.regimeRiskOff', { breadth: regimeBreadth })
            : t('focus.regimeInsufficient')

  const handleFocusAction = (item: TodayFocusItem) => {
    if (item.category === 'data_quality') {
      openDataDoctor()
      return
    }
    if (
      (item.category === 'watchlist' || item.category === 'signal') &&
      (item.targetAssetId || item.targetSymbol)
    ) {
      void openInstrumentDossier({
        assetId: item.targetAssetId ?? null,
        symbol: item.targetSymbol ?? null,
        market: item.targetMarket ?? null
      })
      return
    }
    setActiveView(item.targetView)
  }

  const syncingIndices = refreshingBenchmarks || loadingBenchmarkPulse || loadingMacroRisk
  const macroSummaryLevel: MacroStressLevel = macroRiskIndicators?.summaryLevel ?? 'unavailable'
  const macroSummaryLabel = macroStressLabel(macroSummaryLevel)
  const macroTotalCount =
    macroRiskIndicators?.totalCount ?? (macroRiskIndicators?.items.length ?? 0)
  const macroAvailableCount =
    macroRiskIndicators?.coverageCount ??
    (macroRiskIndicators?.items.filter(
      (item) => item.value !== null || item.stressLevel !== 'unavailable'
    ).length ?? 0)
  const isMacroPartial = Boolean(
    macroRiskIndicators &&
      ((typeof macroRiskIndicators.coverageCount === 'number' &&
        typeof macroRiskIndicators.totalCount === 'number' &&
        macroRiskIndicators.totalCount > 0 &&
        macroRiskIndicators.coverageCount < macroRiskIndicators.totalCount) ||
        macroRiskIndicators.dataQuality?.status === 'partial')
  )

  return (
    <section
      aria-label={t('focus.title')}
      data-testid="today-focus-panel"
      className="fv-panel overflow-hidden !p-0"
    >
      {/* Top Strip: Global Market Pulse (6-column hairline grid) */}
      <div className="border-b" style={{ borderColor: 'var(--border-hairline)' }}>
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Globe size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h3
                className="m-0 text-[13px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('focus.indexPulse')}
              </h3>
              <span
                data-testid="macro-regime-badge"
                data-market-regime={resolvedRegime}
                className="inline-flex"
              >
                <Badge tone={regimeTone(resolvedRegime)}>{regimeLabel}</Badge>
              </span>
            </div>
            <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('focus.indexPulseHint')}
            </div>
          </div>

          <button
            type="button"
            disabled={syncingIndices}
            onClick={() => void handleRefreshIndices()}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <RefreshCw
              size={12}
              strokeWidth={1.85}
              className={syncingIndices ? 'animate-spin' : ''}
            />
            <span>{syncingIndices ? t('focus.syncingIndices') : t('focus.syncIndices')}</span>
          </button>
        </div>

        {pulseItems.length === 0 ? (
          <div
            className="px-4 py-3.5 text-center text-[12px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            {t('focus.noIndexData')}
          </div>
        ) : (
          <div
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px"
            style={{ backgroundColor: 'var(--border-hairline)' }}
          >
            {pulseItems.map((item) => {
              const displayName = systemText(item.name)
              const hasLevel = item.latestValueScaled !== null && item.latestValueScaled > 0
              return (
                <button
                  key={item.id}
                  type="button"
                  data-pulse-code={item.code}
                  onClick={() =>
                    void openInstrumentDossier({
                      assetId: null,
                      symbol: item.symbol ?? item.code,
                      market: item.market,
                      currency: item.currency
                    })
                  }
                  className="flex flex-col justify-between gap-1.5 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ backgroundColor: 'var(--bg-surface)' }}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className="truncate text-[11.5px] font-medium"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {displayName}
                    </span>
                    <span
                      className="shrink-0 font-mono text-[10px] tabular-nums"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {item.code}
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between gap-2 whitespace-nowrap">
                    <span
                      className="font-mono text-[14px] font-semibold tabular-nums"
                      style={{ color: hasLevel ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
                    >
                      {formatIndexLevel(locale, item.latestValueScaled)}
                    </span>
                    <span
                      className="font-mono text-[11.5px] font-medium tabular-nums"
                      style={{ color: changeColor(item.changeBps) }}
                    >
                      {formatChangeBps(locale, item.changeBps)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-1.5 text-[10.5px]">
                    <span className="truncate tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {item.latestDate
                        ? t('focus.asOf', {
                            date: formatDate(locale, item.latestDate, {
                              month: 'short',
                              day: 'numeric'
                            })
                          })
                        : '--'}
                    </span>
                    {item.isStale ? <Badge tone="warn">{t('focus.stale')}</Badge> : null}
                  </div>
                </button>
              )
            })}
          </div>
        )}

        {/* Compact Hairline Macro Risk & Broad Pulse Row */}
        {macroItems.length > 0 || isMacroPartial ? (
          <div
            data-testid="macro-risk-strip"
            data-summary-stress={macroSummaryLevel}
            className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-subtle)'
            }}
          >
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <Gauge size={13} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span
                className="text-[11.5px] font-semibold"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('focus.macroRiskTitle')}
              </span>
              {macroSummaryLabel ? (
                <Badge tone={macroStressTone(macroSummaryLevel)}>{macroSummaryLabel}</Badge>
              ) : null}
              {isMacroPartial ? (
                <span
                  data-testid="macro-partial-badge"
                  data-coverage-count={macroAvailableCount}
                  data-total-count={macroTotalCount}
                  className="inline-flex"
                >
                  <Badge tone="warn">
                    <AlertTriangle size={11} strokeWidth={1.9} className="shrink-0" />
                    <span>{t('focus.macroPartial')}</span>
                    {macroTotalCount > 0 ? (
                      <span className="font-mono tabular-nums">
                        ·{' '}
                        {t('focus.macroCoverage', {
                          count: macroAvailableCount,
                          total: macroTotalCount
                        })}
                      </span>
                    ) : null}
                  </Badge>
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {macroItems.map((item) => {
                const changeText = formatMacroChangePct(locale, item.changePct)
                const stressText = macroStressLabel(item.stressLevel)
                return (
                  <div
                    key={item.code}
                    data-macro-code={item.code}
                    data-stress-level={item.stressLevel}
                    className="inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-1 text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: macroStressBorderColor(item.stressLevel)
                    }}
                  >
                    <span
                      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: macroStressDotColor(item.stressLevel) }}
                    />
                    <span
                      className="font-mono font-semibold tabular-nums"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {item.code}
                    </span>
                    <span
                      className="font-mono font-semibold tabular-nums"
                      style={{
                        color: item.value !== null ? 'var(--ink-primary)' : 'var(--ink-muted)'
                      }}
                    >
                      {formatMacroValue(locale, item)}
                    </span>
                    {changeText ? (
                      <span
                        className="font-mono text-[10.5px] tabular-nums"
                        style={{ color: changeColor(item.changePct) }}
                      >
                        {changeText}
                      </span>
                    ) : null}
                    {stressText ? (
                      <Badge tone={macroStressTone(item.stressLevel)}>{stressText}</Badge>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}
      </div>

      {/* Bottom Section: Today's Focus Action Strip */}
      <div>
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <Compass size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h3
                className="m-0 text-[13px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('focus.title')}
              </h3>
              {focusSummary.items.length > 0 ? (
                <Badge
                  tone={
                    focusSummary.dangerCount > 0
                      ? 'danger'
                      : focusSummary.warnCount > 0
                        ? 'warn'
                        : 'accent'
                  }
                >
                  {t('focus.itemsCount', { count: focusSummary.items.length })}
                </Badge>
              ) : null}
            </div>
            <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('focus.subtitle')}
            </div>
          </div>
        </div>

        {focusSummary.items.length === 0 ? (
          <div
            data-testid="today-focus-all-clear"
            className="flex items-center gap-2 px-4 py-3 text-[12px]"
            style={{
              backgroundColor: 'var(--status-ok-soft)',
              color: 'var(--status-ok)'
            }}
          >
            <CheckCircle2 size={14} strokeWidth={1.85} className="shrink-0" />
            <span className="font-medium">{t('focus.focusAllClear')}</span>
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {focusSummary.items.map((item) => {
              const Icon = categoryIcon(item.category)
              const tone = severityTone(item.severity)
              return (
                <div
                  key={item.id}
                  data-focus-category={item.category}
                  data-focus-severity={item.severity}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <div className="mt-0.5 shrink-0">
                      <Badge tone={tone}>
                        <Icon size={12} strokeWidth={1.85} />
                      </Badge>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[12.5px] font-medium leading-snug"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {item.containsSensitiveAmount ? (
                          <MaskedValue value={item.title} />
                        ) : (
                          item.title
                        )}
                      </div>
                      <div
                        className="mt-0.5 truncate text-[11.5px]"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {item.containsSensitiveAmount ? (
                          <MaskedValue value={item.detail} />
                        ) : (
                          item.detail
                        )}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleFocusAction(item)}
                    className="fv-btn !h-7 shrink-0 !px-2.5 !text-[11.5px]"
                  >
                    <span>{item.actionLabel}</span>
                    <ArrowUpRight size={12} strokeWidth={1.85} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
