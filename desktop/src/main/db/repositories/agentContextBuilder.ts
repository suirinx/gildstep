// Deterministic Local Agent context-pack assembly from live repositories (v0.7).
// Shared by the `agent:buildContextPack` IPC, the local CLI runner, and the read-only
// MCP `get_analysis_context_pack` tool. Pure redaction/prompt logic lives in
// `shared/engine/agentContext.ts`; this module only gathers inputs.

import type {
  AgentBrokerLiveSummaryContext,
  AgentProviderId,
  AgentResearchMemoryContext,
  AgentTechnicalIndicatorContext,
  AnalysisContextPack,
  BrokerLiveSnapshot,
  CurrencyCode,
  Market,
  MarketCacheStatus,
  MarketRegimeSnapshot,
  OhlcvWithIndicatorsResult,
  StrategyLensId,
  TechnicalIndicatorSnapshot,
  ViewScope
} from '../../../shared/types/domain'
import { ALL_GROUP_SCOPE_KEY } from '../../../shared/types/domain'
import { getAppLocale, type AppLocale } from '../../../shared/i18n/core'
import type {
  BuildAgentContextPackInput,
  BuildAgentContextPackResult,
  GetOhlcvIndicatorsInput
} from '../../../shared/types/ipc'
import {
  DEFAULT_LOCAL_AGENT_CONFIG,
  WATCHLIST_IPC_MAX_SYMBOLS,
  buildAnalysisContextPackWithMap,
  buildLocalAgentPrompt,
  resolveAgentPrivacyFlags,
  singleAgentSymbol,
  type AgentPromptScopeBinding,
  type AgentScopedTargetIdentity
} from '../../../shared/engine/agentContext'
import { sanitizeTickerForRatioMode } from '../../../shared/engine/riskExposure'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import { resolveFxRateMicros } from '../../../shared/engine/accounting'
import { convertMinorCurrency } from '../../../shared/engine/money'
import type { PortfolioRepository } from './portfolioRepo'
import type { ObligationsRepository } from './obligationsRepo'

export interface OhlcvServiceReadLike {
  getOhlcvWithIndicators(input: GetOhlcvIndicatorsInput): OhlcvWithIndicatorsResult
  getMarketRegimeSnapshot(
    locale?: AppLocale,
    fallbackBenchmarkPoints?: ReadonlyMap<string, Array<{ date: string; valueScaled: number }>>
  ): MarketRegimeSnapshot
  getStatus?: () => MarketCacheStatus
}

export interface BrokerLiveHubContextLike {
  getCachedBrokerLiveSnapshot?: () => BrokerLiveSnapshot | null
}

export interface AgentContextRepos {
  portfolio: PortfolioRepository
  obligations?: ObligationsRepository
  ohlcvService?: OhlcvServiceReadLike | null
  brokerLiveHubService?: BrokerLiveHubContextLike | null
}

const MAX_CONTEXT_TECHNICAL_SNAPSHOTS = 25
const MAX_CONTEXT_RESEARCH_MEMORY = 15

function buildAgentBrokerLiveSummary(
  snapshot: BrokerLiveSnapshot,
  privacyRatioOnly: boolean
): AgentBrokerLiveSummaryContext {
  const connectedProviders = snapshot.providerStatuses
    .filter((p) => p.connected)
    .map((p) => p.provider)
  const overlaps = (snapshot.analytics.overlaps ?? snapshot.overlap ?? []).map((ov, idx) => {
    const base = {
      symbol: privacyRatioOnly ? sanitizeTickerForRatioMode(ov.symbol, 'ASSET', idx) : ov.symbol,
      providers: [...ov.providers],
      combinedWeightPct: ov.combinedWeightPct,
      concentrationRisk: ov.concentrationRisk
    }
    if (!privacyRatioOnly) {
      return {
        ...base,
        mergedQuantity: ov.mergedQuantity,
        mergedMarketValueBaseMinor: ov.mergedMarketValueBaseMinor
      }
    }
    return base
  })

  const optionsDteRisk = (snapshot.analytics.optionsDteBuckets ?? snapshot.optionsDte ?? []).map(
    (b) => ({
      bucket: b.bucket,
      label: b.label,
      contractCount: b.contractCount,
      positionCount: b.positionCount,
      netDelta: b.netDelta,
      netTheta: b.netTheta,
      avgIvPct: b.avgIvPct,
      riskLevel: b.riskLevel
    })
  )

  const summary: AgentBrokerLiveSummaryContext = {
    mode: snapshot.mode,
    fetchedAt: snapshot.fetchedAt,
    connectedProviders,
    accountCount: snapshot.accounts.length,
    totalPositionCount: snapshot.analytics.totalPositionCount,
    totalOptionPositionCount: snapshot.analytics.totalOptionPositionCount,
    workingOrderCount: snapshot.workingOrders.length,
    combinedMarginUtilizationPct: snapshot.analytics.combinedMarginUtilizationPct,
    crossBrokerOverlapCount: snapshot.analytics.crossBrokerOverlapCount,
    overlaps,
    optionsDteRisk,
    ledgerDiffSummary: {
      matchedCount: snapshot.analytics.ledgerDiffSummary.matchedCount,
      qtyDiffCount: snapshot.analytics.ledgerDiffSummary.qtyDiffCount,
      missingInLocalCount: snapshot.analytics.ledgerDiffSummary.missingInLocalCount,
      missingInBrokerCount: snapshot.analytics.ledgerDiffSummary.missingInBrokerCount
    }
  }

  if (!privacyRatioOnly) {
    summary.combinedNetLiquidationBaseMinor = snapshot.analytics.combinedNetLiquidationBaseMinor
    summary.combinedCashBaseMinor = snapshot.analytics.combinedCashBaseMinor
    summary.combinedBuyingPowerBaseMinor = snapshot.analytics.combinedBuyingPowerBaseMinor
    summary.combinedUnrealizedPnlBaseMinor = snapshot.analytics.combinedUnrealizedPnlBaseMinor
  }

  return summary
}

function snapshotToAgentTechnicalContext(
  snap: TechnicalIndicatorSnapshot
): AgentTechnicalIndicatorContext {
  return {
    symbol: snap.symbol,
    market: snap.market,
    asOfDate: snap.asOfDate,
    maAlignment: snap.maAlignment,
    biasMa5Pct: snap.biasMa5Pct,
    biasMa20Pct: snap.biasMa20Pct,
    overextendedAboveMa5: snap.overextendedAboveMa5,
    rsi14: snap.rsi14,
    rsiZone: snap.rsiZone,
    macdCross: snap.macdCross,
    volumeRatio5d: snap.volumeRatio5d,
    drawdownFrom180dHighPct: snap.drawdownFrom180dHighPct,
    buyZoneSignal: snap.buyZoneSignal
  }
}

export interface AgentContextBuildOptions {
  locale?: AppLocale
  now?: () => Date
  maxIntelHeadlines?: number
  defaultStrategyLens?: StrategyLensId
  /** Default amount inclusion when the caller does not specify (default: false / privacy_ratio_only). */
  defaultIncludeAmounts?: boolean
  /** Optional per-copy promptRef injected into derived Copy-Prompt schema & binding instructions. */
  promptRef?: string
}

function isCreatedVisibleOnDate(createdAt: string | null | undefined, asOfDate: string): boolean {
  if (!createdAt) return true
  const ms = Date.parse(createdAt)
  if (!Number.isFinite(ms)) return createdAt.slice(0, 10) <= asOfDate
  return getTodayIsoInTimezone(new Date(ms), 'Asia/Shanghai') <= asOfDate
}

/**
 * Builds a deterministic AnalysisContextPack + prompt for local CLI agents, manual chat
 * copy or the read-only MCP tool. Defaults to `privacy_ratio_only` unless explicitly enabled.
 * `privacyRatioOnly === true` (or `includeAmounts === false`) strips every minor-unit amount,
 * price, quantity and account name. Secrets are never read.
 */
export function buildAgentContextPackWithScopeMeta(
  repos: AgentContextRepos,
  input?: BuildAgentContextPackInput,
  options: AgentContextBuildOptions = {}
): { result: BuildAgentContextPackResult; scopeBinding: AgentPromptScopeBinding } {
  const locale = options.locale ?? getAppLocale()
  const now = options.now ?? (() => new Date())
  const portfolio = repos.portfolio
  const scope: ViewScope = input?.scope ?? 'net_worth'
  const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
  const asOfDate = input?.asOfDate ?? getTodayIsoInTimezone(now(), 'Asia/Shanghai')
  const strategyLens: StrategyLensId =
    input?.strategyLens ?? options.defaultStrategyLens ?? DEFAULT_LOCAL_AGENT_CONFIG.defaultStrategyLens
  const { includeAmounts, privacyRatioOnly } = resolveAgentPrivacyFlags(
    input,
    options.defaultIncludeAmounts ?? DEFAULT_LOCAL_AGENT_CONFIG.includeAmounts
  )
  const target: AgentProviderId | 'generic' = input?.target ?? 'generic'
  const single = singleAgentSymbol(input?.targetMode, input?.focusSymbols, locale)

  const settings = portfolio.getSettings()
  const summary = portfolio.getOverview({ scope, groupScopeKey, asOfDate })
  const positions = portfolio.listPositions({ scope, groupScopeKey, asOfDate })
    .filter((p) => !single || p.asset.symbol.trim().toUpperCase() === single)
  const accountNameById: Record<string, string> = {}
  if (includeAmounts && positions.length > 0) {
    const accountIds = new Set(positions.map((p) => p.accountId))
    for (const acc of portfolio.listAccounts({ includeArchived: true })) {
      if (accountIds.has(acc.id)) accountNameById[acc.id] = acc.name
    }
  }
  const obligations = repos.obligations ?? portfolio.obligationsForInsights
  const cashMetrics = obligations.getCashMetrics(asOfDate, settings.obligationReserveWindowDays)
  const todayIso = getTodayIsoInTimezone(now(), 'Asia/Shanghai')
  const riskExposure = portfolio.getRiskExposure({ scope, groupScopeKey, asOfDate }, locale, todayIso)
  const dataHealth = portfolio.insights.getDataHealth({ scope, groupScopeKey, asOfDate }, locale)
  const staleAssetIds = portfolio.insights.getStaleAssetIds({ scope, groupScopeKey, asOfDate })

  let overdueObligationCount = 0
  let upcomingObligationCount = 0
  try {
    const instances = obligations.listObligationInstances({ asOfDate })
    for (const inst of instances) {
      if (inst.status === 'paid' || inst.status === 'skipped') continue
      if (inst.status === 'overdue' || inst.dueDate < asOfDate) overdueObligationCount += 1
      else upcomingObligationCount += 1
    }
  } catch {
    overdueObligationCount = 0
    upcomingObligationCount = 0
  }

  const maxIntelHeadlines = single ? 0 : options.maxIntelHeadlines ?? DEFAULT_LOCAL_AGENT_CONFIG.maxIntelHeadlines
  const recentIntel =
    maxIntelHeadlines > 0
      ? portfolio.listIntelItems({ limit: Math.min(50, maxIntelHeadlines), asOfDate })
      : []

  // Convert each active account shortfall into baseCurrency using dated FX (NEVER mix currencies!)
  const fxMapForDate = portfolio.getValuationFxMapForDate(asOfDate)
  const accountShortfallsBase = cashMetrics.accountShortfalls
    .filter((s) => s.shortfallMinor > 0)
    .map((s) => {
      if (s.currency === summary.baseCurrency) {
        return {
          accountId: s.accountId,
          currency: s.currency,
          shortfallBaseMinor: s.shortfallMinor
        }
      }
      const fx = resolveFxRateMicros(s.currency, summary.baseCurrency, fxMapForDate)
      return {
        accountId: s.accountId,
        currency: s.currency,
        shortfallBaseMinor:
          fx === null ? null : convertMinorCurrency(s.shortfallMinor, s.currency, summary.baseCurrency, fx)
      }
    })

  // Check FX completeness & staleness for every active mandatory obligation currency
  let obligationFxComplete = (cashMetrics.missingFxCurrencies?.length ?? 0) === 0
  if (obligationFxComplete) {
    const asOfMs = Date.parse(`${asOfDate.slice(0, 10)}T00:00:00Z`)
    const isStale = (quoteAt: string | null | undefined, manualOverride: number | null): boolean => {
      if (manualOverride != null) return false
      const d = (quoteAt ?? '').slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return true
      const dMs = Date.parse(`${d}T00:00:00Z`)
      return Number.isFinite(asOfMs) && Number.isFinite(dMs) && Math.floor((asOfMs - dMs) / 86_400_000) > 4
    }
    const resolveLegs = (from: CurrencyCode, to: CurrencyCode) => {
      if (from === to) return []
      const direct = fxMapForDate.get(`${from}/${to}`) ?? fxMapForDate.get(`${to}/${from}`)
      if (direct) return [direct]
      for (const pivot of ['CNY', 'USD'] as const) {
        if (pivot === from || pivot === to) continue
        const l1 = fxMapForDate.get(`${from}/${pivot}`) ?? fxMapForDate.get(`${pivot}/${from}`)
        const l2 = fxMapForDate.get(`${pivot}/${to}`) ?? fxMapForDate.get(`${to}/${pivot}`)
        if (l1 && l2) return [l1, l2]
      }
      return null
    }
    for (const [key, reservedNative] of Object.entries(cashMetrics.reservedByAccountCurrency)) {
      if (reservedNative <= 0) continue
      const sepIdx = key.lastIndexOf(':')
      if (sepIdx <= 0) continue
      const ccy = key.slice(sepIdx + 1) as CurrencyCode
      if (ccy === summary.baseCurrency) continue
      const legs = resolveLegs(ccy, summary.baseCurrency)
      if (!legs || legs.some((l) => isStale(l.quoteAt, l.manualOverrideMicros))) {
        obligationFxComplete = false
        break
      }
    }
  }

  const isHistoricalAsOf = asOfDate < todayIso
  const rawFocusCount = (input?.focusSymbols ?? []).map((s) => s.trim()).filter(Boolean).length
  if (rawFocusCount > WATCHLIST_IPC_MAX_SYMBOLS) {
    throw new TypeError(`focusSymbols exceeds maximum batch limit (${WATCHLIST_IPC_MAX_SYMBOLS})`)
  }
  if (input?.targetMode === 'watchlist_batch' && rawFocusCount === 0) {
    throw new TypeError('watchlist_batch requires at least one focus symbol')
  }
  const normalizedFocusSet =
    input?.targetMode === 'watchlist_batch' && input.focusSymbols && input.focusSymbols.length > 0
      ? new Set(input.focusSymbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
      : null
  const scopedWatchlist = portfolio
    .listWatchlist()
    .filter((w) => {
      if (!isCreatedVisibleOnDate(w.createdAt, asOfDate)) return false
      const sym = w.symbol.trim().toUpperCase()
      if (single !== undefined) return sym === single
      if (normalizedFocusSet) return normalizedFocusSet.has(sym)
      return true
    })
    .map((w) => {
      if (!isHistoricalAsOf) return w
      // For historical back-dated packs (< today), Schema v7 watchlist_items does not version
      // edits to name/thesisNote/targets/latestPrice. Omit any field whose timestamp proves it was
      // updated or quoted after `asOfDate` so future edits never leak into historical packs.
      const fieldsUnmodifiedSinceAsOf = isCreatedVisibleOnDate(w.updatedAt, asOfDate)
      const quoteVisible =
        w.latestQuoteAt !== null &&
        isCreatedVisibleOnDate(w.latestQuoteAt, asOfDate) &&
        fieldsUnmodifiedSinceAsOf
      return {
        ...w,
        name: fieldsUnmodifiedSinceAsOf ? w.name : w.symbol,
        latestPriceScaled: quoteVisible ? w.latestPriceScaled : null,
        latestQuoteAt: quoteVisible ? w.latestQuoteAt : null,
        thesisNote: fieldsUnmodifiedSinceAsOf ? w.thesisNote : null,
        strategyTag: fieldsUnmodifiedSinceAsOf ? w.strategyTag : null,
        targetBuyPriceScaled: fieldsUnmodifiedSinceAsOf ? w.targetBuyPriceScaled : null,
        drawdownFromHighBps: fieldsUnmodifiedSinceAsOf ? w.drawdownFromHighBps : null,
        high52wPriceScaled: fieldsUnmodifiedSinceAsOf ? w.high52wPriceScaled : null,
        triggerStatus: quoteVisible && fieldsUnmodifiedSinceAsOf ? w.triggerStatus : 'watching'
      }
    })

  // On historical back-dated packs (< today), Schema v7 `assets` has no `updated_at`, so omit mutable
  // asset display names (fall back to immutable symbol) so later renames never leak into historical packs (#8).
  const packPositions = isHistoricalAsOf
    ? positions.map((p) => ({
        ...p,
        asset: { ...p.asset, name: p.asset.symbol }
      }))
    : positions

  // v0.11.0: Pull deterministic technical indicator snapshots (capped at 25),
  // auditable prior research memory (capped at 15, strict anti-lookahead as_of_date <= asOfDate),
  // and cross-market regime snapshot when available.
  const activeCandidateTargets: Array<{ symbol: string; market: Market }> = []
  const seenTargets = new Set<string>()
  const activeSymbolSet = new Set<string>()
  const addTargetCandidate = (symbol: string, market: Market | null | undefined): void => {
    const sym = symbol.trim().toUpperCase()
    if (!sym) return
    activeSymbolSet.add(sym)
    if (!market) return
    const key = `${market}:${sym}`
    if (seenTargets.has(key)) return
    seenTargets.add(key)
    activeCandidateTargets.push({ symbol: sym, market })
  }

  const rawFocusUpper = (input?.focusSymbols ?? [])
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
  const marketBySymbol = new Map<string, Market>()
  for (const p of packPositions) {
    if (!(p.quantityScaled > 0 || (p.marketValueBaseMinor ?? 0) > 0)) continue
    const sym = p.asset.symbol.trim().toUpperCase()
    if (!marketBySymbol.has(sym)) marketBySymbol.set(sym, p.asset.market)
  }
  for (const w of scopedWatchlist) {
    const sym = w.symbol.trim().toUpperCase()
    if (!marketBySymbol.has(sym)) marketBySymbol.set(sym, w.market)
  }
  if (single !== undefined) {
    addTargetCandidate(single, marketBySymbol.get(single) ?? null)
  } else {
    for (const sym of rawFocusUpper) {
      addTargetCandidate(sym, marketBySymbol.get(sym) ?? null)
    }
    for (const p of packPositions) {
      if (!(p.quantityScaled > 0 || (p.marketValueBaseMinor ?? 0) > 0)) continue
      addTargetCandidate(p.asset.symbol, p.asset.market)
    }
    for (const w of scopedWatchlist) {
      addTargetCandidate(w.symbol, w.market)
    }
  }

  const technicalSnapshots: AgentTechnicalIndicatorContext[] = []
  if (repos.ohlcvService) {
    for (const targetItem of activeCandidateTargets) {
      if (technicalSnapshots.length >= MAX_CONTEXT_TECHNICAL_SNAPSHOTS) break
      try {
        const res = repos.ohlcvService.getOhlcvWithIndicators({
          symbol: targetItem.symbol,
          market: targetItem.market,
          adjMode: 'qfq',
          limitBars: 180
        })
        const snap = res?.snapshot
        if (!snap || snap.barCount <= 0) continue
        if (snap.asOfDate && snap.asOfDate > asOfDate) continue
        technicalSnapshots.push(snapshotToAgentTechnicalContext(snap))
      } catch {
        // Degrade gracefully if cache is unavailable or symbol has no bars
      }
    }
  }

  let researchMemory: AgentResearchMemoryContext[] = []
  try {
    if (
      activeSymbolSet.size > 0 &&
      typeof portfolio.agentResearch?.listResearchMemory === 'function'
    ) {
      const rows = portfolio.agentResearch.listResearchMemory({
        symbols: Array.from(activeSymbolSet),
        asOfDate,
        limit: MAX_CONTEXT_RESEARCH_MEMORY
      })
      researchMemory = rows
        .filter((m) => m.asOfDate <= asOfDate)
        .slice(0, MAX_CONTEXT_RESEARCH_MEMORY)
        .map((m) => ({
          symbol: m.symbol,
          market: m.market,
          strategyLens: m.strategyLens,
          asOfDate: m.asOfDate,
          action: m.action,
          adjustedScore: m.adjustedScore,
          thesisSummary: m.thesisSummary,
          invalidationCondition: m.invalidationCondition,
          outcome30dVerdict: m.outcome30dVerdict,
          outcome30dReturnBps: m.outcome30dReturnBps
        }))
    }
  } catch {
    researchMemory = []
  }

  let marketRegimeSnapshot: MarketRegimeSnapshot | null = null
  if (repos.ohlcvService) {
    try {
      const fallbackPts =
        typeof portfolio.getBenchmarkPointsMapForRegime === 'function'
          ? portfolio.getBenchmarkPointsMapForRegime({ toDate: asOfDate })
          : undefined
      const candidateRegime = repos.ohlcvService.getMarketRegimeSnapshot(locale, fallbackPts)
      if (
        candidateRegime &&
        candidateRegime.totalIndices > 0 &&
        (!isHistoricalAsOf || candidateRegime.asOfDate <= asOfDate)
      ) {
        marketRegimeSnapshot = candidateRegime
      }
    } catch {
      marketRegimeSnapshot = null
    }
  }

  const { pack, reverseSymbolMap } = buildAnalysisContextPackWithMap({
    locale,
    generatedAt: now().toISOString(),
    asOfDate,
    scope,
    groupScopeKey,
    baseCurrency: summary.baseCurrency,
    strategyLens,
    includeAmounts,
    privacyRatioOnly,
    targetMode: input?.targetMode,
    focusSymbols: input?.focusSymbols,
    summary,
    positions: packPositions,
    accountNameById,
    staleAssetIds,
    watchlist: scopedWatchlist,
    riskExposure,
    cashMetrics,
    accountShortfallsBase,
    obligationFxComplete,
    reserveWindowDays: settings.obligationReserveWindowDays,
    overdueObligationCount,
    upcomingObligationCount,
    recentIntel,
    maxIntelHeadlines,
    dataHealthGrade: dataHealth.grade,
    valuationCoveragePct: dataHealth.valuationCoveragePct,
    ...(technicalSnapshots.length > 0 ? { technicalSnapshots } : {}),
    ...(researchMemory.length > 0 ? { researchMemory } : {}),
    ...(marketRegimeSnapshot !== null ? { marketRegimeSnapshot } : {})
  })

  let brokerLiveSummary: AgentBrokerLiveSummaryContext | null = null
  if (
    !isHistoricalAsOf &&
    single === undefined &&
    typeof repos.brokerLiveHubService?.getCachedBrokerLiveSnapshot === 'function'
  ) {
    try {
      const liveSnapshot = repos.brokerLiveHubService.getCachedBrokerLiveSnapshot()
      if (liveSnapshot) {
        brokerLiveSummary = buildAgentBrokerLiveSummary(liveSnapshot, privacyRatioOnly)
      }
    } catch {
      brokerLiveSummary = null
    }
  }

  const enrichedPack: AnalysisContextPack =
    brokerLiveSummary !== null ? { ...pack, brokerLiveSummary } : pack
  const prompt = buildLocalAgentPrompt(enrichedPack, target, locale, options.promptRef)
  const result: BuildAgentContextPackResult = {
    pack: enrichedPack,
    systemPrompt: prompt.systemPrompt,
    userPrompt: prompt.userPrompt,
    combinedPrompt: prompt.combinedPrompt,
    promptHash: prompt.promptHash
  }

  // Build market-aware allowlist from UNPROJECTED scoped watchlist, holdings, and raw focusSymbols
  // so ratio-only projection tokens (ITEM-1 / FOCUS-1) can be unmasked and validated against real identities.
  const isScopedMode =
    pack.targetMode === 'watchlist_batch' || pack.targetMode === 'single_symbol'
  let allowedTargets: AgentScopedTargetIdentity[] | null = null
  if (isScopedMode) {
    const targets: AgentScopedTargetIdentity[] = []
    const seen = new Set<string>()
    const addTarget = (symbol: string, market?: AgentScopedTargetIdentity['market']) => {
      const sym = symbol.trim().toUpperCase()
      if (!sym) return
      const key = `${market ?? ''}:${sym}`
      if (seen.has(key)) return
      seen.add(key)
      targets.push({ symbol: sym, market: market ?? null })
    }
    const rawFocusSymbols =
      single !== undefined
        ? [single]
        : Array.from(new Set((input?.focusSymbols ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean)))
    const focusSet = new Set(rawFocusSymbols)
    const matchedFocus = new Set<string>()
    for (const w of scopedWatchlist) {
      const sym = w.symbol.trim().toUpperCase()
      if (focusSet.has(sym)) {
        addTarget(sym, w.market)
        matchedFocus.add(sym)
      }
    }
    for (const p of positions) {
      if (!(p.quantityScaled > 0 || (p.marketValueBaseMinor ?? 0) > 0)) continue
      const sym = p.asset.symbol.trim().toUpperCase()
      if (focusSet.has(sym)) {
        addTarget(sym, p.asset.market)
        matchedFocus.add(sym)
      }
    }
    for (const sym of focusSet) {
      if (!matchedFocus.has(sym)) {
        addTarget(sym, null)
      }
    }
    allowedTargets = targets
  }

  return {
    result,
    scopeBinding: {
      allowedTargets,
      reverseSymbolMap,
      promptMetadata: {
        promptHash: result.promptHash,
        scope,
        groupScopeKey,
        asOfDate,
        strategyLens,
        privacyMode: pack.privacyMode,
        includeAmounts: pack.includeAmounts
      }
    }
  }
}

export function buildAgentContextPackFromRepos(
  repos: AgentContextRepos,
  input?: BuildAgentContextPackInput,
  options: AgentContextBuildOptions = {}
): BuildAgentContextPackResult {
  return buildAgentContextPackWithScopeMeta(repos, input, options).result
}

/** Privacy-safe summary of a context pack persisted alongside a research report. */
export function summarizeContextPack(result: BuildAgentContextPackResult): Record<string, unknown> {
  const p = result.pack
  return {
    packVersion: p.packVersion,
    asOfDate: p.asOfDate,
    scope: p.scope,
    groupScopeKey: p.groupScopeKey,
    privacyMode: p.privacyMode,
    strategyLens: p.strategyLens.id,
    holdingCount: p.holdings.length,
    watchlistCount: p.watchlist.length,
    intelHeadlineCount: p.recentIntelHeadlines.length,
    technicalSnapshotCount: p.technicalSnapshots?.length ?? 0,
    researchMemoryCount: p.researchMemory?.length ?? 0,
    marketRegime: p.marketRegimeSnapshot?.regime ?? null,
    dataHealthGrade: p.dataHealthGrade,
    focusSymbols: p.focusSymbols,
    promptHash: result.promptHash
  }
}
