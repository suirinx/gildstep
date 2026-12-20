import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ChevronDown, ChevronUp, Compass, Info } from 'lucide-react'
import {
  classifyStrategyEvaluationBias,
  computeStrategyConsensus,
  type DeclarativeStrategyCategory,
  type StrategyConsensusStance,
  type StrategyEvaluationBias,
  type StrategyPosteriorWeightsMap
} from '@shared/engine/strategyRegistry'
import type {
  CustomStrategyEvaluation,
  DeclarativeStrategyEvaluation
} from '@shared/types/domain'
import type { AppLocale } from '@shared/i18n/runtime'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export type StrategyConsensusItem =
  | DeclarativeStrategyEvaluation
  | (CustomStrategyEvaluation & {
      status?: 'evaluated' | 'unavailable'
      bias?: StrategyEvaluationBias
    })

export type ConsensusWeightMode = 'equal' | 'posterior'

export interface StrategyConsensusBarProps {
  strategies: readonly StrategyConsensusItem[]
  locale: AppLocale
  privacyBlur?: boolean
  symbolLabel?: string | null
  compact?: boolean
  defaultExpanded?: boolean
  weightsByStrategyId?: StrategyPosteriorWeightsMap | null
  defaultWeightMode?: ConsensusWeightMode
}

const CATEGORY_ORDER: readonly DeclarativeStrategyCategory[] = [
  'trend',
  'breakout',
  'mean_reversion',
  'fundamental',
  'portfolio'
]

function stanceTone(stance: StrategyConsensusStance): BadgeTone {
  switch (stance) {
    case 'bullish':
      return 'pnl-up'
    case 'bearish':
      return 'pnl-down'
    case 'neutral':
      return 'accent'
    case 'insufficient':
    default:
      return 'neutral'
  }
}

function biasDotColor(bias: StrategyEvaluationBias): string {
  switch (bias) {
    case 'bullish':
      return 'var(--pnl-up)'
    case 'bearish':
      return 'var(--pnl-down)'
    case 'neutral':
      return 'var(--ink-muted)'
    case 'unavailable':
    default:
      return 'var(--border-strong)'
  }
}

function biasPillStyle(
  bias: StrategyEvaluationBias,
  selected: boolean
): { backgroundColor: string; borderColor: string; color: string } {
  if (selected) {
    return {
      backgroundColor: 'var(--accent-soft)',
      borderColor: 'var(--accent-border)',
      color: 'var(--accent)'
    }
  }
  switch (bias) {
    case 'bullish':
      return {
        backgroundColor: 'var(--status-ok-soft)',
        borderColor: 'var(--status-ok-border)',
        color: 'var(--ink-primary)'
      }
    case 'bearish':
      return {
        backgroundColor: 'var(--status-danger-soft)',
        borderColor: 'var(--status-danger-border)',
        color: 'var(--ink-primary)'
      }
    case 'neutral':
      return {
        backgroundColor: 'var(--bg-subtle)',
        borderColor: 'var(--border-hairline)',
        color: 'var(--ink-secondary)'
      }
    case 'unavailable':
    default:
      return {
        backgroundColor: 'var(--bg-canvas)',
        borderColor: 'var(--border-hairline)',
        color: 'var(--ink-muted)'
      }
  }
}

export function StrategyConsensusBar({
  strategies,
  privacyBlur = false,
  symbolLabel = null,
  compact = false,
  defaultExpanded = false,
  weightsByStrategyId = null,
  defaultWeightMode = 'equal'
}: StrategyConsensusBarProps) {
  const { t } = useTranslation('entryDialogs')
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [weightMode, setWeightMode] = useState<ConsensusWeightMode>(defaultWeightMode)
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    defaultExpanded && strategies.length > 0 ? strategies[0].strategyId : null
  )

  const consensus = useMemo(
    () => computeStrategyConsensus(strategies, { weightsByStrategyId }),
    [strategies, weightsByStrategyId]
  )
  const isPosteriorMode = weightMode === 'posterior'
  const activeStance = isPosteriorMode ? consensus.weightedStance : consensus.overallStance
  const activeScorePct = isPosteriorMode ? consensus.weightedScorePct : consensus.scorePct

  const groupedByCategory = useMemo(() => {
    const map = new Map<
      DeclarativeStrategyCategory,
      Array<{ item: StrategyConsensusItem; bias: StrategyEvaluationBias }>
    >()
    for (const cat of CATEGORY_ORDER) {
      map.set(cat, [])
    }
    for (const item of strategies) {
      const list = map.get(item.category) ?? []
      list.push({ item, bias: classifyStrategyEvaluationBias(item) })
      map.set(item.category, list)
    }
    return CATEGORY_ORDER.map((category) => ({
      category,
      entries: map.get(category) ?? []
    })).filter((g) => g.entries.length > 0)
  }, [strategies])

  const selectedEntry = useMemo(() => {
    if (!selectedId) return null
    const found = strategies.find((s) => s.strategyId === selectedId)
    if (!found) return null
    return { item: found, bias: classifyStrategyEvaluationBias(found) }
  }, [selectedId, strategies])

  const stanceLabel = (stance: StrategyConsensusStance): string => {
    switch (stance) {
      case 'bullish':
        return t('dossier.strategyConsensusBullish', { defaultValue: 'Bullish' })
      case 'bearish':
        return t('dossier.strategyConsensusBearish', { defaultValue: 'Bearish' })
      case 'neutral':
        return t('dossier.strategyConsensusNeutral', { defaultValue: 'Neutral' })
      case 'insufficient':
      default:
        return t('dossier.strategyConsensusInsufficient', { defaultValue: 'Insufficient Data' })
    }
  }

  const categoryLabel = (category: DeclarativeStrategyCategory): string => {
    switch (category) {
      case 'trend':
        return t('dossier.strategyConsensusCatTrend', { defaultValue: 'Trend' })
      case 'breakout':
        return t('dossier.strategyConsensusCatBreakout', { defaultValue: 'Breakout' })
      case 'mean_reversion':
        return t('dossier.strategyConsensusCatMeanRev', { defaultValue: 'Mean Reversion' })
      case 'fundamental':
        return t('dossier.strategyConsensusCatFundamental', { defaultValue: 'Fundamental' })
      case 'portfolio':
      default:
        return t('dossier.strategyConsensusCatPortfolio', { defaultValue: 'Portfolio' })
    }
  }

  const evaluatedDenom = Math.max(1, consensus.evaluated)
  const bullishPct =
    consensus.evaluated > 0
      ? isPosteriorMode
        ? consensus.weightedBullishShare * 100
        : (consensus.bullishCount / evaluatedDenom) * 100
      : 0
  const bearishPct =
    consensus.evaluated > 0
      ? isPosteriorMode
        ? consensus.weightedBearishShare * 100
        : (consensus.bearishCount / evaluatedDenom) * 100
      : 0
  const neutralPct =
    consensus.evaluated > 0
      ? isPosteriorMode
        ? Math.max(0, 100 - bullishPct - bearishPct)
        : (consensus.neutralCount / evaluatedDenom) * 100
      : 0

  return (
    <div
      data-testid="strategy-consensus-bar"
      data-consensus-stance={activeStance}
      data-consensus-weight-mode={weightMode}
      data-calibrated-count={consensus.calibratedStrategyCount}
      className={compact ? 'rounded-[6px] border px-3 py-2.5' : 'border-b px-4 py-3'}
      style={{
        borderColor: 'var(--border-hairline)',
        backgroundColor: 'var(--bg-surface)'
      }}
    >
      {/* Headline Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Compass size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <span
            className="text-[12px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('dossier.strategyConsensusTitle', { defaultValue: 'Multi-Strategy Consensus' })}
          </span>
          {symbolLabel ? (
            <Badge tone="neutral">
              <span className="font-mono">
                <MaskedValue forceMask={privacyBlur} value={symbolLabel} />
              </span>
            </Badge>
          ) : null}
          <span data-testid="strategy-consensus-stance-badge">
            <Badge tone={stanceTone(activeStance)}>
              {stanceLabel(activeStance)}
            </Badge>
          </span>
          {consensus.evaluated > 0 ? (
            <span
              data-testid="strategy-consensus-score"
              className="font-mono text-[11.5px] font-semibold tabular-nums"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {isPosteriorMode
                ? t('dossier.strategyConsensusWeightedScorePct', {
                    pct: activeScorePct,
                    defaultValue: 'Posterior {{pct}}%'
                  })
                : t('dossier.strategyConsensusScorePct', {
                    pct: activeScorePct,
                    defaultValue: 'Consensus {{pct}}%'
                  })}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            data-testid="strategy-consensus-weight-toggle"
            aria-label={t('dossier.strategyConsensusWeightModeLabel', {
              defaultValue: 'Consensus Weighting Mode'
            })}
            className="fv-segmented"
          >
            <button
              type="button"
              data-testid="strategy-consensus-mode-equal"
              aria-pressed={!isPosteriorMode}
              onClick={() => setWeightMode('equal')}
              className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
            >
              {t('dossier.strategyConsensusModeEqual', { defaultValue: 'Equal Weight' })}
            </button>
            <button
              type="button"
              data-testid="strategy-consensus-mode-posterior"
              aria-pressed={isPosteriorMode}
              onClick={() => setWeightMode('posterior')}
              className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
            >
              {t('dossier.strategyConsensusModePosterior', {
                defaultValue: 'Posterior Weighted'
              })}
            </button>
          </div>
          <span
            data-testid="strategy-consensus-counts"
            className="font-mono text-[11px] tabular-nums"
            style={{ color: 'var(--ink-secondary)' }}
          >
            {t('dossier.strategyConsensusCounts', {
              bullish: consensus.bullishCount,
              neutral: consensus.neutralCount,
              bearish: consensus.bearishCount,
              total: consensus.total,
              defaultValue:
                '{{bullish}} Bull / {{neutral}} Neutral / {{bearish}} Bear · {{total}} Strategies'
            })}
          </span>
          {consensus.unavailableCount > 0 ? (
            <Badge tone="neutral">
              {t('dossier.strategyConsensusUnavailableCount', {
                count: consensus.unavailableCount,
                defaultValue: '{{count}} N/A'
              })}
            </Badge>
          ) : null}
          <button
            type="button"
            data-testid="strategy-consensus-expand-btn"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="fv-btn !h-6 !px-2 !text-[11px]"
          >
            {expanded ? (
              <ChevronUp size={12} strokeWidth={1.9} />
            ) : (
              <ChevronDown size={12} strokeWidth={1.9} />
            )}
            <span>
              {expanded
                ? t('dossier.strategyConsensusCollapse', { defaultValue: 'Hide Breakdown' })
                : t('dossier.strategyConsensusExpand', { defaultValue: 'Breakdown' })}
            </span>
          </button>
        </div>
      </div>

      {/* Proportional 3-Segment N1 Matte Horizontal Bar */}
      <div
        data-testid="strategy-consensus-meter"
        role="img"
        aria-label={`${stanceLabel(activeStance)} (${consensus.bullishCount}/${consensus.neutralCount}/${consensus.bearishCount})`}
        className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full border"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-subtle)'
        }}
      >
        {consensus.evaluated > 0 ? (
          <>
            {bullishPct > 0 ? (
              <div
                data-consensus-segment="bullish"
                style={{
                  width: `${bullishPct.toFixed(2)}%`,
                  backgroundColor: 'var(--pnl-up)'
                }}
              />
            ) : null}
            {neutralPct > 0 ? (
              <div
                data-consensus-segment="neutral"
                style={{
                  width: `${neutralPct.toFixed(2)}%`,
                  backgroundColor: 'var(--ink-muted)'
                }}
              />
            ) : null}
            {bearishPct > 0 ? (
              <div
                data-consensus-segment="bearish"
                style={{
                  width: `${bearishPct.toFixed(2)}%`,
                  backgroundColor: 'var(--pnl-down)'
                }}
              />
            ) : null}
          </>
        ) : null}
      </div>

      {consensus.evaluated > 0 ? (
        <div
          data-testid="strategy-consensus-calibration-note"
          className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          <span>
            {consensus.calibratedStrategyCount > 0
              ? t('dossier.strategyConsensusCalibratedNote', {
                  calibrated: consensus.calibratedStrategyCount,
                  evaluated: consensus.evaluated,
                  defaultValue:
                    '{{calibrated}}/{{evaluated}} posterior-calibrated (N >= 10, bounds 0.50x-1.50x); remaining retain neutral 1.00x.'
                })
              : t('dossier.strategyConsensusNeutralFallbackNote', {
                  defaultValue:
                    'Evaluated samples < 10; neutral 1.00x fallback weight applied.'
                })}
          </span>
          {isPosteriorMode && consensus.weightedScorePct !== consensus.scorePct ? (
            <span className="font-mono tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
              {t('dossier.strategyConsensusEqualBaseline', {
                pct: consensus.scorePct,
                defaultValue: 'Equal {{pct}}%'
              })}
            </span>
          ) : null}
        </div>
      ) : null}

      {consensus.evaluated === 0 && strategies.length > 0 ? (
        <p className="mt-2 mb-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          {t('dossier.strategyConsensusAwaitingEval', {
            total: consensus.total,
            defaultValue:
              'Open an instrument dossier to evaluate all {{total}} strategies on confirmed daily bars.'
          })}
        </p>
      ) : null}

      {/* Expandable Category Breakdown + Click-to-Inspect Rationale & Invalidation */}
      {expanded && groupedByCategory.length > 0 ? (
        <div
          data-testid="strategy-consensus-breakdown"
          className="mt-3 space-y-2.5 border-t pt-3"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          {groupedByCategory.map(({ category, entries }) => (
            <div key={category} data-consensus-category={category} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                  {categoryLabel(category)}
                </span>
                <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {entries.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {entries.map(({ item, bias }) => {
                  const isSelected = selectedId === item.strategyId
                  const style = biasPillStyle(bias, isSelected)
                  const appliedWeight = consensus.appliedWeightsById[item.strategyId] ?? 1.0
                  const weightBadgeStyle =
                    appliedWeight > 1.005
                      ? {
                          backgroundColor: 'var(--status-ok-soft)',
                          color: 'var(--status-ok)'
                        }
                      : appliedWeight < 0.995
                        ? {
                            backgroundColor: 'var(--status-danger-soft)',
                            color: 'var(--status-danger)'
                          }
                        : {
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--ink-muted)'
                          }
                  return (
                    <button
                      key={item.strategyId}
                      type="button"
                      data-testid={`strategy-consensus-pill-${item.strategyId}`}
                      data-bias={bias}
                      data-applied-weight={appliedWeight.toFixed(2)}
                      aria-pressed={isSelected}
                      onClick={() =>
                        setSelectedId((prev) =>
                          prev === item.strategyId ? null : item.strategyId
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-1 text-[11px] font-medium transition-colors"
                      style={style}
                    >
                      <span
                        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: biasDotColor(bias) }}
                      />
                      <span>{item.name}</span>
                      <span className="font-mono text-[10.5px] tabular-nums opacity-85">
                        {bias === 'unavailable'
                          ? t('dossier.strategyConsensusUnavailableTag', {
                              defaultValue: 'N/A'
                            })
                          : Math.round(item.score)}
                      </span>
                      <span
                        data-testid={`strategy-consensus-weight-${item.strategyId}`}
                        className="rounded-[3px] px-1 py-[0.5px] font-mono text-[10px] tabular-nums"
                        style={weightBadgeStyle}
                      >
                        {`${appliedWeight.toFixed(2)}x`}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}

          {selectedEntry ? (
            <div
              data-testid="strategy-consensus-inspector"
              data-strategy-id={selectedEntry.item.strategyId}
              className="rounded-[6px] border px-3 py-2.5 text-[11.5px]"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-subtle)'
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {selectedEntry.item.name}
                  </span>
                  <Badge tone="neutral">{categoryLabel(selectedEntry.item.category)}</Badge>
                  <Badge
                    tone={
                      selectedEntry.bias === 'bullish'
                        ? 'pnl-up'
                        : selectedEntry.bias === 'bearish'
                          ? 'pnl-down'
                          : 'neutral'
                    }
                  >
                    {selectedEntry.bias === 'unavailable'
                      ? t('dossier.strategyConsensusUnavailableTag', { defaultValue: 'N/A' })
                      : selectedEntry.item.triggered
                        ? t('dossier.triggeredBadge')
                        : t('dossier.notTriggeredBadge')}
                  </Badge>
                  <Badge tone="neutral">
                    <span className="font-mono tabular-nums">
                      {t('dossier.strategyConsensusWeightMultiplier', {
                        weight: (
                          consensus.appliedWeightsById[selectedEntry.item.strategyId] ?? 1.0
                        ).toFixed(2),
                        defaultValue: 'Weight {{weight}}x'
                      })}
                    </span>
                  </Badge>
                </div>
                <span
                  className="font-mono text-[12px] font-semibold tabular-nums"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {selectedEntry.bias === 'unavailable'
                    ? '--'
                    : `${Math.round(selectedEntry.item.score)} / 100`}
                </span>
              </div>

              {selectedEntry.item.evidence.length > 0 ? (
                <ul
                  className="mt-2 mb-0 list-disc space-y-0.5 pl-4 leading-snug"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {selectedEntry.item.evidence.map((ev, idx) => (
                    <li key={idx}>
                      <MaskedValue forceMask={privacyBlur} value={ev} />
                    </li>
                  ))}
                </ul>
              ) : null}

              {selectedEntry.item.missingDataNotes.length > 0 ? (
                <div
                  className="mt-2 flex flex-col gap-0.5 rounded-[4px] border px-2 py-1 text-[11px]"
                  style={{
                    backgroundColor: 'var(--status-warn-soft)',
                    borderColor: 'var(--status-warn-border)',
                    color: 'var(--status-warn)'
                  }}
                >
                  {selectedEntry.item.missingDataNotes.map((note, idx) => (
                    <div key={idx} className="flex items-start gap-1">
                      <AlertTriangle size={11} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                      <MaskedValue forceMask={privacyBlur} value={note} />
                    </div>
                  ))}
                </div>
              ) : null}

              {selectedEntry.item.invalidation ? (
                <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  <span className="font-medium">{t('dossier.invalidationChange')}: </span>
                  <MaskedValue forceMask={privacyBlur} value={selectedEntry.item.invalidation} />
                </div>
              ) : null}
            </div>
          ) : (
            <div
              className="flex items-center gap-1.5 text-[11px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <Info size={11.5} strokeWidth={1.85} />
              <span>
                {t('dossier.strategyConsensusInspectHint', {
                  defaultValue:
                    'Select a strategy pill to inspect deterministic evidence and invalidation criteria.'
                })}
              </span>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
