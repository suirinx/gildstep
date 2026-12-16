import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  Globe,
  Info,
  ShieldAlert
} from 'lucide-react'
import { fromScaledPrice } from '@shared/engine/money'
import type { OvernightQuotesBundle } from '@shared/schemas/round5PreloadTypes'
import type { CurrencyCode } from '@shared/types/domain'
import { formatMoney } from '../../i18n'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export type QdiiEstimateSession =
  | 'pre_market'
  | 'intraday'
  | 'after_hours'
  | 'overnight'
  | 'close_estimate'

export type OfficialNavStatus = 'pending' | 'updated'

export interface QdiiReferenceEstimate {
  fundCode: string
  fundName: string
  fundNameZh?: string
  fundNameEn?: string
  quoteKind: 'reference_estimate'
  isOfficialNav: false
  session: QdiiEstimateSession
  estimatedNavScaled: number
  prevOfficialNavScaled: number
  estimatedChangeBps: number
  estimatedHoldingPnlMinor: number
  holdingReturnBps: number
  ytdReturnBps: number
  coverageBps: number
  disclosureDate: string
  fxPair: string
  fxChangeBps: number
  asOfBeijingTime: string
  officialNavStatus: OfficialNavStatus
  /** Round 4 G2 optional 3-state & USD-share fields */
  extendedOvernightChangeBps?: number | null
  extendedOvernightPnlMinor?: number | null
  officialChangeBps?: number | null
  holdingValueMinor?: number | null
  isUsdShare?: boolean
  /** Round 5 Batch 1 P0-01 honest credibility & multi-account aggregation metadata */
  dataQuality?:
    | 'CONFIRMED'
    | 'REALTIME_ESTIMATE'
    | 'DELAYED'
    | 'CACHED'
    | 'PARTIAL'
    | 'UNAVAILABLE'
  unavailableReason?: string | null
  aggregatedAccountCount?: number
}

const MIN_SAMPLES_FOR_BIAS_CALIBRATION = 10

export interface EstimateDeviationRecord {
  fundCode: string
  fundName?: string
  tradeDate: string
  session: QdiiEstimateSession
  estimatedChangeBps: number
  officialChangeBps: number
  deviationBps?: number
}

export interface QdiiReferenceBannerProps {
  estimates: readonly QdiiReferenceEstimate[]
  deviations: readonly EstimateDeviationRecord[]
  enabled: boolean
  privacyBlur: boolean
  onToggleEnabled: (next: boolean) => void
  currency: CurrencyCode
  defaultDeviationOpen?: boolean
  /** Round 4 G2: Optional 22+ popular QDII multi-session estimates list */
  hotQdiiEstimates?: readonly QdiiReferenceEstimate[]
  defaultHotListOpen?: boolean
  defaultBiasCalibration?: boolean
  /** Round 5 Batch 4: Live US extended/overnight quotes bundle for explicit session badges */
  overnightQuotes?: OvernightQuotesBundle | null
}

function formatBpsPct(bps: number, showSign = true): string {
  const pct = bps / 100
  const prefix = showSign && pct > 0 ? '+' : ''
  return `${prefix}${pct.toFixed(2)}%`
}

function formatCoveragePct(bps: number): string {
  return `${(bps / 100).toFixed(1)}%`
}

function formatNav(scaled: number): string {
  return fromScaledPrice(scaled, 4)
}

function sessionBadgeTone(session: QdiiEstimateSession): BadgeTone {
  switch (session) {
    case 'intraday':
      return 'accent'
    case 'overnight':
      return 'warn'
    case 'close_estimate':
      return 'neutral'
    case 'pre_market':
    case 'after_hours':
      return 'neutral'
  }
}

function computeLocalDeviationStats(records: readonly EstimateDeviationRecord[]) {
  if (records.length === 0) {
    return { sampleCount: 0, maeBps: 0, biasBps: 0, within50BpsHitRatePct: 0 }
  }
  let sumAbs = 0
  let sumSigned = 0
  let within50 = 0
  for (const r of records) {
    const dev =
      typeof r.deviationBps === 'number' && Number.isFinite(r.deviationBps)
        ? r.deviationBps
        : r.estimatedChangeBps - r.officialChangeBps
    const absDev = Math.abs(dev)
    sumAbs += absDev
    sumSigned += dev
    if (absDev <= 50) within50 += 1
  }
  const n = records.length
  return {
    sampleCount: n,
    maeBps: Math.round(sumAbs / n),
    biasBps: Math.round(sumSigned / n),
    within50BpsHitRatePct: Math.round((within50 / n) * 1000) / 10
  }
}

export function QdiiReferenceBanner({
  estimates,
  deviations,
  enabled,
  privacyBlur,
  onToggleEnabled,
  currency,
  defaultDeviationOpen = false,
  hotQdiiEstimates = [],
  defaultHotListOpen = false,
  defaultBiasCalibration = false,
  overnightQuotes = null
}: QdiiReferenceBannerProps) {
  const { t, i18n } = useTranslation('v1')
  const isEn = i18n.language === 'en'
  const resolveEstimateFundName = (est: QdiiReferenceEstimate): string =>
    isEn
      ? (est.fundNameEn ?? t(`v1:wavec.funds.${est.fundCode}`, { defaultValue: est.fundName }))
      : (est.fundNameZh ?? t(`v1:wavec.funds.${est.fundCode}`, { defaultValue: est.fundName }))
  const [deviationOpen, setDeviationOpen] = useState(defaultDeviationOpen)
  const [hotListOpen, setHotListOpen] = useState(defaultHotListOpen)
  const [applyBiasCalibration, setApplyBiasCalibration] = useState(defaultBiasCalibration)

  const stats = useMemo(() => computeLocalDeviationStats(deviations), [deviations])
  const biasCalibrationEligible = stats.sampleCount >= MIN_SAMPLES_FOR_BIAS_CALIBRATION
  const biasShiftBps = useMemo(() => {
    if (!applyBiasCalibration || !biasCalibrationEligible) return 0
    return Math.max(-150, Math.min(150, -stats.biasBps))
  }, [applyBiasCalibration, biasCalibrationEligible, stats.biasBps])

  const portfolioSummary = useMemo(() => {
    let totalEstPnl = 0
    let totalOvernightPnl = 0
    let totalWeightBase = 0
    let weightedChangeSum = 0
    let weightedOvernightSum = 0
    let usdShareCount = 0
    let estimableCount = 0

    for (const est of estimates) {
      if (est.isUsdShare) usdShareCount += 1
      if (est.dataQuality === 'UNAVAILABLE') continue
      estimableCount += 1
      const adjBps = est.estimatedChangeBps + biasShiftBps
      const baseValue =
        typeof est.holdingValueMinor === 'number' && est.holdingValueMinor > 0
          ? est.holdingValueMinor
          : est.estimatedChangeBps !== 0
            ? Math.abs(Math.round((est.estimatedHoldingPnlMinor * 10_000) / est.estimatedChangeBps))
            : 0
      const adjPnl =
        biasShiftBps === 0
          ? est.estimatedHoldingPnlMinor
          : baseValue > 0
            ? Math.round((baseValue * adjBps) / 10_000)
            : est.estimatedHoldingPnlMinor
      totalEstPnl += adjPnl
      const extBps =
        est.extendedOvernightChangeBps !== undefined && est.extendedOvernightChangeBps !== null
          ? est.extendedOvernightChangeBps
          : est.session === 'overnight' || est.session === 'pre_market' || est.session === 'after_hours'
            ? adjBps
            : 0
      const extPnl =
        est.extendedOvernightPnlMinor !== undefined && est.extendedOvernightPnlMinor !== null
          ? est.extendedOvernightPnlMinor
          : baseValue > 0
            ? Math.round((baseValue * extBps) / 10_000)
            : 0
      totalOvernightPnl += extPnl
      if (baseValue > 0) {
        totalWeightBase += baseValue
        weightedChangeSum += baseValue * adjBps
        weightedOvernightSum += baseValue * extBps
      }
    }

    const avgChangeBps =
      totalWeightBase > 0
        ? Math.round(weightedChangeSum / totalWeightBase)
        : estimableCount > 0
          ? Math.round(
              estimates
                .filter((e) => e.dataQuality !== 'UNAVAILABLE')
                .reduce((acc, e) => acc + e.estimatedChangeBps + biasShiftBps, 0) / estimableCount
            )
          : 0
    const avgOvernightBps =
      totalWeightBase > 0
        ? Math.round(weightedOvernightSum / totalWeightBase)
        : 0

    return {
      totalEstPnl,
      avgChangeBps,
      totalOvernightPnl,
      avgOvernightBps,
      usdShareCount,
      estimableCount
    }
  }, [biasShiftBps, estimates])

  const resolveUnavailableText = (reason: string | null | undefined): string => {
    switch (reason) {
      case 'MISSING_FX_RATE':
        return t('v1:truthP0.qdiiMissingFx')
      case 'MISSING_DISCLOSURE':
        return t('v1:truthP0.qdiiMissingDisclosure')
      case 'MISSING_CONSTITUENT_QUOTES':
      default:
        return t('v1:truthP0.qdiiMissingQuotes')
    }
  }

  const sessionLabel = (session: QdiiEstimateSession): string => {
    switch (session) {
      case 'pre_market':
        return t('v1:wavec.qdii.sessionPreMarket', { defaultValue: 'Pre-Market' })
      case 'intraday':
        return t('v1:wavec.qdii.sessionIntraday', { defaultValue: 'Intraday' })
      case 'after_hours':
        return t('v1:wavec.qdii.sessionAfterHours', { defaultValue: 'After-Hours' })
      case 'overnight':
        return t('v1:wavec.qdii.sessionOvernight', { defaultValue: 'Overnight' })
      case 'close_estimate':
        return t('v1:wavec.qdii.sessionCloseEstimate', { defaultValue: 'Close Estimate' })
    }
  }

  return (
    <section
      data-testid="qdii-reference-banner"
      className="fv-panel flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Globe size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h3
            className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('v1:wavec.qdii.title', { defaultValue: 'QDII / OTC Reference Estimate' })}
          </h3>
          <Badge tone="warn">
            {t('v1:wavec.qdii.referenceOnlyBadge', { defaultValue: 'Reference Only' })}
          </Badge>
          {overnightQuotes?.quotes[0] ? (
            <Badge
              tone={overnightQuotes.quotes[0].sessionState === 'OVERNIGHT' ? 'accent' : 'neutral'}
            >
              <span data-testid="qdii-overnight-session-badge">
                {t(`v1:r5b45.session.${overnightQuotes.quotes[0].sessionState}`)}
              </span>
            </Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="qdii-toggle-enabled-btn"
            onClick={() => onToggleEnabled(!enabled)}
            aria-pressed={enabled}
            className={`fv-btn !h-7 px-2.5 text-[12px] ${enabled ? 'fv-btn-primary' : ''}`}
          >
            {enabled ? (
              <Eye size={13} strokeWidth={1.85} />
            ) : (
              <EyeOff size={13} strokeWidth={1.85} />
            )}
            <span>
              {enabled
                ? t('v1:wavec.qdii.toggleOn', { defaultValue: 'Estimates On' })
                : t('v1:wavec.qdii.toggleOff', { defaultValue: 'Estimates Off' })}
            </span>
          </button>
        </div>
      </div>

      {overnightQuotes?.quotes[0]?.degradedFromOvernight ? (
        <div
          data-testid="qdii-overnight-degraded-note"
          className="rounded-[6px] border px-3 py-1.5 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--status-warn)'
          }}
        >
          {t('v1:r5b45.session.degradedNote')}
        </div>
      ) : null}

      {!enabled ? (
        <p
          data-testid="qdii-disabled-hint"
          className="m-0 text-[12px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          {t('v1:wavec.qdii.disabledHint', {
            defaultValue:
              'Multi-session reference estimates are paused. Official fund NAV continues to power your ledger.'
          })}
        </p>
      ) : (
        <>
          <div
            data-testid="qdii-ledger-isolation-disclaimer"
            className="flex items-start gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[11.5px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-secondary)'
            }}
          >
            <ShieldAlert
              size={14}
              strokeWidth={1.9}
              className="mt-0.5 shrink-0"
              style={{ color: 'var(--status-warn)' }}
            />
            <span>
              {t('v1:wavec.qdii.disclaimer', {
                defaultValue:
                  'Reference estimates are derived from latest Top-10 disclosed holdings and FX moves. They never enter your official ledger, NAV history, TWR, or XIRR.'
              })}
            </span>
          </div>

          {estimates.length > 0 ? (
            <div
              data-testid="qdii-portfolio-summary-card"
              className="flex flex-col gap-2.5 rounded-[var(--radius-sm)] border p-3"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('v1:qdiiR4.summaryTitle')}
                  </span>
                  {applyBiasCalibration && biasShiftBps !== 0 ? (
                    <Badge tone="accent">
                      <span data-testid="qdii-calibrated-badge">
                        {t('v1:qdiiR4.calibratedTag')} ({biasShiftBps > 0 ? `+${biasShiftBps}` : biasShiftBps} bps)
                      </span>
                    </Badge>
                  ) : null}
                </div>
                <label
                  className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px]"
                  style={{ color: biasCalibrationEligible ? 'var(--ink-secondary)' : 'var(--ink-muted)' }}
                >
                  <input
                    type="checkbox"
                    data-testid="qdii-bias-calibration-toggle"
                    disabled={!biasCalibrationEligible}
                    checked={biasCalibrationEligible && applyBiasCalibration}
                    onChange={(e) => {
                      if (biasCalibrationEligible) setApplyBiasCalibration(e.target.checked)
                    }}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  <span>
                    {biasCalibrationEligible
                      ? t('v1:qdiiR4.biasCalibToggle')
                      : t('v1:truthP0.qdiiInsufficientSamples', {
                          count: String(stats.sampleCount)
                        })}
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div
                  className="flex items-center justify-between rounded-[6px] border px-3 py-2"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                >
                  <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('v1:qdiiR4.todayEstPnl')}
                  </span>
                  <div className="flex items-baseline gap-2 font-mono-num tabular-nums">
                    <span
                      className="text-[14px] font-semibold"
                      style={{ color: portfolioSummary.totalEstPnl >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}
                    >
                      <MaskedValue
                        value={formatMoney(portfolioSummary.totalEstPnl, currency, { showSign: true })}
                        forceMask={privacyBlur}
                      />
                    </span>
                    <span
                      className="text-[12px] font-medium"
                      style={{ color: portfolioSummary.avgChangeBps >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}
                    >
                      {formatBpsPct(portfolioSummary.avgChangeBps)}
                    </span>
                  </div>
                </div>

                <div
                  className="flex items-center justify-between rounded-[6px] border px-3 py-2"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                >
                  <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('v1:qdiiR4.overnightRef')}
                  </span>
                  <div className="flex items-baseline gap-2 font-mono-num tabular-nums">
                    <span
                      className="text-[14px] font-semibold"
                      style={{ color: portfolioSummary.totalOvernightPnl >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}
                    >
                      <MaskedValue
                        value={formatMoney(portfolioSummary.totalOvernightPnl, currency, { showSign: true })}
                        forceMask={privacyBlur}
                      />
                    </span>
                    <span
                      className="text-[12px] font-medium"
                      style={{ color: portfolioSummary.avgOvernightBps >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}
                    >
                      {formatBpsPct(portfolioSummary.avgOvernightBps)}
                    </span>
                  </div>
                </div>
              </div>

              {portfolioSummary.usdShareCount > 0 ? (
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:qdiiR4.usdShareNote', { count: String(portfolioSummary.usdShareCount) })}
                </div>
              ) : null}
            </div>
          ) : null}

          {estimates.length === 0 ? (
            <div
              className="rounded-[var(--radius-sm)] border px-3 py-4 text-center text-[12px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-muted)'
              }}
            >
              {t('v1:wavec.qdii.emptyEstimates', {
                defaultValue: 'No QDII or OTC fund reference estimates available for current holdings.'
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {estimates.map((est) => {
                const isUnavailable = est.dataQuality === 'UNAVAILABLE'
                const effectiveChangeBps = isUnavailable ? 0 : est.estimatedChangeBps + biasShiftBps
                const isUp = effectiveChangeBps >= 0
                const pnlColor = isUnavailable
                  ? 'var(--ink-muted)'
                  : isUp
                    ? 'var(--pnl-up)'
                    : 'var(--pnl-down)'
                const holdingPnlText = isUnavailable
                  ? '--'
                  : formatMoney(est.estimatedHoldingPnlMinor, currency, {
                      showSign: true
                    })
                const extBps = isUnavailable ? null : (est.extendedOvernightChangeBps ?? null)

                return (
                  <div
                    key={`${est.fundCode}-${est.session}`}
                    data-testid={`qdii-estimate-card-${est.fundCode}`}
                    data-quality={est.dataQuality ?? 'REALTIME_ESTIMATE'}
                    className="flex flex-col gap-2 rounded-[var(--radius-sm)] border p-3"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="font-mono-num text-[12px] font-semibold"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {est.fundCode}
                          </span>
                          <span
                            className="truncate text-[12.5px] font-medium"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {resolveEstimateFundName(est)}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <Badge tone={isUnavailable ? 'neutral' : sessionBadgeTone(est.session)}>
                            <Activity size={11} strokeWidth={1.9} />
                            <span>
                              {isUnavailable
                                ? t('v1:truthP0.qdiiQualityUnavailable')
                                : sessionLabel(est.session)}
                            </span>
                          </Badge>
                          <Badge tone={est.officialNavStatus === 'updated' ? 'ok' : 'warn'}>
                            {est.officialNavStatus === 'updated'
                              ? t('v1:wavec.qdii.officialNavUpdated', {
                                  defaultValue: 'Official NAV Updated'
                                })
                              : t('v1:wavec.qdii.officialNavPending', {
                                  defaultValue: 'Official NAV Pending'
                                })}
                          </Badge>
                          {est.aggregatedAccountCount && est.aggregatedAccountCount > 1 ? (
                            <Badge tone="neutral">
                              <span data-testid={`qdii-aggregated-${est.fundCode}`}>
                                {t('v1:truthP0.qdiiAggregatedAccounts', {
                                  count: String(est.aggregatedAccountCount)
                                })}
                              </span>
                            </Badge>
                          ) : null}
                        </div>
                      </div>

                      <div className="text-right">
                        <div
                          className="font-mono-num tabular-nums text-[15px] font-semibold"
                          style={{ color: pnlColor }}
                        >
                          {isUnavailable ? '--' : formatBpsPct(effectiveChangeBps)}
                        </div>
                        <div
                          className="font-mono-num tabular-nums text-[11px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {t('v1:wavec.qdii.estNavLabel', {
                            defaultValue: 'Est. NAV {{nav}}',
                            nav:
                              isUnavailable || est.estimatedNavScaled <= 0
                                ? '--'
                                : formatNav(est.estimatedNavScaled)
                          })}
                        </div>
                      </div>
                    </div>

                    {isUnavailable ? (
                      <div
                        data-testid={`qdii-unavailable-reason-${est.fundCode}`}
                        className="rounded-[5px] border px-2.5 py-1.5 text-[11.5px]"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        {t('v1:truthP0.qdiiUnavailableReason', {
                          reason: resolveUnavailableText(est.unavailableReason)
                        })}
                      </div>
                    ) : null}

                    {/* 3-State Pill Strip: Est Move | Extended/Overnight Ref | Official Move */}
                    <div
                      data-testid={`qdii-3state-${est.fundCode}`}
                      className="grid grid-cols-3 gap-1.5 text-[11px]"
                    >
                      <div
                        className="rounded-[5px] border px-2 py-1"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                      >
                        <div style={{ color: 'var(--ink-muted)' }}>{t('v1:qdiiR4.stateEstimate')}</div>
                        <div className="font-mono-num font-semibold" style={{ color: pnlColor }}>
                          {isUnavailable ? '--' : formatBpsPct(effectiveChangeBps)}
                        </div>
                      </div>
                      <div
                        className="rounded-[5px] border px-2 py-1"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                      >
                        <div style={{ color: 'var(--ink-muted)' }}>{t('v1:qdiiR4.stateExtended')}</div>
                        <div
                          className="font-mono-num font-semibold"
                          style={{
                            color:
                              extBps === null
                                ? 'var(--ink-muted)'
                                : extBps >= 0
                                  ? 'var(--pnl-up)'
                                  : 'var(--pnl-down)'
                          }}
                        >
                          {extBps === null ? '--' : formatBpsPct(extBps)}
                        </div>
                      </div>
                      <div
                        className="rounded-[5px] border px-2 py-1"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                      >
                        <div style={{ color: 'var(--ink-muted)' }}>{t('v1:qdiiR4.stateOfficial')}</div>
                        <div
                          className="font-mono-num font-semibold"
                          style={{
                            color:
                              est.officialNavStatus === 'updated' && est.officialChangeBps != null
                                ? est.officialChangeBps >= 0
                                  ? 'var(--pnl-up)'
                                  : 'var(--pnl-down)'
                                : 'var(--ink-muted)'
                          }}
                        >
                          {est.officialNavStatus === 'updated' && est.officialChangeBps != null
                            ? formatBpsPct(est.officialChangeBps)
                            : '--'}
                        </div>
                      </div>
                    </div>

                    <div
                      className="grid grid-cols-3 gap-2 border-t pt-2 text-[11.5px]"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <div>
                        <div style={{ color: 'var(--ink-muted)' }}>
                          {t('v1:wavec.qdii.estHoldingPnl', { defaultValue: 'Est. Holding P&L' })}
                        </div>
                        <div
                          className="font-mono-num tabular-nums font-semibold"
                          style={{ color: pnlColor }}
                        >
                          <MaskedValue value={holdingPnlText} forceMask={privacyBlur} />
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--ink-muted)' }}>
                          {t('v1:wavec.qdii.holdingReturn', { defaultValue: 'Holding Return' })}
                        </div>
                        <div
                          className="font-mono-num tabular-nums font-medium"
                          style={{
                            color:
                              est.holdingReturnBps >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
                          }}
                        >
                          {formatBpsPct(est.holdingReturnBps)}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--ink-muted)' }}>
                          {t('v1:wavec.qdii.ytdReturn', { defaultValue: 'YTD Return' })}
                        </div>
                        <div
                          className="font-mono-num tabular-nums font-medium"
                          style={{
                            color: est.ytdReturnBps >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
                          }}
                        >
                          {formatBpsPct(est.ytdReturnBps)}
                        </div>
                      </div>
                    </div>

                    <div
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      <span className="font-mono-num tabular-nums">
                        {t('v1:wavec.qdii.coverageMeta', {
                          defaultValue: 'Coverage {{pct}} ({{date}})',
                          pct: formatCoveragePct(est.coverageBps),
                          date: est.disclosureDate
                        })}
                      </span>
                      <span className="font-mono-num tabular-nums">
                        {t('v1:wavec.qdii.fxMeta', {
                          defaultValue: 'FX {{pair}} {{delta}}',
                          pair: est.fxPair,
                          delta: formatBpsPct(est.fxChangeBps)
                        })}
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono-num tabular-nums">
                        <Clock size={11} strokeWidth={1.8} />
                        <span>{est.asOfBeijingTime}</span>
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {hotQdiiEstimates.length > 0 ? (
            <div
              className="rounded-[var(--radius-sm)] border"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <button
                type="button"
                data-testid="qdii-hot-estimates-toggle"
                onClick={() => setHotListOpen((prev) => !prev)}
                aria-expanded={hotListOpen}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[12px] font-medium"
                style={{ color: 'var(--ink-primary)' }}
              >
                <span>
                  {hotListOpen
                    ? t('v1:qdiiR4.hotListHide')
                    : t('v1:qdiiR4.hotListToggle', { count: String(hotQdiiEstimates.length) })}
                </span>
                {hotListOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
              {hotListOpen ? (
                <div
                  data-testid="qdii-hot-estimates-list"
                  className="grid grid-cols-1 gap-1.5 border-t p-3 sm:grid-cols-2 lg:grid-cols-3"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {hotQdiiEstimates.map((hot) => (
                    <div
                      key={`hot-${hot.fundCode}`}
                      data-testid={`qdii-hot-row-${hot.fundCode}`}
                      className="flex items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11.5px]"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {resolveEstimateFundName(hot)}
                        </div>
                        <div className="font-mono-num text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {hot.fundCode} · {sessionLabel(hot.session)}
                        </div>
                      </div>
                      <span
                        className="shrink-0 font-mono-num tabular-nums font-semibold"
                        style={{
                          color: hot.estimatedChangeBps >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
                        }}
                      >
                        {formatBpsPct(hot.estimatedChangeBps)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <div
            className="rounded-[var(--radius-sm)] border"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <button
              type="button"
              data-testid="qdii-deviation-toggle"
              onClick={() => setDeviationOpen((prev) => !prev)}
              aria-expanded={deviationOpen}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[12px] font-medium"
              style={{ color: 'var(--ink-primary)' }}
            >
              <span className="inline-flex items-center gap-1.5">
                <Info size={13} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>
                  {t('v1:wavec.qdii.deviationReviewTitle', {
                    defaultValue: 'Estimate vs. Official NAV Deviation Review'
                  })}
                </span>
              </span>
              <span
                className="inline-flex items-center gap-2 font-mono-num tabular-nums text-[11px]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <span>
                  {t('v1:wavec.qdii.maeSummary', {
                    defaultValue: 'MAE {{mae}} bps · ±50bps Hit {{hit}}%',
                    mae: String(stats.maeBps),
                    hit: stats.within50BpsHitRatePct.toFixed(1)
                  })}
                </span>
                {deviationOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </span>
            </button>

            {deviationOpen ? (
              <div
                data-testid="qdii-deviation-table-wrap"
                className="border-t px-3 py-2.5"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="mb-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div
                    className="rounded-[var(--radius-xs)] px-2.5 py-1.5"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:wavec.qdii.statSamples', { defaultValue: 'Samples' })}
                    </div>
                    <div
                      className="font-mono-num tabular-nums text-[13px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {stats.sampleCount}
                    </div>
                  </div>
                  <div
                    className="rounded-[var(--radius-xs)] px-2.5 py-1.5"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:wavec.qdii.statMae', { defaultValue: 'Mean Abs Error' })}
                    </div>
                    <div
                      className="font-mono-num tabular-nums text-[13px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {stats.maeBps} bps
                    </div>
                  </div>
                  <div
                    className="rounded-[var(--radius-xs)] px-2.5 py-1.5"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:wavec.qdii.statBias', { defaultValue: 'Signed Bias' })}
                    </div>
                    <div
                      className="font-mono-num tabular-nums text-[13px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {stats.biasBps > 0 ? `+${stats.biasBps}` : stats.biasBps} bps
                    </div>
                  </div>
                  <div
                    className="rounded-[var(--radius-xs)] px-2.5 py-1.5"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:wavec.qdii.statHitRate', { defaultValue: 'Within ±50bps' })}
                    </div>
                    <div
                      className="font-mono-num tabular-nums text-[13px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {stats.within50BpsHitRatePct.toFixed(1)}%
                    </div>
                  </div>
                </div>

                {deviations.length === 0 ? (
                  <p className="m-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('v1:wavec.qdii.noDeviations', {
                      defaultValue: 'No settled official NAV comparisons recorded yet.'
                    })}
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[12px]">
                      <thead>
                        <tr
                          className="border-b text-left text-[11px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--ink-muted)'
                          }}
                        >
                          <th className="py-1.5 pr-2 font-medium">
                            {t('v1:wavec.qdii.colDate', { defaultValue: 'Trade Date' })}
                          </th>
                          <th className="py-1.5 pr-2 font-medium">
                            {t('v1:wavec.qdii.colFund', { defaultValue: 'Fund' })}
                          </th>
                          <th className="py-1.5 pr-2 font-medium">
                            {t('v1:wavec.qdii.colSession', { defaultValue: 'Session' })}
                          </th>
                          <th className="py-1.5 pr-2 text-right font-medium">
                            {t('v1:wavec.qdii.colEstimated', { defaultValue: 'Estimated' })}
                          </th>
                          <th className="py-1.5 pr-2 text-right font-medium">
                            {t('v1:wavec.qdii.colOfficial', { defaultValue: 'Official' })}
                          </th>
                          <th className="py-1.5 text-right font-medium">
                            {t('v1:wavec.qdii.colDeviation', { defaultValue: 'Deviation' })}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {deviations.map((row, idx) => {
                          const dev =
                            row.deviationBps ??
                            row.estimatedChangeBps - row.officialChangeBps
                          return (
                            <tr
                              key={`${row.fundCode}-${row.tradeDate}-${idx}`}
                              className="fv-table-row"
                            >
                              <td
                                className="py-1.5 pr-2 font-mono-num tabular-nums"
                                style={{ color: 'var(--ink-secondary)' }}
                              >
                                {row.tradeDate}
                              </td>
                              <td
                                className="py-1.5 pr-2 font-mono-num"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {row.fundCode}
                                {row.fundName ? ` · ${row.fundName}` : ''}
                              </td>
                              <td className="py-1.5 pr-2">
                                <Badge tone={sessionBadgeTone(row.session)}>
                                  {sessionLabel(row.session)}
                                </Badge>
                              </td>
                              <td className="py-1.5 pr-2 text-right font-mono-num tabular-nums">
                                {formatBpsPct(row.estimatedChangeBps)}
                              </td>
                              <td className="py-1.5 pr-2 text-right font-mono-num tabular-nums">
                                {formatBpsPct(row.officialChangeBps)}
                              </td>
                              <td
                                className="py-1.5 text-right font-mono-num tabular-nums font-medium"
                                style={{
                                  color:
                                    Math.abs(dev) <= 50
                                      ? 'var(--status-ok)'
                                      : 'var(--status-warn)'
                                }}
                              >
                                {dev > 0 ? `+${dev}` : dev} bps
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </>
      )}
    </section>
  )
}
