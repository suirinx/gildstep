import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Grid3X3,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  XCircle
} from 'lucide-react'
import type {
  PortfolioXrayCheck,
  PortfolioXrayCheckId,
  PortfolioXrayCheckStatus,
  ViewScope
} from '@shared/types/domain'
import { formatDate, formatMoney } from '@shared/i18n/runtime'
import { useLedgerText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { EmptyState } from '../common/EmptyState'
import { MaskedValue } from '../common/MaskedValue'

export interface PortfolioXrayAndCorrelationPanelProps {
  viewScope: ViewScope
  groupScopeKey: string
  onOpenRebalanceSimulator?: () => void
  onOpenAttribution?: () => void
}

const CHECK_STATUS_TONE: Record<PortfolioXrayCheckStatus, BadgeTone> = {
  pass: 'ok',
  warn: 'warn',
  fail: 'danger'
}

function scoreColorVar(score: number): string {
  if (score >= 80) return 'var(--status-ok)'
  if (score >= 55) return 'var(--status-warn)'
  return 'var(--status-danger)'
}

function correlationCellStyle(r: number | null, isDiagonal: boolean): { bg: string; fg: string } {
  if (isDiagonal) {
    return { bg: 'var(--bg-subtle)', fg: 'var(--ink-muted)' }
  }
  if (r === null || !Number.isFinite(r)) {
    return { bg: 'var(--bg-subtle)', fg: 'var(--ink-muted)' }
  }
  if (r >= 0.75) {
    return { bg: 'var(--status-danger-soft)', fg: 'var(--status-danger)' }
  }
  if (r >= 0.45) {
    return { bg: 'var(--status-warn-soft)', fg: 'var(--status-warn)' }
  }
  if (r <= -0.15) {
    return { bg: 'var(--status-ok-soft)', fg: 'var(--status-ok)' }
  }
  return { bg: 'var(--bg-surface)', fg: 'var(--ink-secondary)' }
}

function XrayScoreGauge({ score, label }: { score: number; label: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)))
  const radius = 38
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clamped / 100)
  const strokeColor = scoreColorVar(clamped)

  return (
    <div
      data-testid="xray-score-gauge"
      className="relative flex h-[96px] w-[96px] shrink-0 items-center justify-center"
      role="img"
      aria-label={`${label}: ${clamped}/100`}
    >
      <svg width={96} height={96} viewBox="0 0 96 96" className="-rotate-90">
        <circle
          cx={48}
          cy={48}
          r={radius}
          fill="none"
          stroke="var(--border-hairline)"
          strokeWidth={7}
        />
        <circle
          cx={48}
          cy={48}
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth={7}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center tabular-nums">
        <span
          className="font-mono-num text-[24px] leading-none font-semibold tracking-[-0.03em]"
          style={{ color: strokeColor }}
        >
          {clamped}
        </span>
        <span className="mt-0.5 font-mono-num text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
          / 100
        </span>
      </div>
    </div>
  )
}

export function PortfolioXrayAndCorrelationPanel({
  viewScope,
  groupScopeKey,
  onOpenRebalanceSimulator,
  onOpenAttribution
}: PortfolioXrayAndCorrelationPanelProps) {
  const { t } = useTranslation('rebalance')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const settings = useAppStore((s) => s.settings)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)

  const portfolioXray = useAppStore((s) => s.portfolioXray)
  const wealthCorrelationMatrix = useAppStore((s) => s.wealthCorrelationMatrix)
  const feesDragSummary = useAppStore((s) => s.feesDragSummary)
  const loadingPortfolioXray = useAppStore((s) => s.loadingPortfolioXray)

  const loadPortfolioXray = useAppStore((s) => s.loadPortfolioXray)
  const loadWealthCorrelationMatrix = useAppStore((s) => s.loadWealthCorrelationMatrix)
  const loadFeesDragSummary = useAppStore((s) => s.loadFeesDragSummary)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)

  const [feesTab, setFeesTab] = useState<'account' | 'asset'>('account')
  const baseCurrency = feesDragSummary?.baseCurrency ?? settings?.baseCurrency ?? 'CNY'

  const refreshAll = useCallback(async () => {
    await Promise.all([
      loadPortfolioXray({ scope: viewScope, groupScopeKey }),
      loadWealthCorrelationMatrix({ scope: viewScope, groupScopeKey }),
      loadFeesDragSummary({ scope: viewScope, groupScopeKey })
    ])
  }, [
    groupScopeKey,
    loadFeesDragSummary,
    loadPortfolioXray,
    loadWealthCorrelationMatrix,
    viewScope
  ])

  useEffect(() => {
    void refreshAll()
  }, [ledgerGeneration, refreshAll, snapshotRevision])

  const checkTitle = (id: PortfolioXrayCheckId): string => {
    switch (id) {
      case 'single_holding_concentration':
        return t('xray.checks.single_holding_concentration.title', {
          defaultValue: 'Single Holding Concentration'
        })
      case 'single_currency_concentration':
        return t('xray.checks.single_currency_concentration.title', {
          defaultValue: 'Single Currency Exposure'
        })
      case 'cash_buffer_30d':
        return t('xray.checks.cash_buffer_30d.title', {
          defaultValue: '30-Day Cash Buffer'
        })
      case 'missing_fx_rates':
        return t('xray.checks.missing_fx_rates.title', {
          defaultValue: 'Missing FX Rates'
        })
      case 'stale_quotes':
        return t('xray.checks.stale_quotes.title', {
          defaultValue: 'Stale or Missing Quotes'
        })
      case 'high_fee_drag':
        return t('xray.checks.high_fee_drag.title', {
          defaultValue: 'Fees & Tax Drag'
        })
      case 'wash_sale_risk':
        return t('xray.checks.wash_sale_risk.title', {
          defaultValue: 'US 30-Day Wash Sale Risk'
        })
      case 'upcoming_obligations_pressure':
        return t('xray.checks.upcoming_obligations_pressure.title', {
          defaultValue: 'Upcoming Obligations Pressure'
        })
    }
  }

  const checkDesc = (check: PortfolioXrayCheck): string => {
    switch (check.id) {
      case 'single_holding_concentration':
        return t('xray.checks.single_holding_concentration.desc', {
          topSymbol: String(check.detailParams.topSymbol ?? '--'),
          weightPct: Number(check.detailParams.weightPct ?? 0),
          defaultValue: 'Largest non-cash holding {{topSymbol}} is {{weightPct}}% of total assets (warn >=20%, fail >35%).'
        })
      case 'single_currency_concentration':
        return t('xray.checks.single_currency_concentration.desc', {
          currency: String(check.detailParams.currency ?? '--'),
          weightPct: Number(check.detailParams.weightPct ?? 0),
          defaultValue: 'Top currency {{currency}} accounts for {{weightPct}}% of assets (warn >75%, fail >90%).'
        })
      case 'cash_buffer_30d':
        return Number(check.detailParams.hasObligations ?? 0) > 0
          ? t('xray.checks.cash_buffer_30d.descObligations', {
              coverage: Number(check.detailParams.coverage ?? 0),
              defaultValue: 'Available cash covers {{coverage}}x of upcoming 30-day obligations (target >=1.5x).'
            })
          : t('xray.checks.cash_buffer_30d.descCashPct', {
              coverage: Number(check.detailParams.coverage ?? 0),
              defaultValue: 'Liquid cash is {{coverage}}% of total assets with no 30-day obligations due (target >=5%).'
            })
      case 'missing_fx_rates': {
        const missingCount = Number(check.detailParams.count ?? 0)
        if (check.status === 'pass' && missingCount === 0) {
          return t('xray.checks.missing_fx_rates.descOk', {
            defaultValue: 'All portfolio currencies have valid FX rates.'
          })
        }
        return t('xray.checks.missing_fx_rates.desc', {
          count: missingCount,
          currencies: String(check.detailParams.currencies ?? '--'),
          defaultValue: '{{count}} currency/currencies missing live FX conversion ({{currencies}}).'
        })
      }
      case 'stale_quotes':
        return t('xray.checks.stale_quotes.desc', {
          count: Number(check.detailParams.count ?? 0),
          defaultValue: '{{count}} auto-quoted holding(s) have missing or stale market prices.'
        })
      case 'high_fee_drag':
        return t('xray.checks.high_fee_drag.desc', {
          display: check.metricDisplay,
          defaultValue: 'Cumulative explicit brokerage fees and taxes equal {{display}} friction drag.'
        })
      case 'wash_sale_risk':
        return t('xray.checks.wash_sale_risk.desc', {
          count: Number(check.detailParams.count ?? 0),
          defaultValue: '{{count}} US holding(s) have a loss sale within 30 days of a replacement buy.'
        })
      case 'upcoming_obligations_pressure':
        return t('xray.checks.upcoming_obligations_pressure.desc', {
          pressurePct: Number(check.detailParams.pressurePct ?? 0),
          overdueCount: Number(check.detailParams.overdueCount ?? 0),
          defaultValue: '30-day obligations equal {{pressurePct}}% of available cash ({{overdueCount}} overdue).'
        })
    }
  }

  const checkStatusLabel = (status: PortfolioXrayCheckStatus): string => {
    switch (status) {
      case 'pass':
        return t('xray.statusPass', { defaultValue: 'Pass' })
      case 'warn':
        return t('xray.statusWarn', { defaultValue: 'Warn' })
      case 'fail':
        return t('xray.statusFail', { defaultValue: 'Fail' })
    }
  }

  const handleJumpToCheckFix = (check: PortfolioXrayCheck) => {
    if (check.actionView === 'rebalance') {
      if (check.actionTab === 'attribution' && onOpenAttribution) {
        onOpenAttribution()
        return
      }
      if (onOpenRebalanceSimulator) {
        onOpenRebalanceSimulator()
        return
      }
    }
    navigateToViewTab(check.actionView, check.actionTab)
  }

  const cellLookup = useMemo(() => {
    const map = new Map<string, { r: number | null; overlapDays: number; sufficient: boolean }>()
    for (const c of wealthCorrelationMatrix?.cells ?? []) {
      map.set(`${c.rowAssetId}::${c.colAssetId}`, {
        r: c.correlation,
        overlapDays: c.overlapDays,
        sufficient: c.sufficientData
      })
    }
    return map
  }, [wealthCorrelationMatrix])

  const corrHoldings = wealthCorrelationMatrix?.holdings ?? []
  const feeBreakdownRows =
    feesTab === 'account' ? (feesDragSummary?.byAccount ?? []) : (feesDragSummary?.byAsset ?? [])

  return (
    <div data-testid="portfolio-xray-panel" className="flex flex-col gap-5">
      {/* SECTION 1: Portfolio X-Ray Health Score & 8-Check Interactive Checklist */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <ShieldCheck size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('xray.title', { defaultValue: 'Portfolio X-Ray Health Check' })}
              </h2>
              <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('xray.subtitle', {
                  defaultValue:
                    '8 deterministic portfolio hygiene checks. Click any warning or issue to jump directly to the fix.'
                })}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {portfolioXray ? (
              <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {formatDate(locale, portfolioXray.asOfDate)}
              </span>
            ) : null}
            <button
              type="button"
              data-testid="xray-refresh-btn"
              disabled={loadingPortfolioXray}
              onClick={() => void refreshAll()}
              className="fv-btn !h-7 !px-2.5 !text-[12px]"
            >
              <RefreshCw
                size={12.5}
                strokeWidth={1.75}
                className={loadingPortfolioXray ? 'fv-spin' : ''}
              />
              <span>{t('attribution.refresh')}</span>
            </button>
          </div>
        </div>

        {!portfolioXray ? (
          <div className="p-5">
            <EmptyState
              compact
              icon={<Activity size={18} strokeWidth={1.75} />}
              title={t('xray.emptyTitle', { defaultValue: 'Calculating Portfolio X-Ray…' })}
              description={t('xray.emptyHint', {
                defaultValue:
                  'Run a check once holdings and balances are loaded to inspect concentration, FX, quote freshness, and fee drag.'
              })}
            />
          </div>
        ) : (
          <div className="flex flex-col gap-4 p-5">
            {/* Top Score Gauge + Pass / Warn / Fail Counters */}
            <div
              className="flex flex-wrap items-center gap-5 rounded-[10px] border p-4"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <XrayScoreGauge
                score={portfolioXray.score}
                label={t('xray.scoreLabel', { defaultValue: 'Health Score' })}
              />

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="text-[15px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {portfolioXray.score >= 80
                      ? t('xray.gradeHealthy', { defaultValue: 'Healthy Portfolio Structure' })
                      : portfolioXray.score >= 55
                        ? t('xray.gradeAttention', { defaultValue: 'Needs Routine Attention' })
                        : t('xray.gradeAction', { defaultValue: 'Action Recommended' })}
                  </span>
                </div>
                <p className="mt-1 mb-2.5 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('xray.scoreFormulaHint', {
                    defaultValue:
                      'Transparent score computed strictly from your local ledger, quotes, FX rates, and upcoming obligations.'
                  })}
                </p>

                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ok">
                    <CheckCircle2 size={11} strokeWidth={2} />
                    <span>
                      {t('xray.passCounter', {
                        count: portfolioXray.passCount,
                        defaultValue: '{{count}} Passed'
                      })}
                    </span>
                  </Badge>
                  <Badge tone="warn">
                    <AlertTriangle size={11} strokeWidth={2} />
                    <span>
                      {t('xray.warnCounter', {
                        count: portfolioXray.warnCount,
                        defaultValue: '{{count}} Watch'
                      })}
                    </span>
                  </Badge>
                  <Badge tone="danger">
                    <XCircle size={11} strokeWidth={2} />
                    <span>
                      {t('xray.failCounter', {
                        count: portfolioXray.failCount,
                        defaultValue: '{{count}} Issues'
                      })}
                    </span>
                  </Badge>
                </div>
              </div>
            </div>

            {/* 8-Check Interactive Checklist Grid */}
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {portfolioXray.checks.map((check) => {
                const isActionable = check.status !== 'pass'
                return (
                  <button
                    key={check.id}
                    type="button"
                    data-testid={`xray-check-${check.id}`}
                    data-status={check.status}
                    onClick={() => handleJumpToCheckFix(check)}
                    className="group flex flex-col justify-between gap-2 rounded-[10px] border p-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor:
                        check.status === 'fail'
                          ? 'var(--status-danger-border)'
                          : check.status === 'warn'
                            ? 'var(--status-warn-border)'
                            : 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        {check.status === 'pass' ? (
                          <CheckCircle2
                            size={15}
                            strokeWidth={1.9}
                            className="shrink-0"
                            style={{ color: 'var(--status-ok)' }}
                          />
                        ) : check.status === 'warn' ? (
                          <AlertTriangle
                            size={15}
                            strokeWidth={1.9}
                            className="shrink-0"
                            style={{ color: 'var(--status-warn)' }}
                          />
                        ) : (
                          <XCircle
                            size={15}
                            strokeWidth={1.9}
                            className="shrink-0"
                            style={{ color: 'var(--status-danger)' }}
                          />
                        )}
                        <span
                          className="truncate text-[13px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {checkTitle(check.id)}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className="font-mono-num text-[12px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {check.metricDisplay}
                        </span>
                        <Badge tone={CHECK_STATUS_TONE[check.status]}>
                          {checkStatusLabel(check.status)}
                        </Badge>
                      </div>
                    </div>

                    <p
                      className="m-0 text-[11.5px] leading-relaxed"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {checkDesc(check)}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {check.affectedSymbols.slice(0, 4).map((sym) => (
                          <span
                            key={sym}
                            className="rounded-[4px] border px-1.5 py-[1px] font-mono-num text-[10.5px]"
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

                      <span
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium"
                        style={{
                          color: isActionable ? 'var(--accent)' : 'var(--ink-muted)'
                        }}
                      >
                        <span>
                          {isActionable
                            ? t('xray.fixAction', { defaultValue: 'Inspect & Fix' })
                            : t('xray.viewAction', { defaultValue: 'Inspect' })}
                        </span>
                        <ArrowUpRight size={11.5} strokeWidth={1.9} />
                      </span>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </section>

      {/* SECTION 2: Core Holdings Correlation Heatmap Matrix */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Grid3X3 size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('correlation.title', { defaultValue: 'Core Holdings Correlation Matrix' })}
              </h2>
              <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('correlation.subtitle', {
                  days: wealthCorrelationMatrix?.minOverlapDays ?? 10,
                  defaultValue:
                    'Pairwise Pearson correlation across top liquid holdings using >= {{days}} real overlapping quote days (-- when insufficient data).'
                })}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {wealthCorrelationMatrix?.averageOffDiagonalCorrelation !== null &&
            wealthCorrelationMatrix?.averageOffDiagonalCorrelation !== undefined ? (
              <Badge tone="neutral">
                {t('correlation.avgBadge', {
                  value: wealthCorrelationMatrix.averageOffDiagonalCorrelation.toFixed(2),
                  defaultValue: 'Avg r = {{value}}'
                })}
              </Badge>
            ) : null}
            {(wealthCorrelationMatrix?.highCorrelationPairs.length ?? 0) > 0 ? (
              <Badge tone="warn">
                {t('correlation.highPairsBadge', {
                  count: wealthCorrelationMatrix!.highCorrelationPairs.length,
                  defaultValue: '{{count}} high-corr pair(s) (r >= 0.75)'
                })}
              </Badge>
            ) : null}
          </div>
        </div>

        <div data-testid="correlation-matrix-grid" className="p-5">
          {corrHoldings.length < 2 ? (
            <EmptyState
              compact
              icon={<Grid3X3 size={18} strokeWidth={1.75} />}
              title={t('correlation.emptyTitle', {
                defaultValue: 'At least 2 liquid holdings needed'
              })}
              description={t('correlation.emptyHint', {
                defaultValue:
                  'Sync historical prices for at least two liquid positions with 10+ overlapping trading days to inspect correlations.'
              })}
            />
          ) : (
            <div className="flex flex-col gap-3.5">
              <div className="overflow-x-auto">
                <table className="w-full border-separate border-spacing-1 text-center text-[11.5px] tabular-nums">
                  <thead>
                    <tr>
                      <th
                        className="px-2 py-1.5 text-left text-[11px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t('correlation.cornerLabel', { defaultValue: 'Holding' })}
                      </th>
                      {corrHoldings.map((h) => (
                        <th
                          key={h.assetId}
                          className="min-w-[68px] px-1.5 py-1.5 font-mono-num text-[11px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                          title={`${h.symbol} · ${ledgerText(h.name)} (${(h.weightBps / 100).toFixed(1)}%, ${h.observationCount} obs)`}
                        >
                          <div>{h.symbol}</div>
                          <div className="text-[10px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                            {(h.weightBps / 100).toFixed(1)}%
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {corrHoldings.map((rowH) => (
                      <tr key={rowH.assetId}>
                        <th
                          scope="row"
                          className="px-2 py-1.5 text-left font-mono-num text-[11.5px] font-semibold whitespace-nowrap"
                          style={{ color: 'var(--ink-primary)' }}
                          title={`${rowH.symbol} · ${ledgerText(rowH.name)}`}
                        >
                          <div>{rowH.symbol}</div>
                          <div className="max-w-[120px] truncate text-[10px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                            {ledgerText(rowH.name)}
                          </div>
                        </th>
                        {corrHoldings.map((colH) => {
                          const isDiag = rowH.assetId === colH.assetId
                          const cell = cellLookup.get(`${rowH.assetId}::${colH.assetId}`)
                          const r = isDiag ? 1 : (cell?.r ?? null)
                          const overlap = cell?.overlapDays ?? 0
                          const palette = correlationCellStyle(r, isDiag)
                          const tooltipText = isDiag
                            ? `${rowH.symbol} (1.00)`
                            : r !== null
                              ? `${rowH.symbol} vs ${colH.symbol}: r = ${r.toFixed(2)} (${overlap}d)`
                              : t('correlation.insufficientTooltip', {
                                  overlap,
                                  min: wealthCorrelationMatrix?.minOverlapDays ?? 10,
                                  defaultValue: 'Insufficient overlap ({{overlap}}/{{min}} days)'
                                })

                          return (
                            <td
                              key={`${rowH.assetId}::${colH.assetId}`}
                              title={tooltipText}
                              className="h-10 rounded-[6px] border px-1.5 py-1 font-mono-num font-medium"
                              style={{
                                backgroundColor: palette.bg,
                                color: palette.fg,
                                borderColor: 'var(--border-hairline)'
                              }}
                            >
                              {isDiag ? '1.00' : r !== null ? r.toFixed(2) : '--'}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Legend + High-Correlation Pairs */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-3" style={{ color: 'var(--ink-muted)' }}>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-[3px] border"
                      style={{
                        backgroundColor: 'var(--status-danger-soft)',
                        borderColor: 'var(--status-danger-border)'
                      }}
                    />
                    {t('correlation.legendHigh', { defaultValue: 'High (>= 0.75)' })}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-[3px] border"
                      style={{
                        backgroundColor: 'var(--status-warn-soft)',
                        borderColor: 'var(--status-warn-border)'
                      }}
                    />
                    {t('correlation.legendModerate', { defaultValue: 'Moderate (0.45–0.74)' })}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-[3px] border"
                      style={{
                        backgroundColor: 'var(--status-ok-soft)',
                        borderColor: 'var(--status-ok-border)'
                      }}
                    />
                    {t('correlation.legendDecorrelated', { defaultValue: 'Negative (<= -0.15)' })}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-[3px] border"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    />
                    {t('correlation.legendMissing', { defaultValue: '-- Insufficient overlap' })}
                  </span>
                </div>

                {(wealthCorrelationMatrix?.highCorrelationPairs.length ?? 0) > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {wealthCorrelationMatrix!.highCorrelationPairs.slice(0, 4).map((pair) => (
                      <Badge key={`${pair.symbolA}:${pair.symbolB}`} tone="warn">
                        {pair.symbolA} / {pair.symbolB} · {pair.correlation.toFixed(2)}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* SECTION 3: Fees & Tax Drag Card */}
      <section data-testid="fees-drag-card" className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <ReceiptText size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('feesDrag.title', { defaultValue: 'Cumulative Fees & Tax Drag' })}
              </h2>
              <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('feesDrag.subtitle', {
                  defaultValue:
                    'Explicit brokerage fees, stamp duty, and withholding taxes aggregated across active ledger entries.'
                })}
              </p>
            </div>
          </div>

          <div role="tablist" className="fv-segmented">
            <button
              type="button"
              role="tab"
              aria-selected={feesTab === 'account'}
              data-active={feesTab === 'account' ? 'true' : 'false'}
              onClick={() => setFeesTab('account')}
              className="fv-segmented-btn"
            >
              {t('feesDrag.byAccount', { defaultValue: 'By Account' })}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={feesTab === 'asset'}
              data-active={feesTab === 'asset' ? 'true' : 'false'}
              onClick={() => setFeesTab('asset')}
              className="fv-segmented-btn"
            >
              {t('feesDrag.byAsset', { defaultValue: 'By Asset' })}
            </button>
          </div>
        </div>

        {/* 4-Column Hairline KPI Strip */}
        <div
          className="grid grid-cols-1 divide-y border-b sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('feesDrag.totalFriction', {
                currency: baseCurrency,
                defaultValue: 'Total Fees & Taxes ({{currency}})'
              })}
            </div>
            <div className="mt-1 font-mono-num text-[18px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <MaskedValue
                value={formatMoney(
                  locale,
                  feesDragSummary?.totalFrictionBaseMinor ?? 0,
                  baseCurrency
                )}
              />
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('feesDrag.brokerageFees', { defaultValue: 'Brokerage & Platform Fees' })}
            </div>
            <div className="mt-1 font-mono-num text-[18px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
              <MaskedValue
                value={formatMoney(locale, feesDragSummary?.totalFeesBaseMinor ?? 0, baseCurrency)}
              />
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('feesDrag.taxesWithheld', { defaultValue: 'Taxes & Stamp Duty' })}
            </div>
            <div className="mt-1 font-mono-num text-[18px] font-semibold" style={{ color: 'var(--status-warn)' }}>
              <MaskedValue
                value={formatMoney(locale, feesDragSummary?.totalTaxesBaseMinor ?? 0, baseCurrency)}
              />
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('feesDrag.dragPctLabel', { defaultValue: 'Drag % of Gross Gain' })}
            </div>
            <div
              className="mt-1 font-mono-num text-[18px] font-semibold"
              style={{
                color:
                  feesDragSummary?.dragPctOfGrossGain !== null &&
                  feesDragSummary?.dragPctOfGrossGain !== undefined &&
                  feesDragSummary.dragPctOfGrossGain >= 10
                    ? 'var(--status-danger)'
                    : 'var(--ink-primary)'
              }}
            >
              {feesDragSummary?.dragPctOfGrossGain !== null &&
              feesDragSummary?.dragPctOfGrossGain !== undefined
                ? `${feesDragSummary.dragPctOfGrossGain.toFixed(2)}%`
                : '--'}
            </div>
            {feesDragSummary?.dragBpsOfPortfolioValue !== null &&
            feesDragSummary?.dragBpsOfPortfolioValue !== undefined ? (
              <div className="mt-0.5 font-mono-num text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('feesDrag.portfolioBpsHint', {
                  bps: feesDragSummary.dragBpsOfPortfolioValue,
                  defaultValue: '{{bps}} bps of portfolio value'
                })}
              </div>
            ) : null}
          </div>
        </div>

        {/* Breakdown Table */}
        {feeBreakdownRows.length === 0 ? (
          <div className="px-5 py-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('feesDrag.emptyBreakdown', {
              defaultValue: 'No explicit brokerage fees or taxes recorded in this scope yet.'
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] border-collapse text-[12px] tabular-nums">
              <thead>
                <tr
                  className="border-b text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="px-5 py-2 text-left font-medium">
                    {feesTab === 'account'
                      ? t('feesDrag.colAccount', { defaultValue: 'Account' })
                      : t('feesDrag.colAsset', { defaultValue: 'Asset' })}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('feesDrag.colEvents', { defaultValue: 'Events' })}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('feesDrag.colFees', { defaultValue: 'Fees' })}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('feesDrag.colTaxes', { defaultValue: 'Taxes' })}
                  </th>
                  <th className="px-5 py-2 text-right font-medium">
                    {t('feesDrag.colTotal', { defaultValue: 'Total Drag' })}
                  </th>
                </tr>
              </thead>
              <tbody>
                {feeBreakdownRows.slice(0, 12).map((row) => (
                  <tr key={row.key} className="fv-table-row">
                    <td className="px-5 py-2.5">
                      <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {feesTab === 'account' ? (
                          <MaskedValue value={ledgerText(row.label)} />
                        ) : (
                          <span>{row.label}</span>
                        )}
                      </div>
                      {row.secondaryLabel ? (
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {feesTab === 'account' ? (
                            <MaskedValue value={ledgerText(row.secondaryLabel)} />
                          ) : (
                            ledgerText(row.secondaryLabel)
                          )}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                      {row.eventCount}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                      <MaskedValue value={formatMoney(locale, row.feesBaseMinor, baseCurrency)} />
                    </td>
                    <td
                      className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap"
                      style={{ color: row.taxesBaseMinor > 0 ? 'var(--status-warn)' : 'var(--ink-muted)' }}
                    >
                      <MaskedValue value={formatMoney(locale, row.taxesBaseMinor, baseCurrency)} />
                    </td>
                    <td
                      className="px-5 py-2.5 text-right font-mono-num font-semibold whitespace-nowrap"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <MaskedValue
                        value={formatMoney(locale, row.totalFrictionBaseMinor, baseCurrency)}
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
  )
}
