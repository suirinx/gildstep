import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Lightbulb,
  RefreshCw,
  TrendingDown,
  TrendingUp
} from 'lucide-react'
import { BEHAVIOR_HORIZONS, type ViewScope } from '@shared/types/domain'
import { formatMoney, formatPercent, type AppLocale } from '@shared/i18n/runtime'
import { useLedgerText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { EmptyState } from '../common/EmptyState'
import { MaskedValue } from '../common/MaskedValue'

export interface TradingBehaviorPanelProps {
  viewScope: ViewScope
  groupScopeKey: string
}

function formatBpsPct(locale: AppLocale, bps: number | null | undefined, showSign = false): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const absFormatted = formatPercent(locale, Math.abs(bps) / 10_000, 2)
  if (bps < 0) return `-${absFormatted}`
  if (showSign && bps > 0) return `+${absFormatted}`
  return absFormatted
}

function pnlColor(value: number | null | undefined): string {
  if (value === null || value === undefined || value === 0) return 'var(--ink-muted)'
  return value > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

export function TradingBehaviorPanel({
  viewScope,
  groupScopeKey
}: TradingBehaviorPanelProps) {
  const { t } = useTranslation('journal')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()

  const review = useAppStore((s) => s.tradingBehaviorReview)
  const loading = useAppStore((s) => s.loadingBehaviorReview)
  const loadTradingBehaviorReview = useAppStore((s) => s.loadTradingBehaviorReview)

  useEffect(() => {
    void loadTradingBehaviorReview({ scope: viewScope, groupScopeKey })
  }, [loadTradingBehaviorReview, viewScope, groupScopeKey, locale])

  const handleRecompute = () => {
    void loadTradingBehaviorReview({ scope: viewScope, groupScopeKey })
  }

  return (
    <div className="flex flex-col gap-4" data-testid="trading-behavior-panel">
      {/* Header Bar */}
      <section className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <BarChart3 size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h2
              className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('behavior.title')}
            </h2>
          </div>
          <p className="mt-1 mb-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            {t('behavior.desc')}
          </p>
        </div>

        <button
          type="button"
          data-testid="behavior-recompute-btn"
          disabled={loading}
          onClick={handleRecompute}
          className="fv-btn shrink-0"
        >
          <RefreshCw size={13} strokeWidth={1.8} className={loading ? 'fv-spin' : ''} />
          <span>{loading ? t('behavior.loading') : t('behavior.refresh')}</span>
        </button>
      </section>

      {loading && !review ? (
        <div
          className="fv-panel flex h-[180px] items-center justify-center text-[12.5px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          {t('behavior.loading')}
        </div>
      ) : !review || review.frictionAudit.totalTrades === 0 ? (
        <EmptyState
          icon={<BarChart3 size={19} strokeWidth={1.75} />}
          title={t('behavior.title')}
          description={t('behavior.noTrades')}
        />
      ) : (
        <>
          {/* 1. Discipline & Cost Friction Audit Strip */}
          <section data-testid="behavior-friction-strip" className="fv-panel overflow-hidden !p-0">
            <div
              className="flex items-center gap-1.5 border-b px-4 py-2.5 text-[12.5px] font-semibold"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)',
                color: 'var(--ink-primary)'
              }}
            >
              <Activity size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span>{t('behavior.frictionTitle')}</span>
            </div>

            <div
              className="grid grid-cols-2 divide-y sm:grid-cols-3 lg:grid-cols-6 lg:divide-x lg:divide-y-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('behavior.totalTrades')}
                </div>
                <div
                  className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {review.frictionAudit.totalTrades}
                </div>
                <div className="mt-0.5 font-mono text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {t('holdings:event.BUY')} {review.frictionAudit.buyCount} /{' '}
                  {t('holdings:event.SELL')} {review.frictionAudit.sellCount}
                </div>
              </div>

              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('behavior.journalCoverage')}
                </div>
                <div
                  className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {review.frictionAudit.journalCoveragePct.toFixed(0)}%
                </div>
              </div>

              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('behavior.feeAndTax')}
                </div>
                <div
                  className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <MaskedValue
                    value={formatMoney(
                      locale,
                      review.frictionAudit.totalFeeAndTaxBaseMinor,
                      review.baseCurrency
                    )}
                  />
                </div>
                {review.frictionAudit.feeDragBps !== null ? (
                  <div className="mt-0.5 font-mono text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    {formatBpsPct(locale, review.frictionAudit.feeDragBps)}
                  </div>
                ) : null}
              </div>

              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('behavior.chaseRatio')}
                </div>
                <div
                  className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                  style={{
                    color:
                      (review.frictionAudit.chaseBuyRatioPct ?? 0) >= 30
                        ? 'var(--status-warn)'
                        : 'var(--ink-primary)'
                  }}
                >
                  {review.frictionAudit.chaseBuyRatioPct !== null
                    ? `${review.frictionAudit.chaseBuyRatioPct.toFixed(1)}%`
                    : '--'}
                </div>
              </div>

              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('behavior.soldEarlyRatio')}
                </div>
                <div
                  className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                  style={{
                    color:
                      (review.frictionAudit.soldEarlyRatioPct ?? 0) >= 30
                        ? 'var(--status-warn)'
                        : 'var(--ink-primary)'
                  }}
                >
                  {review.frictionAudit.soldEarlyRatioPct !== null
                    ? `${review.frictionAudit.soldEarlyRatioPct.toFixed(1)}%`
                    : '--'}
                </div>
              </div>

              <div className="px-3.5 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('behavior.avgHoldDays')}
                </div>
                <div
                  className="mt-1 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {review.frictionAudit.avgHoldingDaysEstimate !== null
                    ? t('behavior.daysUnit', {
                        days: Math.round(review.frictionAudit.avgHoldingDaysEstimate)
                      })
                    : '--'}
                </div>
              </div>
            </div>
          </section>

          {/* 2. Post-Buy 5D / 20D / 60D Performance Cards */}
          <section data-testid="behavior-buy-outcomes" className="fv-panel overflow-hidden !p-0">
            <div
              className="flex items-center gap-1.5 border-b px-4 py-2.5 text-[12.5px] font-semibold"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)',
                color: 'var(--ink-primary)'
              }}
            >
              <TrendingUp size={13.5} strokeWidth={1.85} style={{ color: 'var(--pnl-up)' }} />
              <span>{t('behavior.buyPostTitle')}</span>
            </div>

            <div
              className="grid grid-cols-1 divide-y md:grid-cols-3 md:divide-x md:divide-y-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {BEHAVIOR_HORIZONS.map((horizon) => {
                const stat = review.buyOutcomes[horizon]
                const daysNum = horizon.replace('d', '')
                return (
                  <div key={`buy-${horizon}`} data-buy-horizon={horizon} className="space-y-2 px-4 py-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {t('behavior.horizonLabel', { h: daysNum })}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                        {t('behavior.sampleCount', {
                          evaluated: stat.evaluatedCount,
                          total: stat.sampleCount
                        })}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {t('behavior.avgReturn')}
                        </div>
                        <div
                          className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                          style={{ color: pnlColor(stat.avgReturnBps) }}
                        >
                          {formatBpsPct(locale, stat.avgReturnBps, true)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {t('behavior.winRate')}
                        </div>
                        <div
                          className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {formatBpsPct(locale, stat.winRateBps)}
                        </div>
                      </div>
                    </div>

                    <div
                      className="flex items-center justify-between border-t pt-2 text-[11.5px]"
                      style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
                    >
                      <span>{t('behavior.chaseEntries')}</span>
                      <div className="flex items-center gap-1.5 font-mono tabular-nums">
                        <Badge tone={stat.chaseEntryCount > 0 ? 'warn' : 'neutral'}>
                          {stat.chaseEntryCount}
                        </Badge>
                        {stat.chaseEntryCount > 0 && stat.chaseAvgReturnBps !== null ? (
                          <span style={{ color: pnlColor(stat.chaseAvgReturnBps) }}>
                            {formatBpsPct(locale, stat.chaseAvgReturnBps, true)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>

          {/* 3. Post-Sell-Regret 5D / 20D / 60D Cards */}
          <section data-testid="behavior-sell-outcomes" className="fv-panel overflow-hidden !p-0">
            <div
              className="flex items-center gap-1.5 border-b px-4 py-2.5 text-[12.5px] font-semibold"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)',
                color: 'var(--ink-primary)'
              }}
            >
              <TrendingDown size={13.5} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
              <span>{t('behavior.sellRegretTitle')}</span>
            </div>

            <div
              className="grid grid-cols-1 divide-y md:grid-cols-3 md:divide-x md:divide-y-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {BEHAVIOR_HORIZONS.map((horizon) => {
                const stat = review.sellRegretOutcomes[horizon]
                const daysNum = horizon.replace('d', '')
                return (
                  <div key={`sell-${horizon}`} data-sell-horizon={horizon} className="space-y-2 px-4 py-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {t('behavior.horizonLabel', { h: daysNum })}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                        {t('behavior.sampleCount', {
                          evaluated: stat.evaluatedCount,
                          total: stat.sampleCount
                        })}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {t('behavior.avgReturn')}
                        </div>
                        <div
                          className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                          style={{ color: pnlColor(stat.avgReturnBps) }}
                        >
                          {formatBpsPct(locale, stat.avgReturnBps, true)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {t('behavior.winRate')}
                        </div>
                        <div
                          className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {formatBpsPct(locale, stat.winRateBps)}
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>

          {/* 4. Emotion x Strategy 20D Real Outcome Matrix */}
          <section data-testid="behavior-tag-matrix" className="fv-panel overflow-hidden !p-0">
            <div
              className="border-b px-4 py-2.5 text-[12.5px] font-semibold"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)',
                color: 'var(--ink-primary)'
              }}
            >
              {t('behavior.matrixTitle')}
            </div>

            {review.tagMatrix.length === 0 ? (
              <div className="px-4 py-5 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('behavior.matrixEmpty')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr
                      className="border-b text-left text-[11px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-4 py-2 font-medium">{t('behavior.colEmotion')}</th>
                      <th className="px-3 py-2 font-medium">{t('behavior.colStrategy')}</th>
                      <th className="px-3 py-2 text-right font-medium">{t('behavior.colTrades')}</th>
                      <th className="px-3 py-2 text-right font-medium">{t('behavior.col20dAvg')}</th>
                      <th className="px-4 py-2 text-right font-medium">{t('behavior.col20dWin')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                    {review.tagMatrix.map((row, idx) => (
                      <tr key={`${row.emotionTag}|${row.strategyTag}|${idx}`}>
                        <td className="px-4 py-2 font-medium" style={{ color: 'var(--ink-primary)' }}>
                          <Badge tone="neutral">{ledgerText(row.emotionTag)}</Badge>
                        </td>
                        <td className="px-3 py-2" style={{ color: 'var(--ink-secondary)' }}>
                          <Badge tone="accent">{ledgerText(row.strategyTag)}</Badge>
                        </td>
                        <td
                          className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {row.tradeCount} ({row.evaluated20dCount})
                        </td>
                        <td
                          className="px-3 py-2 text-right font-mono font-semibold tabular-nums whitespace-nowrap"
                          style={{ color: pnlColor(row.avg20dReturnBps) }}
                        >
                          {formatBpsPct(locale, row.avg20dReturnBps, true)}
                        </td>
                        <td
                          className="px-4 py-2 text-right font-mono tabular-nums whitespace-nowrap"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {formatBpsPct(locale, row.winRate20dBps)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 5. Top Self-Reflection Findings */}
          {review.topInsights.length > 0 ? (
            <section data-testid="behavior-insights" className="fv-panel overflow-hidden !p-0">
              <div
                className="flex items-center gap-1.5 border-b px-4 py-2.5 text-[12.5px] font-semibold"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-chrome)',
                  color: 'var(--ink-primary)'
                }}
              >
                <Lightbulb size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>{t('behavior.insightsTitle')}</span>
              </div>

              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {review.topInsights.map((insight, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2.5 px-4 py-2.5 text-[12.5px] leading-relaxed"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <CheckCircle2
                      size={14}
                      strokeWidth={1.85}
                      className="mt-0.5 shrink-0"
                      style={{ color: 'var(--accent)' }}
                    />
                    <span>
                      <MaskedValue value={insight} />
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}
    </div>
  )
}
