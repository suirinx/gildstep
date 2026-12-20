import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { formatQuoteFreshnessLabel } from '@shared/engine/quoteFreshness'
import { formatMoney, useLedgerText, useSystemText } from '@renderer/i18n'
import { formatDate, formatNumber, formatPercent, normalizeLocale } from '@shared/i18n/runtime'
import { localizedAlert } from '@renderer/i18n/localizedAlert'
import { localizeBenchmark } from '@shared/engine/analytics'
import { getAssetClassLabels } from '@shared/engine/riskExposure'
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCheck,
  CreditCard,
  Eye,
  EyeOff,
  ImageDown,
  Layers,
  PieChart,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Stethoscope,
  TrendingDown,
  TrendingUp,
  Upload,
  Wallet,
  X
} from 'lucide-react'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import {
  ALL_GROUP_SCOPE_KEY,
  type AnnualAttributionReport,
  type AssetClass,
  type CurrencyCode,
  type DisplayCurrencyCode,
  type FxRateRecord,
  type PortfolioSummary,
  type TwrPoint,
  type TwrSeriesResult
} from '@shared/types/domain'
import { resolveFxRateMicros } from '@shared/engine/accounting'
import { FX_SCALE, convertMinorCurrency, currencyMinorFactor } from '@shared/engine/money'
import { addDaysIso, getTodayIsoInTimezone } from '@shared/engine/obligations'
import type { ViewSlotProps } from '../App'
import { Badge } from '../components/common/Badge'
import { EmptyState } from '../components/common/EmptyState'
import { MaskedValue, maskAmountText } from '../components/common/MaskedValue'
import { TodayFocusPanel } from '../components/overview/TodayFocusPanel'
import {
  CC_DUE_DISMISSED_EVENT,
  buildCardDueDismissKey,
  computeCardDueReminderItems,
  filterVisibleDueReminderItems,
  loadDismissedCardDueKeys,
  persistDismissedCardDueKeys
} from '../components/modals/creditCardUiHelpers'
import { ReturnCalendarPanel } from '../components/v194/ReturnCalendarPanel'
import { RiskExposureBar } from '../components/v7/RiskExposureBar'
import { DEFAULT_OVERVIEW_MODULE_ORDER } from '../stores/slices/sharedTypes'
import type { OvernightQuotesBundle } from '@shared/schemas/round5PreloadTypes'
import { isSecurityBlocked, useAppStore } from '../stores/useAppStore'

const AttributionAndBucketsSection = lazy(() =>
  import('../components/v7/AttributionAndBucketsSection').then((m) => ({
    default: m.AttributionAndBucketsSection
  }))
)
const AnalyticsPanelsSection = lazy(() =>
  import('../components/analytics/AnalyticsPanelsSection').then((m) => ({
    default: m.AnalyticsPanelsSection
  }))
)
const BenchmarkBlendModal = lazy(() =>
  import('../components/analytics/BenchmarkBlendModal').then((m) => ({
    default: m.BenchmarkBlendModal
  }))
)

export type OverviewTimeframe = '1W' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL'
type ChartMetricMode = 'nav' | 'value'
type CoreHoldingFilter = 'all' | 'equity' | 'fixed_income' | 'cash'

const TIMEFRAME_ORDER: readonly OverviewTimeframe[] = ['1W', '1M', '3M', '6M', 'YTD', '1Y', 'ALL']

const TIMEFRAME_DAYS: Record<Exclude<OverviewTimeframe, 'YTD' | 'ALL'>, number> = {
  '1W': 8,
  '1M': 31,
  '3M': 93,
  '6M': 185,
  '1Y': 366
}

const CHART_SERIES_PALETTE = [
  'var(--chart-series-1, var(--accent))',
  'var(--chart-series-2, var(--accent-hover))',
  'var(--chart-series-3, var(--pnl-down))',
  'var(--chart-series-4, var(--ink-muted))'
] as const

const REBALANCE_NEXT_TAB_STORAGE_KEY = 'gildstep:rebalance-next-tab'

const EQUITY_CLASSES = new Set<AssetClass>([
  'equity_cn',
  'equity_hk',
  'equity_us',
  'equity_global',
  'etf',
  'mutual_fund'
])

const FIXED_INCOME_CLASSES = new Set<AssetClass>(['fixed_income', 'bank_wealth', 'gold'])

function OverviewSectionSkeleton({
  title,
  subtitle,
  heightClass = 'h-52'
}: {
  title?: string
  subtitle?: string
  heightClass?: string
}) {
  return (
    <section className="fv-panel px-5 py-4" aria-busy="true">
      {title ? (
        <div className="mb-3">
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {title}
          </h2>
          {subtitle ? (
            <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {subtitle}
            </p>
          ) : null}
        </div>
      ) : null}
      <div
        className={`w-full rounded-[6px] ${heightClass}`}
        style={{ backgroundColor: 'var(--bg-subtle)' }}
      />
    </section>
  )
}

function formatConvertedMoney(
  baseMinor: number,
  baseCurrency: CurrencyCode,
  displayCurrency: DisplayCurrencyCode,
  displayFxRateMicros: number,
  options?: { showSign?: boolean; displayFxMissing?: boolean }
): string {
  // Invariant: Never fabricate 1:1 parity when spot display FX is missing; keep native baseCurrency
  if (options?.displayFxMissing || baseCurrency === displayCurrency) {
    return formatMoney(baseMinor, baseCurrency, { showSymbol: true, showSign: options?.showSign })
  }
  const converted = convertMinorCurrency(
    baseMinor,
    baseCurrency,
    displayCurrency,
    displayFxRateMicros
  )
  return formatMoney(converted, displayCurrency, { showSymbol: true, showSign: options?.showSign })
}

function formatPct(ratio: number | null, showSign = false): string {
  if (ratio === null || !Number.isFinite(ratio)) return '--'
  const pct = ratio * 100
  const prefix = showSign && pct > 0 ? '+' : ''
  return `${prefix}${pct.toFixed(2)}%`
}

export interface OverviewPeriodSliceResult {
  points: TwrPoint[]
  startDate: string | null
  endDate: string | null
  canStepPrev: boolean
  canStepNext: boolean
}

function isoDateFromUtcMs(ms: number): string {
  const d = new Date(ms)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * Pure period-stepping slicer for Overview performance charts (`< Prev / Next >`).
 * `offset = 0` is the latest window; positive offsets step backward by one timeframe window.
 */
export function sliceTwrPointsForPeriod(
  points: TwrPoint[],
  range: OverviewTimeframe,
  offset = 0
): OverviewPeriodSliceResult {
  const safeOffset = Math.max(0, Math.trunc(offset))
  if (points.length === 0) {
    return { points: [], startDate: null, endDate: null, canStepPrev: false, canStepNext: false }
  }
  const earliest = points[0]
  const latest = points[points.length - 1]
  if (range === 'ALL') {
    return {
      points,
      startDate: earliest.snapshotDate,
      endDate: latest.snapshotDate,
      canStepPrev: false,
      canStepNext: false
    }
  }

  const latestMs = Date.parse(`${latest.snapshotDate}T00:00:00Z`)
  if (!Number.isFinite(latestMs)) {
    return {
      points,
      startDate: earliest.snapshotDate,
      endDate: latest.snapshotDate,
      canStepPrev: false,
      canStepNext: false
    }
  }

  if (range === 'YTD') {
    const latestYear = Number.parseInt(latest.snapshotDate.slice(0, 4), 10)
    const targetYear = latestYear - safeOffset
    const windowStart = `${targetYear}-01-01`
    const windowEnd = safeOffset === 0 ? latest.snapshotDate : `${targetYear}-12-31`
    const sliced = points.filter(
      (p) => p.snapshotDate >= windowStart && p.snapshotDate <= windowEnd
    )
    const canStepPrev = earliest.snapshotDate < windowStart
    return {
      points: sliced,
      startDate: sliced[0]?.snapshotDate ?? windowStart,
      endDate: sliced[sliced.length - 1]?.snapshotDate ?? windowEnd,
      canStepPrev,
      canStepNext: safeOffset > 0
    }
  }

  const spanMs = TIMEFRAME_DAYS[range] * 86_400_000
  const windowEndMs = latestMs - safeOffset * spanMs
  const windowStartMs = windowEndMs - spanMs
  const sliced = points.filter((p) => {
    const ms = Date.parse(`${p.snapshotDate}T00:00:00Z`)
    return Number.isFinite(ms) && ms >= windowStartMs && ms <= windowEndMs
  })
  const earliestMs = Date.parse(`${earliest.snapshotDate}T00:00:00Z`)
  const canStepPrev = Number.isFinite(earliestMs) && earliestMs < windowStartMs
  return {
    points: sliced,
    startDate: sliced[0]?.snapshotDate ?? isoDateFromUtcMs(windowStartMs),
    endDate: sliced[sliced.length - 1]?.snapshotDate ?? isoDateFromUtcMs(windowEndMs),
    canStepPrev,
    canStepNext: safeOffset > 0
  }
}

function HoldingReturnIndicator({
  returnRatio,
  pnlMinor,
  kind,
  priceSeries,
  tooltip
}: {
  returnRatio: number | null
  pnlMinor: number
  kind: 'position' | 'cash'
  priceSeries?: readonly number[]
  tooltip?: string
}) {
  // If >= 2 genuine historical price points are available, render a true polyline.
  const validSeries =
    priceSeries?.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)) ?? []

  if (validSeries.length >= 2) {
    const minVal = Math.min(...validSeries)
    const maxVal = Math.max(...validSeries)
    const span = maxVal - minVal
    const pts = validSeries
      .map((v, idx) => {
        const x = 2 + (idx / (validSeries.length - 1)) * 60
        const y = span === 0 ? 10 : 17 - ((v - minVal) / span) * 14
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')
    const delta = validSeries[validSeries.length - 1] - validSeries[0]
    const stroke =
      delta > 0 ? 'var(--pnl-up)' : delta < 0 ? 'var(--pnl-down)' : 'var(--border-strong)'
    return (
      <svg
        width={64}
        height={20}
        viewBox="0 0 64 20"
        role="img"
        data-testid="holding-sparkline"
        aria-label={tooltip ?? 'Historical price trend'}
        className="inline-block shrink-0 overflow-visible"
      >
        {tooltip ? <title>{tooltip}</title> : null}
        <polyline
          points={pts}
          fill="none"
          stroke={stroke}
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  // Honest zero-centered Return Magnitude Bar (never synthesize fake waves from a scalar).
  if (kind === 'cash' || returnRatio === null || !Number.isFinite(returnRatio)) {
    return (
      <span
        className="inline-block font-mono text-[11px]"
        style={{ color: 'var(--ink-muted)' }}
        title={tooltip}
      >
        —
      </span>
    )
  }

  const direction =
    returnRatio > 0
      ? 'up'
      : returnRatio < 0
        ? 'down'
        : pnlMinor > 0
          ? 'up'
          : pnlMinor < 0
            ? 'down'
            : 'flat'

  // Scale ±20% to full half-width (50%), with a subtle minimum visible bar for non-zero returns.
  const halfWidthPct =
    direction === 'flat' ? 0 : Math.min(50, Math.max(8, (Math.abs(returnRatio) / 0.2) * 50))
  const barColor =
    direction === 'up'
      ? 'var(--pnl-up)'
      : direction === 'down'
        ? 'var(--pnl-down)'
        : 'var(--border-strong)'

  return (
    <div
      data-testid="holding-return-bar"
      className="inline-flex h-4 w-16 items-center justify-end"
      title={tooltip}
      aria-label={tooltip}
    >
      <div
        className="relative h-[5px] w-full rounded-full"
        style={{ backgroundColor: 'var(--bg-subtle)' }}
      >
        {/* Center zero-origin reference hairline */}
        <span
          aria-hidden="true"
          className="absolute top-1/2 left-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2"
          style={{ backgroundColor: 'var(--border-strong)' }}
        />
        {halfWidthPct > 0 ? (
          <span
            aria-hidden="true"
            className="absolute top-0 h-full"
            style={{
              backgroundColor: barColor,
              left: direction === 'up' ? '50%' : `${(50 - halfWidthPct).toFixed(2)}%`,
              width: `${halfWidthPct.toFixed(2)}%`,
              borderRadius: direction === 'up' ? '0 9999px 9999px 0' : '9999px 0 0 9999px'
            }}
          />
        ) : null}
      </div>
    </div>
  )
}

export interface OverviewViewProps extends ViewSlotProps {
  /** Optional initial disclosure state for unit/SSR tests */
  initialInvestableBreakdownOpen?: boolean
  /** Optional initial above-the-fold stage tab for unit/SSR tests */
  initialStageTab?: 'curve' | 'calendar'
  /** Optional initial chart timeframe for unit/SSR tests */
  initialTimeframe?: OverviewTimeframe
  /** Optional initial backward period stepping offset for unit/SSR tests */
  initialPeriodOffset?: number
}

type OverviewSummaryWithDailyMeta = PortfolioSummary & {
  dailyChangeIsStale?: boolean
  dailyChangeFromDate?: string | null
  dailyChangeToDate?: string | null
}

type AnnualAttributionDiagnostics = AnnualAttributionReport & {
  valuationIncomplete?: boolean
  economicallyExplained?: boolean
  incompleteReasons?: string[]
}

export function OverviewView({
  viewScope,
  groupScopeKey,
  displayCurrency,
  initialInvestableBreakdownOpen = false,
  initialStageTab = 'curve',
  initialTimeframe = '3M',
  initialPeriodOffset = 0
}: OverviewViewProps) {
  const { t, i18n } = useTranslation('overview')
  const locale = normalizeLocale(i18n.language)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const assetLabels = useMemo(() => getAssetClassLabels(locale), [locale])

  const overview = useAppStore((s) => s.overview)
  const accounts = useAppStore((s) => s.accounts)
  const assets = useAppStore((s) => s.assets)
  const positions = useAppStore((s) => s.positions)
  const cashBalances = useAppStore((s) => s.cashBalances)
  const fxRates = useAppStore((s) => s.fxRates)
  const cards = useAppStore((s) => s.cards)
  const statements = useAppStore((s) => s.statements)
  const statementsWithRemaining = useAppStore((s) => s.statementsWithRemaining)
  const statementsRemainingStatus = useAppStore((s) => s.statementsRemainingStatus)
  const obligationInstances = useAppStore((s) => s.obligationInstances)
  const recurringObligations = useAppStore((s) => s.recurringObligations)
  const cashMetrics = useAppStore((s) => s.cashMetrics)
  const alertEvents = useAppStore((s) => s.alertEvents)
  const settings = useAppStore((s) => s.settings)
  const activeProfile = useAppStore((s) => s.activeProfile)
  const uiExperienceMode = useAppStore((s) => s.uiExperienceMode)
  const isSimpleMode = uiExperienceMode !== 'pro'
  const security = useAppStore((s) => s.security)
  const privacyBlur = security.privacyBlur
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const loadingOverview = useAppStore((s) => s.loadingOverview)
  const benchmarks = useAppStore((s) => s.benchmarks)
  const selectedBenchmarkId = useAppStore((s) => s.selectedBenchmarkId)
  const benchmarkComparison = useAppStore((s) => s.benchmarkComparison)
  const refreshingBenchmarks = useAppStore((s) => s.refreshingBenchmarks)
  const annualAttributionReport = useAppStore((s) => s.annualAttributionReport)
  const loadingAnnualAttribution = useAppStore((s) => s.loadingAnnualAttribution)
  const portfolioXray = useAppStore((s) => s.portfolioXray)
  const loadPortfolioXray = useAppStore((s) => s.loadPortfolioXray)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const uiPreferences = useAppStore((s) => s.uiPreferences)
  const updateUiPreferences = useAppStore((s) => s.updateUiPreferences)
  const togglePrivacyBlur = useAppStore((s) => s.togglePrivacyBlur)
  const openSettingsSection = useAppStore((s) => s.openSettingsSection)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadOverview = useAppStore((s) => s.loadOverview)
  const loadBenchmarks = useAppStore((s) => s.loadBenchmarks)
  const loadAnalyticsSuite = useAppStore((s) => s.loadAnalyticsSuite)
  const loadAnnualAttribution = useAppStore((s) => s.loadAnnualAttribution)
  const setSelectedBenchmarkId = useAppStore((s) => s.setSelectedBenchmarkId)
  const refreshBenchmarks = useAppStore((s) => s.refreshBenchmarks)
  const bumpSnapshotRevision = useAppStore((s) => s.bumpSnapshotRevision)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const openModal = useAppStore((s) => s.openModal)
  const openAssetReviewDrawer = useAppStore((s) => s.openAssetReviewDrawer)
  const pushToast = useAppStore((s) => s.pushToast)

  const currentYear = useMemo(() => new Date().getFullYear(), [])
  const activeTwrKey = `${viewScope}:${groupScopeKey}:${displayCurrency}`
  const [twrState, setTwrState] = useState<{ key: string; series: TwrSeriesResult } | null>(null)
  const [stageTab, setStageTab] = useState<'curve' | 'calendar'>(initialStageTab)
  const [chartMode, setChartMode] = useState<ChartMetricMode>('nav')
  const [timeframe, setTimeframe] = useState<OverviewTimeframe>(initialTimeframe)
  const [periodOffset, setPeriodOffset] = useState<number>(Math.max(0, initialPeriodOffset))
  const [holdingFilter, setHoldingFilter] = useState<CoreHoldingFilter>('all')
  const [creatingSnapshot, setCreatingSnapshot] = useState(false)
  const [showBlendModal, setShowBlendModal] = useState(false)
  const [pnlQuickOpen, setPnlQuickOpen] = useState(false)
  const [riskFocusOpen, setRiskFocusOpen] = useState(false)
  const [investableBreakdownOpen, setInvestableBreakdownOpen] = useState(
    Boolean(initialInvestableBreakdownOpen)
  )
  const [attrLoadedScopeKey, setAttrLoadedScopeKey] = useState<string | null>(null)
  const lastAttrLoadKeyRef = useRef<string | null>(null)
  const activeAttrScopeKey = `${viewScope}:${groupScopeKey}`
  const isEmptyLedger = accounts.length === 0 && positions.length === 0

  // Invariant: Immediately invalidate stale TWR curves when (viewScope, groupScopeKey, displayCurrency)
  // changes so switching groups never flashes the previous group's curve.
  useEffect(() => {
    let active = true
    if (isEmptyLedger) {
      setTwrState(null)
      return () => {
        active = false
      }
    }
    setTwrState((prev) => (prev && prev.key === activeTwrKey ? prev : null))
    void runEpochGuarded(
      (api) => api.getTwrSeries({ scope: viewScope, groupScopeKey }),
      (series) => {
        if (active) setTwrState({ key: activeTwrKey, series })
      }
    )
    return () => {
      active = false
    }
  }, [activeTwrKey, groupScopeKey, isEmptyLedger, overview?.asOf, runEpochGuarded, snapshotRevision, viewScope])

  useEffect(() => {
    if (isEmptyLedger) return
    void loadBenchmarks()
  }, [isEmptyLedger, loadBenchmarks, locale])

  useEffect(() => {
    if (isEmptyLedger) return
    void loadAnalyticsSuite()
  }, [groupScopeKey, isEmptyLedger, loadAnalyticsSuite, locale, overview?.asOf, snapshotRevision, viewScope])

  useEffect(() => {
    if (isSecurityBlocked(security)) return
    if (isEmptyLedger) return
    void loadPortfolioXray({ scope: viewScope, groupScopeKey })
  }, [
    groupScopeKey,
    isEmptyLedger,
    ledgerGeneration,
    loadPortfolioXray,
    security,
    snapshotRevision,
    viewScope
  ])

  // Automatically load annual attribution for Row 2 Right 32% when unlocked
  useEffect(() => {
    let active = true
    if (isSecurityBlocked(security) || isEmptyLedger) {
      lastAttrLoadKeyRef.current = null
      setAttrLoadedScopeKey(null)
      return () => {
        active = false
      }
    }
    const reqKey = `${currentYear}:${activeAttrScopeKey}:${locale}:${ledgerGeneration}:${snapshotRevision}`
    if (lastAttrLoadKeyRef.current === reqKey && annualAttributionReport) {
      return () => {
        active = false
      }
    }
    lastAttrLoadKeyRef.current = reqKey
    void loadAnnualAttribution({
      period: currentYear,
      scope: viewScope,
      groupScopeKey
    }).then((res) => {
      if (active && res && res.ok) {
        setAttrLoadedScopeKey(activeAttrScopeKey)
      }
    })
    return () => {
      active = false
    }
  }, [
    activeAttrScopeKey,
    annualAttributionReport,
    currentYear,
    groupScopeKey,
    isEmptyLedger,
    ledgerGeneration,
    loadAnnualAttribution,
    locale,
    security,
    snapshotRevision,
    viewScope
  ])

  const scopedOverview =
    overview && overview.scope === viewScope && overview.groupScopeKey === groupScopeKey
      ? overview
      : null
  const scopedOverviewTwr = scopedOverview?.twr ?? null
  const effectiveTwr =
    (twrState?.key === activeTwrKey ? twrState.series : null) ?? scopedOverviewTwr ?? null
  const baseCurrency: CurrencyCode = overview?.baseCurrency ?? settings?.baseCurrency ?? 'CNY'
  const displayFxMissing = Boolean(overview?.displayFxMissing)
  const requestedDisplayCurrency: DisplayCurrencyCode =
    overview?.displayCurrency ?? displayCurrency
  const shownCurrency: CurrencyCode = displayFxMissing ? baseCurrency : requestedDisplayCurrency
  const displayFxMicros = overview?.displayFxRateMicros ?? FX_SCALE

  const missingFxCurrencies = useMemo(() => {
    const set = new Set<CurrencyCode>([
      ...(overview?.missingFxCurrencies ?? []),
      ...(cashMetrics?.missingFxCurrencies ?? [])
    ])
    return Array.from(set)
  }, [cashMetrics?.missingFxCurrencies, overview?.missingFxCurrencies])

  const handleRefreshBenchmarks = async () => {
    const res = await refreshBenchmarks()
    if (res && res.ok) {
      pushToast({
        tone: res.data.offlineMode ? 'warn' : 'ok',
        title: res.data.offlineMode
          ? t('ov.benchmarkOffline')
          : t('ov.benchmarkSummary', {
              updated: res.data.updatedCount,
              failed: res.data.failedCount
            })
      })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'warn', title: t('ov.benchmarkFailed'), description: res.message })
    }
  }

  const handleJumpToAttribution = () => {
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem(REBALANCE_NEXT_TAB_STORAGE_KEY, 'attribution')
      }
    } catch {
      // Ignore storage access restrictions
    }
    setActiveView('rebalance')
  }

  const handleJumpToXray = () => {
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem(REBALANCE_NEXT_TAB_STORAGE_KEY, 'xray')
      }
    } catch {
      // Ignore storage access restrictions
    }
    navigateToViewTab('rebalance', 'xray')
  }

  const activeShortfalls = useMemo(
    () => (cashMetrics?.accountShortfalls ?? []).filter((s) => s.shortfallMinor > 0),
    [cashMetrics?.accountShortfalls]
  )

  const creditCardFeatureEnabled = settings?.creditCardFeatureEnabled ?? true
  const creditCardRemindersEnabled =
    creditCardFeatureEnabled && (settings?.creditCardRemindersEnabled ?? true)
  const [dismissedCardDueKeys, setDismissedCardDueKeys] = useState<Set<string>>(() =>
    loadDismissedCardDueKeys()
  )
  useEffect(() => {
    const syncDismissed = () => setDismissedCardDueKeys(loadDismissedCardDueKeys())
    if (typeof window === 'undefined') return
    window.addEventListener(CC_DUE_DISMISSED_EVENT, syncDismissed)
    return () => window.removeEventListener(CC_DUE_DISMISSED_EVENT, syncDismissed)
  }, [])

  const dueCreditCardReminders = useMemo(() => {
    if (!creditCardRemindersEnabled) return []
    const todayIso = getTodayIsoInTimezone(new Date(), 'Asia/Shanghai')
    const eligible = computeCardDueReminderItems({
      cards,
      statements,
      statementsRemaining: statementsWithRemaining,
      todayIso
    }).filter((item) => item.hasOverdueStatement || item.cycle.daysUntilDue <= 3 || item.isDueWithinWindow)
    return filterVisibleDueReminderItems(eligible, dismissedCardDueKeys)
  }, [cards, creditCardRemindersEnabled, dismissedCardDueKeys, statements, statementsWithRemaining])

  const handleDismissOverviewCardBanner = () => {
    const keys = dueCreditCardReminders.map((item) =>
      buildCardDueDismissKey(item.card.id, item.cycle.dueDate)
    )
    setDismissedCardDueKeys(persistDismissedCardDueKeys(keys))
  }

  const accountNameById = useMemo(() => {
    const m = new Map<string, string>()
    accounts.forEach((acc, idx) => {
      m.set(acc.id, privacyBlur ? `•••••• #${idx + 1}` : ledgerText(acc.name))
    })
    return m
  }, [accounts, ledgerText, privacyBlur])

  const cardNameById = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of cards) m.set(c.id, `${ledgerText(c.cardName)} (${c.last4})`)
    return m
  }, [cards, ledgerText])

  const obligationNameById = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of recurringObligations) m.set(r.id, ledgerText(r.name))
    return m
  }, [recurringObligations, ledgerText])

  const cardBillsAwaitingAuthoritative =
    statements.some((st) => st.status !== 'paid') &&
    statementsWithRemaining.length === 0 &&
    statementsRemainingStatus !== 'ready'

  const upcomingBills = useMemo(() => {
    const list: Array<{
      id: string
      kind: 'card' | 'obligation'
      label: string
      dueDate: string
      amountMinor: number
      currency: CurrencyCode
      isOverdue: boolean
      statusLabel: string
    }> = []

    // Hardening: Strictly use authoritative statementsWithRemaining (NEVER fall back to raw statementTotalMinor)
    if (statementsRemainingStatus === 'ready' || statementsWithRemaining.length > 0) {
      const openUnbilledMap = new Map(statements.map((s) => [s.id, s.unbilledAmountMinor]))
      for (const st of statementsWithRemaining) {
        if (st.status === 'paid') continue
        const billAmountMinor =
          st.status === 'open'
            ? (openUnbilledMap.get(st.statementId) ?? st.remainingMinor)
            : st.remainingMinor
        if (billAmountMinor <= 0) continue
        list.push({
          id: st.statementId,
          kind: 'card',
          label: `${cardNameById.get(st.cardId) ?? t('ov.cardBill')} · ${st.cycleKey}`,
          dueDate: st.dueDate,
          amountMinor: billAmountMinor,
          currency: st.currency,
          isOverdue: st.isOverdue || st.status === 'overdue',
          statusLabel:
            st.status === 'overdue'
              ? t('ov.overdue')
              : st.status === 'partial'
                ? t('ov.cardPartial')
                : st.status === 'open'
                  ? t('ov.unbilled')
                  : t('ov.cardDue')
        })
      }
    }

    for (const inst of obligationInstances) {
      if (inst.status === 'paid' || inst.status === 'skipped') continue
      if (inst.status === 'partial' && typeof inst.remainingMinor !== 'number') continue
      const remainingMinor = inst.remainingMinor ?? inst.expectedAmountMinor
      if (remainingMinor <= 0) continue
      list.push({
        id: inst.id,
        kind: 'obligation',
        label: `${obligationNameById.get(inst.obligationId) ?? t('ov.recurringBill')} · ${inst.cycleKey}`,
        dueDate: inst.dueDate,
        amountMinor: remainingMinor,
        currency: inst.currency,
        isOverdue: inst.status === 'overdue',
        statusLabel:
          inst.status === 'overdue'
            ? t('ov.overdue')
            : inst.status === 'partial'
              ? t('ov.billPartial')
              : inst.status === 'due'
                ? t('ov.dueToday')
                : t('ov.billDue')
      })
    }

    return list.sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 6)
  }, [
    cardNameById,
    obligationInstances,
    obligationNameById,
    statements,
    statementsRemainingStatus,
    statementsWithRemaining,
    t
  ])

  const fxRateMap = useMemo(() => {
    const map = new Map<string, FxRateRecord>()
    for (const rate of fxRates) {
      map.set(rate.pair, rate)
    }
    return map
  }, [fxRates])

  const reserveWindowDays = settings?.obligationReserveWindowDays ?? 30

  const investableCashBreakdown = useMemo(() => {
    const asOfDate = overview?.asOf
      ? overview.asOf.slice(0, 10)
      : getTodayIsoInTimezone(new Date(), 'Asia/Shanghai')
    const windowEndDate = addDaysIso(asOfDate, Math.max(0, Math.trunc(reserveWindowDays)))

    let totalCashBaseMinor = 0
    let frozenCashBaseMinor = 0
    const liquidBalances = cashBalances.filter((b) => b.isLiquidCash)
    if (liquidBalances.length > 0) {
      for (const bal of liquidBalances) {
        const rate = resolveFxRateMicros(bal.currency, baseCurrency, fxRateMap)
        if (bal.currency !== baseCurrency && rate === null) continue
        totalCashBaseMinor += convertMinorCurrency(
          bal.totalMinor,
          bal.currency,
          baseCurrency,
          rate ?? FX_SCALE
        )
        frozenCashBaseMinor += convertMinorCurrency(
          bal.frozenMinor,
          bal.currency,
          baseCurrency,
          rate ?? FX_SCALE
        )
      }
    } else if (overview) {
      totalCashBaseMinor = overview.cashTotalBaseMinor
      frozenCashBaseMinor = overview.cashFrozenBaseMinor
    }

    let unpaidCardStatementsBaseMinor = 0
    for (const stmt of statementsWithRemaining) {
      if (stmt.remainingMinor <= 0) continue
      const isOverdue = stmt.isOverdue || stmt.dueDate < asOfDate
      if (!isOverdue && stmt.dueDate > windowEndDate) continue
      const rate = resolveFxRateMicros(stmt.currency, baseCurrency, fxRateMap)
      if (stmt.currency !== baseCurrency && rate === null) continue
      unpaidCardStatementsBaseMinor += convertMinorCurrency(
        stmt.remainingMinor,
        stmt.currency,
        baseCurrency,
        rate ?? FX_SCALE
      )
    }

    const obligationById = new Map(recurringObligations.map((r) => [r.id, r]))
    let otherMandatoryBaseMinor = 0
    for (const inst of obligationInstances) {
      if (inst.status === 'skipped' || inst.status === 'paid') continue
      const tpl = obligationById.get(inst.obligationId)
      if (!tpl || tpl.kind !== 'other_mandatory') continue
      const remaining = inst.remainingMinor ?? inst.expectedAmountMinor
      if (remaining <= 0) continue
      const isOverdue = inst.dueDate < asOfDate
      if (!isOverdue && inst.dueDate > windowEndDate) continue
      const rate = resolveFxRateMicros(inst.currency, baseCurrency, fxRateMap)
      if (inst.currency !== baseCurrency && rate === null) continue
      otherMandatoryBaseMinor += convertMinorCurrency(
        remaining,
        inst.currency,
        baseCurrency,
        rate ?? FX_SCALE
      )
    }

    const totalReservedBaseMinor =
      cashMetrics?.mandatoryReservedBaseMinorNullable ??
      cashMetrics?.totalMandatoryReservedBaseMinor ??
      0

    // Fallback for partial/mock states where cashMetrics is populated without detailed bill lists
    if (
      totalReservedBaseMinor > 0 &&
      unpaidCardStatementsBaseMinor === 0 &&
      otherMandatoryBaseMinor === 0 &&
      statementsWithRemaining.length === 0 &&
      obligationInstances.length === 0
    ) {
      const cardCap = Math.max(0, overview?.creditCardDebtBaseMinor ?? 0)
      unpaidCardStatementsBaseMinor = Math.min(totalReservedBaseMinor, cardCap)
      otherMandatoryBaseMinor = Math.max(0, totalReservedBaseMinor - unpaidCardStatementsBaseMinor)
    }

    return {
      totalCashBaseMinor,
      frozenCashBaseMinor,
      unpaidCardStatementsBaseMinor,
      otherMandatoryBaseMinor
    }
  }, [
    baseCurrency,
    cashBalances,
    cashMetrics?.mandatoryReservedBaseMinorNullable,
    cashMetrics?.totalMandatoryReservedBaseMinor,
    fxRateMap,
    obligationInstances,
    overview,
    recurringObligations,
    reserveWindowDays,
    statementsWithRemaining
  ])

  const unreadAlerts = useMemo(
    () => alertEvents.filter((e) => e.status === 'unread').slice(0, 5),
    [alertEvents]
  )

  const builtinBenchmarks = useMemo(
    () => benchmarks.filter((b) => b.isBuiltin && b.active).map((b) => localizeBenchmark(b, locale)),
    [benchmarks, locale]
  )
  const customBenchmarks = useMemo(
    () => benchmarks.filter((b) => !b.isBuiltin && b.active),
    [benchmarks]
  )
  const selectedBenchmark = builtinBenchmarks.find((b) => b.id === selectedBenchmarkId)
  const benchmarkName = selectedBenchmark?.name ?? benchmarkComparison?.benchmarkName ?? ''

  const periodSlice = useMemo(
    () => sliceTwrPointsForPeriod(effectiveTwr?.points ?? [], timeframe, periodOffset),
    [effectiveTwr?.points, periodOffset, timeframe]
  )

  const chartData = useMemo(() => {
    const rawPoints = effectiveTwr?.points ?? []
    const sliced = periodSlice.points
    const firstNavUnit = sliced.find((p) => p.navUnit !== null && p.navUnit > 0)?.navUnit ?? 1

    const bmPointMap = new Map(
      (selectedBenchmarkId && benchmarkComparison?.benchmarkId === selectedBenchmarkId
        ? benchmarkComparison.points
        : []
      ).map((pt) => [pt.date, pt])
    )

    const bmStartAnchor =
      benchmarkComparison?.commonStartDate != null
        ? rawPoints.find(
            (p) => p.snapshotDate === benchmarkComparison.commonStartDate && p.navUnit !== null
          )?.navUnit ?? 1
        : 1

    return sliced.map((pt) => {
      const displayValMinor =
        displayFxMissing || baseCurrency === requestedDisplayCurrency
          ? pt.netWorthBaseMinor
          : convertMinorCurrency(
              pt.netWorthBaseMinor,
              baseCurrency,
              requestedDisplayCurrency,
              displayFxMicros
            )
      const factor = currencyMinorFactor(shownCurrency)
      const bmPt = bmPointMap.get(pt.snapshotDate)

      const navVal = pt.navUnit !== null ? Number(pt.navUnit.toFixed(4)) : null
      const navReturnPct =
        pt.navUnit !== null
          ? Number((((periodOffset > 0 ? pt.navUnit / firstNavUnit : pt.navUnit) - 1) * 100).toFixed(2))
          : null
      const benchmarkNavVal =
        bmPt && bmPt.benchmarkNav !== null
          ? Number((bmPt.benchmarkNav * bmStartAnchor).toFixed(4))
          : null
      const benchmarkReturnPct =
        benchmarkNavVal !== null ? Number(((benchmarkNavVal - 1) * 100).toFixed(2)) : null

      return {
        date: pt.snapshotDate,
        shortDate: formatDate(locale, pt.snapshotDate, { month: 'short', day: 'numeric' }),
        nav: navVal,
        navReturnPct,
        benchmarkNav: benchmarkNavVal,
        benchmarkReturnPct,
        benchmarkRelNav: bmPt?.benchmarkNav ?? null,
        benchmarkExcessBps: bmPt?.excessBps ?? null,
        dailyReturn: pt.dailyReturn,
        valueMajor: pt.breakReason ? null : displayValMinor / factor,
        netWorthDisplay: formatMoney(displayValMinor, shownCurrency),
        bodCashflowDisplay: formatConvertedMoney(
          pt.bodExternalCashflowBaseMinor,
          baseCurrency,
          requestedDisplayCurrency,
          displayFxMicros,
          { showSign: true, displayFxMissing }
        ),
        breakReason: pt.breakReason
      }
    })
  }, [
    baseCurrency,
    benchmarkComparison,
    displayFxMicros,
    displayFxMissing,
    effectiveTwr?.points,
    locale,
    periodOffset,
    periodSlice.points,
    requestedDisplayCurrency,
    selectedBenchmarkId,
    shownCurrency
  ])

  // Core Holdings rows for Row 3 table (top 10 filtered)
  const coreHoldingsData = useMemo(() => {
    const totalAssetDenom = Math.max(
      1,
      overview?.totalAssetsBaseMinor ??
        positions.reduce((acc, p) => acc + Math.max(0, p.marketValueBaseMinor ?? 0), 0)
    )

    if (holdingFilter === 'cash') {
      const cashPos = positions.filter((p) => p.asset.assetClass === 'cash')
      const cashRows = cashBalances
        .filter((cb) => {
          if (viewScope === 'investment' && !cb.includeInInvestment) return false
          if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && cb.groupId !== groupScopeKey) return false
          return cb.totalMinor > 0
        })
        .map((cb) => {
          const rate = resolveFxRateMicros(cb.currency, baseCurrency, fxRateMap)
          const valueBaseMinor =
            cb.currency === baseCurrency || rate !== null
              ? convertMinorCurrency(cb.totalMinor, cb.currency, baseCurrency, rate ?? FX_SCALE)
              : null
          return {
            kind: 'cash' as const,
            id: `cash:${cb.accountId}:${cb.currency}`,
            symbol: cb.currency,
            name: accountNameById.get(cb.accountId) ?? (privacyBlur ? '••••••' : cb.accountId),
            classLabel: assetLabels.cash,
            valueBaseMinor,
            nativeDisplay: formatMoney(cb.totalMinor, cb.currency),
            weightRatio: valueBaseMinor !== null ? valueBaseMinor / totalAssetDenom : null,
            pnlBaseMinor: 0,
            returnRatio: null as number | null,
            recentPriceSeries: undefined as readonly number[] | undefined,
            assetId: null as string | null
          }
        })
        .sort((a, b) => (b.valueBaseMinor ?? 0) - (a.valueBaseMinor ?? 0))

      const posRows = cashPos.map((pos) => ({
        kind: 'position' as const,
        id: pos.assetId,
        symbol: pos.asset.symbol,
        name: ledgerText(pos.asset.name),
        classLabel: assetLabels[pos.asset.assetClass] ?? pos.asset.assetClass,
        valueBaseMinor: pos.marketValueBaseMinor,
        nativeDisplay:
          pos.marketValueMinor !== null
            ? formatMoney(pos.marketValueMinor, pos.asset.currency)
            : null,
        weightRatio:
          pos.marketValueBaseMinor !== null ? pos.marketValueBaseMinor / totalAssetDenom : null,
        pnlBaseMinor: pos.totalNetPnlBaseMinor,
        returnRatio: pos.returnRatio,
        recentPriceSeries: pos.recentPriceSeries,
        assetId: pos.assetId
      }))

      return [...posRows, ...cashRows].slice(0, 10)
    }

    const filtered = positions.filter((pos) => {
      if (holdingFilter === 'equity') return EQUITY_CLASSES.has(pos.asset.assetClass)
      if (holdingFilter === 'fixed_income') return FIXED_INCOME_CLASSES.has(pos.asset.assetClass)
      return true
    })

    return [...filtered]
      .sort((a, b) => (b.marketValueBaseMinor ?? 0) - (a.marketValueBaseMinor ?? 0))
      .slice(0, 10)
      .map((pos) => ({
        kind: 'position' as const,
        id: pos.assetId,
        symbol: pos.asset.symbol,
        name: ledgerText(pos.asset.name),
        classLabel: assetLabels[pos.asset.assetClass] ?? pos.asset.assetClass,
        valueBaseMinor: pos.marketValueBaseMinor,
        nativeDisplay:
          pos.marketValueMinor !== null
            ? formatMoney(pos.marketValueMinor, pos.asset.currency)
            : null,
        weightRatio:
          pos.marketValueBaseMinor !== null ? pos.marketValueBaseMinor / totalAssetDenom : null,
        pnlBaseMinor: pos.totalNetPnlBaseMinor,
        returnRatio: pos.returnRatio,
        recentPriceSeries: pos.recentPriceSeries,
        assetId: pos.assetId
      }))
  }, [
    accountNameById,
    assetLabels,
    baseCurrency,
    cashBalances,
    fxRateMap,
    groupScopeKey,
    holdingFilter,
    ledgerText,
    overview?.totalAssetsBaseMinor,
    positions,
    privacyBlur,
    viewScope
  ])

  const [valuationMarketFilter, setValuationMarketFilter] = useState<
    'all' | 'qdii' | 'us_direct' | 'other'
  >('all')
  const [overnightQuotes, setOvernightQuotes] = useState<OvernightQuotesBundle | null>(null)

  useEffect(() => {
    if (isSecurityBlocked(security) || positions.length === 0) return
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.fetchOvernightQuotes) return
    let cancelled = false
    void r5
      .fetchOvernightQuotes({ symbols: ['QQQ', 'SPY'] })
      .then((res) => {
        if (!cancelled && res && res.ok && res.data) {
          setOvernightQuotes(res.data)
        }
      })
      .catch(() => {
        // Honest fallback: keep null
      })
    return () => {
      cancelled = true
    }
  }, [security, positions.length])

  const valuationPreviewRows = useMemo(() => {
    return positions
      .filter((p) => p.quantityScaled > 0)
      .map((p) => {
        const market = p.asset.market
        const isQdiiOrFund = market === 'CN_OTC_FUND' || p.asset.assetClass === 'mutual_fund'
        const isUsDirect = market === 'US'
        const bucket: 'qdii' | 'us_direct' | 'other' = isQdiiOrFund
          ? 'qdii'
          : isUsDirect
            ? 'us_direct'
            : 'other'
        return {
          assetId: p.assetId,
          symbol: p.asset.symbol,
          name: p.asset.name,
          market,
          currency: p.asset.currency,
          bucket,
          marketValueBaseMinor: p.marketValueBaseMinor,
          returnRatio: p.returnRatio,
          hasPrice: p.marketPriceScaled !== null && p.marketPriceScaled > 0,
          missingPrice: p.missingPrice,
          priceSource: p.priceSource,
          priceType: p.priceType ?? null,
          isStale: p.isStale === true,
          quoteAt: p.quoteAt,
          navDate: p.navDate,
          isManualOverride: p.isManualOverride
        }
      })
      .sort((a, b) => (b.marketValueBaseMinor ?? 0) - (a.marketValueBaseMinor ?? 0))
  }, [positions])

  const filteredValuationRows = useMemo(() => {
    if (valuationMarketFilter === 'all') return valuationPreviewRows.slice(0, 6)
    return valuationPreviewRows.filter((r) => r.bucket === valuationMarketFilter).slice(0, 6)
  }, [valuationMarketFilter, valuationPreviewRows])

  const valuationCoverage = useMemo(() => {
    const total = valuationPreviewRows.length
    const covered = valuationPreviewRows.filter((r) => r.hasPrice).length
    return { covered, total }
  }, [valuationPreviewRows])

  const effectiveModuleOrder = useMemo(() => {
    const hiddenSet = new Set(uiPreferences.hiddenOverviewModules ?? [])
    const configured =
      Array.isArray(uiPreferences.overviewModuleOrder) && uiPreferences.overviewModuleOrder.length > 0
        ? uiPreferences.overviewModuleOrder
        : [...DEFAULT_OVERVIEW_MODULE_ORDER]
    const known = new Set<string>(DEFAULT_OVERVIEW_MODULE_ORDER)
    const deduped: string[] = []
    for (const id of configured) {
      if (known.has(id) && !deduped.includes(id) && !hiddenSet.has(id)) {
        deduped.push(id)
      }
    }
    return deduped
  }, [uiPreferences.hiddenOverviewModules, uiPreferences.overviewModuleOrder])

  const handleRecordTodaySnapshot = async () => {
    if (creatingSnapshot) return
    setCreatingSnapshot(true)
    const res = await runEpochGuarded(
      (api) => api.createSnapshot(),
      (snapshots) => {
        const matchedCount = Array.isArray(snapshots)
          ? snapshots.filter(
              (s) => s.scope === viewScope && s.groupScopeKey === groupScopeKey
            ).length
          : 0
        const recordedCount = Array.isArray(snapshots) ? snapshots.length : 0
        if (matchedCount > 0) {
          pushToast({
            tone: 'ok',
            title: isSimpleMode
              ? t('ov.simple.snapshotSaved', {
                  defaultValue: 'Today’s snapshot was saved and your return curve was updated.'
                })
              : t('ov.snapshotSaved')
          })
        } else if (recordedCount > 0) {
          pushToast({ tone: 'warn', title: t('ov.snapshotScopeUnavailable') })
        } else {
          pushToast({ tone: 'warn', title: t('ov.snapshotEmpty') })
        }
      }
    )
    setCreatingSnapshot(false)
    if (res && res.ok) {
      bumpSnapshotRevision()
      await loadOverview()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('ov.snapshotFailed'), description: res.message })
    }
  }

  // State 1 (B06): Zero Accounts — Calm, single-focus starter canvas (zero AI wall, zero fabricated cards)
  if (!loadingOverview && activeProfile === 'real' && accounts.length === 0 && positions.length === 0) {
    return (
      <div className="fv-page-container flex h-full flex-col justify-center px-4 py-8 lg:px-6 2xl:px-8">
        <section
          data-testid="empty-real-onboarding"
          className="fv-panel mx-auto w-full max-w-[820px] space-y-5 p-6 sm:p-7"
        >
          <div className="flex flex-col gap-2 text-center sm:text-left">
            <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
              <Badge tone="neutral">
                <ShieldCheck size={11.5} strokeWidth={1.9} />
                <span>{t('ov.onboardingLocalOnly', { defaultValue: '100% Local-First Ledger' })}</span>
              </Badge>
            </div>
            <h1
              className="m-0 text-[22px] font-semibold tracking-[-0.02em]"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('v1:progressive.zeroAccountsTitle')}
            </h1>
            <p className="m-0 text-[13.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              {t('v1:progressive.zeroAccountsDesc')}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <button
              type="button"
              data-testid="onboarding-add-holding-btn"
              onClick={() => openModal('quick_transaction', { eventType: 'OPENING_POSITION' })}
              className="group flex flex-col items-start justify-between gap-3 rounded-[10px] border p-4 text-left transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)'
              }}
            >
              <span
                className="flex h-9 w-9 items-center justify-center rounded-[8px] border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--accent)'
                }}
              >
                <Layers size={17} strokeWidth={1.85} />
              </span>
              <div className="space-y-1">
                <div className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:progressive.quickAddHolding')}
                </div>
                <div className="text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  {t('v1:symbolSearch.entryModeOpeningHint')}
                </div>
              </div>
              <span
                className="inline-flex items-center gap-1 text-[12px] font-semibold"
                style={{ color: 'var(--accent)' }}
              >
                <span>{t('v1:progressive.quickAddHolding')}</span>
                <ArrowRight size={13} strokeWidth={2} />
              </span>
            </button>

            <button
              type="button"
              data-testid="onboarding-import-btn"
              onClick={() => openModal('csv_import')}
              className="group flex flex-col items-start justify-between gap-3 rounded-[10px] border p-4 text-left transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <span
                className="flex h-9 w-9 items-center justify-center rounded-[8px] border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--accent)'
                }}
              >
                <Upload size={17} strokeWidth={1.85} />
              </span>
              <div className="space-y-1">
                <div className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('ov.onboardingImportTitle', {
                    defaultValue: 'Import Broker Statement / Screenshot'
                  })}
                </div>
                <div className="text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  {t('ov.onboardingImportHint', {
                    defaultValue:
                      'Batch-import broker CSV/clipboard exports or parse holding screenshots with OCR.'
                  })}
                </div>
              </div>
              <span
                className="inline-flex items-center gap-1 text-[12px] font-medium"
                style={{ color: 'var(--ink-primary)' }}
              >
                <span>{t('ov.importCsv')}</span>
                <ArrowRight size={13} strokeWidth={2} />
              </span>
            </button>

            <button
              type="button"
              data-testid="onboarding-manual-btn"
              onClick={() => openModal('quick_transaction', { eventType: 'BUY' })}
              className="group flex flex-col items-start justify-between gap-3 rounded-[10px] border p-4 text-left transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <span
                className="flex h-9 w-9 items-center justify-center rounded-[8px] border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--accent)'
                }}
              >
                <Plus size={17} strokeWidth={2} />
              </span>
              <div className="space-y-1">
                <div className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:progressive.quickRecordTrade')}
                </div>
                <div className="text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  {t('v1:symbolSearch.entryModeTradeHint')}
                </div>
              </div>
              <span
                className="inline-flex items-center gap-1 text-[12px] font-medium"
                style={{ color: 'var(--ink-primary)' }}
              >
                <span>{t('ov.firstEntry')}</span>
                <ArrowRight size={13} strokeWidth={2} />
              </span>
            </button>
          </div>
        </section>
      </div>
    )
  }

  // State 2 (B06): Accounts Exist, Zero Holdings — Focused prompt to add first holding
  if (
    !loadingOverview &&
    activeProfile === 'real' &&
    accounts.length > 0 &&
    positions.length === 0 &&
    overview !== null &&
    overview.totalAssetsBaseMinor === 0
  ) {
    return (
      <div className="fv-page-container flex h-full flex-col justify-center px-4 py-8 lg:px-6 2xl:px-8">
        <section
          data-testid="empty-holdings-progressive-state"
          className="fv-panel mx-auto w-full max-w-[680px] space-y-4 p-6"
        >
          <div className="space-y-1.5">
            <h1 className="m-0 text-[20px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('v1:progressive.zeroHoldingsTitle')}
            </h1>
            <p className="m-0 text-[13.5px]" style={{ color: 'var(--ink-secondary)' }}>
              {t('v1:progressive.zeroHoldingsDesc')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              data-testid="zero-holdings-add-opening-btn"
              onClick={() => openModal('quick_transaction', { eventType: 'OPENING_POSITION' })}
              className="fv-btn fv-btn-primary"
            >
              <Layers size={14} strokeWidth={2} />
              <span>{t('v1:progressive.quickAddHolding')}</span>
            </button>
            <button
              type="button"
              data-testid="zero-holdings-add-trade-btn"
              onClick={() => openModal('quick_transaction', { eventType: 'BUY' })}
              className="fv-btn"
            >
              <Plus size={14} strokeWidth={2} />
              <span>{t('v1:progressive.quickRecordTrade')}</span>
            </button>
            <button
              type="button"
              onClick={() => openModal('csv_import')}
              className="fv-btn"
            >
              <Upload size={14} strokeWidth={1.85} />
              <span>{t('v1:progressive.quickImportCsv')}</span>
            </button>
          </div>
        </section>
      </div>
    )
  }

  // Constructive Empty State when user has no ledger records yet
  if (!loadingOverview && accounts.length === 0 && assets.length === 0) {
    return (
      <div className="fv-page-container flex h-full flex-col justify-center px-4 py-8 lg:px-6 2xl:px-8">
        <EmptyState
          icon={<Wallet size={22} strokeWidth={1.75} />}
          title={t('ov.welcome')}
          description={t('ov.empty')}
          action={
            <button
              type="button"
              onClick={() => openModal('quick_transaction')}
              className="fv-btn fv-btn-primary"
            >
              <Plus size={14} strokeWidth={2} />
              <span>{t('ov.firstEntry')}</span>
            </button>
          }
          secondaryAction={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => openModal('csv_import')}
                className="fv-btn"
              >
                <Upload size={13.5} strokeWidth={1.75} />
                <span>{t('ov.importCsv')}</span>
              </button>
              <button
                type="button"
                onClick={() => openModal('backup')}
                className="fv-btn"
              >
                <Wallet size={13.5} strokeWidth={1.75} />
                <span>{t('v1:overview.restoreGsbackup')}</span>
              </button>
            </div>
          }
        />
      </div>
    )
  }

  const headlineBaseMinor =
    viewScope === 'net_worth'
      ? (overview?.netWorthBaseMinor ?? 0)
      : (overview?.totalAssetsBaseMinor ?? 0)

  const dailyMinor = scopedOverview?.dailyChangeBaseMinor ?? null
  const dailyIsUp = dailyMinor !== null && dailyMinor > 0
  const dailyIsDown = dailyMinor !== null && dailyMinor < 0
  const overviewMeta = scopedOverview as OverviewSummaryWithDailyMeta | null
  const twrPointsForDaily = effectiveTwr?.points ?? []
  const latestSnapDate =
    twrPointsForDaily.length >= 1
      ? twrPointsForDaily[twrPointsForDaily.length - 1].snapshotDate
      : null
  const prevSnapDate =
    twrPointsForDaily.length >= 2
      ? twrPointsForDaily[twrPointsForDaily.length - 2].snapshotDate
      : null
  const overviewAsOfDate = scopedOverview?.asOf ? scopedOverview.asOf.slice(0, 10) : null
  const dailyChangeToDate = overviewMeta?.dailyChangeToDate ?? latestSnapDate
  const dailyChangeFromDate = overviewMeta?.dailyChangeFromDate ?? prevSnapDate
  const dailyChangeIsStale =
    dailyMinor !== null &&
    (overviewMeta?.dailyChangeIsStale === true ||
      Boolean(dailyChangeToDate && overviewAsOfDate && dailyChangeToDate !== overviewAsOfDate))

  const attr = overview?.attribution ?? {
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    interestBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    totalNetPnlBaseMinor: 0
  }

  const attributionRows = [
    { key: 'price', label: t('ov.price'), minor: attr.pricePnlBaseMinor },
    { key: 'fx', label: t('ov.fx'), minor: attr.fxPnlBaseMinor },
    { key: 'div', label: t('ov.dividends'), minor: attr.dividendBaseMinor },
    { key: 'interest', label: t('ov.interest'), minor: attr.interestBaseMinor ?? 0 },
    { key: 'fee', label: t('ov.fees'), minor: -attr.uncapitalizedFeeBaseMinor }
  ]
  const maxAttrAbs = Math.max(1, ...attributionRows.map((r) => Math.abs(r.minor)))

  // Row 2 Right 32% Annual Attribution 4-bar data (prefer annualAttributionReport when loaded)
  const attrDiag = annualAttributionReport as AnnualAttributionDiagnostics | null
  const hasMatchingAnnualAttr =
    attrDiag != null &&
    (attrLoadedScopeKey === null || attrLoadedScopeKey === activeAttrScopeKey)
  const annualValuationIncomplete = hasMatchingAnnualAttr && attrDiag.valuationIncomplete === true
  const annualEconomicallyUnexplained =
    hasMatchingAnnualAttr &&
    (attrDiag.economicallyExplained === false || attrDiag.reconcilesExactly === false)
  const annualCleanlyReconciled =
    hasMatchingAnnualAttr &&
    attrDiag.reconcilesExactly === true &&
    !annualValuationIncomplete &&
    attrDiag.economicallyExplained !== false

  const miniAttrBars = [
    {
      key: 'marketPrice',
      label: t('ov.attrMarketPrice', { defaultValue: 'Market Price' }),
      minor: hasMatchingAnnualAttr ? attrDiag.marketPriceContributionMinor : attr.pricePnlBaseMinor,
      positiveColor: 'var(--pnl-up)',
      negativeColor: 'var(--pnl-down)'
    },
    {
      key: 'divInterest',
      label: t('ov.attrDivInterest', { defaultValue: 'Dividends & Interest' }),
      minor: hasMatchingAnnualAttr
        ? attrDiag.dividendInterestMinor
        : attr.dividendBaseMinor + (attr.interestBaseMinor ?? 0),
      positiveColor: 'var(--chart-primary, var(--accent))',
      negativeColor: 'var(--pnl-down)'
    },
    {
      key: 'fx',
      label: t('ov.attrFx', { defaultValue: 'FX Impact' }),
      minor: hasMatchingAnnualAttr ? attrDiag.fxCurrencyContributionMinor : attr.fxPnlBaseMinor,
      positiveColor: 'var(--pnl-up)',
      negativeColor: 'var(--pnl-down)'
    },
    {
      key: 'feesTax',
      label: t('ov.attrFeesTax', { defaultValue: 'Fees & Tax' }),
      minor: hasMatchingAnnualAttr
        ? attrDiag.feesAndWithholdingTaxMinor
        : -attr.uncapitalizedFeeBaseMinor,
      positiveColor: 'var(--pnl-up)',
      negativeColor: 'var(--pnl-down)'
    }
  ]
  const maxMiniAttrAbs = Math.max(1, ...miniAttrBars.map((b) => Math.abs(b.minor)))
  const miniAttrTotalMinor = hasMatchingAnnualAttr
    ? attrDiag.totalGainMinor
    : attr.totalNetPnlBaseMinor
  const miniAttrCurrency: CurrencyCode = hasMatchingAnnualAttr
    ? attrDiag.baseCurrency
    : baseCurrency

  const obligationFxIncomplete =
    cashMetrics != null &&
    (cashMetrics.obligationFxComplete === false ||
      (cashMetrics.missingObligationFxCurrencies?.length ?? 0) > 0 ||
      (cashMetrics.staleObligationFxCurrencies?.length ?? 0) > 0)

  const cashMissingFxCurrencies = cashMetrics?.missingFxCurrencies ?? []
  const cashFxPartial = cashMissingFxCurrencies.length > 0 || displayFxMissing

  const personalInvestableBaseMinor =
    cashMetrics == null || obligationFxIncomplete
      ? null
      : (cashMetrics.personalRealInvestableBaseMinor ??
        cashMetrics.familyRealInvestableBaseMinor ??
        null)

  const mandatoryReservedBaseMinor =
    cashMetrics?.mandatoryReservedBaseMinorNullable ??
    cashMetrics?.totalMandatoryReservedBaseMinor ??
    0

  const maxDrawdownDisplay =
    effectiveTwr?.maxDrawdown !== null && effectiveTwr?.maxDrawdown !== undefined
      ? (() => {
          const pct = Math.abs(effectiveTwr.maxDrawdown) * 100
          return pct < 0.005 ? '0.00%' : `-${pct.toFixed(2)}%`
        })()
      : '--'

  const timeframeLabel = (tf: OverviewTimeframe): string => {
    if (tf === '1W') return t('ov.range1W', { defaultValue: '1W' })
    if (tf === 'YTD') return t('ov.rangeYTD', { defaultValue: 'YTD' })
    return t(`ov.range${tf}`)
  }

  const useSimplePctAxis = isSimpleMode && chartMode === 'nav'

  const qdiiEstimatesModule = (
    <section
      data-testid="overview-qdii-estimates-module"
      className="fv-panel flex flex-col gap-2.5 px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', key: 'v1:r5b23.overviewR5.filterAll' },
              { id: 'qdii', key: 'v1:r5b23.overviewR5.filterQdii' },
              { id: 'us_direct', key: 'v1:r5b23.overviewR5.filterUsDirect' },
              { id: 'other', key: 'v1:r5b23.overviewR5.filterOther' }
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`overview-val-filter-${tab.id}`}
              aria-pressed={valuationMarketFilter === tab.id}
              onClick={() => setValuationMarketFilter(tab.id)}
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors"
              style={{
                backgroundColor:
                  valuationMarketFilter === tab.id ? 'var(--accent-soft)' : 'transparent',
                color:
                  valuationMarketFilter === tab.id ? 'var(--accent)' : 'var(--ink-muted)'
              }}
            >
              {t(tab.key)}
            </button>
          ))}
        </div>

        <button
          type="button"
          data-testid="overview-quick-add-fund-btn"
          onClick={() => openModal('find_fund', { initialTab: 'search' })}
          className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
        >
          <Plus size={12.5} strokeWidth={2} />
          <span>{t('v1:r5b23.overviewR5.addFundQuickBtn')}</span>
        </button>
      </div>

      {filteredValuationRows.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {filteredValuationRows.map((row) => (
            <button
              key={row.assetId}
              type="button"
              data-testid={`overview-val-row-${row.symbol}`}
              onClick={() =>
                openInstrumentDossier({
                  assetId: row.assetId,
                  symbol: row.symbol,
                  market: row.market,
                  currency: row.currency
                })
              }
              className="flex items-center justify-between gap-2 rounded-[8px] border px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="min-w-0">
                <div className="truncate text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {ledgerText(row.name)}
                </div>
                <div className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {row.symbol}
                  {!row.missingPrice ? (
                    <span className="ml-1.5 font-sans">
                      ·{' '}
                      {
                        formatQuoteFreshnessLabel(
                          {
                            source: row.priceSource,
                            asOfIso: row.quoteAt ?? row.navDate,
                            isManualOverride: row.isManualOverride,
                            priceType: row.priceType ?? null,
                            stale: row.isStale === true
                          },
                          locale
                        ).combinedLabel
                      }
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="shrink-0 text-right font-mono tabular-nums">
                <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {row.marketValueBaseMinor !== null ? (
                    <MaskedValue
                      value={formatConvertedMoney(
                        row.marketValueBaseMinor,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                    />
                  ) : (
                    '--'
                  )}
                </div>
                <div
                  className="text-[10.5px]"
                  style={{
                    color:
                      row.returnRatio === null
                        ? 'var(--ink-muted)'
                        : row.returnRatio > 0
                          ? 'var(--pnl-up)'
                          : row.returnRatio < 0
                            ? 'var(--pnl-down)'
                            : 'var(--ink-secondary)'
                  }}
                >
                  {formatPct(row.returnRatio, true)}
                </div>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
          {t('ov.coreHoldingsEmpty', { defaultValue: 'No holdings match this filter.' })}
        </div>
      )}
    </section>
  )

  const heroModule = (
    <section
      data-testid="overview-valuation-hero-card"
      className="fv-panel flex flex-col gap-3 px-4 py-3.5"
    >
      {/* Consolidated Single Hero Strip (Net Worth / Portfolio Value + Session Badge + Investable Cash) */}
      <header
        data-testid="overview-hero-strip"
        className="grid grid-cols-1 gap-3 border-b pb-3 lg:grid-cols-12 lg:items-start"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        {/* Left: Personal Net Worth / Portfolio Value + Inline Daily Change Pill + Clickable Secondary Metrics */}
        <div className="flex flex-col gap-1.5 lg:col-span-8">
          <div className="flex min-h-[20px] flex-wrap items-center gap-2">
            <span
              className="text-[12.5px] font-medium tracking-[0.01em]"
              style={{ color: 'var(--ink-muted)' }}
            >
              {viewScope === 'net_worth' ? t('common:personalNetWorth') : t('ov.portfolioValue')}
            </span>
            <Badge tone="neutral">{shownCurrency}</Badge>
            <Badge tone={valuationCoverage.covered > 0 ? 'accent' : 'neutral'}>
              {overnightQuotes?.quotes[0]
                ? t(`v1:r5b45.session.${overnightQuotes.quotes[0].sessionState}`)
                : valuationCoverage.covered > 0
                  ? t('v1:r5b23.overviewR5.sessionLive')
                  : t('v1:r5b23.overviewR5.sessionPending')}
            </Badge>
            <span className="text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              {t('v1:r5b23.overviewR5.coverageLabel', {
                covered: valuationCoverage.covered,
                total: valuationCoverage.total
              })}
            </span>
            {displayFxMissing ? <Badge tone="warn">{t('ov.fxMissing')}</Badge> : null}
            <button
              type="button"
              data-testid="overview-valuation-privacy-toggle"
              onClick={() => void togglePrivacyBlur()}
              aria-label={privacyBlur ? t('shell:privacy.disable') : t('shell:privacy.enable')}
              className="fv-icon-btn !h-6 !w-6"
            >
              {privacyBlur ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
            <button
              type="button"
              data-testid="overview-hero-details-btn"
              onClick={() => setActiveView('holdings')}
              className="inline-flex items-center gap-0.5 rounded-[5px] px-1.5 py-0.5 text-[11.5px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--accent)' }}
            >
              <span>{t('v1:r7.shell.heroViewDetails')}</span>
              <ArrowRight size={12} strokeWidth={2} />
            </button>
          </div>

          <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1.5">
            <h1
              className="m-0 text-[34px] leading-[1.06] font-semibold tracking-[-0.025em] tabular-nums [overflow-wrap:anywhere] xl:text-[38px]"
              style={{ color: 'var(--ink-primary)' }}
            >
              <MaskedValue
                value={formatConvertedMoney(
                  headlineBaseMinor,
                  baseCurrency,
                  requestedDisplayCurrency,
                  displayFxMicros,
                  { displayFxMissing }
                )}
              />
            </h1>

            {/* Inline Muted PnL Pill (honest stale-date labeling preserved) */}
            <div
              data-testid="overview-daily-change-card"
              data-stale={dailyChangeIsStale ? 'true' : 'false'}
              className="inline-flex flex-wrap items-center gap-2"
            >
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12.5px] font-medium tabular-nums"
                style={{
                  backgroundColor: dailyIsUp
                    ? 'var(--pnl-up-soft)'
                    : dailyIsDown
                      ? 'var(--pnl-down-soft)'
                      : 'var(--bg-subtle)',
                  color: dailyIsUp
                    ? 'var(--pnl-up)'
                    : dailyIsDown
                      ? 'var(--pnl-down)'
                      : 'var(--ink-secondary)'
                }}
              >
                {dailyIsUp ? (
                  <TrendingUp size={13} strokeWidth={2} />
                ) : dailyIsDown ? (
                  <TrendingDown size={13} strokeWidth={2} />
                ) : null}
                <MaskedValue
                  value={
                    dailyMinor === null
                      ? '--'
                      : formatConvertedMoney(
                          dailyMinor,
                          baseCurrency,
                          requestedDisplayCurrency,
                          displayFxMicros,
                          { showSign: true, displayFxMissing }
                        )
                  }
                />
                <span aria-hidden="true" className="opacity-60">
                  ·
                </span>
                <span>{formatPct(overview?.dailyChangeRatio ?? null, true)}</span>
              </span>

              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {dailyChangeIsStale ? t('ov.latestRecordedChange') : t('ov.dailyChange')}
              </span>
              {dailyChangeIsStale && (dailyChangeFromDate || dailyChangeToDate) ? (
                <span
                  data-testid="overview-daily-change-range"
                  className="text-[11px] tabular-nums"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {dailyChangeFromDate && dailyChangeToDate
                    ? t('ov.dailyChangeRange', {
                        from: dailyChangeFromDate,
                        to: dailyChangeToDate
                      })
                    : t('ov.dailyChangeAsOf', { date: dailyChangeToDate ?? '' })}
                </span>
              ) : null}
            </div>
          </div>

          {/* Quiet Single-Line Secondary Metrics */}
          <div
            className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] tabular-nums"
            style={{ color: 'var(--ink-muted)' }}
          >
            {viewScope === 'net_worth' ? (
              <span className="inline-flex flex-wrap items-center gap-1.5 whitespace-nowrap">
                <button
                  type="button"
                  data-testid="overview-submetric-total-assets"
                  onClick={() => navigateToViewTab('holdings', 'positions')}
                  className="inline-flex items-center gap-1 rounded-[4px] px-1 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span>{t('common:personalTotalAssets')}</span>
                  <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    <MaskedValue
                      value={formatConvertedMoney(
                        overview?.totalAssetsBaseMinor ?? 0,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                    />
                  </span>
                </button>
                <span aria-hidden="true" className="opacity-55">
                  ·
                </span>
                <button
                  type="button"
                  data-testid="overview-submetric-liquid-cash"
                  onClick={() => navigateToViewTab('holdings', 'accounts')}
                  className="inline-flex items-center gap-1 rounded-[4px] px-1 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span>{t('v1:r7.shell.heroLiquidCash')}</span>
                  <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    <MaskedValue
                      value={formatConvertedMoney(
                        Number.isSafeInteger(investableCashBreakdown.totalCashBaseMinor)
                          ? investableCashBreakdown.totalCashBaseMinor
                          : (overview?.cashAvailableBaseMinor ?? 0),
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                    />
                  </span>
                </button>
                <span aria-hidden="true" className="opacity-55">
                  ·
                </span>
                <button
                  type="button"
                  data-testid="overview-submetric-liabilities"
                  onClick={() => navigateToViewTab('plan', 'obligations')}
                  className="inline-flex items-center gap-1 rounded-[4px] px-1 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span>{t('ov.liabilities')}</span>
                  <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    <MaskedValue
                      value={formatConvertedMoney(
                        overview?.totalLiabilitiesBaseMinor ?? 0,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                    />
                  </span>
                </button>
              </span>
            ) : (
              <button
                type="button"
                data-testid="overview-submetric-deployable"
                onClick={() => navigateToViewTab('holdings', 'accounts')}
                className="inline-flex items-center gap-1.5 rounded-[4px] px-1 py-0.5 whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span>{t('ov.deployable')}</span>
                <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  <MaskedValue
                    value={formatConvertedMoney(
                      overview?.cashAvailableBaseMinor ?? 0,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                  />
                </span>
              </button>
            )}

            <span aria-hidden="true" className="opacity-40">
              |
            </span>

            {/* XIRR */}
            <span
              className="inline-flex items-center gap-1 whitespace-nowrap"
              title={
                isSimpleMode
                  ? t('ov.simple.xirrTip', {
                      pro: t('ov.xirrTitle'),
                      defaultValue: `${t('ov.xirrTitle')} — annualized return accounting for cash-flow timing`
                    })
                  : undefined
              }
            >
              <span>
                {isSimpleMode
                  ? t('ov.simple.xirr', { defaultValue: 'Annualized Return' })
                  : t('ov.xirrTitle')}
              </span>
              {overview?.xirr.status === 'ok' && overview.xirr.rate !== null ? (
                <span
                  className="font-semibold"
                  style={{
                    color:
                      overview.xirr.rate > 0
                        ? 'var(--pnl-up)'
                        : overview.xirr.rate < 0
                          ? 'var(--pnl-down)'
                          : 'var(--ink-primary)'
                  }}
                >
                  {formatPct(overview.xirr.rate, true)}
                </span>
              ) : (
                <span
                  className="font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                  title={
                    overview?.xirr.status && overview.xirr.status !== 'ok'
                      ? t(`ov.xirr.${overview.xirr.status}.hint`)
                      : t('ov.xirrPending')
                  }
                >
                  {overview?.xirr.status && overview.xirr.status !== 'ok'
                    ? t(`ov.xirr.${overview.xirr.status}.badge`)
                    : t('ov.xirrUnavailable')}
                </span>
              )}
            </span>

            {/* Max Drawdown */}
            <span
              className="inline-flex items-center gap-1 whitespace-nowrap"
              title={
                isSimpleMode
                  ? t('ov.simple.drawdownTip', {
                      pro: t('ov.drawdown'),
                      defaultValue: `${t('ov.drawdown')} — largest historical peak-to-trough decline`
                    })
                  : undefined
              }
            >
              <span aria-hidden="true" className="mr-0.5 opacity-55">
                ·
              </span>
              <span>
                {isSimpleMode
                  ? t('ov.simple.drawdown', { defaultValue: 'Largest Drop' })
                  : t('ov.drawdown')}
              </span>
              <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {maxDrawdownDisplay}
              </span>
            </span>

            {/* Cumulative TWR */}
            <span
              className="inline-flex items-center gap-1 whitespace-nowrap"
              title={
                isSimpleMode
                  ? t('ov.simple.twrTip', {
                      pro: t('ov.twr'),
                      defaultValue: `${t('ov.twr')} — cumulative return excluding deposits and withdrawals`
                    })
                  : undefined
              }
            >
              <span aria-hidden="true" className="mr-0.5 opacity-55">
                ·
              </span>
              <span>
                {isSimpleMode
                  ? t('ov.simple.twr', { defaultValue: 'Total Return' })
                  : t('ov.twr')}
              </span>
              <span
                className="font-semibold"
                style={{
                  color:
                    (effectiveTwr?.cumulativeTwr ?? 0) > 0
                      ? 'var(--pnl-up)'
                      : (effectiveTwr?.cumulativeTwr ?? 0) < 0
                        ? 'var(--pnl-down)'
                        : 'var(--ink-secondary)'
                }}
              >
                {formatPct(effectiveTwr?.cumulativeTwr ?? null, true)}
              </span>
            </span>

            {/* Quick PnL Breakdown Popover/Expand Trigger */}
            <button
              type="button"
              data-testid="overview-pnl-quick-toggle"
              aria-expanded={pnlQuickOpen}
              onClick={() => setPnlQuickOpen((prev) => !prev)}
              className="inline-flex items-center gap-0.5 rounded-[4px] px-1.5 py-0.5 text-[11.5px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--accent)' }}
            >
              <span>{t('ov.pnlQuickToggle', { defaultValue: 'P&L breakdown' })}</span>
              {pnlQuickOpen ? (
                <ChevronUp size={12} strokeWidth={2} />
              ) : (
                <ChevronDown size={12} strokeWidth={2} />
              )}
            </button>

            {/* Compact Subtle Portfolio Checkup Health Score Pill */}
            <button
              type="button"
              data-testid="overview-xray-score-pill"
              onClick={handleJumpToXray}
              title={t('ov.xrayScorePillHint', {
                defaultValue: 'Open Portfolio Checkup health checks, correlation matrix & fee drag'
              })}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-[1px] text-[11px] font-medium whitespace-nowrap tabular-nums transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor:
                  portfolioXray == null
                    ? 'var(--bg-subtle)'
                    : portfolioXray.score >= 80
                      ? 'var(--status-ok-soft)'
                      : portfolioXray.score >= 55
                        ? 'var(--status-warn-soft)'
                        : 'var(--status-danger-soft)',
                borderColor:
                  portfolioXray == null
                    ? 'var(--border-hairline)'
                    : portfolioXray.score >= 80
                      ? 'var(--status-ok-border)'
                      : portfolioXray.score >= 55
                        ? 'var(--status-warn-border)'
                        : 'var(--status-danger-border)',
                color:
                  portfolioXray == null
                    ? 'var(--ink-secondary)'
                    : portfolioXray.score >= 80
                      ? 'var(--status-ok)'
                      : portfolioXray.score >= 55
                        ? 'var(--status-warn)'
                        : 'var(--status-danger)'
              }}
            >
              <ShieldCheck size={11} strokeWidth={2} />
              <span>
                {portfolioXray != null
                  ? t('ov.xrayScorePill', {
                      score: portfolioXray.score,
                      defaultValue: 'Checkup {{score}}/100'
                    })
                  : t('ov.xrayScorePillPending', { defaultValue: 'Checkup' })}
              </span>
            </button>

            {positions.some((p) => p.missingPrice) ? (
              <button
                type="button"
                data-testid="overview-missing-prices-btn"
                onClick={() => openModal('health_center')}
                className="inline-flex items-center gap-1 rounded-full border px-2 py-[1px] text-[11px] font-medium whitespace-nowrap transition-colors hover:opacity-90"
                style={{
                  backgroundColor: 'var(--status-warn-soft, var(--bg-subtle))',
                  borderColor: 'var(--status-warn-border, var(--border-strong))',
                  color: 'var(--status-warn)'
                }}
              >
                <AlertTriangle size={11} strokeWidth={2} />
                <span>
                  {t('v1:lab11.quotes.viewMissingPricesBtn', {
                    count: positions.filter((p) => p.missingPrice).length
                  })}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              data-testid="overview-health-center-btn"
              onClick={() => openModal('health_center')}
              title={t('ov.healthCenterPillHint', {
                defaultValue: 'Open unified Data & Portfolio Health Center'
              })}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-[1px] text-[11px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-secondary)'
              }}
            >
              <Stethoscope size={11} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('ov.healthCenterPill', { defaultValue: 'Health Center' })}</span>
            </button>
          </div>

          {pnlQuickOpen ? (
            <div
              data-testid="overview-pnl-quick-popover"
              className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-[8px] border px-3.5 py-2 text-[11.5px] tabular-nums"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              {attributionRows.map((row) => (
                <span key={row.key} className="inline-flex items-center gap-1.5">
                  <span style={{ color: 'var(--ink-muted)' }}>{row.label}</span>
                  <span
                    className="font-medium"
                    style={{
                      color:
                        row.minor > 0
                          ? 'var(--pnl-up)'
                          : row.minor < 0
                            ? 'var(--pnl-down)'
                            : 'var(--ink-primary)'
                    }}
                  >
                    <MaskedValue
                      value={formatConvertedMoney(
                        row.minor,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { showSign: true, displayFxMissing }
                      )}
                    />
                  </span>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        {/* Right: Personal Real Investable Cash + Inline Summary + Buffer Badge + Expandable Waterfall */}
        <div
          data-testid="overview-investable-cash-card"
          className="flex flex-col gap-1 lg:col-span-4 lg:items-end lg:text-right"
        >
          <div className="flex min-h-[20px] flex-wrap items-center gap-2 lg:justify-end">
            <span
              className="text-[12.5px] font-medium tracking-[0.01em]"
              style={{ color: 'var(--ink-muted)' }}
              title={
                isSimpleMode
                  ? t('ov.simple.investableCashTip', {
                      pro: t('common:investableCash'),
                      defaultValue: `${t('common:investableCash')} — liquid cash minus frozen funds and upcoming mandatory bills`
                    })
                  : undefined
              }
            >
              {isSimpleMode
                ? t('ov.simple.investableCash', { defaultValue: 'Available Cash' })
                : t('common:investableCash')}
            </span>
            {obligationFxIncomplete ? (
              <span data-testid="investable-cash-fx-pending-badge">
                <Badge tone="warn">{t('ov.fxPending')}</Badge>
              </span>
            ) : personalInvestableBaseMinor === null ? (
              <span data-testid="investable-cash-pending-badge">
                <Badge tone="neutral">{t('ov.pending')}</Badge>
              </span>
            ) : activeShortfalls.length > 0 ? (
              <span data-testid="investable-cash-gap-badge">
                <Badge tone="danger">{t('ov.gap')}</Badge>
              </span>
            ) : cashFxPartial ? (
              <span data-testid="investable-cash-fx-partial-badge">
                <Badge tone="warn">{t('ov.fxMissingPartial')}</Badge>
              </span>
            ) : (
              <span data-testid="investable-cash-ok-badge">
                <Badge tone="ok">
                  {t('ov.bufferSufficient', { defaultValue: 'Buffer healthy' })}
                </Badge>
              </span>
            )}
          </div>

          <div
            className="text-[24px] leading-[1.12] font-semibold tracking-[-0.02em] tabular-nums [overflow-wrap:anywhere] xl:text-[28px]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {obligationFxIncomplete ? (
              <span style={{ color: 'var(--status-warn)' }}>{t('ov.fxPending')}</span>
            ) : personalInvestableBaseMinor === null ? (
              <span style={{ color: 'var(--ink-muted)' }}>{t('ov.pending')}</span>
            ) : (
              <MaskedValue
                value={formatConvertedMoney(
                  personalInvestableBaseMinor,
                  baseCurrency,
                  requestedDisplayCurrency,
                  displayFxMicros,
                  { displayFxMissing }
                )}
              />
            )}
          </div>

          <div
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] tabular-nums lg:justify-end"
            style={{ color: 'var(--ink-muted)' }}
          >
            {cashMetrics == null ? (
              <span>{t('ov.reserveChecking')}</span>
            ) : obligationFxIncomplete ? (
              <span style={{ color: 'var(--status-warn)' }}>{t('ov.reserveIncomplete')}</span>
            ) : (
              <>
                <span>
                  {t('ov.cashShort', { defaultValue: 'Cash' })}{' '}
                  <MaskedValue
                    value={formatConvertedMoney(
                      investableCashBreakdown.totalCashBaseMinor,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                    className="text-[var(--ink-secondary)]"
                  />
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {t('ov.reservedShort', { defaultValue: 'Reserved' })}{' '}
                  <MaskedValue
                    value={formatConvertedMoney(
                      mandatoryReservedBaseMinor,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                    className="text-[var(--ink-secondary)]"
                  />
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {t('ov.frozenShort', { defaultValue: 'Frozen' })}{' '}
                  <MaskedValue
                    value={formatConvertedMoney(
                      investableCashBreakdown.frozenCashBaseMinor,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                    className="text-[var(--ink-secondary)]"
                  />
                </span>
              </>
            )}
          </div>

          <div className="mt-0.5 flex flex-wrap items-center gap-2 lg:justify-end">
            {cashMetrics != null && !obligationFxIncomplete ? (
              <button
                type="button"
                data-testid="investable-cash-breakdown-toggle"
                aria-expanded={investableBreakdownOpen}
                aria-controls="investable-cash-breakdown-panel"
                onClick={() => setInvestableBreakdownOpen((prev) => !prev)}
                className="inline-flex items-center gap-0.5 rounded-[4px] px-1.5 py-0.5 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--accent)' }}
              >
                <span>
                  {investableBreakdownOpen
                    ? t('ov.cashBreakdownHide')
                    : t('ov.cashBreakdownShow')}
                </span>
                {investableBreakdownOpen ? (
                  <ChevronUp size={12} strokeWidth={2} />
                ) : (
                  <ChevronDown size={12} strokeWidth={2} />
                )}
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => openModal('share_card')}
              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
              title={t('ov.share')}
            >
              <ImageDown size={12.5} strokeWidth={1.75} />
              <span>{t('ov.share')}</span>
            </button>
            <button
              type="button"
              onClick={() => openModal('quick_checkin')}
              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
              title={t('ov.checkIn')}
            >
              <ClipboardCheck size={12.5} strokeWidth={1.8} />
              <span>{t('ov.checkIn')}</span>
            </button>
          </div>

          {investableBreakdownOpen && personalInvestableBaseMinor !== null ? (
            <dl
              id="investable-cash-breakdown-panel"
              data-testid="investable-cash-breakdown-panel"
              className="m-0 mt-1.5 flex w-full max-w-[360px] flex-col gap-1 rounded-[8px] border px-3.5 py-2.5 text-left text-[11.5px] tabular-nums"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div
                data-testid="investable-cash-row-total"
                className="flex items-center justify-between gap-2"
              >
                <dt style={{ color: 'var(--ink-secondary)' }}>{t('ov.cashBreakdownTotal')}</dt>
                <dd className="m-0 font-medium" style={{ color: 'var(--ink-primary)' }}>
                  <MaskedValue
                    value={formatConvertedMoney(
                      investableCashBreakdown.totalCashBaseMinor,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                  />
                </dd>
              </div>
              <div
                data-testid="investable-cash-row-frozen"
                className="flex items-center justify-between gap-2"
              >
                <dt style={{ color: 'var(--ink-muted)' }}>{t('ov.cashBreakdownFrozen')}</dt>
                <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                  <MaskedValue
                    value={formatConvertedMoney(
                      investableCashBreakdown.frozenCashBaseMinor,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                  />
                </dd>
              </div>
              <div
                data-testid="investable-cash-row-cards"
                className="flex items-center justify-between gap-2"
              >
                <dt style={{ color: 'var(--ink-muted)' }}>{t('ov.cashBreakdownCards')}</dt>
                <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                  <MaskedValue
                    value={formatConvertedMoney(
                      investableCashBreakdown.unpaidCardStatementsBaseMinor,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                  />
                </dd>
              </div>
              <div
                data-testid="investable-cash-row-obligations"
                className="flex items-center justify-between gap-2"
              >
                <dt style={{ color: 'var(--ink-muted)' }}>
                  {t('ov.cashBreakdownObligations', { days: reserveWindowDays })}
                </dt>
                <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                  <MaskedValue
                    value={formatConvertedMoney(
                      investableCashBreakdown.otherMandatoryBaseMinor,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                  />
                </dd>
              </div>
              <div
                data-testid="investable-cash-row-result"
                className="mt-1 flex items-center justify-between gap-2 border-t pt-1.5 font-semibold"
                style={{
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)'
                }}
              >
                <dt>{t('ov.cashBreakdownResult')}</dt>
                <dd className="m-0">
                  <MaskedValue
                    value={formatConvertedMoney(
                      personalInvestableBaseMinor,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { displayFxMissing }
                    )}
                  />
                </dd>
              </div>
              {cashMissingFxCurrencies.length > 0 ? (
                <div
                  data-testid="investable-cash-fx-note"
                  className="pt-0.5 text-[10.5px]"
                  style={{ color: 'var(--status-warn)' }}
                >
                  {t('ov.cashBreakdownFxNote', {
                    currencies: cashMissingFxCurrencies.join(', ')
                  })}
                </div>
              ) : null}
            </dl>
          ) : null}
        </div>
      </header>

      {/* Consolidated Quick-Jump Action Bar inside the single Hero card */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="overview-quick-composition"
            onClick={() => navigateToViewTab('holdings', 'composition')}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <PieChart size={12.5} style={{ color: 'var(--accent)' }} />
            <span>{t('v1:r5b23.overviewR5.quickComposition')}</span>
          </button>
          <button
            type="button"
            data-testid="overview-quick-returns"
            onClick={() => navigateToViewTab('returns', 'calendar')}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <TrendingUp size={12.5} style={{ color: 'var(--accent)' }} />
            <span>{t('v1:r5b23.overviewR5.quickOfficialReturns')}</span>
          </button>
          <button
            type="button"
            data-testid="overview-quick-find-fund"
            onClick={() => openModal('find_fund', { initialTab: 'search' })}
            className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
          >
            <Search size={12.5} />
            <span>{t('v1:r5b23.overviewR5.quickFindFund')}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="overview-official-returns-card"
            onClick={() => navigateToViewTab('returns', 'calendar')}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <span>{t('v1:r5b23.overviewR5.officialReturnsCta')}</span>
            <ArrowRight size={12} style={{ color: 'var(--accent)' }} />
          </button>
          <button
            type="button"
            data-testid="overview-customize-layout-btn"
            onClick={() => openSettingsSection('appearance')}
            className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            <SlidersHorizontal size={12} />
            <span>{t('v1:r5b23.overviewR5.customizeLayoutBtn')}</span>
          </button>
        </div>
      </div>
    </section>
  )

  const navChartModule = (
        <section
          data-testid="overview-nav-chart-panel"
          data-stage-tab={stageTab}
          data-y-axis-mode={useSimplePctAxis ? 'pct' : chartMode}
          className="fv-panel flex flex-col justify-between px-5 py-2.5"
        >
          {/* Row 1: Stage switcher (Return Trend | Return Calendar) + NAV/Scale segmented pill on left, compact benchmark + action icons on right */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="tablist"
                aria-label={t('ov.stageTabsAria', { defaultValue: 'Performance view switcher' })}
                className="fv-segmented inline-flex items-center rounded-[7px] border p-0.5"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="overview-stage-curve-tab"
                  aria-selected={stageTab === 'curve'}
                  onClick={() => setStageTab('curve')}
                  title={
                    isSimpleMode
                      ? t('ov.simple.performanceTip', {
                          pro: t('ov.simple.performancePro', {
                            defaultValue: 'Time-Weighted Return (TWR)'
                          }),
                          defaultValue:
                            'Time-Weighted Return (TWR) — tracks pure investment performance excluding deposits and withdrawals'
                        })
                      : t('ov.performance')
                  }
                  className="fv-segmented-btn !h-6 rounded-[5px] !px-2.5 text-[12px] font-semibold"
                >
                  {isSimpleMode
                    ? t('ov.simple.performance', { defaultValue: 'Return Trend' })
                    : t('ov.stageCurve', { defaultValue: 'Return Trend' })}
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="overview-stage-calendar-tab"
                  aria-selected={stageTab === 'calendar'}
                  onClick={() => setStageTab('calendar')}
                  className="fv-segmented-btn !h-6 rounded-[5px] !px-2.5 text-[12px] font-semibold"
                >
                  {t('ov.stageCalendar', { defaultValue: 'Return Calendar' })}
                </button>
              </div>

              {stageTab === 'curve' ? (
                <div
                  className="fv-segmented inline-flex items-center rounded-[7px] border p-0.5"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  {(['nav', 'value'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      data-testid={`overview-chart-mode-${m}`}
                      aria-pressed={chartMode === m}
                      onClick={() => setChartMode(m)}
                      className="fv-segmented-btn rounded-[5px] px-2 py-0.5 text-[11px] font-medium transition-colors"
                      style={{
                        backgroundColor: chartMode === m ? 'var(--bg-surface)' : 'transparent',
                        color: chartMode === m ? 'var(--ink-primary)' : 'var(--ink-muted)'
                      }}
                    >
                      {m === 'nav'
                        ? isSimpleMode
                          ? t('ov.simple.nav', { defaultValue: 'Return Curve' })
                          : t('ov.nav')
                        : isSimpleMode
                          ? t('ov.simple.value', { defaultValue: 'Total Assets' })
                          : t('ov.value', { currency: shownCurrency })}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {stageTab === 'curve' && (builtinBenchmarks.length > 0 || customBenchmarks.length > 0) ? (
                <>
                  <select
                    aria-label={t('ov.benchmarkSelect')}
                    value={selectedBenchmarkId ?? ''}
                    onChange={(e) => {
                      const nextId = e.target.value || null
                      if (nextId && chartMode !== 'nav') setChartMode('nav')
                      setSelectedBenchmarkId(nextId)
                    }}
                    className="fv-select !h-6 min-w-[132px] max-w-[186px] !py-0 !text-[11px]"
                  >
                    <option value="">{t('ov.benchmarkNone')}</option>
                    {builtinBenchmarks.length > 0 ? (
                      <optgroup label={t('ov.benchmarkBuiltins')}>
                        {builtinBenchmarks.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name} ({b.currency})
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {customBenchmarks.length > 0 ? (
                      <optgroup label={t('ov.benchmarkCustom')}>
                        {customBenchmarks.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name} ({b.currency})
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>

                  <button
                    type="button"
                    onClick={() => setShowBlendModal(true)}
                    className="fv-icon-btn !h-6 !w-6"
                    title={t('ov.benchmarkAdd')}
                    aria-label={t('ov.benchmarkAdd')}
                  >
                    <Layers size={12.5} strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    disabled={refreshingBenchmarks}
                    onClick={() => void handleRefreshBenchmarks()}
                    className="fv-icon-btn !h-6 !w-6"
                    title={t('ov.benchmarkHint')}
                    aria-label={t('ov.benchmarkSync')}
                  >
                    <RefreshCw
                      size={12.5}
                      strokeWidth={1.75}
                      className={refreshingBenchmarks ? 'fv-spin' : ''}
                    />
                  </button>
                </>
              ) : null}

              <button
                type="button"
                disabled={creatingSnapshot}
                onClick={() => void handleRecordTodaySnapshot()}
                className="fv-icon-btn !h-6 !w-6"
                title={creatingSnapshot ? t('ov.saving') : t('ov.snapshot')}
                aria-label={creatingSnapshot ? t('ov.saving') : t('ov.snapshot')}
              >
                <Camera size={12.5} strokeWidth={1.75} />
              </button>
            </div>
          </div>

          {stageTab === 'calendar' ? (
            <ReturnCalendarPanel
              viewScope={viewScope}
              groupScopeKey={groupScopeKey}
              displayCurrency={requestedDisplayCurrency}
              baseCurrency={baseCurrency}
              displayFxRateMicros={displayFxMicros}
              displayFxMissing={displayFxMissing}
            />
          ) : (
            <>
              {/* Row 2: Timeframe segmented bar + < Prev / Next > period stepping + optional Benchmark Alpha readout */}
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label={
                      isSimpleMode
                        ? t('ov.simple.performance', { defaultValue: 'Return Trend' })
                        : t('ov.performance')
                    }
                    className="fv-segmented inline-flex items-center rounded-[7px] border p-0.5"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    {TIMEFRAME_ORDER.map((tf) => (
                      <button
                        key={tf}
                        type="button"
                        data-testid={`overview-range-${tf}`}
                        aria-pressed={timeframe === tf}
                        onClick={() => {
                          setTimeframe(tf)
                          setPeriodOffset(0)
                        }}
                        className="fv-segmented-btn rounded-[5px] px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors"
                        style={{
                          backgroundColor: timeframe === tf ? 'var(--bg-surface)' : 'transparent',
                          color: timeframe === tf ? 'var(--accent)' : 'var(--ink-muted)'
                        }}
                      >
                        {timeframeLabel(tf)}
                      </button>
                    ))}
                  </div>

                  {/* Period Stepping Controls (< Prev / Date Range / Next >) */}
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="overview-period-prev-btn"
                      disabled={!periodSlice.canStepPrev}
                      onClick={() => setPeriodOffset((prev) => prev + 1)}
                      aria-label={t('ov.periodPrevAria', { defaultValue: 'Previous period' })}
                      className="fv-btn !h-6 !px-2 !text-[11px]"
                    >
                      <ChevronLeft size={12} strokeWidth={2} />
                      <span>{t('ov.periodPrev', { defaultValue: 'Prev' })}</span>
                    </button>

                    {periodSlice.startDate && periodSlice.endDate ? (
                      <span
                        data-testid="overview-period-range-label"
                        className="rounded-[5px] border px-2 py-0.5 font-mono-num text-[10.5px] whitespace-nowrap"
                        style={{
                          backgroundColor:
                            periodOffset > 0 ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                          borderColor:
                            periodOffset > 0 ? 'var(--accent-border)' : 'var(--border-hairline)',
                          color: periodOffset > 0 ? 'var(--accent)' : 'var(--ink-secondary)'
                        }}
                      >
                        {periodSlice.startDate} – {periodSlice.endDate}
                      </span>
                    ) : null}

                    <button
                      type="button"
                      data-testid="overview-period-next-btn"
                      disabled={!periodSlice.canStepNext}
                      onClick={() => setPeriodOffset((prev) => Math.max(0, prev - 1))}
                      aria-label={t('ov.periodNextAria', { defaultValue: 'Next period' })}
                      className="fv-btn !h-6 !px-2 !text-[11px]"
                    >
                      <span>{t('ov.periodNext', { defaultValue: 'Next' })}</span>
                      <ChevronRight size={12} strokeWidth={2} />
                    </button>
                  </div>
                </div>

                {selectedBenchmarkId && benchmarkComparison ? (
                  <div className="flex flex-wrap items-center gap-2 text-[11.5px] tabular-nums">
                    <span
                      className="inline-flex items-center gap-1.5"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      <span
                        className="inline-block h-0.5 w-3.5 border-t-2 border-dashed"
                        style={{ borderColor: 'var(--chart-benchmark, var(--ink-muted))' }}
                      />
                      <span>{benchmarkName}</span>
                    </span>
                    {benchmarkComparison.status === 'ok' && benchmarkComparison.alpha !== null ? (
                      <Badge
                        tone={
                          benchmarkComparison.alpha > 0
                            ? 'pnl-up'
                            : benchmarkComparison.alpha < 0
                              ? 'pnl-down'
                              : 'neutral'
                        }
                      >
                        {t('ov.alpha', { name: benchmarkName })}{' '}
                        {formatPct(benchmarkComparison.alpha, true)}
                      </Badge>
                    ) : (
                      <Badge tone="warn">
                        {benchmarkComparison.statusReason
                          ? systemText(benchmarkComparison.statusReason)
                          : t('ov.benchmarkInsufficient')}
                      </Badge>
                    )}
                  </div>
                ) : null}
              </div>

              {uiPreferences.hideTrendCharts ? (
                <div
                  data-testid="overview-charts-hidden-notice"
                  className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-dashed px-4 py-4 text-[12px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  <span>{t('v1:r5b23.overviewR5.chartsHiddenNotice')}</span>
                  <button
                    type="button"
                    data-testid="overview-restore-charts-btn"
                    onClick={() => updateUiPreferences({ hideTrendCharts: false })}
                    className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                  >
                    {t('v1:r5b23.overviewR5.chartsRestoreBtn')}
                  </button>
                </div>
              ) : (
                <div className="mt-2 h-[196px] w-full xl:h-[208px] 2xl:h-[268px]">
                  {chartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: 2, bottom: 2 }}>
                      <defs>
                        <linearGradient id="fvN1NavAreaFill" x1="0" y1="0" x2="0" y2="1">
                          <stop
                            offset="0%"
                            style={{
                              stopColor: 'var(--chart-fill-top, var(--accent-soft))',
                              stopOpacity: 1
                            }}
                          />
                          <stop
                            offset="100%"
                            style={{
                              stopColor: 'var(--chart-primary, var(--accent))',
                              stopOpacity: 0
                            }}
                          />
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
                        width={64}
                        tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                        axisLine={false}
                        tickLine={false}
                        domain={['auto', 'auto']}
                        tickFormatter={(val: number) => {
                          if (chartMode === 'nav') {
                            if (useSimplePctAxis) {
                              if (!Number.isFinite(val)) return '--'
                              const normalized = Math.abs(val) < 0.005 ? 0 : val
                              const prefix = normalized > 0 ? '+' : ''
                              return `${prefix}${normalized.toFixed(1)}%`
                            }
                            return val.toFixed(3)
                          }
                          return maskAmountText(
                            formatNumber(locale, val, {
                              notation: 'compact',
                              maximumFractionDigits: 1
                            }),
                            privacyBlur
                          )
                        }}
                      />
                      {useSimplePctAxis ? (
                        <ReferenceLine
                          y={0}
                          stroke="var(--border-strong)"
                          strokeDasharray="3 3"
                        />
                      ) : null}
                      <Tooltip
                        filterNull={false}
                        content={({ active, payload }) => {
                          if (!active || !payload || payload.length === 0) return null
                          const row = payload[0]?.payload as (typeof chartData)[number] | undefined
                          if (!row) return null
                          return (
                            <div
                              className="rounded-[8px] border px-3 py-2 text-[12px] tabular-nums"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-strong)',
                                boxShadow: 'var(--shadow-popover)'
                              }}
                            >
                              <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                                {formatDate(locale, row.date)}
                              </div>
                              {row.breakReason ? (
                                <div className="mt-1" style={{ color: 'var(--status-warn)' }}>
                                  {t('ov.break', {
                                    reason: t(`ov.breaks.${row.breakReason}`, {
                                      defaultValue: t('ov.breaks.unknown')
                                    })
                                  })}
                                </div>
                              ) : (
                                <div className="mt-1 flex flex-col gap-0.5">
                                  <div>
                                    <span style={{ color: 'var(--ink-muted)' }}>
                                      {useSimplePctAxis
                                        ? t('ov.simple.cumReturnLabel', {
                                            defaultValue: 'Cumulative return '
                                          })
                                        : isSimpleMode
                                          ? t('ov.simple.navLabel', {
                                              defaultValue: 'Return index '
                                            })
                                          : t('ov.navLabel')}
                                    </span>
                                    <span>
                                      {useSimplePctAxis
                                        ? row.navReturnPct !== null
                                          ? `${row.navReturnPct > 0 ? '+' : ''}${row.navReturnPct.toFixed(2)}%`
                                          : '--'
                                        : row.nav !== null
                                          ? row.nav.toFixed(4)
                                          : '--'}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ color: 'var(--ink-muted)' }}>
                                      {t('ov.returnLabel')}
                                    </span>
                                    <span>{formatPct(row.dailyReturn, true)}</span>
                                  </div>
                                  {selectedBenchmarkId && row.benchmarkRelNav !== null ? (
                                    <div>
                                      <span style={{ color: 'var(--ink-muted)' }}>
                                        {useSimplePctAxis
                                          ? t('ov.simple.benchmarkReturnLabel', {
                                              defaultValue: 'Benchmark return '
                                            })
                                          : t('ov.benchmarkNav')}
                                      </span>
                                      <span>
                                        {useSimplePctAxis && row.benchmarkReturnPct !== null
                                          ? `${row.benchmarkReturnPct > 0 ? '+' : ''}${row.benchmarkReturnPct.toFixed(2)}%`
                                          : row.benchmarkRelNav.toFixed(4)}
                                        {row.benchmarkExcessBps !== null
                                          ? t('ov.excess', {
                                              sign: row.benchmarkExcessBps >= 0 ? '+' : '',
                                              value: (row.benchmarkExcessBps / 100).toFixed(2)
                                            })
                                          : ''}
                                      </span>
                                    </div>
                                  ) : null}
                                  <div>
                                    <span style={{ color: 'var(--ink-muted)' }}>
                                      {isSimpleMode
                                        ? t('ov.simple.valueLabel', {
                                            defaultValue: 'Total assets '
                                          })
                                        : t('ov.valueLabel')}
                                    </span>
                                    <span>{maskAmountText(row.netWorthDisplay, privacyBlur)}</span>
                                  </div>
                                </div>
                              )}
                            </div>
                          )
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey={
                          chartMode === 'nav'
                            ? useSimplePctAxis
                              ? 'navReturnPct'
                              : 'nav'
                            : 'valueMajor'
                        }
                        stroke="var(--chart-primary, var(--accent))"
                        strokeWidth={2}
                        fill="url(#fvN1NavAreaFill)"
                        connectNulls={false}
                        isAnimationActive={false}
                      />
                      {chartMode === 'nav' && selectedBenchmarkId ? (
                        <Line
                          type="monotone"
                          dataKey={useSimplePctAxis ? 'benchmarkReturnPct' : 'benchmarkNav'}
                          stroke="var(--chart-benchmark, var(--ink-muted))"
                          strokeWidth={1.6}
                          strokeDasharray="5 4"
                          dot={false}
                          connectNulls={false}
                          isAnimationActive={false}
                        />
                      ) : null}
                    </ComposedChart>
                  </ResponsiveContainer>
                ) : (
                  <div
                    className="flex h-full flex-col items-center justify-center rounded-[8px] border border-dashed px-4 text-center text-[12px]"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                  >
                    <span>
                      {isSimpleMode
                        ? t('ov.simple.startTracking', {
                            defaultValue:
                              'No snapshots yet. Select “Save Today’s Snapshot” above to start tracking your return curve.'
                          })
                        : t('ov.startTracking')}
                    </span>
                  </div>
                )}
              </div>
              )}

              {effectiveTwr?.hasBreaks ? (
                <div
                  className="mt-2 flex items-center gap-1.5 text-[11px]"
                  style={{ color: 'var(--status-warn)' }}
                >
                  <AlertTriangle size={12.5} strokeWidth={1.85} className="shrink-0" />
                  <span>{t('ov.chartGaps')}</span>
                </div>
              ) : null}
            </>
          )}
        </section>
  )

  const annualAttributionMiniCard = (
        <section
          data-testid="overview-annual-attribution-card"
          className="fv-panel flex flex-col justify-between gap-2.5 px-5 py-2.5"
        >
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2
                  className="m-0 text-[13.5px] font-semibold tracking-[-0.01em]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('ov.annualAttrTitle', { defaultValue: 'Annual Attribution' })}
                </h2>
                <p className="mt-0.5 mb-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {hasMatchingAnnualAttr
                    ? t('rebalance:attribution.rangeBadge', {
                        start: attrDiag.periodStartDate,
                        end: attrDiag.periodEndDate
                      })
                    : t('rebalance:attribution.period.currentYear', { year: currentYear })}
                </p>
              </div>

              {hasMatchingAnnualAttr ? (
                annualCleanlyReconciled ? (
                  <Badge tone="ok">
                    <ShieldCheck size={11} strokeWidth={1.9} />
                    <span>{t('ov.attrConsistent', { defaultValue: 'Reconciled' })}</span>
                  </Badge>
                ) : (
                  <Badge tone="warn">
                    <AlertTriangle size={11} strokeWidth={1.9} />
                    <span>
                      {annualValuationIncomplete
                        ? t('rebalance:attribution.incompleteValuation')
                        : annualEconomicallyUnexplained
                          ? t('rebalance:attribution.unexplainedResidual')
                          : t('rebalance:attribution.incompleteValuation')}
                    </span>
                  </Badge>
                )
              ) : loadingAnnualAttribution ? (
                <Badge tone="neutral">{t('ov.pending')}</Badge>
              ) : (
                <Badge tone="neutral">{shownCurrency}</Badge>
              )}
            </div>

            <div className="mt-0.5 flex flex-col gap-2.5">
              {miniAttrBars.map((bar) => {
                const widthPct =
                  bar.minor === 0
                    ? 0
                    : Math.max(4, Math.min(100, Math.round((Math.abs(bar.minor) / maxMiniAttrAbs) * 100)))
                const positive = bar.minor > 0
                const negative = bar.minor < 0
                const barFill = positive
                  ? bar.positiveColor
                  : negative
                    ? bar.negativeColor
                    : 'var(--ink-muted)'
                const valueInk = positive
                  ? 'var(--pnl-up)'
                  : negative
                    ? 'var(--pnl-down)'
                    : 'var(--ink-secondary)'

                return (
                  <div key={bar.key} className="flex flex-col gap-1.5">
                    <div className="flex items-baseline justify-between gap-2 text-[12px] tabular-nums">
                      <span style={{ color: 'var(--ink-secondary)' }}>{bar.label}</span>
                      <span className="font-mono font-medium" style={{ color: valueInk }}>
                        <MaskedValue
                          value={formatConvertedMoney(
                            bar.minor,
                            miniAttrCurrency,
                            requestedDisplayCurrency,
                            displayFxMicros,
                            {
                              showSign: true,
                              displayFxMissing:
                                displayFxMissing || miniAttrCurrency !== baseCurrency
                            }
                          )}
                        />
                      </span>
                    </div>
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    >
                      <div
                        className="h-full rounded-full transition-[width] duration-200"
                        style={{ width: `${widthPct}%`, backgroundColor: barFill }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-[12px]"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex items-baseline gap-2 tabular-nums">
              <span style={{ color: 'var(--ink-muted)' }}>{t('ov.netPnl')}</span>
              <span
                className="font-mono font-semibold"
                style={{
                  color:
                    miniAttrTotalMinor > 0
                      ? 'var(--pnl-up)'
                      : miniAttrTotalMinor < 0
                        ? 'var(--pnl-down)'
                        : 'var(--ink-primary)'
                }}
              >
                <MaskedValue
                  value={formatConvertedMoney(
                    miniAttrTotalMinor,
                    miniAttrCurrency,
                    requestedDisplayCurrency,
                    displayFxMicros,
                    {
                      showSign: true,
                      displayFxMissing: displayFxMissing || miniAttrCurrency !== baseCurrency
                    }
                  )}
                />
              </span>
            </div>

            <button
              type="button"
              data-testid="overview-jump-attribution-btn"
              onClick={handleJumpToAttribution}
              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
              style={{ color: 'var(--accent)' }}
            >
              <span>{t('ov.viewFullAttribution', { defaultValue: 'Full attribution' })}</span>
              <ArrowRight size={12} strokeWidth={1.85} />
            </button>
          </div>
        </section>
  )

  const holdingsModule = (
    <div className="flex flex-col gap-3.5">
      {/* ROW 3 — Full-Width Precision Core Holdings Table */}
      <section
        data-testid="overview-core-holdings-panel"
        className="fv-panel overflow-hidden"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-2"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex flex-wrap items-center gap-3">
            <h2
              className="m-0 text-[13.5px] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('ov.coreHoldings', { defaultValue: 'Core Holdings' })}
            </h2>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: t('ov.filterAll', { defaultValue: 'All' }) },
                  { id: 'equity', label: t('ov.filterEquity', { defaultValue: 'Equities' }) },
                  {
                    id: 'fixed_income',
                    label: t('ov.filterFixedIncome', { defaultValue: 'Fixed Income' })
                  },
                  { id: 'cash', label: t('ov.filterCash', { defaultValue: 'Cash' }) }
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  data-testid={`overview-holdings-filter-${pill.id}`}
                  aria-pressed={holdingFilter === pill.id}
                  onClick={() => setHoldingFilter(pill.id)}
                  className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors"
                  style={{
                    backgroundColor:
                      holdingFilter === pill.id ? 'var(--accent-soft)' : 'transparent',
                    color:
                      holdingFilter === pill.id ? 'var(--accent)' : 'var(--ink-muted)'
                  }}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveView('holdings')}
            className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
            style={{ color: 'var(--accent)' }}
          >
            <span>{t('ov.viewAllHoldings', { defaultValue: 'View all holdings' })}</span>
            <ArrowRight size={12} strokeWidth={1.85} />
          </button>
        </div>

        {coreHoldingsData.length === 0 ? (
          <div className="px-5 py-6 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('ov.coreHoldingsEmpty', { defaultValue: 'No holdings match this filter.' })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-[12.5px]">
              <thead>
                <tr
                  className="border-b text-[11px] font-medium"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="px-5 py-1.5">{t('holdings:positions.asset')}</th>
                  <th className="px-3 py-1.5 text-right">
                    {t('ov.weightCol', { defaultValue: 'Weight' })}
                  </th>
                  <th className="px-3 py-1.5 text-right">
                    {t('holdings:positions.value', { currency: shownCurrency })}
                  </th>
                  <th className="px-3 py-1.5 text-right">{t('holdings:positions.pnl')}</th>
                  <th className="px-5 py-1.5 text-right">
                    {t('ov.trendCol', { defaultValue: 'Return' })}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {coreHoldingsData.map((row) => {
                  const pnlUp = row.pnlBaseMinor > 0
                  const pnlDown = row.pnlBaseMinor < 0
                  const weightPctNum =
                    row.weightRatio !== null ? Math.max(0, Math.min(100, row.weightRatio * 100)) : 0
                  const clickable = row.assetId !== null

                  return (
                    <tr
                      key={row.id}
                      onClick={
                        clickable ? () => void openAssetReviewDrawer(row.assetId!) : undefined
                      }
                      className={`fv-table-row transition-colors ${
                        clickable ? 'cursor-pointer hover:bg-[var(--bg-hover)]' : ''
                      }`}
                    >
                      <td className="px-5 py-1.5">
                        <div className="flex items-baseline gap-2 leading-[1.3]">
                          <span
                            className="font-medium"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {row.kind === 'cash' ? <MaskedValue value={row.name} /> : row.name}
                          </span>
                          <span
                            className="font-mono text-[11px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {row.symbol}
                          </span>
                        </div>
                        <div
                          className="mt-[1px] text-[11px] leading-[1.25]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {row.classLabel}
                        </div>
                      </td>

                      <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          <div
                            className="hidden h-1.5 w-12 overflow-hidden rounded-full sm:block"
                            style={{ backgroundColor: 'var(--bg-subtle)' }}
                          >
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.max(2, weightPctNum)}%`,
                                backgroundColor: 'var(--chart-primary, var(--accent))'
                              }}
                            />
                          </div>
                          <span style={{ color: 'var(--ink-secondary)' }}>
                            {row.weightRatio !== null
                              ? formatPercent(locale, row.weightRatio, 1)
                              : '--'}
                          </span>
                        </div>
                      </td>

                      <td className="px-3 py-1.5 text-right font-medium tabular-nums whitespace-nowrap">
                        {row.valueBaseMinor !== null ? (
                          <MaskedValue
                            value={formatConvertedMoney(
                              row.valueBaseMinor,
                              baseCurrency,
                              requestedDisplayCurrency,
                              displayFxMicros,
                              { displayFxMissing }
                            )}
                          />
                        ) : row.nativeDisplay ? (
                          <MaskedValue value={row.nativeDisplay} />
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>--</span>
                        )}
                      </td>

                      <td
                        className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap"
                        style={{
                          color: pnlUp
                            ? 'var(--pnl-up)'
                            : pnlDown
                              ? 'var(--pnl-down)'
                              : 'var(--ink-muted)'
                        }}
                      >
                        {row.kind === 'cash' ? (
                          <span>--</span>
                        ) : (
                          <div className="flex flex-col items-end leading-[1.3]">
                            <span className="font-medium">
                              <MaskedValue
                                value={formatConvertedMoney(
                                  row.pnlBaseMinor,
                                  baseCurrency,
                                  requestedDisplayCurrency,
                                  displayFxMicros,
                                  { showSign: true, displayFxMissing }
                                )}
                              />
                            </span>
                            {row.returnRatio !== null ? (
                              <span className="text-[11px] leading-[1.25] opacity-85">
                                {formatPct(row.returnRatio, true)}
                              </span>
                            ) : null}
                          </div>
                        )}
                      </td>

                      <td className="px-5 py-1.5 text-right whitespace-nowrap">
                        <HoldingReturnIndicator
                          returnRatio={row.returnRatio}
                          pnlMinor={row.pnlBaseMinor}
                          kind={row.kind}
                          priceSeries={row.recentPriceSeries}
                          tooltip={
                            row.recentPriceSeries && row.recentPriceSeries.length >= 2
                              ? t('ov.sparklineAria', {
                                  symbol: row.symbol,
                                  defaultValue: `${row.symbol} recent price history`
                                })
                              : row.returnRatio !== null
                                ? `${row.symbol} · ${formatPct(row.returnRatio, true)}`
                                : t('ov.returnBarAria', {
                                    symbol: row.symbol,
                                    defaultValue: `${row.symbol} return magnitude bar`
                                  })
                          }
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ROW 4 — Below the Fold: Calm Asset Allocation + Collapsible Risk & Today Focus + Analytical Details */}
      {/* Clean Horizontal Asset Allocation Bar */}
      <section className="fv-panel px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[13.5px] font-semibold">{t('ov.allocation')}</h2>
          <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            {t('ov.allocationNote', {
              total: overview?.assetClassBreakdown.length ?? 0,
              currency: shownCurrency
            })}
          </span>
        </div>

        {overview && overview.assetClassBreakdown.length > 0 ? (
          <>
            <div
              className="mt-3 flex h-2 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--bg-subtle)' }}
              role="img"
              aria-label={t('ov.allocationBar')}
            >
              {overview.assetClassBreakdown.map((item, idx) => {
                const widthPct = Math.max(0.5, item.weightBps / 100)
                const label = assetLabels[item.assetClass] ?? assetLabels.other
                const segmentColor = CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]
                return (
                  <div
                    key={item.assetClass}
                    style={{
                      width: `${widthPct}%`,
                      backgroundColor: segmentColor
                    }}
                    title={`${label}: ${(item.weightBps / 100).toFixed(2)}%`}
                  />
                )
              })}
            </div>

            <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-x-5 gap-y-1.5">
              {overview.assetClassBreakdown.map((item, idx) => {
                const label = assetLabels[item.assetClass] ?? assetLabels.other
                const segmentColor = CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]
                return (
                  <div
                    key={item.assetClass}
                    className="flex flex-wrap items-center justify-between gap-1.5 text-[11.5px]"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="inline-block h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: segmentColor }}
                      />
                      <span className="break-words" style={{ color: 'var(--ink-secondary)' }}>
                        {label}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 tabular-nums whitespace-nowrap">
                      <MaskedValue
                        value={formatConvertedMoney(
                          item.valueBaseMinor,
                          baseCurrency,
                          requestedDisplayCurrency,
                          displayFxMicros,
                          { displayFxMissing }
                        )}
                        className="text-[11px] text-[var(--ink-muted)]"
                      />
                      <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {(item.weightBps / 100).toFixed(1)}%
                      </span>
                    </span>
                  </div>
                )
              })}
            </div>
          </>
        ) : (
          <div className="mt-3 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('ov.allocationEmpty')}
          </div>
        )}
      </section>
    </div>
  )

  const riskFocusBlock = (
      <section data-testid="overview-risk-focus-section" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            className="m-0 text-[13px] font-semibold"
            style={{ color: 'var(--ink-secondary)' }}
          >
            {t('ov.riskAndFocusTitle', { defaultValue: 'Portfolio Risk & Today’s Focus' })}
          </h2>
          <button
            type="button"
            data-testid="overview-risk-focus-toggle"
            aria-expanded={riskFocusOpen}
            onClick={() => setRiskFocusOpen((prev) => !prev)}
            className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
          >
            <span>
              {riskFocusOpen
                ? t('ov.collapseSection', { defaultValue: 'Collapse' })
                : t('ov.expandSection', { defaultValue: 'Expand' })}
            </span>
            {riskFocusOpen ? (
              <ChevronUp size={12.5} strokeWidth={1.85} />
            ) : (
              <ChevronDown size={12.5} strokeWidth={1.85} />
            )}
          </button>
        </div>

        <RiskExposureBar
          compact
          displayCurrency={requestedDisplayCurrency}
          displayFxMicros={displayFxMicros}
          displayFxMissing={displayFxMissing}
          onInspectDetails={() => setActiveView('holdings')}
        />

        {riskFocusOpen ? <TodayFocusPanel /> : null}
      </section>
  )

  const ledgerAttributionIdentityCard = (
        <section className="fv-panel flex flex-col justify-between gap-4 px-5 py-4">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="m-0 text-[13.5px] font-semibold">{t('ov.pnl')}</h2>
              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('ov.pnlFormula')}
              </span>
            </div>

            <div className="mt-3 flex flex-col gap-2.5">
              {attributionRows.map((row) => {
                const widthPct = Math.min(
                  100,
                  Math.round((Math.abs(row.minor) / maxAttrAbs) * 100)
                )
                const positive = row.minor > 0
                const negative = row.minor < 0
                return (
                  <div
                    key={row.key}
                    data-testid={`overview-pnl-row-${row.key}`}
                    className="grid grid-cols-12 items-center gap-3 text-[12.5px]"
                  >
                    <span className="col-span-3" style={{ color: 'var(--ink-secondary)' }}>
                      {row.label}
                    </span>
                    <div
                      className="col-span-5 h-1.5 overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${widthPct}%`,
                          backgroundColor: positive
                            ? row.key === 'div' || row.key === 'interest'
                              ? 'var(--chart-primary, var(--accent))'
                              : 'var(--pnl-up)'
                            : negative
                              ? 'var(--pnl-down)'
                              : 'var(--ink-muted)'
                        }}
                      />
                    </div>
                    <div
                      className="col-span-4 text-right font-medium tabular-nums"
                      style={{
                        color: positive
                          ? 'var(--pnl-up)'
                          : negative
                            ? 'var(--pnl-down)'
                            : 'var(--ink-primary)'
                      }}
                    >
                      <MaskedValue
                        value={formatConvertedMoney(
                          row.minor,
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

              <div
                className="mt-1 flex items-center justify-between border-t pt-2.5 text-[13px] font-semibold tabular-nums"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <span>{t('ov.netPnl')}</span>
                <span
                  style={{
                    color:
                      attr.totalNetPnlBaseMinor > 0
                        ? 'var(--pnl-up)'
                        : attr.totalNetPnlBaseMinor < 0
                          ? 'var(--pnl-down)'
                          : 'var(--ink-primary)'
                  }}
                >
                  <MaskedValue
                    value={formatConvertedMoney(
                      attr.totalNetPnlBaseMinor,
                      baseCurrency,
                      requestedDisplayCurrency,
                      displayFxMicros,
                      { showSign: true, displayFxMissing }
                    )}
                  />
                </span>
              </div>
            </div>
          </div>

          <div className="border-t pt-3" style={{ borderColor: 'var(--border-hairline)' }}>
            <div className="mb-2 text-[12px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('ov.currencyExposure')}
            </div>
            <div className="flex flex-wrap gap-2">
              {(overview?.currencyExposure ?? []).length > 0 ? (
                overview!.currencyExposure.map((cx) => (
                  <div
                    key={cx.currency}
                    className="flex items-center gap-2 rounded-[6px] border px-2.5 py-1.5 text-[12px] tabular-nums"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <span className="font-semibold">{cx.currency}</span>
                    <MaskedValue
                      value={formatConvertedMoney(
                        cx.valueBaseMinor,
                        baseCurrency,
                        requestedDisplayCurrency,
                        displayFxMicros,
                        { displayFxMissing }
                      )}
                      className="text-[var(--ink-secondary)]"
                    />
                    <Badge tone="neutral">{(cx.weightBps / 100).toFixed(1)}%</Badge>
                  </div>
                ))
              ) : (
                <span className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('ov.exposureEmpty')}
                </span>
              )}
            </div>
          </div>
        </section>
  )

  const billsAndAlertsCards = (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section className="fv-panel px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CreditCard size={14} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                <h2 className="m-0 text-[13.5px] font-semibold">{t('ov.bills')}</h2>
              </div>
              <button
                type="button"
                onClick={() => setActiveView('obligations')}
                className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
              >
                <span>{t('ov.manageAll')}</span>
                <ArrowRight size={12} strokeWidth={1.85} />
              </button>
            </div>

            {cardBillsAwaitingAuthoritative ? (
              <div
                className="mt-2.5 rounded-[6px] border px-3 py-2 text-[12px]"
                style={{
                  backgroundColor:
                    statementsRemainingStatus === 'error'
                      ? 'var(--status-danger-soft)'
                      : 'var(--bg-subtle)',
                  borderColor:
                    statementsRemainingStatus === 'error'
                      ? 'var(--status-danger-border)'
                      : 'var(--border-hairline)',
                  color:
                    statementsRemainingStatus === 'error'
                      ? 'var(--status-danger)'
                      : 'var(--ink-muted)'
                }}
              >
                {statementsRemainingStatus === 'error'
                  ? t('ov.billsError')
                  : t('ov.billsLoading')}
              </div>
            ) : null}

            {upcomingBills.length === 0 ? (
              !cardBillsAwaitingAuthoritative ? (
                <div className="mt-3 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('ov.billsEmpty')}
                </div>
              ) : null
            ) : (
              <div
                className="mt-2.5 divide-y"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                {upcomingBills.map((bill) => (
                  <div
                    key={bill.id}
                    className="flex items-center justify-between gap-2 py-2 text-[12.5px]"
                  >
                    <div className="min-w-0">
                      <div className="font-medium [overflow-wrap:anywhere]">{bill.label}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] tabular-nums">
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {t('ov.dueDate', { date: formatDate(locale, bill.dueDate) })}
                        </span>
                        <Badge tone={bill.isOverdue ? 'danger' : 'warn'}>{bill.statusLabel}</Badge>
                      </div>
                    </div>
                    <MaskedValue
                      value={formatMoney(bill.amountMinor, bill.currency)}
                      className="shrink-0 font-semibold tabular-nums"
                    />
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="fv-panel px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell size={14} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                <h2 className="m-0 text-[13.5px] font-semibold">{t('ov.alerts')}</h2>
              </div>
              <button
                type="button"
                onClick={() => setActiveView('alerts')}
                className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
              >
                <span>{t('ov.alertsCenter')}</span>
                <ArrowRight size={12} strokeWidth={1.85} />
              </button>
            </div>

            {unreadAlerts.length === 0 ? (
              <div className="mt-3 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('ov.alertsEmpty')}
              </div>
            ) : (
              <div
                className="mt-2.5 divide-y"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                {unreadAlerts.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex items-start justify-between gap-2 py-2 text-[12px]"
                  >
                    <span
                      className="min-w-0 flex-1 [overflow-wrap:anywhere]"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {ledgerText(localizedAlert(ev, locale))}
                    </span>
                    <span
                      className="shrink-0 text-[11px] tabular-nums"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {formatDate(locale, ev.triggeredAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
  )

  const attributionModule = (
    <div className="flex flex-col gap-3.5">
      {annualAttributionMiniCard}
      {ledgerAttributionIdentityCard}
      {/* Return Attribution Waterfall, Data Health & Four-Bucket Liquidity */}
      <Suspense
        fallback={<OverviewSectionSkeleton title={t('attr.waterfall')} heightClass="h-44" />}
      >
        <AttributionAndBucketsSection
          displayCurrency={requestedDisplayCurrency}
          displayFxMicros={displayFxMicros}
          displayFxMissing={displayFxMissing}
        />
      </Suspense>
    </div>
  )

  const recentActivityModule = (
    <div className="flex flex-col gap-3.5">
      {riskFocusBlock}
      {billsAndAlertsCards}
      {/* Segmented Deep Analytics Workbench */}
      <Suspense fallback={<OverviewSectionSkeleton heightClass="h-56" />}>
        <AnalyticsPanelsSection
          baseCurrency={baseCurrency}
          requestedDisplayCurrency={requestedDisplayCurrency}
          displayFxMicros={displayFxMicros}
          displayFxMissing={displayFxMissing}
          shownCurrency={shownCurrency}
        />
      </Suspense>
    </div>
  )

  const moduleRenderers: Record<string, ReactNode> = {
    hero: heroModule,
    qdii_estimates: qdiiEstimatesModule,
    nav_chart: navChartModule,
    attribution: attributionModule,
    holdings: holdingsModule,
    recent_activity: recentActivityModule
  }

  return (
    <div className="fv-page-container flex flex-col gap-2.5 px-4 py-2.5 lg:px-6 2xl:px-8">
      {/* Critical Cash Shortfall Banner (only when genuinely short) */}
      {activeShortfalls.length > 0 ? (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-2.5"
          style={{
            backgroundColor: 'var(--status-danger-soft)',
            borderColor: 'var(--status-danger-border)'
          }}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle
              size={15}
              strokeWidth={1.85}
              className="mt-0.5 shrink-0"
              style={{ color: 'var(--status-danger)' }}
            />
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold" style={{ color: 'var(--status-danger)' }}>
                {t('ov.shortfalls', { total: activeShortfalls.length })}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[11.5px]">
                {activeShortfalls.map((sf) => (
                  <span
                    key={`${sf.accountId}:${sf.currency}`}
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <strong>{accountNameById.get(sf.accountId) ?? sf.accountId}</strong> ({sf.currency}) ·{' '}
                    {t('ov.available')}{' '}
                    <MaskedValue value={formatMoney(sf.availableCashMinor, sf.currency)} />,{' '}
                    {t('ov.due')}{' '}
                    <MaskedValue value={formatMoney(sf.totalDueMinor, sf.currency)} />,{' '}
                    {t('ov.shortfall')}{' '}
                    <MaskedValue
                      value={formatMoney(sf.shortfallMinor, sf.currency)}
                      className="font-semibold"
                    />
                  </span>
                ))}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveView('obligations')}
            className="fv-btn fv-btn-danger shrink-0 !h-7 !text-[11.5px]"
          >
            <span>{t('ov.reviewShortfalls')}</span>
            <ArrowRight size={12.5} strokeWidth={1.85} />
          </button>
        </section>
      ) : null}

      {/* Round 7.2: Sleek In-App Credit Card Due-Date Reminder Strip (strictly privacy-safe) */}
      {dueCreditCardReminders.length > 0 ? (
        <section
          role="status"
          data-testid="overview-cc-due-banner"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border px-4 py-2 text-[12px]"
          style={{
            backgroundColor: dueCreditCardReminders.some(
              (item) => item.hasOverdueStatement || item.cycle.daysUntilDue === 0
            )
              ? 'var(--status-danger-soft)'
              : 'var(--status-warn-soft)',
            borderColor: dueCreditCardReminders.some(
              (item) => item.hasOverdueStatement || item.cycle.daysUntilDue === 0
            )
              ? 'var(--status-danger-border)'
              : 'var(--status-warn-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <CreditCard
              size={14}
              strokeWidth={1.9}
              style={{
                color: dueCreditCardReminders.some(
                  (item) => item.hasOverdueStatement || item.cycle.daysUntilDue === 0
                )
                  ? 'var(--status-danger)'
                  : 'var(--status-warn)'
              }}
            />
            <span className="font-semibold">
              {t('v1:r72.creditCard.dueBannerTitle', { count: dueCreditCardReminders.length })}
            </span>
            {dueCreditCardReminders.slice(0, 3).map((item) => (
              <span
                key={item.card.id}
                data-testid={`overview-cc-due-pill-${item.card.id}`}
                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <MaskedValue value={ledgerText(item.card.cardName)} />
                <Badge
                  tone={
                    item.hasOverdueStatement || item.cycle.daysUntilDue === 0
                      ? 'danger'
                      : 'warn'
                  }
                >
                  {item.hasOverdueStatement
                    ? t('v1:r72.creditCard.dueOverdueBadge')
                    : item.cycle.daysUntilDue === 0
                      ? t('v1:r72.creditCard.dueTodayBadge')
                      : t('v1:r72.creditCard.dueInDaysBadge', { days: item.cycle.daysUntilDue })}
                </Badge>
              </span>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="overview-cc-due-jump-btn"
              onClick={() => navigateToViewTab('plan', 'obligations')}
              className="fv-btn !h-7 shrink-0 !px-2.5 !text-[11.5px]"
            >
              <span>{t('v1:r72.creditCard.overviewJumpObligationsBtn')}</span>
              <ArrowRight size={12} strokeWidth={1.85} />
            </button>
            <button
              type="button"
              data-testid="overview-cc-due-dismiss-btn"
              onClick={handleDismissOverviewCardBanner}
              aria-label={t('v1:r72.creditCard.dismissBannerAria')}
              title={t('v1:r72.creditCard.dismissBannerTooltip')}
              className="fv-icon-btn !h-7 !w-7 shrink-0"
            >
              <X size={13} strokeWidth={2} />
            </button>
          </div>
        </section>
      ) : null}

      {/* Missing FX Honesty Strip (never fabricate 1:1 parity) */}
      {displayFxMissing || missingFxCurrencies.length > 0 ? (
        <section
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-4 py-2 text-[12px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
            <span>
              {displayFxMissing
                ? t('ov.displayFxMissing', {
                    base: baseCurrency,
                    requested: requestedDisplayCurrency
                  })
                : t('ov.fxMissingCurrencies', { currencies: missingFxCurrencies.join(', ') })}
            </span>
          </div>
          <Badge tone="warn">{t('ov.fxMissing')}</Badge>
        </section>
      ) : null}

      {/* Customizable Overview Modules rendered strictly in uiPreferences.overviewModuleOrder */}
      {effectiveModuleOrder.map((modId, idx) => (
        <div
          key={modId}
          data-testid={`overview-module-${modId}`}
          data-module-order={idx}
          className="flex flex-col"
        >
          {moduleRenderers[modId]}
        </div>
      ))}

      {/* Custom Blend & Manual Benchmark Points Modal */}
      {showBlendModal ? (
        <Suspense fallback={null}>
          <BenchmarkBlendModal
            open={showBlendModal}
            onClose={() => setShowBlendModal(false)}
            onSaved={(createdId) => {
              if (createdId) {
                if (chartMode !== 'nav') setChartMode('nav')
                setSelectedBenchmarkId(createdId)
              }
            }}
          />
        </Suspense>
      ) : null}
    </div>
  )
}
