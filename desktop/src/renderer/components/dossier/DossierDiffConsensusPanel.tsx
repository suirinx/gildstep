import { useMemo } from 'react'
import { ArrowRight, Bot, History, Newspaper } from 'lucide-react'
import {
  STRATEGY_LENS_IDS,
  type CurrencyCode,
  type InstrumentDossierData,
  type InstrumentReportDiffSummary,
  type MultiLensConsensusState,
  type MultiLensDisagreementSummary,
  type ResearchMemoryRecord,
  type SignalOutcomeVerdict
} from '@shared/types/domain'
import { useTranslation } from 'react-i18next'
import { getStrategyLenses } from '@shared/engine/agentContext'
import { getDecisionSignalLabels } from '@shared/engine/decisionSignals'
import { formatDate, formatPrice, type AppLocale } from '@shared/i18n/runtime'
import { useSystemText } from '../../i18n'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import {
  ACTION_TONES,
  consensusTone,
  formatSignedPercent,
  formatSignedPriceDelta,
  verdictTone
} from './dossierHelpers'

function useConsensusAndVerdictLabels() {
  const { t } = useTranslation('entryDialogs')

  const consensusLabel = (state: MultiLensConsensusState): string => {
    switch (state) {
      case 'unanimous_bullish':
        return t('dossier.consensusUnanimousBull')
      case 'unanimous_bearish':
        return t('dossier.consensusUnanimousBear')
      case 'unanimous_neutral':
        return t('dossier.consensusUnanimousNeutral')
      case 'mixed_disagreement':
        return t('dossier.consensusMixed')
      case 'single_lens':
        return t('dossier.consensusSingle')
      default:
        return t('dossier.consensusEmpty')
    }
  }

  const verdictLabel = (verdict: SignalOutcomeVerdict): string => {
    switch (verdict) {
      case 'hit':
        return t('intel:verdictHit')
      case 'miss':
        return t('intel:verdictMiss')
      case 'neutral':
        return t('intel:verdictNeutral')
      default:
        return t('intel:verdictPending')
    }
  }

  return { t, consensusLabel, verdictLabel }
}

export interface DossierResearchOverviewCardsProps {
  locale: AppLocale
  resolvedCurrency: CurrencyCode | null
  privacyBlur: boolean
  dossier: InstrumentDossierData | null
  consensus: MultiLensDisagreementSummary | null
  matchedMemory: ResearchMemoryRecord[]
}

export function DossierResearchOverviewCards({
  locale,
  resolvedCurrency,
  privacyBlur,
  dossier,
  consensus,
  matchedMemory
}: DossierResearchOverviewCardsProps) {
  const { t, consensusLabel, verdictLabel } = useConsensusAndVerdictLabels()
  const systemText = useSystemText()
  const lenses = useMemo(() => getStrategyLenses(locale), [locale])
  const actionLabels = useMemo(() => getDecisionSignalLabels(locale), [locale])

  return (
    <>
      {/* Active Decision Signals Summary */}
      <section className="fv-panel">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Bot size={14} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
            <span className="text-[12.5px] font-semibold">{t('dossier.tabConsensus')}</span>
          </div>
          {consensus && consensus.lensCount > 0 ? (
            <Badge tone={consensusTone(consensus.consensusState)}>
              {consensusLabel(consensus.consensusState)}
            </Badge>
          ) : null}
        </div>

        {!dossier || dossier.signals.length === 0 ? (
          <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('dossier.noSignals')}
          </div>
        ) : (
          <div
            className="divide-y rounded-[6px] border"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {dossier.signals.slice(0, 6).map((sig) => (
              <div key={sig.id} className="flex flex-col gap-1.5 px-3.5 py-2.5 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={ACTION_TONES[sig.finalAction]}>
                      {actionLabels[sig.finalAction]}
                    </Badge>
                    <Badge tone="neutral">{lenses[sig.strategyLens].name}</Badge>
                    <span
                      className="font-mono text-[11.5px] font-semibold tabular-nums"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {sig.adjustedScore}
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {formatDate(locale, sig.entryDate)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11.5px]">
                    {sig.targetPriceScaled !== null && resolvedCurrency ? (
                      <span style={{ color: 'var(--status-ok)' }}>
                        {t('review.target')}{' '}
                        <MaskedValue
                          forceMask={privacyBlur}
                          value={formatPrice(
                            locale,
                            sig.targetPriceScaled,
                            sig.currency ?? resolvedCurrency,
                            2
                          )}
                        />
                      </span>
                    ) : null}
                    {sig.stopLossPriceScaled !== null && resolvedCurrency ? (
                      <span style={{ color: 'var(--status-danger)' }}>
                        {t('review.stopLoss')}{' '}
                        <MaskedValue
                          forceMask={privacyBlur}
                          value={formatPrice(
                            locale,
                            sig.stopLossPriceScaled,
                            sig.currency ?? resolvedCurrency,
                            2
                          )}
                        />
                      </span>
                    ) : null}
                  </div>
                </div>
                <div
                  className="text-[12px] leading-relaxed"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  <MaskedValue forceMask={privacyBlur} value={sig.thesis} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Auditable Research Memory */}
      <section className="fv-panel" data-testid="dossier-research-memory">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <History size={14} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
            <span className="text-[12.5px] font-semibold">
              {t('dossier.memoryTitle', { total: matchedMemory.length })}
            </span>
          </div>
        </div>

        {matchedMemory.length === 0 ? (
          <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('dossier.memoryEmpty')}
          </div>
        ) : (
          <div
            className="divide-y rounded-[6px] border"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {matchedMemory.map((entry) => (
              <div
                key={entry.id}
                data-memory-id={entry.id}
                className="flex flex-col gap-1.5 px-3.5 py-2.5 text-[12px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="font-mono text-[11px] tabular-nums"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {formatDate(locale, entry.asOfDate)}
                    </span>
                    <Badge tone="neutral">
                      {lenses[entry.strategyLens]?.name ?? entry.strategyLens}
                    </Badge>
                    <Badge tone={ACTION_TONES[entry.action]}>{actionLabels[entry.action]}</Badge>
                    <span
                      className="font-mono text-[11.5px] font-semibold tabular-nums"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {entry.adjustedScore}
                    </span>
                  </div>

                  {entry.outcome30dVerdict !== null ? (
                    <Badge tone={verdictTone(entry.outcome30dVerdict)}>
                      <span>{t('intel:outcome30')}</span>
                      <span>·</span>
                      <span>{verdictLabel(entry.outcome30dVerdict)}</span>
                      {entry.outcome30dReturnBps !== null ? (
                        <span className="font-mono tabular-nums">
                          {formatSignedPercent(locale, entry.outcome30dReturnBps / 10_000)}
                        </span>
                      ) : null}
                    </Badge>
                  ) : null}
                </div>

                <div
                  className="text-[12px] leading-relaxed"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <MaskedValue forceMask={privacyBlur} value={entry.thesisSummary} />
                </div>

                {entry.invalidationCondition ? (
                  <div
                    className="rounded-[5px] border px-2.5 py-1.5 text-[11.5px]"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-subtle)',
                      color: 'var(--ink-secondary)'
                    }}
                  >
                    <span className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                      {t('dossier.invalidationChange')}:{' '}
                    </span>
                    <MaskedValue forceMask={privacyBlur} value={entry.invalidationCondition} />
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Matched Local Intel Headlines */}
      <section className="fv-panel">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Newspaper size={14} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
            <span className="text-[12.5px] font-semibold">{t('dossier.matchedIntel')}</span>
          </div>
          {dossier && dossier.matchedIntelItems.length > 0 ? (
            <Badge tone="neutral">{dossier.matchedIntelItems.length}</Badge>
          ) : null}
        </div>

        {!dossier || dossier.matchedIntelItems.length === 0 ? (
          <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('dossier.matchedIntelEmpty')}
          </div>
        ) : (
          <div
            className="divide-y rounded-[6px] border"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {dossier.matchedIntelItems.map((item) => (
              <div key={item.id} className="px-3.5 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium" style={{ color: 'var(--accent)' }}>
                    {systemText(item.feedName)}
                  </span>
                  <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    {formatDate(locale, item.publishedAt)}
                  </span>
                </div>
                <div
                  className="mt-1 text-[12.5px] font-medium leading-snug"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {item.title}
                </div>
                {item.summaryText ? (
                  <div
                    className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {item.summaryText}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  )
}

export interface DossierDiffPanelProps {
  locale: AppLocale
  resolvedCurrency: CurrencyCode | null
  privacyBlur: boolean
  diff: InstrumentReportDiffSummary | null
  dossier: InstrumentDossierData | null
}

export function DossierDiffPanel({
  locale,
  resolvedCurrency,
  privacyBlur,
  diff,
  dossier
}: DossierDiffPanelProps) {
  const { t } = useTranslation('entryDialogs')
  const lenses = useMemo(() => getStrategyLenses(locale), [locale])
  const actionLabels = useMemo(() => getDecisionSignalLabels(locale), [locale])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          {t('dossier.diffTitle')}
        </h3>
        {diff ? (
          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
            <Badge tone="neutral">
              {t('dossier.diffPrevious', { date: formatDate(locale, diff.previousDate) })}
            </Badge>
            <ArrowRight size={13} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
            <Badge tone="accent">
              {t('dossier.diffLatest', { date: formatDate(locale, diff.latestDate) })}
            </Badge>
          </div>
        ) : null}
      </div>

      {!diff ? (
        <div
          className="rounded-[6px] border border-dashed p-6 text-center text-[12.5px]"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
        >
          {t('dossier.diffEmpty')}
        </div>
      ) : (
        <>
          {/* 4-column structured metric delta strip */}
          <div className="fv-panel overflow-hidden !p-0">
            <div
              className="grid grid-cols-1 divide-y sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.scoreDelta')}
                </div>
                <div className="mt-1 flex items-center gap-2 font-mono text-[13px] font-semibold tabular-nums">
                  <span>
                    {diff.previousScore ?? '--'} → {diff.latestScore ?? '--'}
                  </span>
                  {diff.scoreDelta !== null ? (
                    <Badge
                      tone={
                        diff.scoreDelta > 0 ? 'ok' : diff.scoreDelta < 0 ? 'danger' : 'neutral'
                      }
                    >
                      {diff.scoreDelta > 0 ? `+${diff.scoreDelta}` : `${diff.scoreDelta}`}
                    </Badge>
                  ) : null}
                </div>
              </div>

              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.actionChange')}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px]">
                  <Badge tone={diff.previousAction ? ACTION_TONES[diff.previousAction] : 'neutral'}>
                    {diff.previousAction ? actionLabels[diff.previousAction] : '--'}
                  </Badge>
                  <ArrowRight size={12} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                  <Badge tone={diff.latestAction ? ACTION_TONES[diff.latestAction] : 'neutral'}>
                    {diff.latestAction ? actionLabels[diff.latestAction] : '--'}
                  </Badge>
                </div>
              </div>

              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.targetDelta')}
                </div>
                <div className="mt-1 font-mono text-[12.5px] font-semibold tabular-nums">
                  <MaskedValue
                    forceMask={privacyBlur}
                    value={
                      diff.targetPriceDeltaScaled !== null
                        ? formatSignedPriceDelta(
                            locale,
                            diff.targetPriceDeltaScaled,
                            resolvedCurrency
                          )
                        : '--'
                    }
                  />
                </div>
              </div>

              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.stopDelta')}
                </div>
                <div className="mt-1 font-mono text-[12.5px] font-semibold tabular-nums">
                  <MaskedValue
                    forceMask={privacyBlur}
                    value={
                      diff.stopLossDeltaScaled !== null
                        ? formatSignedPriceDelta(locale, diff.stopLossDeltaScaled, resolvedCurrency)
                        : '--'
                    }
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Thesis Comparison */}
          <section className="fv-panel">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold">{t('dossier.thesisChange')}</span>
              <Badge tone={diff.thesisChanged ? 'warn' : 'neutral'}>
                {diff.thesisChanged ? t('dossier.changed') : t('dossier.unchanged')}
              </Badge>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div
                className="rounded-[6px] border p-3 text-[12px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)'
                }}
              >
                <div className="mb-1 text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.diffPrevious', { date: formatDate(locale, diff.previousDate) })} ·{' '}
                  {lenses[diff.previousLens].name}
                </div>
                <div
                  className="whitespace-pre-wrap leading-relaxed"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  <MaskedValue forceMask={privacyBlur} value={diff.previousThesis || '--'} />
                </div>
              </div>
              <div
                className="rounded-[6px] border p-3 text-[12px]"
                style={{
                  borderColor: 'var(--accent-border)',
                  backgroundColor: 'var(--bg-surface)'
                }}
              >
                <div className="mb-1 text-[11px] font-medium" style={{ color: 'var(--accent)' }}>
                  {t('dossier.diffLatest', { date: formatDate(locale, diff.latestDate) })} ·{' '}
                  {lenses[diff.latestLens].name}
                </div>
                <div
                  className="whitespace-pre-wrap leading-relaxed"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <MaskedValue forceMask={privacyBlur} value={diff.latestThesis || '--'} />
                </div>
              </div>
            </div>
          </section>

          {/* Invalidation Condition Comparison */}
          <section className="fv-panel">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold">
                {t('dossier.invalidationChange')}
              </span>
              <Badge tone={diff.invalidationChanged ? 'warn' : 'neutral'}>
                {diff.invalidationChanged ? t('dossier.changed') : t('dossier.unchanged')}
              </Badge>
            </div>
            <div className="grid grid-cols-1 gap-3 text-[12px] md:grid-cols-2">
              <div
                className="rounded-[6px] border p-3"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <MaskedValue forceMask={privacyBlur} value={diff.previousInvalidation || '--'} />
              </div>
              <div
                className="rounded-[6px] border p-3"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--ink-primary)'
                }}
              >
                <MaskedValue forceMask={privacyBlur} value={diff.latestInvalidation || '--'} />
              </div>
            </div>
          </section>

          {/* Added Risks / Resolved Risks / Added Catalysts */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <section className="fv-panel">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[12px] font-semibold" style={{ color: 'var(--status-danger)' }}>
                  {t('dossier.addedRisks')}
                </span>
                <Badge tone={diff.addedRisks.length > 0 ? 'danger' : 'neutral'}>
                  {diff.addedRisks.length}
                </Badge>
              </div>
              {diff.addedRisks.length === 0 ? (
                <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  --
                </div>
              ) : (
                <ul
                  className="m-0 list-disc space-y-1 pl-4 text-[12px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {diff.addedRisks.map((risk, idx) => (
                    <li key={idx}>
                      <MaskedValue forceMask={privacyBlur} value={risk} />
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="fv-panel">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[12px] font-semibold" style={{ color: 'var(--status-ok)' }}>
                  {t('dossier.resolvedRisks')}
                </span>
                <Badge tone={diff.resolvedRisks.length > 0 ? 'ok' : 'neutral'}>
                  {diff.resolvedRisks.length}
                </Badge>
              </div>
              {diff.resolvedRisks.length === 0 ? (
                <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  --
                </div>
              ) : (
                <ul
                  className="m-0 list-disc space-y-1 pl-4 text-[12px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {diff.resolvedRisks.map((risk, idx) => (
                    <li key={idx}>
                      <MaskedValue forceMask={privacyBlur} value={risk} />
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="fv-panel">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[12px] font-semibold" style={{ color: 'var(--accent)' }}>
                  {t('dossier.addedCatalysts')}
                </span>
                <Badge tone={diff.addedCatalysts.length > 0 ? 'accent' : 'neutral'}>
                  {diff.addedCatalysts.length}
                </Badge>
              </div>
              {diff.addedCatalysts.length === 0 ? (
                <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  --
                </div>
              ) : (
                <ul
                  className="m-0 list-disc space-y-1 pl-4 text-[12px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {diff.addedCatalysts.map((cat, idx) => (
                    <li key={idx}>
                      <MaskedValue forceMask={privacyBlur} value={cat} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}

      {/* Report History List */}
      {dossier && dossier.reports.length > 0 ? (
        <section className="fv-panel overflow-hidden !p-0">
          <div
            className="border-b px-4 py-2.5 text-[12.5px] font-semibold"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {t('dossier.reportHistory', { total: dossier.reports.length })}
          </div>
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {dossier.reports.map((rep) => (
              <div
                key={rep.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="font-mono text-[11.5px] tabular-nums"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {formatDate(locale, rep.asOfDate)}
                    </span>
                    <Badge tone="neutral">{lenses[rep.strategyLens].name}</Badge>
                    {rep.signalAction ? (
                      <Badge tone={ACTION_TONES[rep.signalAction]}>
                        {actionLabels[rep.signalAction]}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="mt-1 truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                    <MaskedValue forceMask={privacyBlur} value={rep.title} />
                  </div>
                </div>
                <div className="shrink-0 font-mono text-[12.5px] font-semibold tabular-nums">
                  {rep.signalScore !== null ? rep.signalScore : '--'}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  )
}

export interface DossierConsensusPanelProps {
  locale: AppLocale
  resolvedCurrency: CurrencyCode | null
  privacyBlur: boolean
  consensus: MultiLensDisagreementSummary | null
}

export function DossierConsensusPanel({
  locale,
  resolvedCurrency,
  privacyBlur,
  consensus
}: DossierConsensusPanelProps) {
  const { t, consensusLabel } = useConsensusAndVerdictLabels()
  const lenses = useMemo(() => getStrategyLenses(locale), [locale])
  const actionLabels = useMemo(() => getDecisionSignalLabels(locale), [locale])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          {t('dossier.consensusTitle')}
        </h3>
        {consensus && consensus.lensCount > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={consensusTone(consensus.consensusState)}>
              {consensusLabel(consensus.consensusState)}
            </Badge>
            <Badge tone="neutral">
              {t('dossier.lensCount', { count: consensus.lensCount })}
            </Badge>
          </div>
        ) : null}
      </div>

      {!consensus || consensus.lensCount === 0 ? (
        <div
          className="rounded-[6px] border border-dashed p-6 text-center text-[12.5px]"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
        >
          {t('dossier.consensusEmpty')}
        </div>
      ) : (
        <>
          {/* Consensus Distribution Bar + Score Spread */}
          <section className="fv-panel">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <span className="font-mono tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                {t('dossier.scoreRange', {
                  min: consensus.minScore ?? 0,
                  max: consensus.maxScore ?? 0,
                  spread: consensus.scoreSpread ?? 0
                })}
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[11.5px] tabular-nums">
                <span style={{ color: 'var(--status-ok)' }}>
                  {actionLabels.buy}: {consensus.buyCount}
                </span>
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {actionLabels.watch}: {consensus.watchCount}
                </span>
                <span style={{ color: 'var(--status-danger)' }}>
                  {actionLabels.sell}: {consensus.sellCount}
                </span>
              </div>
            </div>

            <div
              className="flex h-2 w-full overflow-hidden rounded-[4px]"
              style={{ backgroundColor: 'var(--bg-subtle)' }}
            >
              {consensus.buyCount > 0 ? (
                <div
                  style={{
                    width: `${(consensus.buyCount / consensus.lensCount) * 100}%`,
                    backgroundColor: 'var(--status-ok)'
                  }}
                />
              ) : null}
              {consensus.watchCount > 0 ? (
                <div
                  style={{
                    width: `${(consensus.watchCount / consensus.lensCount) * 100}%`,
                    backgroundColor: 'var(--border-strong)'
                  }}
                />
              ) : null}
              {consensus.sellCount > 0 ? (
                <div
                  style={{
                    width: `${(consensus.sellCount / consensus.lensCount) * 100}%`,
                    backgroundColor: 'var(--status-danger)'
                  }}
                />
              ) : null}
            </div>
          </section>

          {/* 5-Lens Comparison Grid */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {STRATEGY_LENS_IDS.map((lensId) => {
              const lensDef = lenses[lensId]
              const entry = consensus.signals.find((s) => s.strategyLens === lensId) ?? null
              return (
                <div
                  key={lensId}
                  data-consensus-lens={lensId}
                  className="fv-panel flex flex-col gap-2"
                  style={{
                    opacity: entry ? 1 : 0.62,
                    backgroundColor: entry ? 'var(--bg-surface)' : 'var(--bg-canvas)'
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {lensDef.name}
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {lensDef.englishName}
                      </div>
                    </div>
                    {entry ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge tone={ACTION_TONES[entry.finalAction]}>
                          {actionLabels[entry.finalAction]}
                        </Badge>
                        <span
                          className="font-mono text-[13px] font-semibold tabular-nums"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {entry.adjustedScore}
                        </span>
                      </div>
                    ) : (
                      <span
                        className="font-mono text-[11.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        --
                      </span>
                    )}
                  </div>

                  {entry ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {formatDate(locale, entry.entryDate)}
                        </span>
                        {entry.targetPriceScaled !== null && resolvedCurrency ? (
                          <span style={{ color: 'var(--status-ok)' }}>
                            {t('review.target')}{' '}
                            <MaskedValue
                              forceMask={privacyBlur}
                              value={formatPrice(
                                locale,
                                entry.targetPriceScaled,
                                resolvedCurrency,
                                2
                              )}
                            />
                          </span>
                        ) : null}
                        {entry.stopLossPriceScaled !== null && resolvedCurrency ? (
                          <span style={{ color: 'var(--status-danger)' }}>
                            {t('review.stopLoss')}{' '}
                            <MaskedValue
                              forceMask={privacyBlur}
                              value={formatPrice(
                                locale,
                                entry.stopLossPriceScaled,
                                resolvedCurrency,
                                2
                              )}
                            />
                          </span>
                        ) : null}
                      </div>
                      <p
                        className="m-0 text-[12px] leading-relaxed"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <MaskedValue forceMask={privacyBlur} value={entry.thesis} />
                      </p>
                      {entry.invalidationCondition ? (
                        <div
                          className="rounded-[5px] border px-2.5 py-1.5 text-[11.5px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-subtle)',
                            color: 'var(--ink-secondary)'
                          }}
                        >
                          <MaskedValue forceMask={privacyBlur} value={entry.invalidationCondition} />
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
