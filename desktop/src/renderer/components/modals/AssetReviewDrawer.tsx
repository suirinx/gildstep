import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Bot,
  CandlestickChart,
  Download,
  FileDiff,
  GitCompareArrows,
  Layers,
  LineChart as LineChartIcon,
  Maximize2,
  Minimize2,
  ShieldCheck,
  Target,
  X
} from 'lucide-react'
import type {
  FundamentalsValuationBand,
  InstrumentDataQualityCard,
  Market,
  MultiLensConsensusState
} from '@shared/types/domain'
import { useTranslation } from 'react-i18next'
import { EXPANDED_QDII_FUND_CATALOG } from '@shared/engine/marketIntelligencePack'
import { PRICE_SCALE, toScaledPrice } from '@shared/engine/money'
import { getMarketLabels } from '@shared/engine/riskExposure'
import {
  formatDate,
  formatMoney,
  formatNumber,
  formatPercent,
  formatPrice,
  formatQuantity
} from '@shared/i18n/runtime'
import { useLedgerText, useSystemText } from '../../i18n'
import { symbolCatalystKey, useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import {
  DossierConsensusPanel,
  DossierDiffPanel,
  DossierResearchOverviewCards
} from '../dossier/DossierDiffConsensusPanel'
import { DossierFundamentalsCatalystsPanel } from '../dossier/DossierFundamentalsCatalystsPanel'
import { DossierResearchChatPanel } from '../dossier/DossierResearchChatPanel'
import { DossierTechnicalPanel } from '../dossier/DossierTechnicalPanel'
import { DossierTransactionsPanel } from '../dossier/DossierTransactionsPanel'
import { PreTradeSimulatorPanel } from '../dossier/PreTradeSimulatorPanel'
import { FundDetailPanel } from './FundDetailPanel'
import {
  buildRedactedReportCardSvg,
  copyFollowUpPromptToClipboard,
  exportRedactedReportCardPng,
  extractSniperLevelsFromDossier,
  followUpEntryKey,
  formatMultiple,
  formatRatioPct,
  formatSignedMoney,
  formatSignedPercent,
  matchesResolvedInstrument,
  pnlColor,
  SOURCE_IDS,
  type DossierTabId,
  type OrderedStrategyItem,
  type RedactedReportCardSvgInput
} from '../dossier/dossierHelpers'

export {
  buildRedactedReportCardSvg,
  copyFollowUpPromptToClipboard,
  exportRedactedReportCardPng,
  type RedactedReportCardSvgInput
}

export interface AssetReviewDrawerProps {
  initialTab?: DossierTabId
}

export function AssetReviewDrawer({ initialTab }: AssetReviewDrawerProps) {
  const { t } = useTranslation('entryDialogs')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const marketLabels = useMemo(() => getMarketLabels(locale), [locale])

  const dataSources = useAppStore((s) => s.dataSources)
  const assets = useAppStore((s) => s.assets)
  const positions = useAppStore((s) => s.positions)
  const assetReviewAssetId = useAppStore((s) => s.assetReviewAssetId)
  const legacyReviewData = useAppStore((s) => s.assetReviewData)
  const loadingReview = useAppStore((s) => s.loadingAssetReview)
  const dossierRequest = useAppStore((s) => s.instrumentDossierRequest)
  const dossier = useAppStore((s) => s.instrumentDossierData)
  const loadingDossier = useAppStore((s) => s.loadingInstrumentDossier)
  const benchmarkPulse = useAppStore((s) => s.benchmarkPulse)
  const baseCurrency = useAppStore(
    (s) => s.overview?.baseCurrency ?? s.settings?.baseCurrency ?? 'CNY'
  )
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const closeDossier = useAppStore((s) => s.closeInstrumentDossier)
  const clearPreTradeImpact = useAppStore((s) => s.clearPreTradeImpact)
  const openDossier = useAppStore((s) => s.openInstrumentDossier)
  const openAssetReviewDrawer = useAppStore((s) => s.openAssetReviewDrawer)
  const openAgentWorkbenchForSymbol = useAppStore((s) => s.openAgentWorkbenchForSymbol)
  const instrumentOhlcv = useAppStore((s) => s.instrumentOhlcv)
  const instrumentChipDistribution = useAppStore((s) => s.instrumentChipDistribution)
  const instrumentMemory = useAppStore((s) => s.instrumentMemory)
  const loadingOhlcv = useAppStore((s) => s.loadingOhlcv)
  const syncingOhlcv = useAppStore((s) => s.syncingOhlcv)
  const loadInstrumentOhlcv = useAppStore((s) => s.loadInstrumentOhlcv)
  const loadChipDistribution = useAppStore((s) => s.loadChipDistribution)
  const syncSymbolOhlcv = useAppStore((s) => s.syncSymbolOhlcv)
  const loadResearchMemory = useAppStore((s) => s.loadResearchMemory)
  const agentConfig = useAppStore((s) => s.agentConfig)
  const instrumentFundamentals = useAppStore((s) => s.instrumentFundamentals)
  const loadingFundamentals = useAppStore((s) => s.loadingFundamentals)
  const loadInstrumentFundamentals = useAppStore((s) => s.loadInstrumentFundamentals)
  const instrumentCapitalFlow = useAppStore((s) => s.instrumentCapitalFlow)
  const loadInstrumentCapitalFlow = useAppStore((s) => s.loadInstrumentCapitalFlow)
  const instrumentDataQuality = useAppStore((s) => s.instrumentDataQuality)
  const loadInstrumentDataQuality = useAppStore((s) => s.loadInstrumentDataQuality)
  const symbolFollowUpHistory = useAppStore((s) => s.symbolFollowUpHistory)
  const askingSymbolFollowUp = useAppStore((s) => s.askingSymbolFollowUp)
  const askSymbolFollowUp = useAppStore((s) => s.askSymbolFollowUp)
  const clearSymbolFollowUpHistory = useAppStore((s) => s.clearSymbolFollowUpHistory)
  const researchSessions = useAppStore((s) => s.researchSessions)
  const activeResearchSession = useAppStore((s) => s.activeResearchSession)
  const loadingResearchSessions = useAppStore((s) => s.loadingResearchSessions)
  const loadResearchSessions = useAppStore((s) => s.loadResearchSessions)
  const openResearchSession = useAppStore((s) => s.openResearchSession)
  const deleteResearchSession = useAppStore((s) => s.deleteResearchSession)
  const clearActiveResearchSession = useAppStore((s) => s.clearActiveResearchSession)
  const instrumentStrategies = useAppStore((s) => s.instrumentStrategies)
  const loadInstrumentStrategies = useAppStore((s) => s.loadInstrumentStrategies)
  const agentStreamState = useAppStore((s) => s.agentStreamState)
  const symbolCatalystsByKey = useAppStore((s) => s.symbolCatalystsByKey)
  const loadingSymbolCatalystsKey = useAppStore((s) => s.loadingSymbolCatalystsKey)
  const loadSymbolCatalysts = useAppStore((s) => s.loadSymbolCatalysts)
  const pushToast = useAppStore((s) => s.pushToast)

  const titleId = useId()
  const [activeTab, setActiveTab] = useState<DossierTabId>(() => initialTab ?? 'overview')
  const [expanded, setExpanded] = useState(false)
  const [followUpQuestion, setFollowUpQuestion] = useState('')
  const [copiedFollowUpKeys, setCopiedFollowUpKeys] = useState<Record<string, boolean>>({})
  const [exportingCard, setExportingCard] = useState(false)
  const prevInstrumentRef = useRef<{ symbol: string; market: Market | null } | null>(null)
  const followUpSectionRef = useRef<HTMLElement | null>(null)

  const handleCloseDossier = () => {
    clearPreTradeImpact()
    closeDossier()
  }

  const isOpen = Boolean(assetReviewAssetId || dossierRequest)
  const reviewData = dossier?.assetReview ?? legacyReviewData
  const isLoading = loadingDossier || loadingReview

  const resolvedSymbol = dossier?.symbol ?? reviewData?.symbol ?? dossierRequest?.symbol ?? ''
  const resolvedNameRaw = dossier?.name ?? reviewData?.name ?? ''
  const resolvedName = resolvedNameRaw ? ledgerText(resolvedNameRaw) : ''
  const resolvedMarket = dossier?.market ?? reviewData?.market ?? dossierRequest?.market ?? null
  const matchedStoreAsset = useMemo(() => {
    const targetId = dossier?.assetId ?? assetReviewAssetId ?? null
    if (targetId) {
      const byId = assets.find((a) => a.id === targetId)
      if (byId) return byId
    }
    if (!resolvedSymbol) return null
    const upper = resolvedSymbol.trim().toUpperCase()
    return (
      assets.find(
        (a) =>
          a.symbol.trim().toUpperCase() === upper &&
          (!resolvedMarket || a.market === resolvedMarket)
      ) ?? null
    )
  }, [assetReviewAssetId, assets, dossier?.assetId, resolvedMarket, resolvedSymbol])
  const resolvedAssetClass = matchedStoreAsset?.assetClass ?? null
  const resolvedCurrency =
    dossier?.currency ?? reviewData?.currency ?? dossierRequest?.currency ?? null
  const isHolding = Boolean(dossier?.assetId || assetReviewAssetId)
  const isWatchlist = Boolean(dossier?.watchlistItem)
  const isBenchmarkOnly = !isHolding && !isWatchlist && Boolean(resolvedSymbol)

  const requestKey = `${assetReviewAssetId ?? ''}|${dossierRequest?.assetId ?? ''}|${dossierRequest?.symbol ?? ''}|${dossierRequest?.market ?? ''}`

  // Reset tab, pre-trade simulation, and follow-up history cleanly when switching instruments or closing drawer
  useEffect(() => {
    clearPreTradeImpact()
    clearSymbolFollowUpHistory()
    clearActiveResearchSession()
    setFollowUpQuestion('')
    setCopiedFollowUpKeys({})
    if (!isOpen) {
      prevInstrumentRef.current = null
      return
    }
    setActiveTab(initialTab ?? (dossierRequest ? 'overview' : 'review'))
  }, [
    isOpen,
    requestKey,
    dossierRequest,
    initialTab,
    clearPreTradeImpact,
    clearSymbolFollowUpHistory,
    clearActiveResearchSession
  ])

  // Clear follow-up history if the resolved instrument switches within an open drawer
  useEffect(() => {
    if (!isOpen || !resolvedSymbol) return
    const prev = prevInstrumentRef.current
    if (prev && !matchesResolvedInstrument(prev, resolvedSymbol, resolvedMarket)) {
      clearSymbolFollowUpHistory()
      clearActiveResearchSession()
      setFollowUpQuestion('')
      setCopiedFollowUpKeys({})
    }
    prevInstrumentRef.current = { symbol: resolvedSymbol, market: resolvedMarket }
  }, [
    isOpen,
    resolvedSymbol,
    resolvedMarket,
    clearSymbolFollowUpHistory,
    clearActiveResearchSession
  ])

  const resolvedAssetId = dossier?.assetId ?? assetReviewAssetId ?? null

  // Auto-load cached 180D OHLCV bars, CYQ chip distribution, fundamentals, capital flow, data quality, research sessions, strategies, and auditable research memory
  useEffect(() => {
    if (!isOpen || !resolvedSymbol) return
    if (resolvedMarket) {
      void loadInstrumentOhlcv({
        symbol: resolvedSymbol,
        market: resolvedMarket,
        adjMode: 'qfq',
        limitBars: 180
      })
      void loadChipDistribution({
        symbol: resolvedSymbol,
        market: resolvedMarket,
        adjMode: 'qfq'
      })
      void loadInstrumentFundamentals({
        symbol: resolvedSymbol,
        market: resolvedMarket
      })
      void loadInstrumentCapitalFlow({
        symbol: resolvedSymbol,
        market: resolvedMarket
      })
      void loadInstrumentDataQuality({
        symbol: resolvedSymbol,
        market: resolvedMarket
      })
      void loadInstrumentStrategies({
        symbol: resolvedSymbol,
        market: resolvedMarket,
        assetId: resolvedAssetId
      })
      void loadSymbolCatalysts(resolvedSymbol, resolvedMarket)
    }
    void loadResearchSessions({
      symbol: resolvedSymbol,
      market: resolvedMarket ?? undefined,
      limit: 20
    })
    void loadResearchMemory({
      symbol: resolvedSymbol,
      market: resolvedMarket ?? undefined,
      limit: 15
    })
  }, [
    isOpen,
    resolvedSymbol,
    resolvedMarket,
    resolvedAssetId,
    loadInstrumentOhlcv,
    loadChipDistribution,
    loadInstrumentFundamentals,
    loadInstrumentCapitalFlow,
    loadInstrumentDataQuality,
    loadInstrumentStrategies,
    loadSymbolCatalysts,
    loadResearchSessions,
    loadResearchMemory
  ])

  // Refresh CYQ chip distribution alongside K-line whenever entering the kline tab
  useEffect(() => {
    if (!isOpen || activeTab !== 'kline' || !resolvedSymbol || !resolvedMarket) return
    void loadChipDistribution({
      symbol: resolvedSymbol,
      market: resolvedMarket,
      adjMode: 'qfq'
    })
  }, [isOpen, activeTab, resolvedSymbol, resolvedMarket, loadChipDistribution])

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        clearPreTradeImpact()
        closeDossier()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen, closeDossier, clearPreTradeImpact])

  const matchedOhlcv = useMemo(() => {
    if (!instrumentOhlcv || !resolvedSymbol) return null
    return matchesResolvedInstrument(instrumentOhlcv, resolvedSymbol, resolvedMarket)
      ? instrumentOhlcv
      : null
  }, [instrumentOhlcv, resolvedSymbol, resolvedMarket])

  const matchedChipDistribution = useMemo(() => {
    if (!instrumentChipDistribution || !resolvedSymbol) return null
    return matchesResolvedInstrument(instrumentChipDistribution, resolvedSymbol, resolvedMarket)
      ? instrumentChipDistribution
      : null
  }, [instrumentChipDistribution, resolvedSymbol, resolvedMarket])

  const matchedMemory = useMemo(() => {
    if (!instrumentMemory || instrumentMemory.length === 0) return []
    if (!resolvedSymbol) return instrumentMemory
    return instrumentMemory.filter((entry) =>
      matchesResolvedInstrument(entry, resolvedSymbol, resolvedMarket)
    )
  }, [instrumentMemory, resolvedSymbol, resolvedMarket])

  const matchedFundamentals = useMemo(() => {
    if (!instrumentFundamentals || !resolvedSymbol) return null
    return matchesResolvedInstrument(instrumentFundamentals, resolvedSymbol, resolvedMarket)
      ? instrumentFundamentals
      : null
  }, [instrumentFundamentals, resolvedSymbol, resolvedMarket])

  const matchedCapitalFlow = useMemo(() => {
    if (!instrumentCapitalFlow || !resolvedSymbol) return null
    return matchesResolvedInstrument(instrumentCapitalFlow, resolvedSymbol, resolvedMarket)
      ? instrumentCapitalFlow
      : null
  }, [instrumentCapitalFlow, resolvedSymbol, resolvedMarket])

  const matchedDataQuality = useMemo(() => {
    if (!instrumentDataQuality || !resolvedSymbol) return null
    return matchesResolvedInstrument(instrumentDataQuality, resolvedSymbol, resolvedMarket)
      ? instrumentDataQuality
      : null
  }, [instrumentDataQuality, resolvedSymbol, resolvedMarket])

  const matchedFollowUpHistory = useMemo(() => {
    if (!symbolFollowUpHistory || symbolFollowUpHistory.length === 0) return []
    if (!resolvedSymbol) return symbolFollowUpHistory
    return symbolFollowUpHistory.filter((entry) =>
      matchesResolvedInstrument(entry, resolvedSymbol, resolvedMarket)
    )
  }, [symbolFollowUpHistory, resolvedSymbol, resolvedMarket])

  const matchedSessions = useMemo(() => {
    if (!researchSessions || researchSessions.length === 0) return []
    if (!resolvedSymbol) return researchSessions
    return researchSessions.filter((sess) =>
      matchesResolvedInstrument(sess, resolvedSymbol, resolvedMarket)
    )
  }, [researchSessions, resolvedSymbol, resolvedMarket])

  const matchedActiveSession = useMemo(() => {
    if (!activeResearchSession || !resolvedSymbol) return null
    return matchesResolvedInstrument(activeResearchSession.session, resolvedSymbol, resolvedMarket)
      ? activeResearchSession
      : null
  }, [activeResearchSession, resolvedSymbol, resolvedMarket])

  const matchedStrategies = useMemo(() => {
    if (!instrumentStrategies || !resolvedSymbol) return null
    return matchesResolvedInstrument(instrumentStrategies, resolvedSymbol, resolvedMarket)
      ? instrumentStrategies
      : null
  }, [instrumentStrategies, resolvedSymbol, resolvedMarket])

  const orderedStrategies = useMemo<OrderedStrategyItem[]>(() => {
    if (!matchedStrategies) return []
    const builtin = matchedStrategies.strategies.map((s) => ({ ...s, isCustom: false as const }))
    const custom = (matchedStrategies.customStrategies ?? []).map((s) => ({
      ...s,
      isCustom: true as const
    }))
    return [...builtin, ...custom].sort((a, b) => {
      if (a.triggered !== b.triggered) return a.triggered ? -1 : 1
      return b.score - a.score
    })
  }, [matchedStrategies])

  const currentCatalystKey =
    resolvedSymbol && resolvedMarket ? symbolCatalystKey(resolvedSymbol, resolvedMarket) : null
  const matchedCatalysts = currentCatalystKey
    ? (symbolCatalystsByKey[currentCatalystKey] ?? null)
    : null
  const loadingCatalysts =
    currentCatalystKey !== null && loadingSymbolCatalystsKey === currentCatalystKey

  if (!isOpen) return null

  const matchedPulse = resolvedSymbol
    ? benchmarkPulse.find(
        (b) =>
          (b.symbol && b.symbol.toUpperCase() === resolvedSymbol.toUpperCase()) ||
          b.code.toUpperCase() === resolvedSymbol.toUpperCase()
      ) ?? null
    : null

  const rawQuoteSource =
    dossier?.positionSummary?.priceSource ??
    dossier?.watchlistItem?.latestQuoteSource ??
    matchedPulse?.source ??
    null

  const quoteSource = (source: string) => {
    const id = SOURCE_IDS.get(source) ?? source
    return systemText(dataSources.find((item) => item.id === id)?.name ?? source)
  }

  const toggleSplitAdjusted = () => {
    if (!reviewData) return
    const nextAdjusted = !reviewData.splitAdjusted
    if (dossierRequest) {
      void openDossier({
        ...dossierRequest,
        assetId: reviewData.assetId,
        adjusted: nextAdjusted
      })
    } else {
      void openAssetReviewDrawer(reviewData.assetId, { splitAdjusted: nextAdjusted })
    }
  }

  const headerHeading = resolvedName
    ? resolvedName
    : dossierRequest?.symbol
      ? dossierRequest.symbol
      : t('review.title')

  const consensus = dossier?.multiLensConsensus ?? null
  const diff = dossier?.latestReportDiff ?? null

  const consensusLabel = (state: MultiLensConsensusState): string => {
    switch (state) {
      case 'unanimous_bullish':
        return t('dossier.consensusUnanimousBull')
      case 'unanimous_bearish':
        return t('dossier.consensusUnanimousBear')
      case 'unanimous_neutral':
        return t('dossier.consensusUnanimousNeutral')
      case 'mixed_disagreement':
        return t('dossier.consensusMixed')
      case 'single_lens':
        return t('dossier.consensusSingle')
      default:
        return t('dossier.consensusEmpty')
    }
  }

  const valuationBandLabel = (band: FundamentalsValuationBand): string => {
    switch (band) {
      case 'undervalued':
        return t('dossier.fundBandUnder')
      case 'fair':
        return t('dossier.fundBandFair')
      case 'elevated':
        return t('dossier.fundBandElevated')
      case 'negative_earnings':
        return t('dossier.fundBandNeg')
      default:
        return t('dossier.fundBandNa')
    }
  }

  const qualityConfidenceLabel = (
    confidence: InstrumentDataQualityCard['overallConfidence']
  ): string => {
    switch (confidence) {
      case 'high':
        return t('dossier.qualityHigh')
      case 'medium':
        return t('dossier.qualityMedium')
      default:
        return t('dossier.qualityLow')
    }
  }

  const handleRefreshFundamentals = () => {
    if (!resolvedSymbol || !resolvedMarket || loadingFundamentals) return
    void loadInstrumentFundamentals({
      symbol: resolvedSymbol,
      market: resolvedMarket,
      forceRefresh: true
    })
  }

  const handleRefreshCatalysts = () => {
    if (!resolvedSymbol || !resolvedMarket || loadingCatalysts) return
    void loadSymbolCatalysts(resolvedSymbol, resolvedMarket, true)
  }

  const handleFollowUp = async (copyOnly: boolean, explicitQuestion?: string) => {
    const trimmed = (explicitQuestion ?? followUpQuestion).trim()
    if (!resolvedSymbol || !resolvedMarket || trimmed.length < 2 || askingSymbolFollowUp) return
    const privacyRatioOnly = agentConfig
      ? agentConfig.privacyMode === 'privacy_ratio_only' || !agentConfig.includeAmounts
      : true
    const provider =
      !copyOnly && agentConfig && agentConfig.preferredProvider !== 'manual_paste'
        ? agentConfig.preferredProvider
        : undefined
    const res = await askSymbolFollowUp({
      symbol: resolvedSymbol,
      market: resolvedMarket,
      assetId: dossier?.assetId ?? assetReviewAssetId ?? null,
      question: trimmed,
      privacyRatioOnly,
      provider,
      copyOnly,
      sessionId: matchedActiveSession?.session.id ?? null,
      persistSession: true
    })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({ tone: 'danger', title: t('intel:analysisError'), description: res.message })
      }
      return
    }
    if (copyOnly) {
      const copied = await copyFollowUpPromptToClipboard(res.data.promptText)
      if (copied) {
        setCopiedFollowUpKeys((prev) => ({
          ...prev,
          [followUpEntryKey(res.data)]: true
        }))
        pushToast({ tone: 'ok', title: t('dossier.followUpCopied') })
      } else {
        pushToast({ tone: 'warn', title: t('intel:clipboardError') })
      }
    } else {
      setFollowUpQuestion('')
    }
  }

  const handleVerifyCatalystsWithAgent = () => {
    if (!resolvedSymbol || !resolvedMarket) return
    const topTitles = (matchedCatalysts?.items ?? [])
      .slice(0, 3)
      .map((item) => item.title.replace(/\s+/g, ' ').trim())
      .filter((title) => title.length > 0)
    // Strictly reference public ticker & public catalyst titles only (zero amounts/account names).
    const prompt = (
      topTitles.length > 0
        ? t('dossier.catalystsPromptTemplate', {
            symbol: resolvedSymbol,
            titles: topTitles.join(' / ')
          })
        : t('dossier.catalystsPromptNoItems', { symbol: resolvedSymbol })
    ).slice(0, 580)
    setFollowUpQuestion(prompt)
    if (followUpSectionRef.current && typeof followUpSectionRef.current.scrollIntoView === 'function') {
      followUpSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
    if (!askingSymbolFollowUp) {
      void handleFollowUp(false, prompt)
    }
  }

  const resolvedValuationBand: FundamentalsValuationBand =
    matchedFundamentals?.valuationBand ?? 'unavailable'

  const handleDeleteActiveSession = async () => {
    if (!matchedActiveSession) return
    const res = await deleteResearchSession(matchedActiveSession.session.id)
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('intel:reportDeleteError'), description: res.message })
    }
  }

  const handleExportReportCardPng = async () => {
    if (!resolvedSymbol || exportingCard) return
    setExportingCard(true)
    try {
      const asOf =
        matchedStrategies?.asOfDate ??
        matchedDataQuality?.quoteAsOf ??
        matchedOhlcv?.snapshot.asOfDate ??
        new Date().toISOString().slice(0, 10)
      const svg = buildRedactedReportCardSvg({
        title: t('dossier.title'),
        symbol: resolvedSymbol,
        name: resolvedName || resolvedSymbol,
        marketLabel: resolvedMarket ? marketLabels[resolvedMarket] : '--',
        asOfDate: asOf ? formatDate(locale, asOf) : '--',
        privacyBlur,
        valuationBandLabel: valuationBandLabel(resolvedValuationBand),
        peTtmLabel: t('dossier.peTtmLabel'),
        peTtmText: formatMultiple(locale, matchedFundamentals?.peTtm ?? null),
        pbLabel: t('dossier.fundPb'),
        pbText: formatMultiple(locale, matchedFundamentals?.pbRatio ?? null),
        yieldLabel: t('dossier.fundYield'),
        yieldText: formatRatioPct(locale, matchedFundamentals?.dividendYieldPct ?? null),
        roeLabel: t('dossier.fundRoe'),
        roeText: formatRatioPct(locale, matchedFundamentals?.roePct ?? null),
        qualityLabel: t('dossier.qualityTitle'),
        qualityValue: matchedDataQuality
          ? qualityConfidenceLabel(matchedDataQuality.overallConfidence)
          : '--',
        confirmedBarsLabel: t('dossier.qualityConfirmedBars'),
        confirmedBarsValue: matchedDataQuality
          ? formatNumber(locale, matchedDataQuality.ohlcvConfirmedCount)
          : matchedStrategies
            ? formatNumber(locale, matchedStrategies.confirmedBarCount)
            : '--',
        strategiesTitle: t('dossier.strategiesTitle'),
        triggeredStrategies: orderedStrategies
          .filter((s) => s.triggered)
          .map((s) => ({ name: s.name, score: s.score })),
        patternsTitle: t('dossier.patternsTitle'),
        confirmedPatterns: (matchedStrategies?.patterns ?? []).map((p) => ({
          name: p.name,
          barDate: formatDate(locale, p.barDate),
          bias: p.bias
        })),
        noPatternsText: t('dossier.noPatternsConfirmed'),
        consensusLabel: t('dossier.tabConsensus'),
        consensusValue:
          consensus && consensus.lensCount > 0
            ? consensusLabel(consensus.consensusState)
            : t('dossier.consensusEmpty'),
        disclaimerText: t('intel:reportDisclaimer')
      })
      const safeSlug = privacyBlur
        ? 'redacted'
        : resolvedSymbol.replace(/[^a-zA-Z0-9_-]+/g, '_')
      await exportRedactedReportCardPng(svg, `gildstep-research-${safeSlug}.png`)
      pushToast({ tone: 'ok', title: t('dossier.reportCardExported') })
    } finally {
      setExportingCard(false)
    }
  }

  const handleSyncKline = () => {
    if (!resolvedSymbol || !resolvedMarket) return
    void syncSymbolOhlcv({
      symbol: resolvedSymbol,
      market: resolvedMarket,
      currency: resolvedCurrency ?? undefined,
      adjMode: 'qfq',
      rangeDays: 365,
      isIndex: isBenchmarkOnly
    }).then((res) => {
      if (res?.ok) {
        void loadChipDistribution({
          symbol: resolvedSymbol,
          market: resolvedMarket,
          adjMode: 'qfq'
        })
        void loadInstrumentDataQuality({
          symbol: resolvedSymbol,
          market: resolvedMarket
        })
        void loadInstrumentStrategies({
          symbol: resolvedSymbol,
          market: resolvedMarket,
          assetId: resolvedAssetId
        })
      }
    })
  }

  const tabs: Array<{ id: DossierTabId; label: string; icon: typeof Layers; badge?: number }> = [
    { id: 'overview', label: t('dossier.tabOverview'), icon: Layers },
    {
      id: 'kline',
      label: t('dossier.tabKline'),
      icon: CandlestickChart,
      badge: matchedOhlcv?.series.length || undefined
    },
    { id: 'review', label: t('dossier.tabReview'), icon: LineChartIcon },
    {
      id: 'diff',
      label: t('dossier.tabDiff'),
      icon: FileDiff,
      badge: dossier?.reports.length || undefined
    },
    {
      id: 'consensus',
      label: t('dossier.tabConsensus'),
      icon: GitCompareArrows,
      badge: consensus?.lensCount || undefined
    },
    {
      id: 'pretrade',
      label: t('dossier.tabPreTrade'),
      icon: ShieldCheck
    }
  ]

  const defaultPreTradePriceScaled =
    dossier?.positionSummary?.marketPriceScaled ??
    dossier?.watchlistItem?.latestPriceScaled ??
    (matchedOhlcv?.snapshot.latestClose != null && matchedOhlcv.snapshot.latestClose > 0
      ? toScaledPrice(matchedOhlcv.snapshot.latestClose)
      : null)

  const matchedStorePosition = resolvedAssetId
    ? (positions.find((p) => p.assetId === resolvedAssetId && p.quantityScaled > 0) ?? null)
    : null

  const holdingAvgCostScaled =
    dossier?.positionSummary &&
    dossier.positionSummary.quantityScaled > 0 &&
    dossier.positionSummary.avgCostUnitPriceScaled !== null &&
    dossier.positionSummary.avgCostUnitPriceScaled > 0
      ? dossier.positionSummary.avgCostUnitPriceScaled
      : matchedStorePosition && matchedStorePosition.avgCostUnitPriceScaled > 0
        ? matchedStorePosition.avgCostUnitPriceScaled
        : null

  const avgCostNative = holdingAvgCostScaled !== null ? holdingAvgCostScaled / PRICE_SCALE : null

  const holdingLatestPriceNative =
    dossier?.positionSummary?.marketPriceScaled != null &&
    dossier.positionSummary.marketPriceScaled > 0
      ? dossier.positionSummary.marketPriceScaled / PRICE_SCALE
      : matchedStorePosition?.marketPriceScaled != null &&
          matchedStorePosition.marketPriceScaled > 0
        ? matchedStorePosition.marketPriceScaled / PRICE_SCALE
        : matchedOhlcv?.snapshot.latestClose != null && matchedOhlcv.snapshot.latestClose > 0
          ? matchedOhlcv.snapshot.latestClose
          : null

  const holdingUnrealizedPnlPct =
    avgCostNative !== null && avgCostNative > 0 && holdingLatestPriceNative !== null
      ? ((holdingLatestPriceNative - avgCostNative) / avgCostNative) * 100
      : dossier?.positionSummary?.returnRatio != null
        ? dossier.positionSummary.returnRatio * 100
        : matchedStorePosition?.returnRatio != null
          ? matchedStorePosition.returnRatio * 100
          : null

  const extractedSniperLevels = extractSniperLevelsFromDossier({
    dossier,
    signals: dossier?.signals,
    ohlcv: matchedOhlcv
  })

  const isFundDossierTarget = Boolean(
    resolvedSymbol &&
      (resolvedMarket === 'CN_OTC_FUND' ||
        matchedStorePosition?.asset.assetClass === 'mutual_fund' ||
        EXPANDED_QDII_FUND_CATALOG.some(
          (c) => c.fundCode.toUpperCase() === resolvedSymbol.trim().toUpperCase()
        ))
  )

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{
        backgroundColor: 'rgba(6, 6, 8, 0.64)',
        backdropFilter: 'blur(4px)'
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          handleCloseDossier()
        }
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="instrument-dossier-drawer"
        data-expanded={expanded ? 'true' : 'false'}
        className={`fv-drawer-surface flex h-full w-full flex-col transition-[max-width] duration-150 ${
          expanded ? 'max-w-[96vw]' : 'max-w-[960px]'
        }`}
        style={{
          backgroundColor: 'var(--bg-drawer)',
          borderColor: 'var(--border-strong)'
        }}
      >
        {/* Header */}
        <div
          className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('dossier.title')}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              <LineChartIcon size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              {resolvedSymbol ? (
                <span
                  className="font-mono text-[14px] font-semibold tabular-nums"
                  style={{ color: 'var(--accent)' }}
                >
                  {resolvedSymbol}
                </span>
              ) : null}
              <h2
                id={titleId}
                className="m-0 truncate text-[15px] font-semibold tracking-[-0.01em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                {headerHeading}
              </h2>
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
              {resolvedMarket ? <Badge tone="neutral">{marketLabels[resolvedMarket]}</Badge> : null}
              {resolvedCurrency ? <Badge tone="neutral">{resolvedCurrency}</Badge> : null}
              {isHolding ? <Badge tone="accent">{t('dossier.holdingBadge')}</Badge> : null}
              {isWatchlist ? <Badge tone="ok">{t('dossier.watchlistBadge')}</Badge> : null}
              {isBenchmarkOnly ? <Badge tone="neutral">{t('dossier.indexBadge')}</Badge> : null}
              {rawQuoteSource ? (
                <Badge tone="neutral">
                  {t('dossier.quoteSource', { source: quoteSource(rawQuoteSource) })}
                </Badge>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {resolvedSymbol ? (
              <button
                type="button"
                onClick={() => {
                  handleCloseDossier()
                  openAgentWorkbenchForSymbol(resolvedSymbol)
                }}
                className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
              >
                <Bot size={13} strokeWidth={1.85} />
                <span>{t('dossier.runAgent')}</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="fv-icon-btn"
              aria-label={expanded ? t('dossier.collapse') : t('dossier.expand')}
              title={expanded ? t('dossier.collapse') : t('dossier.expand')}
            >
              {expanded ? (
                <Minimize2 size={14} strokeWidth={1.75} />
              ) : (
                <Maximize2 size={14} strokeWidth={1.75} />
              )}
            </button>

            <button
              type="button"
              onClick={handleCloseDossier}
              className="fv-icon-btn"
              aria-label={t('review.close')}
              title={t('review.closeHint')}
            >
              <X size={15} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        {/* N1 Matte Segmented 6-Tab Bar */}
        <div
          className="flex items-center overflow-x-auto border-b px-5 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-drawer)' }}
        >
          <div
            role="tablist"
            aria-label={t('dossier.title')}
            className="fv-segmented"
          >
            {tabs.map((tab) => {
              const Icon = tab.icon
              const active = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-dossier-tab={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className="fv-segmented-btn !h-7 !px-3"
                >
                  <Icon
                    size={13.5}
                    strokeWidth={active ? 2 : 1.75}
                    style={{ color: active ? 'var(--accent)' : 'var(--ink-muted)' }}
                  />
                  <span>{tab.label}</span>
                  {tab.badge ? (
                    <span
                      className="rounded-full px-1.5 py-[1px] font-mono text-[10.5px] tabular-nums"
                      style={{
                        backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                        color: active ? 'var(--accent)' : 'var(--ink-muted)'
                      }}
                    >
                      {tab.badge}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {isLoading && !dossier && !reviewData ? (
            <div
              className="flex h-[240px] items-center justify-center text-[12.5px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              {t('review.loading')}
            </div>
          ) : activeTab === 'overview' ? (
            <div className="flex flex-col gap-4">
              {/* Overview Action Strip - Export Redacted Research Card PNG */}
              {resolvedSymbol ? (
                <div
                  data-testid="dossier-overview-actions"
                  className="flex flex-wrap items-center justify-end gap-2"
                >
                  <button
                    type="button"
                    data-testid="dossier-export-report-png-btn"
                    disabled={exportingCard}
                    onClick={() => void handleExportReportCardPng()}
                    className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                  >
                    <Download size={12.5} strokeWidth={1.85} />
                    <span>{t('dossier.exportReportCardPng')}</span>
                  </button>
                </div>
              ) : null}

              {/* Round 5 Batch 3: 12-Section Fund-Specific Detail Panel for Mutual / QDII Funds */}
              {isFundDossierTarget && resolvedSymbol ? (
                <FundDetailPanel
                  fundCode={resolvedSymbol}
                  fundName={resolvedName || undefined}
                  currency={resolvedCurrency ?? undefined}
                  position={matchedStorePosition}
                  privacyBlur={privacyBlur}
                  onCloseDrawer={handleCloseDossier}
                  onSelectPeerFund={(peer) =>
                    openDossier({
                      symbol: peer.symbol,
                      market: peer.market,
                      currency: peer.currency
                    })
                  }
                />
              ) : null}

              {/* Position Snapshot */}
              {dossier?.positionSummary ? (
                <section className="fv-panel overflow-hidden !p-0">
                  <div
                    className="flex items-center justify-between border-b px-4 py-2.5"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <span
                      className="text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {t('dossier.positionCard')}
                    </span>
                    {dossier.positionSummary.accountName ? (
                      <Badge tone="neutral">
                        <MaskedValue value={ledgerText(dossier.positionSummary.accountName)} />
                      </Badge>
                    ) : null}
                  </div>
                  <div
                    className="grid grid-cols-2 divide-y sm:grid-cols-3 sm:divide-y-0 lg:grid-cols-6 lg:divide-x"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="px-3.5 py-3">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('dossier.quantity')}
                      </div>
                      <div className="mt-1 font-mono text-[13.5px] font-semibold whitespace-nowrap">
                        <MaskedValue
                          value={formatQuantity(locale, dossier.positionSummary.quantityScaled)}
                        />
                      </div>
                    </div>

                    <div className="px-3.5 py-3">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('dossier.avgCost')}
                      </div>
                      <div className="mt-1 font-mono text-[13.5px] font-semibold whitespace-nowrap">
                        <MaskedValue
                          value={
                            dossier.positionSummary.avgCostUnitPriceScaled !== null &&
                            resolvedCurrency
                              ? formatPrice(
                                  locale,
                                  dossier.positionSummary.avgCostUnitPriceScaled,
                                  resolvedCurrency,
                                  2
                                )
                              : '--'
                          }
                        />
                      </div>
                    </div>

                    <div className="px-3.5 py-3">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('dossier.marketPrice')}
                      </div>
                      <div className="mt-1 font-mono text-[13.5px] font-semibold whitespace-nowrap">
                        <MaskedValue
                          value={
                            dossier.positionSummary.marketPriceScaled !== null && resolvedCurrency
                              ? formatPrice(
                                  locale,
                                  dossier.positionSummary.marketPriceScaled,
                                  resolvedCurrency,
                                  2
                                )
                              : '--'
                          }
                        />
                      </div>
                    </div>

                    <div className="px-3.5 py-3">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('dossier.marketValue')}
                      </div>
                      <div className="mt-1 font-mono text-[13.5px] font-semibold whitespace-nowrap">
                        <MaskedValue
                          value={
                            dossier.positionSummary.marketValueMinor !== null && resolvedCurrency
                              ? formatMoney(
                                  locale,
                                  dossier.positionSummary.marketValueMinor,
                                  resolvedCurrency
                                )
                              : '--'
                          }
                        />
                      </div>
                    </div>

                    <div className="px-3.5 py-3">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('dossier.totalPnl')}
                      </div>
                      <div
                        className="mt-1 font-mono text-[13.5px] font-semibold whitespace-nowrap"
                        style={{ color: pnlColor(dossier.positionSummary.totalNetPnlBaseMinor) }}
                      >
                        <MaskedValue
                          value={formatSignedMoney(
                            locale,
                            dossier.positionSummary.totalNetPnlBaseMinor,
                            baseCurrency
                          )}
                        />
                      </div>
                    </div>

                    <div className="px-3.5 py-3">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('dossier.returnRate')}
                      </div>
                      <div
                        className="mt-1 font-mono text-[13.5px] font-semibold whitespace-nowrap"
                        style={{ color: pnlColor(dossier.positionSummary.returnRatio) }}
                      >
                        <MaskedValue
                          value={
                            dossier.positionSummary.returnRatio !== null
                              ? formatSignedPercent(locale, dossier.positionSummary.returnRatio)
                              : '--'
                          }
                        />
                      </div>
                    </div>
                  </div>
                </section>
              ) : null}

              {/* Watchlist Target & Thesis Card */}
              {dossier?.watchlistItem ? (
                <section className="fv-panel p-4">
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Target size={14} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
                      <span className="text-[12.5px] font-semibold">
                        {t('dossier.watchlistTarget')}
                      </span>
                    </div>
                    {dossier.watchlistItem.strategyTag ? (
                      <Badge tone="accent">{ledgerText(dossier.watchlistItem.strategyTag)}</Badge>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('dossier.targetBuy')}
                      </div>
                      <div className="mt-0.5 font-mono text-[13px] font-semibold">
                        <MaskedValue
                          value={
                            dossier.watchlistItem.targetBuyPriceScaled !== null
                              ? formatPrice(
                                  locale,
                                  dossier.watchlistItem.targetBuyPriceScaled,
                                  dossier.watchlistItem.currency,
                                  2
                                )
                              : '--'
                          }
                        />
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('dossier.marketPrice')}
                      </div>
                      <div className="mt-0.5 font-mono text-[13px] font-semibold">
                        <MaskedValue
                          value={
                            dossier.watchlistItem.latestPriceScaled !== null
                              ? formatPrice(
                                  locale,
                                  dossier.watchlistItem.latestPriceScaled,
                                  dossier.watchlistItem.currency,
                                  2
                                )
                              : '--'
                          }
                        />
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('dossier.drawdownTrigger')}
                      </div>
                      <div className="mt-0.5 font-mono text-[13px] font-semibold">
                        <MaskedValue
                          value={
                            dossier.watchlistItem.drawdownFromHighBps !== null
                              ? formatPercent(
                                  locale,
                                  dossier.watchlistItem.drawdownFromHighBps / 10_000
                                )
                              : '--'
                          }
                        />
                      </div>
                    </div>
                  </div>
                  {dossier.watchlistItem.thesisNote ? (
                    <div
                      className="mt-3 rounded-[6px] border px-3 py-2 text-[12px] leading-relaxed"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-secondary)'
                      }}
                    >
                      <MaskedValue value={ledgerText(dossier.watchlistItem.thesisNote)} />
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* Fundamentals, Data Quality, Capital Flow, Technical Strategies/Patterns & Live Catalysts */}
              <DossierFundamentalsCatalystsPanel
                locale={locale}
                resolvedSymbol={resolvedSymbol}
                resolvedMarket={resolvedMarket}
                resolvedAssetClass={resolvedAssetClass}
                resolvedCurrency={resolvedCurrency}
                baseCurrency={baseCurrency}
                privacyBlur={privacyBlur}
                fundamentals={matchedFundamentals}
                loadingFundamentals={loadingFundamentals}
                onRefreshFundamentals={handleRefreshFundamentals}
                dataQuality={matchedDataQuality}
                ohlcv={matchedOhlcv}
                capitalFlow={matchedCapitalFlow}
                catalysts={matchedCatalysts}
                loadingCatalysts={loadingCatalysts}
                askingSymbolFollowUp={askingSymbolFollowUp}
                onVerifyCatalystsWithAgent={handleVerifyCatalystsWithAgent}
                onRefreshCatalysts={handleRefreshCatalysts}
                quoteSource={quoteSource}
                middleSlot={
                  <DossierTechnicalPanel
                    view="strategies"
                    locale={locale}
                    privacyBlur={privacyBlur}
                    strategies={matchedStrategies}
                    orderedStrategies={orderedStrategies}
                  />
                }
              />

              {/* Locked-Symbol Follow-Up Q&A & Persistent Multi-Turn Research Sessions */}
              <DossierResearchChatPanel
                locale={locale}
                resolvedSymbol={resolvedSymbol}
                resolvedMarket={resolvedMarket}
                privacyBlur={privacyBlur}
                sectionRef={followUpSectionRef}
                sessions={matchedSessions}
                activeSession={matchedActiveSession}
                loadingResearchSessions={loadingResearchSessions}
                onNewSession={() => {
                  clearActiveResearchSession()
                  clearSymbolFollowUpHistory()
                }}
                onDeleteActiveSession={() => void handleDeleteActiveSession()}
                onOpenSession={(sessionId) => void openResearchSession(sessionId)}
                followUpQuestion={followUpQuestion}
                onFollowUpQuestionChange={setFollowUpQuestion}
                askingSymbolFollowUp={askingSymbolFollowUp}
                onSubmitFollowUp={(copyOnly) => void handleFollowUp(copyOnly)}
                followUpHistory={matchedFollowUpHistory}
                copiedFollowUpKeys={copiedFollowUpKeys}
                agentStreamState={agentStreamState}
              />

              {/* Active Decision Signals, Auditable Research Memory & Matched Local Intel */}
              <DossierResearchOverviewCards
                locale={locale}
                resolvedCurrency={resolvedCurrency}
                privacyBlur={privacyBlur}
                dossier={dossier}
                consensus={consensus}
                matchedMemory={matchedMemory}
              />
            </div>
          ) : activeTab === 'kline' ? (
            <DossierTechnicalPanel
              view="kline"
              locale={locale}
              privacyBlur={privacyBlur}
              ohlcv={matchedOhlcv}
              chipDistribution={matchedChipDistribution}
              loadingOhlcv={loadingOhlcv}
              syncingOhlcv={syncingOhlcv}
              tradeMarkers={reviewData?.tradeMarkers}
              signals={dossier?.signals}
              avgCostPrice={avgCostNative}
              pnlPct={holdingUnrealizedPnlPct}
              sniperLevels={extractedSniperLevels}
              onSyncKline={handleSyncKline}
            />
          ) : activeTab === 'pretrade' ? (
            <PreTradeSimulatorPanel
              symbol={resolvedSymbol}
              market={resolvedMarket ?? 'US'}
              assetId={dossier?.assetId ?? assetReviewAssetId ?? null}
              currency={resolvedCurrency ?? baseCurrency}
              defaultPriceScaled={defaultPreTradePriceScaled}
            />
          ) : activeTab === 'review' ? (
            <DossierTransactionsPanel
              locale={locale}
              reviewData={reviewData}
              isLoading={isLoading}
              privacyBlur={privacyBlur}
              onToggleSplitAdjusted={toggleSplitAdjusted}
              quoteSource={quoteSource}
            />
          ) : activeTab === 'diff' ? (
            <DossierDiffPanel
              locale={locale}
              resolvedCurrency={resolvedCurrency}
              privacyBlur={privacyBlur}
              diff={diff}
              dossier={dossier}
            />
          ) : (
            <DossierConsensusPanel
              locale={locale}
              resolvedCurrency={resolvedCurrency}
              privacyBlur={privacyBlur}
              consensus={consensus}
            />
          )}
        </div>
      </aside>
    </div>
  )
}
