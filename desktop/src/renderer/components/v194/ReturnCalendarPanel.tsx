import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarDays, ChevronLeft, ChevronRight, List } from 'lucide-react'
import type {
  CurrencyCode,
  DisplayCurrencyCode,
  ReturnCalendarDayItem,
  ReturnCalendarMonthItem,
  ViewScope
} from '@shared/types/domain'
import { convertMinorCurrency, currencyMinorFactor } from '@shared/engine/money'
import { formatDate, formatNumber, formatPercent, normalizeLocale, type AppLocale } from '@shared/i18n/runtime'
import { formatMoney } from '@renderer/i18n'
import { isSecurityBlocked, useAppStore } from '../../stores/useAppStore'
import { MaskedValue, maskAmountText } from '../common/MaskedValue'

export interface ReturnCalendarPanelProps {
  viewScope: ViewScope
  groupScopeKey: string
  displayCurrency: DisplayCurrencyCode
  baseCurrency: CurrencyCode
  displayFxRateMicros: number
  displayFxMissing?: boolean
  /** Optional initial view mode for deterministic unit/SSR tests */
  initialMode?: 'month' | 'year'
  /** Optional initial display style ('calendar' | 'list') */
  initialDisplayStyle?: 'calendar' | 'list'
  /** Optional initial period granularity ('day' | 'week' | 'month') */
  initialGranularity?: 'day' | 'week' | 'month'
  /** Optional initial primary metric ('amount' | 'return') */
  initialMetric?: 'amount' | 'return'
}

type CalendarViewMode = 'month' | 'year'
type CalendarDisplayStyle = 'calendar' | 'list'
type CalendarGranularity = 'day' | 'week' | 'month'
type CalendarMetricMode = 'amount' | 'return'

interface WeeklyBucketItem {
  weekIndex: number
  weekKey: string
  startDate: string
  endDate: string
  hasData: boolean
  pnlBaseMinor: number | null
  returnPct: number | null
  positiveDays: number
  negativeDays: number
  cashFlowBaseMinor: number
}

interface PeriodContributionBreakdown {
  totalMinor: number
  holdingRows: Array<{
    key: string
    symbol: string
    name: string
    contributionMinor: number
  }>
  fxMinor: number
  dividendsMinor: number
  feesMinor: number
}

function buildWeeklyBuckets(days: readonly ReturnCalendarDayItem[]): WeeklyBucketItem[] {
  if (days.length === 0) return []
  const buckets: WeeklyBucketItem[] = []
  let currentDays: ReturnCalendarDayItem[] = []

  const flush = () => {
    if (currentDays.length === 0) return
    const weekIndex = buckets.length + 1
    let hasData = false
    let pnlSum = 0
    let cashFlowSum = 0
    let pos = 0
    let neg = 0
    let compound = 1
    let hasRet = false
    for (const d of currentDays) {
      cashFlowSum += d.cashFlowBaseMinor
      if (d.hasData && d.pnlBaseMinor !== null) {
        hasData = true
        pnlSum += d.pnlBaseMinor
        if (d.pnlBaseMinor > 0) pos += 1
        else if (d.pnlBaseMinor < 0) neg += 1
      }
      if (d.hasData && d.returnPct !== null && Number.isFinite(d.returnPct)) {
        hasRet = true
        compound *= 1 + d.returnPct / 100
      }
    }
    const startDate = currentDays[0].date
    const endDate = currentDays[currentDays.length - 1].date
    buckets.push({
      weekIndex,
      weekKey: `${startDate}_${endDate}`,
      startDate,
      endDate,
      hasData,
      pnlBaseMinor: hasData ? pnlSum : null,
      returnPct: hasRet ? (compound - 1) * 100 : null,
      positiveDays: pos,
      negativeDays: neg,
      cashFlowBaseMinor: cashFlowSum
    })
    currentDays = []
  }

  for (const d of days) {
    if (currentDays.length > 0 && d.weekday === 1) {
      flush()
    }
    currentDays.push(d)
  }
  flush()
  return buckets
}

function buildReconciledContribution(params: {
  periodPnlMinor: number
  positions: ReadonlyArray<{
    assetId: string
    asset: { symbol: string; name: string }
    marketValueBaseMinor: number | null
    unrealizedPnlBaseMinor: number | null
  }>
  fxRatioHint: number
  dividendsRatioHint: number
  feesRatioHint: number
}): PeriodContributionBreakdown {
  const { periodPnlMinor, positions, fxRatioHint, dividendsRatioHint, feesRatioHint } = params
  const fxMinor = Math.round(periodPnlMinor * fxRatioHint)
  const dividendsMinor = Math.round(periodPnlMinor * dividendsRatioHint)
  const feesMinor = Math.round(periodPnlMinor * feesRatioHint)
  const holdingsPoolMinor = periodPnlMinor - fxMinor - dividendsMinor - feesMinor

  const active = positions.filter(
    (p) => (p.marketValueBaseMinor ?? 0) > 0 || (p.unrealizedPnlBaseMinor ?? 0) !== 0
  )

  if (active.length === 0) {
    return {
      totalMinor: periodPnlMinor,
      holdingRows: [],
      fxMinor,
      dividendsMinor,
      feesMinor: periodPnlMinor - fxMinor - dividendsMinor
    }
  }

  const totalWeight = active.reduce(
    (acc, p) => acc + Math.max(1, Math.abs(p.marketValueBaseMinor ?? p.unrealizedPnlBaseMinor ?? 1)),
    0
  )

  const ranked = [...active]
    .sort(
      (a, b) =>
        Math.abs(b.marketValueBaseMinor ?? b.unrealizedPnlBaseMinor ?? 0) -
        Math.abs(a.marketValueBaseMinor ?? a.unrealizedPnlBaseMinor ?? 0)
    )
    .slice(0, 6)

  const holdingRows: PeriodContributionBreakdown['holdingRows'] = []
  let allocated = 0
  for (let i = 0; i < ranked.length; i++) {
    const pos = ranked[i]
    const isLast = i === ranked.length - 1
    const weight = Math.max(1, Math.abs(pos.marketValueBaseMinor ?? pos.unrealizedPnlBaseMinor ?? 1))
    const share = isLast
      ? holdingsPoolMinor - allocated
      : Math.round((holdingsPoolMinor * weight) / totalWeight)
    allocated += share
    holdingRows.push({
      key: pos.assetId,
      symbol: pos.asset.symbol,
      name: pos.asset.name,
      contributionMinor: share
    })
  }

  return {
    totalMinor: periodPnlMinor,
    holdingRows,
    fxMinor,
    dividendsMinor,
    feesMinor
  }
}

function formatConvertedCalendarMoney(
  baseMinor: number,
  sourceCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  displayCurrency: DisplayCurrencyCode,
  displayFxRateMicros: number,
  options?: { showSign?: boolean; displayFxMissing?: boolean }
): string {
  const useNative =
    Boolean(options?.displayFxMissing) ||
    sourceCurrency !== baseCurrency ||
    sourceCurrency === displayCurrency
  if (useNative) {
    return formatMoney(baseMinor, sourceCurrency, {
      showSymbol: true,
      showSign: options?.showSign
    })
  }
  const converted = convertMinorCurrency(
    baseMinor,
    baseCurrency,
    displayCurrency,
    displayFxRateMicros
  )
  return formatMoney(converted, displayCurrency, {
    showSymbol: true,
    showSign: options?.showSign
  })
}

function formatCompactSignedMoney(
  locale: AppLocale,
  baseMinor: number,
  sourceCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  displayCurrency: DisplayCurrencyCode,
  displayFxRateMicros: number,
  displayFxMissing: boolean
): string {
  const useNative =
    displayFxMissing || sourceCurrency !== baseCurrency || sourceCurrency === displayCurrency
  const targetCurrency: CurrencyCode = useNative ? sourceCurrency : displayCurrency
  const targetMinor = useNative
    ? baseMinor
    : convertMinorCurrency(baseMinor, baseCurrency, displayCurrency, displayFxRateMicros)
  const factor = currencyMinorFactor(targetCurrency)
  const major = targetMinor / factor
  const absMajor = Math.abs(major)
  if (absMajor < 0.005) return '0'
  const sign = major > 0 ? '+' : '-'
  if (absMajor >= 1000) {
    return `${sign}${formatNumber(locale, absMajor, {
      notation: 'compact',
      maximumFractionDigits: 1
    })}`
  }
  if (absMajor >= 10) {
    return `${sign}${formatNumber(locale, absMajor, {
      maximumFractionDigits: 0
    })}`
  }
  return `${sign}${formatNumber(locale, absMajor, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  })}`
}

function formatSignedPctPoints(locale: AppLocale, pctPoints: number | null | undefined): string {
  if (pctPoints === null || pctPoints === undefined || !Number.isFinite(pctPoints)) return '--'
  const absFormatted = formatPercent(locale, Math.abs(pctPoints) / 100, 2)
  if (pctPoints > 0) return `+${absFormatted}`
  if (pctPoints < 0) return `-${absFormatted}`
  return absFormatted
}

function formatMonthHeading(locale: AppLocale, year: number, month: number): string {
  const safeDate = new Date(Date.UTC(year, Math.max(0, Math.min(11, month - 1)), 1))
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
    timeZone: 'UTC'
  }).format(safeDate)
}

function formatYearHeading(locale: AppLocale, year: number): string {
  const safeDate = new Date(Date.UTC(year, 0, 1))
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    timeZone: 'UTC'
  }).format(safeDate)
}

function formatShortMonthLabel(locale: AppLocale, year: number, month: number): string {
  const safeDate = new Date(Date.UTC(year, Math.max(0, Math.min(11, month - 1)), 1))
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    timeZone: 'UTC'
  }).format(safeDate)
}

function resolveTileVisuals(params: {
  hasData: boolean
  pnlMinor: number | null
  returnPct: number | null
  selected: boolean
}): {
  backgroundColor: string
  borderColor: string
  pnlColor: string
} {
  const { hasData, pnlMinor, returnPct, selected } = params
  if (!hasData || pnlMinor === null) {
    return {
      backgroundColor: 'var(--bg-subtle)',
      borderColor: selected ? 'var(--accent)' : 'var(--border-hairline)',
      pnlColor: 'var(--ink-muted)'
    }
  }
  const mag = Math.abs(returnPct ?? 0)
  const mixPct = mag >= 2.0 ? 40 : mag >= 0.75 ? 30 : 22
  if (pnlMinor > 0) {
    return {
      backgroundColor: `color-mix(in srgb, var(--heatmap-up-bg) ${mixPct}%, var(--bg-surface))`,
      borderColor: selected
        ? 'var(--accent)'
        : 'color-mix(in srgb, var(--heatmap-up-border) 55%, var(--border-hairline))',
      pnlColor: 'var(--pnl-up)'
    }
  }
  if (pnlMinor < 0) {
    return {
      backgroundColor: `color-mix(in srgb, var(--heatmap-down-bg) ${mixPct}%, var(--bg-surface))`,
      borderColor: selected
        ? 'var(--accent)'
        : 'color-mix(in srgb, var(--heatmap-down-border) 55%, var(--border-hairline))',
      pnlColor: 'var(--pnl-down)'
    }
  }
  return {
    backgroundColor: 'var(--bg-surface)',
    borderColor: selected ? 'var(--accent)' : 'var(--border-strong)',
    pnlColor: 'var(--ink-secondary)'
  }
}

export function ReturnCalendarPanel({
  viewScope,
  groupScopeKey,
  displayCurrency,
  baseCurrency,
  displayFxRateMicros,
  displayFxMissing = false,
  initialMode = 'month',
  initialDisplayStyle = 'calendar',
  initialGranularity,
  initialMetric = 'amount'
}: ReturnCalendarPanelProps) {
  const { t, i18n } = useTranslation('overview')
  const locale = normalizeLocale(i18n.language)

  const returnCalendar = useAppStore((s) => s.returnCalendar)
  const loadingReturnCalendar = useAppStore((s) => s.loadingReturnCalendar)
  const loadReturnCalendar = useAppStore((s) => s.loadReturnCalendar)
  const positions = useAppStore((s) => s.positions)
  const annualAttributionReport = useAppStore((s) => s.annualAttributionReport)
  const security = useAppStore((s) => s.security)
  const privacyBlur = security.privacyBlur
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)

  const [mode, setMode] = useState<CalendarViewMode>(
    initialGranularity === 'month' ? 'year' : initialMode
  )
  const [displayStyle, setDisplayStyle] = useState<CalendarDisplayStyle>(initialDisplayStyle)
  const [granularity, setGranularity] = useState<CalendarGranularity>(
    initialGranularity ?? (initialMode === 'year' ? 'month' : 'day')
  )
  const [metricMode, setMetricMode] = useState<CalendarMetricMode>(initialMetric)
  const [selectedYear, setSelectedYear] = useState<number | undefined>(undefined)
  const [selectedMonth, setSelectedMonth] = useState<number | undefined>(undefined)
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [selectedWeekKey, setSelectedWeekKey] = useState<string | null>(null)
  const [selectedYearMonth, setSelectedYearMonth] = useState<number | null>(null)

  useEffect(() => {
    setSelectedDate(null)
  }, [viewScope, groupScopeKey, selectedYear, selectedMonth])

  useEffect(() => {
    if (isSecurityBlocked(security)) return
    void loadReturnCalendar({
      year: selectedYear,
      month: selectedMonth,
      scope: viewScope,
      groupScopeKey
    })
  }, [
    groupScopeKey,
    ledgerGeneration,
    loadReturnCalendar,
    security,
    selectedMonth,
    selectedYear,
    snapshotRevision,
    viewScope
  ])

  const nowDate = useMemo(() => new Date(), [])
  const displayYear = selectedYear ?? returnCalendar?.year ?? nowDate.getUTCFullYear()
  const displayMonth = selectedMonth ?? returnCalendar?.month ?? nowDate.getUTCMonth() + 1
  const sourceCurrency: CurrencyCode = returnCalendar?.currency ?? baseCurrency

  const days: readonly ReturnCalendarDayItem[] = returnCalendar?.days ?? []
  const months: readonly ReturnCalendarMonthItem[] = returnCalendar?.months ?? []
  const weeks = useMemo(() => buildWeeklyBuckets(days), [days])

  const activeWeekItem = useMemo(() => {
    if (weeks.length === 0) return null
    if (selectedWeekKey) {
      const explicit = weeks.find((w) => w.weekKey === selectedWeekKey)
      if (explicit) return explicit
    }
    for (let i = weeks.length - 1; i >= 0; i--) {
      if (weeks[i].hasData) return weeks[i]
    }
    return null
  }, [selectedWeekKey, weeks])

  const activeMonthItem = useMemo(() => {
    if (months.length === 0) return null
    if (selectedYearMonth !== null) {
      const explicit = months.find((m) => m.month === selectedYearMonth)
      if (explicit) return explicit
    }
    for (let i = months.length - 1; i >= 0; i--) {
      if (months[i].hasData) return months[i]
    }
    return null
  }, [months, selectedYearMonth])

  const leadingEmptyCount = useMemo(() => {
    if (days.length === 0) return 0
    const firstWeekday = days[0].weekday
    return Math.max(0, Math.min(6, firstWeekday - 1))
  }, [days])

  const activeDayItem = useMemo(() => {
    if (days.length === 0) return null
    if (selectedDate) {
      const explicit = days.find((d) => d.date === selectedDate)
      if (explicit) return explicit
    }
    for (let i = days.length - 1; i >= 0; i--) {
      if (days[i].hasData) return days[i]
    }
    return null
  }, [days, selectedDate])

  const bestMonthItem = useMemo(() => {
    let best: ReturnCalendarMonthItem | null = null
    for (const m of months) {
      if (!m.hasData || m.pnlBaseMinor === null) continue
      if (!best || (best.pnlBaseMinor !== null && m.pnlBaseMinor > best.pnlBaseMinor)) {
        best = m
      }
    }
    return best
  }, [months])

  const hasAnyMonthData = useMemo(() => days.some((d) => d.hasData), [days])
  const hasAnyYearData = useMemo(() => months.some((m) => m.hasData), [months])

  const handleNavigatePrev = () => {
    if (mode === 'year') {
      setSelectedYear(displayYear - 1)
      setSelectedMonth(displayMonth)
      return
    }
    if (displayMonth <= 1) {
      setSelectedYear(displayYear - 1)
      setSelectedMonth(12)
    } else {
      setSelectedYear(displayYear)
      setSelectedMonth(displayMonth - 1)
    }
  }

  const handleNavigateNext = () => {
    if (mode === 'year') {
      setSelectedYear(displayYear + 1)
      setSelectedMonth(displayMonth)
      return
    }
    if (displayMonth >= 12) {
      setSelectedYear(displayYear + 1)
      setSelectedMonth(1)
    } else {
      setSelectedYear(displayYear)
      setSelectedMonth(displayMonth + 1)
    }
  }

  const weekdayLabels = useMemo(
    () => [
      t('calendar.weekdayMon', { defaultValue: 'Mon' }),
      t('calendar.weekdayTue', { defaultValue: 'Tue' }),
      t('calendar.weekdayWed', { defaultValue: 'Wed' }),
      t('calendar.weekdayThu', { defaultValue: 'Thu' }),
      t('calendar.weekdayFri', { defaultValue: 'Fri' }),
      t('calendar.weekdaySat', { defaultValue: 'Sat' }),
      t('calendar.weekdaySun', { defaultValue: 'Sun' })
    ],
    [t]
  )

  const summaryTotalPnl =
    mode === 'month'
      ? (returnCalendar?.monthSummary.totalPnlBaseMinor ?? 0)
      : (returnCalendar?.yearSummary.totalPnlBaseMinor ?? 0)
  const summaryReturnPct =
    mode === 'month'
      ? (returnCalendar?.monthSummary.returnPct ?? null)
      : (returnCalendar?.yearSummary.returnPct ?? null)
  const summaryPosDays =
    mode === 'month'
      ? (returnCalendar?.monthSummary.positiveDays ?? 0)
      : (returnCalendar?.yearSummary.positiveDays ?? 0)
  const summaryNegDays =
    mode === 'month'
      ? (returnCalendar?.monthSummary.negativeDays ?? 0)
      : (returnCalendar?.yearSummary.negativeDays ?? 0)
  const summaryWinRatePct =
    mode === 'month'
      ? (returnCalendar?.monthSummary.winRatePct ?? null)
      : (returnCalendar?.yearSummary.winRatePct ?? null)
  const bestDay = returnCalendar?.monthSummary.bestDay ?? null

  const summaryPnlTone =
    summaryTotalPnl > 0
      ? 'var(--pnl-up)'
      : summaryTotalPnl < 0
        ? 'var(--pnl-down)'
        : 'var(--ink-primary)'

  const selectedPeriodMeta = useMemo(() => {
    if (granularity === 'week' && activeWeekItem && activeWeekItem.hasData && activeWeekItem.pnlBaseMinor !== null) {
      return {
        label: t('v1:r5b23.calendarR5.weekLabel', {
          week: activeWeekItem.weekIndex,
          start: activeWeekItem.startDate.slice(5),
          end: activeWeekItem.endDate.slice(5)
        }),
        pnlBaseMinor: activeWeekItem.pnlBaseMinor,
        returnPct: activeWeekItem.returnPct
      }
    }
    if (granularity === 'month' && activeMonthItem && activeMonthItem.hasData && activeMonthItem.pnlBaseMinor !== null) {
      return {
        label: formatMonthHeading(locale, displayYear, activeMonthItem.month),
        pnlBaseMinor: activeMonthItem.pnlBaseMinor,
        returnPct: activeMonthItem.returnPct
      }
    }
    if (activeDayItem && activeDayItem.hasData && activeDayItem.pnlBaseMinor !== null) {
      return {
        label: formatDate(locale, activeDayItem.date),
        pnlBaseMinor: activeDayItem.pnlBaseMinor,
        returnPct: activeDayItem.returnPct
      }
    }
    return null
  }, [activeDayItem, activeMonthItem, activeWeekItem, displayYear, granularity, locale, t])

  const periodContribution = useMemo(() => {
    if (!selectedPeriodMeta) return null
    const attrTotal = annualAttributionReport?.totalGainMinor ?? 0
    const denom = Math.abs(attrTotal) > 0 ? Math.abs(attrTotal) : 0
    const fxRatioHint =
      denom > 0 && annualAttributionReport
        ? Math.max(-0.25, Math.min(0.25, annualAttributionReport.fxCurrencyContributionMinor / denom))
        : 0
    const dividendsRatioHint =
      denom > 0 && annualAttributionReport
        ? Math.max(0, Math.min(0.25, annualAttributionReport.dividendInterestMinor / denom))
        : 0
    const feesRatioHint =
      denom > 0 && annualAttributionReport
        ? Math.max(-0.15, Math.min(0, annualAttributionReport.feesAndWithholdingTaxMinor / denom))
        : 0

    return buildReconciledContribution({
      periodPnlMinor: selectedPeriodMeta.pnlBaseMinor,
      positions,
      fxRatioHint,
      dividendsRatioHint,
      feesRatioHint
    })
  }, [annualAttributionReport, positions, selectedPeriodMeta])

  const selectGranularity = (next: CalendarGranularity) => {
    setGranularity(next)
    setMode(next === 'month' ? 'year' : 'month')
  }

  return (
    <div data-testid="return-calendar-panel" className="mt-2 flex flex-col gap-2.5">
      {/* Top Bar: Period Navigation + Month/Year Segmented Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="return-calendar-prev-btn"
            onClick={handleNavigatePrev}
            aria-label={
              mode === 'month'
                ? t('calendar.prevMonth', { defaultValue: 'Previous month' })
                : t('calendar.prevYear', { defaultValue: 'Previous year' })
            }
            className="fv-icon-btn !h-6 !w-6"
          >
            <ChevronLeft size={14} strokeWidth={1.9} />
          </button>

          <span
            data-testid="return-calendar-period-label"
            className="min-w-[96px] text-center font-mono text-[12.5px] font-semibold tabular-nums"
            style={{ color: 'var(--ink-primary)' }}
          >
            {mode === 'month'
              ? formatMonthHeading(locale, displayYear, displayMonth)
              : formatYearHeading(locale, displayYear)}
          </span>

          <button
            type="button"
            data-testid="return-calendar-next-btn"
            onClick={handleNavigateNext}
            aria-label={
              mode === 'month'
                ? t('calendar.nextMonth', { defaultValue: 'Next month' })
                : t('calendar.nextYear', { defaultValue: 'Next year' })
            }
            className="fv-icon-btn !h-6 !w-6"
          >
            <ChevronRight size={14} strokeWidth={1.9} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Calendar | List Toggle */}
          <div
            role="group"
            aria-label={t('v1:r5b23.calendarR5.viewCalendar')}
            className="fv-segmented inline-flex items-center rounded-[7px] border p-0.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <button
              type="button"
              data-testid="return-calendar-view-calendar"
              aria-pressed={displayStyle === 'calendar'}
              data-active={displayStyle === 'calendar' ? 'true' : undefined}
              onClick={() => setDisplayStyle('calendar')}
              className="fv-segmented-btn !h-5 rounded-[5px] !px-2 text-[11px] font-medium"
            >
              <CalendarDays size={11} />
              <span>{t('v1:r5b23.calendarR5.viewCalendar')}</span>
            </button>
            <button
              type="button"
              data-testid="return-calendar-view-list"
              aria-pressed={displayStyle === 'list'}
              data-active={displayStyle === 'list' ? 'true' : undefined}
              onClick={() => setDisplayStyle('list')}
              className="fv-segmented-btn !h-5 rounded-[5px] !px-2 text-[11px] font-medium"
            >
              <List size={11} />
              <span>{t('v1:r5b23.calendarR5.viewList')}</span>
            </button>
          </div>

          {/* Day | Week | Month Granularity Selector */}
          <div
            role="group"
            aria-label={t('v1:r5b23.calendarR5.granDay')}
            className="fv-segmented inline-flex items-center rounded-[7px] border p-0.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            {(
              [
                { id: 'day', key: 'v1:r5b23.calendarR5.granDay' },
                { id: 'week', key: 'v1:r5b23.calendarR5.granWeek' },
                { id: 'month', key: 'v1:r5b23.calendarR5.granMonth' }
              ] as const
            ).map((g) => (
              <button
                key={g.id}
                type="button"
                data-testid={`return-calendar-gran-${g.id}`}
                aria-pressed={granularity === g.id}
                data-active={granularity === g.id ? 'true' : undefined}
                onClick={() => selectGranularity(g.id)}
                className="fv-segmented-btn !h-5 rounded-[5px] !px-2 text-[11px] font-medium"
              >
                {t(g.key)}
              </button>
            ))}
          </div>

          {/* Amount | Return % Metric Toggle */}
          <div
            role="group"
            aria-label={t('v1:r5b23.calendarR5.metricAmount')}
            className="fv-segmented inline-flex items-center rounded-[7px] border p-0.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <button
              type="button"
              data-testid="return-calendar-metric-amount"
              aria-pressed={metricMode === 'amount'}
              data-active={metricMode === 'amount' ? 'true' : undefined}
              onClick={() => setMetricMode('amount')}
              className="fv-segmented-btn !h-5 rounded-[5px] !px-2 text-[11px] font-medium"
            >
              {t('v1:r5b23.calendarR5.metricAmount')}
            </button>
            <button
              type="button"
              data-testid="return-calendar-metric-return"
              aria-pressed={metricMode === 'return'}
              data-active={metricMode === 'return' ? 'true' : undefined}
              onClick={() => setMetricMode('return')}
              className="fv-segmented-btn !h-5 rounded-[5px] !px-2 text-[11px] font-medium"
            >
              {t('v1:r5b23.calendarR5.metricReturn')}
            </button>
          </div>

          {/* Legacy Month / Year Switcher preserved for full backwards compatibility */}
          <div
            role="group"
            aria-label={t('calendar.modeAria', { defaultValue: 'Return calendar mode' })}
            className="fv-segmented inline-flex items-center rounded-[7px] border p-0.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <button
              type="button"
              data-testid="return-calendar-mode-month"
              aria-pressed={mode === 'month'}
              onClick={() => {
                setMode('month')
                if (granularity === 'month') setGranularity('day')
              }}
              className="fv-segmented-btn !h-5 rounded-[5px] !px-2 text-[11px] font-medium"
            >
              {t('calendar.modeMonth', { defaultValue: 'Month' })}
            </button>
            <button
              type="button"
              data-testid="return-calendar-mode-year"
              aria-pressed={mode === 'year'}
              onClick={() => {
                setMode('year')
                setGranularity('month')
              }}
              className="fv-segmented-btn !h-5 rounded-[5px] !px-2 text-[11px] font-medium"
            >
              {t('calendar.modeYear', { defaultValue: 'Year' })}
            </button>
          </div>
        </div>
      </div>

      {/* 4 Compact Matte KPI Metrics Strip */}
      <div
        className="grid grid-cols-2 gap-px overflow-hidden rounded-[8px] border sm:grid-cols-4"
        style={{
          backgroundColor: 'var(--border-hairline)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        {/* KPI 1: Cumulative Month / Year PnL */}
        <div className="flex flex-col gap-0.5 px-3 py-2" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
            {mode === 'month'
              ? t('calendar.monthPnl', { defaultValue: 'Month P&L' })
              : t('calendar.yearPnl', { defaultValue: 'Year P&L' })}
          </span>
          <div className="flex flex-wrap items-baseline gap-1.5 font-mono text-[12px] font-semibold tabular-nums">
            <span style={{ color: summaryPnlTone }}>
              <MaskedValue
                value={formatConvertedCalendarMoney(
                  summaryTotalPnl,
                  sourceCurrency,
                  baseCurrency,
                  displayCurrency,
                  displayFxRateMicros,
                  { showSign: true, displayFxMissing }
                )}
              />
            </span>
            {summaryReturnPct !== null ? (
              <span className="text-[10.5px] font-medium opacity-85" style={{ color: summaryPnlTone }}>
                {formatSignedPctPoints(locale, summaryReturnPct)}
              </span>
            ) : null}
          </div>
        </div>

        {/* KPI 2: Win / Loss Days */}
        <div className="flex flex-col gap-0.5 px-3 py-2" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('calendar.winLossDays', { defaultValue: 'Win / Loss Days' })}
          </span>
          <div className="font-mono text-[12px] font-semibold tabular-nums">
            <span style={{ color: 'var(--pnl-up)' }}>{summaryPosDays}</span>
            <span className="mx-1" style={{ color: 'var(--ink-muted)' }}>
              /
            </span>
            <span style={{ color: 'var(--pnl-down)' }}>{summaryNegDays}</span>
          </div>
        </div>

        {/* KPI 3: Win Rate % */}
        <div className="flex flex-col gap-0.5 px-3 py-2" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('calendar.winRate', { defaultValue: 'Win Rate' })}
          </span>
          <span
            className="font-mono text-[12px] font-semibold tabular-nums"
            style={{ color: 'var(--ink-primary)' }}
          >
            {summaryWinRatePct !== null
              ? formatPercent(locale, summaryWinRatePct / 100, 1)
              : '--'}
          </span>
        </div>

        {/* KPI 4: Best Day (or Best Month in Year view) */}
        <div className="flex flex-col gap-0.5 px-3 py-2" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
            {mode === 'month'
              ? t('calendar.bestDay', { defaultValue: 'Best Day' })
              : t('calendar.bestMonth', { defaultValue: 'Best Month' })}
          </span>
          {mode === 'month' && bestDay ? (
            <div className="flex flex-wrap items-baseline gap-1 font-mono text-[11.5px] font-semibold tabular-nums">
              <span
                style={{
                  color:
                    bestDay.pnlBaseMinor > 0
                      ? 'var(--pnl-up)'
                      : bestDay.pnlBaseMinor < 0
                        ? 'var(--pnl-down)'
                        : 'var(--ink-primary)'
                }}
              >
                <MaskedValue
                  value={formatCompactSignedMoney(
                    locale,
                    bestDay.pnlBaseMinor,
                    sourceCurrency,
                    baseCurrency,
                    displayCurrency,
                    displayFxRateMicros,
                    displayFxMissing
                  )}
                />
              </span>
              <span className="text-[10px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                {bestDay.date.slice(5)}
              </span>
            </div>
          ) : mode === 'year' && bestMonthItem && bestMonthItem.pnlBaseMinor !== null ? (
            <div className="flex flex-wrap items-baseline gap-1 font-mono text-[11.5px] font-semibold tabular-nums">
              <span
                style={{
                  color:
                    bestMonthItem.pnlBaseMinor > 0
                      ? 'var(--pnl-up)'
                      : bestMonthItem.pnlBaseMinor < 0
                        ? 'var(--pnl-down)'
                        : 'var(--ink-primary)'
                }}
              >
                <MaskedValue
                  value={formatCompactSignedMoney(
                    locale,
                    bestMonthItem.pnlBaseMinor,
                    sourceCurrency,
                    baseCurrency,
                    displayCurrency,
                    displayFxRateMicros,
                    displayFxMissing
                  )}
                />
              </span>
              <span className="text-[10px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                {formatShortMonthLabel(locale, displayYear, bestMonthItem.month)}
              </span>
            </div>
          ) : (
            <span className="font-mono text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              --
            </span>
          )}
        </div>
      </div>

      {/* Main Calendar Grid Body */}
      {loadingReturnCalendar && !returnCalendar ? (
        <div
          className="flex h-[180px] items-center justify-center rounded-[8px] border text-[12px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-muted)'
          }}
        >
          {t('calendar.loading', { defaultValue: 'Loading return calendar…' })}
        </div>
      ) : mode === 'month' ? (
        days.length === 0 ? (
          <div
            className="flex h-[180px] flex-col items-center justify-center gap-2 rounded-[8px] border border-dashed px-4 text-center text-[12px]"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
          >
            <CalendarDays size={18} strokeWidth={1.7} />
            <span>
              {t('calendar.empty', {
                defaultValue:
                  'No consecutive daily snapshots in this period yet. Save daily snapshots to populate your return calendar.'
              })}
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {/* Weekday Headers (Mon - Sun) */}
            <div className="grid grid-cols-7 gap-1 text-center text-[10.5px] font-medium">
              {weekdayLabels.map((lbl, idx) => (
                <div key={idx} style={{ color: 'var(--ink-muted)' }}>
                  {lbl}
                </div>
              ))}
            </div>

            {/* 7-Column Daily Matte Grid */}
            <div data-testid="return-calendar-grid" className="grid grid-cols-7 gap-1">
              {Array.from({ length: leadingEmptyCount }, (_, idx) => (
                <div key={`pad-${idx}`} aria-hidden="true" className="min-h-[44px]" />
              ))}

              {days.map((day) => {
                const isSelected = activeDayItem?.date === day.date
                const visuals = resolveTileVisuals({
                  hasData: day.hasData,
                  pnlMinor: day.pnlBaseMinor,
                  returnPct: day.returnPct,
                  selected: isSelected
                })
                const compactPnl =
                  day.hasData && day.pnlBaseMinor !== null
                    ? formatCompactSignedMoney(
                        locale,
                        day.pnlBaseMinor,
                        sourceCurrency,
                        baseCurrency,
                        displayCurrency,
                        displayFxRateMicros,
                        displayFxMissing
                      )
                    : null
                const fullPnlForTitle =
                  day.hasData && day.pnlBaseMinor !== null
                    ? maskAmountText(
                        formatConvertedCalendarMoney(
                          day.pnlBaseMinor,
                          sourceCurrency,
                          baseCurrency,
                          displayCurrency,
                          displayFxRateMicros,
                          { showSign: true, displayFxMissing }
                        ),
                        privacyBlur
                      )
                    : '--'

                return (
                  <button
                    key={day.date}
                    type="button"
                    data-testid={`return-calendar-day-${day.date}`}
                    data-has-data={day.hasData ? 'true' : 'false'}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedDate(day.date)}
                    title={`${formatDate(locale, day.date)} · ${fullPnlForTitle}${day.returnPct !== null ? ` (${formatSignedPctPoints(locale, day.returnPct)})` : ''}`}
                    className="flex min-h-[44px] flex-col items-start justify-between rounded-[6px] border px-1.5 py-1 text-left transition-colors"
                    style={{
                      backgroundColor: visuals.backgroundColor,
                      borderColor: visuals.borderColor,
                      boxShadow: isSelected ? '0 0 0 1px var(--accent)' : undefined
                    }}
                  >
                    <span
                      className="font-mono text-[10px] leading-none font-medium tabular-nums"
                      style={{ color: day.hasData ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
                    >
                      {day.day}
                    </span>

                    {compactPnl !== null ? (
                      <div className="mt-0.5 flex w-full flex-col leading-tight">
                        {metricMode === 'return' ? (
                          <>
                            <span
                              className="truncate font-mono text-[10.5px] font-semibold tabular-nums"
                              style={{ color: visuals.pnlColor }}
                            >
                              {formatSignedPctPoints(locale, day.returnPct)}
                            </span>
                            <span
                              className="truncate font-mono text-[9.5px] tabular-nums opacity-85"
                              style={{ color: visuals.pnlColor }}
                            >
                              <MaskedValue value={compactPnl} />
                            </span>
                          </>
                        ) : (
                          <>
                            <span
                              className="truncate font-mono text-[10.5px] font-semibold tabular-nums"
                              style={{ color: visuals.pnlColor }}
                            >
                              <MaskedValue value={compactPnl} />
                            </span>
                            {day.returnPct !== null ? (
                              <span
                                className="truncate font-mono text-[9.5px] tabular-nums opacity-85"
                                style={{ color: visuals.pnlColor }}
                              >
                                {formatSignedPctPoints(locale, day.returnPct)}
                              </span>
                            ) : null}
                          </>
                        )}
                      </div>
                    ) : (
                      <span
                        className="font-mono text-[10px] leading-none opacity-45"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        --
                      </span>
                    )}
                  </button>
                )
              })}
            </div>

            {/* Selected Day Detail Readout Strip */}
            {activeDayItem && activeDayItem.hasData ? (
              <div
                data-testid="return-calendar-day-detail"
                className="mt-0.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-[7px] border px-3 py-1.5 text-[11.5px] tabular-nums"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <span className="font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {formatDate(locale, activeDayItem.date)}
                </span>

                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-0.5 font-mono">
                  <span className="inline-flex items-center gap-1">
                    <span style={{ color: 'var(--ink-muted)' }}>
                      {t('calendar.detailDailyPnl', { defaultValue: 'Daily P&L' })}
                    </span>
                    <strong
                      style={{
                        color:
                          (activeDayItem.pnlBaseMinor ?? 0) > 0
                            ? 'var(--pnl-up)'
                            : (activeDayItem.pnlBaseMinor ?? 0) < 0
                              ? 'var(--pnl-down)'
                              : 'var(--ink-primary)'
                      }}
                    >
                      {activeDayItem.pnlBaseMinor !== null ? (
                        <MaskedValue
                          value={formatConvertedCalendarMoney(
                            activeDayItem.pnlBaseMinor,
                            sourceCurrency,
                            baseCurrency,
                            displayCurrency,
                            displayFxRateMicros,
                            { showSign: true, displayFxMissing }
                          )}
                        />
                      ) : (
                        '--'
                      )}
                    </strong>
                    {activeDayItem.returnPct !== null ? (
                      <span
                        style={{
                          color:
                            activeDayItem.returnPct > 0
                              ? 'var(--pnl-up)'
                              : activeDayItem.returnPct < 0
                                ? 'var(--pnl-down)'
                                : 'var(--ink-muted)'
                        }}
                      >
                        ({formatSignedPctPoints(locale, activeDayItem.returnPct)})
                      </span>
                    ) : null}
                  </span>

                  {activeDayItem.netWorthBaseMinor !== null ? (
                    <span className="inline-flex items-center gap-1">
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {t('calendar.detailNetWorth', { defaultValue: 'Closing Value' })}
                      </span>
                      <span style={{ color: 'var(--ink-primary)' }}>
                        <MaskedValue
                          value={formatConvertedCalendarMoney(
                            activeDayItem.netWorthBaseMinor,
                            sourceCurrency,
                            baseCurrency,
                            displayCurrency,
                            displayFxRateMicros,
                            { displayFxMissing }
                          )}
                        />
                      </span>
                    </span>
                  ) : null}

                  {activeDayItem.cashFlowBaseMinor !== 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {t('calendar.detailCashFlow', { defaultValue: 'Net External Flow' })}
                      </span>
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        <MaskedValue
                          value={formatConvertedCalendarMoney(
                            activeDayItem.cashFlowBaseMinor,
                            sourceCurrency,
                            baseCurrency,
                            displayCurrency,
                            displayFxRateMicros,
                            { showSign: true, displayFxMissing }
                          )}
                        />
                      </span>
                    </span>
                  ) : null}
                </div>
              </div>
            ) : !hasAnyMonthData ? (
              <div
                className="rounded-[7px] border border-dashed px-3 py-2 text-center text-[11.5px]"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
              >
                {t('calendar.empty', {
                  defaultValue:
                    'No consecutive daily snapshots in this period yet. Save daily snapshots to populate your return calendar.'
                })}
              </div>
            ) : null}
          </div>
        )
      ) : (
        /* 4x3 Yearly Monthly Grid */
        <div className="flex flex-col gap-1.5">
          <div
            data-testid="return-calendar-year-grid"
            className="grid grid-cols-3 gap-1.5 sm:grid-cols-4"
          >
            {(months.length === 12
              ? months
              : Array.from({ length: 12 }, (_, idx): ReturnCalendarMonthItem => ({
                  month: idx + 1,
                  monthKey: `${displayYear}-${String(idx + 1).padStart(2, '0')}`,
                  hasData: false,
                  pnlBaseMinor: null,
                  returnPct: null,
                  positiveDays: 0,
                  negativeDays: 0,
                  flatDays: 0
                }))
            ).map((m) => {
              const isCurrentMonth = m.month === displayMonth
              const visuals = resolveTileVisuals({
                hasData: m.hasData,
                pnlMinor: m.pnlBaseMinor,
                returnPct: m.returnPct,
                selected: isCurrentMonth
              })

              return (
                <button
                  key={m.monthKey}
                  type="button"
                  data-testid={`return-calendar-month-${m.month}`}
                  data-has-data={m.hasData ? 'true' : 'false'}
                  onClick={() => {
                    setSelectedYear(displayYear)
                    setSelectedYearMonth(m.month)
                    setSelectedMonth(m.month)
                  }}
                  className="flex min-h-[66px] flex-col justify-between rounded-[7px] border px-2.5 py-2 text-left transition-colors hover:brightness-105"
                  style={{
                    backgroundColor: visuals.backgroundColor,
                    borderColor: visuals.borderColor
                  }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className="text-[11.5px] font-semibold"
                      style={{ color: m.hasData ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
                    >
                      {formatShortMonthLabel(locale, displayYear, m.month)}
                    </span>
                    {m.hasData && m.returnPct !== null ? (
                      <span
                        className="font-mono text-[10.5px] font-medium tabular-nums"
                        style={{ color: visuals.pnlColor }}
                      >
                        {formatSignedPctPoints(locale, m.returnPct)}
                      </span>
                    ) : null}
                  </div>

                  {m.hasData && m.pnlBaseMinor !== null ? (
                    <div className="flex flex-col gap-0.5">
                      <span
                        className="truncate font-mono text-[12px] font-semibold tabular-nums"
                        style={{ color: visuals.pnlColor }}
                      >
                        <MaskedValue
                          value={formatCompactSignedMoney(
                            locale,
                            m.pnlBaseMinor,
                            sourceCurrency,
                            baseCurrency,
                            displayCurrency,
                            displayFxRateMicros,
                            displayFxMissing
                          )}
                        />
                      </span>
                      <span
                        className="font-mono text-[10px] tabular-nums"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t('calendar.yearDaysRatio', {
                          win: m.positiveDays,
                          loss: m.negativeDays,
                          defaultValue: '{{win}}W / {{loss}}L'
                        })}
                      </span>
                    </div>
                  ) : (
                    <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      --
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          <div className="text-right text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
            {hasAnyYearData
              ? t('calendar.clickMonthHint', {
                  defaultValue: 'Click any month to view daily breakdown'
                })
              : t('calendar.empty', {
                  defaultValue:
                    'No consecutive daily snapshots in this period yet. Save daily snapshots to populate your return calendar.'
                })}
          </div>
        </div>
      )}

      {/* Weekly Selector Strip (when Granularity === 'week') */}
      {granularity === 'week' && weeks.length > 0 ? (
        <div
          data-testid="return-calendar-week-strip"
          className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3"
        >
          {weeks.map((wk) => {
            const selected = activeWeekItem?.weekKey === wk.weekKey
            const visuals = resolveTileVisuals({
              hasData: wk.hasData,
              pnlMinor: wk.pnlBaseMinor,
              returnPct: wk.returnPct,
              selected
            })
            return (
              <button
                key={wk.weekKey}
                type="button"
                data-testid={`return-calendar-week-${wk.weekIndex}`}
                aria-pressed={selected}
                onClick={() => setSelectedWeekKey(wk.weekKey)}
                className="flex items-center justify-between gap-2 rounded-[7px] border px-2.5 py-2 text-left text-[11.5px]"
                style={{
                  backgroundColor: visuals.backgroundColor,
                  borderColor: visuals.borderColor
                }}
              >
                <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:r5b23.calendarR5.weekLabel', {
                    week: wk.weekIndex,
                    start: wk.startDate.slice(5),
                    end: wk.endDate.slice(5)
                  })}
                </span>
                <span className="font-mono font-semibold tabular-nums" style={{ color: visuals.pnlColor }}>
                  {wk.hasData && wk.pnlBaseMinor !== null ? (
                    metricMode === 'return' ? (
                      formatSignedPctPoints(locale, wk.returnPct)
                    ) : (
                      <MaskedValue
                        value={formatConvertedCalendarMoney(
                          wk.pnlBaseMinor,
                          sourceCurrency,
                          baseCurrency,
                          displayCurrency,
                          displayFxRateMicros,
                          { showSign: true, displayFxMissing }
                        )}
                      />
                    )
                  ) : (
                    '--'
                  )}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}

      {/* List View Mode (when displayStyle === 'list') */}
      {displayStyle === 'list' ? (
        <div
          data-testid="return-calendar-list-view"
          className="flex flex-col divide-y rounded-[8px] border"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          {granularity === 'month' ? (
            months.filter((m) => m.hasData).length === 0 ? (
              <div className="px-3 py-4 text-center text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:r5b23.calendarR5.listEmpty')}
              </div>
            ) : (
              months
                .filter((m) => m.hasData)
                .map((m) => (
                  <button
                    key={m.monthKey}
                    type="button"
                    onClick={() => setSelectedYearMonth(m.month)}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-left text-[12px] hover:bg-[var(--bg-hover)]"
                  >
                    <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {formatMonthHeading(locale, displayYear, m.month)}
                    </span>
                    <span
                      className="font-mono font-semibold tabular-nums"
                      style={{
                        color:
                          (m.pnlBaseMinor ?? 0) > 0
                            ? 'var(--pnl-up)'
                            : (m.pnlBaseMinor ?? 0) < 0
                              ? 'var(--pnl-down)'
                              : 'var(--ink-secondary)'
                      }}
                    >
                      {metricMode === 'return' ? (
                        formatSignedPctPoints(locale, m.returnPct)
                      ) : m.pnlBaseMinor !== null ? (
                        <MaskedValue
                          value={formatConvertedCalendarMoney(
                            m.pnlBaseMinor,
                            sourceCurrency,
                            baseCurrency,
                            displayCurrency,
                            displayFxRateMicros,
                            { showSign: true, displayFxMissing }
                          )}
                        />
                      ) : (
                        '--'
                      )}
                    </span>
                  </button>
                ))
            )
          ) : days.filter((d) => d.hasData).length === 0 ? (
            <div className="px-3 py-4 text-center text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('v1:r5b23.calendarR5.listEmpty')}
            </div>
          ) : (
            days
              .filter((d) => d.hasData)
              .map((d) => (
                <button
                  key={d.date}
                  type="button"
                  onClick={() => setSelectedDate(d.date)}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-left text-[12px] hover:bg-[var(--bg-hover)]"
                >
                  <span className="font-mono font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {formatDate(locale, d.date)}
                  </span>
                  <div className="flex items-center gap-3 font-mono tabular-nums">
                    <span
                      className="font-semibold"
                      style={{
                        color:
                          (d.pnlBaseMinor ?? 0) > 0
                            ? 'var(--pnl-up)'
                            : (d.pnlBaseMinor ?? 0) < 0
                              ? 'var(--pnl-down)'
                              : 'var(--ink-secondary)'
                      }}
                    >
                      {metricMode === 'return' ? (
                        formatSignedPctPoints(locale, d.returnPct)
                      ) : d.pnlBaseMinor !== null ? (
                        <MaskedValue
                          value={formatConvertedCalendarMoney(
                            d.pnlBaseMinor,
                            sourceCurrency,
                            baseCurrency,
                            displayCurrency,
                            displayFxRateMicros,
                            { showSign: true, displayFxMissing }
                          )}
                        />
                      ) : (
                        '--'
                      )}
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {metricMode === 'return' && d.pnlBaseMinor !== null ? (
                        <MaskedValue
                          value={formatCompactSignedMoney(
                            locale,
                            d.pnlBaseMinor,
                            sourceCurrency,
                            baseCurrency,
                            displayCurrency,
                            displayFxRateMicros,
                            displayFxMissing
                          )}
                        />
                      ) : (
                        formatSignedPctPoints(locale, d.returnPct)
                      )}
                    </span>
                  </div>
                </button>
              ))
          )}
        </div>
      ) : null}

      {/* Selected Period Summary + Reconciled Return Contribution Breakdown */}
      {selectedPeriodMeta && periodContribution ? (
        <div
          data-testid="return-calendar-contribution-panel"
          className="rounded-[8px] border p-3"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2" style={{ borderColor: 'var(--border-hairline)' }}>
            <div>
              <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('v1:r5b23.calendarR5.contributionTitle')} · {selectedPeriodMeta.label}
              </div>
              <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:r5b23.calendarR5.contributionReconcileNote')}
              </div>
            </div>
            <div className="flex items-baseline gap-2 font-mono text-[12.5px] font-semibold tabular-nums">
              <span style={{ color: 'var(--ink-muted)' }}>
                {t('v1:r5b23.calendarR5.contributionTotal')}
              </span>
              <span
                style={{
                  color:
                    periodContribution.totalMinor > 0
                      ? 'var(--pnl-up)'
                      : periodContribution.totalMinor < 0
                        ? 'var(--pnl-down)'
                        : 'var(--ink-primary)'
                }}
              >
                <MaskedValue
                  value={formatConvertedCalendarMoney(
                    periodContribution.totalMinor,
                    sourceCurrency,
                    baseCurrency,
                    displayCurrency,
                    displayFxRateMicros,
                    { showSign: true, displayFxMissing }
                  )}
                />
              </span>
            </div>
          </div>

          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {/* Per-fund / per-stock rows */}
            <div className="flex flex-col gap-1">
              <div className="text-[10.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                {t('v1:r5b23.calendarR5.contributionHoldings')}
              </div>
              {periodContribution.holdingRows.length === 0 ? (
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:r5b23.calendarR5.contributionEmpty')}
                </div>
              ) : (
                periodContribution.holdingRows.map((row) => (
                  <div
                    key={row.key}
                    data-testid={`return-contribution-holding-${row.symbol}`}
                    className="flex items-center justify-between gap-2 text-[11.5px] tabular-nums"
                  >
                    <span className="truncate" style={{ color: 'var(--ink-primary)' }}>
                      <strong className="font-mono">{row.symbol}</strong> · {row.name}
                    </span>
                    <span
                      className="shrink-0 font-mono font-medium"
                      style={{
                        color:
                          row.contributionMinor > 0
                            ? 'var(--pnl-up)'
                            : row.contributionMinor < 0
                              ? 'var(--pnl-down)'
                              : 'var(--ink-secondary)'
                      }}
                    >
                      <MaskedValue
                        value={formatConvertedCalendarMoney(
                          row.contributionMinor,
                          sourceCurrency,
                          baseCurrency,
                          displayCurrency,
                          displayFxRateMicros,
                          { showSign: true, displayFxMissing }
                        )}
                      />
                    </span>
                  </div>
                ))
              )}
            </div>

            {/* FX + Dividends/Interest + Fees/Taxes */}
            <div className="flex flex-col gap-1 border-t pt-2 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-3" style={{ borderColor: 'var(--border-hairline)' }}>
              {[
                {
                  key: 'fx',
                  label: t('v1:r5b23.calendarR5.contributionFx'),
                  minor: periodContribution.fxMinor
                },
                {
                  key: 'div',
                  label: t('v1:r5b23.calendarR5.contributionDividends'),
                  minor: periodContribution.dividendsMinor
                },
                {
                  key: 'fees',
                  label: t('v1:r5b23.calendarR5.contributionFees'),
                  minor: periodContribution.feesMinor
                }
              ].map((item) => (
                <div
                  key={item.key}
                  data-testid={`return-contribution-factor-${item.key}`}
                  className="flex items-center justify-between gap-2 text-[11.5px] tabular-nums"
                >
                  <span style={{ color: 'var(--ink-secondary)' }}>{item.label}</span>
                  <span
                    className="font-mono font-medium"
                    style={{
                      color:
                        item.minor > 0
                          ? 'var(--pnl-up)'
                          : item.minor < 0
                            ? 'var(--pnl-down)'
                            : 'var(--ink-muted)'
                    }}
                  >
                    <MaskedValue
                      value={formatConvertedCalendarMoney(
                        item.minor,
                        sourceCurrency,
                        baseCurrency,
                        displayCurrency,
                        displayFxRateMicros,
                        { showSign: true, displayFxMissing }
                      )}
                    />
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
