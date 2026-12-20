import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, useLedgerText } from '@renderer/i18n'
import {
  AlertTriangle,
  ArrowUpDown,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit3,
  History,
  Layers,
  LineChart,
  List,
  Lock,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanText,
  Search,
  SlidersHorizontal,
  Split,
  Trash2,
  Undo2,
  X
} from 'lucide-react'
import {
  ASSET_CLASSES,
  CURRENCIES,
  MARKETS,
  PRICE_UNITS,
  isNonInvestmentAssetClass,
  type AccountRecord,
  type AssetClass,
  type ComputedPosition,
  type CurrencyCode,
  type LedgerEventWithEntries,
  type Market,
  type OcrWatchlistCandidate,
  type PendingFundSubscriptionItem,
  type PriceUnit,
  type ResolvedInstrumentMatch,
  type TimeMachineHoldingItem
} from '@shared/types/domain'
import {
  FX_SCALE,
  QTY_SCALE,
  convertMinorCurrency,
  fromScaledPrice,
  fromScaledQty,
  toMinorUnits,
  toScaledPrice,
  toScaledQty
} from '@shared/engine/money'
import {
  HOT_QDII_ESTIMATE_FUNDS
} from '@shared/engine/marketIntelligencePack'
import {
  aggregateFundHoldingsAcrossAccounts
} from '@shared/engine/valuationCalibrationEngine'
import { getAssetClassLabels, getMarketLabels } from '@shared/engine/riskExposure'
import { coreResources, formatDate, formatPercent, formatPrice, tShared } from '@shared/i18n/core'
import type { ViewSlotProps } from '../App'
import { Badge } from '../components/common/Badge'
import { formatQuoteFreshnessLabel } from '@shared/engine/quoteFreshness'
import { PendingOrderCheckBanner } from '../components/v191/PendingOrderCheckBanner'
import { Dialog } from '../components/common/Dialog'
import { EmptyState } from '../components/common/EmptyState'
import { MaskedNumberInput } from '../components/common/MaskedNumberInput'
import { MaskedValue } from '../components/common/MaskedValue'
import { AccountModal } from '../components/modals/AccountModal'
import { StockSplitModal } from '../components/modals/StockSplitModal'
import { ReconciliationLockPanel } from '../components/v7/ReconciliationLockPanel'
import { RiskExposureBar } from '../components/v7/RiskExposureBar'
import { BrokerLiveHubPanel } from '../components/v191/BrokerLiveHubPanel'
import { MarketRadarPanel } from '../components/wavec/MarketRadarPanel'
import {
  QdiiReferenceBanner,
  type QdiiReferenceEstimate
} from '../components/wavec/QdiiReferenceBanner'
import {
  type FundWithDisclosures
} from '../components/wavec/FundOverlapAndDiscoveryPanel'
import {
  BatchOcrReconcileModal,
  classifyOcrSymbolInstrument,
  type BatchOcrCommitPayload,
  type OcrExtractedRow
} from '../components/wavec/BatchOcrReconcileModal'
import { type PublicKlineTarget } from '../components/wavec/PublicQuoteAndKlineWorkbench'
import { useVirtualRows } from '../hooks/useVirtualRows'
import { useAppStore } from '../stores/useAppStore'

const HoldingsInsightsBoard = lazy(() =>
  import('../components/holdings/HoldingsInsightsBoard').then((m) => ({
    default: m.HoldingsInsightsBoard
  }))
)
const LookthroughPanel = lazy(() =>
  import('../components/v4/LookthroughPanel').then((m) => ({ default: m.LookthroughPanel }))
)
const TaxonomyManagerPanel = lazy(() =>
  import('../components/v4/TaxonomyManagerPanel').then((m) => ({ default: m.TaxonomyManagerPanel }))
)
const WatchlistPanel = lazy(() =>
  import('../components/v4/WatchlistPanel').then((m) => ({ default: m.WatchlistPanel }))
)
const ActivitiesExplorerPanel = lazy(() =>
  import('../components/v19/ActivitiesExplorerPanel').then((m) => ({
    default: m.ActivitiesExplorerPanel
  }))
)
const FundOverlapAndDiscoveryPanel = lazy(() =>
  import('../components/wavec/FundOverlapAndDiscoveryPanel').then((m) => ({
    default: m.FundOverlapAndDiscoveryPanel
  }))
)
const PublicQuoteAndKlineWorkbench = lazy(() =>
  import('../components/wavec/PublicQuoteAndKlineWorkbench').then((m) => ({
    default: m.PublicQuoteAndKlineWorkbench
  }))
)
const PortfolioCompositionPanel = lazy(() =>
  import('../components/holdings/PortfolioCompositionPanel').then((m) => ({
    default: m.PortfolioCompositionPanel
  }))
)
const StrategyTagsPanel = lazy(() =>
  import('../components/v14/StrategyTagsPanel').then((m) => ({ default: m.StrategyTagsPanel }))
)

type HoldingsTab =
  | 'positions'
  | 'composition'
  | 'strategy_tags'
  | 'market_kline'
  | 'market_radar'
  | 'broker_live'
  | 'activities'
  | 'insights'
  | 'accounts'
  | 'watchlist'
  | 'taxonomy'
  | 'lookthrough'
type SortField = 'value' | 'pnl' | 'returnRatio' | 'name'

const SPLITTABLE_ASSET_CLASSES = new Set<AssetClass>([
  'equity_cn',
  'equity_hk',
  'equity_us',
  'equity_global',
  'etf',
  'crypto'
])

function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function offsetDaysIso(daysAgo: number): string {
  const dt = new Date()
  dt.setDate(dt.getDate() - daysAgo)
  const y = dt.getFullYear()
  const m = String(dt.getMonth() + 1).padStart(2, '0')
  const d = String(dt.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function startOfYearIso(): string {
  const now = new Date()
  return `${now.getFullYear()}-01-01`
}

/**
 * Formats scaled unit prices cleanly with thousands separators and bounded decimals (2..4)
 * while leaving holding quantities untouched at exact satoshi precision via fromScaledQty.
 */
function formatUnitPriceReadable(scaledPrice: number): string {
  const raw = fromScaledPrice(scaledPrice, 2)
  const [intPart, fracPart] = raw.split('.')
  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (!fracPart) return groupedInt
  const trimmedFrac = fracPart.length > 4 ? fracPart.slice(0, 4).replace(/0+$/, '') : fracPart
  const finalFrac = trimmedFrac.length < 2 ? trimmedFrac.padEnd(2, '0') : trimmedFrac
  return `${groupedInt}.${finalFrac}`
}

export interface PortfolioQdiiLiveContext {
  liveUsQuotesBySymbol: Readonly<Record<string, { price: number; changeBps: number; changePct: number }>>
  usdCnyChangeBps: number | null
  asOfBeijingTime: string
}

/**
 * Round 5 Batch 1 (P0-01): Builds honest portfolio QDII/OTC fund reference estimates by:
 * 1. Aggregating cross-account shares for the same fund+currency (never duplicating or capping!).
 * 2. Matching real Top-10 disclosures (user/DB disclosures first, then curated catalog) with live quotes.
 * 3. Using real USD/CNY FX change (rejecting missing FX honestly — NEVER hardcoding 0 or 65% coverage!).
 */
export function buildPortfolioQdiiEstimates(params: {
  positions: readonly ComputedPosition[]
  fundDisclosures: ReadonlyArray<{
    fundSymbol: string
    fundName: string
    disclosedAt: string
    holdings: ReadonlyArray<{ underlyingSymbol: string; underlyingName: string; weightBps: number }>
  }>
  liveContext: PortfolioQdiiLiveContext | null
  formatName: (raw: string) => string
}): QdiiReferenceEstimate[] {
  const fundPositions = params.positions.filter(
    (p) =>
      (p.asset.market === 'CN_OTC_FUND' || p.asset.assetClass === 'mutual_fund') &&
      p.quantityScaled > 0
  )
  if (fundPositions.length === 0) return []

  // 1. Aggregate holdings across multiple accounts via canonical BigInt engine (zero caps)
  const aggregatedFunds = aggregateFundHoldingsAcrossAccounts(
    fundPositions.map((pos) => ({
      accountId: pos.accountId,
      assetId: pos.assetId,
      fundCode: pos.asset.symbol,
      fundName: params.formatName(pos.asset.name),
      market: pos.asset.market,
      currency: pos.asset.currency,
      quantityScaled: pos.quantityScaled,
      costBasisNativeMinor: pos.costBasisMinor,
      officialNavScaled: pos.marketPriceScaled ?? pos.avgCostUnitPriceScaled,
      officialNavDate: pos.navDate
    }))
  )

  const valueMetaByKey = new Map<
    string,
    {
      totalValueBaseMinor: number
      totalCostBaseMinor: number
      totalPnlBaseMinor: number
      missingPrice: boolean
      missingFx: boolean
    }
  >()
  for (const pos of fundPositions) {
    const key = `${pos.asset.symbol.trim().toUpperCase()}:DEFAULT:${pos.asset.currency}`
    const prev = valueMetaByKey.get(key)
    if (!prev) {
      valueMetaByKey.set(key, {
        totalValueBaseMinor: pos.marketValueBaseMinor ?? 0,
        totalCostBaseMinor: pos.costBasisBaseMinor,
        totalPnlBaseMinor: pos.totalNetPnlBaseMinor,
        missingPrice: pos.missingPrice,
        missingFx: pos.missingFx
      })
    } else {
      prev.totalValueBaseMinor += pos.marketValueBaseMinor ?? 0
      prev.totalCostBaseMinor += pos.costBasisBaseMinor
      prev.totalPnlBaseMinor += pos.totalNetPnlBaseMinor
      prev.missingPrice = prev.missingPrice || pos.missingPrice
      prev.missingFx = prev.missingFx || pos.missingFx
    }
  }

  const grouped = aggregatedFunds.map((agg) => {
    const meta = valueMetaByKey.get(agg.aggregationKey) ?? {
      totalValueBaseMinor: 0,
      totalCostBaseMinor: 0,
      totalPnlBaseMinor: 0,
      missingPrice: true,
      missingFx: false
    }
    return {
      fundCode: agg.fundCode,
      fundName: agg.fundName,
      currency: agg.currency,
      accountIds: new Set(agg.accountIds),
      totalValueBaseMinor: meta.totalValueBaseMinor,
      totalCostBaseMinor: meta.totalCostBaseMinor,
      totalPnlBaseMinor: meta.totalPnlBaseMinor,
      latestNavScaled: agg.officialNavScaled ?? 0,
      missingPrice: meta.missingPrice,
      missingFx: meta.missingFx
    }
  })

  const disclosureByCode = new Map(
    params.fundDisclosures.map((fd) => [fd.fundSymbol.trim().toUpperCase(), fd])
  )
  const catalogByCode = new Map(
    HOT_QDII_ESTIMATE_FUNDS.map((f) => [f.fundCode.trim().toUpperCase(), f])
  )
  const liveQuotes = params.liveContext?.liveUsQuotesBySymbol ?? {}
  const liveUsdCnyChangeBps = params.liveContext?.usdCnyChangeBps ?? null
  const asOfBeijingTime =
    params.liveContext?.asOfBeijingTime ??
    new Date().toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })

  const out: QdiiReferenceEstimate[] = []
  for (const grp of grouped) {
    const isUsdShare = grp.currency === 'USD'
    const userDisc = disclosureByCode.get(grp.fundCode)
    const catalogFund = catalogByCode.get(grp.fundCode)
    const basket = userDisc
      ? userDisc.holdings.map((h) => ({
          symbol: h.underlyingSymbol.trim().toUpperCase(),
          weightBps: h.weightBps
        }))
      : catalogFund
        ? catalogFund.topHoldings.map((h) => ({
            symbol: h.symbol.trim().toUpperCase(),
            weightBps: h.weightBps
          }))
        : []
    const disclosureDate = userDisc?.disclosedAt ?? (catalogFund ? '2026-09-30' : '')

    const holdingReturnBps =
      grp.totalCostBaseMinor > 0
        ? Math.round((grp.totalPnlBaseMinor / grp.totalCostBaseMinor) * 10_000)
        : 0

    // Reject honestly when Top-10 disclosure is missing, FX is missing, or live quotes are absent
    if (basket.length === 0) {
      out.push({
        fundCode: grp.fundCode,
        fundName: grp.fundName,
        quoteKind: 'reference_estimate',
        isOfficialNav: false,
        session: 'intraday',
        estimatedNavScaled: grp.latestNavScaled,
        prevOfficialNavScaled: grp.latestNavScaled,
        estimatedChangeBps: 0,
        estimatedHoldingPnlMinor: 0,
        holdingReturnBps,
        ytdReturnBps: catalogFund?.defaultYtdReturnBps ?? 0,
        coverageBps: 0,
        disclosureDate: disclosureDate || '--',
        fxPair: isUsdShare ? 'USD/USD' : 'USD/CNY',
        fxChangeBps: 0,
        asOfBeijingTime,
        officialNavStatus: grp.missingPrice ? 'pending' : 'updated',
        holdingValueMinor: grp.totalValueBaseMinor,
        isUsdShare,
        aggregatedAccountCount: grp.accountIds.size,
        dataQuality: 'UNAVAILABLE',
        unavailableReason: 'MISSING_DISCLOSURE'
      })
      continue
    }

    if (grp.missingFx || (!isUsdShare && liveUsdCnyChangeBps === null)) {
      out.push({
        fundCode: grp.fundCode,
        fundName: grp.fundName,
        quoteKind: 'reference_estimate',
        isOfficialNav: false,
        session: 'intraday',
        estimatedNavScaled: grp.latestNavScaled,
        prevOfficialNavScaled: grp.latestNavScaled,
        estimatedChangeBps: 0,
        estimatedHoldingPnlMinor: 0,
        holdingReturnBps,
        ytdReturnBps: catalogFund?.defaultYtdReturnBps ?? 0,
        coverageBps: 0,
        disclosureDate,
        fxPair: isUsdShare ? 'USD/USD' : 'USD/CNY',
        fxChangeBps: 0,
        asOfBeijingTime,
        officialNavStatus: grp.missingPrice ? 'pending' : 'updated',
        holdingValueMinor: grp.totalValueBaseMinor,
        isUsdShare,
        aggregatedAccountCount: grp.accountIds.size,
        dataQuality: 'UNAVAILABLE',
        unavailableReason: 'MISSING_FX_RATE'
      })
      continue
    }

    let quotedWeightBps = 0
    let weightedMove = 0
    for (const item of basket) {
      const q = liveQuotes[item.symbol]
      if (!q || !Number.isFinite(q.changeBps) || item.weightBps <= 0) continue
      quotedWeightBps += item.weightBps
      weightedMove += item.weightBps * q.changeBps
    }

    if (quotedWeightBps <= 0) {
      out.push({
        fundCode: grp.fundCode,
        fundName: grp.fundName,
        quoteKind: 'reference_estimate',
        isOfficialNav: false,
        session: 'intraday',
        estimatedNavScaled: grp.latestNavScaled,
        prevOfficialNavScaled: grp.latestNavScaled,
        estimatedChangeBps: 0,
        estimatedHoldingPnlMinor: 0,
        holdingReturnBps,
        ytdReturnBps: catalogFund?.defaultYtdReturnBps ?? 0,
        coverageBps: 0,
        disclosureDate,
        fxPair: isUsdShare ? 'USD/USD' : 'USD/CNY',
        fxChangeBps: isUsdShare ? 0 : (liveUsdCnyChangeBps ?? 0),
        asOfBeijingTime,
        officialNavStatus: grp.missingPrice ? 'pending' : 'updated',
        holdingValueMinor: grp.totalValueBaseMinor,
        isUsdShare,
        aggregatedAccountCount: grp.accountIds.size,
        dataQuality: 'UNAVAILABLE',
        unavailableReason: 'MISSING_CONSTITUENT_QUOTES'
      })
      continue
    }

    const coverageBps = Math.min(10_000, Math.round(quotedWeightBps))
    const equityChangeBps = weightedMove / quotedWeightBps
    const fxChangeBps = isUsdShare ? 0 : (liveUsdCnyChangeBps ?? 0)
    const combinedBps = Math.round(
      ((1 + equityChangeBps / 10_000) * (1 + fxChangeBps / 10_000) - 1) * 10_000
    )
    const estimatedNavScaled =
      grp.latestNavScaled > 0
        ? Math.max(0, Math.round(grp.latestNavScaled * (1 + combinedBps / 10_000)))
        : 0
    const estimatedHoldingPnlMinor =
      grp.totalValueBaseMinor > 0
        ? Math.round((grp.totalValueBaseMinor * combinedBps) / 10_000)
        : 0

    out.push({
      fundCode: grp.fundCode,
      fundName: grp.fundName,
      quoteKind: 'reference_estimate',
      isOfficialNav: false,
      session: 'intraday',
      estimatedNavScaled,
      prevOfficialNavScaled: grp.latestNavScaled,
      estimatedChangeBps: combinedBps,
      estimatedHoldingPnlMinor,
      holdingReturnBps,
      ytdReturnBps: catalogFund?.defaultYtdReturnBps ?? 0,
      coverageBps,
      disclosureDate,
      fxPair: isUsdShare ? 'USD/USD' : 'USD/CNY',
      fxChangeBps,
      asOfBeijingTime,
      officialNavStatus: grp.missingPrice ? 'pending' : 'updated',
      holdingValueMinor: grp.totalValueBaseMinor,
      isUsdShare,
      aggregatedAccountCount: grp.accountIds.size,
      dataQuality: coverageBps < 3000 ? 'PARTIAL' : 'REALTIME_ESTIMATE',
      unavailableReason: null
    })
  }

  return out
}

export interface HoldingsViewProps extends ViewSlotProps {
  initialTab?: HoldingsTab
  initialPositionsViewMode?: 'flat' | 'grouped'
  initialCollapsedGroups?: AssetClass[]
  initialOcrPanelOpen?: boolean
  initialOcrRawText?: string
  initialOcrCandidates?: OcrWatchlistCandidate[]
  initialOcrPreviewText?: string | null
  initialOcrPreviewToken?: string | null
  initialResolverQuery?: string
  initialResolverCandidates?: ResolvedInstrumentMatch[]
  initialQuickWatchDialogOpen?: boolean
  initialQuickWatchCandidate?: ResolvedInstrumentMatch | null
}

export function HoldingsView({
  viewScope,
  groupScopeKey,
  displayCurrency,
  initialTab = 'positions',
  initialPositionsViewMode = 'flat',
  initialCollapsedGroups = [],
  initialOcrPanelOpen = false,
  initialOcrRawText = '',
  initialOcrCandidates = [],
  initialOcrPreviewText,
  initialOcrPreviewToken = null,
  initialResolverQuery = '',
  initialResolverCandidates = [],
  initialQuickWatchDialogOpen = false,
  initialQuickWatchCandidate = null
}: HoldingsViewProps) {
  const { t } = useTranslation('holdings')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const marketLabels = useMemo(() => getMarketLabels(locale), [locale])
  const classLabels = useMemo(() => getAssetClassLabels(locale), [locale])
  const overview = useAppStore((s) => s.overview)
  const accounts = useAppStore((s) => s.accounts)
  const assets = useAppStore((s) => s.assets)
  const positions = useAppStore((s) => s.positions)
  const pendingFundSubscriptions = useAppStore((s) => s.pendingFundSubscriptions)
  const cashBalances = useAppStore((s) => s.cashBalances)
  const fxRates = useAppStore((s) => s.fxRates)
  const settings = useAppStore((s) => s.settings)
  const fundDisclosures = useAppStore((s) => s.fundDisclosures)
  const uiPreferences = useAppStore((s) => s.uiPreferences)
  const updateUiPreferences = useAppStore((s) => s.updateUiPreferences)
  const pickAndParseOcrImage = useAppStore((s) => s.pickAndParseOcrImage)
  const timeMachineHoldings = useAppStore((s) => s.timeMachineHoldings)
  const loadingTimeMachine = useAppStore((s) => s.loadingTimeMachine)
  const loadHoldingsAsOfDate = useAppStore((s) => s.loadHoldingsAsOfDate)
  const clearTimeMachineHoldings = useAppStore((s) => s.clearTimeMachineHoldings)
  const uiExperienceMode = useAppStore((s) => s.uiExperienceMode)
  const isSimpleMode = uiExperienceMode !== 'pro'
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const importOcrWatchlistText = useAppStore((s) => s.importOcrWatchlistText)
  const resolveInstrumentQuery = useAppStore((s) => s.resolveInstrumentQuery)
  const addWatchlistItem = useAppStore((s) => s.addWatchlistItem)
  const loadWatchlistNextActions = useAppStore((s) => s.loadWatchlistNextActions)
  const openModal = useAppStore((s) => s.openModal)
  const openAssetReviewDrawer = useAppStore((s) => s.openAssetReviewDrawer)
  const pushToast = useAppStore((s) => s.pushToast)
  const pendingViewTab = useAppStore((s) => s.pendingViewTab)
  const consumePendingViewTab = useAppStore((s) => s.consumePendingViewTab)
  const activeProfile = useAppStore((s) => s.activeProfile)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const getBrokerLiveConfig = useAppStore((s) => s.getBrokerLiveConfig)

  useEffect(() => {
    void getBrokerLiveConfig()
  }, [getBrokerLiveConfig, activeProfile, ledgerGeneration])

  const [activeTab, setActiveTab] = useState<HoldingsTab>(() => {
    if (pendingViewTab?.view === 'holdings') {
      const target = pendingViewTab.tab
      if (
        target === 'positions' ||
        target === 'composition' ||
        target === 'market_kline' ||
        target === 'market_radar' ||
        target === 'broker_live' ||
        target === 'activities' ||
        target === 'insights' ||
        target === 'accounts' ||
        target === 'watchlist' ||
        target === 'taxonomy' ||
        target === 'lookthrough'
      ) {
        return target
      }
      if (target === 'quotes' || target === 'overview') return 'positions'
    }
    return initialTab
  })
  const [klineTarget, setKlineTarget] = useState<PublicKlineTarget | null>(null)
  const [hotQdiiEstimates, setHotQdiiEstimates] = useState<QdiiReferenceEstimate[]>([])
  const [qdiiLiveContext, setQdiiLiveContext] = useState<PortfolioQdiiLiveContext | null>(null)
  const [moreTabsOpen, setMoreTabsOpen] = useState(false)
  const moreTabsRef = useRef<HTMLDivElement | null>(null)
  const [openRowMenu, setOpenRowMenu] = useState<{
    assetId: string
    top: number
    right: number
    openUpward: boolean
  } | null>(null)
  const rowMenuRef = useRef<HTMLDivElement | null>(null)

  const isSecondaryTabActive =
    activeTab === 'watchlist' || activeTab === 'taxonomy' || activeTab === 'lookthrough'
  const collapseSecondaryTabs = isSimpleMode && !isSecondaryTabActive

  useEffect(() => {
    if (!collapseSecondaryTabs) {
      setMoreTabsOpen(false)
    }
  }, [collapseSecondaryTabs])

  useEffect(() => {
    if (!moreTabsOpen) return
    const handleOutsideClick = (event: MouseEvent) => {
      if (moreTabsRef.current && !moreTabsRef.current.contains(event.target as Node)) {
        setMoreTabsOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreTabsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleOutsideClick)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [moreTabsOpen])

  useEffect(() => {
    setOpenRowMenu(null)
  }, [activeTab])

  useEffect(() => {
    if (!openRowMenu) return
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (rowMenuRef.current && target && rowMenuRef.current.contains(target)) {
        return
      }
      if (target?.closest('[data-holding-row-menu-trigger="true"]')) {
        return
      }
      setOpenRowMenu(null)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenRowMenu(null)
      }
    }
    const handleDismiss = () => setOpenRowMenu(null)
    document.addEventListener('mousedown', handleOutsideClick)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', handleDismiss)
    window.addEventListener('scroll', handleDismiss, true)
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('resize', handleDismiss)
      window.removeEventListener('scroll', handleDismiss, true)
    }
  }, [openRowMenu])

  useEffect(() => {
    if (pendingViewTab?.view !== 'holdings') return
    const target = pendingViewTab.tab
    if (
      target === 'positions' ||
      target === 'composition' ||
      target === 'market_kline' ||
      target === 'market_radar' ||
      target === 'broker_live' ||
      target === 'activities' ||
      target === 'insights' ||
      target === 'accounts' ||
      target === 'watchlist' ||
      target === 'taxonomy' ||
      target === 'lookthrough'
    ) {
      setActiveTab(target)
    } else if (target === 'quotes' || target === 'overview') {
      setActiveTab('positions')
    }
    consumePendingViewTab()
  }, [consumePendingViewTab, pendingViewTab])

  const hasFundHoldingForQdiiBanner = useMemo(
    () =>
      positions.some(
        (p) => p.asset.market === 'CN_OTC_FUND' || p.asset.assetClass === 'mutual_fund'
      ),
    [positions]
  )

  useEffect(() => {
    if (activeTab !== 'positions' || !hasFundHoldingForQdiiBanner || qdiiLiveContext !== null) {
      return
    }
    const bridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    if (!bridge || typeof bridge.getMarketRadarSnapshot !== 'function') return
    let cancelled = false
    void bridge
      .getMarketRadarSnapshot({ sessionMode: 'current' })
      .then((res) => {
        if (!cancelled && res && res.ok) {
          if (Array.isArray(res.data.hotQdiiEstimates)) {
            setHotQdiiEstimates(res.data.hotQdiiEstimates)
          }
          setQdiiLiveContext({
            liveUsQuotesBySymbol: res.data.liveUsQuotesBySymbol ?? {},
            usdCnyChangeBps: res.data.usdCnyFx?.changeBps ?? null,
            asOfBeijingTime: new Date().toLocaleTimeString('en-GB', {
              timeZone: 'Asia/Shanghai',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false
            })
          })
        }
      })
      .catch(() => {
        // Offline / best-effort: banner honestly reports missing live quotes without fabricating 0% moves.
      })
    return () => {
      cancelled = true
    }
  }, [activeTab, hasFundHoldingForQdiiBanner, qdiiLiveContext])

  const portfolioQdiiEstimates = useMemo(
    () =>
      buildPortfolioQdiiEstimates({
        positions,
        fundDisclosures,
        liveContext: qdiiLiveContext,
        formatName: ledgerText
      }),
    [fundDisclosures, ledgerText, positions, qdiiLiveContext]
  )
  const [showOcrPanel, setShowOcrPanel] = useState(initialOcrPanelOpen)
  const [ocrRawText, setOcrRawText] = useState(initialOcrRawText)
  const [ocrCandidates, setOcrCandidates] = useState<OcrWatchlistCandidate[]>(initialOcrCandidates)
  const [ocrPreviewText, setOcrPreviewText] = useState<string | null>(() =>
    initialOcrPreviewText !== undefined
      ? initialOcrPreviewText
      : initialOcrCandidates.length > 0
        ? initialOcrRawText.trim()
        : null
  )
  const [ocrPreviewToken, setOcrPreviewToken] = useState<string | null>(initialOcrPreviewToken)
  const [ocrExtracting, setOcrExtracting] = useState(false)
  const [ocrCommitting, setOcrCommitting] = useState(false)
  const [resolverQuery, setResolverQuery] = useState(initialResolverQuery)
  const [resolverCandidates, setResolverCandidates] = useState<ResolvedInstrumentMatch[]>(
    initialResolverCandidates
  )
  const [resolvingQuery, setResolvingQuery] = useState(false)
  const [resolverSearched, setResolverSearched] = useState(
    () => initialResolverQuery.trim().length > 0 && initialResolverCandidates.length === 0
  )
  const resolverSeqRef = useRef(0)
  const resolverInitRef = useRef(true)

  // Quick-Add Watchlist Dialog pre-filled from Bilingual Name/Symbol Resolver
  const [showQuickWatchDialog, setShowQuickWatchDialog] = useState(initialQuickWatchDialogOpen)
  const [quickWatchSymbol, setQuickWatchSymbol] = useState(
    () => initialQuickWatchCandidate?.symbol ?? ''
  )
  const [quickWatchName, setQuickWatchName] = useState(() =>
    initialQuickWatchCandidate
      ? locale === 'en' && initialQuickWatchCandidate.nameEn
        ? initialQuickWatchCandidate.nameEn
        : initialQuickWatchCandidate.name
      : ''
  )
  const [quickWatchMarket, setQuickWatchMarket] = useState<Market>(
    () => initialQuickWatchCandidate?.market ?? 'US'
  )
  const [quickWatchCurrency, setQuickWatchCurrency] = useState<CurrencyCode>(
    () => initialQuickWatchCandidate?.currency ?? 'USD'
  )
  const [quickWatchClass, setQuickWatchClass] = useState<AssetClass>(
    () => initialQuickWatchCandidate?.assetClass ?? 'equity_us'
  )
  const [quickWatchUnit, setQuickWatchUnit] = useState<PriceUnit>(
    () => initialQuickWatchCandidate?.priceUnit ?? 'share'
  )
  const [quickWatchTargetStr, setQuickWatchTargetStr] = useState('')
  const [quickWatchStrategy, setQuickWatchStrategy] = useState('')
  const [quickWatchThesis, setQuickWatchThesis] = useState('')
  const [savingQuickWatch, setSavingQuickWatch] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [accountFilter, setAccountFilter] = useState<string>('ALL')
  const [classFilter, setClassFilter] = useState<string>('ALL')
  const [sortField, setSortField] = useState<SortField>('value')
  const [sortDesc, setSortDesc] = useState(true)

  const [events, setEvents] = useState<LedgerEventWithEntries[]>([])
  const [reversingId, setReversingId] = useState<string | null>(null)

  // Inline manual price override state
  const [overrideTarget, setOverrideTarget] = useState<ComputedPosition | null>(null)
  const [overridePriceStr, setOverridePriceStr] = useState('')
  const [savingOverride, setSavingOverride] = useState(false)

  // Corporate action Stock Split / Reverse Split modal state
  const [splitTarget, setSplitTarget] = useState<ComputedPosition | null>(null)

  // Round 7: Edit Holding Position modal state
  const [editHoldingTarget, setEditHoldingTarget] = useState<ComputedPosition | null>(null)
  const [editSharesStr, setEditSharesStr] = useState('')
  const [editAvgCostStr, setEditAvgCostStr] = useState('')
  const [editNameStr, setEditNameStr] = useState('')
  const [editMoveAccountId, setEditMoveAccountId] = useState('')
  const [editNoteStr, setEditNoteStr] = useState('')
  const [savingEditHolding, setSavingEditHolding] = useState(false)

  // Round 7: 2-Step Delete Holding Position modal state
  const [deleteHoldingTarget, setDeleteHoldingTarget] = useState<ComputedPosition | null>(null)
  const [deleteHoldingMode, setDeleteHoldingMode] = useState<'close_out' | 'purge_all'>('close_out')
  const [deleteClosePriceStr, setDeleteClosePriceStr] = useState('')
  const [deleteCloseDate, setDeleteCloseDate] = useState(todayIso())
  const [deleteHoldingStep, setDeleteHoldingStep] = useState<1 | 2>(1)
  const [deletingHolding, setDeletingHolding] = useState(false)

  const handleOpenEditHolding = (pos: ComputedPosition) => {
    setOpenRowMenu(null)
    setEditHoldingTarget(pos)
    setEditSharesStr(fromScaledQty(pos.quantityScaled, false))
    setEditAvgCostStr(
      pos.avgCostUnitPriceScaled > 0 ? fromScaledPrice(pos.avgCostUnitPriceScaled, 4) : ''
    )
    setEditNameStr(pos.asset.name)
    setEditMoveAccountId(pos.accountId)
    setEditNoteStr('')
  }

  const handleSaveEditHolding = async (e: FormEvent) => {
    e.preventDefault()
    if (!editHoldingTarget || savingEditHolding) return
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api || typeof api.editHoldingPosition !== 'function') return

    let targetSharesScaled: number | undefined
    let avgCostScaled: number | undefined
    try {
      if (editSharesStr.trim()) {
        targetSharesScaled = toScaledQty(editSharesStr.trim())
        if (!Number.isFinite(targetSharesScaled) || targetSharesScaled < 0) {
          throw new Error('shares')
        }
      }
      if (editAvgCostStr.trim()) {
        avgCostScaled = toScaledPrice(editAvgCostStr.trim())
        if (!Number.isFinite(avgCostScaled) || avgCostScaled < 0) {
          throw new Error('cost')
        }
      }
    } catch {
      pushToast({ tone: 'warn', title: t('v1:r7.holdings.editInvalidInput') })
      return
    }

    setSavingEditHolding(true)
    try {
      const res = await api.editHoldingPosition({
        assetId: editHoldingTarget.assetId,
        accountId: editHoldingTarget.accountId,
        targetSharesScaled,
        avgCostScaled,
        name: editNameStr.trim() || undefined,
        moveAccountId:
          editMoveAccountId && editMoveAccountId !== editHoldingTarget.accountId
            ? editMoveAccountId
            : undefined,
        note: editNoteStr.trim() || undefined,
        asOfDate: todayIso()
      })
      if (res && res.ok) {
        setEditHoldingTarget(null)
        pushToast({ tone: 'ok', title: t('v1:r7.holdings.editSaved') })
        await Promise.all([loadWorkbenchData(), loadRecentEvents()])
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({ tone: 'danger', title: t('v1:r7.holdings.editFailed'), description: res.message })
      }
    } finally {
      setSavingEditHolding(false)
    }
  }

  const handleOpenDeleteHolding = (pos: ComputedPosition) => {
    setOpenRowMenu(null)
    setDeleteHoldingTarget(pos)
    setDeleteHoldingMode('close_out')
    setDeleteClosePriceStr(
      pos.marketPriceScaled !== null ? fromScaledPrice(pos.marketPriceScaled, 4) : ''
    )
    setDeleteCloseDate(todayIso())
    setDeleteHoldingStep(1)
  }

  const handleConfirmDeleteHolding = async () => {
    if (!deleteHoldingTarget || deletingHolding) return
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api || typeof api.deleteHoldingPosition !== 'function') return

    let closePriceScaled: number | undefined
    if (deleteHoldingMode === 'close_out' && deleteClosePriceStr.trim()) {
      try {
        closePriceScaled = toScaledPrice(deleteClosePriceStr.trim())
        if (!Number.isFinite(closePriceScaled) || closePriceScaled < 0) throw new Error('price')
      } catch {
        pushToast({ tone: 'warn', title: t('v1:r7.holdings.editInvalidInput') })
        return
      }
    }

    setDeletingHolding(true)
    try {
      const res = await api.deleteHoldingPosition({
        assetId: deleteHoldingTarget.assetId,
        mode: deleteHoldingMode,
        closePriceScaled,
        date: deleteCloseDate || todayIso()
      })
      if (res && res.ok) {
        setDeleteHoldingTarget(null)
        setDeleteHoldingStep(1)
        pushToast({
          tone: 'ok',
          title:
            deleteHoldingMode === 'close_out'
              ? t('v1:r7.holdings.deleteClosedToast')
              : t('v1:r7.holdings.deletePurgedToast')
        })
        await Promise.all([loadWorkbenchData(), loadRecentEvents()])
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('v1:r7.holdings.deleteFailed'),
          description: res.message
        })
      }
    } finally {
      setDeletingHolding(false)
    }
  }

  // Pending OTC Fund confirmation dialog (Invariant: keyed strictly by subscription eventId)
  const [confirmTargetSub, setConfirmTargetSub] = useState<PendingFundSubscriptionItem | null>(null)
  const [confirmDate, setConfirmDate] = useState(todayIso())
  const [confirmNavStr, setConfirmNavStr] = useState('')
  const [confirmUnitsStr, setConfirmUnitsStr] = useState('')
  const [confirmFeeStr, setConfirmFeeStr] = useState('0')
  const [confirmMode, setConfirmMode] = useState<'confirmed' | 'cancelled'>('confirmed')
  const [confirmingFund, setConfirmingFund] = useState(false)

  // Quick Create / Edit Account Dialog (extracted into AccountModal.tsx — A05 Multi-Account CRUD)
  const [showAccountDialog, setShowAccountDialog] = useState(false)
  const [showBatchOcrModal, setShowBatchOcrModal] = useState(false)
  const committedOcrBatchKeysRef = useRef<Set<string>>(new Set())
  const [editingAccount, setEditingAccount] = useState<AccountRecord | null>(null)
  const [showArchivedAccounts, setShowArchivedAccounts] = useState(false)
  const [allAccountsIncludingArchived, setAllAccountsIncludingArchived] = useState<AccountRecord[]>([])
  const [brokerApiAccountIds, setBrokerApiAccountIds] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    if (activeTab !== 'accounts') return
    let cancelled = false
    const api = window.folioApi
    if (api && typeof api.listAccounts === 'function') {
      void api.listAccounts({ includeArchived: true }).then((res) => {
        if (!cancelled && res.ok) {
          setAllAccountsIncludingArchived(res.data)
        }
      })
    }
    if (api && typeof api.getSyncOverwritePolicy === 'function') {
      void api.getSyncOverwritePolicy().then((res) => {
        if (!cancelled && res.ok) {
          setBrokerApiAccountIds(new Set(res.data.brokerApiAccounts.map((a) => a.id)))
        }
      })
    }
    return () => {
      cancelled = true
    }
  }, [accounts, activeTab])

  // Grouped View & Portfolio Time Machine (v1.9.5)
  const [positionsViewMode, setPositionsViewMode] = useState<'flat' | 'grouped'>(
    initialPositionsViewMode
  )
  const [collapsedGroups, setCollapsedGroups] = useState<Set<AssetClass>>(
    () => new Set(initialCollapsedGroups)
  )
  const [timeMachineDateInput, setTimeMachineDateInput] = useState<string>(
    () => timeMachineHoldings?.asOfDate ?? todayIso()
  )

  // Quick Create Asset Dialog
  const [showAssetDialog, setShowAssetDialog] = useState(false)
  const [astSymbol, setAstSymbol] = useState('')
  const [astName, setAstName] = useState('')
  const [astMarket, setAstMarket] = useState<Market>('CN_ETF')
  const [astClass, setAstClass] = useState<AssetClass>('etf')
  const [astCurrency, setAstCurrency] = useState<CurrencyCode>('CNY')
  const [astPriceUnit, setAstPriceUnit] = useState<PriceUnit>('share')
  const [astTracking, setAstTracking] = useState<'ledger' | 'calibration'>('ledger')
  const [astQuoteMode, setAstQuoteMode] = useState<'auto' | 'manual'>('auto')
  const [astAccountId, setAstAccountId] = useState('')
  const [astIncludeInv, setAstIncludeInv] = useState(true)
  const [astLotSize, setAstLotSize] = useState('100')
  const [astFeeBps, setAstFeeBps] = useState('3')
  const [savingAst, setSavingAst] = useState(false)

  const baseCurrency = overview?.baseCurrency ?? settings?.baseCurrency ?? 'CNY'
  const displayFxMissing = Boolean(overview?.displayFxMissing)
  const requestedDisplayCurrency = overview?.displayCurrency ?? displayCurrency
  const shownCurrency: CurrencyCode = displayFxMissing ? baseCurrency : requestedDisplayCurrency
  const displayFxRateMicros = overview?.displayFxRateMicros ?? FX_SCALE

  const formatDisplayFromBase = (baseMinor: number, options?: { showSign?: boolean }): string => {
    if (displayFxMissing || baseCurrency === requestedDisplayCurrency) {
      return formatMoney(baseMinor, baseCurrency, {
        showSymbol: true,
        showSign: options?.showSign
      })
    }
    const converted = convertMinorCurrency(
      baseMinor,
      baseCurrency,
      requestedDisplayCurrency,
      displayFxRateMicros
    )
    return formatMoney(converted, requestedDisplayCurrency, {
      showSymbol: true,
      showSign: options?.showSign
    })
  }

  const assetCurrencyMap = useMemo(() => {
    const m = new Map<string, CurrencyCode>()
    for (const ast of assets) m.set(ast.id, ast.currency)
    for (const pos of positions) m.set(pos.assetId, pos.asset.currency)
    return m
  }, [assets, positions])

  const loadRecentEvents = async () => {
    await runEpochGuarded(
      (api) => api.listEvents({ limit: 40 }),
      (rows) => setEvents(rows)
    )
  }

  useEffect(() => {
    void loadRecentEvents()
  }, [groupScopeKey, positions.length, viewScope])

  const runResolveInstrumentQuery = async (rawQuery: string) => {
    const trimmed = rawQuery.trim()
    const seq = ++resolverSeqRef.current
    if (!trimmed) {
      setResolverCandidates([])
      setResolverSearched(false)
      setResolvingQuery(false)
      return
    }
    setResolvingQuery(true)
    try {
      const res = await resolveInstrumentQuery({ query: trimmed, limit: 8 })
      if (seq !== resolverSeqRef.current) return
      if (res && res.ok) {
        setResolverCandidates(res.data)
      } else {
        setResolverCandidates([])
      }
      setResolverSearched(true)
    } finally {
      if (seq === resolverSeqRef.current) {
        setResolvingQuery(false)
      }
    }
  }

  useEffect(() => {
    if (resolverInitRef.current) {
      resolverInitRef.current = false
      if (initialResolverCandidates.length > 0) return
    }
    const trimmed = resolverQuery.trim()
    if (!trimmed) {
      resolverSeqRef.current++
      setResolverCandidates([])
      setResolverSearched(false)
      setResolvingQuery(false)
      return
    }
    const timer = window.setTimeout(() => {
      void runResolveInstrumentQuery(trimmed)
    }, 140)
    return () => window.clearTimeout(timer)
  }, [resolverQuery])

  const handleSelectResolvedCandidate = (cand: ResolvedInstrumentMatch) => {
    setQuickWatchSymbol(cand.symbol)
    setQuickWatchName(locale === 'en' && cand.nameEn ? cand.nameEn : cand.name)
    setQuickWatchMarket(cand.market)
    setQuickWatchCurrency(cand.currency)
    setQuickWatchClass(cand.assetClass)
    setQuickWatchUnit(cand.priceUnit)
    setQuickWatchTargetStr('')
    setQuickWatchStrategy('')
    setQuickWatchThesis('')
    setShowQuickWatchDialog(true)
  }

  const handleSaveQuickWatchlist = async (e: FormEvent) => {
    e.preventDefault()
    if (savingQuickWatch) return
    if (!quickWatchSymbol.trim() || !quickWatchName.trim()) {
      pushToast({ tone: 'warn', title: t('intel:watchRequired') })
      return
    }
    let targetBuyPriceScaled: number | null = null
    try {
      if (quickWatchTargetStr.trim()) {
        targetBuyPriceScaled = toScaledPrice(quickWatchTargetStr)
        if (targetBuyPriceScaled <= 0) throw new Error('target')
      }
    } catch {
      pushToast({ tone: 'warn', title: t('intel:priceError') })
      return
    }
    setSavingQuickWatch(true)
    const res = await addWatchlistItem({
      market: quickWatchMarket,
      symbol: quickWatchSymbol.trim().toUpperCase(),
      name: quickWatchName.trim(),
      currency: quickWatchCurrency,
      priceUnit: quickWatchUnit,
      assetClass: quickWatchClass,
      targetBuyPriceScaled,
      high52wPriceScaled: null,
      drawdownFromHighBps: null,
      strategyTag: quickWatchStrategy.trim() || null,
      thesisNote: quickWatchThesis.trim() || null,
      createPriceAlert: false
    })
    setSavingQuickWatch(false)
    if (res && res.ok) {
      setShowQuickWatchDialog(false)
      setResolverQuery('')
      setResolverCandidates([])
      setResolverSearched(false)
      void loadWatchlistNextActions()
      pushToast({ tone: 'ok', title: t('intel:watchAdded', { name: ledgerText(quickWatchName.trim()) }) })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('intel:watchAddError'), description: res.message })
    }
  }

  const accountNameMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const a of accounts) m.set(a.id, ledgerText(a.name))
    return m
  }, [accounts, ledgerText])

  // Invariant: Authoritative full unsettled pending fund subscriptions by assetId (from listPendingFundSubscriptions)
  const pendingFundSubsByAssetId = useMemo(() => {
    const map = new Map<string, PendingFundSubscriptionItem[]>()
    for (const sub of pendingFundSubscriptions) {
      const list = map.get(sub.assetId) ?? []
      list.push(sub)
      map.set(sub.assetId, list)
    }
    return map
  }, [pendingFundSubscriptions])

  const isTimeMachineActive = timeMachineHoldings !== null

  useEffect(() => {
    if (timeMachineHoldings?.asOfDate) {
      setTimeMachineDateInput(timeMachineHoldings.asOfDate)
    }
  }, [timeMachineHoldings?.asOfDate])

  const handleLoadTimeMachineDate = async (rawDate: string) => {
    const trimmed = rawDate.trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return
    setTimeMachineDateInput(trimmed)
    const res = await loadHoldingsAsOfDate({
      asOfDate: trimmed,
      scope: viewScope,
      groupScopeKey
    })
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'warn',
        title: t('timeMachine.loadFailed', {
          defaultValue: 'Could not load historical holdings snapshot'
        }),
        description: res.message
      })
    }
  }

  const toggleGroupCollapsed = (assetClass: AssetClass) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(assetClass)) next.delete(assetClass)
      else next.add(assetClass)
      return next
    })
  }

  const presentClasses = useMemo(() => {
    const set = new Set<AssetClass>()
    if (timeMachineHoldings) {
      for (const h of timeMachineHoldings.holdings) set.add(h.assetClass)
    } else {
      for (const p of positions) set.add(p.asset.assetClass)
    }
    return Array.from(set)
  }, [positions, timeMachineHoldings])

  const filteredTimeMachineHoldings = useMemo<TimeMachineHoldingItem[]>(() => {
    if (!timeMachineHoldings) return []
    const q = searchText.trim().toLowerCase()
    const list = timeMachineHoldings.holdings.filter((item) => {
      if (accountFilter !== 'ALL' && item.accountId !== accountFilter) return false
      if (classFilter !== 'ALL' && item.assetClass !== classFilter) return false
      if (q) {
        const hay = [
          item.symbol,
          ledgerText(item.name),
          marketLabels[item.market],
          classLabels[item.assetClass],
          ledgerText(item.accountName)
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    return list.sort((a, b) => {
      const dir = sortDesc ? -1 : 1
      if (sortField === 'name') {
        return ledgerText(a.name).localeCompare(ledgerText(b.name), locale) * dir
      }
      if (sortField === 'pnl') {
        return ((a.unrealizedPnlBaseMinor ?? 0) - (b.unrealizedPnlBaseMinor ?? 0)) * dir
      }
      if (sortField === 'returnRatio') {
        return ((a.returnRatioBps ?? -999_999) - (b.returnRatioBps ?? -999_999)) * dir
      }
      return ((a.marketValueBaseMinor ?? 0) - (b.marketValueBaseMinor ?? 0)) * dir
    })
  }, [
    accountFilter,
    classFilter,
    classLabels,
    ledgerText,
    locale,
    marketLabels,
    searchText,
    sortDesc,
    sortField,
    timeMachineHoldings
  ])

  const filteredPositions = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    const list = positions.filter((p) => {
      if (accountFilter !== 'ALL' && p.accountId !== accountFilter) return false
      if (classFilter !== 'ALL' && p.asset.assetClass !== classFilter) return false
      if (q) {
        const hay = [
          p.asset.symbol,
          ledgerText(p.asset.name),
          marketLabels[p.asset.market],
          classLabels[p.asset.assetClass],
          accountNameMap.get(p.accountId)
        ].join(' ').toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    return list.sort((a, b) => {
      const dir = sortDesc ? -1 : 1
      if (sortField === 'name') {
        return ledgerText(a.asset.name).localeCompare(ledgerText(b.asset.name), locale) * dir
      }
      if (sortField === 'pnl') {
        return (a.totalNetPnlBaseMinor - b.totalNetPnlBaseMinor) * dir
      }
      if (sortField === 'returnRatio') {
        return ((a.returnRatio ?? -999) - (b.returnRatio ?? -999)) * dir
      }
      return ((a.marketValueBaseMinor ?? 0) - (b.marketValueBaseMinor ?? 0)) * dir
    })
  }, [
    accountFilter, accountNameMap, classFilter, classLabels, ledgerText, locale,
    marketLabels, positions, searchText, sortDesc, sortField
  ])

  const groupedPositions = useMemo(() => {
    const totalMarketValueBaseMinor = filteredPositions.reduce(
      (sum, p) => sum + (p.marketValueBaseMinor ?? 0),
      0
    )
    const map = new Map<
      AssetClass,
      {
        assetClass: AssetClass
        items: ComputedPosition[]
        marketValueBaseMinor: number
        totalPnlBaseMinor: number
        weightRatio: number | null
      }
    >()
    for (const pos of filteredPositions) {
      const cls = pos.asset.assetClass
      const existing = map.get(cls) ?? {
        assetClass: cls,
        items: [],
        marketValueBaseMinor: 0,
        totalPnlBaseMinor: 0,
        weightRatio: null
      }
      existing.items.push(pos)
      existing.marketValueBaseMinor += pos.marketValueBaseMinor ?? 0
      existing.totalPnlBaseMinor += pos.totalNetPnlBaseMinor
      map.set(cls, existing)
    }
    const groupsList = Array.from(map.values()).map((grp) => ({
      ...grp,
      weightRatio:
        totalMarketValueBaseMinor > 0 ? grp.marketValueBaseMinor / totalMarketValueBaseMinor : null
    }))
    return groupsList.sort(
      (a, b) =>
        b.marketValueBaseMinor - a.marketValueBaseMinor || a.assetClass.localeCompare(b.assetClass)
    )
  }, [filteredPositions])

  const groupedTimeMachineHoldings = useMemo(() => {
    const totalMarketValueBaseMinor = filteredTimeMachineHoldings.reduce(
      (sum, h) => sum + (h.marketValueBaseMinor ?? 0),
      0
    )
    const map = new Map<
      AssetClass,
      {
        assetClass: AssetClass
        items: TimeMachineHoldingItem[]
        marketValueBaseMinor: number
        totalPnlBaseMinor: number
        weightRatio: number | null
      }
    >()
    for (const item of filteredTimeMachineHoldings) {
      const cls = item.assetClass
      const existing = map.get(cls) ?? {
        assetClass: cls,
        items: [],
        marketValueBaseMinor: 0,
        totalPnlBaseMinor: 0,
        weightRatio: null
      }
      existing.items.push(item)
      existing.marketValueBaseMinor += item.marketValueBaseMinor ?? 0
      existing.totalPnlBaseMinor += item.unrealizedPnlBaseMinor ?? 0
      map.set(cls, existing)
    }
    const groupsList = Array.from(map.values()).map((grp) => ({
      ...grp,
      weightRatio:
        totalMarketValueBaseMinor > 0 ? grp.marketValueBaseMinor / totalMarketValueBaseMinor : null
    }))
    return groupsList.sort(
      (a, b) =>
        b.marketValueBaseMinor - a.marketValueBaseMinor || a.assetClass.localeCompare(b.assetClass)
    )
  }, [filteredTimeMachineHoldings])

  const positionsScrollRef = useRef<HTMLDivElement | null>(null)
  const POSITIONS_VIRTUAL_THRESHOLD = 60
  const positionsVirtual = useVirtualRows({
    itemCount: filteredPositions.length,
    rowHeight: 58,
    overscan: 10,
    threshold: POSITIONS_VIRTUAL_THRESHOLD,
    containerRef: positionsScrollRef,
    enabled:
      activeTab === 'positions' &&
      positionsViewMode === 'flat' &&
      !isTimeMachineActive &&
      filteredPositions.length > 0
  })
  const visiblePositions = positionsVirtual.isVirtualized
    ? filteredPositions.slice(positionsVirtual.startIndex, positionsVirtual.endIndex)
    : filteredPositions

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDesc((v) => !v)
    } else {
      setSortField(field)
      setSortDesc(true)
    }
  }

  const handleSaveManualPrice = async (e: FormEvent) => {
    e.preventDefault()
    if (!overrideTarget || savingOverride) return
    let priceScaled: number
    try {
      priceScaled = toScaledPrice(overridePriceStr)
      if (priceScaled <= 0) throw new Error(t('override.pricePositive'))
    } catch {
      pushToast({ tone: 'warn', title: t('override.invalidPrice') })
      return
    }
    setSavingOverride(true)
    const res = await runEpochGuarded(
      (api) => api.setManualQuoteOverride({ assetId: overrideTarget.assetId, priceScaled }),
      () => {
        pushToast({ tone: 'ok', title: t('override.saved', { name: ledgerText(overrideTarget.asset.name) }) })
      }
    )
    setSavingOverride(false)
    if (res && res.ok) {
      setOverrideTarget(null)
      setOverridePriceStr('')
      await loadWorkbenchData()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('override.failed'), description: res.message })
    }
  }

  const handleClearManualPrice = async (pos: ComputedPosition) => {
    const res = await runEpochGuarded(
      (api) => api.clearManualQuoteOverride({ assetId: pos.assetId }),
      () => {
        pushToast({ tone: 'ok', title: t('override.cleared', { name: ledgerText(pos.asset.name) }) })
      }
    )
    if (res && res.ok) {
      setOverrideTarget(null)
      await loadWorkbenchData()
    }
  }

  const handleConfirmPendingFund = async (e: FormEvent) => {
    e.preventDefault()
    if (!confirmTargetSub || confirmingFund) return
    let officialNavScaled = 0
    let confirmedUnitsScaled = 0
    let feeMinor = 0
    try {
      if (confirmMode === 'confirmed') {
        officialNavScaled = toScaledPrice(confirmNavStr)
        confirmedUnitsScaled = toScaledQty(confirmUnitsStr)
        feeMinor = confirmFeeStr.trim() ? toMinorUnits(confirmFeeStr, confirmTargetSub.currency) : 0
        if (officialNavScaled <= 0 || confirmedUnitsScaled <= 0) {
          throw new Error(t('subscription.positive'))
        }
      }
    } catch {
      pushToast({ tone: 'warn', title: t('subscription.invalid') })
      return
    }

    setConfirmingFund(true)
    const res = await runEpochGuarded(
      (api) =>
        api.confirmPendingFund({
          pendingEventId: confirmTargetSub.eventId,
          confirmDate,
          officialNavScaled,
          confirmedUnitsScaled,
          feeMinor,
          status: confirmMode
        }),
      () => {
        pushToast({
          tone: 'ok',
          title: confirmMode === 'confirmed' ? t('subscription.confirmed') : t('subscription.cancelled')
        })
      }
    )
    setConfirmingFund(false)
    if (res && res.ok) {
      setConfirmTargetSub(null)
      await loadWorkbenchData()
      await loadRecentEvents()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('subscription.failed'), description: res.message })
    }
  }

  const handleReverseEvent = async (eventId: string) => {
    if (reversingId) return
    setReversingId(eventId)
    const res = await runEpochGuarded(
      (api) => api.reverseEvent({ eventId }),
      () => {
        pushToast({ tone: 'ok', title: t('activity.reversedToast') })
      }
    )
    setReversingId(null)
    if (res && res.ok) {
      await loadWorkbenchData()
      await loadRecentEvents()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('activity.failed'), description: res.message })
    }
  }

  const handleCreateAsset = async (e: FormEvent) => {
    e.preventDefault()
    const targetAcc = astAccountId || accounts[0]?.id || ''
    if (!astSymbol.trim() || !astName.trim() || !targetAcc) {
      pushToast({ tone: 'warn', title: t('asset.required') })
      return
    }
    const enforcedIncludeInv = isNonInvestmentAssetClass(astClass) ? false : astIncludeInv
    const enforcedCurrency: CurrencyCode =
      astMarket === 'GOLD_CN' ? 'CNY' : astMarket === 'GOLD_INTL' ? 'USD' : astCurrency
    const enforcedUnit: PriceUnit =
      astMarket === 'GOLD_CN' ? 'gram' : astMarket === 'GOLD_INTL' ? 'oz' : astPriceUnit

    let lotSizeScaled = QTY_SCALE
    try {
      lotSizeScaled = astLotSize.trim() ? toScaledQty(astLotSize) : QTY_SCALE
    } catch {
      lotSizeScaled = QTY_SCALE
    }
    const defaultFeeBps = Math.max(0, Math.min(10000, Number.parseInt(astFeeBps, 10) || 0))

    setSavingAst(true)
    const res = await runEpochGuarded(
      (api) =>
        api.upsertAsset({
          symbol: astSymbol.trim().toUpperCase(),
          name: astName.trim(),
          market: astMarket,
          assetClass: astClass,
          currency: enforcedCurrency,
          priceUnit: enforcedUnit,
          quoteMode: astQuoteMode,
          trackingMode: astTracking,
          lotSizeScaled,
          allowFractional: astMarket === 'CRYPTO' || astMarket === 'CN_OTC_FUND' || astMarket === 'US',
          defaultFeeBps,
          includeInInvestment: enforcedIncludeInv,
          accountId: targetAcc
        }),
      () => {
        pushToast({ tone: 'ok', title: t('asset.created', { name: astName.trim() }) })
      }
    )
    setSavingAst(false)
    if (res && res.ok) {
      setShowAssetDialog(false)
      setAstSymbol('')
      setAstName('')
      await loadWorkbenchData()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('asset.failed'), description: res.message })
    }
  }

  const isOcrPreviewStale =
    ocrCandidates.length > 0 &&
    (ocrPreviewText === null || ocrRawText.trim() !== ocrPreviewText)

  const handleExtractOcrWatchlist = async () => {
    const trimmed = ocrRawText.trim()
    if (!trimmed || ocrExtracting || ocrCommitting) return
    setOcrExtracting(true)
    try {
      const res = await importOcrWatchlistText({ rawText: trimmed, commit: false })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('watchlistOcr.title'),
            description: res.message
          })
        }
        return
      }
      setOcrCandidates(res.data.candidates)
      setOcrPreviewText(trimmed)
      setOcrPreviewToken(res.data.previewToken ?? null)
    } finally {
      setOcrExtracting(false)
    }
  }

  const handleCommitOcrWatchlist = async () => {
    const trimmed = ocrRawText.trim()
    if (
      !trimmed ||
      ocrCandidates.length === 0 ||
      isOcrPreviewStale ||
      ocrExtracting ||
      ocrCommitting
    ) {
      return
    }
    setOcrCommitting(true)
    try {
      const res = await importOcrWatchlistText({
        rawText: trimmed,
        commit: true,
        previewToken: ocrPreviewToken ?? undefined
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('watchlistOcr.title'),
            description: res.message
          })
        }
        return
      }
      const failedCount = res.data.failedCount ?? 0
      if (failedCount > 0) {
        const failedSummary = t('watchlistOcr.failedCount', { count: failedCount })
        const errorDetail =
          !privacyBlur && res.data.errorMessages && res.data.errorMessages.length > 0
            ? `${failedSummary} · ${res.data.errorMessages.slice(0, 2).join('; ')}`
            : failedSummary
        pushToast({
          tone: 'warn',
          title: t('watchlistOcr.done', {
            added: res.data.addedCount,
            skipped: res.data.skippedDuplicatesCount
          }),
          description: errorDetail
        })
      } else {
        pushToast({
          tone: 'ok',
          title: t('watchlistOcr.done', {
            added: res.data.addedCount,
            skipped: res.data.skippedDuplicatesCount
          })
        })
      }
      setOcrRawText('')
      setOcrCandidates([])
      setOcrPreviewText(null)
      setOcrPreviewToken(null)
      setShowOcrPanel(false)
    } finally {
      setOcrCommitting(false)
    }
  }

  const reversedEventIds = useMemo(
    () =>
      new Set(events.map((e) => e.event.reversesEventId).filter((id): id is string => Boolean(id))),
    [events]
  )

  // Older ledgers store these generated notes as text. Only match the original template
  // and event kind, and keep the underlying ledger record unchanged.
  const displayEventNote = ({ note, source, eventType, reversesEventId }: LedgerEventWithEntries['event']) => {
    if (note == null) return '--'
    if (source === 'manual') {
      const defaults = coreResources['zh-CN'].ledger.legacyNotes
      if (eventType === 'CALIBRATION' && note === defaults.checkin) return t('activity.checkin')
      if (eventType === 'DIVIDEND' && note === defaults.checkinInterest) return t('activity.checkinInterest')
      if (
        (eventType === 'CONTRIBUTION' || eventType === 'REDEMPTION' || eventType === 'VALUATION') &&
        note === defaults.checkinValue
      ) return t('activity.checkinValue')
    }
    if (
      eventType === 'REVERSAL' && reversesEventId &&
      note === tShared('en', 'ledger:legacyNotes.reversalOf', { id: reversesEventId })
    ) return t('activity.reversalOf', { id: reversesEventId })
    return ledgerText(note)
  }

  const primaryTabs = [
    {
      id: 'positions' as const,
      label: t('tabs.positions', { total: positions.length }),
      testId: 'holdings-positions-tab'
    },
    {
      id: 'composition' as const,
      label: t('v1:r5b23.composition.title'),
      testId: 'holdings-composition-tab'
    },
    {
      id: 'strategy_tags' as const,
      label: t('v14:strategyTags.tabLabel'),
      testId: 'holdings-tab-strategy-tags'
    },
    {
      id: 'market_kline' as const,
      label: t('v1:publicKline.tabLabel'),
      testId: 'holdings-market-kline-tab'
    },
    {
      id: 'market_radar' as const,
      label: t('v1:marketRadar.tabLabel'),
      testId: 'holdings-market-radar-tab'
    },
    ...(!isSimpleMode || activeTab === 'broker_live'
      ? [
          {
            id: 'broker_live' as const,
            label: t('tabs.brokerLive', { defaultValue: 'Live Brokers' }),
            testId: 'holdings-broker-live-tab'
          }
        ]
      : []),
    {
      id: 'activities' as const,
      label: t('tabs.activities', { defaultValue: 'Activities' }),
      testId: 'holdings-activities-tab'
    },
    {
      id: 'insights' as const,
      label: t('tabs.insights', { defaultValue: 'Insights' }),
      testId: 'holdings-insights-tab'
    },
    {
      id: 'accounts' as const,
      label: t('tabs.accounts', { defaultValue: 'Accounts & Cash' }),
      testId: 'holdings-accounts-tab'
    }
  ]

  const secondaryTabs = [
    {
      id: 'watchlist' as const,
      label: t('tabs.watchlist'),
      testId: 'holdings-watchlist-tab'
    },
    {
      id: 'taxonomy' as const,
      label: t('tabs.taxonomy'),
      testId: 'holdings-taxonomy-tab'
    },
    {
      id: 'lookthrough' as const,
      label: t('tabs.lookthrough'),
      testId: 'holdings-lookthrough-tab'
    }
  ]

  const renderGroupHeaderRow = (group: {
    assetClass: AssetClass
    count: number
    marketValueBaseMinor: number
    totalPnlBaseMinor: number
    weightRatio: number | null
  }) => {
    const isCollapsed = collapsedGroups.has(group.assetClass)
    const pnlUp = group.totalPnlBaseMinor > 0
    const pnlDown = group.totalPnlBaseMinor < 0
    return (
      <tr
        key={`group-hdr-${group.assetClass}`}
        data-testid={`holdings-group-header-${group.assetClass}`}
        data-collapsed={isCollapsed ? 'true' : 'false'}
        style={{ backgroundColor: 'var(--bg-subtle)' }}
      >
        <td colSpan={4} className="px-4 py-2">
          <button
            type="button"
            aria-expanded={!isCollapsed}
            onClick={() => toggleGroupCollapsed(group.assetClass)}
            className="flex w-full items-center gap-2 text-left text-[12.5px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            {isCollapsed ? (
              <ChevronRight size={14} strokeWidth={2} style={{ color: 'var(--ink-muted)' }} />
            ) : (
              <ChevronDown size={14} strokeWidth={2} style={{ color: 'var(--ink-muted)' }} />
            )}
            <span>{classLabels[group.assetClass] ?? group.assetClass}</span>
            <Badge tone="neutral">
              {t('positions.groupCount', {
                count: group.count,
                defaultValue: '{{count}} holdings'
              })}
            </Badge>
            {group.weightRatio !== null ? (
              <span
                data-testid={`holdings-group-weight-${group.assetClass}`}
                className="font-mono-num text-[11.5px] font-medium"
                style={{ color: 'var(--ink-muted)' }}
              >
                {t('positions.groupWeight', {
                  pct: formatPercent(locale, group.weightRatio),
                  defaultValue: 'Weight {{pct}}'
                })}
              </span>
            ) : null}
          </button>
        </td>
        <td className="px-3 py-2 text-right font-mono-num font-semibold whitespace-nowrap">
          <MaskedValue value={formatDisplayFromBase(group.marketValueBaseMinor)} />
        </td>
        <td
          className="px-3 py-2 text-right font-mono-num font-semibold whitespace-nowrap"
          style={{
            color: pnlUp
              ? 'var(--pnl-up)'
              : pnlDown
                ? 'var(--pnl-down)'
                : 'var(--ink-primary)'
          }}
        >
          <MaskedValue
            value={formatDisplayFromBase(group.totalPnlBaseMinor, { showSign: true })}
          />
        </td>
        <td className="px-3 py-2 text-right font-mono-num text-[11.5px] whitespace-nowrap" style={{ color: 'var(--ink-muted)' }}>
          {group.weightRatio !== null ? formatPercent(locale, group.weightRatio) : '--'}
        </td>
        <td className="px-4 py-2 text-right text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          {t('positions.groupSubtotal', { defaultValue: 'Subtotal' })}
        </td>
      </tr>
    )
  }

  const renderTimeMachineRow = (item: TimeMachineHoldingItem) => {
    const pnlMinor = item.unrealizedPnlBaseMinor
    const pnlUp = pnlMinor !== null && pnlMinor > 0
    const pnlDown = pnlMinor !== null && pnlMinor < 0
    const returnRatio = item.returnRatioBps !== null ? item.returnRatioBps / 10_000 : null
    const weightRatio = item.weightBps !== null ? item.weightBps / 10_000 : null
    return (
      <tr
        key={`tm-${item.assetId}-${item.accountId}`}
        data-testid={`holdings-time-machine-row-${item.symbol}`}
        className="transition-colors hover:bg-[var(--bg-subtle)]"
      >
        <td className="px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5 font-medium">
            <span>{ledgerText(item.name)}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-mono" style={{ color: 'var(--ink-muted)' }}>
              {item.symbol}
            </span>
            <Badge tone="neutral">{marketLabels[item.market]}</Badge>
            {item.priceDate ? (
              <Badge tone="neutral">
                {t('timeMachine.priceAsOf', {
                  date: formatDate(locale, item.priceDate),
                  defaultValue: 'Price {{date}}'
                })}
              </Badge>
            ) : null}
          </div>
        </td>

        <td className="px-3 py-2.5 whitespace-nowrap">
          <div
            className="max-w-[160px] truncate"
            style={{ color: 'var(--ink-primary)' }}
            title={privacyBlur ? undefined : ledgerText(item.accountName)}
          >
            <MaskedValue value={ledgerText(item.accountName)} />
          </div>
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {classLabels[item.assetClass]} · {item.currency}
          </div>
        </td>

        <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
          <MaskedValue value={fromScaledQty(item.quantityScaled, true)} />
        </td>

        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
          <div>
            <div className="flex items-center justify-end gap-1 font-medium">
              {item.missingPrice ? (
                <Badge tone="warn">{t('positions.missingQuote')}</Badge>
              ) : (
                <MaskedValue
                  value={
                    item.marketPriceScaled !== null
                      ? formatUnitPriceReadable(item.marketPriceScaled)
                      : '--'
                  }
                />
              )}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('positions.average')}{' '}
              <MaskedValue value={formatUnitPriceReadable(item.avgCostUnitPriceScaled)} />
            </div>
          </div>
        </td>

        <td className="px-3 py-2.5 text-right font-semibold whitespace-nowrap">
          {item.missingFx ? (
            <div className="flex flex-col items-end gap-0.5">
              <Badge tone="warn">{t('positions.missingFx')}</Badge>
              {item.marketValueMinor !== null ? (
                <div className="text-[11px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                  <MaskedValue value={formatMoney(item.marketValueMinor, item.currency)} />
                </div>
              ) : null}
            </div>
          ) : item.marketValueBaseMinor !== null ? (
            <div>
              <MaskedValue value={formatDisplayFromBase(item.marketValueBaseMinor)} />
              {item.currency !== shownCurrency && item.marketValueMinor !== null ? (
                <div className="text-[11px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                  <MaskedValue value={formatMoney(item.marketValueMinor, item.currency)} />
                </div>
              ) : null}
            </div>
          ) : (
            <Badge tone="warn">{t('positions.missingValue')}</Badge>
          )}
        </td>

        <td
          className="px-3 py-2.5 text-right font-medium whitespace-nowrap"
          style={{
            color: pnlUp ? 'var(--pnl-up)' : pnlDown ? 'var(--pnl-down)' : 'var(--ink-primary)'
          }}
        >
          {pnlMinor !== null ? (
            <MaskedValue value={formatDisplayFromBase(pnlMinor, { showSign: true })} />
          ) : (
            <span style={{ color: 'var(--ink-muted)' }}>--</span>
          )}
        </td>

        <td
          className="px-3 py-2.5 text-right font-medium tabular-nums whitespace-nowrap"
          style={{
            color: pnlUp ? 'var(--pnl-up)' : pnlDown ? 'var(--pnl-down)' : 'var(--ink-muted)'
          }}
        >
          {returnRatio !== null
            ? `${returnRatio > 0 ? '+' : ''}${formatPercent(locale, returnRatio)}`
            : '--'}
        </td>

        <td className="px-4 py-2.5 text-right font-mono-num text-[11.5px] whitespace-nowrap" style={{ color: 'var(--ink-muted)' }}>
          {weightRatio !== null ? formatPercent(locale, weightRatio) : t('timeMachine.readonlyCell', { defaultValue: 'Historical' })}
        </td>
      </tr>
    )
  }

  const renderLivePositionRow = (pos: ComputedPosition) => {
    const pnlUp = pos.totalNetPnlBaseMinor > 0
    const pnlDown = pos.totalNetPnlBaseMinor < 0
    const pendingSubs = pendingFundSubsByAssetId.get(pos.assetId) ?? []
    const nextPendingSub = pendingSubs[0] ?? null
    const isOtcFund = pos.asset.market === 'CN_OTC_FUND'
    const canSplitPosition =
      pos.asset.trackingMode === 'ledger' &&
      pos.quantityScaled > 0 &&
      SPLITTABLE_ASSET_CLASSES.has(pos.asset.assetClass)

    return (
      <tr
        key={pos.assetId}
        onClick={() => void openAssetReviewDrawer(pos.assetId)}
        className="cursor-pointer transition-colors hover:bg-[var(--bg-subtle)]"
      >
        <td className="px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5 font-medium">
            <span>{ledgerText(pos.asset.name)}</span>
            {!pos.includeInInvestment ? <Badge tone="neutral">{t('positions.excluded')}</Badge> : null}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-mono" style={{ color: 'var(--ink-muted)' }}>
              {pos.asset.symbol}
            </span>
            <Badge tone="neutral">{marketLabels[pos.asset.market]}</Badge>
            {isOtcFund ? (
              <Badge tone="accent">
                {t('positions.nav')}{pos.navDate ? ` ${formatDate(locale, pos.navDate)}` : ''}
              </Badge>
            ) : null}
            {pos.pendingBuyAmountMinor > 0 ? (
              <Badge tone="warn">
                {t('positions.pending')}{' '}
                <MaskedValue
                  value={formatMoney(pos.pendingBuyAmountMinor, pos.asset.currency)}
                />
              </Badge>
            ) : null}
          </div>
        </td>

        <td className="px-3 py-2.5 whitespace-nowrap">
          <div
            className="max-w-[160px] truncate"
            style={{ color: 'var(--ink-primary)' }}
            title={privacyBlur ? undefined : (accountNameMap.get(pos.accountId) ?? pos.accountId)}
          >
            <MaskedValue value={accountNameMap.get(pos.accountId) ?? pos.accountId} />
          </div>
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {classLabels[pos.asset.assetClass]} · {pos.asset.currency}
          </div>
        </td>

        <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
          {pos.asset.trackingMode === 'calibration' ? (
            <span style={{ color: 'var(--ink-muted)' }}>{t('positions.byBalance')}</span>
          ) : (
            <MaskedValue value={fromScaledQty(pos.quantityScaled, true)} />
          )}
        </td>

        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
          {pos.asset.trackingMode === 'calibration' ? (
            <span style={{ color: 'var(--ink-muted)' }}>--</span>
          ) : (
            <div>
              <div className="flex items-center justify-end gap-1 font-medium">
                {pos.missingPrice ? (
                  <Badge tone="warn">{t('positions.missingQuote')}</Badge>
                ) : (
                  <MaskedValue
                    value={
                      pos.marketPriceScaled !== null
                        ? formatUnitPriceReadable(pos.marketPriceScaled)
                        : '--'
                    }
                  />
                )}
                {pos.isManualOverride ? <Badge tone="accent">{t('positions.manual')}</Badge> : null}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('positions.average')}{' '}
                <MaskedValue
                  value={formatUnitPriceReadable(pos.avgCostUnitPriceScaled)}
                />
              </div>
              {!pos.missingPrice ? (
                <div
                  data-testid={`holding-quote-freshness-${pos.asset.symbol}`}
                  className="text-[10.5px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {
                    formatQuoteFreshnessLabel(
                      {
                        source: pos.priceSource,
                        asOfIso: pos.quoteAt ?? pos.navDate,
                        isManualOverride: pos.isManualOverride,
                        priceType: pos.priceType ?? null,
                        stale: pos.isStale === true
                      },
                      locale
                    ).combinedLabel
                  }
                </div>
              ) : null}
            </div>
          )}
        </td>

        <td className="px-3 py-2.5 text-right font-semibold whitespace-nowrap">
          {pos.missingFx ? (
            <div className="flex flex-col items-end gap-0.5">
              <Badge tone="warn">{t('positions.missingFx')}</Badge>
              {pos.marketValueMinor !== null ? (
                <div className="text-[11px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                  <MaskedValue
                    value={formatMoney(pos.marketValueMinor, pos.asset.currency)}
                  />
                </div>
              ) : null}
            </div>
          ) : pos.marketValueBaseMinor !== null ? (
            <div>
              <MaskedValue
                value={formatDisplayFromBase(pos.marketValueBaseMinor)}
              />
              {pos.asset.currency !== shownCurrency &&
              pos.marketValueMinor !== null ? (
                <div className="text-[11px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                  <MaskedValue
                    value={formatMoney(pos.marketValueMinor, pos.asset.currency)}
                  />
                </div>
              ) : null}
            </div>
          ) : (
            <Badge tone="warn">{t('positions.missingValue')}</Badge>
          )}
        </td>

        <td
          className="px-3 py-2.5 text-right font-medium whitespace-nowrap"
          style={{
            color:
              pos.missingPrice || pos.missingFx || pos.marketValueBaseMinor === null
                ? 'var(--ink-muted)'
                : pnlUp
                  ? 'var(--pnl-up)'
                  : pnlDown
                    ? 'var(--pnl-down)'
                    : 'var(--ink-primary)'
          }}
        >
          {pos.missingPrice || pos.missingFx || pos.marketValueBaseMinor === null ? (
            <span data-testid={`holding-unpriced-pnl-${pos.asset.symbol}`}>—</span>
          ) : (
            <MaskedValue
              value={formatDisplayFromBase(pos.totalNetPnlBaseMinor, {
                showSign: true
              })}
            />
          )}
        </td>

        <td
          className="px-3 py-2.5 text-right font-medium tabular-nums whitespace-nowrap"
          style={{
            color:
              pos.missingPrice || pos.missingFx || pos.marketValueBaseMinor === null
                ? 'var(--ink-muted)'
                : pnlUp
                  ? 'var(--pnl-up)'
                  : pnlDown
                    ? 'var(--pnl-down)'
                    : 'var(--ink-muted)'
          }}
        >
          {pos.missingPrice || pos.missingFx || pos.marketValueBaseMinor === null
            ? '—'
            : pos.returnRatio !== null
              ? `${pos.returnRatio > 0 ? '+' : ''}${formatPercent(locale, pos.returnRatio)}`
              : '—'}
        </td>

        <td
          className="px-4 py-2.5 text-right whitespace-nowrap"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="inline-flex items-center justify-end gap-1">
            {nextPendingSub ? (
              <button
                type="button"
                onClick={() => {
                  setOpenRowMenu(null)
                  setConfirmTargetSub(nextPendingSub)
                  setConfirmDate(todayIso())
                  setConfirmNavStr('')
                  setConfirmUnitsStr('')
                  setConfirmFeeStr('0')
                  setConfirmMode('confirmed')
                }}
                className="fv-btn !h-6 !px-2 !text-[11px]"
              >
                <CheckCircle2 size={12} strokeWidth={1.85} />
                <span>
                  {t('positions.confirm')}
                  {pendingSubs.length > 1 ? ` (${pendingSubs.length})` : ''}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              data-testid={`holding-row-kline-btn-${pos.asset.symbol}`}
              aria-label={t('v1:publicKline.rowKlineAction')}
              title={t('v1:publicKline.rowKlineAction')}
              onClick={() => {
                setOpenRowMenu(null)
                setKlineTarget({
                  symbol: pos.asset.symbol,
                  name: ledgerText(pos.asset.name),
                  market: pos.asset.market,
                  currency: pos.asset.currency,
                  assetId: pos.assetId
                })
                setActiveTab('market_kline')
              }}
              className="fv-icon-btn !h-7 !w-7"
            >
              <LineChart size={13.5} strokeWidth={1.85} />
            </button>

            <button
              type="button"
              data-holding-row-menu-trigger="true"
              data-testid={`holding-row-menu-btn-${pos.asset.symbol}`}
              aria-haspopup="menu"
              aria-expanded={openRowMenu?.assetId === pos.assetId}
              aria-label={t('positions.moreActionsFor', {
                name: ledgerText(pos.asset.name),
                defaultValue: 'More actions for {{name}}'
              })}
              title={t('positions.moreActions', { defaultValue: 'Row actions' })}
              onClick={(e) => {
                if (openRowMenu?.assetId === pos.assetId) {
                  setOpenRowMenu(null)
                  return
                }
                const rect = e.currentTarget.getBoundingClientRect()
                const spaceBelow = window.innerHeight - rect.bottom
                const openUpward = spaceBelow < 190 && rect.top > 190
                setOpenRowMenu({
                  assetId: pos.assetId,
                  top: openUpward ? rect.top - 4 : rect.bottom + 4,
                  right: Math.max(8, window.innerWidth - rect.right),
                  openUpward
                })
              }}
              className="fv-icon-btn !h-7 !w-7"
              style={
                openRowMenu?.assetId === pos.assetId
                  ? {
                      backgroundColor: 'var(--bg-hover)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--ink-primary)'
                    }
                  : undefined
              }
            >
              <MoreHorizontal size={14} strokeWidth={1.85} />
            </button>

            {openRowMenu?.assetId === pos.assetId || typeof window === 'undefined' ? (
              <div
                ref={openRowMenu?.assetId === pos.assetId ? rowMenuRef : undefined}
                role="menu"
                data-testid={`holding-row-menu-${pos.asset.symbol}`}
                hidden={openRowMenu?.assetId !== pos.assetId}
                aria-hidden={openRowMenu?.assetId !== pos.assetId}
                className={
                  openRowMenu?.assetId === pos.assetId
                    ? 'fixed z-50 flex min-w-[184px] flex-col gap-0.5 rounded-[10px] border p-1 text-left'
                    : 'hidden'
                }
                style={
                  openRowMenu?.assetId === pos.assetId
                    ? {
                        top: `${openRowMenu.top}px`,
                        right: `${openRowMenu.right}px`,
                        transform: openRowMenu.openUpward
                          ? 'translateY(-100%)'
                          : undefined,
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        boxShadow: 'var(--shadow-popover)'
                      }
                    : undefined
                }
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenRowMenu(null)
                    openModal(
                      pos.asset.trackingMode === 'calibration'
                        ? 'calibration'
                        : 'quick_transaction',
                      { assetId: pos.assetId, accountId: pos.accountId }
                    )
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {pos.asset.trackingMode === 'calibration' ? (
                    <SlidersHorizontal
                      size={13}
                      strokeWidth={1.85}
                      style={{ color: 'var(--accent)' }}
                    />
                  ) : (
                    <Plus
                      size={13}
                      strokeWidth={2}
                      style={{ color: 'var(--accent)' }}
                    />
                  )}
                  <span>
                    {pos.asset.trackingMode === 'calibration'
                      ? t('positions.adjust')
                      : t('positions.record')}
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenRowMenu(null)
                    void openAssetReviewDrawer(pos.assetId)
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <LineChart
                    size={13}
                    strokeWidth={1.8}
                    style={{ color: 'var(--ink-muted)' }}
                  />
                  <span>
                    {t('positions.openReviewMenu', {
                      defaultValue: 'View dossier & K-line'
                    })}
                  </span>
                </button>

                {pos.asset.trackingMode === 'ledger' ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenRowMenu(null)
                      setOverrideTarget(pos)
                      setOverridePriceStr(
                        pos.marketPriceScaled !== null
                          ? fromScaledPrice(pos.marketPriceScaled, 2)
                          : ''
                      )
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <Edit3
                      size={13}
                      strokeWidth={1.8}
                      style={{ color: 'var(--ink-muted)' }}
                    />
                    <span>
                      {t('positions.manualPriceMenu', {
                        defaultValue: 'Set manual price'
                      })}
                    </span>
                  </button>
                ) : null}

                {canSplitPosition ? (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid={`holding-split-btn-${pos.asset.symbol}`}
                    onClick={() => {
                      setOpenRowMenu(null)
                      setSplitTarget(pos)
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                    title={t('positions.splitHint', {
                      defaultValue:
                        'Record a stock split or reverse split (total cost basis unchanged)'
                    })}
                  >
                    <Split
                      size={13}
                      strokeWidth={1.8}
                      style={{ color: 'var(--ink-muted)' }}
                    />
                    <span>{t('positions.split', { defaultValue: 'Split' })}</span>
                  </button>
                ) : null}

                <div
                  className="my-0.5 h-px w-full"
                  style={{ backgroundColor: 'var(--border-hairline)' }}
                />

                <button
                  type="button"
                  role="menuitem"
                  data-testid={`holding-edit-btn-${pos.asset.symbol}`}
                  onClick={() => handleOpenEditHolding(pos)}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <Edit3
                    size={13}
                    strokeWidth={1.8}
                    style={{ color: 'var(--accent)' }}
                  />
                  <span>{t('v1:r7.holdings.editHoldingMenu')}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-testid={`holding-delete-btn-${pos.asset.symbol}`}
                  onClick={() => handleOpenDeleteHolding(pos)}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--status-danger-soft)]"
                  style={{ color: 'var(--status-danger)' }}
                >
                  <Trash2 size={13} strokeWidth={1.8} />
                  <span>{t('v1:r7.holdings.deleteHoldingMenu')}</span>
                </button>
              </div>
            ) : null}
          </div>
        </td>
      </tr>
    )
  }

  const displayedRowCount = isTimeMachineActive
    ? filteredTimeMachineHoldings.length
    : filteredPositions.length

  const renderCashAccountsSection = () => (
    <section className="fv-panel overflow-hidden">
      <div
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="m-0 text-[13px] font-semibold">{t('cash.title')}</h2>
          <Badge tone="neutral">
            {t('insights.accountsCount', {
              count: accounts.length,
              defaultValue: '{{count}} accounts'
            })}
          </Badge>
        </div>
        <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
          {t('cash.formula')}
        </span>
      </div>

      {cashBalances.length === 0 ? (
        <div className="px-4 py-5 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
          {t('cash.empty')}
        </div>
      ) : (
        <div
          className="grid grid-cols-1 gap-px sm:grid-cols-2 lg:grid-cols-3"
          style={{ backgroundColor: 'var(--border-hairline)' }}
        >
          {cashBalances.map((cb) => (
            <div
              key={`${cb.accountId}:${cb.currency}`}
              className="flex flex-col gap-1.5 px-4 py-3 text-[12.5px]"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="truncate font-semibold">
                  <MaskedValue value={accountNameMap.get(cb.accountId) ?? cb.accountId} />
                </span>
                <div className="flex items-center gap-1.5">
                  <Badge tone="neutral">{cb.currency}</Badge>
                  {cb.reconciliationDiscrepancyMinor !== 0 ? (
                    <Badge tone="warn" title={t('cash.discrepancyHint')}>
                      {t('cash.discrepancy')}{' '}
                      <MaskedValue
                        value={formatMoney(cb.reconciliationDiscrepancyMinor, cb.currency, {
                          showSign: true
                        })}
                      />
                    </Badge>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('cash.available')}
                </span>
                <MaskedValue
                  value={formatMoney(cb.availableMinor, cb.currency)}
                  className="text-[15px] font-semibold tabular-nums"
                />
              </div>
              <div
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11.5px] tabular-nums"
                style={{ color: 'var(--ink-muted)' }}
              >
                <span>
                  {t('cash.total')} <MaskedValue value={formatMoney(cb.totalMinor, cb.currency)} />
                </span>
                <span>
                  {t('cash.frozen')} <MaskedValue value={formatMoney(cb.frozenMinor, cb.currency)} />
                </span>
                <span>
                  {cb.latestCheckpointDate
                    ? t('cash.checked', { date: formatDate(locale, cb.latestCheckpointDate) })
                    : t('cash.running')}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )

  const renderReconciliationSection = () =>
    privacyBlur ? (
      <section aria-label={t('reconciliation.label')} className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
          style={{ backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Lock size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('reconciliation.title')}
            </h2>
          </div>
          <MaskedValue value="hidden" className="text-[12px]" />
        </div>
      </section>
    ) : (
      <ReconciliationLockPanel baseCurrency={baseCurrency} />
    )

  const renderRecentActivitySection = () => (
    <section className="fv-panel overflow-hidden">
      <div
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <h2 className="m-0 text-[13px] font-semibold">{t('activity.title')}</h2>
        <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
          {t('activity.hint')}
        </span>
      </div>

      {events.length === 0 ? (
        <div className="px-4 py-5 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
          {t('activity.empty')}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr
                className="border-b text-[11px] font-medium"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-muted)'
                }}
              >
                <th className="px-4 py-2">{t('activity.date')}</th>
                <th className="px-3 py-2">{t('activity.type')}</th>
                <th className="px-3 py-2">{t('activity.amount')}</th>
                <th className="px-3 py-2">{t('activity.source')}</th>
                <th className="px-3 py-2">{t('activity.note')}</th>
                <th className="px-4 py-2 text-right">{t('actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
              {events.slice(0, 15).map((item) => {
                const isReversed = reversedEventIds.has(item.event.id)
                const isReversal = item.event.eventType === 'REVERSAL'
                const firstPos = item.positionEntries[0]
                const firstCash = item.cashEntries[0]
                const firstCal = item.calibrationEntries[0]
                const firstCp = item.cashCheckpoints[0]

                return (
                  <tr
                    key={item.event.id}
                    className="fv-table-row transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <td
                      className="whitespace-nowrap px-4 py-2 font-mono-num"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {formatDate(locale, item.event.eventDate)}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1.5">
                        <Badge tone={isReversal ? 'warn' : 'neutral'}>
                          {t(`event.${item.event.eventType}`)}
                        </Badge>
                        {isReversed ? <Badge tone="danger">{t('activity.reversed')}</Badge> : null}
                      </div>
                    </td>
                    <td className="px-3 py-2 tabular-nums">
                      {firstPos ? (
                        <span>
                          {t('activity.qty')}{' '}
                          <MaskedValue value={fromScaledQty(firstPos.quantityDeltaScaled, true)} /> ·{' '}
                          <MaskedValue
                            value={formatMoney(firstPos.grossAmountMinor, firstPos.currency)}
                          />
                        </span>
                      ) : firstCash ? (
                        <MaskedValue
                          value={formatMoney(firstCash.amountDeltaMinor, firstCash.currency, {
                            showSign: true
                          })}
                        />
                      ) : firstCp ? (
                        <span>
                          {t('activity.checkpoint')}{' '}
                          <MaskedValue
                            value={formatMoney(firstCp.observedTotalBalanceMinor, firstCp.currency)}
                          />
                        </span>
                      ) : firstCal ? (
                        <span>
                          {t('activity.value')}{' '}
                          <MaskedValue
                            value={formatMoney(
                              firstCal.observedBalanceMinor,
                              assetCurrencyMap.get(firstCal.assetId) ?? baseCurrency
                            )}
                          />
                        </span>
                      ) : (
                        '--'
                      )}
                    </td>
                    <td className="px-3 py-2" style={{ color: 'var(--ink-muted)' }}>
                      {t(`source.${item.event.source}`)}
                    </td>
                    <td
                      className="max-w-[260px] truncate px-3 py-2"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <MaskedValue value={displayEventNote(item.event)} />
                    </td>
                    <td className="px-4 py-2 text-right">
                      {!isReversed && !isReversal ? (
                        <button
                          type="button"
                          disabled={reversingId === item.event.id}
                          onClick={() => void handleReverseEvent(item.event.id)}
                          className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                          title={t('activity.reverseHint')}
                        >
                          <Undo2 size={12} strokeWidth={1.75} />
                          <span>
                            {reversingId === item.event.id
                              ? t('activity.reversing')
                              : t('activity.reverse')}
                          </span>
                        </button>
                      ) : null}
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

  return (
    <div className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8">
      {activeTab !== 'broker_live' ? <PendingOrderCheckBanner /> : null}
      {/* Top-Level Segmented View Switcher: Positions | Live Brokers | Activities | Insights | Accounts & Cash (+ More Tools dropdown in Simple mode) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label={t('tabs.label')}
            className="fv-segmented flex flex-wrap items-center gap-0.5 rounded-[8px] border p-0.5"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            {primaryTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-testid={tab.testId}
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className="fv-segmented-btn rounded-[6px] px-3 py-1 text-[12px] font-medium transition-colors"
                style={{
                  backgroundColor: activeTab === tab.id ? 'var(--bg-surface)' : 'transparent',
                  color: activeTab === tab.id ? 'var(--ink-primary)' : 'var(--ink-secondary)'
                }}
              >
                {tab.label}
              </button>
            ))}
            {!collapseSecondaryTabs ? (
              <>
                <span
                  aria-hidden="true"
                  className="mx-1 h-3.5 w-px shrink-0"
                  style={{ backgroundColor: 'var(--border-strong)' }}
                />
                {secondaryTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    data-testid={tab.testId}
                    aria-selected={activeTab === tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className="fv-segmented-btn rounded-[6px] px-2.5 py-1 text-[12px] font-medium transition-colors"
                    style={{
                      backgroundColor: activeTab === tab.id ? 'var(--bg-surface)' : 'transparent',
                      color: activeTab === tab.id ? 'var(--ink-primary)' : 'var(--ink-muted)'
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </>
            ) : null}
          </div>

          {collapseSecondaryTabs ? (
            <div ref={moreTabsRef} className="relative">
              <button
                type="button"
                data-testid="holdings-more-tabs-btn"
                aria-haspopup="menu"
                aria-expanded={moreTabsOpen}
                onClick={() => setMoreTabsOpen((open) => !open)}
                className="fv-btn !h-[30px] !rounded-[8px] !px-2.5 !text-[12px]"
                style={{
                  backgroundColor: moreTabsOpen ? 'var(--bg-hover)' : 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <span>{t('tabs.moreTools', { defaultValue: 'More Tools' })}</span>
                <ChevronDown
                  size={13}
                  strokeWidth={1.85}
                  className={`transition-transform ${moreTabsOpen ? 'rotate-180' : ''}`}
                />
              </button>

              <div
                role="menu"
                data-testid="holdings-more-tabs-menu"
                hidden={!moreTabsOpen}
                aria-hidden={!moreTabsOpen}
                className={
                  moreTabsOpen
                    ? 'absolute left-0 top-full z-30 mt-1.5 flex min-w-[172px] flex-col gap-0.5 rounded-[10px] border p-1'
                    : 'hidden'
                }
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  boxShadow: 'var(--shadow-popover)'
                }}
              >
                {secondaryTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="menuitem"
                    data-testid={tab.testId}
                    onClick={() => {
                      setActiveTab(tab.id)
                      setMoreTabsOpen(false)
                    }}
                    className="flex w-full items-center justify-between rounded-[6px] px-2.5 py-1.5 text-left text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <span>{tab.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {activeTab === 'positions' || activeTab === 'insights' || activeTab === 'accounts' ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {displayFxMissing ? (
              <Badge tone="warn">
                {t('positions.missingDisplayRate', {
                  base: baseCurrency,
                  requested: requestedDisplayCurrency
                })}
              </Badge>
            ) : null}
            <button
              type="button"
              data-testid="holdings-find-fund-btn"
              onClick={() => openModal('find_fund', { initialTab: 'direction' })}
              className="fv-btn fv-btn-primary"
            >
              <Plus size={13.5} strokeWidth={2} />
              <span>{t('v1:r5b23.overviewR5.quickFindFund')}</span>
            </button>
            <button
              type="button"
              data-testid="holdings-batch-ocr-btn"
              onClick={() => setShowBatchOcrModal(true)}
              className="fv-btn"
            >
              <ScanText size={13.5} strokeWidth={1.75} />
              <span>{t('v1:progressive.quickBatchOcr')}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAccountDialog(true)}
              className="fv-btn"
            >
              <Building2 size={13.5} strokeWidth={1.75} />
              <span>{t('account.new')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAstAccountId(accounts[0]?.id ?? '')
                setShowAssetDialog(true)
              }}
              className="fv-btn fv-btn-primary"
            >
              <Plus size={13.5} strokeWidth={1.85} />
              <span>{t('asset.new')}</span>
            </button>
          </div>
        ) : activeTab === 'watchlist' ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="watchlist-ocr-import-btn"
              aria-expanded={showOcrPanel}
              onClick={() => setShowOcrPanel((v) => !v)}
              className="fv-btn fv-btn-primary"
            >
              <ScanText size={13.5} strokeWidth={1.85} />
              <span>{t('watchlistOcr.button')}</span>
            </button>
          </div>
        ) : null}
      </div>

      {activeTab === 'watchlist' ? (
        <div className="flex flex-col gap-4">
          {/* Bilingual Name / Symbol Quick Resolver */}
          <section
            data-testid="watchlist-name-resolver-panel"
            className="fv-panel flex flex-col gap-2.5 px-4 py-3"
          >
            <div className="relative flex items-center">
              <Search
                size={14}
                strokeWidth={1.75}
                className="pointer-events-none absolute left-2.5"
                style={{ color: 'var(--ink-muted)' }}
              />
              <input
                type={privacyBlur ? 'password' : 'text'}
                data-testid="watchlist-name-resolver-input"
                aria-label={t('resolvePlaceholder')}
                disabled={privacyBlur}
                value={privacyBlur && resolverQuery ? '••••••' : resolverQuery}
                onChange={(e) => setResolverQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !privacyBlur && resolverQuery.trim()) {
                    e.preventDefault()
                    void runResolveInstrumentQuery(resolverQuery)
                  }
                }}
                placeholder={t('resolvePlaceholder')}
                className="fv-input !h-8 w-full !pl-8 !pr-8 !text-[12px]"
              />
              {resolverQuery && !privacyBlur ? (
                <button
                  type="button"
                  onClick={() => {
                    setResolverQuery('')
                    setResolverCandidates([])
                    setResolverSearched(false)
                  }}
                  aria-label={t('cancel')}
                  className="fv-icon-btn absolute right-1.5 !h-6 !w-6"
                >
                  <X size={12.5} strokeWidth={1.75} />
                </button>
              ) : null}
            </div>

            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('resolveHint')}
            </div>

            {resolverCandidates.length > 0 ? (
              <div
                data-testid="watchlist-resolver-candidates"
                className="divide-y overflow-hidden rounded-[6px] border"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                {resolverCandidates.map((cand) => {
                  const isLocalCandidate = cand.matchedBy !== 'builtin_catalog'
                  const primaryName =
                    locale === 'en'
                      ? cand.nameEn
                        ? cand.nameEn
                        : ledgerText(cand.name)
                      : ledgerText(cand.name)
                  const showSecondaryEn =
                    locale !== 'en' && !isLocalCandidate && cand.nameEn && cand.nameEn !== cand.name
                  return (
                    <button
                      key={`${cand.market}:${cand.exchange}:${cand.instrumentType}:${cand.canonicalSymbol}`}
                      type="button"
                      data-testid={`watchlist-resolver-candidate-${cand.market}-${cand.canonicalSymbol}`}
                      data-matched-by={cand.matchedBy}
                      onClick={() => handleSelectResolvedCandidate(cand)}
                      className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{ backgroundColor: 'var(--bg-surface)' }}
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span
                          className="font-mono font-semibold tabular-nums"
                          style={{ color: 'var(--accent)' }}
                        >
                          {cand.symbol} · {cand.market}
                        </span>
                        <span
                          className="truncate font-medium"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {isLocalCandidate ? <MaskedValue value={primaryName} /> : primaryName}
                        </span>
                        {showSecondaryEn ? (
                          <span
                            className="truncate text-[11px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {cand.nameEn}
                          </span>
                        ) : null}
                        <Badge tone="neutral">{cand.currency}</Badge>
                      </div>

                      <span
                        className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium"
                        style={{ color: 'var(--accent)' }}
                      >
                        <Plus size={12} strokeWidth={1.9} />
                        <span>{t('intel:watchAdd')}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : resolverSearched && !resolvingQuery && resolverQuery.trim().length > 0 ? (
              <div
                data-testid="watchlist-resolver-empty"
                className="rounded-[6px] border px-3 py-2 text-[11.5px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-muted)'
                }}
              >
                {t('resolveNoMatch')}
              </div>
            ) : null}
          </section>

          {showOcrPanel ? (
            <section
              data-testid="watchlist-ocr-panel"
              className="fv-panel overflow-hidden !p-0"
            >
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
              >
                <div className="flex items-center gap-1.5">
                  <ScanText size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <h3
                    className="m-0 text-[13px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('watchlistOcr.title')}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowOcrPanel(false)}
                  className="fv-icon-btn"
                  aria-label={t('cancel')}
                >
                  <X size={14} strokeWidth={1.75} />
                </button>
              </div>

              <div className="flex flex-col gap-3 p-4">
                <textarea
                  data-testid="watchlist-ocr-textarea"
                  aria-label={t('watchlistOcr.title')}
                  rows={4}
                  disabled={privacyBlur}
                  value={privacyBlur && ocrRawText ? '••••••' : ocrRawText}
                  onChange={(e) => setOcrRawText(e.target.value)}
                  placeholder={t('watchlistOcr.placeholder')}
                  className="fv-input !h-auto w-full resize-y py-2 font-mono !text-[12px]"
                />

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    data-testid="watchlist-ocr-preview-btn"
                    disabled={ocrExtracting || ocrCommitting || !ocrRawText.trim()}
                    onClick={() => void handleExtractOcrWatchlist()}
                    className="fv-btn !h-7 !px-3 !text-[12px]"
                  >
                    <ScanText size={12.5} strokeWidth={1.85} />
                    <span>{t('watchlistOcr.previewBtn')}</span>
                  </button>

                  {ocrCandidates.length > 0 ? (
                    <button
                      type="button"
                      data-testid="watchlist-ocr-commit-btn"
                      disabled={
                        ocrExtracting || ocrCommitting || !ocrRawText.trim() || isOcrPreviewStale
                      }
                      onClick={() => void handleCommitOcrWatchlist()}
                      className="fv-btn fv-btn-primary !h-7 !px-3 !text-[12px]"
                    >
                      <Plus size={12.5} strokeWidth={1.85} />
                      <span>{t('watchlistOcr.commitBtn', { count: ocrCandidates.length })}</span>
                    </button>
                  ) : null}
                </div>

                {isOcrPreviewStale ? (
                  <div
                    role="status"
                    data-testid="watchlist-ocr-stale-notice"
                    className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                    style={{
                      backgroundColor: 'var(--status-warn-soft)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--status-warn)'
                    }}
                  >
                    <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
                    <span>{t('watchlistOcr.previewStaleNotice')}</span>
                  </div>
                ) : null}

                {ocrCandidates.length > 0 ? (
                  <div
                    data-testid="watchlist-ocr-candidates"
                    className="overflow-x-auto rounded-[6px] border"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <table className="w-full border-collapse text-left text-[12px]">
                      <thead>
                        <tr
                          className="border-b text-[11px] font-medium"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--ink-muted)'
                          }}
                        >
                          <th className="px-3 py-2">{t('intel:symbol')}</th>
                          <th className="px-3 py-2">{t('intel:name')}</th>
                          <th className="px-3 py-2">{t('asset.market')}</th>
                          <th className="px-3 py-2">{t('asset.currency')}</th>
                          <th className="px-3 py-2 text-right">{t('entryDialogs:dossier.targetBuy')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                        {ocrCandidates.map((cand, idx) => (
                          <tr key={`${cand.market}:${cand.symbol}:${idx}`}>
                            <td className="px-3 py-2 font-mono font-semibold tabular-nums">
                              <div className="flex items-center gap-1.5">
                                <span>{cand.symbol}</span>
                                <Badge tone={cand.confidence === 'high' ? 'ok' : 'neutral'}>
                                  {cand.confidence === 'high' ? t('intel:high') : t('intel:medium')}
                                </Badge>
                              </div>
                            </td>
                            <td className="px-3 py-2" style={{ color: 'var(--ink-primary)' }}>
                              <MaskedValue value={cand.name} />
                            </td>
                            <td className="px-3 py-2">
                              <Badge tone="neutral">{marketLabels[cand.market]}</Badge>
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                              {cand.currency}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              <MaskedValue
                                value={
                                  cand.targetBuyPriceScaled !== null
                                    ? formatPrice(
                                        locale,
                                        cand.targetBuyPriceScaled,
                                        cand.currency,
                                        2
                                      )
                                    : '--'
                                }
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          <Suspense fallback={<div className="fv-panel h-56 p-4" />}>
            <WatchlistPanel />
          </Suspense>
        </div>
      ) : null}
      {activeTab === 'market_kline' ? (
        <Suspense fallback={<div className="fv-panel h-56 p-4" />}>
          <PublicQuoteAndKlineWorkbench initialTarget={klineTarget} />
        </Suspense>
      ) : null}
      {activeTab === 'market_radar' ? (
        <MarketRadarPanel
          onOpenSymbolKline={(target) => {
            setKlineTarget(target)
            setActiveTab('market_kline')
          }}
        />
      ) : null}
      {activeTab === 'broker_live' ? <BrokerLiveHubPanel /> : null}
      {activeTab === 'activities' ? (
        <Suspense fallback={<div className="fv-panel h-56 p-4" />}>
          <ActivitiesExplorerPanel />
        </Suspense>
      ) : null}

      {activeTab === 'insights' ? (
        <Suspense fallback={<div className="fv-panel h-56 p-4" />}>
          <HoldingsInsightsBoard
            positions={positions}
            cashBalances={cashBalances}
            accounts={accounts}
            fxRates={fxRates}
            viewScope={viewScope}
            groupScopeKey={groupScopeKey}
            baseCurrency={baseCurrency}
            requestedDisplayCurrency={requestedDisplayCurrency}
            shownCurrency={shownCurrency}
            displayFxRateMicros={displayFxRateMicros}
            displayFxMissing={displayFxMissing}
            privacyBlur={privacyBlur}
            onSelectAsset={(assetId) => void openAssetReviewDrawer(assetId)}
          />
        </Suspense>
      ) : null}

      {activeTab === 'accounts' ? (
        <div data-testid="holdings-accounts-panel" className="flex flex-col gap-4">
          {/* A05: Multi-Account Directory with Create, Edit, Archive & Restore */}
          <section className="fv-panel overflow-hidden" data-testid="accounts-directory-section">
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="flex items-center gap-2">
                <Building2 size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <h2 className="m-0 text-[13px] font-semibold">
                  {t('tabs.accounts', { defaultValue: 'Accounts & Cash' })}
                </h2>
                <Badge tone="neutral">{accounts.length}</Badge>
              </div>
              <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  <input
                    type="checkbox"
                    data-testid="accounts-show-archived-toggle"
                    checked={showArchivedAccounts}
                    onChange={(e) => setShowArchivedAccounts(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  <span>{t('account.showArchived', { defaultValue: 'Show archived' })}</span>
                </label>
                <button
                  type="button"
                  data-testid="accounts-create-btn"
                  onClick={() => {
                    setEditingAccount(null)
                    setShowAccountDialog(true)
                  }}
                  className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Plus size={12.5} strokeWidth={2} />
                  <span>{t('v1:progressive.quickCreateAccount')}</span>
                </button>
              </div>
            </div>
            {(showArchivedAccounts ? allAccountsIncludingArchived : accounts).length === 0 ? (
              <div className="px-4 py-5 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('cash.empty')}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {(showArchivedAccounts ? allAccountsIncludingArchived : accounts).map((acc) => (
                  <div
                    key={acc.id}
                    data-testid={`account-row-${acc.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12.5px]"
                    style={{ opacity: acc.archived ? 0.65 : 1 }}
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          <MaskedValue value={ledgerText(acc.name)} />
                        </span>
                        <Badge tone="neutral">{t(`accountType.${acc.accountType}`)}</Badge>
                        <Badge tone="neutral">{acc.defaultCurrency}</Badge>
                        {acc.defaultTrackingMode ? (
                          <Badge tone="accent">
                            {t(`v1:trackingMode.${acc.defaultTrackingMode}.title`)}
                          </Badge>
                        ) : null}
                        {brokerApiAccountIds.has(acc.id) ? (
                          <Badge tone="ok" data-testid={`account-broker-api-badge-${acc.id}`}>
                            {t('v14:syncOverwrite.brokerPartitionBadge')}
                          </Badge>
                        ) : null}
                        {acc.archived ? (
                          <Badge tone="warn">
                            {t('account.archivedBadge', { defaultValue: 'Archived' })}
                          </Badge>
                        ) : null}
                      </div>
                      <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        <MaskedValue value={ledgerText(acc.institution)} />
                      </span>
                    </div>
                    <button
                      type="button"
                      data-testid={`account-edit-btn-${acc.id}`}
                      onClick={() => {
                        setEditingAccount(acc)
                        setShowAccountDialog(true)
                      }}
                      className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                    >
                      <Edit3 size={12} strokeWidth={1.85} />
                      <span>{t('account.editBtn', { defaultValue: 'Edit' })}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
          {renderCashAccountsSection()}
          {!isSimpleMode ? renderReconciliationSection() : null}
          {events.length > 0 ? renderRecentActivitySection() : null}
        </div>
      ) : null}

      {activeTab === 'strategy_tags' ? (
        <Suspense fallback={<div className="fv-panel h-56 p-4" />}>
          <StrategyTagsPanel viewScope={viewScope} groupScopeKey={groupScopeKey} />
        </Suspense>
      ) : null}
      {activeTab === 'composition' ? (
        <Suspense fallback={<div className="fv-panel h-56 p-4" />}>
          <PortfolioCompositionPanel />
        </Suspense>
      ) : null}
      {activeTab === 'taxonomy' ? (
        <Suspense fallback={<div className="fv-panel h-56 p-4" />}>
          <TaxonomyManagerPanel />
        </Suspense>
      ) : null}
      {activeTab === 'lookthrough' ? (
        <Suspense fallback={<div className="fv-panel h-56 p-4" />}>
        <div className="flex flex-col gap-4">
          <FundOverlapAndDiscoveryPanel
            funds={(() => {
              const grouped = new Map<string, typeof fundDisclosures>()
              for (const fd of fundDisclosures) {
                const key = fd.fundSymbol.trim().toUpperCase()
                const list = grouped.get(key) ?? []
                list.push(fd)
                grouped.set(key, list)
              }
              return Array.from(grouped.values()).map((records): FundWithDisclosures => {
                const sorted = [...records].sort((a, b) => b.disclosedAt.localeCompare(a.disclosedAt))
                const latest = sorted[0]
                const prior = sorted[1] ?? null
                return {
                  fundCode: latest.fundSymbol,
                  fundName: latest.fundName,
                  disclosureDate: latest.disclosedAt,
                  holdings: latest.holdings.map((h) => ({
                    symbol: h.underlyingSymbol,
                    name: h.underlyingName,
                    weightBps: h.weightBps
                  })),
                  previousHoldings: prior
                    ? prior.holdings.map((h) => ({
                        symbol: h.underlyingSymbol,
                        name: h.underlyingName,
                        weightBps: h.weightBps
                      }))
                    : undefined
                }
              })
            })()}
            privacyBlur={privacyBlur}
          />
          <LookthroughPanel />
        </div>
        </Suspense>
      ) : null}

      {activeTab === 'positions' ? (
        <>
          {/* C01+C07 + Round 5 P0-01: Honest Multi-Account QDII / OTC Fund Reference Estimate Banner (isolated from official NAV/TWR/XIRR) */}
          {portfolioQdiiEstimates.length > 0 ? (
            <QdiiReferenceBanner
              estimates={portfolioQdiiEstimates}
              deviations={[]}
              enabled={uiPreferences.qdiiEstimateEnabled}
              privacyBlur={privacyBlur}
              onToggleEnabled={(next) =>
                updateUiPreferences({ qdiiEstimateEnabled: next })
              }
              currency={baseCurrency}
              hotQdiiEstimates={hotQdiiEstimates}
            />
          ) : null}

          {/* Header Filter Toolbar (Above the Fold: Precision Holdings First) */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex items-center">
                <Search
                  size={14}
                  strokeWidth={1.75}
                  className="pointer-events-none absolute left-2.5"
                  style={{ color: 'var(--ink-muted)' }}
                />
                <input
                  type={privacyBlur ? 'password' : 'text'}
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder={t('positions.search')}
                  aria-label={t('positions.search')}
                  className="fv-input !h-8 !w-[220px] !pl-8 !text-[12.5px]"
                />
              </div>

              <select
                aria-label={t('positions.filterAccount')}
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
                className="fv-select !h-8 !w-auto max-w-[260px] !text-[12.5px]"
              >
                <option value="ALL">{t('positions.allAccounts', { total: accounts.length })}</option>
                {accounts.map((a, idx) => (
                  <option key={a.id} value={a.id}>
                    {privacyBlur ? `•••••• #${idx + 1}` : ledgerText(a.name)}
                  </option>
                ))}
              </select>

              {/* Flat List vs Grouped by Asset Class Toggle */}
              <div
                data-testid="holdings-view-mode-toggle"
                role="group"
                aria-label={t('positions.viewModeAria', { defaultValue: 'Holdings layout mode' })}
                className="fv-segmented"
              >
                <button
                  type="button"
                  data-testid="holdings-view-mode-flat"
                  aria-pressed={positionsViewMode === 'flat'}
                  data-active={positionsViewMode === 'flat' ? 'true' : undefined}
                  onClick={() => setPositionsViewMode('flat')}
                  className="fv-segmented-btn !h-7 !text-[11.5px]"
                >
                  <List size={12.5} strokeWidth={1.85} />
                  <span>{t('positions.viewFlat', { defaultValue: 'Flat List' })}</span>
                </button>
                <button
                  type="button"
                  data-testid="holdings-view-mode-grouped"
                  aria-pressed={positionsViewMode === 'grouped'}
                  data-active={positionsViewMode === 'grouped' ? 'true' : undefined}
                  onClick={() => setPositionsViewMode('grouped')}
                  className="fv-segmented-btn !h-7 !text-[11.5px]"
                >
                  <Layers size={12.5} strokeWidth={1.85} />
                  <span>
                    {t('positions.viewGrouped', { defaultValue: 'Grouped by Asset Class' })}
                  </span>
                </button>
              </div>
            </div>

            {/* Portfolio Time Machine Date Selector + Quick Presets */}
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="hidden items-center gap-1 xl:flex">
                {(
                  [
                    { id: '1w', date: offsetDaysIso(7), label: t('v1:r7.holdings.timeMachinePreset1w') },
                    { id: '1m', date: offsetDaysIso(30), label: t('v1:r7.holdings.timeMachinePreset1m') },
                    { id: 'ytd', date: startOfYearIso(), label: t('v1:r7.holdings.timeMachinePresetYtd') }
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`time-machine-preset-${preset.id}`}
                    disabled={loadingTimeMachine}
                    onClick={() => {
                      setTimeMachineDateInput(preset.date)
                      void handleLoadTimeMachineDate(preset.date)
                    }}
                    className="rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor:
                        isTimeMachineActive && timeMachineHoldings?.asOfDate === preset.date
                          ? 'var(--status-warn-soft)'
                          : 'var(--bg-subtle)',
                      borderColor:
                        isTimeMachineActive && timeMachineHoldings?.asOfDate === preset.date
                          ? 'var(--status-warn-border)'
                          : 'var(--border-hairline)',
                      color:
                        isTimeMachineActive && timeMachineHoldings?.asOfDate === preset.date
                          ? 'var(--status-warn)'
                          : 'var(--ink-secondary)'
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <input
                type="date"
                data-testid="holdings-time-machine-date"
                aria-label={t('v1:r7.holdings.timeMachineLabel')}
                max={todayIso()}
                value={timeMachineDateInput}
                onChange={(e) => {
                  const next = e.target.value
                  setTimeMachineDateInput(next)
                  if (/^\d{4}-\d{2}-\d{2}$/.test(next)) {
                    void handleLoadTimeMachineDate(next)
                  }
                }}
                className="fv-input !h-8 !w-[138px] font-mono-num !text-[12px]"
              />
              <button
                type="button"
                data-testid="holdings-time-machine-btn"
                disabled={loadingTimeMachine}
                onClick={() => void handleLoadTimeMachineDate(timeMachineDateInput)}
                className="fv-btn !h-8 !px-2.5 !text-[12px]"
                style={
                  isTimeMachineActive
                    ? {
                        backgroundColor: 'var(--status-warn-soft)',
                        borderColor: 'var(--status-warn-border)',
                        color: 'var(--status-warn)'
                      }
                    : undefined
                }
                title={t('v1:r7.holdings.timeMachineHint')}
              >
                {loadingTimeMachine ? (
                  <RefreshCw size={12.5} strokeWidth={1.85} className="fv-spin" />
                ) : (
                  <History size={12.5} strokeWidth={1.85} />
                )}
                <span>{t('v1:r7.holdings.timeMachineLabel')}</span>
              </button>
            </div>
          </div>

          {presentClasses.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setClassFilter('ALL')}
                className="rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                style={{
                  backgroundColor: classFilter === 'ALL' ? 'var(--accent-soft)' : 'transparent',
                  borderColor: classFilter === 'ALL' ? 'var(--accent-border)' : 'var(--border-hairline)',
                  color: classFilter === 'ALL' ? 'var(--accent)' : 'var(--ink-secondary)'
                }}
              >
                {t('positions.allClasses', {
                  total: isTimeMachineActive ? timeMachineHoldings.holdings.length : positions.length
                })}
              </button>
              {presentClasses.map((cls) => (
                <button
                  key={cls}
                  type="button"
                  onClick={() => setClassFilter(cls)}
                  className="rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                  style={{
                    backgroundColor: classFilter === cls ? 'var(--accent-soft)' : 'transparent',
                    borderColor: classFilter === cls ? 'var(--accent-border)' : 'var(--border-hairline)',
                    color: classFilter === cls ? 'var(--accent)' : 'var(--ink-secondary)'
                  }}
                >
                  {classLabels[cls] ?? cls}
                </button>
              ))}
            </div>
          ) : null}

          {/* Amber Historical Replay Banner when viewing Portfolio Time Machine */}
          {timeMachineHoldings ? (
            <div
              role="status"
              data-testid="holdings-time-machine-banner"
              className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border px-4 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--status-warn)' }}>
                  <History size={14} strokeWidth={1.9} />
                  <span>
                    {t('v1:r7.holdings.timeMachineBanner', {
                      date: timeMachineHoldings.asOfDate
                    })}
                  </span>
                </span>
                <span className="font-mono-num text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('timeMachine.netWorthLabel', { defaultValue: 'Net Worth:' })}{' '}
                  <MaskedValue
                    value={formatDisplayFromBase(timeMachineHoldings.totalNetWorthBaseMinor)}
                    className="font-semibold"
                  />
                </span>
                <span className="font-mono-num text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('timeMachine.marketValueLabel', { defaultValue: 'Holdings:' })}{' '}
                  <MaskedValue
                    value={formatDisplayFromBase(timeMachineHoldings.totalMarketValueBaseMinor)}
                  />
                </span>
                <span className="font-mono-num text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('timeMachine.cashLabel', { defaultValue: 'Cash:' })}{' '}
                  <MaskedValue
                    value={formatDisplayFromBase(timeMachineHoldings.totalCashBaseMinor)}
                  />
                </span>
                {timeMachineHoldings.missingPriceCount > 0 ? (
                  <Badge tone="warn">
                    {t('timeMachine.missingPricesBadge', {
                      count: timeMachineHoldings.missingPriceCount,
                      defaultValue: '{{count}} missing quote(s)'
                    })}
                  </Badge>
                ) : null}
                {timeMachineHoldings.missingFxCurrencies.length > 0 ? (
                  <Badge tone="warn">
                    {t('timeMachine.missingFxBadge', {
                      currencies: timeMachineHoldings.missingFxCurrencies.join(', '),
                      defaultValue: 'Missing FX: {{currencies}}'
                    })}
                  </Badge>
                ) : null}
              </div>

              <button
                type="button"
                data-testid="holdings-time-machine-reset-btn"
                onClick={() => {
                  clearTimeMachineHoldings()
                  setTimeMachineDateInput(todayIso())
                }}
                className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
              >
                <RotateCcw size={12} strokeWidth={1.85} />
                <span>{t('v1:r7.holdings.backToToday')}</span>
              </button>
            </div>
          ) : null}

          {/* Holdings Ledger Table (Primary Above-The-Fold Focus) */}
          <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <h2 className="m-0 text-[13px] font-semibold">
            {t('positions.title', { total: displayedRowCount })}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {!isTimeMachineActive &&
            positions.length > 0 &&
            positions.some((p) => p.missingPrice || p.missingFx || p.marketValueBaseMinor === null) ? (
              <Badge tone="warn">
                <span data-testid="holdings-valuation-coverage">
                  {t('v1:progressive.valuationCoverage', {
                    priced: positions.filter(
                      (p) => !p.missingPrice && !p.missingFx && p.marketValueBaseMinor !== null
                    ).length,
                    total: positions.length
                  })}
                </span>
              </Badge>
            ) : null}
            {isTimeMachineActive ? (
              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('timeMachine.tableHint', {
                  date: timeMachineHoldings.asOfDate,
                  defaultValue: 'Historical point-in-time valuation ({{date}})'
                })}
              </span>
            ) : !isSimpleMode ? (
              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('positions.precision')}
              </span>
            ) : null}
          </div>
        </div>

        {displayedRowCount === 0 ? (
          <div className="p-6">
            <EmptyState
              compact
              icon={<Search size={18} strokeWidth={1.75} />}
              title={t('positions.empty')}
              description={t('positions.emptyHint')}
            />
          </div>
        ) : (
          <div
            ref={positionsScrollRef}
            data-virtualized={positionsVirtual.isVirtualized ? 'true' : 'false'}
            className={
              !isTimeMachineActive &&
              positionsViewMode === 'flat' &&
              filteredPositions.length > POSITIONS_VIRTUAL_THRESHOLD
                ? 'max-h-[68vh] overflow-auto'
                : 'overflow-x-auto'
            }
          >
            <table className="w-full min-w-[1000px] border-collapse text-left text-[12.5px]">
              <thead
                className={
                  !isTimeMachineActive &&
                  positionsViewMode === 'flat' &&
                  filteredPositions.length > POSITIONS_VIRTUAL_THRESHOLD
                    ? 'sticky top-0 z-10'
                    : undefined
                }
              >
                <tr
                  className="border-b text-[11.5px] font-medium"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="px-4 py-2">
                    <button
                      type="button"
                      onClick={() => toggleSort('name')}
                      className="inline-flex items-center gap-1 hover:text-[var(--ink-primary)]"
                    >
                      <span>{t('positions.asset')}</span>
                      <ArrowUpDown size={11.5} />
                    </button>
                  </th>
                  <th className="px-3 py-2">{t('positions.account')}</th>
                  <th className="px-3 py-2 text-right">{t('positions.quantity')}</th>
                  <th className="px-3 py-2 text-right">{t('positions.price')}</th>
                  <th className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('value')}
                      className="inline-flex items-center gap-1 hover:text-[var(--ink-primary)]"
                    >
                      <span>{t('positions.value', { currency: shownCurrency })}</span>
                      <ArrowUpDown size={11.5} />
                    </button>
                  </th>
                  <th className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('pnl')}
                      className="inline-flex items-center gap-1 hover:text-[var(--ink-primary)]"
                    >
                      <span>{t('positions.pnl')}</span>
                      <ArrowUpDown size={11.5} />
                    </button>
                  </th>
                  <th className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('returnRatio')}
                      className="inline-flex items-center gap-1 hover:text-[var(--ink-primary)]"
                    >
                      <span>{t('positions.return')}</span>
                      <ArrowUpDown size={11.5} />
                    </button>
                  </th>
                  <th className="px-4 py-2 text-right">
                    {isTimeMachineActive
                      ? t('timeMachine.weightCol', { defaultValue: 'Weight' })
                      : t('actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {isTimeMachineActive ? (
                  positionsViewMode === 'grouped' ? (
                    groupedTimeMachineHoldings.map((group) => {
                      const isCollapsed = collapsedGroups.has(group.assetClass)
                      return (
                        <Fragment key={`tm-grp-${group.assetClass}`}>
                          {renderGroupHeaderRow({
                            assetClass: group.assetClass,
                            count: group.items.length,
                            marketValueBaseMinor: group.marketValueBaseMinor,
                            totalPnlBaseMinor: group.totalPnlBaseMinor,
                            weightRatio: group.weightRatio
                          })}
                          {!isCollapsed ? group.items.map(renderTimeMachineRow) : null}
                        </Fragment>
                      )
                    })
                  ) : (
                    filteredTimeMachineHoldings.map(renderTimeMachineRow)
                  )
                ) : positionsViewMode === 'grouped' ? (
                  groupedPositions.map((group) => {
                    const isCollapsed = collapsedGroups.has(group.assetClass)
                    return (
                      <Fragment key={`live-grp-${group.assetClass}`}>
                        {renderGroupHeaderRow({
                          assetClass: group.assetClass,
                          count: group.items.length,
                          marketValueBaseMinor: group.marketValueBaseMinor,
                          totalPnlBaseMinor: group.totalPnlBaseMinor,
                          weightRatio: group.weightRatio
                        })}
                        {!isCollapsed ? group.items.map(renderLivePositionRow) : null}
                      </Fragment>
                    )
                  })
                ) : (
                  <>
                    {positionsVirtual.topSpacerPx > 0 ? (
                      <tr
                        aria-hidden="true"
                        data-virtual-spacer="top"
                        className="!border-0"
                        style={{ height: `${positionsVirtual.topSpacerPx}px` }}
                      >
                        <td
                          colSpan={8}
                          style={{ height: `${positionsVirtual.topSpacerPx}px`, padding: 0, border: 0 }}
                        />
                      </tr>
                    ) : null}
                    {visiblePositions.map(renderLivePositionRow)}
                    {positionsVirtual.bottomSpacerPx > 0 ? (
                      <tr
                        aria-hidden="true"
                        data-virtual-spacer="bottom"
                        className="!border-0"
                        style={{ height: `${positionsVirtual.bottomSpacerPx}px` }}
                      >
                        <td
                          colSpan={8}
                          style={{ height: `${positionsVirtual.bottomSpacerPx}px`, padding: 0, border: 0 }}
                        />
                      </tr>
                    ) : null}
                  </>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Below-the-Fold Cash, Reconciliation, Risk & Recent Ledger Activity (B16: clean everyday & empty mode) */}
      {accounts.length > 0 || positions.length > 0 ? renderCashAccountsSection() : null}
      {!isSimpleMode && (accounts.length > 0 || positions.length > 0) ? renderReconciliationSection() : null}
      {!isSimpleMode && (accounts.length > 0 || positions.length > 0) ? (
        <RiskExposureBar
          displayCurrency={requestedDisplayCurrency}
          displayFxMicros={displayFxRateMicros}
          displayFxMissing={displayFxMissing}
        />
      ) : null}
      {events.length > 0 || positions.length > 0 ? renderRecentActivitySection() : null}
        </>
      ) : null}

      {/* Manual Price Override Dialog */}
      <Dialog
        open={Boolean(overrideTarget)}
        onClose={() => setOverrideTarget(null)}
        title={overrideTarget ? t('override.titleForAsset', { name: ledgerText(overrideTarget.asset.name) }) : t('override.title')}
        description={t('override.description')}
        widthClass="max-w-[600px]"
        footer={
          overrideTarget ? (
            <>
              {overrideTarget.isManualOverride ? (
                <button
                  type="button"
                  onClick={() => void handleClearManualPrice(overrideTarget)}
                  className="fv-btn mr-auto"
                >
                  <RotateCcw size={13} strokeWidth={1.75} />
                  <span>{t('override.restore')}</span>
                </button>
              ) : null}
              <button type="button" onClick={() => setOverrideTarget(null)} className="fv-btn">
                {t('cancel')}
              </button>
              <button
                type="submit"
                form="manual-override-form"
                disabled={savingOverride}
                className="fv-btn fv-btn-primary"
              >
                {savingOverride ? t('saving') : t('override.save')}
              </button>
            </>
          ) : null
        }
      >
        {overrideTarget ? (
          <form id="manual-override-form" onSubmit={handleSaveManualPrice} className="flex flex-col gap-3">
            <MaskedNumberInput
              label={t('override.price', { currency: overrideTarget.asset.currency, unit: t(`unit.${overrideTarget.asset.priceUnit}`) })}
              value={overridePriceStr}
              onChange={setOverridePriceStr}
              prefix={overrideTarget.asset.currency}
              autoFocus
              required
            />
          </form>
        ) : null}
      </Dialog>

      {/* Confirm Pending OTC Fund Dialog */}
      <Dialog
        open={Boolean(confirmTargetSub)}
        onClose={() => setConfirmTargetSub(null)}
        title={
          confirmTargetSub
            ? t('subscription.titleForAsset', { name: ledgerText(confirmTargetSub.assetName) })
            : t('subscription.title')
        }
        description={
          confirmTargetSub
            ? t('subscription.descriptionForDate', { date: formatDate(locale, confirmTargetSub.eventDate) })
            : t('subscription.description')
        }
        widthClass="max-w-[460px]"
        footer={
          <>
            <button type="button" onClick={() => setConfirmTargetSub(null)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="confirm-pending-fund-form"
              disabled={confirmingFund}
              className="fv-btn fv-btn-primary"
            >
              {confirmingFund ? t('subscription.submitting') : t('subscription.submit')}
            </button>
          </>
        }
      >
        <form
          id="confirm-pending-fund-form"
          onSubmit={handleConfirmPendingFund}
          className="flex flex-col gap-3"
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmMode('confirmed')}
              className={`fv-btn flex-1 ${confirmMode === 'confirmed' ? 'fv-btn-primary' : ''}`}
            >
              {t('subscription.confirm')}
            </button>
            <button
              type="button"
              onClick={() => setConfirmMode('cancelled')}
              className={`fv-btn flex-1 ${confirmMode === 'cancelled' ? 'fv-btn-danger' : ''}`}
            >
              {t('subscription.cancel')}
            </button>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="confirm-fund-date" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('subscription.date')}
            </label>
            <input
              id="confirm-fund-date"
              type="date"
              value={confirmDate}
              onChange={(e) => setConfirmDate(e.target.value)}
              className="fv-input"
              required
            />
          </div>

          {confirmMode === 'confirmed' ? (
            <>
              <MaskedNumberInput
                label={t('subscription.nav')}
                value={confirmNavStr}
                onChange={setConfirmNavStr}
                placeholder={t('subscription.navExample')}
                required
              />
              <MaskedNumberInput
                label={t('subscription.units')}
                value={confirmUnitsStr}
                onChange={setConfirmUnitsStr}
                placeholder={t('subscription.unitsExample')}
                required
              />
              <MaskedNumberInput
                label={t('subscription.fee')}
                value={confirmFeeStr}
                onChange={setConfirmFeeStr}
                placeholder="0.00"
              />
            </>
          ) : (
            <div
              className="flex items-start gap-2 rounded-[6px] border p-3 text-[12px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--status-warn)' }} />
              <span>{t('subscription.refund')}</span>
            </div>
          )}
        </form>
      </Dialog>

      {/* Create Account Modal */}
      <AccountModal
        open={showAccountDialog}
        editingAccount={editingAccount}
        onClose={() => {
          setShowAccountDialog(false)
          setEditingAccount(null)
        }}
      />

      <BatchOcrReconcileModal
        open={showBatchOcrModal}
        onClose={() => setShowBatchOcrModal(false)}
        existingPositions={positions.map((p) => ({
          accountId: p.asset.accountId,
          symbol: p.asset.symbol,
          name: ledgerText(p.asset.name),
          quantity: Number(fromScaledQty(p.quantityScaled, true)) || 0,
          avgCost: Number(fromScaledPrice(p.avgCostUnitPriceScaled, 4)) || null,
          currency: p.asset.currency
        }))}
        accounts={accounts.map((a) => ({
          id: a.id,
          name: ledgerText(a.name),
          currency: a.defaultCurrency
        }))}
        privacyBlur={privacyBlur}
        onPickScreenshots={async (): Promise<OcrExtractedRow[]> => {
          const parsed = await pickAndParseOcrImage({})
          if (!parsed || !parsed.ok) return []
          return parsed.data.candidates
            .filter((r) => Boolean(r.symbol && r.symbol.trim()))
            .map((r, idx) => ({
              id: `ocr-${Date.now()}-${idx}`,
              sourceFileName: parsed.data.engineUsed,
              symbol: r.symbol ?? '',
              name: r.name || r.symbol || '',
              quantity: r.quantityText ? Number(r.quantityText) || 0 : 0,
              avgCost: r.priceText ? Number(r.priceText) || 0 : 0,
              currency: r.currencyGuess ?? baseCurrency
            }))
        }}
        onCommitBatch={async (payload: BatchOcrCommitPayload) => {
          const batchKey = payload.batchIdempotencyKey
          const OCR_COMMITTED_STORAGE_KEY = 'gildstep.ocrCommittedBatchKeys.v1'
          let storedKeys: string[] = []
          try {
            const raw = window.localStorage.getItem(OCR_COMMITTED_STORAGE_KEY)
            if (raw) {
              const parsed = JSON.parse(raw) as unknown
              if (Array.isArray(parsed)) {
                storedKeys = parsed.filter((item): item is string => typeof item === 'string')
              }
            }
          } catch {
            storedKeys = []
          }
          if (
            batchKey &&
            (committedOcrBatchKeysRef.current.has(batchKey) || storedKeys.includes(batchKey))
          ) {
            pushToast({ tone: 'warn', title: t('v1:truthP0.ocrDuplicateSkipped') })
            return
          }

          const targetAcc = accounts.find((a) => a.id === payload.accountId)
          const ocrNote = t('v1:truthP0.ocrReconcileNote')
          let appliedAny = false
          for (const row of payload.rows) {
            if (row.action === 'unchanged') continue
            const symUpper = row.symbol.trim().toUpperCase()
            if (!symUpper || row.quantity <= 0) continue
            let targetAsset = assets.find(
              (a) => a.symbol.toUpperCase() === symUpper && a.accountId === payload.accountId
            )
            if (!targetAsset) {
              const classified = classifyOcrSymbolInstrument(
                symUpper,
                targetAcc?.defaultCurrency ?? baseCurrency
              )
              const createRes = await runEpochGuarded(
                (api) =>
                  api.upsertAsset({
                    symbol: symUpper,
                    name: row.name || symUpper,
                    market: classified.market,
                    assetClass: classified.assetClass,
                    currency: classified.currency,
                    priceUnit: 'share',
                    quoteMode: 'auto',
                    trackingMode: 'ledger',
                    lotSizeScaled: classified.lotSizeUnits * QTY_SCALE,
                    allowFractional: classified.allowFractional,
                    defaultFeeBps: 3,
                    includeInInvestment: true,
                    accountId: payload.accountId
                  }),
                (created) => {
                  targetAsset = created
                }
              )
              if (!createRes || !createRes.ok) continue
            }
            if (!targetAsset) continue
            const qtyScaled = toScaledQty(String(row.quantity))
            const costScaled = row.avgCost > 0 ? toScaledPrice(String(row.avgCost)) : undefined
            const existingPos = positions.find(
              (p) => p.assetId === targetAsset!.id && p.accountId === payload.accountId
            )
            if (row.action === 'calibrate_shares' || (existingPos && existingPos.quantityScaled > 0)) {
              if (existingPos && Math.abs(existingPos.quantityScaled - qtyScaled) < 1) {
                continue
              }
              await runEpochGuarded(
                (api) =>
                  api.recordTrade({
                    eventType: 'CALIBRATE_SHARES',
                    eventDate: todayIso(),
                    accountId: payload.accountId,
                    assetId: targetAsset!.id,
                    linkCashAccount: false,
                    cashAccountId: null,
                    quantityScaled: qtyScaled,
                    unitPriceScaled: costScaled,
                    grossAmountMinor: 0,
                    feeMinor: 0,
                    taxMinor: 0,
                    currency: targetAsset!.currency,
                    note: ocrNote
                  }),
                () => {
                  appliedAny = true
                }
              )
            } else {
              await runEpochGuarded(
                (api) =>
                  api.recordTrade({
                    eventType: 'OPENING_POSITION',
                    eventDate: todayIso(),
                    accountId: payload.accountId,
                    assetId: targetAsset!.id,
                    linkCashAccount: false,
                    cashAccountId: null,
                    quantityScaled: qtyScaled,
                    unitPriceScaled: costScaled,
                    grossAmountMinor:
                      row.avgCost > 0 ? toMinorUnits(String(row.quantity * row.avgCost), targetAsset!.currency) : 0,
                    feeMinor: 0,
                    taxMinor: 0,
                    currency: targetAsset!.currency,
                    note: ocrNote
                  }),
                () => {
                  appliedAny = true
                }
              )
            }
          }
          if (appliedAny && batchKey) {
            committedOcrBatchKeysRef.current.add(batchKey)
            try {
              const nextStored = [...storedKeys.filter((k) => k !== batchKey), batchKey].slice(-64)
              window.localStorage.setItem(OCR_COMMITTED_STORAGE_KEY, JSON.stringify(nextStored))
            } catch {
              // ignore storage failures
            }
          }
          await loadWorkbenchData()
        }}
      />

      {/* Create Asset Dialog */}
      <Dialog
        open={showAssetDialog}
        onClose={() => setShowAssetDialog(false)}
        title={t('asset.title')}
        description={t('asset.description')}
        widthClass="max-w-[600px]"
        footer={
          <>
            <button type="button" onClick={() => setShowAssetDialog(false)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="create-asset-form"
              disabled={savingAst}
              className="fv-btn fv-btn-primary"
            >
              {savingAst ? t('creating') : t('asset.create')}
            </button>
          </>
        }
      >
        <form id="create-asset-form" onSubmit={handleCreateAsset} className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="ast-symbol" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('asset.symbol')}
              </label>
              <input
                id="ast-symbol"
                type="text"
                value={astSymbol}
                onChange={(e) => setAstSymbol(e.target.value)}
                placeholder={t('asset.symbolExample')}
                className="fv-input font-mono"
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ast-name" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('asset.name')}
              </label>
              <input
                id="ast-name"
                type="text"
                value={astName}
                onChange={(e) => setAstName(e.target.value)}
                placeholder={t('asset.nameExample')}
                className="fv-input"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="ast-market" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('asset.market')}
              </label>
              <select
                id="ast-market"
                value={astMarket}
                onChange={(e) => {
                  const m = e.target.value as Market
                  setAstMarket(m)
                  if (m === 'GOLD_CN') {
                    setAstCurrency('CNY')
                    setAstPriceUnit('gram')
                    setAstClass('gold')
                  } else if (m === 'GOLD_INTL') {
                    setAstCurrency('USD')
                    setAstPriceUnit('oz')
                    setAstClass('gold')
                  } else if (m === 'CN_OTC_FUND') {
                    setAstCurrency('CNY')
                    setAstPriceUnit('unit_nav')
                    setAstClass('mutual_fund')
                  } else if (m === 'CRYPTO') {
                    setAstCurrency('USD')
                    setAstPriceUnit('coin')
                    setAstClass('crypto')
                    setAstLotSize('0.0001')
                  } else if (m === 'JP') {
                    setAstCurrency('JPY')
                    setAstPriceUnit('share')
                    setAstClass('equity_global')
                    setAstLotSize('100')
                  } else if (m === 'KR') {
                    setAstCurrency('KRW')
                    setAstPriceUnit('share')
                    setAstClass('equity_global')
                    setAstLotSize('1')
                  } else if (m === 'HK') {
                    setAstCurrency('HKD')
                    setAstPriceUnit('share')
                    setAstClass('equity_hk')
                  } else if (m === 'US') {
                    setAstCurrency('USD')
                    setAstPriceUnit('share')
                    setAstClass('equity_us')
                    setAstLotSize('1')
                  } else if (m === 'CN_A') {
                    setAstCurrency('CNY')
                    setAstPriceUnit('share')
                    setAstClass('equity_cn')
                    setAstLotSize('100')
                  } else if (m === 'CN_ETF') {
                    setAstCurrency('CNY')
                    setAstPriceUnit('share')
                    setAstClass('etf')
                    setAstLotSize('100')
                  }
                }}
                className="fv-select"
              >
                {MARKETS.map((m) => (
                  <option key={m} value={m}>
                    {marketLabels[m]}{m === 'GOLD_CN' ? ' (CNY/g)' : m === 'GOLD_INTL' ? ' (USD/oz)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ast-class" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('asset.class')}
              </label>
              <select
                id="ast-class"
                value={astClass}
                onChange={(e) => {
                  const c = e.target.value as AssetClass
                  setAstClass(c)
                  if (isNonInvestmentAssetClass(c)) {
                    setAstIncludeInv(false)
                    setAstTracking('calibration')
                    setAstQuoteMode('manual')
                  }
                }}
                className="fv-select"
              >
                {ASSET_CLASSES.map((c) => (
                  <option key={c} value={c}>
                    {classLabels[c]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ast-account" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('asset.account')}
              </label>
              <select
                id="ast-account"
                value={astAccountId || accounts[0]?.id || ''}
                onChange={(e) => setAstAccountId(e.target.value)}
                className="fv-select"
              >
                {accounts.map((a, idx) => (
                  <option key={a.id} value={a.id}>
                    {privacyBlur ? `•••••• #${idx + 1}` : ledgerText(a.name)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2.5">
            <div className="flex flex-col gap-1">
              <label htmlFor="ast-curr" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('asset.currency')}
              </label>
              <select
                id="ast-curr"
                disabled={astMarket === 'GOLD_CN' || astMarket === 'GOLD_INTL'}
                value={astCurrency}
                onChange={(e) => setAstCurrency(e.target.value as CurrencyCode)}
                className="fv-select"
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ast-unit" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('asset.unit')}
              </label>
              <select
                id="ast-unit"
                disabled={astMarket === 'GOLD_CN' || astMarket === 'GOLD_INTL'}
                value={astPriceUnit}
                onChange={(e) => setAstPriceUnit(e.target.value as PriceUnit)}
                className="fv-select"
              >
                {PRICE_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {t(`unit.${u}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ast-lot" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('asset.lot')}
              </label>
              <input
                id="ast-lot"
                type="text"
                value={astLotSize}
                onChange={(e) => setAstLotSize(e.target.value)}
                className="fv-input tabular-nums"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ast-fee" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('asset.fee')}
              </label>
              <input
                id="ast-fee"
                type="number"
                min={0}
                max={10000}
                value={astFeeBps}
                onChange={(e) => setAstFeeBps(e.target.value)}
                className="fv-input tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[12.5px]">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                disabled={isNonInvestmentAssetClass(astClass)}
                checked={isNonInvestmentAssetClass(astClass) ? false : astIncludeInv}
                onChange={(e) => setAstIncludeInv(e.target.checked)}
              />
              <span>{t('include')}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={astTracking === 'calibration'}
                onChange={(e) => setAstTracking(e.target.checked ? 'calibration' : 'ledger')}
              />
              <span>{t('asset.balance')}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={astQuoteMode === 'auto'}
                onChange={(e) => setAstQuoteMode(e.target.checked ? 'auto' : 'manual')}
              />
              <span>{t('asset.auto')}</span>
            </label>
          </div>
        </form>
      </Dialog>

      {/* Quick-Add Watchlist Dialog Pre-Filled From Name/Symbol Resolver */}
      <Dialog
        open={showQuickWatchDialog}
        onClose={() => setShowQuickWatchDialog(false)}
        title={t('intel:newSymbol')}
        description={t('intel:watchNotice')}
        widthClass="max-w-[540px]"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowQuickWatchDialog(false)}
              className="fv-btn"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="quick-resolver-watchlist-form"
              disabled={savingQuickWatch}
              className="fv-btn fv-btn-primary"
            >
              {savingQuickWatch ? t('saving') : t('intel:addToWatch')}
            </button>
          </>
        }
      >
        <form
          id="quick-resolver-watchlist-form"
          data-testid="quick-resolver-watchlist-form"
          onSubmit={(e) => void handleSaveQuickWatchlist(e)}
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-wl-symbol"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('intel:symbolRequired')}
              </label>
              <input
                id="quick-wl-symbol"
                data-testid="quick-wl-symbol-input"
                type="text"
                value={quickWatchSymbol}
                onChange={(e) => setQuickWatchSymbol(e.target.value)}
                placeholder={t('intel:watchSymbolHint')}
                className="fv-input font-mono-num"
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-wl-name"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('intel:nameRequired')}
              </label>
              <input
                id="quick-wl-name"
                data-testid="quick-wl-name-input"
                type={privacyBlur ? 'password' : 'text'}
                value={privacyBlur && quickWatchName ? '••••••' : quickWatchName}
                disabled={privacyBlur}
                onChange={(e) => setQuickWatchName(e.target.value)}
                placeholder={t('intel:watchNameHint')}
                className="fv-input"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-wl-market"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('intel:market')}
              </label>
              <select
                id="quick-wl-market"
                value={quickWatchMarket}
                onChange={(e) => setQuickWatchMarket(e.target.value as Market)}
                className="fv-select"
              >
                {MARKETS.map((m) => (
                  <option key={m} value={m}>
                    {marketLabels[m]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-wl-currency"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('intel:currency')}
              </label>
              <select
                id="quick-wl-currency"
                value={quickWatchCurrency}
                onChange={(e) => setQuickWatchCurrency(e.target.value as CurrencyCode)}
                className="fv-select"
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-wl-class"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('intel:assetClass')}
              </label>
              <select
                id="quick-wl-class"
                value={quickWatchClass}
                onChange={(e) => setQuickWatchClass(e.target.value as AssetClass)}
                className="fv-select"
              >
                {ASSET_CLASSES.map((c) => (
                  <option key={c} value={c}>
                    {classLabels[c]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-wl-unit"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('intel:priceUnit')}
              </label>
              <select
                id="quick-wl-unit"
                value={quickWatchUnit}
                onChange={(e) => setQuickWatchUnit(e.target.value as PriceUnit)}
                className="fv-select"
              >
                {PRICE_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {t(`unit.${u}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <MaskedNumberInput
              label={t('intel:buyLabel', { currency: quickWatchCurrency })}
              value={quickWatchTargetStr}
              onChange={setQuickWatchTargetStr}
              prefix={quickWatchCurrency}
              placeholder={t('intel:buyExample')}
            />
            <div className="flex flex-col gap-1">
              <label
                htmlFor="quick-wl-strategy"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('intel:strategyTag')}
              </label>
              <input
                id="quick-wl-strategy"
                type={privacyBlur ? 'password' : 'text'}
                value={privacyBlur && quickWatchStrategy ? '••••••' : quickWatchStrategy}
                disabled={privacyBlur}
                onChange={(e) => setQuickWatchStrategy(e.target.value)}
                placeholder={t('intel:strategyHint')}
                className="fv-input"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="quick-wl-thesis"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('intel:thesisLabel')}
            </label>
            <textarea
              id="quick-wl-thesis"
              rows={2}
              value={privacyBlur && quickWatchThesis ? '••••••' : quickWatchThesis}
              disabled={privacyBlur}
              onChange={(e) => setQuickWatchThesis(e.target.value)}
              placeholder={t('intel:thesisHint')}
              className="fv-input !h-auto resize-y py-1.5"
            />
          </div>
        </form>
      </Dialog>

      {/* Corporate Action Stock Split / Reverse Split Modal */}
      <StockSplitModal
        open={Boolean(splitTarget)}
        position={splitTarget}
        onClose={() => setSplitTarget(null)}
        onSuccess={() => {
          void loadWorkbenchData()
          void loadRecentEvents()
        }}
      />

      {/* Round 7: Edit Holding Position Modal */}
      <Dialog
        open={Boolean(editHoldingTarget)}
        onClose={() => setEditHoldingTarget(null)}
        title={t('v1:r7.holdings.editDialogTitle', {
          symbol: editHoldingTarget?.asset.symbol ?? ''
        })}
        description={t('v1:r7.holdings.editDialogDesc')}
        widthClass="max-w-[480px]"
        footer={
          <>
            <button
              type="button"
              onClick={() => setEditHoldingTarget(null)}
              className="fv-btn"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="edit-holding-position-form"
              data-testid="edit-holding-save-btn"
              disabled={savingEditHolding}
              className="fv-btn fv-btn-primary"
            >
              {savingEditHolding ? t('saving') : t('v1:r7.holdings.editSaveBtn')}
            </button>
          </>
        }
      >
        <form
          id="edit-holding-position-form"
          data-testid="edit-holding-dialog"
          onSubmit={(e) => void handleSaveEditHolding(e)}
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <MaskedNumberInput
              label={t('v1:r7.holdings.editSharesLabel')}
              value={editSharesStr}
              onChange={setEditSharesStr}
              placeholder="0"
            />
            <MaskedNumberInput
              label={t('v1:r7.holdings.editAvgCostLabel', {
                currency: editHoldingTarget?.asset.currency ?? baseCurrency
              })}
              value={editAvgCostStr}
              onChange={setEditAvgCostStr}
              prefix={editHoldingTarget?.asset.currency ?? baseCurrency}
              placeholder="0.00"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="edit-holding-name"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('v1:r7.holdings.editNameLabel')}
            </label>
            <input
              id="edit-holding-name"
              data-testid="edit-holding-name-input"
              type={privacyBlur ? 'password' : 'text'}
              disabled={privacyBlur}
              value={privacyBlur && editNameStr ? '••••••' : editNameStr}
              onChange={(e) => setEditNameStr(e.target.value)}
              className="fv-input"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="edit-holding-account"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('v1:r7.holdings.editMoveAccountLabel')}
            </label>
            <select
              id="edit-holding-account"
              data-testid="edit-holding-account-select"
              value={editMoveAccountId}
              onChange={(e) => setEditMoveAccountId(e.target.value)}
              className="fv-select"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {privacyBlur ? '••••••' : ledgerText(acc.name)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="edit-holding-note"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('v1:r7.holdings.editNoteLabel')}
            </label>
            <input
              id="edit-holding-note"
              type={privacyBlur ? 'password' : 'text'}
              disabled={privacyBlur}
              value={privacyBlur && editNoteStr ? '••••••' : editNoteStr}
              onChange={(e) => setEditNoteStr(e.target.value)}
              placeholder={t('v1:r7.holdings.editNotePlaceholder')}
              className="fv-input"
            />
          </div>
        </form>
      </Dialog>

      {/* Round 7: 2-Step Delete Holding Position Modal (Close-Out vs Permanent Purge) */}
      <Dialog
        open={Boolean(deleteHoldingTarget)}
        onClose={() => {
          setDeleteHoldingTarget(null)
          setDeleteHoldingStep(1)
        }}
        title={t('v1:r7.holdings.deleteDialogTitle', {
          symbol: deleteHoldingTarget?.asset.symbol ?? ''
        })}
        description={t('v1:r7.holdings.deleteDialogDesc')}
        widthClass="max-w-[500px]"
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                if (deleteHoldingStep === 2) {
                  setDeleteHoldingStep(1)
                } else {
                  setDeleteHoldingTarget(null)
                }
              }}
              className="fv-btn"
            >
              {deleteHoldingStep === 2 ? t('v1:r7.confirm.backBtn') : t('cancel')}
            </button>
            {deleteHoldingStep === 1 ? (
              <button
                type="button"
                data-testid="delete-holding-next-step-btn"
                onClick={() => setDeleteHoldingStep(2)}
                className="fv-btn fv-btn-primary"
                style={
                  deleteHoldingMode === 'purge_all'
                    ? {
                        backgroundColor: 'var(--status-danger)',
                        borderColor: 'var(--status-danger)',
                        color: '#ffffff'
                      }
                    : undefined
                }
              >
                {t('v1:r7.confirm.continueStep2')}
              </button>
            ) : (
              <button
                type="button"
                data-testid="delete-holding-confirm-btn"
                disabled={deletingHolding}
                onClick={() => void handleConfirmDeleteHolding()}
                className="fv-btn fv-btn-primary"
                style={
                  deleteHoldingMode === 'purge_all'
                    ? {
                        backgroundColor: 'var(--status-danger)',
                        borderColor: 'var(--status-danger)',
                        color: '#ffffff'
                      }
                    : undefined
                }
              >
                {deletingHolding
                  ? t('saving')
                  : deleteHoldingMode === 'close_out'
                    ? t('v1:r7.holdings.deleteConfirmCloseBtn')
                    : t('v1:r7.holdings.deleteConfirmPurgeBtn')}
              </button>
            )}
          </>
        }
      >
        <div data-testid="delete-holding-dialog" className="flex flex-col gap-3">
          {deleteHoldingStep === 1 ? (
            <>
              <label
                className="flex cursor-pointer items-start gap-2.5 rounded-[8px] border p-3 transition-colors"
                style={{
                  backgroundColor:
                    deleteHoldingMode === 'close_out' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor:
                    deleteHoldingMode === 'close_out'
                      ? 'var(--accent-border)'
                      : 'var(--border-hairline)'
                }}
              >
                <input
                  type="radio"
                  name="delete-holding-mode"
                  data-testid="delete-holding-mode-close_out"
                  checked={deleteHoldingMode === 'close_out'}
                  onChange={() => setDeleteHoldingMode('close_out')}
                  className="mt-0.5"
                />
                <div className="flex flex-col gap-0.5">
                  <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('v1:r7.holdings.deleteModeCloseOutTitle')}
                  </span>
                  <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                    {t('v1:r7.holdings.deleteModeCloseOutDesc')}
                  </span>
                </div>
              </label>

              {deleteHoldingMode === 'close_out' ? (
                <div className="grid grid-cols-1 gap-3 pl-2 sm:grid-cols-2">
                  <MaskedNumberInput
                    label={t('v1:r7.holdings.deleteClosePriceLabel')}
                    value={deleteClosePriceStr}
                    onChange={setDeleteClosePriceStr}
                    prefix={deleteHoldingTarget?.asset.currency ?? baseCurrency}
                    placeholder="0.00"
                  />
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="delete-holding-close-date"
                      className="text-[12px] font-medium"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {t('v1:r7.holdings.deleteCloseDateLabel')}
                    </label>
                    <input
                      id="delete-holding-close-date"
                      type="date"
                      max={todayIso()}
                      value={deleteCloseDate}
                      onChange={(e) => setDeleteCloseDate(e.target.value)}
                      className="fv-input font-mono-num"
                    />
                  </div>
                </div>
              ) : null}

              <label
                className="flex cursor-pointer items-start gap-2.5 rounded-[8px] border p-3 transition-colors"
                style={{
                  backgroundColor:
                    deleteHoldingMode === 'purge_all'
                      ? 'var(--status-danger-soft)'
                      : 'var(--bg-subtle)',
                  borderColor:
                    deleteHoldingMode === 'purge_all'
                      ? 'var(--status-danger-border)'
                      : 'var(--border-hairline)'
                }}
              >
                <input
                  type="radio"
                  name="delete-holding-mode"
                  data-testid="delete-holding-mode-purge_all"
                  checked={deleteHoldingMode === 'purge_all'}
                  onChange={() => setDeleteHoldingMode('purge_all')}
                  className="mt-0.5"
                />
                <div className="flex flex-col gap-0.5">
                  <span className="text-[12.5px] font-semibold" style={{ color: 'var(--status-danger)' }}>
                    {t('v1:r7.holdings.deleteModePurgeTitle')}
                  </span>
                  <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                    {t('v1:r7.holdings.deleteModePurgeDesc')}
                  </span>
                </div>
              </label>
            </>
          ) : (
            <div
              data-testid="delete-holding-step2-summary"
              className="flex flex-col gap-2 rounded-[8px] border p-3 text-[12px]"
              style={{
                backgroundColor:
                  deleteHoldingMode === 'purge_all'
                    ? 'var(--status-danger-soft)'
                    : 'var(--status-warn-soft)',
                borderColor:
                  deleteHoldingMode === 'purge_all'
                    ? 'var(--status-danger-border)'
                    : 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle size={14} />
                <span>{t('v1:r7.holdings.deleteStep2Title')}</span>
              </div>
              <p className="m-0 leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                {deleteHoldingMode === 'close_out'
                  ? t('v1:r7.holdings.deleteStep2CloseDesc', {
                      symbol: deleteHoldingTarget?.asset.symbol ?? ''
                    })
                  : t('v1:r7.holdings.deleteStep2PurgeDesc', {
                      symbol: deleteHoldingTarget?.asset.symbol ?? ''
                    })}
              </p>
            </div>
          )}
        </div>
      </Dialog>
    </div>
  )
}
