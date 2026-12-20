import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, useLedgerText, useSystemText } from '@renderer/i18n'
import { formatDate, normalizeLocale } from '@shared/i18n/runtime'
import { useRiskText } from './useRiskText'
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  BarChart3,
  CalendarRange,
  CheckCircle2,
  Flame,
  GitBranch,
  Info,
  ShieldCheck
} from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import type {
  CurrencyCode,
  DisplayCurrencyCode,
  HoldingContributionKind,
  SankeyLink,
  SankeyNode,
  XrayCategory,
  XraySeverity
} from '@shared/types/domain'
import { convertMinorCurrency } from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue, maskAmountText } from '../common/MaskedValue'
import { FireSimulatorPanel } from './FireSimulatorPanel'
import { StressAndCorrelationPanel } from './StressAndCorrelationPanel'

type AnalyticsTabId =
  | 'heatmap_underwater'
  | 'risk_contrib'
  | 'sankey'
  | 'xray_fees'
  | 'fire_sim'
  | 'stress_corr'

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const

const SANKEY_FALLBACK_COLORS = [
  'var(--chart-series-1)',
  'var(--chart-series-2)',
  'var(--chart-series-3)',
  'var(--chart-series-4)',
  'var(--accent)',
  'var(--pnl-down)',
  'var(--ink-secondary)',
  'var(--chart-benchmark)'
]

export interface AnalyticsPanelsSectionProps {
  baseCurrency: CurrencyCode
  requestedDisplayCurrency: DisplayCurrencyCode
  displayFxMicros: number
  displayFxMissing: boolean
  shownCurrency: CurrencyCode
}

function formatConverted(
  baseMinor: number,
  baseCurrency: CurrencyCode,
  requestedDisplayCurrency: DisplayCurrencyCode,
  displayFxMicros: number,
  options?: { showSign?: boolean; displayFxMissing?: boolean }
): string {
  if (options?.displayFxMissing || baseCurrency === requestedDisplayCurrency) {
    return formatMoney(baseMinor, baseCurrency, { showSymbol: true, showSign: options?.showSign })
  }
  const converted = convertMinorCurrency(
    baseMinor,
    baseCurrency,
    requestedDisplayCurrency,
    displayFxMicros
  )
  return formatMoney(converted, requestedDisplayCurrency, {
    showSymbol: true,
    showSign: options?.showSign
  })
}

function formatSignedPct(ratio: number | null, decimals = 2): string {
  if (ratio === null || !Number.isFinite(ratio)) return '--'
  const pct = ratio * 100
  const prefix = pct > 0 ? '+' : ''
  return `${prefix}${pct.toFixed(decimals)}%`
}

function formatBpsText(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps)) return '--'
  const prefix = bps > 0 ? '+' : ''
  const pct = bps / 100
  return `${prefix}${bps} bps (${prefix}${pct.toFixed(2)}%)`
}

function heatmapCellStyle(returnRatio: number | null, status: 'complete' | 'partial_current_month' | 'missing') {
  if (status === 'missing' || returnRatio === null) {
    return {
      backgroundColor: 'var(--bg-subtle)',
      color: 'var(--ink-muted)'
    }
  }
  const intensity = Math.min(28, Math.max(8, Math.round(Math.abs(returnRatio) * 260)))
  if (returnRatio > 0) {
    return {
      backgroundColor: `color-mix(in srgb, var(--pnl-up) ${intensity}%, var(--bg-surface))`,
      color: 'color-mix(in srgb, var(--pnl-up) 65%, var(--ink-primary))'
    }
  }
  if (returnRatio < 0) {
    return {
      backgroundColor: `color-mix(in srgb, var(--pnl-down) ${intensity}%, var(--bg-surface))`,
      color: 'color-mix(in srgb, var(--pnl-down) 65%, var(--ink-primary))'
    }
  }
  return {
    backgroundColor: 'var(--bg-surface)',
    color: 'var(--ink-muted)'
  }
}

interface SankeyLayoutNode extends SankeyNode {
  x: number
  y: number
  height: number
  fillColor: string
}

interface SankeyLayoutLink extends SankeyLink {
  key: string
  path: string
  strokeColor: string
  sourceLabel: string
  targetLabel: string
}

function computeSankeyLayout(
  nodes: SankeyNode[],
  links: SankeyLink[],
  totalAssetsBaseMinor: number
): {
  width: number
  height: number
  leftNodes: SankeyLayoutNode[]
  rightNodes: SankeyLayoutNode[]
  layoutLinks: SankeyLayoutLink[]
} {
  const width = 880
  const padY = 16
  const nodeWidth = 12
  const leftX = 186
  const rightX = width - 198
  const gapY = 20
  const minNodeH = 18

  const leftRaw = nodes.filter((n) => n.column === 0 && n.valueBaseMinor > 0)
  const rightRaw = nodes.filter((n) => n.column === 1 && n.valueBaseMinor > 0)

  const maxCount = Math.max(leftRaw.length, rightRaw.length, 1)
  const usableHeight = Math.max(210, maxCount * 44)
  const totalSvgHeight = usableHeight + padY * 2

  const placeColumn = (colNodes: SankeyNode[], x: number): SankeyLayoutNode[] => {
    if (colNodes.length === 0) return []
    const totalVal = colNodes.reduce((s, n) => s + n.valueBaseMinor, 0) || totalAssetsBaseMinor || 1
    const availableForBars = Math.max(
      colNodes.length * minNodeH,
      usableHeight - gapY * Math.max(0, colNodes.length - 1)
    )
    const rawHeights = colNodes.map((n) => Math.max(minNodeH, (n.valueBaseMinor / totalVal) * availableForBars))
    const sumHeights = rawHeights.reduce((a, b) => a + b, 0)
    const scale = sumHeights > availableForBars ? availableForBars / sumHeights : 1

    let cursorY = padY
    return colNodes.map((n, idx) => {
      const h = Math.max(10, rawHeights[idx] * scale)
      const placed: SankeyLayoutNode = {
        ...n,
        x,
        y: cursorY,
        height: h,
        fillColor: n.color ?? SANKEY_FALLBACK_COLORS[idx % SANKEY_FALLBACK_COLORS.length]
      }
      cursorY += h + gapY
      return placed
    })
  }

  const leftNodes = placeColumn(leftRaw, leftX)
  const rightNodes = placeColumn(rightRaw, rightX)

  const leftMap = new Map(leftNodes.map((n) => [n.id, n]))
  const rightMap = new Map(rightNodes.map((n) => [n.id, n]))
  const leftOffsets = new Map<string, number>()
  const rightOffsets = new Map<string, number>()

  const orderedLinks = [...links]
    .filter((l) => l.valueBaseMinor > 0 && leftMap.has(l.sourceId) && rightMap.has(l.targetId))
    .sort((a, b) => b.valueBaseMinor - a.valueBaseMinor)

  const midX = (leftX + nodeWidth + rightX) / 2
  const layoutLinks: SankeyLayoutLink[] = []

  for (const link of orderedLinks) {
    const src = leftMap.get(link.sourceId)!
    const tgt = rightMap.get(link.targetId)!
    const srcUsed = leftOffsets.get(src.id) ?? 0
    const tgtUsed = rightOffsets.get(tgt.id) ?? 0

    const srcH = Math.max(1.5, (link.valueBaseMinor / Math.max(1, src.valueBaseMinor)) * src.height)
    const tgtH = Math.max(1.5, (link.valueBaseMinor / Math.max(1, tgt.valueBaseMinor)) * tgt.height)

    const y0Top = src.y + srcUsed
    const y0Bot = Math.min(src.y + src.height, y0Top + srcH)
    const y1Top = tgt.y + tgtUsed
    const y1Bot = Math.min(tgt.y + tgt.height, y1Top + tgtH)

    leftOffsets.set(src.id, srcUsed + srcH)
    rightOffsets.set(tgt.id, tgtUsed + tgtH)

    const x0 = src.x + nodeWidth
    const x1 = tgt.x
    const path = [
      `M ${x0} ${y0Top.toFixed(2)}`,
      `C ${midX} ${y0Top.toFixed(2)}, ${midX} ${y1Top.toFixed(2)}, ${x1} ${y1Top.toFixed(2)}`,
      `L ${x1} ${y1Bot.toFixed(2)}`,
      `C ${midX} ${y1Bot.toFixed(2)}, ${midX} ${y0Bot.toFixed(2)}, ${x0} ${y0Bot.toFixed(2)}`,
      'Z'
    ].join(' ')

    layoutLinks.push({
      ...link,
      key: `${link.sourceId}->${link.targetId}`,
      path,
      strokeColor: tgt.fillColor,
      sourceLabel: src.label,
      targetLabel: tgt.label
    })
  }

  return { width, height: totalSvgHeight, leftNodes, rightNodes, layoutLinks }
}

export function AnalyticsPanelsSection({
  baseCurrency,
  requestedDisplayCurrency,
  displayFxMicros,
  displayFxMissing,
  shownCurrency
}: AnalyticsPanelsSectionProps) {
  const { t, i18n } = useTranslation('overview')
  const locale = normalizeLocale(i18n.language)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const CONTRIBUTION_KIND_LABELS: Record<HoldingContributionKind, string> = {
    asset: t('analytics.holding'),
    cash_fx: t('analytics.cash'),
    standalone_fee: t('analytics.standalone'),
    rounding_residual: t('analytics.rounding')
  }

  const XRAY_CATEGORY_LABELS: Record<XrayCategory, string> = {
    single_holding: t('analytics.single'),
    currency: t('analytics.currency'),
    market: t('analytics.market'),
    institution: t('analytics.custodian'),
    stale_valuation: t('analytics.age'),
    cash_buffer: t('analytics.cashBuffer')
  }

  const XRAY_SEVERITY_META: Record<XraySeverity, { label: string; tone: BadgeTone }> = {
    ok: { label: t('analytics.ok'), tone: 'ok' },
    warn: { label: t('analytics.warn'), tone: 'warn' },
    danger: { label: t('analytics.danger'), tone: 'danger' }
  }

  const riskText = useRiskText()
  const heatmapAndRisk = useAppStore((s) => s.heatmapAndRisk)
  const holdingContributions = useAppStore((s) => s.holdingContributions)
  const sankeyAndXray = useAppStore((s) => s.sankeyAndXray)
  const loadingAnalytics = useAppStore((s) => s.loadingAnalytics)
  const uiExperienceMode = useAppStore((s) => s.uiExperienceMode)
  const isSimpleMode = uiExperienceMode !== 'pro'
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const openAssetReviewDrawer = useAppStore((s) => s.openAssetReviewDrawer)

  const [activeTab, setActiveTab] = useState<AnalyticsTabId>('heatmap_underwater')
  const [hoveredSankeyKey, setHoveredSankeyKey] = useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)

  const heatmapCellLookup = useMemo(() => {
    const map = new Map<string, NonNullable<typeof heatmapAndRisk>['heatmap']['cells'][number]>()
    for (const cell of heatmapAndRisk?.heatmap.cells ?? []) {
      map.set(`${cell.year}-${cell.month}`, cell)
    }
    return map
  }, [heatmapAndRisk?.heatmap.cells])

  const orderedYears = useMemo(
    () => [...(heatmapAndRisk?.heatmap.years ?? [])].sort((a, b) => b - a),
    [heatmapAndRisk?.heatmap.years]
  )

  const underwaterChartData = useMemo(
    () =>
      (heatmapAndRisk?.underwater.points ?? []).map((pt) => ({
        date: pt.date,
        shortDate: formatDate(locale, pt.date, { month: 'short', day: 'numeric' }),
        drawdownPct: Number((pt.drawdownRatio * 100).toFixed(2)),
        peakDate: pt.peakDate,
        peakNav: pt.peakNav,
        daysUnderWater: pt.daysUnderWater
      })),
    [heatmapAndRisk?.underwater.points, locale]
  )

  const maxContribAbsBps = useMemo(() => {
    const items = holdingContributions?.items ?? []
    return Math.max(1, ...items.map((it) => Math.abs(it.contributionBps)))
  }, [holdingContributions?.items])

  const sankeyLayout = useMemo(() => {
    const sk = sankeyAndXray?.sankey
    if (!sk || sk.nodes.length === 0) return null
    return computeSankeyLayout(sk.nodes.map((node) => ({ ...node, label: ledgerText(node.label) })), sk.links, sk.totalAssetsBaseMinor)
  }, [sankeyAndXray?.sankey, ledgerText])

  const activeSankeyLink = useMemo(() => {
    if (!hoveredSankeyKey || !sankeyLayout) return null
    return sankeyLayout.layoutLinks.find((l) => l.key === hoveredSankeyKey) ?? null
  }, [hoveredSankeyKey, sankeyLayout])

  const tabs: Array<{ id: AnalyticsTabId; label: string; icon: typeof CalendarRange }> = [
    { id: 'heatmap_underwater', label: t('analytics.returnsTab'), icon: CalendarRange },
    { id: 'risk_contrib', label: t('analytics.riskTab'), icon: BarChart3 },
    { id: 'sankey', label: t('analytics.flowsTab'), icon: GitBranch },
    { id: 'xray_fees', label: t('analytics.xrayTab'), icon: ShieldCheck },
    { id: 'fire_sim', label: t('analytics.fireTab'), icon: Flame },
    { id: 'stress_corr', label: t('analytics.stressTab'), icon: Activity }
  ]

  return (
    <section className="fv-panel overflow-hidden">
      {/* Calm Segmented Analytics Workbench Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2.5 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div>
          <h2 className="m-0 text-[13.5px] font-semibold">{t('analytics.title')}</h2>
          <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {isSimpleMode
              ? t('analytics.simpleIntro', {
                  defaultValue:
                    'Metrics use your local ledger and daily snapshots. Calculations require enough observations.'
                })
              : t('analytics.intro')}
          </p>
        </div>

        <div
          className="fv-segmented flex-wrap"
          role="tablist"
          aria-label={t('analytics.tabs')}
        >
          {tabs.map((tab) => {
            const Icon = tab.icon
            const selected = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className="fv-segmented-btn"
              >
                <Icon
                  size={13}
                  strokeWidth={selected ? 2 : 1.75}
                  style={{ color: selected ? 'var(--accent)' : 'var(--ink-muted)' }}
                />
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Panel Body */}
      <div className="p-4">
        {/* TAB 1: Monthly Heatmap & Underwater Drawdown */}
        {activeTab === 'heatmap_underwater' ? (
          <div className="flex flex-col gap-5">
            {/* Monthly Return Heatmap Table */}
            <div>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="text-[12.5px] font-semibold">{t('analytics.heatmap')}</div>
                <div
                  className="flex flex-wrap items-center gap-3 text-[11px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-[2px]"
                      style={{ backgroundColor: 'var(--pnl-up)' }}
                    />
                    {t('analytics.positive')}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-[2px]"
                      style={{ backgroundColor: 'var(--pnl-down)' }}
                    />
                    {t('analytics.negative')}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-[2px] border border-dashed"
                      style={{ borderColor: 'var(--status-warn)' }}
                    />
                    {t('analytics.partialKey')}
                  </span>
                  <span>{t('analytics.missingKey')}</span>
                </div>
              </div>

              {orderedYears.length === 0 ? (
                <div
                  className="rounded-[6px] border border-dashed px-4 py-6 text-center text-[12px]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                >
                  {loadingAnalytics
                    ? t('analytics.loading')
                    : t('analytics.empty')}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-center text-[11.5px] tabular-nums">
                    <thead>
                      <tr
                        className="border-b text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <th className="px-2.5 py-2 text-left">{t('analytics.year')}</th>
                        {MONTHS.map((m) => (
                          <th key={m} className="px-1.5 py-2">
                            {formatDate(locale, new Date(2000, m - 1, 1), { month: 'short' })}
                          </th>
                        ))}
                        <th className="px-2.5 py-2 text-right">{t('analytics.annual')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orderedYears.map((year) => {
                        const yTotal = heatmapAndRisk?.heatmap.yearlyTotals[year]
                        return (
                          <tr key={year} className="fv-table-row">
                            <td
                              className="px-2.5 py-2 text-left font-semibold whitespace-nowrap"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {year}
                            </td>
                            {MONTHS.map((month) => {
                              const cell = heatmapCellLookup.get(`${year}-${month}`)
                              const status = cell?.status ?? 'missing'
                              const ratio = cell?.returnRatio ?? null
                              const cellStyle = heatmapCellStyle(ratio, status)
                              const isPartial = status === 'partial_current_month'
                              const tooltip =
                                status === 'missing'
                                  ? t('analytics.noSnapshot', { year, month: String(month).padStart(2, '0') })
                                  : isPartial
                                    ? t('analytics.partialMonth', { year, month: String(month).padStart(2, '0'), total: cell?.snapshotCount ?? 0 })
                                    : t('analytics.fullMonth', { year, month: String(month).padStart(2, '0'), total: cell?.snapshotCount ?? 0 })
                              return (
                                <td key={month} className="p-1">
                                  <div
                                    title={tooltip}
                                    className={`flex flex-col items-center justify-center rounded-[4px] px-1 py-1.5 font-medium whitespace-nowrap ${
                                      isPartial ? 'border border-dashed' : 'border border-transparent'
                                    }`}
                                    style={{
                                      ...cellStyle,
                                      ...(isPartial ? { borderColor: 'var(--status-warn-border)' } : {})
                                    }}
                                  >
                                    <span>{formatSignedPct(ratio, 2)}</span>
                                    {isPartial ? (
                                      <span
                                        className="mt-0.5 text-[9.5px] leading-none"
                                        style={{ color: 'var(--ink-primary)' }}
                                      >
                                        {t('analytics.partial')}
                                      </span>
                                    ) : null}
                                  </div>
                                </td>
                              )
                            })}
                            <td className="px-2.5 py-1.5 text-right whitespace-nowrap">
                              <div
                                className="font-semibold"
                                style={{
                                  color:
                                    yTotal && yTotal.returnRatio !== null
                                      ? yTotal.returnRatio > 0
                                        ? 'var(--pnl-up)'
                                        : yTotal.returnRatio < 0
                                          ? 'var(--pnl-down)'
                                          : 'var(--ink-muted)'
                                      : 'var(--ink-muted)'
                                }}
                              >
                                {formatSignedPct(yTotal?.returnRatio ?? null, 2)}
                              </div>
                              {yTotal && !yTotal.isCompleteYear ? (
                                <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                                  {t('analytics.completeMonths', { total: yTotal.completeMonths })}
                                </div>
                              ) : null}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Underwater Drawdown KPI Strip + Area Chart */}
            <div className="border-t pt-4" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="text-[12.5px] font-semibold">{t('analytics.drawdowns')}</div>
                <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {isSimpleMode
                    ? t('analytics.simpleDrawdownsNote', {
                        defaultValue:
                          'Drawdowns are calculated separately for each continuous span of return history.'
                      })
                    : t('analytics.drawdownsNote')}
                </span>
              </div>

              <div
                className="mb-3 grid grid-cols-2 divide-y rounded-[6px] border sm:grid-cols-4 sm:divide-x sm:divide-y-0"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-canvas)' }}
              >
                <div className="px-3.5 py-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.maxDrawdown')}
                  </div>
                  <div
                    className="mt-1 text-[16px] font-semibold tabular-nums"
                    style={{
                      color:
                        (heatmapAndRisk?.underwater.maxDrawdownRatio ?? 0) < 0
                          ? 'var(--pnl-down)'
                          : 'var(--ink-primary)'
                    }}
                  >
                    {heatmapAndRisk?.underwater.maxDrawdownRatio !== null &&
                    heatmapAndRisk?.underwater.maxDrawdownRatio !== undefined
                      ? `${(heatmapAndRisk.underwater.maxDrawdownRatio * 100).toFixed(2)}%`
                      : '--'}
                  </div>
                </div>

                <div className="px-3.5 py-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.peakTrough')}
                  </div>
                  <div className="mt-1 text-[12.5px] font-medium tabular-nums">
                    {heatmapAndRisk?.underwater.maxDrawdownPeakDate &&
                    heatmapAndRisk?.underwater.maxDrawdownTroughDate
                      ? `${formatDate(locale, heatmapAndRisk.underwater.maxDrawdownPeakDate)} → ${formatDate(locale, heatmapAndRisk.underwater.maxDrawdownTroughDate)}`
                      : '--'}
                  </div>
                </div>

                <div className="px-3.5 py-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.longestRecovery')}
                  </div>
                  <div className="mt-1 text-[16px] font-semibold tabular-nums">
                    {heatmapAndRisk?.underwater.maxRecoveryDays !== null &&
                    heatmapAndRisk?.underwater.maxRecoveryDays !== undefined
                      ? t('analytics.recoveryDays', { days: heatmapAndRisk.underwater.maxRecoveryDays })
                      : '--'}
                  </div>
                </div>

                <div className="px-3.5 py-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.status')}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    {heatmapAndRisk?.underwater.points.length ? (
                      heatmapAndRisk.underwater.isRecovered ? (
                        <Badge tone="ok">{t('analytics.high')}</Badge>
                      ) : (
                        <>
                          <Badge tone="warn">
                            {t('analytics.underwater', { days: heatmapAndRisk.underwater.currentDaysUnderWater })}
                          </Badge>
                          <span
                            className="text-[12px] font-medium tabular-nums"
                            style={{ color: 'var(--pnl-down)' }}
                          >
                            {formatSignedPct(heatmapAndRisk.underwater.currentDrawdownRatio, 2)}
                          </span>
                        </>
                      )
                    ) : (
                      <span className="text-[13px]" style={{ color: 'var(--ink-muted)' }}>
                        --
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="h-[190px] w-full">
                {underwaterChartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={underwaterChartData}
                      margin={{ top: 6, right: 12, left: 4, bottom: 2 }}
                    >
                      <defs>
                        <linearGradient id="fvUnderwaterFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="var(--pnl-down)" stopOpacity={0.05} />
                          <stop offset="100%" stopColor="var(--pnl-down)" stopOpacity={0.26} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        stroke="var(--border-hairline)"
                        strokeDasharray="3 3"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="shortDate"
                        minTickGap={36}
                        interval="preserveStartEnd"
                        tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                        axisLine={{ stroke: 'var(--border-hairline)' }}
                        tickLine={false}
                      />
                      <YAxis
                        width={56}
                        domain={['auto', 0]}
                        tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={(val: number) => `${val.toFixed(1)}%`}
                      />
                      <ReferenceLine y={0} stroke="var(--border-strong)" strokeWidth={1} />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload || payload.length === 0) return null
                          const row = payload[0]?.payload as (typeof underwaterChartData)[number] | undefined
                          if (!row) return null
                          return (
                            <div
                              className="rounded-[6px] border px-3 py-2 text-[12px] tabular-nums"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-strong)',
                                boxShadow: 'var(--shadow-popover)'
                              }}
                            >
                              <div className="font-semibold">{formatDate(locale, row.date)}</div>
                              <div className="mt-1 flex flex-col gap-0.5">
                                <div>
                                  <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.currentDrawdown')}</span>
                                  <span style={{ color: row.drawdownPct < 0 ? 'var(--pnl-down)' : 'var(--ink-primary)' }}>
                                    {row.drawdownPct.toFixed(2)}%
                                  </span>
                                </div>
                                <div>
                                  <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.prevHigh')}</span>
                                  <span>{formatDate(locale, row.peakDate)}</span>
                                </div>
                                <div>
                                  <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.duration')}</span>
                                  <span>{t('analytics.days', { days: row.daysUnderWater })}</span>
                                </div>
                              </div>
                            </div>
                          )
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="drawdownPct"
                        stroke="var(--pnl-down)"
                        strokeWidth={1.75}
                        fill="url(#fvUnderwaterFill)"
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <div
                    className="flex h-full items-center justify-center rounded-[6px] border border-dashed text-[12px]"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                  >
                    {t('analytics.noDrawdowns')}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {/* TAB 2: Risk Metrics & Holding Contributions */}
        {activeTab === 'risk_contrib' ? (
          <div className="flex flex-col gap-5">
            {/* Risk Eligibility & 5-Column Risk Strip */}
            <div>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[12.5px] font-semibold">{t('analytics.monthlyRisk')}</span>
                  <Badge tone={heatmapAndRisk?.risk.riskMetricsEligible ? 'ok' : 'neutral'}>
                    {t('analytics.months', { total: heatmapAndRisk?.risk.completeMonthCount ?? 0 })}
                  </Badge>
                </div>
                <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('analytics.riskFree', { rate: ((heatmapAndRisk?.risk.riskFreeRateAnnualBps ?? 200) / 100).toFixed(2) })}
                </span>
              </div>

              {heatmapAndRisk?.risk.eligibilityNote ? (
                <div
                  className="mb-3 flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  <Info size={13.5} strokeWidth={1.75} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
                  <span>{systemText(heatmapAndRisk.risk.eligibilityNote)}</span>
                </div>
              ) : null}

              <div
                className="grid grid-cols-1 divide-y rounded-[6px] border sm:grid-cols-2 lg:grid-cols-5 lg:divide-x lg:divide-y-0"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-canvas)' }}
              >
                {[
                  {
                    key: 'monthlyWinRate',
                    label: t('analytics.winRate'),
                    gate: 12,
                    eligible: Boolean(heatmapAndRisk?.risk.monthlyWinRateEligible),
                    value:
                      heatmapAndRisk?.risk.monthlyWinRate !== null &&
                      heatmapAndRisk?.risk.monthlyWinRate !== undefined
                        ? `${(heatmapAndRisk.risk.monthlyWinRate * 100).toFixed(1)}%`
                        : null,
                    reason: heatmapAndRisk?.risk.nonComputableReasons?.monthlyWinRate
                  },
                  {
                    key: 'annualizedVolatility',
                    label: t('analytics.volatility'),
                    gate: 24,
                    eligible: Boolean(heatmapAndRisk?.risk.riskMetricsEligible),
                    value:
                      heatmapAndRisk?.risk.annualizedVolatility !== null &&
                      heatmapAndRisk?.risk.annualizedVolatility !== undefined
                        ? `${(heatmapAndRisk.risk.annualizedVolatility * 100).toFixed(2)}%`
                        : null,
                    reason: heatmapAndRisk?.risk.nonComputableReasons?.annualizedVolatility
                  },
                  {
                    key: 'sharpeRatio',
                    label: t('analytics.sharpe'),
                    gate: 24,
                    eligible: Boolean(heatmapAndRisk?.risk.riskMetricsEligible),
                    value:
                      heatmapAndRisk?.risk.sharpeRatio !== null &&
                      heatmapAndRisk?.risk.sharpeRatio !== undefined
                        ? heatmapAndRisk.risk.sharpeRatio.toFixed(2)
                        : null,
                    reason: heatmapAndRisk?.risk.nonComputableReasons?.sharpeRatio
                  },
                  {
                    key: 'sortinoRatio',
                    label: t('analytics.sortino'),
                    gate: 24,
                    eligible: Boolean(heatmapAndRisk?.risk.riskMetricsEligible),
                    value:
                      heatmapAndRisk?.risk.sortinoRatio !== null &&
                      heatmapAndRisk?.risk.sortinoRatio !== undefined
                        ? heatmapAndRisk.risk.sortinoRatio.toFixed(2)
                        : null,
                    reason: heatmapAndRisk?.risk.nonComputableReasons?.sortinoRatio
                  },
                  {
                    key: 'calmarRatio',
                    label: t('analytics.calmar'),
                    gate: 24,
                    eligible: Boolean(heatmapAndRisk?.risk.riskMetricsEligible),
                    value:
                      heatmapAndRisk?.risk.calmarRatio !== null &&
                      heatmapAndRisk?.risk.calmarRatio !== undefined
                        ? heatmapAndRisk.risk.calmarRatio.toFixed(2)
                        : null,
                    reason: heatmapAndRisk?.risk.nonComputableReasons?.calmarRatio
                  }
                ].map((metric) => {
                  const n = heatmapAndRisk?.risk.completeMonthCount ?? 0
                  return (
                    <div key={metric.key} className="flex flex-col justify-between gap-1 px-3.5 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        <span>{metric.label}</span>
                        <span className="tabular-nums">{t('analytics.minimum', { total: metric.gate })}</span>
                      </div>
                      {metric.eligible && metric.value !== null ? (
                        <div className="text-[16px] font-semibold tabular-nums">{metric.value}</div>
                      ) : (
                        <div className="py-0.5">
                          <Badge tone="neutral">
                            {metric.eligible
                              ? t('analytics.unavailable')
                              : t('analytics.wait', { months: metric.gate, observed: n })}
                          </Badge>
                        </div>
                      )}
                      {metric.reason ? (
                        <div className="text-[10.5px] leading-snug" style={{ color: 'var(--status-warn)' }}>
                          {systemText(metric.reason)}
                        </div>
                      ) : (
                        <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {metric.eligible ? t('analytics.monthly') : t('analytics.more')}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Holding Contributions (Carino Linked) */}
            <div className="border-t pt-4" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[12.5px] font-semibold">{t('analytics.contributions')}</span>
                  {holdingContributions?.startDate && holdingContributions?.endDate ? (
                    <Badge tone="neutral">
                      {formatDate(locale, holdingContributions.startDate)} – {formatDate(locale, holdingContributions.endDate)}
                    </Badge>
                  ) : null}
                </div>
                <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('analytics.contributionsNote')}
                </span>
              </div>

              {!holdingContributions ||
              holdingContributions.status !== 'ok' ||
              holdingContributions.items.length === 0 ? (
                <div
                  className="rounded-[6px] border border-dashed px-4 py-6 text-center text-[12px]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                >
                  {holdingContributions?.statusReason ??
                    t('analytics.noContributions')}
                </div>
              ) : (
                <div
                  className="overflow-hidden rounded-[6px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <div>
                    {holdingContributions.items.map((item) => {
                      const pctWidth = Math.min(
                        100,
                        Math.round((Math.abs(item.contributionBps) / maxContribAbsBps) * 100)
                      )
                      const positive = item.contributionBps > 0
                      const negative = item.contributionBps < 0
                      const clickableAssetId = item.kind === 'asset' && item.assetId ? item.assetId : null

                      return (
                        <div
                          key={item.key}
                          onClick={
                            clickableAssetId
                              ? () => void openAssetReviewDrawer(clickableAssetId)
                              : undefined
                          }
                          className={`fv-table-row grid grid-cols-12 items-center gap-3 px-3.5 py-2 text-[12px] ${
                            clickableAssetId ? 'cursor-pointer' : ''
                          }`}
                        >
                          <div className="col-span-4 flex min-w-0 flex-wrap items-center gap-1.5">
                            <span className="[overflow-wrap:anywhere] font-medium" style={{ color: 'var(--ink-primary)' }}>
                              {ledgerText(item.label)}
                            </span>
                            {item.symbol ? (
                              <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                {item.symbol}
                              </span>
                            ) : null}
                            {item.isClosed ? <Badge tone="neutral">{t('analytics.closed')}</Badge> : null}
                            {item.kind !== 'asset' ? (
                              <Badge tone="neutral">{CONTRIBUTION_KIND_LABELS[item.kind]}</Badge>
                            ) : null}
                          </div>

                          <div className="col-span-3 flex items-center">
                            <div
                              className="h-2 w-full overflow-hidden rounded-[3px]"
                              style={{ backgroundColor: 'var(--bg-subtle)' }}
                            >
                              <div
                                className="h-full rounded-[3px]"
                                style={{
                                  width: `${pctWidth}%`,
                                  backgroundColor: positive
                                    ? 'var(--pnl-up)'
                                    : negative
                                      ? 'var(--pnl-down)'
                                      : 'var(--ink-muted)'
                                }}
                              />
                            </div>
                          </div>

                          <div
                            className="col-span-3 text-right font-medium tabular-nums whitespace-nowrap"
                            style={{
                              color: positive
                                ? 'var(--pnl-up)'
                                : negative
                                  ? 'var(--pnl-down)'
                                  : 'var(--ink-muted)'
                            }}
                          >
                            {formatBpsText(item.contributionBps)}
                          </div>

                          <div
                            className="col-span-2 text-right font-medium [overflow-wrap:anywhere]"
                            style={{
                              color:
                                item.pnlBaseMinor > 0
                                  ? 'var(--pnl-up)'
                                  : item.pnlBaseMinor < 0
                                    ? 'var(--pnl-down)'
                                    : 'var(--ink-muted)'
                            }}
                          >
                            <MaskedValue
                              value={formatConverted(
                                item.pnlBaseMinor,
                                baseCurrency,
                                requestedDisplayCurrency,
                                displayFxMicros,
                                { showSign: true, displayFxMissing }
                              )}
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {/* Reconciliation Footer */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2.5 text-[12px] tabular-nums"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-subtle)'
                    }}
                  >
                    <div className="flex items-center gap-2 font-semibold">
                      <span>{t('analytics.total')}</span>
                      <Badge
                        tone={holdingContributions.reconciliationDeltaBps === 0 ? 'ok' : 'warn'}
                      >
                        {holdingContributions.reconciliationDeltaBps === 0
                          ? t('analytics.exact')
                          : t('analytics.diff', { delta: holdingContributions.reconciliationDeltaBps })}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-medium whitespace-nowrap">
                      <span>{t('analytics.sum', { value: formatBpsText(holdingContributions.sumContributionBps) })}</span>
                      <span style={{ color: 'var(--ink-muted)' }}>≡</span>
                      <span>{t('analytics.portfolio', { value: formatBpsText(holdingContributions.totalTwrBps) })}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : null}

        {/* TAB 3: Account -> AssetClass Conserved Sankey Flow */}
        {activeTab === 'sankey' ? (
          <div className="flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[12.5px] font-semibold">
                {t('analytics.flows', { currency: shownCurrency })}
              </div>
              <div className="text-[11.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                {activeSankeyLink ? (
                  <span style={{ color: 'var(--ink-primary)' }}>
                    <strong>{activeSankeyLink.sourceLabel}</strong> →{' '}
                    <strong>{activeSankeyLink.targetLabel}</strong> ·{' '}
                    <MaskedValue
                      value={formatConverted(
                        activeSankeyLink.valueBaseMinor,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                      className="font-semibold"
                    />{' '}
                    (
                    {(
                      (activeSankeyLink.valueBaseMinor /
                        Math.max(1, sankeyAndXray?.sankey.totalAssetsBaseMinor ?? 1)) *
                      100
                    ).toFixed(1)}
                    %)
                  </span>
                ) : (
                  t('analytics.flowsHint')
                )}
              </div>
            </div>

            {!sankeyLayout || sankeyLayout.layoutLinks.length === 0 ? (
              <div
                className="rounded-[6px] border border-dashed px-4 py-8 text-center text-[12px]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
              >
                {t('analytics.flowsEmpty')}
              </div>
            ) : (
              <div
                className="overflow-x-auto rounded-[6px] border p-3"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-canvas)'
                }}
              >
                <svg
                  viewBox={`0 0 ${sankeyLayout.width} ${sankeyLayout.height}`}
                  className="h-auto w-full min-w-[660px]"
                  role="img"
                  aria-label={t('analytics.sankey')}
                >
                  {/* Ribbons */}
                  {sankeyLayout.layoutLinks.map((link) => {
                    const isHovered =
                      hoveredSankeyKey === link.key ||
                      hoveredNodeId === link.sourceId ||
                      hoveredNodeId === link.targetId
                    const hasAnyHover = hoveredSankeyKey !== null || hoveredNodeId !== null
                    const opacity = isHovered ? 0.62 : hasAnyHover ? 0.1 : 0.28
                    return (
                      <path
                        key={link.key}
                        d={link.path}
                        fill={link.strokeColor}
                        fillOpacity={opacity}
                        stroke={isHovered ? link.strokeColor : 'none'}
                        strokeWidth={isHovered ? 1 : 0}
                        className="cursor-pointer transition-opacity"
                        onMouseEnter={() => setHoveredSankeyKey(link.key)}
                        onMouseLeave={() => setHoveredSankeyKey(null)}
                      />
                    )
                  })}

                  {/* Left Column: Accounts */}
                  {sankeyLayout.leftNodes.map((node) => {
                    const sharePct = (
                      (node.valueBaseMinor /
                        Math.max(1, sankeyAndXray?.sankey.totalAssetsBaseMinor ?? 1)) *
                      100
                    ).toFixed(1)
                    const valText = maskAmountText(
                      formatConverted(
                        node.valueBaseMinor,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      ),
                      privacyBlur
                    )
                    const labelText =
                      node.label.length > 13 ? `${node.label.slice(0, 12)}…` : node.label
                    return (
                      <g
                        key={node.id}
                        className="cursor-pointer"
                        onMouseEnter={() => setHoveredNodeId(node.id)}
                        onMouseLeave={() => setHoveredNodeId(null)}
                      >
                        <title>{node.label}</title>
                        <rect
                          x={node.x}
                          y={node.y}
                          width={12}
                          height={node.height}
                          rx={2}
                          fill="var(--accent)"
                        />
                        <text
                          x={node.x - 8}
                          y={node.y + node.height / 2 - 4}
                          textAnchor="end"
                          fontSize={11.5}
                          fontWeight={600}
                          fill="var(--ink-primary)"
                        >
                          {labelText}
                        </text>
                        <text
                          x={node.x - 8}
                          y={node.y + node.height / 2 + 10}
                          textAnchor="end"
                          fontSize={10.5}
                          fill="var(--ink-muted)"
                        >
                          {valText} · {sharePct}%
                        </text>
                      </g>
                    )
                  })}

                  {/* Right Column: Asset Classes */}
                  {sankeyLayout.rightNodes.map((node) => {
                    const sharePct = (
                      (node.valueBaseMinor /
                        Math.max(1, sankeyAndXray?.sankey.totalAssetsBaseMinor ?? 1)) *
                      100
                    ).toFixed(1)
                    const valText = maskAmountText(
                      formatConverted(
                        node.valueBaseMinor,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      ),
                      privacyBlur
                    )
                    return (
                      <g
                        key={node.id}
                        className="cursor-pointer"
                        onMouseEnter={() => setHoveredNodeId(node.id)}
                        onMouseLeave={() => setHoveredNodeId(null)}
                      >
                        <title>{node.label}</title>
                        <rect
                          x={node.x}
                          y={node.y}
                          width={12}
                          height={node.height}
                          rx={2}
                          fill={node.fillColor}
                        />
                        <text
                          x={node.x + 20}
                          y={node.y + node.height / 2 - 4}
                          textAnchor="start"
                          fontSize={11.5}
                          fontWeight={600}
                          fill="var(--ink-primary)"
                        >
                          {node.label}
                        </text>
                        <text
                          x={node.x + 20}
                          y={node.y + node.height / 2 + 10}
                          textAnchor="start"
                          fontSize={10.5}
                          fill="var(--ink-muted)"
                        >
                          {valText} · {sharePct}%
                        </text>
                      </g>
                    )
                  })}
                </svg>
              </div>
            )}

            {/* Separate Liabilities Callout Footer */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border px-3.5 py-2.5 text-[12px]"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)'
              }}
            >
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  {t('analytics.assets')}
                  <MaskedValue
                    value={formatConverted(
                      sankeyAndXray?.sankey.totalAssetsBaseMinor ?? 0,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                    className="font-semibold"
                  />
                </span>
                <span aria-hidden="true" style={{ color: 'var(--ink-muted)' }}>
                  |
                </span>
                <span>
                  {t('analytics.liabilities')}
                  <MaskedValue
                    value={formatConverted(
                      sankeyAndXray?.sankey.totalLiabilitiesBaseMinor ?? 0,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                    className="font-semibold"
                  />
                </span>
              </div>
              <Badge tone="neutral">
                {t('analytics.snapshot', { date: sankeyAndXray?.sankey.asOfDate ?? '--' })}
              </Badge>
            </div>
          </div>
        ) : null}

        {/* TAB 4: Static X-Ray Health Checks & Fee Drag */}
        {activeTab === 'xray_fees' ? (
          <div className="flex flex-col gap-5">
            {/* Static X-Ray 6 Health Check Cards */}
            <div>
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold">{t('analytics.xray')}</span>
                <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('analytics.xrayNote')}
                </span>
              </div>

              {(sankeyAndXray?.xrayChecks ?? []).length === 0 ? (
                <div
                  className="rounded-[6px] border border-dashed px-4 py-6 text-center text-[12px]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                >
                  {t('analytics.xrayEmpty')}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                  {sankeyAndXray!.xrayChecks.map((check) => {
                    const sev = XRAY_SEVERITY_META[check.severity]
                    const SevIcon =
                      check.severity === 'danger'
                        ? AlertOctagon
                        : check.severity === 'warn'
                          ? AlertTriangle
                          : CheckCircle2
                    const sevColor =
                      check.severity === 'danger'
                        ? 'var(--status-danger)'
                        : check.severity === 'warn'
                          ? 'var(--status-warn)'
                          : 'var(--status-ok)'

                    return (
                      <div
                        key={check.id}
                        className="flex flex-col justify-between gap-2 rounded-[6px] border p-3"
                        style={{
                          borderColor:
                            check.severity === 'danger'
                              ? 'var(--status-danger-border)'
                              : check.severity === 'warn'
                                ? 'var(--status-warn-border)'
                                : 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-canvas)'
                        }}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <SevIcon
                              size={14}
                              strokeWidth={1.85}
                              className="shrink-0"
                              style={{ color: sevColor }}
                            />
                            <span className="text-[12.5px] font-semibold">
                              {XRAY_CATEGORY_LABELS[check.category]}
                            </span>
                          </div>
                          <Badge tone={sev.tone}>{sev.label}</Badge>
                        </div>

                        <div
                          className="text-[14px] font-semibold tabular-nums"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {riskText(check.metricText)}
                        </div>

                        <p
                          className="m-0 text-[11.5px] leading-relaxed"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {riskText(check.detail)}
                        </p>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Fee Drag Summary Card */}
            <div className="border-t pt-4" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold">{t('analytics.feeDrag')}</span>
                <div className="flex items-center gap-2 text-[12px] tabular-nums">
                  <span style={{ color: 'var(--ink-muted)' }}>{t('analytics.costs')}</span>
                  <MaskedValue
                    value={formatConverted(
                      sankeyAndXray?.feeDrag.totalExplicitFrictionMinor ?? 0,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                    className="font-semibold"
                  />
                  {sankeyAndXray?.feeDrag.frictionToNavBps !== null &&
                  sankeyAndXray?.feeDrag.frictionToNavBps !== undefined ? (
                    <Badge tone="neutral">
                      {t('analytics.fraction', { percent: (sankeyAndXray.feeDrag.frictionToNavBps / 100).toFixed(2) })}
                    </Badge>
                  ) : null}
                </div>
              </div>

              <div
                className="grid grid-cols-2 divide-y rounded-[6px] border sm:grid-cols-4 sm:divide-x sm:divide-y-0"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-canvas)' }}
              >
                <div className="px-3.5 py-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.commission')}
                  </div>
                  <div className="mt-1 text-[15px] font-semibold">
                    <MaskedValue
                      value={formatConverted(
                        sankeyAndXray?.feeDrag.totalCommissionMinor ?? 0,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                    />
                  </div>
                </div>

                <div className="px-3.5 py-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.tax')}
                  </div>
                  <div className="mt-1 text-[15px] font-semibold">
                    <MaskedValue
                      value={formatConverted(
                        sankeyAndXray?.feeDrag.totalTaxMinor ?? 0,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                    />
                  </div>
                </div>

                <div className="px-3.5 py-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.fees')}
                  </div>
                  <div className="mt-1 text-[15px] font-semibold">
                    <MaskedValue
                      value={formatConverted(
                        sankeyAndXray?.feeDrag.totalStandaloneFeeMinor ?? 0,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                    />
                  </div>
                </div>

                <div className="px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    <span>{t('analytics.capitalized')}</span>
                    <Badge tone="neutral">{t('analytics.disclosure')}</Badge>
                  </div>
                  <div className="mt-1 text-[15px] font-semibold">
                    <MaskedValue
                      value={formatConverted(
                        sankeyAndXray?.feeDrag.totalCapitalizedFeeMinor ?? 0,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                    />
                  </div>
                  <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('analytics.costBasis')}
                  </div>
                </div>
              </div>

              <div
                className="mt-2.5 flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px] leading-relaxed"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <Info
                  size={13.5}
                  strokeWidth={1.75}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--accent)' }}
                />
                <span>
                  {sankeyAndXray?.feeDrag.note ??
                    t('analytics.feeNote')}
                </span>
              </div>
            </div>
          </div>
        ) : null}

        {/* TAB 5: v0.6 FIRE & Monte Carlo Compounding Simulator */}
        {activeTab === 'fire_sim' ? (
          <FireSimulatorPanel
            baseCurrency={baseCurrency}
            requestedDisplayCurrency={requestedDisplayCurrency}
            displayFxMicros={displayFxMicros}
            displayFxMissing={displayFxMissing}
          />
        ) : null}

        {/* TAB 6: v0.6 Multi-Scenario Stress Test & Asset Correlation Matrix */}
        {activeTab === 'stress_corr' ? (
          <StressAndCorrelationPanel
            baseCurrency={baseCurrency}
            requestedDisplayCurrency={requestedDisplayCurrency}
            displayFxMicros={displayFxMicros}
            displayFxMissing={displayFxMissing}
          />
        ) : null}
      </div>
    </section>
  )
}
