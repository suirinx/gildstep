import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Scale,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp
} from 'lucide-react'
import type {
  MultiLensDisagreementLevel,
  MultiLensRiskOverrideRuleId,
  MultiLensStance,
  MultiLensSynthesis
} from '@shared/types/domain'
import type { AppLocale } from '@shared/i18n/runtime'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface MultiLensSynthesisCardProps {
  synthesis: MultiLensSynthesis
  locale: AppLocale
  privacyBlur: boolean
}

function disagreementTone(level: MultiLensDisagreementLevel): BadgeTone {
  switch (level) {
    case 'consensus':
      return 'ok'
    case 'mild_divergence':
      return 'warn'
    case 'sharp_conflict':
      return 'danger'
  }
}

function stanceTone(stance: MultiLensStance): BadgeTone {
  switch (stance) {
    case 'bullish':
      return 'ok'
    case 'bearish':
      return 'danger'
    case 'neutral':
    default:
      return 'neutral'
  }
}

function pointSeverityTone(severity: 'low' | 'medium' | 'high'): BadgeTone {
  if (severity === 'high') return 'danger'
  if (severity === 'medium') return 'warn'
  return 'neutral'
}

export function MultiLensSynthesisCard({
  synthesis,
  locale,
  privacyBlur
}: MultiLensSynthesisCardProps) {
  const { t } = useTranslation('intel')

  const disagreementLabel = (level: MultiLensDisagreementLevel): string => {
    switch (level) {
      case 'consensus':
        return t('multiLensDisagreementConsensus')
      case 'mild_divergence':
        return t('multiLensDisagreementMild')
      case 'sharp_conflict':
        return t('multiLensDisagreementSharp')
    }
  }

  const stanceLabel = (stance: MultiLensStance): string => {
    switch (stance) {
      case 'bullish':
        return t('multiLensStanceBullish')
      case 'bearish':
        return t('multiLensStanceBearish')
      case 'neutral':
      default:
        return t('multiLensStanceNeutral')
    }
  }

  const formatAction = (rawAction: string): string => {
    const normalized = rawAction.trim().toLowerCase().replace(/[\s-]+/g, '_')
    switch (normalized) {
      case 'strong_buy':
        return t('multiLensActionStrongBuy')
      case 'buy':
        return t('multiLensActionBuy')
      case 'hold':
        return t('multiLensActionHold')
      case 'wait':
      case 'watch':
        return t('multiLensActionWait')
      case 'trim_or_watch':
        return t('multiLensActionTrimOrWatch')
      case 'reduce':
        return t('multiLensActionReduce')
      case 'sell':
        return t('multiLensActionSell')
      default:
        return rawAction
    }
  }

  const overrideRuleLabel = (rule: MultiLensRiskOverrideRuleId): string => {
    switch (rule) {
      case 'reserve_redline_breach':
        return t('multiLensOverrideRuleReserve')
      case 'single_position_concentration':
        return t('multiLensOverrideRuleConcentration')
      case 'low_data_confidence':
      default:
        return t('multiLensOverrideRuleDataConf')
    }
  }

  const confidenceLabel = (level: 'high' | 'medium' | 'low'): string => {
    if (level === 'high') return t('high')
    if (level === 'medium') return t('medium')
    return t('low')
  }

  const { bullLens, bearLens, riskLens, riskOverride } = synthesis
  const isVeto = riskOverride.severity === 'veto'
  const summaryText =
    locale === 'zh-CN'
      ? synthesis.arbitrationSummaryZh || synthesis.arbitrationSummary
      : synthesis.arbitrationSummary

  return (
    <section
      data-testid="multi-lens-synthesis-card"
      data-disagreement-level={synthesis.disagreementLevel}
      data-override-triggered={riskOverride.triggered ? 'true' : 'false'}
      className="fv-panel overflow-hidden !p-0"
    >
      {/* Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Scale size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h3 className="m-0 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('multiLensTitle')}
          </h3>
          {synthesis.symbol ? (
            <Badge tone="accent">
              <span className="font-mono">
                <MaskedValue forceMask={privacyBlur} value={synthesis.symbol} />
              </span>
            </Badge>
          ) : null}
          <span
            data-testid="multi-lens-disagreement-badge"
            data-disagreement-level={synthesis.disagreementLevel}
          >
            <Badge tone={disagreementTone(synthesis.disagreementLevel)}>
              {disagreementLabel(synthesis.disagreementLevel)}
            </Badge>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="neutral">
            <span className="font-mono tabular-nums">
              {t('multiLensSynthScore', { score: synthesis.synthesizedScore })}
            </span>
          </Badge>
          <Badge tone={riskOverride.triggered ? (isVeto ? 'danger' : 'warn') : 'accent'}>
            {formatAction(synthesis.finalAction)}
          </Badge>
        </div>
      </div>

      <div className="space-y-3 p-4">
        {/* High-Contrast Risk Override Banner */}
        {riskOverride.triggered ? (
          <div
            role="alert"
            data-testid="multi-lens-risk-override-banner"
            data-override-severity={riskOverride.severity}
            className="space-y-2 rounded-[6px] border px-3.5 py-3"
            style={{
              backgroundColor: isVeto ? 'var(--status-danger-soft)' : 'var(--status-warn-soft)',
              borderColor: isVeto ? 'var(--status-danger-border)' : 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {isVeto ? (
                  <ShieldAlert
                    size={15}
                    strokeWidth={2}
                    className="shrink-0"
                    style={{ color: 'var(--status-danger)' }}
                  />
                ) : (
                  <AlertTriangle
                    size={15}
                    strokeWidth={2}
                    className="shrink-0"
                    style={{ color: 'var(--status-warn)' }}
                  />
                )}
                <span
                  className="text-[12.5px] font-bold tracking-wide"
                  style={{ color: isVeto ? 'var(--status-danger)' : 'var(--status-warn)' }}
                >
                  {isVeto
                    ? t('multiLensOverrideVetoBanner')
                    : t('multiLensOverrideDowngradeBanner')}
                </span>
                <span data-testid="multi-lens-override-transition">
                  <Badge tone={isVeto ? 'danger' : 'warn'}>
                    <span className="font-mono font-semibold">
                      {t('multiLensOverrideTransition', {
                        from: formatAction(riskOverride.originalAction),
                        to: formatAction(riskOverride.finalAction)
                      })}
                    </span>
                  </Badge>
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {riskOverride.rulesTriggered.map((rule) => (
                  <Badge key={rule} tone={isVeto ? 'danger' : 'warn'}>
                    {overrideRuleLabel(rule)}
                  </Badge>
                ))}
              </div>
            </div>

            {riskOverride.reasons.length > 0 ? (
              <ul
                data-testid="multi-lens-override-reasons"
                className="m-0 list-disc space-y-0.5 pl-4 text-[12px] leading-snug"
                style={{ color: 'var(--ink-primary)' }}
              >
                {privacyBlur ? (
                  <li>{t('hiddenGuardrail')}</li>
                ) : (
                  riskOverride.reasons.map((reason, idx) => <li key={idx}>{reason}</li>)
                )}
              </ul>
            ) : null}
          </div>
        ) : null}

        {/* 3-Column Bull / Bear / Risk Lens Cards */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {/* Bull Lens */}
          <div
            data-testid="multi-lens-bull-card"
            className="flex flex-col gap-2 rounded-[6px] border p-3"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-subtle)'
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--status-ok)' }}>
                <TrendingUp size={13.5} strokeWidth={1.9} />
                <span>{t('multiLensBullTitle')}</span>
              </div>
              <div className="flex items-center gap-1">
                <Badge tone={stanceTone(bullLens.stance)}>{stanceLabel(bullLens.stance)}</Badge>
                <Badge tone="neutral">
                  <span className="font-mono tabular-nums">
                    {t('multiLensScore', { score: bullLens.score })}
                  </span>
                </Badge>
              </div>
            </div>

            <ul className="m-0 list-disc space-y-1 pl-4 text-[11.5px] leading-snug" style={{ color: 'var(--ink-secondary)' }}>
              {bullLens.keyArguments.length === 0 ? (
                <li>--</li>
              ) : privacyBlur ? (
                <li>{t('hiddenCatalysts', { total: bullLens.keyArguments.length })}</li>
              ) : (
                bullLens.keyArguments.map((arg, idx) => <li key={idx}>{arg}</li>)
              )}
            </ul>
          </div>

          {/* Bear Lens */}
          <div
            data-testid="multi-lens-bear-card"
            className="flex flex-col gap-2 rounded-[6px] border p-3"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-subtle)'
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--status-danger)' }}>
                <TrendingDown size={13.5} strokeWidth={1.9} />
                <span>{t('multiLensBearTitle')}</span>
              </div>
              <div className="flex items-center gap-1">
                <Badge tone={stanceTone(bearLens.stance)}>{stanceLabel(bearLens.stance)}</Badge>
                <Badge tone="neutral">
                  <span className="font-mono tabular-nums">
                    {t('multiLensScore', { score: bearLens.score })}
                  </span>
                </Badge>
              </div>
            </div>

            <ul className="m-0 list-disc space-y-1 pl-4 text-[11.5px] leading-snug" style={{ color: 'var(--ink-secondary)' }}>
              {bearLens.keyRisks.length === 0 ? (
                <li>--</li>
              ) : privacyBlur ? (
                <li>{t('hiddenRisks', { total: bearLens.keyRisks.length })}</li>
              ) : (
                bearLens.keyRisks.map((risk, idx) => <li key={idx}>{risk}</li>)
              )}
            </ul>
          </div>

          {/* Risk Lens */}
          <div
            data-testid="multi-lens-risk-card"
            className="flex flex-col gap-2 rounded-[6px] border p-3"
            style={{
              borderColor: riskLens.reserveSafe
                ? 'var(--border-hairline)'
                : 'var(--status-danger-border)',
              backgroundColor: 'var(--bg-subtle)'
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div
                className="flex items-center gap-1.5 text-[12px] font-semibold"
                style={{
                  color: riskLens.reserveSafe ? 'var(--accent)' : 'var(--status-danger)'
                }}
              >
                {riskLens.reserveSafe ? (
                  <ShieldCheck size={13.5} strokeWidth={1.9} />
                ) : (
                  <ShieldAlert size={13.5} strokeWidth={1.9} />
                )}
                <span>{t('multiLensRiskTitle')}</span>
              </div>
              <Badge tone={riskLens.reserveSafe ? 'ok' : 'danger'}>
                {riskLens.reserveSafe
                  ? t('multiLensRiskReserveSafe')
                  : t('multiLensRiskReserveBreach')}
              </Badge>
            </div>

            <div className="flex flex-col gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              {riskLens.concentrationPct !== null ? (
                <div className="font-mono tabular-nums">
                  <MaskedValue
                    forceMask={privacyBlur}
                    value={t('multiLensRiskConcentration', {
                      pct: riskLens.concentrationPct.toFixed(1),
                      cap: riskLens.concentrationLimitPct
                    })}
                  />
                </div>
              ) : null}
              <div>
                <Badge
                  tone={
                    riskLens.dataConfidence === 'high'
                      ? 'ok'
                      : riskLens.dataConfidence === 'medium'
                        ? 'warn'
                        : 'danger'
                  }
                >
                  {t('multiLensRiskConfidence', {
                    level: confidenceLabel(riskLens.dataConfidence)
                  })}
                </Badge>
              </div>
              {riskLens.degradedDataSources.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {riskLens.degradedDataSources.map((src) => (
                    <Badge key={src} tone="warn">
                      <span className="font-mono text-[10.5px]">{src}</span>
                    </Badge>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* Structured Disagreement Points */}
        <div
          data-testid="multi-lens-disagreement-points"
          className="space-y-2 rounded-[6px] border p-3"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-surface)'
          }}
        >
          <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('multiLensPointsTitle', { count: synthesis.disagreementPoints.length })}
          </div>

          {synthesis.disagreementPoints.length === 0 ? (
            <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('multiLensPointsNone')}
            </div>
          ) : privacyBlur ? (
            <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('multiLensPointsHidden', { count: synthesis.disagreementPoints.length })}
            </div>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {synthesis.disagreementPoints.map((pt, idx) => (
                <div key={`${pt.topic}-${idx}`} className="space-y-1 py-2 first:pt-0 last:pb-0 text-[11.5px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {pt.topic}
                    </span>
                    <Badge tone={pointSeverityTone(pt.severity)}>
                      {confidenceLabel(pt.severity)}
                    </Badge>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    <div style={{ color: 'var(--ink-secondary)' }}>
                      <strong className="mr-1" style={{ color: 'var(--status-ok)' }}>
                        {t('multiLensBullView')}:
                      </strong>
                      <span>{pt.bullView}</span>
                    </div>
                    <div style={{ color: 'var(--ink-secondary)' }}>
                      <strong className="mr-1" style={{ color: 'var(--status-danger)' }}>
                        {t('multiLensBearView')}:
                      </strong>
                      <span>{pt.bearView}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Arbitration Summary */}
        {summaryText ? (
          <div
            data-testid="multi-lens-arbitration-summary"
            className="text-[11.5px] leading-relaxed"
            style={{ color: 'var(--ink-secondary)' }}
          >
            {privacyBlur ? t('hiddenSummary') : summaryText}
          </div>
        ) : null}
      </div>
    </section>
  )
}
