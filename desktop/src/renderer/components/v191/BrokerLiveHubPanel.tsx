import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  Calculator,
  Layers,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  XCircle
} from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import {
  BROKER_LIVE_ORDER_SIDES,
  BROKER_LIVE_ORDER_TIFS,
  BROKER_LIVE_ORDER_TYPES,
  BROKER_PRICE_HISTORY_INTERVALS,
  type BrokerBreakdownSlice,
  type BrokerLiveLedgerDiffStatus,
  type BrokerLiveOrderSide,
  type BrokerLiveOrderStatus,
  type BrokerLiveOrderTif,
  type BrokerLiveOrderType,
  type BrokerLivePosition,
  type BrokerLiveProviderId,
  type BrokerLiveWorkingOrder,
  type BrokerOptionsDteBucketId,
  type BrokerOrderIntentInput,
  type BrokerPriceHistoryInterval,
  type BrokerPriceHistoryResponse,
  type CrossBrokerOverlapItem,
  type CurrencyCode,
  type IbkrGatewayAuthState
} from '@shared/types/domain'
import { currencyMinorFactor } from '@shared/engine/money'
import { parseOrderDecimal } from '@shared/engine/brokerOrderInput'
import { getAssetClassLabels } from '@shared/engine/riskExposure'
import { formatDate, formatNumber, formatPercent } from '@shared/i18n/runtime'
import { formatMoney, useLedgerText, useSystemText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { EmptyState } from '../common/EmptyState'
import {
  DEFAULT_MASKED_PLACEHOLDER,
  MaskedValue,
  maskAmountText
} from '../common/MaskedValue'
import { BrokerReadableScopesPanel } from './BrokerReadableScopesPanel'
import { PendingOrderCheckBanner } from './PendingOrderCheckBanner'

const DONUT_SERIES_VARS = [
  'var(--chart-series-1)',
  'var(--chart-series-2)',
  'var(--chart-series-3)',
  'var(--chart-series-4)'
] as const

interface DonutBucket {
  key: string
  label: string
  valueBaseMinor: number
  ratio: number
  color: string
}

function buildSemiCircleArcPath(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number
): string {
  const x0 = cx + r * Math.cos(startAngle)
  const y0 = cy + r * Math.sin(startAngle)
  const x1 = cx + r * Math.cos(endAngle)
  const y1 = cy + r * Math.sin(endAngle)
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`
}

function toDonutBuckets(
  slices: readonly BrokerBreakdownSlice[],
  otherLabel: string,
  formatLabel?: (slice: BrokerBreakdownSlice) => string
): DonutBucket[] {
  const positive = slices
    .filter((s) => s.valueBaseMinor > 0)
    .map((s) => ({
      key: s.key,
      label: formatLabel ? formatLabel(s) : s.label,
      valueBaseMinor: s.valueBaseMinor
    }))
    .sort((a, b) => b.valueBaseMinor - a.valueBaseMinor)

  const total = positive.reduce((acc, item) => acc + item.valueBaseMinor, 0)
  if (total <= 0) return []

  const top = positive.slice(0, 3)
  const rest = positive.slice(3)
  const merged = [...top]
  if (rest.length === 1) {
    merged.push(rest[0])
  } else if (rest.length > 1) {
    merged.push({
      key: '__other__',
      label: otherLabel,
      valueBaseMinor: rest.reduce((acc, item) => acc + item.valueBaseMinor, 0)
    })
  }

  return merged.map((item, idx) => ({
    ...item,
    ratio: item.valueBaseMinor / total,
    color: DONUT_SERIES_VARS[idx % DONUT_SERIES_VARS.length]
  }))
}

function BreakdownArcCard({
  title,
  testId,
  buckets,
  baseCurrency,
  emptyText,
  locale,
  headerAction
}: {
  title: string
  testId: string
  buckets: DonutBucket[]
  baseCurrency: CurrencyCode
  emptyText: string
  locale: 'zh-CN' | 'en'
  headerAction?: React.ReactNode
}) {
  const cx = 110
  const cy = 104
  const radius = 80
  const strokeWidth = 17
  const gapRad = buckets.length > 1 ? 0.03 : 0

  const segments = useMemo(() => {
    if (buckets.length === 0) return []
    if (buckets.length === 1) {
      return [
        {
          bucket: buckets[0],
          path: `M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`
        }
      ]
    }
    let cursor = 0
    return buckets.map((bucket, idx) => {
      const startFrac = cursor
      const endFrac = idx === buckets.length - 1 ? 1 : Math.min(1, cursor + bucket.ratio)
      cursor = endFrac
      const rawStart = Math.PI + startFrac * Math.PI + (idx > 0 ? gapRad / 2 : 0)
      const rawEnd = Math.PI + endFrac * Math.PI - (idx < buckets.length - 1 ? gapRad / 2 : 0)
      const safeEnd = Math.min(2 * Math.PI, Math.max(rawStart + 0.012, rawEnd))
      return {
        bucket,
        path: buildSemiCircleArcPath(cx, cy, radius, rawStart, safeEnd)
      }
    })
  }, [buckets, gapRad])

  const lead = buckets[0] ?? null

  return (
    <section
      data-testid={testId}
      className="fv-panel flex flex-col justify-between gap-3 px-4 py-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          className="m-0 text-[13px] font-semibold tracking-[-0.01em]"
          style={{ color: 'var(--ink-primary)' }}
        >
          {title}
        </h3>
        {headerAction ? (
          headerAction
        ) : lead ? (
          <span
            className="text-[11px] font-medium tabular-nums"
            style={{ color: 'var(--ink-muted)' }}
          >
            {formatPercent(locale, lead.ratio, 1)}
          </span>
        ) : null}
      </div>

      {buckets.length === 0 ? (
        <div
          className="flex h-[132px] items-center justify-center rounded-[6px] text-[12px]"
          style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-muted)' }}
        >
          {emptyText}
        </div>
      ) : (
        <>
          <div className="relative mx-auto flex w-full max-w-[228px] flex-col items-center">
            <svg
              viewBox="0 0 220 116"
              className="h-[112px] w-full overflow-visible"
              role="img"
              aria-label={title}
            >
              <path
                d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
                fill="none"
                stroke="var(--bg-subtle)"
                strokeWidth={strokeWidth}
                strokeLinecap="butt"
              />
              {segments.map(({ bucket, path }) => (
                <path
                  key={bucket.key}
                  d={path}
                  fill="none"
                  stroke={bucket.color}
                  strokeWidth={strokeWidth}
                  strokeLinecap="butt"
                />
              ))}
            </svg>
            {lead ? (
              <div className="pointer-events-none -mt-11 flex flex-col items-center text-center">
                <span
                  className="text-[20px] font-semibold leading-none tracking-[-0.02em] tabular-nums"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {formatPercent(locale, lead.ratio, 1)}
                </span>
                <span
                  className="mt-1 max-w-[136px] truncate text-[11px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {lead.label}
                </span>
              </div>
            ) : null}
          </div>

          <div
            className="mt-1 flex flex-col gap-1.5 border-t pt-3"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            {buckets.map((bucket) => (
              <div
                key={bucket.key}
                className="flex items-center justify-between gap-2 text-[12px] tabular-nums"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="inline-block h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: bucket.color }}
                  />
                  <span className="truncate" style={{ color: 'var(--ink-secondary)' }}>
                    {bucket.label}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <MaskedValue
                    value={formatMoney(bucket.valueBaseMinor, baseCurrency)}
                    className="text-[11px] text-[var(--ink-muted)]"
                  />
                  <span
                    className="min-w-[42px] text-right font-medium"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {formatPercent(locale, bucket.ratio, 1)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

function gatewayStateTone(state: IbkrGatewayAuthState | undefined): BadgeTone {
  switch (state) {
    case 'authenticated':
      return 'ok'
    case 'unauthenticated':
      return 'warn'
    case 'error':
      return 'danger'
    case 'disconnected':
    default:
      return 'neutral'
  }
}

function overlapRiskTone(risk: CrossBrokerOverlapItem['concentrationRisk']): BadgeTone {
  switch (risk) {
    case 'high':
      return 'danger'
    case 'elevated':
      return 'warn'
    case 'normal':
      return 'ok'
  }
}

function diffStatusTone(status: BrokerLiveLedgerDiffStatus): BadgeTone {
  switch (status) {
    case 'matched':
      return 'ok'
    case 'qty_diff':
      return 'warn'
    case 'missing_in_local':
      return 'danger'
    case 'missing_in_broker':
      return 'accent'
  }
}

function dteRiskTone(risk: 'low' | 'medium' | 'high'): BadgeTone {
  switch (risk) {
    case 'high':
      return 'danger'
    case 'medium':
      return 'warn'
    case 'low':
      return 'ok'
  }
}

function orderStatusTone(status: BrokerLiveOrderStatus): BadgeTone {
  switch (status) {
    case 'WORKING':
    case 'PARTIALLY_FILLED':
      return 'accent'
    case 'FILLED':
      return 'ok'
    case 'PENDING_SUBMIT':
    case 'PENDING_CANCEL':
    case 'PENDING_REPLACE':
    case 'PRESUBMITTED':
      return 'warn'
    case 'REPLACED':
    case 'CANCELLED':
      return 'neutral'
    case 'REJECTED':
      return 'danger'
    case 'UNKNOWN':
      return 'warn'
  }
}

function pnlColor(minor: number, privacyBlur: boolean): string {
  if (privacyBlur || minor === 0) return 'var(--ink-primary)'
  return minor > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

export function BrokerLiveHubPanel() {
  const { t } = useTranslation('holdings')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const activeProfile = useAppStore((s) => s.activeProfile)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const assets = useAppStore((s) => s.assets)
  const positions = useAppStore((s) => s.positions)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const classLabels = useMemo(() => getAssetClassLabels(locale), [locale])

  const brokerLiveConfig = useAppStore((s) => s.brokerLiveConfig)
  const brokerLiveSnapshot = useAppStore((s) => s.brokerLiveSnapshot)
  const brokerLiveQuotes = useAppStore((s) => s.brokerLiveQuotes)
  const brokerOptionChain = useAppStore((s) => s.brokerOptionChain)
  const loadingBrokerLiveQuotes = useAppStore((s) => s.loadingBrokerLiveQuotes)
  const loadingBrokerOptionChain = useAppStore((s) => s.loadingBrokerOptionChain)
  const brokerOrderWhatIfPreview = useAppStore((s) => s.brokerOrderWhatIfPreview)
  const loadingBrokerLiveSnapshot = useAppStore((s) => s.loadingBrokerLiveSnapshot)
  const previewingBrokerOrder = useAppStore((s) => s.previewingBrokerOrder)
  const submittingBrokerTradeApproval = useAppStore((s) => s.submittingBrokerTradeApproval)
  const brokerLiveError = useAppStore((s) => s.brokerLiveError)
  const awaitingReconciliation = (brokerLiveConfig?.pendingOrderChecks?.length ?? 0) > 0

  const getBrokerLiveConfig = useAppStore((s) => s.getBrokerLiveConfig)
  const getBrokerLiveSnapshot = useAppStore((s) => s.getBrokerLiveSnapshot)
  const getBrokerLiveQuotes = useAppStore((s) => s.getBrokerLiveQuotes)
  const getBrokerOptionChain = useAppStore((s) => s.getBrokerOptionChain)
  const previewBrokerOrderWhatIf = useAppStore((s) => s.previewBrokerOrderWhatIf)
  const requestLiveTradeApproval = useAppStore((s) => s.requestLiveTradeApproval)
  const clearBrokerOrderWhatIfPreview = useAppStore((s) => s.clearBrokerOrderWhatIfPreview)
  const openBrokerSyncSection = useAppStore((s) => s.openBrokerSyncSection)
  const openAssetReviewDrawer = useAppStore((s) => s.openAssetReviewDrawer)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const createCopilotThread = useAppStore((s) => s.createCopilotThread)
  const appendCopilotMessage = useAppStore((s) => s.appendCopilotMessage)
  const setAiDrawerOpen = useAppStore((s) => s.setAiDrawerOpen)
  const pushToast = useAppStore((s) => s.pushToast)

  const [providerFilter, setProviderFilter] = useState<'all' | BrokerLiveProviderId>('all')
  const [holdingsSearch, setHoldingsSearch] = useState('')
  const [allocationCardMode, setAllocationCardMode] = useState<'assetClass' | 'sector'>('assetClass')
  const [diagnosingAi, setDiagnosingAi] = useState(false)
  const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(null)

  // Compact Order Ticket state (strictly empty defaults — never prefill real tradable symbol/qty/price)
  const [ticketProvider, setTicketProvider] = useState<BrokerLiveProviderId>('ibkr')
  const [ticketAccountId, setTicketAccountId] = useState<string>('')
  const [ticketSide, setTicketSide] = useState<BrokerLiveOrderSide>('BUY')
  const [ticketSymbol, setTicketSymbol] = useState<string>('')
  const [ticketQuantityStr, setTicketQuantityStr] = useState<string>('')
  const [ticketOrderType, setTicketOrderType] = useState<BrokerLiveOrderType>('LMT')
  const [ticketLimitPriceStr, setTicketLimitPriceStr] = useState<string>('')
  const [ticketStopPriceStr, setTicketStopPriceStr] = useState<string>('')
  const [ticketTif, setTicketTif] = useState<BrokerLiveOrderTif>('DAY')
  const [togglingReadOnlyLock, setTogglingReadOnlyLock] = useState(false)
  const [unlockConfirmOpen, setUnlockConfirmOpen] = useState(false)
  const [ticketUnlockConfirmOpen, setTicketUnlockConfirmOpen] = useState(false)
  const [marketDataProvider, setMarketDataProvider] = useState<BrokerLiveProviderId>('schwab')
  const [marketDataSymbol, setMarketDataSymbol] = useState<string>('NVDA')
  const [klineInterval, setKlineInterval] = useState<BrokerPriceHistoryInterval>('1d')
  const [priceHistory, setPriceHistory] = useState<BrokerPriceHistoryResponse | null>(null)
  const [loadingPriceHistory, setLoadingPriceHistory] = useState(false)
  const orderTicketRef = useRef<HTMLFormElement | null>(null)

  const isLiveTradingBetaEnabled = brokerLiveConfig?.liveTradingBetaEnabled === true
  const isOrderReadOnlyLocked = !isLiveTradingBetaEnabled || brokerLiveConfig?.readOnlyLock !== false
  const activeBrokerQuote =
    brokerLiveQuotes[`${marketDataProvider}:${marketDataSymbol.trim().toUpperCase()}`] ?? null

  const handleToggleReadOnlyLock = async (nextLocked: boolean) => {
    const marketBridge = window.gildstepMarket
    const folioBridge = window.folioApi as
      | (Window['folioApi'] & {
          setBrokerLiveReadOnlyLock?: (input: { readOnlyLock: boolean }) => Promise<{ ok: boolean }>
        })
      | undefined
    const invoker =
      typeof marketBridge?.setBrokerReadOnlyLock === 'function'
        ? marketBridge.setBrokerReadOnlyLock
        : typeof folioBridge?.setBrokerLiveReadOnlyLock === 'function'
          ? folioBridge.setBrokerLiveReadOnlyLock
          : null
    if (!invoker) return
    setTogglingReadOnlyLock(true)
    try {
      const res = (await invoker({ readOnlyLock: nextLocked })) as {
        ok: boolean
        message?: string
      } | null
      if (res && res.ok) {
        setUnlockConfirmOpen(false)
        setTicketUnlockConfirmOpen(false)
        await getBrokerLiveConfig()
        pushToast({
          tone: nextLocked ? 'ok' : 'warn',
          title: nextLocked
            ? t('v1:brokerData.readOnlyLockedToast', {
                defaultValue: 'Read-only mode is on'
              })
            : t('v1:brokerData.readOnlyUnlockedToast', {
                defaultValue: 'Broker order lock unlocked (2-step confirmation remains active)'
              })
        })
      } else {
        setUnlockConfirmOpen(false)
        setTicketUnlockConfirmOpen(false)
        await getBrokerLiveConfig()
        pushToast({
          tone: 'danger',
          title: res?.message || t('settings:saveFailed', { defaultValue: 'Could not update broker lock' })
        })
      }
    } finally {
      setTogglingReadOnlyLock(false)
    }
  }

  const handleLoadBrokerMarketData = async (nextInterval?: BrokerPriceHistoryInterval) => {
    const cleanSym = marketDataSymbol.trim().toUpperCase()
    if (!cleanSym) return
    const targetInterval = nextInterval ?? klineInterval
    if (nextInterval) setKlineInterval(nextInterval)
    void getBrokerLiveQuotes({ provider: marketDataProvider, symbols: [cleanSym] })
    const bridge = window.gildstepMarket
    if (bridge && typeof bridge.getBrokerPriceHistory === 'function') {
      setLoadingPriceHistory(true)
      try {
        const res = await bridge.getBrokerPriceHistory({
          provider: marketDataProvider,
          symbol: cleanSym,
          interval: targetInterval,
          includeExtendedHours: true
        })
        if (res && res.ok) {
          setPriceHistory(res.data)
        }
      } finally {
        setLoadingPriceHistory(false)
      }
    }
  }

  const handleLoadOptionChain = async () => {
    const cleanSym = marketDataSymbol.trim().toUpperCase()
    if (!cleanSym) return
    await getBrokerOptionChain({
      provider: marketDataProvider,
      symbol: cleanSym,
      contractType: 'ALL',
      strikeCount: 6
    })
  }

  useEffect(() => {
    clearBrokerOrderWhatIfPreview()
    void getBrokerLiveConfig()
    void getBrokerLiveSnapshot({ includeLocalLedgerDiff: true })
  }, [activeProfile, getBrokerLiveConfig, getBrokerLiveSnapshot, clearBrokerOrderWhatIfPreview])

  const snapshot = brokerLiveSnapshot
  const analytics = snapshot?.analytics ?? null
  const baseCurrency: CurrencyCode = analytics?.baseCurrency ?? snapshot?.baseCurrency ?? 'USD'
  const minorFactor = currencyMinorFactor(baseCurrency)
  const isDemoMode = activeProfile === 'demo' || snapshot?.mode === 'demo' || brokerLiveConfig?.mode === 'demo'

  const allAccountsForTicketProvider = useMemo(() => {
    return (snapshot?.accounts ?? []).filter((acct) => acct.provider === ticketProvider)
  }, [snapshot?.accounts, ticketProvider])

  const accountsForTicketProvider = useMemo(() => {
    return allAccountsForTicketProvider.filter((acct) => acct.tradable !== false)
  }, [allAccountsForTicketProvider])

  const nonTradableAccountsForTicketProvider = useMemo(() => {
    return allAccountsForTicketProvider.filter((acct) => acct.tradable === false)
  }, [allAccountsForTicketProvider])

  const effectiveTicketAccountId = useMemo(() => {
    if (
      ticketAccountId &&
      accountsForTicketProvider.some((acct) => acct.accountId === ticketAccountId)
    ) {
      return ticketAccountId
    }
    return isDemoMode ? accountsForTicketProvider[0]?.accountId ?? '' : ''
  }, [accountsForTicketProvider, ticketAccountId, isDemoMode])

  const providerLabel = (provider: BrokerLiveProviderId): string => {
    switch (provider) {
      case 'ibkr':
        return t('brokerLive.brokerIbkr', { defaultValue: 'Interactive Brokers' })
      case 'schwab':
        return t('brokerLive.brokerSchwab', { defaultValue: 'Charles Schwab' })
    }
  }

  const providerShortLabel = (provider: BrokerLiveProviderId): string => {
    switch (provider) {
      case 'ibkr':
        return t('brokerLive.brokerIbkrShort', { defaultValue: 'IBKR' })
      case 'schwab':
        return t('brokerLive.brokerSchwabShort', { defaultValue: 'Schwab' })
    }
  }

  const gatewayStateLabel = (state: IbkrGatewayAuthState | undefined): string => {
    switch (state) {
      case 'authenticated':
        return t('brokerLive.statusAuthenticated', { defaultValue: 'Authenticated' })
      case 'unauthenticated':
        return t('brokerLive.statusUnauthenticated', { defaultValue: 'Login Required' })
      case 'error':
        return t('brokerLive.statusError', { defaultValue: 'Error' })
      case 'disconnected':
      default:
        return t('brokerLive.statusDisconnected', { defaultValue: 'Offline' })
    }
  }

  const diffStatusLabel = (status: BrokerLiveLedgerDiffStatus): string => {
    switch (status) {
      case 'matched':
        return t('brokerLive.diffMatched', { defaultValue: 'Matched' })
      case 'qty_diff':
        return t('brokerLive.diffQtyDiff', { defaultValue: 'Qty Diff' })
      case 'missing_in_local':
        return t('brokerLive.diffMissingLocal', { defaultValue: 'Missing in Local' })
      case 'missing_in_broker':
        return t('brokerLive.diffMissingBroker', { defaultValue: 'Missing in Broker' })
    }
  }

  const dteBucketLabel = (bucket: BrokerOptionsDteBucketId): string => {
    switch (bucket) {
      case '0_7d':
        return t('brokerLive.dteBucket0_7', { defaultValue: '0-7d' })
      case '8_30d':
        return t('brokerLive.dteBucket8_30', { defaultValue: '8-30d' })
      case '31_90d':
        return t('brokerLive.dteBucket31_90', { defaultValue: '31-90d' })
      case 'gt_90d':
        return t('brokerLive.dteBucketGt90', { defaultValue: '>90d' })
    }
  }

  const overlapRiskLabel = (risk: CrossBrokerOverlapItem['concentrationRisk']): string => {
    switch (risk) {
      case 'high':
        return t('brokerLive.riskHigh', { defaultValue: 'High' })
      case 'elevated':
        return t('brokerLive.riskElevated', { defaultValue: 'Elevated' })
      case 'normal':
        return t('brokerLive.riskNormal', { defaultValue: 'Normal' })
    }
  }

  const orderStatusLabel = (status: BrokerLiveOrderStatus): string => {
    switch (status) {
      case 'WORKING':
        return t('brokerLive.orderStatusWorking', { defaultValue: 'Working' })
      case 'PENDING_SUBMIT':
        return t('brokerLive.orderStatusPending', { defaultValue: 'Pending' })
      case 'PENDING_CANCEL':
        return t('brokerLive.orderStatusCancelling')
      case 'PENDING_REPLACE':
        return t('brokerLive.orderStatusReplacing')
      case 'REPLACED':
        return t('brokerLive.orderStatusReplaced')
      case 'PRESUBMITTED':
        return t('brokerLive.orderStatusPresubmitted', { defaultValue: 'Presubmitted' })
      case 'PARTIALLY_FILLED':
        return t('brokerLive.orderStatusPartial', { defaultValue: 'Partial Fill' })
      case 'FILLED':
        return t('brokerLive.orderStatusFilled', { defaultValue: 'Filled' })
      case 'CANCELLED':
        return t('brokerLive.orderStatusCancelled', { defaultValue: 'Cancelled' })
      case 'REJECTED':
        return t('brokerLive.orderStatusRejected', { defaultValue: 'Rejected' })
      case 'UNKNOWN':
        return t('v1:r73.broker.orderStatusUnknown')
    }
  }

  const whatIfSourceLabel = (source: string): string => {
    switch (source) {
      case 'ibkr_whatif':
        return t('brokerLive.whatIfSourceIbkr', { defaultValue: 'IBKR Official What-If' })
      case 'schwab_preview':
        return t('brokerLive.whatIfSourceSchwab', { defaultValue: 'Schwab Preview Order' })
      case 'demo_simulated':
        return t('brokerLive.whatIfSourceDemo', { defaultValue: 'Demo Simulation' })
      default:
        return t('brokerLive.whatIfSourceEstimate', { defaultValue: 'Local Estimate' })
    }
  }

  const formatErrorMessage = (
    res: { ok: false; error: Parameters<typeof ipcErrorText>[0]; message: string }
  ): string => {
    if (privacyBlur) return ipcErrorText(res.error, locale)
    return res.message ? systemText(res.message) : ipcErrorText(res.error, locale)
  }

  const handleRefreshLive = async () => {
    const [, snapRes] = await Promise.all([
      getBrokerLiveConfig(),
      getBrokerLiveSnapshot({ forceRefresh: true, includeLocalLedgerDiff: true })
    ])
    if (snapRes && !snapRes.ok && snapRes.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('brokerLive.refreshFailed', { defaultValue: 'Could not refresh live broker data' }),
        description: formatErrorMessage(snapRes)
      })
    } else if (snapRes?.ok) {
      pushToast({
        tone: 'ok',
        title: t('brokerLive.refreshedToast', {
          count: snapRes.data.positions.length,
          defaultValue: 'Synced {{count}} live broker position(s)'
        })
      })
    }
  }

  const handleOpenSymbolDrawer = (symbol: string, market?: BrokerLivePosition['market'], currency?: CurrencyCode) => {
    const clean = symbol.trim().toUpperCase()
    if (!clean) return
    const bare = clean.replace(/\.(SH|SZ|HK|US|T|KS)$/i, '')
    const matchedAsset =
      assets.find((a) => a.symbol.toUpperCase() === clean || a.symbol.toUpperCase() === bare) ??
      positions.find((p) => p.asset.symbol.toUpperCase() === clean || p.asset.symbol.toUpperCase() === bare)?.asset ??
      null

    if (matchedAsset) {
      void openAssetReviewDrawer(matchedAsset.id)
      return
    }
    void openInstrumentDossier({
      symbol: clean,
      market: market ?? 'US',
      currency: currency ?? 'USD'
    })
  }

  const handlePrefillTicketFromPosition = (pos: BrokerLivePosition) => {
    setTicketProvider(pos.provider)
    setTicketAccountId(pos.accountId)
    setTicketSymbol(pos.symbol)
    setTicketSide('BUY')
    setTicketOrderType('LMT')
    setTicketLimitPriceStr(pos.marketPrice > 0 ? pos.marketPrice.toFixed(2) : '')
    clearBrokerOrderWhatIfPreview()
    orderTicketRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  const handleAiDiagnose = async () => {
    if (diagnosingAi) return
    setDiagnosingAi(true)
    try {
      const threadTitle = t('brokerLive.aiDiagnoseThreadTitle', {
        defaultValue: 'Dual-Broker Live Checkup'
      })
      const created = await createCopilotThread({
        title: threadTitle,
        contextScope: 'holdings:broker_live'
      })

      if (created && created.ok && analytics && snapshot) {
        const topOverlapText =
          snapshot.overlap.length > 0
            ? snapshot.overlap
                .slice(0, 4)
                .map((o) => `${o.symbol} (${o.combinedWeightPct.toFixed(1)}%)`)
                .join(', ')
            : t('brokerLive.aiNoOverlap', { defaultValue: 'None' })

        const urgentDteContracts = snapshot.optionsDte.find((b) => b.bucket === '0_7d')?.contractCount ?? 0
        const diffActionCount =
          analytics.ledgerDiffSummary.qtyDiffCount +
          analytics.ledgerDiffSummary.missingInLocalCount +
          analytics.ledgerDiffSummary.missingInBrokerCount

        const summaryLines = [
          `### ${t('brokerLive.aiSummaryHeading', { defaultValue: 'Dual-Broker Live Portfolio Diagnostic' })}`,
          `- **${t('brokerLive.aiModeLine', { defaultValue: 'Profile Mode' })}**: ${isDemoMode ? t('brokerLive.demoBadge', { defaultValue: 'Demo Preview' }) : t('brokerLive.liveModeBadge', { defaultValue: 'Live' })}`,
          `- **${t('brokerLive.aiCoverageLine', { defaultValue: 'Positions / Options / Working Orders' })}**: ${analytics.totalPositionCount} / ${analytics.totalOptionPositionCount} / ${snapshot.workingOrders.length}`,
          `- **${t('brokerLive.aiMarginLine', { defaultValue: 'Combined Margin Utilization' })}**: ${analytics.combinedMarginUtilizationPct.toFixed(1)}%`,
          `- **${t('brokerLive.aiOverlapLine', { defaultValue: 'Cross-Broker Overlap' })}**: ${analytics.crossBrokerOverlapCount} (${topOverlapText})`,
          `- **${t('brokerLive.aiOptionsDteLine', { defaultValue: 'Options Expiring <= 7d' })}**: ${urgentDteContracts}`,
          `- **${t('brokerLive.aiLedgerDiffLine', { defaultValue: 'Local Ledger Diffs Requiring Attention' })}**: ${diffActionCount}`
        ]

        if (!privacyBlur) {
          summaryLines.splice(
            2,
            0,
            `- **${t('brokerLive.kpiNetLiq', { defaultValue: 'Combined Net Liquidation' })}**: ${formatMoney(analytics.combinedNetLiquidationBaseMinor, baseCurrency)}`,
            `- **${t('brokerLive.kpiCash', { defaultValue: 'Combined Cash' })}**: ${formatMoney(analytics.combinedCashBaseMinor, baseCurrency)}`,
            `- **${t('brokerLive.kpiBuyingPower', { defaultValue: 'Combined Buying Power' })}**: ${formatMoney(analytics.combinedBuyingPowerBaseMinor, baseCurrency)}`
          )
        }

        const citedSymbols = Array.from(
          new Set([
            ...snapshot.overlap.map((o) => o.symbol),
            ...analytics.topPnlContributors.slice(0, 4).map((p) => p.symbol)
          ])
        ).slice(0, 8)

        await appendCopilotMessage({
          threadId: created.data.id,
          role: 'assistant',
          content: summaryLines.join('\n'),
          provider: 'dual_broker_hub',
          modelLabel: isDemoMode ? 'demo' : 'live',
          citedSymbols
        })
      }

      setAiDrawerOpen(true)
    } finally {
      setDiagnosingAi(false)
    }
  }

  const buildOrderIntent = (): BrokerOrderIntentInput | null => {
    if (privacyBlur || !effectiveTicketAccountId) return null
    const cleanSymbol = ticketSymbol.trim().toUpperCase()
    const parsedQty = parseOrderDecimal(ticketQuantityStr, 'quantity')
    if (!cleanSymbol || parsedQty === null) {
      pushToast({
        tone: 'warn',
        title: t('brokerLive.ticketInvalidInput', {
          defaultValue: 'Enter a valid symbol and positive quantity.'
        })
      })
      return null
    }

    let limitPrice: number | null = null
    if (ticketOrderType === 'LMT' || ticketOrderType === 'STP_LMT') {
      const parsedLimit = parseOrderDecimal(ticketLimitPriceStr, 'price')
      if (parsedLimit === null) {
        pushToast({
          tone: 'warn',
          title: t('brokerLive.ticketInvalidLimit', {
            defaultValue: 'Enter a valid positive limit price for limit orders.'
          })
        })
        return null
      }
      limitPrice = parsedLimit
    }

    let stopPrice: number | null = null
    if (ticketOrderType === 'STP' || ticketOrderType === 'STP_LMT') {
      const parsedStop = parseOrderDecimal(ticketStopPriceStr, 'price')
      if (parsedStop === null) {
        pushToast({
          tone: 'warn',
          title: t('brokerLive.ticketInvalidStop', {
            defaultValue: 'Enter a valid positive stop price for stop orders.'
          })
        })
        return null
      }
      stopPrice = parsedStop
    }

    return {
      provider: ticketProvider,
      accountId: effectiveTicketAccountId,
      action: ticketSide,
      symbol: cleanSymbol,
      side: ticketSide,
      quantity: parsedQty,
      orderType: ticketOrderType,
      limitPrice,
      stopPrice,
      tif: ticketTif,
      currency: 'USD'
    }
  }

  const handleRunWhatIf = async () => {
    const intent = buildOrderIntent()
    if (!intent) return
    const res = await previewBrokerOrderWhatIf(intent)
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('brokerLive.whatIfFailed', { defaultValue: 'What-If preview failed' }),
        description: formatErrorMessage(res)
      })
    }
  }

  const handleSubmitOrderForApproval = async (e: FormEvent) => {
    e.preventDefault()
    if (isOrderReadOnlyLocked || submittingBrokerTradeApproval) return
    const intent = buildOrderIntent()
    if (!intent) return
    const res = await requestLiveTradeApproval(intent, 'ui')
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('brokerLive.approvalRequestFailed', {
          defaultValue: 'Could not open order review'
        }),
        description: formatErrorMessage(res)
      })
    }
  }

  const handleRequestCancelOrder = async (order: BrokerLiveWorkingOrder) => {
    if (cancellingOrderId || isOrderReadOnlyLocked || privacyBlur) return
    if (
      order.side === 'UNKNOWN' ||
      order.status === 'UNKNOWN' ||
      order.supportedForSingleLegEquity === false
    ) {
      return
    }
    setCancellingOrderId(order.orderId)
    try {
      const res = await requestLiveTradeApproval(
        {
          provider: order.provider,
          accountId: order.accountId,
          action: 'CANCEL',
          orderId: order.orderId,
          symbol: order.symbol,
          conid: order.conid ?? null,
          side: order.side,
          currency: order.currency
        },
        'ui'
      )
      if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('brokerLive.approvalRequestFailed', {
            defaultValue: 'Could not open order review'
          }),
          description: formatErrorMessage(res)
        })
      }
    } finally {
      setCancellingOrderId(null)
    }
  }

  // Chart datasets
  const comparisonChartData = useMemo(() => {
    if (!analytics) return []
    return analytics.byBroker.map((b) => ({
      provider: b.provider,
      label: providerShortLabel(b.provider),
      fullLabel: providerLabel(b.provider),
      netLiquidationMajor: b.netLiquidationBaseMinor / minorFactor,
      cashMajor: b.cashBalanceBaseMinor / minorFactor,
      buyingPowerMajor: b.buyingPowerBaseMinor / minorFactor,
      netLiquidationMinor: b.netLiquidationBaseMinor,
      cashMinor: b.cashBalanceBaseMinor,
      buyingPowerMinor: b.buyingPowerBaseMinor,
      marginUtilizationPct: b.marginUtilizationPct,
      sharePct: b.sharePct
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analytics, minorFactor, locale])

  const brokerDonutBuckets = useMemo(() => {
    if (!analytics) return []
    const slices: BrokerBreakdownSlice[] = analytics.byBroker.map((b) => ({
      key: b.provider,
      label: providerLabel(b.provider),
      valueBaseMinor: b.netLiquidationBaseMinor,
      weightPct: b.sharePct,
      count: b.positionCount
    }))
    return toDonutBuckets(slices, t('insights.otherBucket'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analytics, locale])

  const currencyDonutBuckets = useMemo(() => {
    if (!analytics) return []
    return toDonutBuckets(analytics.byCurrency, t('insights.otherBucket'))
  }, [analytics, t])

  const allocationDonutBuckets = useMemo(() => {
    if (!analytics) return []
    if (allocationCardMode === 'assetClass') {
      return toDonutBuckets(analytics.byAssetClass, t('insights.otherBucket'), (slice) => {
        const mapped = classLabels[slice.key as keyof typeof classLabels]
        return mapped ?? slice.label
      })
    }
    return toDonutBuckets(analytics.bySector, t('insights.otherBucket'))
  }, [allocationCardMode, analytics, classLabels, t])

  const pnlContributorsChartData = useMemo(() => {
    if (!analytics) return []
    return analytics.topPnlContributors.slice(0, 8).map((item) => ({
      symbol: item.symbol,
      name: item.name,
      pnlMajor: item.unrealizedPnlBaseMinor / minorFactor,
      pnlMinor: item.unrealizedPnlBaseMinor,
      pnlPct: item.unrealizedPnlPct,
      marketValueMinor: item.marketValueBaseMinor,
      weightPct: item.weightPct
    }))
  }, [analytics, minorFactor])

  const filteredLivePositions = useMemo(() => {
    const q = holdingsSearch.trim().toLowerCase()
    return (snapshot?.positions ?? []).filter((pos) => {
      if (providerFilter !== 'all' && pos.provider !== providerFilter) return false
      if (q) {
        const hay = `${pos.symbol} ${pos.name} ${pos.sector} ${pos.accountId}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [holdingsSearch, providerFilter, snapshot?.positions])

  const ibkrFlexReady = Boolean(brokerLiveConfig?.ibkrFlexConfigured)
  const ibkrGatewayState = brokerLiveConfig?.ibkrGateway.lastAuthState ?? 'disconnected'
  const schwabReady = Boolean(brokerLiveConfig?.schwabConfigured)

  return (
    <div data-testid="broker-live-hub-panel" className="flex flex-col gap-4">
      <PendingOrderCheckBanner inBrokerHub onRefreshOrders={() => void handleRefreshLive()} />

      {/* 1. Header & Dual-Broker Connection Strip */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Activity size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h2
                className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('brokerLive.title', { defaultValue: 'Dual-Broker Live Hub' })}
              </h2>
              {isDemoMode ? (
                <span data-testid="broker-live-demo-badge">
                  <Badge tone="accent">
                    {t('brokerLive.demoBadge', { defaultValue: 'Demo Preview' })}
                  </Badge>
                </span>
              ) : null}
              <Badge tone="ok">
                <ShieldCheck size={11} strokeWidth={1.9} />
                <span>
                  {t('brokerLive.planABadge', { defaultValue: 'Review each order' })}
                </span>
              </Badge>
            </div>

            <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('brokerLive.subtitle', {
                defaultValue:
                  'See positions, overlapping investments and expiring options across IBKR and Schwab.'
              })}
            </p>

            {/* Dual-Broker Connection Status Pills */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span data-testid="broker-live-pill-ibkr-flex">
                <Badge tone={ibkrFlexReady || isDemoMode ? 'ok' : 'neutral'}>
                  {t('brokerLive.pillIbkrFlex', { defaultValue: 'IBKR Flex' })}:{' '}
                  {ibkrFlexReady || isDemoMode
                    ? t('brokerLive.statusReady', { defaultValue: 'Ready' })
                    : t('brokerLive.statusNotConfigured', { defaultValue: 'Not Configured' })}
                </Badge>
              </span>

              <span data-testid="broker-live-pill-ibkr-portal">
                <Badge tone={isDemoMode ? 'ok' : gatewayStateTone(ibkrGatewayState)}>
                  {t('brokerLive.pillIbkrPortal', {
                    defaultValue: 'IBKR Client Portal (127.0.0.1)'
                  })}
                  :{' '}
                  {isDemoMode
                    ? t('brokerLive.statusDemoSimulated', { defaultValue: 'Demo' })
                    : gatewayStateLabel(ibkrGatewayState)}
                </Badge>
              </span>

              <span data-testid="broker-live-pill-schwab">
                <Badge tone={schwabReady || isDemoMode ? 'ok' : 'neutral'}>
                  {t('brokerLive.pillSchwabApi', { defaultValue: 'Charles Schwab API' })}:{' '}
                  {isDemoMode
                    ? t('brokerLive.statusDemoSimulated', { defaultValue: 'Demo' })
                    : schwabReady
                      ? t('brokerLive.statusReady', { defaultValue: 'Ready' })
                      : t('brokerLive.statusNotConfigured', { defaultValue: 'Not Configured' })}
                </Badge>
              </span>

              {snapshot?.fetchedAt ? (
                <span
                  className="font-mono-num text-[11px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {t('brokerLive.updatedAt', {
                    time: formatDate(locale, snapshot.fetchedAt, {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit'
                    }),
                    defaultValue: 'Updated {{time}}'
                  })}
                </span>
              ) : null}
            </div>
          </div>

          {/* Primary Action Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="broker-live-refresh-btn"
              disabled={loadingBrokerLiveSnapshot}
              onClick={() => void handleRefreshLive()}
              className="fv-btn fv-btn-primary"
            >
              <RefreshCw
                size={13}
                strokeWidth={1.85}
                className={loadingBrokerLiveSnapshot ? 'fv-spin' : ''}
              />
              <span>
                {loadingBrokerLiveSnapshot
                  ? t('brokerLive.refreshingBtn', { defaultValue: 'Syncing Live…' })
                  : t('brokerLive.refreshBtn', { defaultValue: 'Fetch Live Dual-Broker' })}
              </span>
            </button>

            <button
              type="button"
              data-testid="broker-live-ai-diagnose-btn"
              disabled={diagnosingAi || !snapshot}
              onClick={() => void handleAiDiagnose()}
              className="fv-btn"
            >
              <Sparkles size={13} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span>
                {t('brokerLive.aiDiagnoseBtn', { defaultValue: 'One-Click AI Checkup' })}
              </span>
            </button>

            <button
              type="button"
              data-testid="broker-live-setup-btn"
              onClick={() => openBrokerSyncSection('ibkr')}
              className="fv-btn"
            >
              <Settings size={13} strokeWidth={1.8} />
              <span>{t('brokerLive.setupBtn', { defaultValue: 'Broker Setup' })}</span>
            </button>
          </div>
        </div>

        {/* Round 7.3: Prominent Header Read-Only Safety Lock (Order Limit = 0) Quick-Toggle */}
        <div
          data-testid="broker-header-readonly-lock-bar"
          className="flex flex-col gap-2 border-b px-4 py-2.5 text-[12px]"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: isOrderReadOnlyLocked
              ? 'var(--status-ok-soft, var(--bg-subtle))'
              : 'var(--status-warn-soft, var(--bg-subtle))'
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-start gap-2">
              {isOrderReadOnlyLocked ? (
                <ShieldCheck
                  size={15}
                  strokeWidth={1.9}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-ok)' }}
                />
              ) : (
                <ShieldAlert
                  size={15}
                  strokeWidth={1.9}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-warn)' }}
                />
              )}
              <div className="min-w-0">
                <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {isOrderReadOnlyLocked
                    ? t('v1:r73.broker.headerLockTitleLocked')
                    : t('v1:r73.broker.headerLockTitleUnlocked')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  {isOrderReadOnlyLocked
                    ? t('v1:r73.broker.headerLockGuidanceLocked')
                    : t('v1:r73.broker.headerLockGuidanceUnlocked')}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {!isOrderReadOnlyLocked ? (
                <button
                  type="button"
                  data-testid="broker-header-jump-ticket-btn"
                  onClick={() => orderTicketRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Send size={12} strokeWidth={1.85} />
                  <span>{t('v1:r73.broker.headerJumpTicketBtn')}</span>
                </button>
              ) : null}

              {!isLiveTradingBetaEnabled ? (
                <button
                  type="button"
                  data-testid="broker-header-beta-settings-btn"
                  onClick={() => openBrokerSyncSection('ibkr')}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Settings size={12} strokeWidth={1.85} />
                  <span>{t('v1:lab11.brokerBeta.openSettingsBtn')}</span>
                </button>
              ) : isOrderReadOnlyLocked ? (
                <button
                  type="button"
                  data-testid="broker-header-unlock-btn"
                  disabled={togglingReadOnlyLock || awaitingReconciliation}
                  onClick={() => setUnlockConfirmOpen((prev) => !prev)}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  <ShieldAlert size={12} strokeWidth={1.85} />
                  <span>{t('v1:r73.broker.headerUnlockBtn')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="broker-header-relock-btn"
                  disabled={togglingReadOnlyLock}
                  onClick={() => void handleToggleReadOnlyLock(true)}
                  className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                >
                  <ShieldCheck size={12} strokeWidth={1.85} />
                  <span>{t('v1:r73.broker.headerRelockBtn')}</span>
                </button>
              )}
            </div>
          </div>

          {isOrderReadOnlyLocked && awaitingReconciliation ? (
            <div role="alert" className="text-[12px] font-medium" style={{ color: 'var(--status-warn)' }}>
              {t('brokerLive.reconcileBeforeUnlock')}
            </div>
          ) : null}

          {isOrderReadOnlyLocked && unlockConfirmOpen ? (
            <div
              data-testid="broker-header-unlock-confirm-panel"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--status-warn-border, var(--border-strong))',
                color: 'var(--ink-primary)'
              }}
            >
              <span>{t('v1:r73.broker.unlockConfirmText')}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  data-testid="broker-header-cancel-unlock-btn"
                  onClick={() => setUnlockConfirmOpen(false)}
                  className="fv-btn !h-6 !px-2 !text-[11px]"
                >
                  {t('v1:r73.broker.unlockCancelBtn')}
                </button>
                <button
                  type="button"
                  data-testid="broker-header-confirm-unlock-btn"
                  disabled={togglingReadOnlyLock || awaitingReconciliation}
                  onClick={() => void handleToggleReadOnlyLock(false)}
                  className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11px]"
                >
                  {t('v1:r73.broker.unlockConfirmBtn')}
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {brokerLiveError ? (
          <div
            role="alert"
            className="flex items-center gap-2 border-b px-4 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--status-warn)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.85} className="shrink-0" />
            <MaskedValue value={systemText(brokerLiveError)} />
          </div>
        ) : null}

        {/* 2. KPI Strip */}
        {analytics ? (
          <div
            data-testid="broker-live-kpi-strip"
            className="grid grid-cols-1 gap-px sm:grid-cols-2 lg:grid-cols-5"
            style={{ backgroundColor: 'var(--border-hairline)' }}
          >
            <div className="px-4 py-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.kpiNetLiq', { defaultValue: 'Combined Net Liquidation' })}
              </div>
              <div
                className="mt-1 font-mono-num text-[18px] font-semibold tracking-[-0.02em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                <MaskedValue
                  value={formatMoney(analytics.combinedNetLiquidationBaseMinor, baseCurrency)}
                />
              </div>
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.kpiAccountsMeta', {
                  accounts: snapshot?.accounts.length ?? 0,
                  positions: analytics.totalPositionCount,
                  defaultValue: '{{accounts}} accounts · {{positions}} holdings'
                })}
              </div>
            </div>

            <div className="px-4 py-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.kpiCash', { defaultValue: 'Combined Cash' })}
              </div>
              <div
                className="mt-1 font-mono-num text-[18px] font-semibold tracking-[-0.02em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                <MaskedValue value={formatMoney(analytics.combinedCashBaseMinor, baseCurrency)} />
              </div>
              <div className="mt-0.5 font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {analytics.combinedNetLiquidationBaseMinor > 0
                  ? t('brokerLive.kpiCashPct', {
                      pct: formatPercent(
                        locale,
                        analytics.combinedCashBaseMinor / analytics.combinedNetLiquidationBaseMinor,
                        1
                      ),
                      defaultValue: '{{pct}} of NLV'
                    })
                  : '--'}
              </div>
            </div>

            <div className="px-4 py-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.kpiBuyingPower', { defaultValue: 'Combined Buying Power' })}
              </div>
              <div
                className="mt-1 font-mono-num text-[18px] font-semibold tracking-[-0.02em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                <MaskedValue
                  value={formatMoney(analytics.combinedBuyingPowerBaseMinor, baseCurrency)}
                />
              </div>
              <div className="mt-0.5 font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.kpiMarginUtil', {
                  pct: formatNumber(locale, analytics.combinedMarginUtilizationPct, {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1
                  }),
                  defaultValue: 'Margin utilization {{pct}}%'
                })}
              </div>
            </div>

            <div className="px-4 py-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.kpiUnrealizedPnl', { defaultValue: 'Combined Unrealized PnL' })}
              </div>
              <div
                className="mt-1 font-mono-num text-[18px] font-semibold tracking-[-0.02em]"
                style={{ color: pnlColor(analytics.combinedUnrealizedPnlBaseMinor, privacyBlur) }}
              >
                <MaskedValue
                  value={formatMoney(analytics.combinedUnrealizedPnlBaseMinor, baseCurrency, {
                    showSign: true
                  })}
                />
              </div>
              <div className="mt-0.5 font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.kpiRealizedPnl', { defaultValue: 'Realized' })}{' '}
                <MaskedValue
                  value={formatMoney(analytics.combinedRealizedPnlBaseMinor, baseCurrency, {
                    showSign: true
                  })}
                />
              </div>
            </div>

            <div className="px-4 py-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.kpiOverlapCount', { defaultValue: 'Cross-Broker Overlap' })}
              </div>
              <div className="mt-1 flex items-center gap-2">
                <span
                  className="font-mono-num text-[18px] font-semibold tracking-[-0.02em]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {analytics.crossBrokerOverlapCount}
                </span>
                <Badge tone={analytics.crossBrokerOverlapCount > 0 ? 'warn' : 'ok'}>
                  {analytics.crossBrokerOverlapCount > 0
                    ? t('brokerLive.overlapDetectedBadge', { defaultValue: 'Merged Alert' })
                    : t('brokerLive.overlapCleanBadge', { defaultValue: 'No Overlap' })}
                </Badge>
              </div>
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.kpiOptionsCount', {
                  count: analytics.totalOptionPositionCount,
                  defaultValue: '{{count}} option position(s)'
                })}
              </div>
            </div>
          </div>
        ) : (
          <div className="p-6">
            <EmptyState
              compact
              icon={<Activity size={18} strokeWidth={1.75} />}
              title={t('brokerLive.emptyTitle', { defaultValue: 'No live broker snapshot yet' })}
              description={t('brokerLive.emptyDesc', {
                defaultValue:
                  'Configure IBKR Client Portal (127.0.0.1) or Charles Schwab API in Settings, or switch to Demo mode to explore live dual-broker analytics.'
              })}
            />
          </div>
        )}
      </section>

      {snapshot && analytics ? (
        <>
          {/* 3. Dual-Broker Comparison Bar Chart & Top PnL Contributors */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <section
              data-testid="broker-live-comparison-chart"
              className="fv-panel flex flex-col gap-3 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3
                    className="m-0 text-[13px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('brokerLive.comparisonTitle', {
                      defaultValue: 'IBKR vs Charles Schwab Comparison'
                    })}
                  </h3>
                  <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('brokerLive.comparisonSubtitle', {
                      defaultValue: 'Net Liquidation, Cash, and Buying Power side-by-side'
                    })}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: 'var(--chart-primary)' }}
                    />
                    {t('brokerLive.seriesNetLiq', { defaultValue: 'Net Liq' })}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: 'var(--chart-series-3)' }}
                    />
                    {t('brokerLive.seriesCash', { defaultValue: 'Cash' })}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: 'var(--chart-series-4)' }}
                    />
                    {t('brokerLive.seriesBuyingPower', { defaultValue: 'Buying Power' })}
                  </span>
                </div>
              </div>

              <div className="h-[210px] w-full">
                {comparisonChartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={comparisonChartData}
                      margin={{ top: 8, right: 10, left: 4, bottom: 2 }}
                    >
                      <CartesianGrid
                        stroke="var(--border-hairline)"
                        strokeDasharray="3 3"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11.5, fill: 'var(--ink-secondary)' }}
                        axisLine={{ stroke: 'var(--border-hairline)' }}
                        tickLine={false}
                      />
                      <YAxis
                        width={62}
                        tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={(val: number) =>
                          maskAmountText(
                            formatNumber(locale, val, {
                              notation: 'compact',
                              maximumFractionDigits: 1
                            }),
                            privacyBlur
                          )
                        }
                      />
                      <Tooltip
                        cursor={{ fill: 'var(--bg-hover)' }}
                        content={({ active, payload }) => {
                          if (!active || !payload || payload.length === 0) return null
                          const row = payload[0]?.payload as
                            | (typeof comparisonChartData)[number]
                            | undefined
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
                              <div
                                className="mb-1 font-semibold"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {row.fullLabel}
                              </div>
                              <div className="space-y-0.5">
                                <div className="flex justify-between gap-4">
                                  <span
                                    className="inline-flex items-center gap-1.5"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    <span
                                      className="inline-block h-2 w-2 rounded-full"
                                      style={{ backgroundColor: 'var(--chart-primary)' }}
                                    />
                                    {t('brokerLive.seriesNetLiq', { defaultValue: 'Net Liq' })}
                                  </span>
                                  <span className="font-mono-num">
                                    {maskAmountText(
                                      formatMoney(row.netLiquidationMinor, baseCurrency),
                                      privacyBlur
                                    )}
                                  </span>
                                </div>
                                <div className="flex justify-between gap-4">
                                  <span
                                    className="inline-flex items-center gap-1.5"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    <span
                                      className="inline-block h-2 w-2 rounded-full"
                                      style={{ backgroundColor: 'var(--chart-series-3)' }}
                                    />
                                    {t('brokerLive.seriesCash', { defaultValue: 'Cash' })}
                                  </span>
                                  <span className="font-mono-num">
                                    {maskAmountText(
                                      formatMoney(row.cashMinor, baseCurrency),
                                      privacyBlur
                                    )}
                                  </span>
                                </div>
                                <div className="flex justify-between gap-4">
                                  <span
                                    className="inline-flex items-center gap-1.5"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    <span
                                      className="inline-block h-2 w-2 rounded-full"
                                      style={{ backgroundColor: 'var(--chart-series-4)' }}
                                    />
                                    {t('brokerLive.seriesBuyingPower', {
                                      defaultValue: 'Buying Power'
                                    })}
                                  </span>
                                  <span className="font-mono-num">
                                    {maskAmountText(
                                      formatMoney(row.buyingPowerMinor, baseCurrency),
                                      privacyBlur
                                    )}
                                  </span>
                                </div>
                              </div>
                            </div>
                          )
                        }}
                      />
                      <Bar
                        dataKey="netLiquidationMajor"
                        fill="var(--chart-primary)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={32}
                        isAnimationActive={false}
                      />
                      <Bar
                        dataKey="cashMajor"
                        fill="var(--chart-series-3)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={32}
                        isAnimationActive={false}
                      />
                      <Bar
                        dataKey="buyingPowerMajor"
                        fill="var(--chart-series-4)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={32}
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div
                    className="flex h-full items-center justify-center rounded-[6px] text-[12px]"
                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-muted)' }}
                  >
                    {t('insights.noData')}
                  </div>
                )}
              </div>

              {/* Compact Accessible Per-Broker Summary Strip */}
              {comparisonChartData.length > 0 ? (
                <div
                  className="grid grid-cols-1 gap-2 border-t pt-2.5 sm:grid-cols-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {comparisonChartData.map((row) => (
                    <div
                      key={row.provider}
                      className="flex flex-col gap-1 rounded-[6px] border px-3 py-2 text-[11.5px]"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {row.fullLabel}
                        </span>
                        <Badge tone="neutral">
                          {formatNumber(locale, row.sharePct, {
                            minimumFractionDigits: 1,
                            maximumFractionDigits: 1
                          })}
                          %
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-[11px]">
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {t('brokerLive.seriesNetLiq', { defaultValue: 'Net Liq' })}{' '}
                          <strong style={{ color: 'var(--ink-primary)' }}>
                            <MaskedValue value={formatMoney(row.netLiquidationMinor, baseCurrency)} />
                          </strong>
                        </span>
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {t('brokerLive.seriesCash', { defaultValue: 'Cash' })}{' '}
                          <MaskedValue value={formatMoney(row.cashMinor, baseCurrency)} />
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </section>

            {/* 4. Top Unrealized PnL Contributors Bar Chart */}
            <section
              data-testid="broker-live-pnl-chart"
              className="fv-panel flex flex-col gap-3 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3
                    className="m-0 text-[13px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('brokerLive.pnlContributorsTitle', {
                      defaultValue: 'Top Unrealized PnL Contributors'
                    })}
                  </h3>
                  <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('brokerLive.pnlContributorsSubtitle', {
                      defaultValue: 'Largest merged gainers and detractors across both brokers'
                    })}
                  </p>
                </div>
                <TrendingUp size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              </div>

              <div className="h-[210px] w-full">
                {pnlContributorsChartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      layout="vertical"
                      data={pnlContributorsChartData}
                      margin={{ top: 4, right: 16, left: 4, bottom: 2 }}
                    >
                      <CartesianGrid
                        stroke="var(--border-hairline)"
                        strokeDasharray="3 3"
                        horizontal={false}
                      />
                      <XAxis
                        type="number"
                        tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                        axisLine={{ stroke: 'var(--border-hairline)' }}
                        tickLine={false}
                        tickFormatter={(val: number) =>
                          maskAmountText(
                            formatNumber(locale, val, {
                              notation: 'compact',
                              maximumFractionDigits: 1
                            }),
                            privacyBlur
                          )
                        }
                      />
                      <YAxis
                        type="category"
                        dataKey="symbol"
                        width={54}
                        tick={{ fontSize: 11, fill: 'var(--ink-secondary)' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <ReferenceLine x={0} stroke="var(--border-strong)" />
                      <Tooltip
                        cursor={{ fill: 'var(--bg-hover)' }}
                        content={({ active, payload }) => {
                          if (!active || !payload || payload.length === 0) return null
                          const row = payload[0]?.payload as
                            | (typeof pnlContributorsChartData)[number]
                            | undefined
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
                                {row.symbol} · {ledgerText(row.name)}
                              </div>
                              <div className="mt-1 space-y-0.5 font-mono-num">
                                <div style={{ color: pnlColor(row.pnlMinor, privacyBlur) }}>
                                  {maskAmountText(
                                    formatMoney(row.pnlMinor, baseCurrency, { showSign: true }),
                                    privacyBlur
                                  )}{' '}
                                  ({row.pnlPct >= 0 ? '+' : ''}
                                  {row.pnlPct.toFixed(2)}%)
                                </div>
                                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                  {t('brokerLive.colMarketValue', { defaultValue: 'Market Value' })}:{' '}
                                  {maskAmountText(
                                    formatMoney(row.marketValueMinor, baseCurrency),
                                    privacyBlur
                                  )}
                                </div>
                              </div>
                            </div>
                          )
                        }}
                      />
                      <Bar dataKey="pnlMajor" radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false}>
                        {pnlContributorsChartData.map((entry) => (
                          <Cell
                            key={entry.symbol}
                            fill={
                              privacyBlur
                                ? 'var(--chart-series-4)'
                                : entry.pnlMinor >= 0
                                  ? 'var(--pnl-up)'
                                  : 'var(--pnl-down)'
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div
                    className="flex h-full items-center justify-center rounded-[6px] text-[12px]"
                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-muted)' }}
                  >
                    {t('insights.noData')}
                  </div>
                )}
              </div>

              {pnlContributorsChartData.length > 0 ? (
                <div
                  className="flex flex-wrap items-center gap-1.5 border-t pt-2.5 text-[11px]"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {pnlContributorsChartData.slice(0, 4).map((item) => (
                    <button
                      key={item.symbol}
                      type="button"
                      onClick={() => handleOpenSymbolDrawer(item.symbol)}
                      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono-num transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)'
                      }}
                    >
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {item.symbol}
                      </span>
                      <span style={{ color: pnlColor(item.pnlMinor, privacyBlur) }}>
                        <MaskedValue
                          value={formatMoney(item.pnlMinor, baseCurrency, { showSign: true })}
                        />
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </section>
          </div>

          {/* 5. 3 N1 Breakdown Arc/Donut Cards */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <BreakdownArcCard
              testId="broker-live-donut-broker"
              title={t('brokerLive.breakdownByBroker', { defaultValue: 'By Broker' })}
              buckets={brokerDonutBuckets}
              baseCurrency={baseCurrency}
              emptyText={t('insights.noData')}
              locale={locale}
            />
            <BreakdownArcCard
              testId="broker-live-donut-currency"
              title={t('brokerLive.breakdownByCurrency', { defaultValue: 'By Currency' })}
              buckets={currencyDonutBuckets}
              baseCurrency={baseCurrency}
              emptyText={t('insights.noData')}
              locale={locale}
            />
            <BreakdownArcCard
              testId="broker-live-donut-allocation"
              title={
                allocationCardMode === 'assetClass'
                  ? t('brokerLive.breakdownByAssetClass', { defaultValue: 'By Asset Class' })
                  : t('brokerLive.breakdownBySector', { defaultValue: 'By Sector' })
              }
              buckets={allocationDonutBuckets}
              baseCurrency={baseCurrency}
              emptyText={t('insights.noData')}
              locale={locale}
              headerAction={
                <div className="fv-segmented !p-0.5">
                  <button
                    type="button"
                    aria-pressed={allocationCardMode === 'assetClass'}
                    onClick={() => setAllocationCardMode('assetClass')}
                    className="fv-segmented-btn !h-5 !px-2 !text-[11px]"
                  >
                    {t('brokerLive.modeAssetClass', { defaultValue: 'Class' })}
                  </button>
                  <button
                    type="button"
                    aria-pressed={allocationCardMode === 'sector'}
                    onClick={() => setAllocationCardMode('sector')}
                    className="fv-segmented-btn !h-5 !px-2 !text-[11px]"
                  >
                    {t('brokerLive.modeSector', { defaultValue: 'Sector' })}
                  </button>
                </div>
              }
            />
          </div>

          {/* 6. Cross-Broker Duplicate Exposure Alert Card */}
          <section
            data-testid="broker-live-overlap-table"
            className="fv-panel overflow-hidden"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Layers size={14} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
                <h3
                  className="m-0 text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('brokerLive.overlapTitle', {
                    defaultValue: 'Cross-Broker Duplicate Exposure'
                  })}
                </h3>
                <Badge tone={snapshot.overlap.length > 0 ? 'warn' : 'ok'}>
                  {snapshot.overlap.length}
                </Badge>
              </div>
              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.overlapHint', {
                  defaultValue:
                    'Symbols held simultaneously in IBKR and Charles Schwab are merged to show true concentration.'
                })}
              </span>
            </div>

            {snapshot.overlap.length === 0 ? (
              <div className="px-4 py-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.overlapEmpty', {
                  defaultValue: 'No duplicate holdings detected across IBKR and Charles Schwab.'
                })}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[12px] tabular-nums">
                  <thead>
                    <tr
                      className="border-b text-[11px] font-medium"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-4 py-2">
                        {t('brokerLive.colSymbol', { defaultValue: 'Symbol' })}
                      </th>
                      <th className="px-3 py-2">
                        {t('brokerLive.colPerBrokerSplit', { defaultValue: 'Broker Split' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colMergedQty', { defaultValue: 'Merged Qty' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colMergedValue', { defaultValue: 'Merged Value' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colUnrealizedPnl', { defaultValue: 'Unrealized PnL' })}
                      </th>
                      <th className="px-4 py-2 text-right">
                        {t('brokerLive.colConcentration', { defaultValue: 'Combined Weight' })}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.overlap.map((item) => (
                      <tr
                        key={item.symbol}
                        data-testid={`broker-overlap-row-${item.symbol}`}
                        className="fv-table-row"
                      >
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleOpenSymbolDrawer(item.symbol, 'US', item.currency)}
                            className="inline-flex items-center gap-1.5 text-left font-medium hover:underline"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            <span
                              className="font-mono-num font-semibold"
                              style={{ color: 'var(--accent)' }}
                            >
                              {item.symbol}
                            </span>
                            <span style={{ color: 'var(--ink-secondary)' }}>
                              {ledgerText(item.name)}
                            </span>
                          </button>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {item.perBroker.map((leg, idx) => (
                              <Badge key={`${leg.provider}-${leg.accountId}-${idx}`} tone="neutral">
                                <span>{providerShortLabel(leg.provider)}</span>
                                <span className="font-mono-num">
                                  <MaskedValue
                                    value={formatNumber(locale, leg.quantity, {
                                      maximumFractionDigits: 4
                                    })}
                                  />
                                </span>
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num font-medium whitespace-nowrap">
                          <MaskedValue
                            value={formatNumber(locale, item.mergedQuantity, {
                              maximumFractionDigits: 4
                            })}
                          />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num font-medium whitespace-nowrap">
                          <MaskedValue
                            value={formatMoney(item.mergedMarketValueBaseMinor, baseCurrency)}
                          />
                        </td>
                        <td
                          className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap"
                          style={{
                            color: pnlColor(item.mergedUnrealizedPnlBaseMinor, privacyBlur)
                          }}
                        >
                          <MaskedValue
                            value={formatMoney(item.mergedUnrealizedPnlBaseMinor, baseCurrency, {
                              showSign: true
                            })}
                          />
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <span className="font-mono-num font-semibold">
                              {formatNumber(locale, item.combinedWeightPct, {
                                minimumFractionDigits: 1,
                                maximumFractionDigits: 1
                              })}
                              %
                            </span>
                            <Badge tone={overlapRiskTone(item.concentrationRisk)}>
                              {overlapRiskLabel(item.concentrationRisk)}
                            </Badge>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 7. Combined Live Holdings Table (Clicking Symbol Opens AssetReviewDrawer) */}
          <section
            data-testid="broker-live-holdings-table"
            className="fv-panel overflow-hidden"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3
                  className="m-0 text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('brokerLive.holdingsTitle', {
                    count: filteredLivePositions.length,
                    defaultValue: 'Combined Live Positions ({{count}})'
                  })}
                </h3>
                <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('brokerLive.holdingsClickHint', {
                    defaultValue: 'Click any symbol to open Asset Review Drawer'
                  })}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="fv-segmented">
                  {(['all', 'ibkr', 'schwab'] as const).map((key) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={providerFilter === key}
                      onClick={() => setProviderFilter(key)}
                      className="fv-segmented-btn"
                    >
                      {key === 'all'
                        ? t('brokerLive.filterAll', { defaultValue: 'All' })
                        : providerShortLabel(key)}
                    </button>
                  ))}
                </div>

                <div className="relative flex items-center">
                  <Search
                    size={13}
                    strokeWidth={1.75}
                    className="pointer-events-none absolute left-2.5"
                    style={{ color: 'var(--ink-muted)' }}
                  />
                  <input
                    type={privacyBlur ? 'password' : 'text'}
                    disabled={privacyBlur}
                    value={privacyBlur && holdingsSearch ? DEFAULT_MASKED_PLACEHOLDER : holdingsSearch}
                    onChange={(e) => setHoldingsSearch(e.target.value)}
                    placeholder={t('brokerLive.searchPlaceholder', {
                      defaultValue: 'Filter symbol or sector…'
                    })}
                    aria-label={t('brokerLive.searchPlaceholder', {
                      defaultValue: 'Filter symbol or sector…'
                    })}
                    className="fv-input !h-7 !w-[180px] !pl-7 !text-[12px]"
                  />
                </div>
              </div>
            </div>

            {filteredLivePositions.length === 0 ? (
              <div className="px-4 py-5 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.holdingsEmpty', { defaultValue: 'No matching live positions.' })}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[920px] border-collapse text-left text-[12px] tabular-nums">
                  <thead>
                    <tr
                      className="border-b text-[11px] font-medium"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-4 py-2">
                        {t('brokerLive.colSymbol', { defaultValue: 'Symbol' })}
                      </th>
                      <th className="px-3 py-2">
                        {t('brokerLive.colBrokerAccount', { defaultValue: 'Broker / Account' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colQty', { defaultValue: 'Qty' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colPriceCost', { defaultValue: 'Price / Cost' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colMarketValue', { defaultValue: 'Market Value' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colUnrealizedPnl', { defaultValue: 'Unrealized PnL' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colWeight', { defaultValue: 'Weight' })}
                      </th>
                      <th className="px-4 py-2 text-right">
                        {t('actions')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLivePositions.map((pos) => (
                      <tr
                        key={pos.id}
                        data-testid={`broker-live-pos-row-${pos.provider}-${pos.symbol}`}
                        onClick={() => handleOpenSymbolDrawer(pos.symbol, pos.market, pos.currency)}
                        className="fv-table-row cursor-pointer"
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="font-mono-num font-semibold"
                              style={{ color: 'var(--accent)' }}
                            >
                              {pos.symbol}
                            </span>
                            <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                              {ledgerText(pos.name)}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {pos.sector} · {pos.currency}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <Badge tone={pos.provider === 'ibkr' ? 'accent' : 'neutral'}>
                              {providerShortLabel(pos.provider)}
                            </Badge>
                            <span
                              className="font-mono-num text-[11px]"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              <MaskedValue value={pos.accountId} />
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                          <MaskedValue
                            value={formatNumber(locale, pos.quantity, {
                              maximumFractionDigits: 4
                            })}
                          />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                          <div style={{ color: 'var(--ink-primary)' }}>
                            <MaskedValue
                              value={`${pos.currency} ${formatNumber(locale, pos.marketPrice, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 4
                              })}`}
                            />
                          </div>
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            <MaskedValue
                              value={`${pos.currency} ${formatNumber(locale, pos.avgCostPrice, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 4
                              })}`}
                            />
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num font-medium whitespace-nowrap">
                          <MaskedValue
                            value={formatMoney(pos.marketValueBaseMinor, baseCurrency)}
                          />
                        </td>
                        <td
                          className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap"
                          style={{ color: pnlColor(pos.unrealizedPnlBaseMinor, privacyBlur) }}
                        >
                          <div>
                            <MaskedValue
                              value={formatMoney(pos.unrealizedPnlBaseMinor, baseCurrency, {
                                showSign: true
                              })}
                            />
                          </div>
                          <div className="text-[10.5px]">
                            {pos.unrealizedPnlPct >= 0 ? '+' : ''}
                            {formatNumber(locale, pos.unrealizedPnlPct, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2
                            })}
                            %
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                          {formatNumber(locale, pos.weightPct, {
                            minimumFractionDigits: 1,
                            maximumFractionDigits: 1
                          })}
                          %
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {isLiveTradingBetaEnabled ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                handlePrefillTicketFromPosition(pos)
                              }}
                              className="fv-btn !h-6 !px-2 !text-[11px]"
                            >
                              {t('brokerLive.prefillTicketBtn', { defaultValue: 'Trade' })}
                            </button>
                          ) : (
                            <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {t('v1:lab11.brokerBeta.readOnlyPill')}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 8. Options DTE & Greeks Risk Panel */}
          <section
            data-testid="broker-live-options-panel"
            className="fv-panel overflow-hidden"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <ShieldAlert size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <h3
                  className="m-0 text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('brokerLive.optionsPanelTitle', {
                    defaultValue: 'Options DTE & Greeks Risk'
                  })}
                </h3>
                <Badge tone="neutral">{snapshot.optionPositions.length}</Badge>
              </div>
              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.optionsPanelHint', {
                  defaultValue: 'Expiry buckets (0-7d / 8-30d / 31-90d / >90d) with net Delta, Theta, and IV.'
                })}
              </span>
            </div>

            <div className="space-y-3 p-4">
              {/* 4 DTE Risk Buckets */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {snapshot.optionsDte.map((bucket) => (
                  <div
                    key={bucket.bucket}
                    data-testid={`broker-options-dte-bucket-${bucket.bucket}`}
                    className="flex flex-col gap-1.5 rounded-[8px] border px-3.5 py-2.5 text-[12px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="font-mono-num text-[12.5px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {dteBucketLabel(bucket.bucket)}
                      </span>
                      <Badge tone={dteRiskTone(bucket.riskLevel)}>
                        {t('brokerLive.dteContractsBadge', {
                          count: bucket.contractCount,
                          defaultValue: '{{count}} contracts'
                        })}
                      </Badge>
                    </div>
                    <div
                      className="flex items-center justify-between font-mono-num text-[11px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <span>
                        Δ {formatNumber(locale, bucket.netDelta, { maximumFractionDigits: 2 })}
                      </span>
                      <span>
                        Θ {formatNumber(locale, bucket.netTheta, { maximumFractionDigits: 2 })}
                      </span>
                      <span>
                        IV{' '}
                        {bucket.avgIvPct !== null
                          ? `${formatNumber(locale, bucket.avgIvPct, { maximumFractionDigits: 1 })}%`
                          : '--'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      <span>{t('brokerLive.colMarketValue', { defaultValue: 'Market Value' })}</span>
                      <span className="font-mono-num">
                        <MaskedValue
                          value={formatMoney(bucket.netMarketValueBaseMinor, baseCurrency)}
                        />
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Option Contracts Table */}
              {snapshot.optionPositions.length === 0 ? (
                <div className="py-2 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('brokerLive.optionsEmpty', { defaultValue: 'No open option positions.' })}
                </div>
              ) : (
                <div
                  className="overflow-x-auto rounded-[6px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <table className="w-full min-w-[820px] border-collapse text-left text-[12px] tabular-nums">
                    <thead>
                      <tr
                        className="border-b text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <th className="px-3 py-2">
                          {t('brokerLive.colOptionContract', { defaultValue: 'Contract' })}
                        </th>
                        <th className="px-3 py-2">
                          {t('brokerLive.colBroker', { defaultValue: 'Broker' })}
                        </th>
                        <th className="px-3 py-2 text-right">
                          {t('brokerLive.colStrike', { defaultValue: 'Strike' })}
                        </th>
                        <th className="px-3 py-2">
                          {t('brokerLive.colExpiryDte', { defaultValue: 'Expiration / DTE' })}
                        </th>
                        <th className="px-3 py-2 text-right">
                          {t('brokerLive.colContracts', { defaultValue: 'Contracts' })}
                        </th>
                        <th className="px-3 py-2 text-right">
                          {t('brokerLive.colDelta', { defaultValue: 'Delta' })}
                        </th>
                        <th className="px-3 py-2 text-right">
                          {t('brokerLive.colTheta', { defaultValue: 'Theta' })}
                        </th>
                        <th className="px-3 py-2 text-right">
                          {t('brokerLive.colIv', { defaultValue: 'IV' })}
                        </th>
                        <th className="px-3 py-2 text-right">
                          {t('brokerLive.colMarketValue', { defaultValue: 'Market Value' })}
                        </th>
                        <th className="px-3 py-2 text-right">
                          {t('brokerLive.colUnrealizedPnl', { defaultValue: 'Unrealized PnL' })}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.optionPositions.map((opt) => (
                        <tr key={opt.id} className="fv-table-row">
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="font-mono-num font-semibold"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                {opt.underlyingSymbol}
                              </span>
                              <Badge tone={opt.putCall === 'CALL' ? 'ok' : 'warn'}>
                                {opt.putCall}
                              </Badge>
                              <Badge tone={opt.side === 'LONG' ? 'accent' : 'neutral'}>
                                {opt.side}
                              </Badge>
                            </div>
                            <div
                              className="font-mono-num text-[10.5px]"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {opt.brokerSymbol}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <Badge tone="neutral">{providerShortLabel(opt.provider)}</Badge>
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue value={formatMoney(opt.strikeMinor, opt.currency)} />
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono-num">{opt.expirationDate}</span>
                              <Badge tone={opt.dteDays <= 7 ? 'danger' : opt.dteDays <= 30 ? 'warn' : 'neutral'}>
                                {t('brokerLive.dteDaysBadge', {
                                  days: opt.dteDays,
                                  defaultValue: '{{days}}d'
                                })}
                              </Badge>
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue
                              value={`${opt.side === 'SHORT' ? '-' : '+'}${opt.contracts}`}
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            {opt.delta !== null ? opt.delta.toFixed(2) : '--'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            {opt.theta !== null ? opt.theta.toFixed(3) : '--'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            {opt.impliedVolatility !== null
                              ? `${(opt.impliedVolatility * 100).toFixed(1)}%`
                              : '--'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue
                              value={formatMoney(opt.marketValueBaseMinor, baseCurrency)}
                            />
                          </td>
                          <td
                            className="px-3 py-2 text-right font-mono-num whitespace-nowrap"
                            style={{ color: pnlColor(opt.unrealizedPnlBaseMinor, privacyBlur) }}
                          >
                            <MaskedValue
                              value={formatMoney(opt.unrealizedPnlBaseMinor, baseCurrency, {
                                showSign: true
                              })}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          {/* 9. Live Broker vs Local Ledger Diff Table */}
          <section
            data-testid="broker-live-diff-table"
            className="fv-panel overflow-hidden"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <ArrowRightLeft size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <h3
                  className="m-0 text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('brokerLive.diffTitle', { defaultValue: 'Live Broker vs Local Ledger Diff' })}
                </h3>
                <Badge tone="ok">
                  {t('brokerLive.diffMatched', { defaultValue: 'Matched' })}{' '}
                  {analytics.ledgerDiffSummary.matchedCount}
                </Badge>
                <Badge tone={analytics.ledgerDiffSummary.qtyDiffCount > 0 ? 'warn' : 'neutral'}>
                  {t('brokerLive.diffQtyDiff', { defaultValue: 'Qty Diff' })}{' '}
                  {analytics.ledgerDiffSummary.qtyDiffCount}
                </Badge>
                <Badge
                  tone={analytics.ledgerDiffSummary.missingInLocalCount > 0 ? 'danger' : 'neutral'}
                >
                  {t('brokerLive.diffMissingLocal', { defaultValue: 'Missing in Local' })}{' '}
                  {analytics.ledgerDiffSummary.missingInLocalCount}
                </Badge>
                <Badge
                  tone={
                    analytics.ledgerDiffSummary.missingInBrokerCount > 0 ? 'accent' : 'neutral'
                  }
                >
                  {t('brokerLive.diffMissingBroker', { defaultValue: 'Missing in Broker' })}{' '}
                  {analytics.ledgerDiffSummary.missingInBrokerCount}
                </Badge>
              </div>

              <button
                type="button"
                data-testid="broker-live-goto-reconcile-btn"
                onClick={() => openBrokerSyncSection('ibkr')}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <ArrowRightLeft size={12} strokeWidth={1.85} />
                <span>
                  {t('brokerLive.gotoReconcileBtn', { defaultValue: 'Go to Reconcile Sync' })}
                </span>
              </button>
            </div>

            {snapshot.ledgerDiff.length === 0 ? (
              <div className="px-4 py-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerLive.diffEmpty', { defaultValue: 'No diff rows available.' })}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[780px] border-collapse text-left text-[12px] tabular-nums">
                  <thead>
                    <tr
                      className="border-b text-[11px] font-medium"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-4 py-2">
                        {t('brokerLive.colSymbol', { defaultValue: 'Symbol' })}
                      </th>
                      <th className="px-3 py-2">
                        {t('brokerLive.colBroker', { defaultValue: 'Broker' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colBrokerQty', { defaultValue: 'Broker Qty' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colLocalQty', { defaultValue: 'Local Qty' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colDeltaQty', { defaultValue: 'Delta' })}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('brokerLive.colBrokerVal', { defaultValue: 'Broker Value' })}
                      </th>
                      <th className="px-4 py-2 text-right">
                        {t('brokerLive.colStatus', { defaultValue: 'Status' })}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.ledgerDiff.map((row) => (
                      <tr
                        key={`${row.market}:${row.symbol}`}
                        data-testid={`broker-live-diff-row-${row.symbol}`}
                        data-diff-status={row.status}
                        className="fv-table-row"
                      >
                        <td className="px-4 py-2 whitespace-nowrap">
                          <span
                            className="font-mono-num font-semibold"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {row.symbol}
                          </span>
                          <span
                            className="ml-1.5 text-[11.5px]"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            {ledgerText(row.name)}
                          </span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="flex flex-wrap gap-1">
                            {row.providers.length > 0 ? (
                              row.providers.map((p) => (
                                <Badge key={p} tone="neutral">
                                  {providerShortLabel(p)}
                                </Badge>
                              ))
                            ) : (
                              <span style={{ color: 'var(--ink-muted)' }}>--</span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                          <MaskedValue
                            value={formatNumber(locale, row.brokerQuantity, {
                              maximumFractionDigits: 4
                            })}
                          />
                        </td>
                        <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                          <MaskedValue
                            value={formatNumber(locale, row.localQuantity, {
                              maximumFractionDigits: 4
                            })}
                          />
                        </td>
                        <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                          <MaskedValue
                            value={`${row.deltaQuantity > 0 ? '+' : ''}${formatNumber(
                              locale,
                              row.deltaQuantity,
                              { maximumFractionDigits: 4 }
                            )}`}
                          />
                        </td>
                        <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                          <MaskedValue
                            value={formatMoney(row.brokerMarketValueBaseMinor, baseCurrency)}
                          />
                        </td>
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          <Badge tone={diffStatusTone(row.status)}>
                            {diffStatusLabel(row.status)}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 10. Working Orders & Order Ticket / What-If Previewer */}
          <section
            data-testid="broker-live-orders-panel"
            className="fv-panel overflow-hidden"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Send size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <h3
                  className="m-0 text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('brokerLive.ordersPanelTitle', {
                    defaultValue: 'Orders and preview'
                  })}
                </h3>
                <Badge tone="neutral">
                  {t('brokerLive.workingOrdersCount', {
                    count: snapshot.workingOrders.length,
                    defaultValue: '{{count}} working'
                  })}
                </Badge>
              </div>
              <Badge tone="warn">
                <ShieldCheck size={11} strokeWidth={1.9} />
                <span>
                  {t('brokerLive.planAReminder', {
                    defaultValue: 'Review each order, change or cancellation before sending it.'
                  })}
                </span>
              </Badge>
            </div>

            <div className="grid grid-cols-1 gap-4 p-4 xl:grid-cols-12">
              {/* Working Orders List */}
              <div className="space-y-2.5 xl:col-span-7">
                <div
                  className="text-[12px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('brokerLive.workingOrdersHeading', { defaultValue: 'Active Working Orders' })}
                </div>

                {snapshot.workingOrders.length === 0 ? (
                  <div
                    className="rounded-[6px] border border-dashed px-3.5 py-4 text-[12px]"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
                  >
                    {t('brokerLive.workingOrdersEmpty', {
                      defaultValue: 'No active working orders across IBKR or Charles Schwab.'
                    })}
                  </div>
                ) : (
                  <div
                    className="overflow-x-auto rounded-[6px] border"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <table className="w-full border-collapse text-left text-[12px] tabular-nums">
                      <thead>
                        <tr
                          className="border-b text-[11px] font-medium"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--ink-muted)'
                          }}
                        >
                          <th className="px-3 py-1.5">
                            {t('brokerLive.colSymbol', { defaultValue: 'Symbol' })}
                          </th>
                          <th className="px-2.5 py-1.5">
                            {t('brokerLive.colBroker', { defaultValue: 'Broker' })}
                          </th>
                          <th className="px-2.5 py-1.5">
                            {t('brokerLive.colSideType', { defaultValue: 'Side / Type' })}
                          </th>
                          <th className="px-2.5 py-1.5 text-right">
                            {t('brokerLive.colQty', { defaultValue: 'Qty' })}
                          </th>
                          <th className="px-2.5 py-1.5 text-right">
                            {t('brokerLive.colLimitPrice', { defaultValue: 'Price' })}
                          </th>
                          <th className="px-2.5 py-1.5">
                            {t('brokerLive.colStatus', { defaultValue: 'Status' })}
                          </th>
                          <th className="px-3 py-1.5 text-right">{t('actions')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {snapshot.workingOrders.map((order, orderIdx) => (
                          <tr key={JSON.stringify([order.provider, order.accountId, order.orderId])} className="fv-table-row">
                            <td className="px-3 py-2 whitespace-nowrap">
                              <div
                                className="font-mono-num font-semibold"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                <MaskedValue value={order.symbol} />
                              </div>
                              <div
                                className="font-mono-num text-[10.5px]"
                                style={{ color: 'var(--ink-muted)' }}
                              >
                                <MaskedValue value={order.accountId} />
                              </div>
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap">
                              <Badge tone="neutral">{providerShortLabel(order.provider)}</Badge>
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                <Badge tone={order.side === 'BUY' ? 'ok' : 'danger'}>
                                  <MaskedValue value={order.side} />
                                </Badge>
                                <span
                                  className="font-mono-num text-[11px]"
                                  style={{ color: 'var(--ink-secondary)' }}
                                >
                                  {order.orderType} · {order.tif}
                                </span>
                              </div>
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono-num whitespace-nowrap">
                              <MaskedValue
                                value={`${formatNumber(locale, order.filledQuantity, {
                                  maximumFractionDigits: 8
                                })}/${formatNumber(locale, order.quantity, {
                                  maximumFractionDigits: 8
                                })}`}
                              />
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono-num whitespace-nowrap">
                              <MaskedValue
                                value={
                                  order.limitPrice !== null
                                    ? `${order.currency} ${formatNumber(locale, order.limitPrice, {
                                        minimumFractionDigits: 2,
                                        maximumFractionDigits: 4
                                      })}`
                                    : order.stopPrice !== null
                                      ? `${order.currency} ${formatNumber(locale, order.stopPrice, {
                                          minimumFractionDigits: 2,
                                          maximumFractionDigits: 4
                                        })}`
                                      : 'MKT'
                                }
                              />
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap">
                              <div className="flex flex-wrap items-center gap-1">
                                <Badge tone={orderStatusTone(order.status)}>
                                  {orderStatusLabel(order.status)}
                                </Badge>
                                {order.side === 'UNKNOWN' ||
                                order.status === 'UNKNOWN' ||
                                order.supportedForSingleLegEquity === false ? (
                                  <span
                                    data-testid={
                                      privacyBlur
                                        ? `broker-order-unsupported-masked-${orderIdx}`
                                        : `broker-order-unsupported-${order.orderId}`
                                    }
                                  >
                                    <Badge tone="warn">{t('v1:r73.broker.orderUnsupportedBadge')}</Badge>
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              {isLiveTradingBetaEnabled ? (
                                <button
                                  type="button"
                                  data-testid={
                                    privacyBlur
                                      ? `broker-order-cancel-btn-masked-${orderIdx}`
                                      : `broker-order-cancel-btn-${order.orderId}`
                                  }
                                  disabled={
                                    isOrderReadOnlyLocked ||
                                    privacyBlur ||
                                    order.side === 'UNKNOWN' ||
                                    !['WORKING', 'PARTIALLY_FILLED', 'PENDING_SUBMIT', 'PRESUBMITTED'].includes(order.status) ||
                                    order.remainingQuantity <= 0 ||
                                    order.supportedForSingleLegEquity === false ||
                                    cancellingOrderId === order.orderId ||
                                    submittingBrokerTradeApproval
                                  }
                                  onClick={() => void handleRequestCancelOrder(order)}
                                  className="fv-btn fv-btn-danger !h-6 !px-2 !text-[11px]"
                                >
                                  <XCircle size={11.5} strokeWidth={1.85} />
                                  <span>
                                    {t('brokerLive.cancelOrderBtn', {
                                      defaultValue: 'Cancel (2-Step)'
                                    })}
                                  </span>
                                </button>
                              ) : (
                                <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                  {t('v1:lab11.brokerBeta.readOnlyPill')}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Compact Order Ticket & What-If Previewer — Gated behind explicit Beta opt-in (default OFF) */}
              {!isLiveTradingBetaEnabled ? (
                <div
                  data-testid="broker-live-beta-disabled-notice"
                  className="flex flex-col justify-between gap-3 rounded-[8px] border p-4 xl:col-span-5"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <ShieldCheck size={15} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
                      <span
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {t('v1:lab11.brokerBeta.disabledCardTitle')}
                      </span>
                      <Badge tone="neutral">{t('v1:lab11.brokerBeta.readOnlyPill')}</Badge>
                    </div>
                    <p
                      className="m-0 text-[11.5px] leading-relaxed"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {t('v1:lab11.brokerBeta.disabledCardBody')}
                    </p>
                  </div>
                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      data-testid="broker-live-beta-open-settings-btn"
                      onClick={() => openBrokerSyncSection('ibkr')}
                      className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                    >
                      <Settings size={12} strokeWidth={1.85} />
                      <span>{t('v1:lab11.brokerBeta.openSettingsBtn')}</span>
                    </button>
                  </div>
                </div>
              ) : (
              <form
                ref={orderTicketRef}
                data-testid="broker-order-ticket-form"
                onChangeCapture={clearBrokerOrderWhatIfPreview}
                onSubmit={(e) => void handleSubmitOrderForApproval(e)}
                className="flex flex-col gap-3 rounded-[8px] border p-3.5 xl:col-span-5"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {t('brokerLive.orderTicketTitle', {
                        defaultValue: 'Order Ticket & What-If Preview'
                      })}
                    </span>
                    <span data-testid="broker-live-beta-badge">
                      <Badge tone="warn">Beta</Badge>
                    </span>
                  </div>
                  {isDemoMode ? (
                    <Badge tone="accent">
                      {t('brokerLive.demoBadge', { defaultValue: 'Demo Preview' })}
                    </Badge>
                  ) : null}
                </div>

                <div
                  data-testid="broker-live-beta-banner"
                  className="flex items-start gap-2 rounded-[6px] border px-2.5 py-2 text-[11px] leading-relaxed"
                  style={{
                    backgroundColor: 'var(--status-warn-soft, var(--bg-surface))',
                    borderColor: 'var(--status-warn-border, var(--border-strong))',
                    color: 'var(--ink-primary)'
                  }}
                >
                  <AlertTriangle
                    size={13}
                    strokeWidth={1.9}
                    className="mt-0.5 shrink-0"
                    style={{ color: 'var(--status-warn)' }}
                  />
                  <span>{t('v1:lab11.brokerBeta.orderPanelBanner')}</span>
                </div>

                {nonTradableAccountsForTicketProvider.length > 0 ? (
                  <div
                    data-testid="broker-non-tradable-accounts-notice"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-2 text-[11px]"
                    style={{
                      backgroundColor: 'var(--status-warn-soft, var(--bg-surface))',
                      borderColor: 'var(--status-warn-border, var(--border-strong))',
                      color: 'var(--ink-primary)'
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <AlertTriangle size={12.5} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
                      <span>
                        {t('v1:r73.broker.nonTradableAccountNotice', {
                          count: nonTradableAccountsForTicketProvider.length
                        })}
                      </span>
                    </div>
                    {nonTradableAccountsForTicketProvider.some(
                      (a) => a.reasonCode === 'MISSING_ACCOUNT_HASH_MAPPING'
                    ) ? (
                      <Badge tone="warn">{t('v1:r73.broker.nonTradableBadge')}</Badge>
                    ) : null}
                  </div>
                ) : null}

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="flex flex-col gap-1 text-[11.5px]">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerLive.ticketBroker', { defaultValue: 'Broker' })}
                    </span>
                    <select
                      data-testid="broker-ticket-provider"
                      value={ticketProvider}
                      onChange={(e) => {
                        setTicketProvider(e.target.value as BrokerLiveProviderId)
                        setTicketAccountId('')
                      }}
                      className="fv-select !h-8 !text-[12px]"
                    >
                      <option value="ibkr">{providerLabel('ibkr')}</option>
                      <option value="schwab">{providerLabel('schwab')}</option>
                    </select>
                  </label>

                  <label className="flex flex-col gap-1 text-[11.5px]">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerLive.ticketAccount', { defaultValue: 'Account' })}
                    </span>
                    <select
                      data-testid="broker-ticket-account"
                      disabled={privacyBlur}
                      value={
                        !effectiveTicketAccountId
                          ? ''
                          : String(
                              Math.max(
                                0,
                                accountsForTicketProvider.findIndex(
                                  (a) => a.accountId === effectiveTicketAccountId
                                )
                              )
                            )
                      }
                      onChange={(e) => {
                        const idx = Number.parseInt(e.target.value, 10)
                        const chosen = accountsForTicketProvider[idx]
                        setTicketAccountId(chosen?.accountId ?? '')
                      }}
                      className="fv-select !h-8 !text-[12px]"
                    >
                      <option value="">{t('brokerLive.ticketDefaultAccount')}</option>
                      {accountsForTicketProvider.map((acct, idx) => (
                          <option key={idx} value={String(idx)}>
                            {privacyBlur
                              ? `${DEFAULT_MASKED_PLACEHOLDER} #${idx + 1} (${acct.currency})`
                              : `${acct.accountAlias} (${acct.accountId})`}
                          </option>
                      ))}
                    </select>
                  </label>

                  <label className="flex flex-col gap-1 text-[11.5px]">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerLive.ticketSymbol', { defaultValue: 'Symbol' })}
                    </span>
                    <input
                      type={privacyBlur ? 'password' : 'text'}
                      disabled={privacyBlur}
                      data-testid="broker-ticket-symbol"
                      value={privacyBlur ? '' : ticketSymbol}
                      onChange={(e) => setTicketSymbol(e.target.value.toUpperCase())}
                      placeholder={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : 'AAPL'}
                      className="fv-input !h-8 font-mono-num !text-[12px]"
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-[11.5px]">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerLive.ticketSide', { defaultValue: 'Side' })}
                    </span>
                    <select
                      data-testid="broker-ticket-side"
                      disabled={privacyBlur}
                      value={privacyBlur ? '' : ticketSide}
                      onChange={(e) => setTicketSide(e.target.value as BrokerLiveOrderSide)}
                      className="fv-select !h-8 !text-[12px]"
                    >
                      {privacyBlur ? (
                        <option value="">{DEFAULT_MASKED_PLACEHOLDER}</option>
                      ) : (
                        BROKER_LIVE_ORDER_SIDES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))
                      )}
                    </select>
                  </label>

                  <label className="flex flex-col gap-1 text-[11.5px]">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerLive.ticketQty', { defaultValue: 'Quantity' })}
                    </span>
                    <input
                      type={privacyBlur ? 'password' : 'number'}
                      step="any"
                      min="0"
                      disabled={privacyBlur}
                      data-testid="broker-ticket-qty"
                      value={privacyBlur ? '' : ticketQuantityStr}
                      placeholder={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : '10'}
                      onChange={(e) => setTicketQuantityStr(e.target.value)}
                      className="fv-input !h-8 font-mono-num !text-[12px]"
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-[11.5px]">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerLive.ticketOrderType', { defaultValue: 'Order Type' })}
                    </span>
                    <select
                      data-testid="broker-ticket-order-type"
                      value={ticketOrderType}
                      onChange={(e) => setTicketOrderType(e.target.value as BrokerLiveOrderType)}
                      className="fv-select !h-8 !text-[12px]"
                    >
                      {BROKER_LIVE_ORDER_TYPES.map((ot) => (
                        <option key={ot} value={ot}>
                          {ot}
                        </option>
                      ))}
                    </select>
                  </label>

                  {ticketOrderType === 'LMT' || ticketOrderType === 'STP_LMT' ? (
                    <label className="flex flex-col gap-1 text-[11.5px]">
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        {t('brokerLive.ticketLimitPrice', { defaultValue: 'Limit Price' })}
                      </span>
                      <input
                        type={privacyBlur ? 'password' : 'number'}
                        step="any"
                        min="0"
                        disabled={privacyBlur}
                        data-testid="broker-ticket-limit-price"
                        value={privacyBlur ? '' : ticketLimitPriceStr}
                        placeholder={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : '215.00'}
                        onChange={(e) => setTicketLimitPriceStr(e.target.value)}
                        className="fv-input !h-8 font-mono-num !text-[12px]"
                      />
                    </label>
                  ) : null}

                  {ticketOrderType === 'STP' || ticketOrderType === 'STP_LMT' ? (
                    <label className="flex flex-col gap-1 text-[11.5px]">
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        {t('brokerLive.ticketStopPrice', { defaultValue: 'Stop Price' })}
                      </span>
                      <input
                        type={privacyBlur ? 'password' : 'number'}
                        step="any"
                        min="0"
                        disabled={privacyBlur}
                        data-testid="broker-ticket-stop-price"
                        value={privacyBlur ? '' : ticketStopPriceStr}
                        placeholder={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : '200.00'}
                        onChange={(e) => setTicketStopPriceStr(e.target.value)}
                        className="fv-input !h-8 font-mono-num !text-[12px]"
                      />
                    </label>
                  ) : null}

                  <label className="flex flex-col gap-1 text-[11.5px]">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('brokerLive.ticketTif', { defaultValue: 'Time in Force' })}
                    </span>
                    <select
                      data-testid="broker-ticket-tif"
                      value={ticketTif}
                      onChange={(e) => setTicketTif(e.target.value as BrokerLiveOrderTif)}
                      className="fv-select !h-8 !text-[12px]"
                    >
                      {BROKER_LIVE_ORDER_TIFS.map((tif) => (
                        <option key={tif} value={tif}>
                          {tif}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {/* What-If Preview Result Card */}
                {brokerOrderWhatIfPreview ? (
                  <div
                    data-testid="broker-whatif-preview-card"
                    className="space-y-1.5 rounded-[6px] border px-3 py-2.5 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)'
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {t('brokerLive.whatIfResultTitle', { defaultValue: 'What-If Impact' })}
                      </span>
                      <Badge tone="accent">
                        {whatIfSourceLabel(brokerOrderWhatIfPreview.source)}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono-num">
                      <div className="flex justify-between gap-1">
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {t('brokerLive.whatIfEstCost', { defaultValue: 'Est. Total' })}
                        </span>
                        <MaskedValue
                          value={formatMoney(
                            brokerOrderWhatIfPreview.estimatedTotalCostMinor,
                            brokerOrderWhatIfPreview.currency
                          )}
                        />
                      </div>
                      <div className="flex justify-between gap-1">
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {t('brokerLive.whatIfCommission', { defaultValue: 'Commission' })}
                        </span>
                        <MaskedValue
                          value={
                            brokerOrderWhatIfPreview.estimatedCommissionMinor !== null
                              ? formatMoney(
                                  brokerOrderWhatIfPreview.estimatedCommissionMinor,
                                  brokerOrderWhatIfPreview.currency
                                )
                              : '--'
                          }
                        />
                      </div>
                      <div className="flex justify-between gap-1">
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {t('brokerLive.whatIfMargin', { defaultValue: 'Margin' })}
                        </span>
                        <MaskedValue
                          value={
                            brokerOrderWhatIfPreview.marginImpactMinor !== null
                              ? formatMoney(
                                  brokerOrderWhatIfPreview.marginImpactMinor,
                                  brokerOrderWhatIfPreview.currency,
                                  { showSign: true }
                                )
                              : '--'
                          }
                        />
                      </div>
                      <div className="flex justify-between gap-1">
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {t('brokerLive.whatIfWeight', { defaultValue: 'Weight' })}
                        </span>
                        {brokerOrderWhatIfPreview.weightImpactStatus !== 'unassessed' &&
                        brokerOrderWhatIfPreview.currentPositionWeightPct !== null &&
                        brokerOrderWhatIfPreview.postTradePositionWeightPct !== null ? (
                          <span className="inline-flex items-center gap-0.5">
                            {brokerOrderWhatIfPreview.currentPositionWeightPct.toFixed(1)}%
                            <ArrowRight size={10} strokeWidth={1.9} />
                            {brokerOrderWhatIfPreview.postTradePositionWeightPct.toFixed(1)}%
                          </span>
                        ) : (
                          <span
                            data-testid="broker-whatif-weight-unassessed"
                            className="inline-flex items-center gap-1"
                            style={{ color: 'var(--status-warn)' }}
                          >
                            <span>--</span>
                            <Badge tone="warn">{t('v1:r73.broker.weightUnassessedBadge')}</Badge>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* Default Order Limit = 0 Read-Only Safety Lock Banner */}
                <div
                  data-testid="broker-readonly-lock-banner"
                  className="flex flex-col gap-2 rounded-[6px] border px-2.5 py-2 text-[11.5px]"
                  style={{
                    backgroundColor: isOrderReadOnlyLocked
                      ? 'var(--status-ok-soft, var(--bg-surface))'
                      : 'var(--status-warn-soft, var(--bg-surface))',
                    borderColor: isOrderReadOnlyLocked
                      ? 'var(--status-ok-border, var(--border-strong))'
                      : 'var(--status-warn-border, var(--border-strong))'
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {isOrderReadOnlyLocked
                          ? t('v1:brokerData.orderLimitLockedBadge', {
                              defaultValue: 'Read-only mode'
                            })
                          : t('v1:brokerData.orderLimitUnlockedBadge', {
                              defaultValue: 'Order Submission Unlocked (2-Step Confirmation Active)'
                            })}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="broker-toggle-readonly-lock-btn"
                      disabled={togglingReadOnlyLock || (isOrderReadOnlyLocked && awaitingReconciliation)}
                      onClick={() => {
                        if (isOrderReadOnlyLocked) {
                          setTicketUnlockConfirmOpen((prev) => !prev)
                        } else {
                          void handleToggleReadOnlyLock(true)
                        }
                      }}
                      className="fv-btn !h-6 !px-2 !text-[11px]"
                    >
                      {isOrderReadOnlyLocked
                        ? t('v1:brokerData.unlockOrdersBtn', { defaultValue: 'Unlock Ordering' })
                        : t('v1:brokerData.relockOrdersBtn', { defaultValue: 'Lock Read-Only' })}
                    </button>
                  </div>

                  {isOrderReadOnlyLocked && ticketUnlockConfirmOpen ? (
                    <div
                      data-testid="broker-ticket-unlock-confirm-panel"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-2 text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--status-warn-border, var(--border-strong))',
                        color: 'var(--ink-primary)'
                      }}
                    >
                      <span>{t('v1:r73.broker.unlockConfirmText')}</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="broker-ticket-cancel-unlock-btn"
                          onClick={() => setTicketUnlockConfirmOpen(false)}
                          className="fv-btn !h-6 !px-2 !text-[11px]"
                        >
                          {t('v1:r73.broker.unlockCancelBtn')}
                        </button>
                        <button
                          type="button"
                          data-testid="broker-ticket-confirm-unlock-btn"
                          disabled={togglingReadOnlyLock || awaitingReconciliation}
                          onClick={() => void handleToggleReadOnlyLock(false)}
                          className="fv-btn fv-btn-primary !h-6 !px-2 !text-[11px]"
                        >
                          {t('v1:r73.broker.unlockConfirmBtn')}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Order Ticket Actions */}
                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    data-testid="broker-whatif-btn"
                    disabled={privacyBlur || !effectiveTicketAccountId || previewingBrokerOrder || submittingBrokerTradeApproval}
                    onClick={() => void handleRunWhatIf()}
                    className="fv-btn"
                  >
                    <Calculator size={13} strokeWidth={1.85} />
                    <span>
                      {previewingBrokerOrder
                        ? t('brokerLive.whatIfLoading', { defaultValue: 'Previewing…' })
                        : t('brokerLive.whatIfBtn', { defaultValue: 'What-If Preview' })}
                    </span>
                  </button>

                  <button
                    type="submit"
                    data-testid="broker-submit-approval-btn"
                    disabled={privacyBlur || !effectiveTicketAccountId || isOrderReadOnlyLocked || submittingBrokerTradeApproval}
                    className="fv-btn fv-btn-primary"
                  >
                    <ShieldCheck size={13.5} strokeWidth={1.9} />
                    <span>
                      {submittingBrokerTradeApproval
                        ? t('brokerLive.submittingApproval', { defaultValue: 'Preparing…' })
                        : t('brokerLive.submitApprovalBtn', {
                            defaultValue: 'Review order'
                          })}
                    </span>
                  </button>
                </div>
              </form>
              )}
            </div>
          </section>

          {/* 10. Official Broker Extended Quotes, K-Line Timeframes & Dual-Broker Option Chain */}
          <section
            data-testid="broker-live-market-workbench"
            className="fv-panel overflow-hidden"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Activity size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <h3
                  className="m-0 text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('v1:brokerData.workbenchTitle', {
                    defaultValue: 'Official Broker Quotes, K-Lines & Option Chain'
                  })}
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="fv-segmented" role="group">
                  {(['schwab', 'ibkr'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      data-testid={`broker-md-provider-${p}`}
                      data-active={marketDataProvider === p ? 'true' : undefined}
                      onClick={() => setMarketDataProvider(p)}
                      className="fv-segmented-btn !h-7 !text-[11.5px]"
                    >
                      {providerShortLabel(p)}
                    </button>
                  ))}
                </div>
                <input
                  type={privacyBlur ? 'password' : 'text'}
                  disabled={privacyBlur}
                  data-testid="broker-md-symbol-input"
                  value={privacyBlur ? '' : marketDataSymbol}
                  onChange={(e) => setMarketDataSymbol(e.target.value.toUpperCase())}
                  placeholder={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : 'NVDA'}
                  className="fv-input !h-7 w-24 font-mono-num !text-[12px]"
                />
                <button
                  type="button"
                  data-testid="broker-md-fetch-btn"
                  disabled={loadingBrokerLiveQuotes || loadingPriceHistory}
                  onClick={() => void handleLoadBrokerMarketData()}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  <RefreshCw
                    size={12}
                    strokeWidth={1.85}
                    className={loadingBrokerLiveQuotes || loadingPriceHistory ? 'fv-spin' : ''}
                  />
                  <span>
                    {t('v1:brokerData.fetchQuoteKlineBtn', { defaultValue: 'Quote & K-Line' })}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="broker-md-chain-btn"
                  disabled={loadingBrokerOptionChain}
                  onClick={() => void handleLoadOptionChain()}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Layers size={12} strokeWidth={1.85} />
                  <span>
                    {t('v1:brokerData.fetchOptionChainBtn', { defaultValue: 'Option Chain' })}
                  </span>
                </button>
              </div>
            </div>

            <div className="space-y-3 p-4">
              {/* Bid/Ask/Extended/Fundamental Quote Strip */}
              {activeBrokerQuote ? (
                <div
                  data-testid="broker-md-quote-strip"
                  className="grid grid-cols-2 gap-2 rounded-[8px] border p-3 font-mono-num text-[11.5px] sm:grid-cols-4 lg:grid-cols-6"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:brokerData.lastPrice', { defaultValue: 'Last' })}
                    </div>
                    <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {activeBrokerQuote.lastPrice !== null ? activeBrokerQuote.lastPrice.toFixed(2) : '--'}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:brokerData.bidAsk', { defaultValue: 'Bid / Ask' })}
                    </div>
                    <div style={{ color: 'var(--ink-primary)' }}>
                      {activeBrokerQuote.bidPrice !== null ? activeBrokerQuote.bidPrice.toFixed(2) : '--'} /{' '}
                      {activeBrokerQuote.askPrice !== null ? activeBrokerQuote.askPrice.toFixed(2) : '--'}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:brokerData.extendedPrice', { defaultValue: 'Extended' })}
                    </div>
                    <div style={{ color: 'var(--ink-primary)' }}>
                      {activeBrokerQuote.afterHoursPrice !== undefined && activeBrokerQuote.afterHoursPrice !== null
                        ? activeBrokerQuote.afterHoursPrice.toFixed(2)
                        : activeBrokerQuote.preMarketPrice !== undefined && activeBrokerQuote.preMarketPrice !== null
                          ? activeBrokerQuote.preMarketPrice.toFixed(2)
                          : '--'}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:brokerData.peRatio', { defaultValue: 'P/E' })}
                    </div>
                    <div style={{ color: 'var(--ink-primary)' }}>
                      {activeBrokerQuote.peRatio !== undefined && activeBrokerQuote.peRatio !== null
                        ? activeBrokerQuote.peRatio.toFixed(2)
                        : '--'}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:brokerData.week52Range', { defaultValue: '52W L / H' })}
                    </div>
                    <div style={{ color: 'var(--ink-primary)' }}>
                      {activeBrokerQuote.week52Low !== undefined && activeBrokerQuote.week52Low !== null
                        ? activeBrokerQuote.week52Low.toFixed(2)
                        : '--'}{' '}
                      -{' '}
                      {activeBrokerQuote.week52High !== undefined && activeBrokerQuote.week52High !== null
                        ? activeBrokerQuote.week52High.toFixed(2)
                        : '--'}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>
                      {t('v1:brokerData.divYield', { defaultValue: 'Div Yield' })}
                    </div>
                    <div style={{ color: 'var(--ink-primary)' }}>
                      {activeBrokerQuote.divYield !== undefined && activeBrokerQuote.divYield !== null
                        ? `${activeBrokerQuote.divYield.toFixed(2)}%`
                        : '--'}
                    </div>
                  </div>
                </div>
              ) : null}

              {/* K-Line Timeframe Selector (1m / 5m / 15m / 30m / 1D / 1W / 1M) */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="fv-segmented flex-wrap" role="group">
                  {BROKER_PRICE_HISTORY_INTERVALS.map((iv) => (
                    <button
                      key={iv}
                      type="button"
                      data-testid={`broker-kline-interval-${iv}`}
                      data-active={klineInterval === iv ? 'true' : undefined}
                      onClick={() => void handleLoadBrokerMarketData(iv)}
                      className="fv-segmented-btn font-mono-num !h-6 !px-2 !text-[11px]"
                    >
                      {iv.toUpperCase()}
                    </button>
                  ))}
                </div>
                {priceHistory ? (
                  <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {priceHistory.symbol} · {priceHistory.interval.toUpperCase()} ·{' '}
                    {t('v1:brokerData.barsCount', {
                      count: priceHistory.bars.length,
                      defaultValue: '{{count}} bars'
                    })}
                  </span>
                ) : null}
              </div>

              {priceHistory && priceHistory.bars.length > 0 ? (() => {
                const bars = priceHistory.bars.slice(-120)
                const W = 780
                const H = 220
                const padL = 12
                const padR = 62
                const topP = 12
                const botP = 158
                const topV = 168
                const botV = 206
                const plotW = W - padL - padR
                let minP = Infinity
                let maxP = -Infinity
                let maxV = 0
                for (const b of bars) {
                  if (b.low < minP) minP = b.low
                  if (b.high > maxP) maxP = b.high
                  if (b.volume > maxV) maxV = b.volume
                }
                const spread = maxP - minP
                const pMin = Math.max(0, minP - (spread > 0 ? spread * 0.08 : 0.5))
                const pMax = maxP + (spread > 0 ? spread * 0.08 : 0.5)
                const step = plotW / Math.max(bars.length, 1)
                const cw = Math.max(2, Math.min(10, step * 0.64))
                const xAt = (i: number) => padL + step * (i + 0.5)
                const yAt = (v: number) => topP + ((pMax - v) / Math.max(pMax - pMin, 1e-6)) * (botP - topP)
                const latestBar = bars[bars.length - 1]
                return (
                  <div
                    data-testid="broker-kline-summary"
                    className="space-y-2 rounded-[8px] border p-3"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-[11px] tabular-nums">
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {t('v1:r7.kline.liveChartTitle')} · {latestBar.time}
                      </span>
                      <div className="flex flex-wrap items-center gap-2.5" style={{ color: 'var(--ink-secondary)' }}>
                        <span>O {latestBar.open.toFixed(2)}</span>
                        <span>H {latestBar.high.toFixed(2)}</span>
                        <span>L {latestBar.low.toFixed(2)}</span>
                        <span style={{ color: latestBar.close >= latestBar.open ? 'var(--pnl-up)' : 'var(--pnl-down)' }}>
                          C {latestBar.close.toFixed(2)}
                        </span>
                        <span>V {Math.round(latestBar.volume).toLocaleString()}</span>
                      </div>
                    </div>
                    <svg
                      data-testid="broker-kline-svg"
                      viewBox={`0 0 ${W} ${H}`}
                      className="block h-[210px] w-full select-none"
                    >
                      {[0, 0.5, 1].map((frac) => {
                        const y = topP + frac * (botP - topP)
                        const val = pMax - frac * (pMax - pMin)
                        return (
                          <g key={`bg-${frac}`}>
                            <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="var(--border-hairline)" strokeDasharray="3 3" />
                            <text x={W - padR + 6} y={y + 3.5} fontSize="10" fill="var(--ink-muted)" fontFamily="var(--font-mono)">
                              {val.toFixed(2)}
                            </text>
                          </g>
                        )
                      })}
                      {bars.map((bar, i) => {
                        const x = xAt(i)
                        const isUp = bar.close >= bar.open
                        const col = isUp ? 'var(--pnl-up)' : 'var(--pnl-down)'
                        const yH = yAt(bar.high)
                        const yL = yAt(bar.low)
                        const yO = yAt(bar.open)
                        const yC = yAt(bar.close)
                        const vh = maxV > 0 ? Math.max(1, (bar.volume / maxV) * (botV - topV)) : 0
                        return (
                          <g key={`bc-${bar.timestampMs}-${i}`}>
                            <line x1={x} x2={x} y1={yH} y2={yL} stroke={col} strokeWidth={1.1} />
                            <rect
                              x={x - cw / 2}
                              y={Math.min(yO, yC)}
                              width={cw}
                              height={Math.max(1.5, Math.abs(yC - yO))}
                              fill={col}
                              rx={0.6}
                            />
                            {vh > 0 ? (
                              <rect
                                x={x - cw / 2}
                                y={botV - vh}
                                width={cw}
                                height={vh}
                                fill={col}
                                fillOpacity={0.42}
                              />
                            ) : null}
                          </g>
                        )
                      })}
                    </svg>
                  </div>
                )
              })() : null}

              {/* Live Option Chain Preview (Both Schwab & IBKR) */}
              {brokerOptionChain ? (
                <div
                  data-testid="broker-option-chain-table"
                  className="space-y-1.5 rounded-[6px] border p-3"
                  style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {brokerOptionChain.underlyingSymbol} ({providerShortLabel(brokerOptionChain.provider)})
                    </span>
                    <span className="font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                      {brokerOptionChain.expirations.slice(0, 3).join(' · ')}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left font-mono-num text-[11px] tabular-nums">
                      <thead>
                        <tr className="border-b" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                          <th className="px-2 py-1">{t('v1:brokerData.optColType', { defaultValue: 'Type' })}</th>
                          <th className="px-2 py-1">{t('v1:brokerData.optColExp', { defaultValue: 'Expiry' })}</th>
                          <th className="px-2 py-1 text-right">{t('v1:brokerData.optColStrike', { defaultValue: 'Strike' })}</th>
                          <th className="px-2 py-1 text-right">{t('v1:brokerData.optColBidAsk', { defaultValue: 'Bid/Ask' })}</th>
                          <th className="px-2 py-1 text-right">{t('v1:brokerData.optColIv', { defaultValue: 'IV' })}</th>
                          <th className="px-2 py-1 text-right">Δ</th>
                          <th className="px-2 py-1 text-right">Θ</th>
                          <th className="px-2 py-1 text-right">{t('v1:brokerData.optColOi', { defaultValue: 'OI' })}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...brokerOptionChain.calls.slice(0, 4), ...brokerOptionChain.puts.slice(0, 4)].map((c) => (
                          <tr key={c.contractSymbol} className="fv-table-row">
                            <td className="px-2 py-1">{c.putCall}</td>
                            <td className="px-2 py-1">{c.expirationDate}</td>
                            <td className="px-2 py-1 text-right">{c.strike.toFixed(2)}</td>
                            <td className="px-2 py-1 text-right">
                              {c.bid !== null ? c.bid.toFixed(2) : '--'}/{c.ask !== null ? c.ask.toFixed(2) : '--'}
                            </td>
                            <td className="px-2 py-1 text-right">
                              {c.impliedVolatility !== null ? `${(c.impliedVolatility * 100).toFixed(1)}%` : '--'}
                            </td>
                            <td className="px-2 py-1 text-right">{c.delta !== null ? c.delta.toFixed(3) : '--'}</td>
                            <td className="px-2 py-1 text-right">{c.theta !== null ? c.theta.toFixed(3) : '--'}</td>
                            <td className="px-2 py-1 text-right">{c.openInterest ?? '--'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </div>
          </section>
        </>
      ) : null}

      {/* User-Controllable Broker Readable API Data Scope Matrix (Schwab + IBKR Gateway + IBKR Flex) */}
      <BrokerReadableScopesPanel />
    </div>
  )
}
