import { useMemo } from 'react'
import { AlertTriangle, CandlestickChart, Compass } from 'lucide-react'
import type {
  AssetReviewTradeMarker,
  ChipDistributionResult,
  DecisionSignalRecord,
  InstrumentStrategiesAndPatternsResult,
  OhlcvWithIndicatorsResult,
  StrategyPosteriorWeightsMap
} from '@shared/types/domain'
import { useTranslation } from 'react-i18next'
import { buildPosteriorWeightsMap } from '@shared/engine/strategyCalibration'
import { formatDate, formatNumber, type AppLocale } from '@shared/i18n/runtime'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { StrategyConsensusBar } from '../v195/StrategyConsensusBar'
import { KlineOverlayChart } from './KlineOverlayChart'
import {
  extractSniperLevelsFromDossier,
  patternBiasTone,
  type KlineSniperLevels,
  type OrderedStrategyItem
} from './dossierHelpers'

export interface DossierTechnicalPanelProps {
  /** Select which technical sub-surface to render: overview strategies card, K-line tab, or both. */
  view?: 'strategies' | 'kline' | 'all'
  locale: AppLocale
  privacyBlur: boolean
  strategies?: InstrumentStrategiesAndPatternsResult | null
  orderedStrategies?: OrderedStrategyItem[]
  ohlcv?: OhlcvWithIndicatorsResult | null
  chipDistribution?: ChipDistributionResult | null
  loadingOhlcv?: boolean
  syncingOhlcv?: boolean
  tradeMarkers?: AssetReviewTradeMarker[]
  signals?: DecisionSignalRecord[]
  avgCostPrice?: number | null
  avgCostLabel?: string
  pnlPct?: number | null
  sniperLevels?: KlineSniperLevels | null
  weightsByStrategyId?: StrategyPosteriorWeightsMap | null
  onSyncKline?: () => void
}

export function DossierTechnicalPanel({
  view = 'all',
  locale,
  privacyBlur,
  strategies = null,
  orderedStrategies: orderedStrategiesProp,
  ohlcv = null,
  chipDistribution = null,
  loadingOhlcv = false,
  syncingOhlcv = false,
  tradeMarkers,
  signals,
  avgCostPrice,
  avgCostLabel,
  pnlPct,
  sniperLevels,
  weightsByStrategyId,
  onSyncKline
}: DossierTechnicalPanelProps) {
  const { t } = useTranslation('entryDialogs')
  const storeStrategyCalibration = useAppStore((s) => s.strategyCalibration)

  const resolvedPosteriorWeights = useMemo<StrategyPosteriorWeightsMap>(() => {
    if (weightsByStrategyId !== undefined && weightsByStrategyId !== null) {
      return weightsByStrategyId
    }
    return buildPosteriorWeightsMap(storeStrategyCalibration)
  }, [storeStrategyCalibration, weightsByStrategyId])

  const orderedStrategies = useMemo<OrderedStrategyItem[]>(() => {
    if (orderedStrategiesProp) return orderedStrategiesProp
    if (!strategies) return []
    const builtin = strategies.strategies.map((s) => ({ ...s, isCustom: false as const }))
    const custom = (strategies.customStrategies ?? []).map((s) => ({
      ...s,
      isCustom: true as const
    }))
    return [...builtin, ...custom].sort((a, b) => {
      if (a.triggered !== b.triggered) return a.triggered ? -1 : 1
      return b.score - a.score
    })
  }, [orderedStrategiesProp, strategies])

  const resolvedSniperLevels = useMemo<KlineSniperLevels | null>(() => {
    if (sniperLevels !== undefined) return sniperLevels
    return extractSniperLevelsFromDossier({ signals, ohlcv })
  }, [sniperLevels, signals, ohlcv])

  const customStrategyEvalCount = strategies?.customStrategies?.length ?? 0
  const showStrategies = view === 'strategies' || view === 'all'
  const showKline = view === 'kline' || view === 'all'

  return (
    <>
      {/* Declarative Local Strategies (22) & Confirmed Candlestick Patterns Hairline Card */}
      {showStrategies && strategies ? (
        <section
          data-testid="dossier-strategies-patterns-card"
          className="fv-panel overflow-hidden !p-0"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Compass size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('dossier.strategiesTitle')}
              </span>
              <Badge tone={orderedStrategies.some((s) => s.triggered) ? 'ok' : 'neutral'}>
                {t('dossier.triggeredBadge')} {orderedStrategies.filter((s) => s.triggered).length}/
                {orderedStrategies.length}
              </Badge>
              {customStrategyEvalCount > 0 ? (
                <Badge tone="accent">
                  {t('dossier.customStrategiesBadge', { count: customStrategyEvalCount })}
                </Badge>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <Badge tone="neutral">
                {t('dossier.qualityConfirmedBars')}{' '}
                {formatNumber(locale, strategies.confirmedBarCount)}
              </Badge>
              {strategies.asOfDate ? (
                <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {formatDate(locale, strategies.asOfDate)}
                </span>
              ) : null}
            </div>
          </div>

          <StrategyConsensusBar
            strategies={orderedStrategies}
            locale={locale}
            privacyBlur={privacyBlur}
            weightsByStrategyId={resolvedPosteriorWeights}
          />

          <div className="grid grid-cols-1 gap-2.5 p-3.5 sm:grid-cols-2">
            {orderedStrategies.map((strat) => (
              <div
                key={strat.strategyId}
                data-testid={`dossier-strategy-item-${strat.strategyId}`}
                data-triggered={strat.triggered ? 'true' : 'false'}
                className="flex flex-col gap-1.5 rounded-[6px] border px-3 py-2.5 text-[11.5px]"
                style={{
                  backgroundColor: strat.triggered ? 'var(--status-ok-soft)' : 'var(--bg-subtle)',
                  borderColor: strat.triggered
                    ? 'var(--status-ok-border)'
                    : 'var(--border-hairline)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {strat.name}
                    </span>
                    {strat.isCustom ? (
                      <Badge tone="accent">{t('intel:customStratBadgeCustom')}</Badge>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge tone={strat.triggered ? 'ok' : 'neutral'}>
                      {strat.triggered
                        ? t('dossier.triggeredBadge')
                        : t('dossier.notTriggeredBadge')}
                    </Badge>
                    <span
                      className="font-mono text-[12px] font-semibold tabular-nums"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {Math.round(strat.score)}
                    </span>
                  </div>
                </div>

                {strat.evidence.length > 0 ? (
                  <ul
                    className="m-0 list-disc space-y-0.5 pl-4 leading-snug"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {strat.evidence.map((ev, eIdx) => (
                      <li key={eIdx}>
                        <MaskedValue forceMask={privacyBlur} value={ev} />
                      </li>
                    ))}
                  </ul>
                ) : null}

                {strat.missingDataNotes.length > 0 ? (
                  <div
                    className="flex flex-col gap-0.5 rounded-[4px] border px-2 py-1 text-[11px]"
                    style={{
                      backgroundColor: 'var(--status-warn-soft)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--status-warn)'
                    }}
                  >
                    {strat.missingDataNotes.map((note, nIdx) => (
                      <div key={nIdx} className="flex items-start gap-1">
                        <AlertTriangle size={11} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                        <MaskedValue forceMask={privacyBlur} value={note} />
                      </div>
                    ))}
                  </div>
                ) : null}

                {strat.invalidation ? (
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    <span className="font-medium">{t('dossier.invalidationChange')}: </span>
                    <MaskedValue forceMask={privacyBlur} value={strat.invalidation} />
                  </div>
                ) : null}
              </div>
            ))}
          </div>

          {/* Confirmed Candlestick Pattern Evidence */}
          <div
            data-testid="dossier-candlestick-patterns-section"
            className="border-t px-4 py-3"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-surface)'
            }}
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <CandlestickChart
                  size={13.5}
                  strokeWidth={1.85}
                  style={{ color: 'var(--accent)' }}
                />
                <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('dossier.patternsTitle')}
                </span>
              </div>
              <Badge tone={strategies.patterns.length > 0 ? 'accent' : 'neutral'}>
                {strategies.patterns.length}
              </Badge>
            </div>

            {strategies.patterns.length === 0 ? (
              <div
                data-testid="dossier-no-patterns"
                className="rounded-[5px] border px-3 py-2 text-[11.5px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-muted)'
                }}
              >
                {t('dossier.noPatternsConfirmed')}
              </div>
            ) : (
              <div data-testid="dossier-patterns-list" className="flex flex-wrap gap-2">
                {strategies.patterns.map((pat, pIdx) => (
                  <div
                    key={`${pat.patternId}-${pat.barDate}-${pIdx}`}
                    data-pattern-id={pat.patternId}
                    data-pattern-bias={pat.bias}
                    className="flex flex-col gap-1 rounded-[6px] border px-2.5 py-2 text-[11.5px]"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-subtle)'
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={patternBiasTone(pat.bias)}>{pat.name}</Badge>
                      <span
                        className="font-mono text-[10.5px] tabular-nums"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {formatDate(locale, pat.barDate)}
                      </span>
                    </div>
                    <div
                      className="text-[11px] leading-snug"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <MaskedValue forceMask={privacyBlur} value={pat.description} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      ) : null}

      {/* K-Line Overlay & CYQ Quality Strip */}
      {showKline ? (
        <div className="flex flex-col gap-3">
          {chipDistribution &&
          (chipDistribution.turnoverSource === 'exchange_turnover' ||
            chipDistribution.turnoverSource === 'relative_volume' ||
            (chipDistribution.zeroVolumeSkippedBars ?? 0) > 0) ? (
            <div data-testid="dossier-cyq-quality-strip" className="flex flex-wrap items-center gap-1.5">
              {chipDistribution.turnoverSource === 'exchange_turnover' ? (
                <Badge tone="ok">{t('shortTerm:cyqTurnoverExchange')}</Badge>
              ) : chipDistribution.turnoverSource === 'relative_volume' ? (
                <Badge tone="neutral">{t('shortTerm:cyqTurnoverVolume')}</Badge>
              ) : null}
              {(chipDistribution.zeroVolumeSkippedBars ?? 0) > 0 ? (
                <Badge tone="warn">
                  {t('shortTerm:cyqZeroVolFrozen', {
                    count: chipDistribution.zeroVolumeSkippedBars
                  })}
                </Badge>
              ) : null}
            </div>
          ) : null}
          <KlineOverlayChart
            data={ohlcv}
            chipData={chipDistribution}
            loading={loadingOhlcv}
            syncing={syncingOhlcv}
            tradeMarkers={tradeMarkers}
            signals={signals}
            avgCostPrice={avgCostPrice}
            avgCostLabel={avgCostLabel}
            pnlPct={pnlPct}
            sniperLevels={resolvedSniperLevels}
            privacyBlur={privacyBlur}
            onSync={onSyncKline ?? (() => undefined)}
          />
        </div>
      ) : null}
    </>
  )
}
