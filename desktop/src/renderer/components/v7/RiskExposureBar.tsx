import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, tRenderer } from '@renderer/i18n'
import { getAppLocale, normalizeLocale } from '@shared/i18n/runtime'
import { getMarketLabels } from '@shared/engine/riskExposure'
import { useRiskText } from '../analytics/useRiskText'
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  RefreshCw,
  ShieldAlert
} from 'lucide-react'
import type {
  CurrencyCode,
  DisplayCurrencyCode,
  ExposureBucketItem,
  PortfolioRiskExposureResult,
  PortfolioRiskFlag,
  RiskFlagStatus
} from '@shared/types/domain'
import { FX_SCALE, convertMinorCurrency } from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface RiskExposureBarProps {
  /** Compact summary badge mode for OverviewView header strip */
  compact?: boolean
  /** Optional explicit data override (primarily for tests or custom scope callers) */
  dataOverride?: PortfolioRiskExposureResult | null
  /** Optional explicit base/display currency overrides */
  displayCurrency?: DisplayCurrencyCode
  displayFxMicros?: number
  displayFxMissing?: boolean
  onInspectDetails?: () => void
}

export const RISK_FLAG_STATUS_META: Record<
  RiskFlagStatus,
  { label: string; tone: BadgeTone; borderColor: string; bgColor: string; inkColor: string }
> = {
  normal: {
    get label() { return tRenderer(getAppLocale(), 'overview:risk.normal') },
    tone: 'ok',
    borderColor: 'var(--status-ok-border)',
    bgColor: 'var(--status-ok-soft)',
    inkColor: 'var(--status-ok)'
  },
  warning: {
    get label() { return tRenderer(getAppLocale(), 'overview:risk.warning') },
    tone: 'warn',
    borderColor: 'var(--status-warn-border)',
    bgColor: 'var(--status-warn-soft)',
    inkColor: 'var(--status-warn)'
  },
  alert: {
    get label() { return tRenderer(getAppLocale(), 'overview:risk.alert') },
    tone: 'danger',
    borderColor: 'var(--status-danger-border)',
    bgColor: 'var(--status-danger-soft)',
    inkColor: 'var(--status-danger)'
  },
  unavailable: {
    get label() { return tRenderer(getAppLocale(), 'overview:risk.unavailable') },
    tone: 'neutral',
    borderColor: 'var(--border-strong)',
    bgColor: 'var(--bg-subtle)',
    inkColor: 'var(--ink-muted)'
  }
}

const EXPOSURE_PALETTE = [
  'var(--chart-primary)',
  'var(--chart-series-3)',
  'var(--chart-series-2)',
  'var(--chart-series-4)',
  'var(--status-ok)',
  'var(--status-warn)',
  'var(--status-danger)',
  'var(--chart-benchmark)',
  'var(--accent)',
  'var(--ink-secondary)'
]

function StatusIcon({ status }: { status: RiskFlagStatus }) {
  if (status === 'normal') {
    return <CheckCircle2 size={13.5} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
  }
  if (status === 'warning') {
    return <AlertTriangle size={13.5} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
  }
  if (status === 'alert') {
    return <AlertOctagon size={13.5} strokeWidth={1.9} style={{ color: 'var(--status-danger)' }} />
  }
  return <HelpCircle size={13.5} strokeWidth={1.85} style={{ color: 'var(--ink-muted)' }} />
}

function formatExposureAmount(
  baseMinor: number,
  baseCurrency: CurrencyCode,
  displayCurrency: DisplayCurrencyCode | undefined,
  displayFxMicros: number,
  displayFxMissing: boolean
): string {
  if (!displayCurrency || displayFxMissing || baseCurrency === displayCurrency) {
    return formatMoney(baseMinor, baseCurrency, { showSymbol: true })
  }
  const converted = convertMinorCurrency(baseMinor, baseCurrency, displayCurrency, displayFxMicros)
  return formatMoney(converted, displayCurrency, { showSymbol: true })
}

function ExposureGroupColumn({
  title,
  items,
  baseCurrency,
  displayCurrency,
  displayFxMicros,
  displayFxMissing
}: {
  title: string
  items: ExposureBucketItem[]
  baseCurrency: CurrencyCode
  displayCurrency?: DisplayCurrencyCode
  displayFxMicros: number
  displayFxMissing: boolean
}) {
  const { t } = useTranslation('overview')
  const nonZeroItems = items.filter((item) => item.valueBaseMinor > 0 || item.weightBps > 0)

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          {title}
        </span>
        <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          {t('risk.groups', { total: nonZeroItems.length })}
        </span>
      </div>

      {nonZeroItems.length === 0 ? (
        <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          {t('risk.empty')}
        </div>
      ) : (
        <>
          {/* Full Stacked Spectrum Bar (zero dropped tail groups) */}
          <div
            className="flex h-2 w-full overflow-hidden rounded-[3px]"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            {nonZeroItems.map((item, idx) => (
              <div
                key={item.key}
                style={{
                  width: `${Math.max(0.4, item.weightBps / 100)}%`,
                  backgroundColor: EXPOSURE_PALETTE[idx % EXPOSURE_PALETTE.length]
                }}
                title={`${item.label}: ${(item.weightBps / 100).toFixed(2)}%`}
              />
            ))}
          </div>

          <div className="overflow-hidden rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
            {nonZeroItems.map((item, idx) => (
              <div
                key={item.key}
                className="fv-table-row flex items-center justify-between gap-2 px-3 py-1.5 text-[12px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: EXPOSURE_PALETTE[idx % EXPOSURE_PALETTE.length] }}
                  />
                  <span className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {item.label}
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    ({item.holdingCount})
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2.5 font-mono-num whitespace-nowrap">
                  <MaskedValue
                    value={formatExposureAmount(
                      item.valueBaseMinor,
                      baseCurrency,
                      displayCurrency,
                      displayFxMicros,
                      displayFxMissing
                    )}
                    className="text-[11.5px]"
                  />
                  <Badge tone="neutral">{(item.weightBps / 100).toFixed(2)}%</Badge>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

export function RiskExposureBar({
  compact = false,
  dataOverride,
  displayCurrency,
  displayFxMicros = FX_SCALE,
  displayFxMissing = false,
  onInspectDetails
}: RiskExposureBarProps) {
  const { t, i18n } = useTranslation('overview')
  const locale = normalizeLocale(i18n.language)
  const riskText = useRiskText()
  const marketLabels: Record<string, string> = getMarketLabels(locale)
  const flagTitles: Record<PortfolioRiskFlag['id'], string> = {
    single_concentration: t('backend:riskSingle'),
    category_concentration: t('backend:riskClass'),
    drawdown: t('backend:riskDrawdown'),
    stop_loss_or_target: t('backend:riskStopTarget'),
    defensive_ai_signal: t('risk.localAI'),
    price_fx_quality: t('backend:riskData')
  }
  const storeRiskExposure = useAppStore((s) => s.riskExposure)
  const loadingRiskExposure = useAppStore((s) => s.loadingRiskExposure)
  const loadRiskExposure = useAppStore((s) => s.loadRiskExposure)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)

  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (dataOverride !== undefined) return
    void loadRiskExposure()
  }, [dataOverride, groupScopeKey, locale, loadRiskExposure, snapshotRevision, viewScope])

  const data = dataOverride !== undefined ? dataOverride : storeRiskExposure

  if (!data) {
    if (compact) return null
    return (
      <section className="fv-panel px-4 py-3 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert size={14} strokeWidth={1.8} style={{ color: 'var(--ink-muted)' }} />
            <span>{loadingRiskExposure ? t('risk.computing') : t('risk.noData')}</span>
          </div>
          <button
            type="button"
            disabled={loadingRiskExposure}
            onClick={() => void loadRiskExposure()}
            className="fv-btn !h-6 !px-2 !text-[11.5px]"
          >
            <RefreshCw size={11.5} className={loadingRiskExposure ? 'fv-spin' : ''} />
            <span>{t('risk.scan')}</span>
          </button>
        </div>
      </section>
    )
  }

  const overallMeta = RISK_FLAG_STATUS_META[data.overallStatus]
  const alertCount = data.flags.filter((f) => f.status === 'alert').length
  const warningCount = data.flags.filter((f) => f.status === 'warning').length
  const unavailableCount = data.flags.filter((f) => f.status === 'unavailable').length
  const normalCount = data.flags.filter((f) => f.status === 'normal').length

  if (compact) {
    return (
      <section
        aria-label={t('risk.summary')}
        className="fv-panel flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 text-[12px]"
      >
        <div className="flex flex-wrap items-center gap-2">
          <StatusIcon status={data.overallStatus} />
          <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('risk.checks')}
          </span>
          <Badge tone={overallMeta.tone}>{overallMeta.label}</Badge>
          {alertCount > 0 ? <Badge tone="danger">{t('risk.alertCount', { total: alertCount })}</Badge> : null}
          {warningCount > 0 ? <Badge tone="warn">{t('risk.warningCount', { total: warningCount })}</Badge> : null}
          {unavailableCount > 0 ? (
            <Badge tone="neutral">{t('risk.unavailableCount', { total: unavailableCount })}</Badge>
          ) : null}
          {alertCount === 0 && warningCount === 0 && unavailableCount === 0 ? (
            <span style={{ color: 'var(--ink-muted)' }}>
              {t('risk.passed', { passed: normalCount, total: data.flags.length })}
            </span>
          ) : null}
          {!data.valuationComplete || !data.fxQualityComplete ? (
            <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('risk.incomplete')}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {onInspectDetails ? (
            <button
              type="button"
              onClick={onInspectDetails}
              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
            >
              <span>{t('risk.details')}</span>
            </button>
          ) : null}
        </div>
      </section>
    )
  }

  return (
    <section aria-label={t('risk.panel')} className="fv-panel overflow-hidden">
      {/* Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <ShieldAlert size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('risk.title')}
          </h2>
          <Badge tone={overallMeta.tone}>{t('risk.overall', { status: overallMeta.label })}</Badge>
          {!data.valuationComplete || !data.fxQualityComplete ? (
            <Badge tone="neutral">{t('risk.valuationIncomplete')}</Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          {dataOverride === undefined ? (
            <button
              type="button"
              disabled={loadingRiskExposure}
              onClick={() => void loadRiskExposure()}
              className="fv-btn !h-6 !px-2 !text-[11.5px]"
            >
              <RefreshCw size={11.5} className={loadingRiskExposure ? 'fv-spin' : ''} />
              <span>{t('risk.refresh')}</span>
            </button>
          ) : null}
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="fv-btn !h-6 !px-2 !text-[11.5px]"
          >
            {expanded ? <ChevronUp size={12.5} /> : <ChevronDown size={12.5} />}
            <span>{expanded ? t('risk.collapse') : t('risk.expand')}</span>
          </button>
        </div>
      </div>

      {/* 6-Column Unified Hairline Risk Flag Grid */}
      <div
        className="grid grid-cols-1 gap-px sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6"
        style={{ backgroundColor: 'var(--border-hairline)' }}
      >
        {data.flags.map((flag: PortfolioRiskFlag) => {
          const meta = RISK_FLAG_STATUS_META[flag.status]
          const badgeLabel =
            flag.id === 'defensive_ai_signal' && flag.status === 'unavailable'
              ? t('risk.noReports')
              : meta.label
          return (
            <div
              key={flag.id}
              data-risk-flag-id={flag.id}
              data-risk-flag-status={flag.status}
              className="flex flex-col justify-between gap-1.5 px-3.5 py-3"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span
                  className="text-[11.5px] font-medium [overflow-wrap:anywhere]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {flagTitles[flag.id]}
                </span>
                <Badge tone={meta.tone}>{badgeLabel}</Badge>
              </div>

              <div className="flex items-center gap-1.5">
                <StatusIcon status={flag.status} />
                <span
                  className="font-mono-num text-[14px] font-semibold [overflow-wrap:anywhere]"
                  style={{ color: flag.status === 'unavailable' ? 'var(--ink-muted)' : 'var(--ink-primary)' }}
                >
                  {riskText(flag.metricText)}
                </span>
              </div>

              <div className="space-y-0.5 text-[11px] leading-[1.35]">
                <div style={{ color: 'var(--ink-muted)' }}>{t('risk.threshold', { threshold: riskText(flag.thresholdText) })}</div>
                <div style={{ color: 'var(--ink-secondary)' }}>{riskText(flag.detail)}</div>
                {flag.affectedSymbols.length > 0 ? (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {flag.affectedSymbols.slice(0, 4).map((sym) => (
                      <span
                        key={sym}
                        className="rounded-[3px] border px-1 py-0.2 font-mono-num text-[10px]"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        {sym}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>

      {/* Expandable Market & Currency Exposure Breakdown */}
      {expanded ? (
        <div
          className="grid grid-cols-1 gap-4 border-t p-4 lg:grid-cols-2"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
        >
          <ExposureGroupColumn
            title={t('risk.markets')}
            items={data.marketExposure.map((item) => ({
              ...item,
              label: marketLabels[item.key] ?? item.label
            }))}
            baseCurrency={data.baseCurrency}
            displayCurrency={displayCurrency}
            displayFxMicros={displayFxMicros}
            displayFxMissing={displayFxMissing}
          />
          <ExposureGroupColumn
            title={t('risk.currencies')}
            items={data.currencyExposure}
            baseCurrency={data.baseCurrency}
            displayCurrency={displayCurrency}
            displayFxMicros={displayFxMicros}
            displayFxMissing={displayFxMissing}
          />
        </div>
      ) : null}
    </section>
  )
}
