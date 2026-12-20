import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Building2,
  Layers,
  RefreshCw,
  Sparkles,
  TrendingDown,
  TrendingUp,
  WifiOff
} from 'lucide-react'
import type {
  MarketStructureBreadthStats,
  SectorBoardRankingItem
} from '@shared/types/domain'
import { getMarketLabels } from '@shared/engine/riskExposure'
import { formatNumber, formatPercent, type AppLocale } from '@shared/i18n/runtime'
import { useLedgerText, useSystemText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { GlobalMarketTrendsBoard } from '../v18/GlobalMarketTrendsBoard'

function formatIsoShort(iso: string | null | undefined): string {
  if (!iso) return '--'
  return iso.replace('T', ' ').slice(0, 16)
}

function formatPctDirect(locale: AppLocale, pct: number | null | undefined, showSign = false): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '--'
  const absFormatted = formatPercent(locale, Math.abs(pct) / 100, 2)
  if (pct < 0) return `-${absFormatted}`
  if (showSign && pct > 0) return `+${absFormatted}`
  return absFormatted
}

function formatBpsPct(locale: AppLocale, bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  return formatPercent(locale, bps / 10_000, 2)
}

function formatCount(locale: AppLocale, value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--'
  return formatNumber(locale, Math.round(value), { maximumFractionDigits: 0 })
}

function formatNetInflow(locale: AppLocale, amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '--'
  const sign = amount > 0 ? '+' : amount < 0 ? '-' : ''
  const abs = Math.abs(amount)
  if (abs >= 1_000_000_000) {
    return `${sign}CNY ${formatNumber(locale, abs, {
      notation: 'compact',
      maximumFractionDigits: 2
    })}`
  }
  return `${sign}CNY ${formatNumber(locale, abs, { maximumFractionDigits: 0 })}`
}

function pnlColor(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) {
    return 'var(--ink-muted)'
  }
  return value > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

function breadthScoreTone(score: number | null): BadgeTone {
  if (score === null || !Number.isFinite(score)) return 'neutral'
  if (score >= 65) return 'ok'
  if (score >= 45) return 'accent'
  return 'warn'
}

interface SectorRankingTableProps {
  testId: string
  title: string
  kind: 'industry' | 'concept'
  items: SectorBoardRankingItem[]
  locale: AppLocale
  onOpenDossier: (symbol: string) => void
}

function SectorRankingTable({
  testId,
  title,
  kind,
  items,
  locale,
  onOpenDossier
}: SectorRankingTableProps) {
  const { t } = useTranslation('intel')
  const ledgerText = useLedgerText()
  const HeaderIcon = kind === 'industry' ? Building2 : Sparkles

  return (
    <section data-testid={testId} className="fv-panel overflow-hidden !p-0">
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex items-center gap-2">
          <HeaderIcon size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h3
            className="m-0 text-[13px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {title}
          </h3>
        </div>
        <Badge tone="neutral">{items.length}</Badge>
      </div>

      {items.length === 0 ? (
        <div className="px-4 py-8 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          --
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
                <th className="px-3 py-2 font-medium">{t('name')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('shortTerm:colChange')}</th>
                <th className="px-3 py-2 text-right font-medium">
                  {t('entryDialogs:dossier.capitalFlowMain')}
                </th>
                <th className="px-3 py-2 font-medium">{t('symbol')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('sectorUserExposure')}</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {items.map((item) => {
                const hasPersonalOverlay = item.userExposureBps > 0 || item.userLookThroughOverlap
                return (
                  <tr
                    key={`${item.kind}:${item.code}`}
                    data-testid={`sector-row-${item.kind}-${item.code}`}
                    className="transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <td className="px-3 py-2.5">
                      <div
                        className="font-medium leading-snug"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {ledgerText(item.name)}
                      </div>
                      <div
                        className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <span>{item.code}</span>
                        {item.risingCount !== null || item.fallingCount !== null ? (
                          <span className="inline-flex items-center gap-1">
                            <span
                              className="inline-flex items-center gap-0.5"
                              style={{ color: 'var(--pnl-up)' }}
                            >
                              <TrendingUp size={10} strokeWidth={2} />
                              {formatCount(locale, item.risingCount)}
                            </span>
                            <span>/</span>
                            <span
                              className="inline-flex items-center gap-0.5"
                              style={{ color: 'var(--pnl-down)' }}
                            >
                              <TrendingDown size={10} strokeWidth={2} />
                              {formatCount(locale, item.fallingCount)}
                            </span>
                          </span>
                        ) : null}
                      </div>
                    </td>

                    <td
                      className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap"
                      style={{ color: pnlColor(item.changePct) }}
                    >
                      {formatPctDirect(locale, item.changePct, true)}
                    </td>

                    <td
                      className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap"
                      style={{ color: pnlColor(item.mainNetInflow) }}
                    >
                      {item.mainNetInflow !== null ? (
                        <MaskedValue value={formatNetInflow(locale, item.mainNetInflow)} />
                      ) : (
                        '--'
                      )}
                    </td>

                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {item.leadingStockSymbol ? (
                        <button
                          type="button"
                          onClick={() => onOpenDossier(item.leadingStockSymbol!)}
                          className="inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-left text-[11px] transition-colors hover:bg-[var(--bg-subtle)]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--ink-primary)'
                          }}
                        >
                          <span className="font-medium">
                            {item.leadingStockName ? ledgerText(item.leadingStockName) : item.leadingStockSymbol}
                          </span>
                          <span
                            className="font-mono text-[10.5px] tabular-nums"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {item.leadingStockSymbol}
                          </span>
                          <ArrowUpRight size={11} strokeWidth={1.85} style={{ color: 'var(--ink-muted)' }} />
                        </button>
                      ) : item.leadingStockName ? (
                        <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                          {ledgerText(item.leadingStockName)}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--ink-muted)' }}>--</span>
                      )}
                    </td>

                    <td
                      className="px-3 py-2.5 text-right whitespace-nowrap"
                      data-testid={`sector-exposure-cell-${item.code}`}
                    >
                      {hasPersonalOverlay ? (
                        <div className="flex flex-col items-end gap-1">
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            <span data-testid={`sector-exposure-badge-${item.code}`}>
                              <Badge tone="accent">
                                <span>{t('sectorUserExposure')}</span>
                                <span className="font-mono font-semibold tabular-nums">
                                  <MaskedValue value={formatBpsPct(locale, item.userExposureBps)} />
                                </span>
                              </Badge>
                            </span>
                            {item.userLookThroughOverlap ? (
                              <span data-testid={`sector-lookthrough-badge-${item.code}`}>
                                <Badge tone="warn">
                                  <Layers size={10.5} strokeWidth={1.9} />
                                  <span>{t('sectorLookThroughTag')}</span>
                                </Badge>
                              </span>
                            ) : null}
                          </div>
                          {item.userDirectSymbols.length > 0 ? (
                            <div
                              className="font-mono text-[10.5px] tabular-nums"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              <MaskedValue value={item.userDirectSymbols.join(' · ')} />
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <span className="font-mono text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                          --
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export function MarketBreadthPanel() {
  const { t } = useTranslation('intel')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const systemText = useSystemText()
  const marketLabels = useMemo(() => getMarketLabels(locale), [locale])

  const marketBreadthSectors = useAppStore((s) => s.marketBreadthSectors)
  const loadingBreadthSectors = useAppStore((s) => s.loadingBreadthSectors)
  const loadMarketBreadthSectors = useAppStore((s) => s.loadMarketBreadthSectors)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const pushToast = useAppStore((s) => s.pushToast)

  useEffect(() => {
    void loadMarketBreadthSectors()
  }, [loadMarketBreadthSectors])

  const handleRefresh = async () => {
    const res = await loadMarketBreadthSectors({ forceRefresh: true })
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('settings:doctor.statusError'),
        description: ipcErrorText(res.error, locale)
      })
    }
  }

  const handleOpenLeadingDossier = (symbol: string) => {
    void openInstrumentDossier({ symbol, market: 'CN_A' })
  }

  const renderBreadthCard = (stat: MarketStructureBreadthStats) => {
    return (
      <article
        key={stat.market}
        data-testid={`market-breadth-card-${stat.market}`}
        data-market={stat.market}
        className="fv-panel overflow-hidden !p-0"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <span
              className="text-[13px] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--ink-primary)' }}
            >
              {marketLabels[stat.market]}
            </span>
            <Badge tone="neutral">{stat.market}</Badge>
          </div>
          <span data-testid={`breadth-score-${stat.market}`}>
            <Badge tone={breadthScoreTone(stat.breadthScore)}>
              <span className="font-mono font-semibold tabular-nums">
                {stat.breadthScore !== null && Number.isFinite(stat.breadthScore)
                  ? `${Math.round(stat.breadthScore)}/100`
                  : '--'}
              </span>
            </Badge>
          </span>
        </div>

        <div
          className="grid grid-cols-2 divide-y sm:grid-cols-4 sm:divide-x sm:divide-y-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="px-3.5 py-2.5">
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('breadthAboveMa20')}
            </div>
            <div
              className="mt-1 font-mono text-[14px] font-semibold tabular-nums"
              style={{
                color:
                  stat.aboveMa20Pct === null
                    ? 'var(--ink-muted)'
                    : stat.aboveMa20Pct >= 50
                      ? 'var(--status-ok)'
                      : 'var(--status-warn)'
              }}
            >
              {formatPctDirect(locale, stat.aboveMa20Pct)}
            </div>
          </div>

          <div className="px-3.5 py-2.5">
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('breadthAboveMa60')}
            </div>
            <div
              className="mt-1 font-mono text-[14px] font-semibold tabular-nums"
              style={{
                color:
                  stat.aboveMa60Pct === null
                    ? 'var(--ink-muted)'
                    : stat.aboveMa60Pct >= 50
                      ? 'var(--status-ok)'
                      : 'var(--ink-primary)'
              }}
            >
              {formatPctDirect(locale, stat.aboveMa60Pct)}
            </div>
          </div>

          <div className="px-3.5 py-2.5">
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('breadthNewHighLow')}
            </div>
            <div className="mt-1 flex items-baseline gap-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap">
              <span style={{ color: 'var(--pnl-up)' }}>{formatCount(locale, stat.newHigh60dCount)}</span>
              <span style={{ color: 'var(--ink-muted)' }}>/</span>
              <span style={{ color: 'var(--pnl-down)' }}>{formatCount(locale, stat.newLow60dCount)}</span>
            </div>
          </div>

          <div className="px-3.5 py-2.5">
            <div
              className="flex items-center gap-1 text-[11px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <TrendingUp size={11} strokeWidth={1.85} style={{ color: 'var(--pnl-up)' }} />
              <span>/</span>
              <TrendingDown size={11} strokeWidth={1.85} style={{ color: 'var(--pnl-down)' }} />
            </div>
            <div className="mt-1 flex items-baseline gap-1 font-mono text-[13.5px] font-semibold tabular-nums whitespace-nowrap">
              <span style={{ color: 'var(--pnl-up)' }}>{formatCount(locale, stat.risingCount)}</span>
              <span style={{ color: 'var(--ink-muted)' }}>/</span>
              <span style={{ color: 'var(--pnl-down)' }}>{formatCount(locale, stat.fallingCount)}</span>
              {stat.flatCount !== null ? (
                <span className="text-[11px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                  · {formatCount(locale, stat.flatCount)}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {stat.regimeNote ? (
          <div
            className="border-t px-4 py-2 text-[11.5px] leading-relaxed"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--ink-secondary)'
            }}
          >
            {systemText(stat.regimeNote)}
          </div>
        ) : null}
      </article>
    )
  }

  return (
    <div className="flex flex-col gap-4" data-testid="market-breadth-panel">
      {/* Global Market Indices Trends Dashboard */}
      <GlobalMarketTrendsBoard />

      {/* Header Bar */}
      <section className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <BarChart3 size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h2
              className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('breadthTitle')}
            </h2>
            {marketBreadthSectors?.fetchedAt ? (
              <Badge tone="neutral">
                <span className="font-mono tabular-nums">
                  {t('asOf', { date: formatIsoShort(marketBreadthSectors.fetchedAt) })}
                </span>
              </Badge>
            ) : null}
            {marketBreadthSectors?.offlineFallback ? (
              <Badge tone="warn">
                <WifiOff size={11} strokeWidth={1.85} />
                <span>{t('overview:attr.degraded')}</span>
              </Badge>
            ) : null}
          </div>
        </div>

        <button
          type="button"
          data-testid="market-breadth-refresh-btn"
          disabled={loadingBreadthSectors}
          onClick={() => void handleRefresh()}
          className="fv-btn shrink-0"
        >
          <RefreshCw
            size={13}
            strokeWidth={1.85}
            className={loadingBreadthSectors ? 'fv-spin' : ''}
          />
          <span>{loadingBreadthSectors ? t('refreshing') : t('breadthRefresh')}</span>
        </button>
      </section>

      {!marketBreadthSectors ? (
        <div
          data-testid="market-breadth-empty"
          className="rounded-[8px] border border-dashed px-6 py-10 text-center text-[12.5px]"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
        >
          {loadingBreadthSectors ? t('refreshing') : t('quantNoDataHint')}
        </div>
      ) : (
        <>
          {/* Data Quality Warnings (masked under Privacy Blur if any sensitive detail appears) */}
          {marketBreadthSectors.dataQuality.warnings.length > 0 ? (
            <div
              data-testid="market-breadth-warnings"
              className="flex items-start gap-2 rounded-[6px] border px-3.5 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <AlertTriangle
                size={14}
                strokeWidth={1.85}
                className="mt-0.5 shrink-0"
                style={{ color: 'var(--status-warn)' }}
              />
              <ul className="m-0 list-disc space-y-0.5 pl-4">
                {marketBreadthSectors.dataQuality.warnings.map((warn, idx) => (
                  <li key={idx}>
                    <MaskedValue value={warn} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Market Structure Breadth Strip (CN_A & US) */}
          <div
            data-testid="market-breadth-stats"
            className="grid grid-cols-1 gap-3 md:grid-cols-2"
          >
            {marketBreadthSectors.breadth.map(renderBreadthCard)}
          </div>

          {/* Industry & Concept Sector Rankings (Side-by-Side Hairline Tables) */}
          <div
            data-testid="sector-rankings-grid"
            className="grid grid-cols-1 gap-4 xl:grid-cols-2"
          >
            <SectorRankingTable
              testId="sector-table-industry"
              title={t('sectorsIndustryTitle')}
              kind="industry"
              items={marketBreadthSectors.sectors}
              locale={locale}
              onOpenDossier={handleOpenLeadingDossier}
            />
            <SectorRankingTable
              testId="sector-table-concept"
              title={t('sectorsConceptTitle')}
              kind="concept"
              items={marketBreadthSectors.concepts}
              locale={locale}
              onOpenDossier={handleOpenLeadingDossier}
            />
          </div>
        </>
      )}
    </div>
  )
}
