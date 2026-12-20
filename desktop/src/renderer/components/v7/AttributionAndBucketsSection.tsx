import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, useLedgerText, useSystemText } from '@renderer/i18n'
import { formatDate, normalizeLocale } from '@shared/i18n/runtime'
import { getFourBucketMeta } from '@shared/engine/attributionWaterfall'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Layers,
  RefreshCw,
  ShieldCheck,
  Wallet
} from 'lucide-react'
import type {
  CurrencyCode,
  DataHealthGrade,
  DisplayCurrencyCode,
  FourBucketId,
  FourBucketLiquidityResult,
  ReturnAttributionWaterfallStep,
  WaterfallAndHealthBundle
} from '@shared/types/domain'
import { FX_SCALE, convertMinorCurrency } from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface AttributionAndBucketsSectionProps {
  displayCurrency: DisplayCurrencyCode
  displayFxMicros: number
  displayFxMissing: boolean
  /** Optional initial active tab (primarily for tests) */
  initialTab?: SectionTab
  waterfallOverride?: WaterfallAndHealthBundle | null
  fourBucketsOverride?: FourBucketLiquidityResult | null
}

type SectionTab = 'waterfall' | 'buckets'

const BUCKET_ACCENT: Record<FourBucketId, string> = {
  liquid_cash: 'var(--chart-series-4)',
  stable_income: 'var(--chart-series-3)',
  long_term_growth: 'var(--chart-series-1)',
  mandatory_reserve: 'var(--status-warn)'
}

function formatConverted(
  baseMinor: number,
  baseCurrency: CurrencyCode,
  displayCurrency: DisplayCurrencyCode,
  displayFxMicros: number,
  displayFxMissing: boolean,
  showSign = false
): string {
  if (displayFxMissing || baseCurrency === displayCurrency) {
    return formatMoney(baseMinor, baseCurrency, { showSymbol: true, showSign })
  }
  const converted = convertMinorCurrency(baseMinor, baseCurrency, displayCurrency, displayFxMicros)
  return formatMoney(converted, displayCurrency, { showSymbol: true, showSign })
}

export function AttributionAndBucketsSection({
  displayCurrency,
  displayFxMicros = FX_SCALE,
  displayFxMissing = false,
  initialTab = 'waterfall',
  waterfallOverride,
  fourBucketsOverride
}: AttributionAndBucketsSectionProps) {
  const { t, i18n } = useTranslation('overview')
  const locale = normalizeLocale(i18n.language)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const bucketMeta = getFourBucketMeta(locale)
  const stepLabels: Record<ReturnAttributionWaterfallStep['kind'], string> = {
    opening: t('backend:attributionOpening'),
    net_external_flow: t('backend:attributionNetFlows'),
    price_gain: t('backend:attributionPrice'),
    fx_gain: t('backend:attributionCurrency'),
    income: t('backend:attributionIncome'),
    fee_and_tax: t('backend:attributionFees'),
    residual: t('backend:attributionResidual'),
    closing: t('backend:attributionClosing')
  }
  const HEALTH_GRADE_META: Record<DataHealthGrade, { label: string; tone: BadgeTone }> = {
    healthy: { label: t('attr.healthy'), tone: 'ok' },
    attention: { label: t('attr.attention'), tone: 'warn' },
    degraded: { label: t('attr.degraded'), tone: 'danger' }
  }

  const storeWaterfallAndHealth = useAppStore((s) => s.waterfallAndHealth)
  const storeFourBuckets = useAppStore((s) => s.fourBuckets)
  const loadingWaterfallAndBuckets = useAppStore((s) => s.loadingWaterfallAndBuckets)
  const loadWaterfallAndHealth = useAppStore((s) => s.loadWaterfallAndHealth)
  const loadFourBuckets = useAppStore((s) => s.loadFourBuckets)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)

  const [activeTab, setActiveTab] = useState<SectionTab>(initialTab)
  const [collapsed, setCollapsed] = useState(false)
  const [expandedStepKind, setExpandedStepKind] = useState<string | null>(null)

  useEffect(() => {
    if (waterfallOverride === undefined) {
      void loadWaterfallAndHealth()
    }
    if (fourBucketsOverride === undefined) {
      void loadFourBuckets()
    }
  }, [
    fourBucketsOverride,
    groupScopeKey,
    loadFourBuckets,
    loadWaterfallAndHealth,
    locale,
    snapshotRevision,
    viewScope,
    waterfallOverride
  ])

  const bundle = waterfallOverride !== undefined ? waterfallOverride : storeWaterfallAndHealth
  const fourBuckets = fourBucketsOverride !== undefined ? fourBucketsOverride : storeFourBuckets

  const waterfall = bundle?.waterfall ?? null
  const health = bundle?.dataHealth ?? null
  const healthMeta = health ? HEALTH_GRADE_META[health.grade] : null

  const handleRefresh = () => {
    void loadWaterfallAndHealth()
    void loadFourBuckets()
  }

  return (
    <section aria-label={t('attr.panel')} className="fv-panel overflow-hidden">
      {/* Header Bar with Data Health Telemetry & Tab Switcher */}
      <div
        className="flex flex-wrap items-center justify-between gap-2.5 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Layers size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('attr.title')}
          </h2>
          {health && healthMeta ? (
            <Badge tone={healthMeta.tone}>
              {t('attr.coverageBadge', { status: healthMeta.label, coverage: health.valuationCoveragePct.toFixed(1) })}
            </Badge>
          ) : null}
          {waterfall ? (
            <Badge tone={waterfall.conservationExact ? 'ok' : 'warn'}>
              {waterfall.conservationExact ? t('attr.reconciled') : t('attr.residual')}
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label={t('attr.tabs')}
            className="fv-segmented"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'waterfall'}
              onClick={() => {
                setActiveTab('waterfall')
                setCollapsed(false)
              }}
              className="fv-segmented-btn"
            >
              {t('attr.waterfall')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'buckets'}
              onClick={() => {
                setActiveTab('buckets')
                setCollapsed(false)
              }}
              className="fv-segmented-btn"
            >
              {t('attr.buckets')}
            </button>
          </div>

          {waterfallOverride === undefined ? (
            <button
              type="button"
              disabled={loadingWaterfallAndBuckets}
              onClick={handleRefresh}
              className="fv-btn !h-6 !px-2 !text-[11.5px]"
              aria-label={t('attr.refresh')}
            >
              <RefreshCw size={11.5} className={loadingWaterfallAndBuckets ? 'fv-spin' : ''} />
            </button>
          ) : null}

          <button
            type="button"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((v) => !v)}
            className="fv-btn !h-6 !px-2 !text-[11.5px]"
          >
            {collapsed ? <ChevronDown size={12.5} /> : <ChevronUp size={12.5} />}
            <span>{collapsed ? t('attr.expand') : t('attr.collapse')}</span>
          </button>
        </div>
      </div>

      {/* Data Health Strip (always visible for quick operational confidence) */}
      {health ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-[11.5px]"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-subtle)',
            color: 'var(--ink-secondary)'
          }}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-num">
            <span className="inline-flex items-center gap-1">
              <Activity size={12} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
              {t('attr.coverage')} <strong>{health.valuationCoveragePct.toFixed(1)}%</strong> (
              {health.valuedAssetsCount}/{health.totalTrackedAssets})
            </span>
            <span>
              {t('attr.stale')}{' '}
              <strong
                style={{
                  color:
                    health.missingPriceCount + health.staleQuoteCount > 0
                      ? 'var(--status-warn)'
                      : 'var(--ink-primary)'
                }}
              >
                {health.missingPriceCount + health.staleQuoteCount}
              </strong>
            </span>
            <span>
              {t('attr.gaps')}{' '}
              <strong
                style={{
                  color: health.snapshotGapCount > 0 ? 'var(--status-warn)' : 'var(--ink-primary)'
                }}
              >
                {health.snapshotGapCount}
              </strong>
            </span>
            <span>
              {t('attr.latestDrill')}
              <strong
                style={{
                  color:
                    health.lastBackupDrillStatus === 'passed'
                      ? 'var(--status-ok)'
                      : health.lastBackupDrillStatus === 'failed'
                        ? 'var(--status-danger)'
                        : 'var(--ink-muted)'
                }}
              >
                {health.lastBackupDrillStatus === 'passed'
                  ? t('attr.passed', { date: health.lastBackupDrillAt ? formatDate(locale, health.lastBackupDrillAt) : '--' })
                  : health.lastBackupDrillStatus === 'failed'
                    ? t('attr.failed')
                    : t('attr.notTested')}
              </strong>
            </span>
          </div>
          {health.issues.length > 0 ? (
            <Badge tone={health.grade === 'degraded' ? 'danger' : 'warn'}>
              {t('attr.issues', { total: health.issues.length })}
            </Badge>
          ) : (
            <span className="inline-flex items-center gap-1" style={{ color: 'var(--status-ok)' }}>
              <ShieldCheck size={12} strokeWidth={1.9} />
              <span>{t('attr.healthyNote')}</span>
            </span>
          )}
        </div>
      ) : null}

      {!collapsed ? (
        <div className="p-4">
          {activeTab === 'waterfall' ? (
            !waterfall ? (
              <div className="py-4 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {loadingWaterfallAndBuckets ? t('attr.loading') : t('attr.empty')}
              </div>
            ) : waterfall.status === 'insufficient_data' ? (
              <div
                role="status"
                className="space-y-1 rounded-[6px] border border-dashed px-4 py-5 text-center text-[12px]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-secondary)' }}
              >
                <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('attr.insufficient')}
                </div>
                <div style={{ color: 'var(--ink-muted)' }}>
                  {waterfall.statusReason ? systemText(waterfall.statusReason) : t('attr.insufficientHint')}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    {t('attr.period')}
                    <strong className="font-mono-num" style={{ color: 'var(--ink-primary)' }}>
                      {waterfall.fromDate ? formatDate(locale, waterfall.fromDate) : '--'} → {waterfall.toDate ? formatDate(locale, waterfall.toDate) : '--'}
                    </strong>
                    {' · '}
                    {t('attr.equation')}
                  </span>
                  <div className="flex items-center gap-2 font-mono-num">
                    <span style={{ color: 'var(--ink-muted)' }}>{t('attr.netReturn')}</span>
                    <MaskedValue
                      value={formatConverted(
                        waterfall.investmentReturnMinor,
                        waterfall.baseCurrency,
                        displayCurrency,
                        displayFxMicros,
                        displayFxMissing,
                        true
                      )}
                      className="font-semibold"
                    />
                    <Badge tone={waterfall.conservationExact ? 'ok' : 'warn'}>
                      {waterfall.conservationExact ? (
                        <>
                          <CheckCircle2 size={10.5} />
                          <span>{t('attr.balanced')}</span>
                        </>
                      ) : (
                        <>
                          <AlertTriangle size={10.5} />
                          <span>{t('attr.hasResidual')}</span>
                        </>
                      )}
                    </Badge>
                  </div>
                </div>

                {/* Waterfall Steps Hairline Table */}
                <div className="overflow-hidden rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
                  {waterfall.steps.map((step: ReturnAttributionWaterfallStep) => {
                    const label = stepLabels[step.kind]
                    const isTerminal = step.kind === 'opening' || step.kind === 'closing'
                    const isExpanded = expandedStepKind === step.kind
                    const hasBreakdown = step.expandable && step.breakdown.length > 0
                    const contrib = step.signedContributionMinor
                    const valueColor = isTerminal
                      ? contrib < 0
                        ? 'var(--status-danger)'
                        : 'var(--ink-primary)'
                      : contrib > 0
                        ? 'var(--pnl-up)'
                        : contrib < 0
                          ? 'var(--pnl-down)'
                          : 'var(--ink-muted)'

                    return (
                      <div key={step.kind} className="fv-table-row">
                        <div
                          className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2 text-[12.5px]"
                          style={{
                            backgroundColor: isTerminal ? 'var(--bg-subtle)' : 'var(--bg-surface)'
                          }}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {hasBreakdown ? (
                              <button
                                type="button"
                                onClick={() => setExpandedStepKind(isExpanded ? null : step.kind)}
                                className="fv-icon-btn !h-5 !w-5"
                                aria-label={t('attr.showDetails', { label })}
                                aria-expanded={isExpanded}
                              >
                                {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                              </button>
                            ) : (
                              <span className="inline-block w-5" />
                            )}
                            <span
                              className={isTerminal ? 'font-semibold' : 'font-medium'}
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {label}
                            </span>
                            {hasBreakdown ? (
                              <Badge tone="neutral">{t('attr.details', { total: step.breakdown.length })}</Badge>
                            ) : null}
                          </div>

                          <div className="flex items-center gap-5 font-mono-num whitespace-nowrap">
                            <span className="font-semibold" style={{ color: valueColor }}>
                              <MaskedValue
                                value={formatConverted(
                                  step.signedContributionMinor,
                                  waterfall.baseCurrency,
                                  displayCurrency,
                                  displayFxMicros,
                                  displayFxMissing,
                                  !isTerminal
                                )}
                              />
                            </span>
                            <span
                              className="hidden min-w-[185px] text-right text-[11.5px] sm:inline"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {t('attr.running')}{' '}
                              <MaskedValue
                                value={formatConverted(
                                  step.runningTotalMinor,
                                  waterfall.baseCurrency,
                                  displayCurrency,
                                  displayFxMicros,
                                  displayFxMissing
                                )}
                              />
                            </span>
                          </div>
                        </div>

                        {isExpanded && hasBreakdown ? (
                          <div
                            className="border-t px-9 py-2 text-[11.5px]"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              backgroundColor: 'var(--bg-canvas)'
                            }}
                          >
                            <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                              {step.breakdown.map((item, idx) => (
                                <div
                                  key={`${item.assetId ?? item.label}-${idx}`}
                                  className="flex items-center justify-between gap-2 py-1"
                                >
                                  <span style={{ color: 'var(--ink-secondary)' }}>
                                    {item.symbol ? (
                                      <code className="mr-1.5 font-mono-num">{item.symbol}</code>
                                    ) : null}
                                    {ledgerText(item.label)}
                                  </span>
                                  <MaskedValue
                                    value={formatConverted(
                                      item.amountBaseMinor,
                                      waterfall.baseCurrency,
                                      displayCurrency,
                                      displayFxMicros,
                                      displayFxMissing,
                                      true
                                    )}
                                    className="font-mono-num font-medium"
                                  />
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          ) : !fourBuckets ? (
            <div className="py-4 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              {loadingWaterfallAndBuckets ? t('attr.loadingBuckets') : t('attr.bucketsEmpty')}
            </div>
          ) : (
            <div className="space-y-3.5">
              {/* Stacked Ratio Bar */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <div className="flex items-center gap-2">
                    <Wallet size={13.5} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                    <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {t('attr.breakdown')}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-mono-num text-[11.5px]">
                    <span style={{ color: 'var(--ink-muted)' }}>{t('attr.positive')}</span>
                    <MaskedValue
                      value={formatConverted(
                        fourBuckets.totalPositiveAssetsBaseMinor,
                        fourBuckets.baseCurrency,
                        displayCurrency,
                        displayFxMicros,
                        displayFxMissing
                      )}
                      className="font-semibold"
                    />
                    <Badge tone={fourBuckets.conservationExact ? 'ok' : 'warn'}>
                      {fourBuckets.conservationExact ? t('attr.conserved') : t('attr.review')}
                    </Badge>
                  </div>
                </div>

                <div
                  className="flex h-2.5 w-full overflow-hidden rounded-[4px]"
                  style={{ backgroundColor: 'var(--bg-subtle)' }}
                >
                  {fourBuckets.buckets.map((bucket) =>
                    bucket.weightBps > 0 ? (
                      <div
                        key={bucket.bucketId}
                        style={{
                          width: `${Math.max(0.5, bucket.weightBps / 100)}%`,
                          backgroundColor: BUCKET_ACCENT[bucket.bucketId]
                        }}
                        title={`${bucketMeta[bucket.bucketId].name} ${(bucket.weightBps / 100).toFixed(1)}%`}
                      />
                    ) : null
                  )}
                  {(fourBuckets.frozenCashWeightBps ?? 0) > 0 ? (
                    <div
                      key="frozen_cash"
                      style={{
                        width: `${Math.max(0.5, fourBuckets.frozenCashWeightBps / 100)}%`,
                        backgroundColor: 'var(--ink-muted)'
                      }}
                      title={t('attr.frozen', { weight: (fourBuckets.frozenCashWeightBps / 100).toFixed(1) })}
                    />
                  ) : null}
                </div>
              </div>

              {/* Frozen / Restricted Cash Strip (kept strictly outside spendable liquid_cash) */}
              {(fourBuckets.frozenCashBaseMinor ?? 0) > 0 ? (
                <div
                  data-testid="four-buckets-frozen-cash"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  <span>
                    {t('attr.frozenNote')}
                  </span>
                  <div className="flex items-center gap-2 font-mono-num whitespace-nowrap">
                    <MaskedValue
                      value={formatConverted(
                        fourBuckets.frozenCashBaseMinor,
                        fourBuckets.baseCurrency,
                        displayCurrency,
                        displayFxMicros,
                        displayFxMissing
                      )}
                      className="font-semibold"
                    />
                    <Badge tone="neutral">
                      {((fourBuckets.frozenCashWeightBps ?? 0) / 100).toFixed(1)}%
                    </Badge>
                  </div>
                </div>
              ) : null}

              {/* 4-Column Hairline Bucket Cards */}
              {fourBuckets.mandatoryReserveCoverageComplete === false ||
              fourBuckets.mandatoryReserveBaseMinor === null ||
              fourBuckets.realInvestableCashBaseMinor === null ? (
                <div
                  role="status"
                  data-testid="four-buckets-fx-incomplete"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--status-warn-soft)',
                    borderColor: 'var(--status-warn-border)',
                    color: 'var(--status-warn)'
                  }}
                >
                  <div className="flex items-center gap-2">
                    <AlertTriangle size={13.5} strokeWidth={1.85} />
                    <span>
                      {t('attr.fxNote')}
                    </span>
                  </div>
                  <Badge tone="warn">{t('attr.fxMissing')}</Badge>
                </div>
              ) : null}

              <div
                className="grid grid-cols-1 gap-px overflow-hidden rounded-[6px] border sm:grid-cols-2 lg:grid-cols-4"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--border-hairline)'
                }}
              >
                {fourBuckets.buckets.map((bucket) => {
                  const isMandatoryMissingFx =
                    bucket.bucketId === 'mandatory_reserve' &&
                    (fourBuckets.mandatoryReserveCoverageComplete === false ||
                      fourBuckets.mandatoryReserveBaseMinor === null)
                  const isLiquidMissingFx =
                    bucket.bucketId === 'liquid_cash' &&
                    (fourBuckets.mandatoryReserveCoverageComplete === false ||
                      fourBuckets.realInvestableCashBaseMinor === null)
                  const bucketFxMissing = isMandatoryMissingFx || isLiquidMissingFx

                  return (
                    <div
                      key={bucket.bucketId}
                      data-testid={`four-bucket-card-${bucket.bucketId}`}
                      className="flex flex-col justify-between gap-2 p-3.5"
                      style={{ backgroundColor: 'var(--bg-surface)' }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: BUCKET_ACCENT[bucket.bucketId] }}
                          />
                          <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {bucketMeta[bucket.bucketId].name}
                          </span>
                        </div>
                        <Badge tone={bucketFxMissing ? 'warn' : 'neutral'}>
                          {bucketFxMissing ? t('attr.fxPending') : `${(bucket.weightBps / 100).toFixed(1)}%`}
                        </Badge>
                      </div>

                      <div className="font-mono-num text-[17px] font-semibold [overflow-wrap:anywhere]">
                        {bucketFxMissing ? (
                          <span className="text-[13px]" style={{ color: 'var(--status-warn)' }}>
                            {t('attr.fxMissing')}
                          </span>
                        ) : (
                          <MaskedValue
                            value={formatConverted(
                              bucket.valueBaseMinor,
                              fourBuckets.baseCurrency,
                              displayCurrency,
                              displayFxMicros,
                              displayFxMissing
                            )}
                          />
                        )}
                      </div>

                      <div className="text-[11px] leading-[1.4]" style={{ color: 'var(--ink-muted)' }}>
                        {t('attr.itemCount', { description: bucketMeta[bucket.bucketId].description, total: bucket.itemCount })}
                      </div>
                    </div>
                  )
                })}
              </div>

              {fourBuckets.mandatoryShortfallBaseMinor > 0 ? (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  <AlertTriangle size={14} strokeWidth={1.85} />
                  <span>
                    {t('attr.shortfall')}{' '}
                    <MaskedValue
                      value={formatConverted(
                        fourBuckets.mandatoryShortfallBaseMinor,
                        fourBuckets.baseCurrency,
                        displayCurrency,
                        displayFxMicros,
                        displayFxMissing
                      )}
                      className="font-semibold"
                    />
                    {t('attr.shortfallHint')}
                  </span>
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </section>
  )
}
