import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ClipboardCopy,
  Download,
  Globe,
  Info,
  Layers,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TrendingUp
} from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import type {
  AnnualAttributionPeriod,
  AnnualAttributionReport,
  AnnualReportMarketGroup,
  CurrencyCode,
  RebalanceBucketStatus,
  ViewScope
} from '@shared/types/domain'
import {
  ANNUAL_ATTRIBUTION_PRIVACY_MASK,
  formatAnnualAttributionCsv,
  formatAnnualAttributionMarkdown
} from '@shared/engine/annualAttribution'
import { currencyMinorFactor } from '@shared/engine/money'
import { formatMoney, formatNumber, formatPercent, type AppLocale } from '@shared/i18n/runtime'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { EmptyState } from '../common/EmptyState'
import { MaskedValue, maskAmountText } from '../common/MaskedValue'

export interface AnnualAttributionPanelProps {
  viewScope: ViewScope
  groupScopeKey: string
  onOpenRebalanceSimulator?: () => void
}

const DEFAULT_REBALANCE_LOOKBACK_DAYS = 30

function formatSignedBps(
  locale: AppLocale,
  bps: number | null | undefined,
  naText: string,
  showSign = true
): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return naText
  const absFormatted = formatPercent(locale, Math.abs(bps) / 10_000, 2)
  if (bps < 0) return `-${absFormatted}`
  if (showSign && bps > 0) return `+${absFormatted}`
  return absFormatted
}

function formatSignedMoney(
  locale: AppLocale,
  minor: number,
  currency: CurrencyCode,
  showSign = true
): string {
  const formatted = formatMoney(locale, Math.abs(minor), currency)
  if (minor < 0) return `-${formatted}`
  if (showSign && minor > 0) return `+${formatted}`
  return formatted
}

function pnlColor(value: number | null | undefined): string {
  if (value === null || value === undefined || value === 0) return 'var(--ink-muted)'
  return value > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

function rebalanceStatusTone(status: RebalanceBucketStatus): BadgeTone {
  switch (status) {
    case 'on_target':
      return 'ok'
    case 'needs_buy':
      return 'accent'
    case 'needs_trim':
      return 'warn'
    case 'in_progress':
      return 'neutral'
  }
}

function encodePeriodOption(period: AnnualAttributionPeriod): string {
  return typeof period === 'number' ? String(period) : period
}

function decodePeriodOption(raw: string, fallbackYear: number): AnnualAttributionPeriod {
  if (raw === 'trailing_12m' || raw === 'all_time') return raw
  const parsed = Number.parseInt(raw, 10)
  return Number.isInteger(parsed) && parsed >= 1970 && parsed <= 2100 ? parsed : fallbackYear
}

interface WaterfallChartDatum {
  key: string
  label: string
  chartValue: number
  rawMinor: number
  isNegative: boolean
  isZero: boolean
}

type AnnualAttributionReportDiagnostics = AnnualAttributionReport & {
  valuationIncomplete?: boolean
  economicallyExplained?: boolean
  arithmeticBalanced?: boolean
  incompleteReasons?: string[]
  missingFxCurrencies?: string[]
  missingPriceSymbols?: string[]
}

export function AnnualAttributionPanel({
  viewScope,
  groupScopeKey,
  onOpenRebalanceSimulator
}: AnnualAttributionPanelProps) {
  const { t } = useTranslation('rebalance')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)
  const report = useAppStore((s) => s.annualAttributionReport)
  const loading = useAppStore((s) => s.loadingAnnualAttribution)
  const errorMessage = useAppStore((s) => s.annualAttributionError)
  const loadAnnualAttribution = useAppStore((s) => s.loadAnnualAttribution)
  const pushToast = useAppStore((s) => s.pushToast)

  const currentYear = useMemo(() => new Date().getFullYear(), [])
  const previousYear = currentYear - 1
  const [selectedPeriod, setSelectedPeriod] = useState<AnnualAttributionPeriod>(currentYear)

  const fetchReport = useCallback(
    (period: AnnualAttributionPeriod) => {
      void loadAnnualAttribution({
        period,
        scope: viewScope,
        groupScopeKey,
        rebalanceLookbackDays: DEFAULT_REBALANCE_LOOKBACK_DAYS
      })
    },
    [groupScopeKey, loadAnnualAttribution, viewScope]
  )

  useEffect(() => {
    fetchReport(selectedPeriod)
  }, [fetchReport, selectedPeriod, locale, ledgerGeneration, snapshotRevision])

  const periodOptions = useMemo(
    () => [
      {
        value: String(currentYear),
        label: t('attribution.period.currentYear', { year: currentYear })
      },
      {
        value: String(previousYear),
        label: t('attribution.period.previousYear', { year: previousYear })
      },
      {
        value: 'trailing_12m',
        label: t('attribution.period.trailing12m')
      },
      {
        value: 'all_time',
        label: t('attribution.period.allTime')
      }
    ],
    [currentYear, previousYear, t]
  )

  const waterfallData = useMemo<WaterfallChartDatum[]>(() => {
    if (!report) return []
    const items = [
      {
        key: 'marketPrice',
        label: t('attribution.waterfall.marketPrice'),
        rawMinor: report.marketPriceContributionMinor
      },
      {
        key: 'fxCurrency',
        label: t('attribution.waterfall.fxCurrency'),
        rawMinor: report.fxCurrencyContributionMinor
      },
      {
        key: 'dividendInterest',
        label: t('attribution.waterfall.dividendInterest'),
        rawMinor: report.dividendInterestMinor
      },
      {
        key: 'feesAndTax',
        label: t('attribution.waterfall.feesAndTax'),
        rawMinor: report.feesAndWithholdingTaxMinor
      },
      {
        key: 'residual',
        label: t('attribution.waterfall.residual'),
        rawMinor: report.reconciliationResidualMinor
      }
    ]

    const minorFactor = currencyMinorFactor(report.baseCurrency)
    const maxAbsMinor = items.reduce((max, item) => Math.max(max, Math.abs(item.rawMinor)), 0)

    return items.map((item) => {
      // Under privacy mode, scale bar widths to relative [-100, 100] units so raw monetary figures never enter SVG DOM
      const chartValue = privacyBlur
        ? maxAbsMinor > 0
          ? Math.round((item.rawMinor / maxAbsMinor) * 100)
          : 0
        : Number((item.rawMinor / minorFactor).toFixed(2))
      return {
        key: item.key,
        label: item.label,
        chartValue,
        rawMinor: item.rawMinor,
        isNegative: item.rawMinor < 0,
        isZero: item.rawMinor === 0
      }
    })
  }, [privacyBlur, report, t])

  const marketLabel = useCallback(
    (group: AnnualReportMarketGroup): string => {
      switch (group) {
        case 'CN_A':
          return t('attribution.realized.markets.CN_A')
        case 'HK':
          return t('attribution.realized.markets.HK')
        case 'US':
          return t('attribution.realized.markets.US')
        case 'JP':
          return t('attribution.realized.markets.JP')
        case 'KR':
          return t('attribution.realized.markets.KR')
        default:
          return t('attribution.realized.markets.OTHER')
      }
    },
    [t]
  )

  const statusLabel = useCallback(
    (status: RebalanceBucketStatus): string => {
      switch (status) {
        case 'on_target':
          return t('attribution.rebalance.statusLabel.on_target')
        case 'needs_buy':
          return t('attribution.rebalance.statusLabel.needs_buy')
        case 'needs_trim':
          return t('attribution.rebalance.statusLabel.needs_trim')
        case 'in_progress':
          return t('attribution.rebalance.statusLabel.in_progress')
      }
    },
    [t]
  )

  const handleExportCsv = () => {
    if (!report) return
    const csv = formatAnnualAttributionCsv(report, locale, {
      privacyMask: privacyBlur,
      includeUtf8Bom: true
    })
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `gildstep-attribution-${encodePeriodOption(report.period)}.csv`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    pushToast({
      tone: 'ok',
      title: privacyBlur
        ? t('attribution.toast.csvExportedMasked')
        : t('attribution.toast.csvExported')
    })
  }

  const handleCopyMarkdown = async () => {
    if (!report) return
    const md = formatAnnualAttributionMarkdown(report, locale, {
      privacyMask: privacyBlur
    })
    try {
      await navigator.clipboard.writeText(md)
      pushToast({
        tone: 'ok',
        title: privacyBlur
          ? t('attribution.toast.mdCopiedMasked')
          : t('attribution.toast.mdCopied')
      })
    } catch {
      pushToast({
        tone: 'warn',
        title: t('attribution.toast.clipboardError')
      })
    }
  }

  const naText = t('attribution.kpi.na')

  const reportDiag = report as AnnualAttributionReportDiagnostics | null
  const valuationIncomplete = reportDiag?.valuationIncomplete === true
  const economicallyUnexplained =
    reportDiag != null &&
    (reportDiag.economicallyExplained === false || reportDiag.reconcilesExactly === false)
  const isCleanlyReconciled =
    reportDiag != null &&
    reportDiag.reconcilesExactly === true &&
    !valuationIncomplete &&
    reportDiag.economicallyExplained !== false
  const missingFxList = reportDiag?.missingFxCurrencies ?? []
  const missingPriceList = reportDiag?.missingPriceSymbols ?? []
  const incompleteReasons = reportDiag?.incompleteReasons ?? []
  const incompleteBadgeText =
    valuationIncomplete && economicallyUnexplained
      ? t('attribution.incompleteAndUnexplained')
      : valuationIncomplete
        ? t('attribution.incompleteValuation')
        : t('attribution.unexplainedResidual')
  const incompleteTooltip =
    incompleteReasons.length > 0 ? incompleteReasons.join('; ') : undefined

  return (
    <div className="flex flex-col gap-4" data-testid="annual-attribution-panel">
      {/* Control Toolbar */}
      <section className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <BarChart3
              size={15}
              strokeWidth={1.85}
              style={{ color: 'var(--accent)' }}
            />
            <h2
              className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('attribution.title')}
            </h2>
            {report ? (
              <Badge tone="neutral">
                {t('attribution.rangeBadge', {
                  start: report.periodStartDate,
                  end: report.periodEndDate
                })}
              </Badge>
            ) : null}
            {report ? <Badge tone="accent">{report.baseCurrency}</Badge> : null}
            {privacyBlur ? <Badge tone="warn">{t('attribution.privacyBadge')}</Badge> : null}
          </div>
          <p className="mt-1 mb-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            {t('attribution.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor="attribution-period-select"
            className="text-[12px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            {t('attribution.periodLabel')}
          </label>
          <select
            id="attribution-period-select"
            data-testid="attribution-period-select"
            value={encodePeriodOption(selectedPeriod)}
            onChange={(e) => setSelectedPeriod(decodePeriodOption(e.target.value, currentYear))}
            className="fv-select !h-7 !text-[12px]"
          >
            {periodOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            data-testid="attribution-refresh-btn"
            disabled={loading}
            onClick={() => fetchReport(selectedPeriod)}
            className="fv-btn !h-7 !px-2.5 !text-[12px]"
          >
            <RefreshCw size={12.5} strokeWidth={1.85} className={loading ? 'fv-spin' : ''} />
            <span>{t('attribution.refresh')}</span>
          </button>

          <button
            type="button"
            data-testid="attribution-export-csv-btn"
            disabled={!report}
            onClick={handleExportCsv}
            className="fv-btn !h-7 !px-2.5 !text-[12px]"
          >
            <Download size={12.5} strokeWidth={1.85} />
            <span>{t('attribution.exportCsv')}</span>
          </button>

          <button
            type="button"
            data-testid="attribution-copy-md-btn"
            disabled={!report}
            onClick={() => void handleCopyMarkdown()}
            className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[12px]"
          >
            <ClipboardCopy size={12.5} strokeWidth={1.85} />
            <span>{t('attribution.copyMarkdown')}</span>
          </button>
        </div>
      </section>

      {errorMessage ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[6px] border px-3.5 py-2.5 text-[12px]"
          style={{
            backgroundColor: 'var(--status-danger-soft)',
            borderColor: 'var(--status-danger-border)',
            color: 'var(--status-danger)'
          }}
        >
          <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {loading && !report ? (
        <div
          className="fv-panel flex h-[220px] items-center justify-center text-[12.5px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          {t('attribution.loading')}
        </div>
      ) : !report ? (
        <EmptyState
          icon={<BarChart3 size={19} strokeWidth={1.75} />}
          title={t('attribution.empty.title')}
          description={t('attribution.empty.description')}
        />
      ) : (
        <>
          {/* 1. Summary KPI Strip */}
          <section
            data-testid="attribution-kpi-strip"
            className="fv-panel overflow-hidden !p-0"
          >
            <div
              className="grid grid-cols-1 divide-y sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="px-4 py-3">
                <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('attribution.kpi.totalGain')}
                </div>
                <div
                  className="mt-1 font-mono text-[16px] font-semibold tabular-nums"
                  style={{ color: pnlColor(report.totalGainMinor) }}
                >
                  <MaskedValue
                    value={formatSignedMoney(locale, report.totalGainMinor, report.baseCurrency)}
                    maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                  />
                </div>
                <div
                  className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] tabular-nums"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <span>
                    {t('attribution.kpi.endNetWorth')}:{' '}
                    <MaskedValue
                      value={formatMoney(locale, report.endNetWorthMinor, report.baseCurrency)}
                      maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                    />
                  </span>
                  <span>
                    {t('attribution.kpi.netFlow')}:{' '}
                    <MaskedValue
                      value={formatSignedMoney(locale, report.netExternalFlowMinor, report.baseCurrency)}
                      maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                    />
                  </span>
                </div>
              </div>

              <div className="px-4 py-3">
                <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('attribution.kpi.twr')}
                </div>
                <div
                  className="mt-1 font-mono text-[16px] font-semibold tabular-nums"
                  style={{ color: pnlColor(report.twrBps) }}
                >
                  {formatSignedBps(locale, report.twrBps, naText)}
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('attribution.kpi.twrHint')}
                </div>
              </div>

              <div className="px-4 py-3">
                <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('attribution.kpi.xirr')}
                </div>
                <div
                  className="mt-1 font-mono text-[16px] font-semibold tabular-nums"
                  style={{ color: pnlColor(report.xirrBps) }}
                >
                  {formatSignedBps(locale, report.xirrBps, naText)}
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('attribution.kpi.xirrHint')}
                </div>
              </div>

              <div className="px-4 py-3">
                <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('attribution.kpi.timingGap')}
                </div>
                <div
                  className="mt-1 font-mono text-[16px] font-semibold tabular-nums"
                  style={{ color: pnlColor(report.timingCashflowGapBps) }}
                >
                  {formatSignedBps(locale, report.timingCashflowGapBps, naText)}
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {report.timingCashflowGapBps === null
                    ? t('attribution.kpi.timingNeutral')
                    : report.timingCashflowGapBps >= 0
                      ? t('attribution.kpi.timingPositive')
                      : t('attribution.kpi.timingNegative')}
                </div>
              </div>
            </div>
          </section>

          {/* 2. 5-Component Attribution Bar Chart + FX Breakdown Side-by-Side */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Waterfall Bar Chart */}
            <section
              data-testid="attribution-waterfall-chart"
              className="fv-panel flex flex-col gap-3 px-4 py-3 lg:col-span-7"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                    <TrendingUp
                      size={14}
                      strokeWidth={1.85}
                      style={{ color: 'var(--accent)' }}
                    />
                    <span>{t('attribution.waterfall.title')}</span>
                  </div>
                  <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('attribution.waterfall.subtitle')}
                  </p>
                </div>
                {isCleanlyReconciled ? (
                  <span data-testid="attribution-reconciliation-badge" data-status="reconciled">
                    <Badge tone="ok">
                      <ShieldCheck size={11.5} strokeWidth={1.9} />
                      <span>{t('attribution.reconciled')}</span>
                    </Badge>
                  </span>
                ) : (
                  <span
                    data-testid="attribution-reconciliation-badge"
                    data-status={valuationIncomplete ? 'incomplete' : 'unexplained'}
                  >
                    <Badge tone="warn" title={incompleteTooltip}>
                      <AlertTriangle size={11.5} strokeWidth={1.9} />
                      <span>{incompleteBadgeText}</span>
                    </Badge>
                  </span>
                )}
              </div>

              {!isCleanlyReconciled ? (
                <div
                  role="status"
                  data-testid="attribution-incomplete-banner"
                  className="flex flex-wrap items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--status-warn-soft)',
                    borderColor: 'var(--status-warn-border)',
                    color: 'var(--ink-primary)'
                  }}
                >
                  <AlertTriangle
                    size={13.5}
                    strokeWidth={1.85}
                    className="mt-0.5 shrink-0"
                    style={{ color: 'var(--status-warn)' }}
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div>{t('attribution.incompleteNotice')}</div>
                    {missingFxList.length > 0 ? (
                      <div style={{ color: 'var(--status-warn)' }}>
                        {t('attribution.incompleteMissingFx', {
                          currencies: missingFxList.join(', ')
                        })}
                      </div>
                    ) : null}
                    {missingPriceList.length > 0 && !privacyBlur ? (
                      <div style={{ color: 'var(--status-warn)' }}>
                        {t('attribution.incompleteMissingPrice', {
                          symbols: missingPriceList.join(', ')
                        })}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={waterfallData}
                    layout="vertical"
                    margin={{ top: 6, right: 18, left: 8, bottom: 6 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                    <XAxis
                      type="number"
                      tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                      tickFormatter={(v: number) =>
                        maskAmountText(
                          formatNumber(locale, Number(v)),
                          privacyBlur,
                          ANNUAL_ATTRIBUTION_PRIVACY_MASK
                        )
                      }
                    />
                    <YAxis
                      type="category"
                      dataKey="label"
                      width={132}
                      tick={{ fontSize: 11.5, fill: 'var(--ink-secondary)' }}
                    />
                    <ReferenceLine x={0} stroke="var(--border-strong)" />
                    <Tooltip
                      cursor={{ fill: 'var(--bg-hover)' }}
                      contentStyle={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        borderRadius: '8px',
                        boxShadow: 'var(--shadow-popover)',
                        fontSize: '12px',
                        color: 'var(--ink-primary)'
                      }}
                      formatter={(_value: unknown, _name: unknown, item: { payload?: WaterfallChartDatum }) => {
                        const rawMinor = item?.payload?.rawMinor ?? 0
                        const display = privacyBlur
                          ? ANNUAL_ATTRIBUTION_PRIVACY_MASK
                          : formatSignedMoney(locale, rawMinor, report.baseCurrency)
                        return [display, t('attribution.waterfall.valueLabel')]
                      }}
                    />
                    <Bar dataKey="chartValue" radius={[4, 4, 4, 4]} barSize={20}>
                      {waterfallData.map((entry) => (
                        <Cell
                          key={entry.key}
                          fill={
                            entry.isZero
                              ? 'var(--ink-muted)'
                              : entry.key === 'residual'
                                ? 'var(--chart-series-4, var(--ink-muted))'
                                : entry.key === 'dividendInterest' && !entry.isNegative
                                  ? 'var(--chart-primary, var(--accent))'
                                  : entry.key === 'fxCurrency' && !entry.isNegative
                                    ? 'var(--chart-series-2, var(--pnl-up))'
                                    : entry.isNegative
                                      ? 'var(--pnl-down)'
                                      : 'var(--pnl-up)'
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              {/* Scannable numeric strip beneath chart */}
              <div
                className="grid grid-cols-2 gap-2 border-t pt-2.5 text-[11.5px] sm:grid-cols-5"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                {waterfallData.map((item) => (
                  <div key={item.key} className="min-w-0">
                    <div className="truncate text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {item.label}
                    </div>
                    <div
                      className="mt-0.5 font-mono font-semibold tabular-nums"
                      style={{ color: pnlColor(item.rawMinor) }}
                    >
                      <MaskedValue
                        value={formatSignedMoney(locale, item.rawMinor, report.baseCurrency)}
                        maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* FX Currency Breakdown Table */}
            <section
              data-testid="attribution-fx-table"
              className="fv-panel flex flex-col gap-3 px-4 py-3 lg:col-span-5"
            >
              <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                <Globe
                  size={14}
                  strokeWidth={1.85}
                  style={{ color: 'var(--accent)' }}
                />
                <span>{t('attribution.fx.title')}</span>
              </div>

              {report.fxBreakdown.length === 0 ? (
                <div
                  className="flex flex-1 items-center justify-center rounded-[6px] border px-4 py-8 text-center text-[12px]"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  {t('attribution.fx.empty')}
                </div>
              ) : (
                <div
                  className="overflow-x-auto rounded-[6px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr
                        className="border-b text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <th className="px-3 py-2">{t('attribution.fx.currency')}</th>
                        <th className="px-2.5 py-2 text-right">{t('attribution.fx.avgExposure')}</th>
                        <th className="px-2.5 py-2 text-right">{t('attribution.fx.rateMove')}</th>
                        <th className="px-2.5 py-2 text-right">{t('attribution.fx.fxChange')}</th>
                        <th className="px-3 py-2 text-right">{t('attribution.fx.fxGain')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                      {report.fxBreakdown.map((fx) => (
                        <tr key={fx.currency} className="fv-table-row hover:bg-[var(--bg-hover)]">
                          <td className="px-3 py-2 font-semibold">{fx.currency}</td>
                          <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                            <MaskedValue
                              value={formatMoney(locale, fx.exposureAvgMinor, report.baseCurrency)}
                              maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                            />
                          </td>
                          <td
                            className="px-2.5 py-2 text-right font-mono text-[11px] tabular-nums"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            {fx.startFxRate.toFixed(4)} → {fx.endFxRate.toFixed(4)}
                          </td>
                          <td
                            className="px-2.5 py-2 text-right font-mono tabular-nums"
                            style={{ color: pnlColor(fx.fxReturnBps) }}
                          >
                            {formatSignedBps(locale, fx.fxReturnBps, naText)}
                          </td>
                          <td
                            className="px-3 py-2 text-right font-mono font-semibold tabular-nums"
                            style={{ color: pnlColor(fx.fxGainMinor) }}
                          >
                            <MaskedValue
                              value={formatSignedMoney(locale, fx.fxGainMinor, report.baseCurrency)}
                              maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {/* 3. Market Realized P&L (FIFO) & Holding Term Table */}
          <section
            data-testid="attribution-realized-pnl-section"
            className="fv-panel flex flex-col gap-3 px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                <Layers
                  size={14}
                  strokeWidth={1.85}
                  style={{ color: 'var(--accent)' }}
                />
                <span>{t('attribution.realized.title')}</span>
              </div>
              <Badge tone="neutral">
                {t('attribution.realized.lots')}: {report.realizedPnl.totals.closedLotsCount}
              </Badge>
            </div>

            {report.realizedPnl.byMarket.length === 0 ? (
              <div
                className="rounded-[6px] border px-4 py-6 text-center text-[12px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-muted)'
                }}
              >
                {t('attribution.realized.empty')}
              </div>
            ) : (
              <div
                className="overflow-x-auto rounded-[6px] border"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead>
                    <tr
                      className="border-b text-[11px] font-medium"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-3 py-2">{t('attribution.realized.market')}</th>
                      <th className="px-2.5 py-2 text-right">{t('attribution.realized.lots')}</th>
                      <th className="px-2.5 py-2 text-right">{t('attribution.realized.shortTerm')}</th>
                      <th className="px-2.5 py-2 text-right">{t('attribution.realized.longTerm')}</th>
                      <th className="px-2.5 py-2 text-right">{t('attribution.realized.totalPnl')}</th>
                      <th className="px-2.5 py-2 text-right">{t('attribution.realized.grossDiv')}</th>
                      <th className="px-2.5 py-2 text-right">{t('attribution.realized.wht')}</th>
                      <th className="px-3 py-2 text-right">{t('attribution.realized.fees')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                    {report.realizedPnl.byMarket.map((m) => (
                      <tr key={m.market} className="fv-table-row hover:bg-[var(--bg-hover)]">
                        <td className="px-3 py-2 font-medium">{marketLabel(m.market)}</td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                          {m.closedLotsCount}
                        </td>
                        <td
                          className="px-2.5 py-2 text-right font-mono tabular-nums"
                          style={{ color: pnlColor(m.shortTermGainMinor) }}
                        >
                          <MaskedValue
                            value={formatSignedMoney(locale, m.shortTermGainMinor, report.baseCurrency)}
                            maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                          />
                        </td>
                        <td
                          className="px-2.5 py-2 text-right font-mono tabular-nums"
                          style={{ color: pnlColor(m.longTermGainMinor) }}
                        >
                          <MaskedValue
                            value={formatSignedMoney(locale, m.longTermGainMinor, report.baseCurrency)}
                            maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                          />
                        </td>
                        <td
                          className="px-2.5 py-2 text-right font-mono font-semibold tabular-nums"
                          style={{ color: pnlColor(m.realizedGainMinor) }}
                        >
                          <MaskedValue
                            value={formatSignedMoney(locale, m.realizedGainMinor, report.baseCurrency)}
                            maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                          />
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                          <MaskedValue
                            value={formatMoney(locale, m.grossDividendsMinor, report.baseCurrency)}
                            maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                          />
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                          <MaskedValue
                            value={formatMoney(locale, m.withholdingTaxMinor, report.baseCurrency)}
                            maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                          />
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          <MaskedValue
                            value={formatMoney(locale, m.feesMinor, report.baseCurrency)}
                            maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr
                      className="border-t font-semibold"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <td className="px-3 py-2">{t('attribution.realized.totalRow')}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                        {report.realizedPnl.totals.closedLotsCount}
                      </td>
                      <td
                        className="px-2.5 py-2 text-right font-mono tabular-nums"
                        style={{ color: pnlColor(report.realizedPnl.totals.shortTermGainMinor) }}
                      >
                        <MaskedValue
                          value={formatSignedMoney(
                            locale,
                            report.realizedPnl.totals.shortTermGainMinor,
                            report.baseCurrency
                          )}
                          maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                        />
                      </td>
                      <td
                        className="px-2.5 py-2 text-right font-mono tabular-nums"
                        style={{ color: pnlColor(report.realizedPnl.totals.longTermGainMinor) }}
                      >
                        <MaskedValue
                          value={formatSignedMoney(
                            locale,
                            report.realizedPnl.totals.longTermGainMinor,
                            report.baseCurrency
                          )}
                          maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                        />
                      </td>
                      <td
                        className="px-2.5 py-2 text-right font-mono tabular-nums"
                        style={{ color: pnlColor(report.realizedPnl.totals.realizedGainMinor) }}
                      >
                        <MaskedValue
                          value={formatSignedMoney(
                            locale,
                            report.realizedPnl.totals.realizedGainMinor,
                            report.baseCurrency
                          )}
                          maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                        />
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                        <MaskedValue
                          value={formatMoney(
                            locale,
                            report.realizedPnl.totals.grossDividendsMinor,
                            report.baseCurrency
                          )}
                          maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                        />
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                        <MaskedValue
                          value={formatMoney(
                            locale,
                            report.realizedPnl.totals.withholdingTaxMinor,
                            report.baseCurrency
                          )}
                          maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                        />
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        <MaskedValue
                          value={formatMoney(
                            locale,
                            report.realizedPnl.totals.feesMinor,
                            report.baseCurrency
                          )}
                          maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                        />
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}

            {report.estimatedUsWithholdingTaxMinor > 0 ? (
              <div
                className="flex flex-wrap items-center gap-1.5 rounded-[6px] border px-3 py-2 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <Info size={13} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>
                  {t('attribution.realized.estUsWht', {
                    rate: formatPercent(locale, report.usDividendWithholdingRateBps / 10_000, 2)
                  })}
                </span>
                <strong className="font-mono tabular-nums">
                  <MaskedValue
                    value={formatMoney(
                      locale,
                      report.estimatedUsWithholdingTaxMinor,
                      report.baseCurrency
                    )}
                    maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                  />
                </strong>
              </div>
            ) : null}
          </section>

          {/* 4. US 30-Day Wash Sale Warning List & Explicit Non-Tax-Advice Disclaimer */}
          <section
            data-testid="attribution-wash-sale-section"
            className="fv-panel flex flex-col gap-3 px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                <ShieldAlert
                  size={14}
                  strokeWidth={1.85}
                  style={{
                    color:
                      report.washSaleFlags.length > 0
                        ? 'var(--status-warn)'
                        : 'var(--status-ok)'
                  }}
                />
                <span>{t('attribution.washSale.title')}</span>
              </div>
              <Badge tone={report.washSaleFlags.length > 0 ? 'warn' : 'ok'}>
                {report.washSaleFlags.length > 0
                  ? t('attribution.washSale.countBadge', { count: report.washSaleFlags.length })
                  : t('attribution.washSale.cleanBadge')}
              </Badge>
            </div>

            {report.washSaleFlags.length === 0 ? (
              <div
                className="flex items-center gap-2 rounded-[6px] border px-3.5 py-2.5 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-ok-soft)',
                  borderColor: 'var(--status-ok-border)',
                  color: 'var(--status-ok)'
                }}
              >
                <CheckCircle2 size={14} strokeWidth={1.85} className="shrink-0" />
                <span>{t('attribution.washSale.empty')}</span>
              </div>
            ) : (
              <div
                className="overflow-x-auto rounded-[6px] border"
                style={{ borderColor: 'var(--status-warn-border)' }}
              >
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead>
                    <tr
                      className="border-b text-[11px] font-medium"
                      style={{
                        backgroundColor: 'var(--status-warn-soft)',
                        borderColor: 'var(--status-warn-border)',
                        color: 'var(--status-warn)'
                      }}
                    >
                      <th className="px-3 py-2">{t('attribution.washSale.symbol')}</th>
                      <th className="px-2.5 py-2">{t('attribution.washSale.saleDate')}</th>
                      <th className="px-2.5 py-2">{t('attribution.washSale.replacementDate')}</th>
                      <th className="px-2.5 py-2 text-right">{t('attribution.washSale.daysApart')}</th>
                      <th className="px-2.5 py-2 text-right">{t('attribution.washSale.affectedQty')}</th>
                      <th className="px-2.5 py-2 text-right">{t('attribution.washSale.realizedLoss')}</th>
                      <th className="px-3 py-2 text-right">{t('attribution.washSale.disallowedLoss')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                    {report.washSaleFlags.map((flag, idx) => (
                      <tr
                        key={`${flag.symbol}-${flag.saleDate}-${flag.replacementBuyDate}-${idx}`}
                        className="hover:bg-[var(--bg-subtle)]"
                      >
                        <td className="px-3 py-2 font-mono font-semibold">{flag.symbol}</td>
                        <td className="px-2.5 py-2 font-mono tabular-nums">{flag.saleDate}</td>
                        <td className="px-2.5 py-2 font-mono tabular-nums">
                          {flag.replacementBuyDate}
                        </td>
                        <td className="px-2.5 py-2 text-right">
                          <Badge tone="warn">
                            {flag.daysApart >= 0 ? `+${flag.daysApart}d` : `${flag.daysApart}d`}
                          </Badge>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                          <MaskedValue
                            value={formatNumber(locale, flag.affectedQuantity)}
                            maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                          />
                        </td>
                        <td
                          className="px-2.5 py-2 text-right font-mono tabular-nums"
                          style={{ color: 'var(--status-danger)' }}
                        >
                          <MaskedValue
                            value={formatMoney(locale, flag.realizedLossMinor, report.baseCurrency)}
                            maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                          />
                        </td>
                        <td
                          className="px-3 py-2 text-right font-mono font-semibold tabular-nums"
                          style={{ color: 'var(--status-warn)' }}
                        >
                          <MaskedValue
                            value={formatMoney(
                              locale,
                              flag.estimatedDisallowedLossMinor,
                              report.baseCurrency
                            )}
                            maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Mandatory Non-Tax-Advice Disclaimer */}
            <div
              data-testid="attribution-tax-disclaimer"
              className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px] leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-secondary)'
              }}
            >
              <AlertTriangle
                size={13.5}
                strokeWidth={1.85}
                className="mt-0.5 shrink-0"
                style={{ color: 'var(--status-warn)' }}
              />
              <div>
                <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('attribution.washSale.disclaimerTitle')}
                </div>
                <p className="mt-0.5 mb-0">
                  {locale === 'en' ? report.taxDisclaimer.en : report.taxDisclaimer.zh}
                </p>
              </div>
            </div>
          </section>

          {/* 5. Rebalance Execution Progress Checklist */}
          <section
            data-testid="attribution-rebalance-progress"
            className="fv-panel flex flex-col gap-3 px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                <CheckCircle2 size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>{t('attribution.rebalance.title')}</span>
              </div>

              {report.rebalanceProgress ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={
                      report.rebalanceProgress.alignmentScore >= 85
                        ? 'ok'
                        : report.rebalanceProgress.alignmentScore >= 60
                          ? 'warn'
                          : 'danger'
                    }
                  >
                    {t('attribution.rebalance.alignmentScore')}:{' '}
                    {report.rebalanceProgress.alignmentScore}/100
                  </Badge>
                  <Badge tone="neutral">
                    {t('attribution.rebalance.maxDrift')}:{' '}
                    {formatPercent(locale, report.rebalanceProgress.maxAbsDriftBps / 10_000, 2)}
                  </Badge>
                  <Badge tone="neutral">
                    {t('attribution.rebalance.recentTrades', {
                      days: DEFAULT_REBALANCE_LOOKBACK_DAYS
                    })}
                    : {report.rebalanceProgress.totalRecentRebalanceTradesCount}
                  </Badge>
                </div>
              ) : null}
            </div>

            {!report.rebalanceProgress ? (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border px-4 py-4 text-[12px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)'
                }}
              >
                <div>
                  <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('attribution.rebalance.emptyTitle')}
                  </div>
                  <div className="mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                    {t('attribution.rebalance.emptyHint')}
                  </div>
                </div>
                {onOpenRebalanceSimulator ? (
                  <button
                    type="button"
                    onClick={onOpenRebalanceSimulator}
                    className="fv-btn !h-7 !px-3 !text-[12px]"
                  >
                    {t('attribution.rebalance.configureCta')}
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {/* Alignment score progress bar */}
                <div className="flex items-center gap-3">
                  <div
                    className="h-2 flex-1 overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.max(0, Math.min(100, report.rebalanceProgress.alignmentScore))}%`,
                        backgroundColor:
                          report.rebalanceProgress.alignmentScore >= 85
                            ? 'var(--status-ok)'
                            : report.rebalanceProgress.alignmentScore >= 60
                              ? 'var(--chart-primary, var(--status-warn))'
                              : 'var(--status-danger)'
                      }}
                    />
                  </div>
                  <span className="font-mono text-[12px] font-semibold tabular-nums">
                    {report.rebalanceProgress.alignmentScore}%
                  </span>
                </div>

                {/* Per-bucket execution table */}
                <div
                  className="overflow-x-auto rounded-[6px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr
                        className="border-b text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <th className="px-3 py-2">{t('attribution.rebalance.bucket')}</th>
                        <th className="px-2.5 py-2 text-right">
                          {t('attribution.rebalance.currentTarget')}
                        </th>
                        <th className="px-2.5 py-2 text-right">{t('attribution.rebalance.drift')}</th>
                        <th className="px-2.5 py-2 text-center">
                          {t('attribution.rebalance.status')}
                        </th>
                        <th className="px-2.5 py-2 text-right">
                          {t('attribution.rebalance.suggestedDelta')}
                        </th>
                        <th className="px-3 py-2 text-right">
                          {t('attribution.rebalance.tradesCount')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                      {report.rebalanceProgress.buckets.map((b) => (
                        <tr key={b.bucketKey} className="fv-table-row hover:bg-[var(--bg-hover)]">
                          <td className="px-3 py-2 font-medium">{b.label}</td>
                          <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                            {formatPercent(locale, b.currentWeightBps / 10_000, 1)} /{' '}
                            <strong>{formatPercent(locale, b.targetWeightBps / 10_000, 1)}</strong>
                          </td>
                          <td
                            className="px-2.5 py-2 text-right font-mono tabular-nums"
                            style={{
                              color:
                                b.driftBps > 0
                                  ? 'var(--status-warn)'
                                  : b.driftBps < 0
                                    ? 'var(--accent)'
                                    : 'var(--ink-muted)'
                            }}
                          >
                            {formatSignedBps(locale, b.driftBps, naText)}
                          </td>
                          <td className="px-2.5 py-2 text-center">
                            <Badge tone={rebalanceStatusTone(b.status)}>
                              {statusLabel(b.status)}
                            </Badge>
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono font-semibold tabular-nums">
                            {b.suggestedDeltaMinor === 0 ? (
                              <span style={{ color: 'var(--ink-muted)' }}>--</span>
                            ) : (
                              <MaskedValue
                                value={formatSignedMoney(
                                  locale,
                                  b.suggestedDeltaMinor,
                                  report.rebalanceProgress!.baseCurrency
                                )}
                                maskedText={ANNUAL_ATTRIBUTION_PRIVACY_MASK}
                              />
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {b.recentRebalanceTradesCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </>
      )}
    </div>
  )
}
