// Pure deterministic Local Agent Strategy Lenses, Context Pack Builder,
// JSON Schema draft-07, Prompt Builder & Strict Research Artifact Parser (v0.7).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { z } from 'zod'
import type {
  AgentPrivacyMode,
  AgentProviderId,
  AgentResearchMemoryContext,
  AgentTargetMode,
  AgentTechnicalIndicatorContext,
  AnalysisContextHoldingItem,
  AnalysisContextPack,
  AnalysisContextWatchlistItem,
  CashMetricsSummary,
  ComputedPosition,
  CurrencyCode,
  DataHealthGrade,
  IntelItemRecord,
  LocalAgentConfigRecord,
  Market,
  MarketRegimeSnapshot,
  PortfolioRiskExposureResult,
  PortfolioSummary,
  ResearchArtifactPayload,
  ResearchDebateRound,
  ResearchInvalidationTrigger,
  ResearchSignalDraft,
  StrategyLensDefinition,
  StrategyLensId,
  ViewScope,
  WatchlistItemRecord
} from '../types/domain'
import { CURRENCIES, MARKETS } from '../types/domain'
import { getAppLocale, tShared, type AppLocale } from '../i18n/core'
import { applySignalGuardrail } from './decisionSignals'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'
import { sanitizeRiskExposureForRatioMode, sanitizeTickerForRatioMode } from './riskExposure'

// ---------------------------------------------------------------------------
// 1. 5 Built-in Strategy Lenses
// ---------------------------------------------------------------------------

function strategyLens(id: StrategyLensId, days: number, locale: AppLocale): StrategyLensDefinition {
  const text = (field: string) => tShared(locale, 'agent:' + id + field)
  return {
    id,
    name: text('Name'),
    englishName: tShared('en', 'agent:' + id + 'Name'),
    summary: text('Summary'),
    focusPoints: [text('Point1'), text('Point2'), text('Point3')],
    guardrailPrompt: text('Guardrail'),
    defaultHorizonDays: days
  }
}

export function getStrategyLenses(locale: AppLocale = getAppLocale()): Record<StrategyLensId, StrategyLensDefinition> {
  return {
    rebalance_value: strategyLens('rebalance_value', 30, locale),
    quality_growth: strategyLens('quality_growth', 30, locale),
    trend_anti_chase: strategyLens('trend_anti_chase', 7, locale),
    crisis_hedge: strategyLens('crisis_hedge', 30, locale),
    dividend_cashflow: strategyLens('dividend_cashflow', 30, locale)
  }
}

// The legacy exports remain Chinese for callers which have not migrated yet.
export const STRATEGY_LENSES = getStrategyLenses('zh-CN')

export const STRATEGY_LENS_LIST: StrategyLensDefinition[] = [
  STRATEGY_LENSES.rebalance_value,
  STRATEGY_LENSES.quality_growth,
  STRATEGY_LENSES.trend_anti_chase,
  STRATEGY_LENSES.crisis_hedge,
  STRATEGY_LENSES.dividend_cashflow
]

export const WATCHLIST_AUTO_BATCH_SIZE = 8
export const WATCHLIST_IPC_MAX_SYMBOLS = 30

export function chunkWatchlistSymbols(
  symbols: readonly string[],
  chunkSize = WATCHLIST_AUTO_BATCH_SIZE
): string[][] {
  const deduped = Array.from(
    new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
  )
  if (deduped.length === 0) return []
  const size = Math.max(1, Math.min(WATCHLIST_IPC_MAX_SYMBOLS, Math.trunc(chunkSize)))
  const chunks: string[][] = []
  for (let i = 0; i < deduped.length; i += size) {
    chunks.push(deduped.slice(i, i + size))
  }
  return chunks
}

export const DEFAULT_LOCAL_AGENT_CONFIG: LocalAgentConfigRecord = {
  preferredProvider: 'agy',
  includeAmounts: false,
  privacyMode: 'privacy_ratio_only',
  defaultStrategyLens: 'rebalance_value',
  customCliLabel: null,
  customCliConfigured: false,
  customCliArgsPreset: 'stdin_json',
  marketCloseReminderEnabled: false,
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: null,
  defaultModelOverride: null,
  autoPostMarketReview: false,
  timeoutSeconds: 180,
  maxIntelHeadlines: 20,
  updatedAt: '1970-01-01T00:00:00.000Z'
}

// ---------------------------------------------------------------------------
// 2. Secret & Privacy Redaction Guardrails
// ---------------------------------------------------------------------------

export const SAFE_STRATEGY_TAG_ALLOWLIST = [
  'rebalance_value',
  'quality_growth',
  'trend_anti_chase',
  'crisis_hedge',
  'dividend_cashflow',
  'value',
  'growth',
  'dividend',
  'index',
  'hedge',
  'core',
  'satellite',
  'dca',
  'momentum',
  'income',
  'other'
] as const

const SAFE_STRATEGY_TAG_SET = new Set<string>(SAFE_STRATEGY_TAG_ALLOWLIST)

export function sanitizeStrategyTagForRatioMode(tag: string | null | undefined): string | null {
  if (!tag) return null
  const normalized = tag.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (normalized.length === 0) return null
  return SAFE_STRATEGY_TAG_SET.has(normalized) ? normalized : 'other'
}

const FORBIDDEN_SECRET_KEY_PATTERNS: RegExp[] = [
  /pin/i,
  /passphrase/i,
  /password/i,
  /secret/i,
  /api[_-]?key/i,
  /bearer/i,
  /token/i,
  /webdav.*pass/i,
  /private[_-]?key/i,
  /mnemonic/i,
  /seed[_-]?phrase/i
]

const MONETARY_AND_ACCOUNT_KEYS_FORBIDDEN_IN_PRIVACY_MODE = new Set<string>([
  'totalAssetsBaseMinor',
  'totalLiabilitiesBaseMinor',
  'netWorthBaseMinor',
  'cashAvailableBaseMinor',
  'mandatoryReservedBaseMinor',
  'personalRealInvestableBaseMinor',
  'totalShortfallBaseMinor',
  'marketValueBaseMinor',
  'costBasisBaseMinor',
  'unrealizedPnlBaseMinor',
  'quantityScaled',
  'marketPriceScaled',
  'avgCostUnitPriceScaled',
  'latestPriceScaled',
  'targetBuyPriceScaled',
  'high52wPriceScaled',
  'accountLabel',
  'accountName',
  'thesisNote',
  'thesisSummary',
  'invalidationCondition',
  'name'
])

function scanObjectForForbiddenKeys(
  value: unknown,
  privacyRatioOnly: boolean,
  pathPrefix = ''
): string[] {
  const found: string[] = []
  if (value === null || value === undefined || typeof value !== 'object') {
    return found
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      found.push(...scanObjectForForbiddenKeys(item, privacyRatioOnly, `${pathPrefix}[${idx}]`))
    })
    return found
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key
    if (FORBIDDEN_SECRET_KEY_PATTERNS.some((re) => re.test(key))) {
      found.push(fullPath)
    }
    if (
      privacyRatioOnly &&
      MONETARY_AND_ACCOUNT_KEYS_FORBIDDEN_IN_PRIVACY_MODE.has(key) &&
      child !== undefined
    ) {
      found.push(fullPath)
    }
    if (
      privacyRatioOnly &&
      key === 'latestClose' &&
      child !== null &&
      child !== undefined
    ) {
      found.push(fullPath)
    }
    found.push(...scanObjectForForbiddenKeys(child, privacyRatioOnly, fullPath))
  }
  return found
}

// ---------------------------------------------------------------------------
// 3. Deterministic Context Pack Builder
// ---------------------------------------------------------------------------

export interface BuildAnalysisContextPackInput {
  targetMode?: AgentTargetMode
  locale?: AppLocale
  generatedAt: string
  asOfDate: string
  scope: ViewScope
  groupScopeKey: string
  baseCurrency: CurrencyCode
  strategyLens: StrategyLensId
  /** Default true per user preference. Overridden to false if privacyRatioOnly === true. */
  includeAmounts?: boolean
  /** When true, strips all minor-unit monetary values, prices, quantities, and account names. */
  privacyRatioOnly?: boolean
  focusSymbols?: string[]
  summary: PortfolioSummary
  positions: ComputedPosition[]
  accountNameById?: Record<string, string>
  taxonomyTagsByAssetId?: Record<string, string[]>
  staleAssetIds?: ReadonlySet<string>
  watchlist: WatchlistItemRecord[]
  riskExposure: PortfolioRiskExposureResult
  cashMetrics: CashMetricsSummary
  /** Optional pre-converted base-currency shortfalls (keyed by accountId+currency); null means missing FX */
  accountShortfallsBase?: Array<{
    accountId: string
    currency: CurrencyCode
    shortfallBaseMinor: number | null
  }>
  /** False when any mandatory obligation lacks FX conversion; suppresses investableCash & mandatoryReserved */
  obligationFxComplete?: boolean
  reserveWindowDays: number
  overdueObligationCount?: number
  upcomingObligationCount?: number
  recentIntel: IntelItemRecord[]
  maxIntelHeadlines?: number
  dataHealthGrade: DataHealthGrade
  valuationCoveragePct: number
  /** Optional v0.11.0 deterministic technical indicator snapshots (ratio/indicator-only) */
  technicalSnapshots?: AgentTechnicalIndicatorContext[]
  /** Optional v0.11.0 prior research memory entries (sanitized in privacy_ratio_only mode) */
  researchMemory?: AgentResearchMemoryContext[]
  /** Optional v0.11.0 deterministic cross-market regime snapshot */
  marketRegimeSnapshot?: MarketRegimeSnapshot | null
}

function roundPct(ratio: number | null | undefined): number | null {
  if (ratio == null || !Number.isFinite(ratio)) return null
  return Number((ratio * 100).toFixed(2))
}

/** Older callers (including MCP) pass just one focus symbol without a target mode. */
export function singleAgentSymbol(
  targetMode: AgentTargetMode | undefined,
  focusSymbols: string[] | undefined,
  locale: AppLocale
): string | undefined {
  if (targetMode !== 'single_symbol' && !(targetMode === undefined && focusSymbols?.length === 1)) {
    return undefined
  }
  const symbol = focusSymbols?.[0]?.trim().toUpperCase()
  if (focusSymbols?.length !== 1 || !symbol || symbol.length > 40) {
    throw new TypeError(tShared(locale, 'agent:cli_invalidFocus'))
  }
  return symbol
}

export function resolveAgentPrivacyFlags(
  input?: { includeAmounts?: boolean; privacyRatioOnly?: boolean },
  fallbackIncludeAmounts = DEFAULT_LOCAL_AGENT_CONFIG.includeAmounts
): { includeAmounts: boolean; privacyRatioOnly: boolean; privacyMode: AgentPrivacyMode } {
  const privacyRatioOnly =
    input?.privacyRatioOnly === true
      ? true
      : input?.includeAmounts === false
        ? true
        : input?.privacyRatioOnly === false || input?.includeAmounts === true
          ? false
          : !fallbackIncludeAmounts
  return {
    includeAmounts: !privacyRatioOnly,
    privacyRatioOnly,
    privacyMode: privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts'
  }
}

/**
 * Deterministically assembles an AnalysisContextPack for local CLI agents or manual chat copy.
 * - Default `privacyRatioOnly` (ratio-only redacted) unless the caller explicitly enables
 *   `includeAmounts: true` or `privacyRatioOnly: false`.
 * - `privacyRatioOnly: true` strips ALL minor-unit monetary amounts, prices, quantities, and account names.
 * - NEVER includes PIN, backup passphrases, WebDAV passwords, API keys, or secrets.
 */
export function buildAnalysisContextPackWithMap(
  input: BuildAnalysisContextPackInput,
  locale: AppLocale = input.locale ?? getAppLocale()
): { pack: AnalysisContextPack; reverseSymbolMap: Record<string, AgentScopedTargetIdentity> } {
  const { includeAmounts, privacyRatioOnly, privacyMode } = resolveAgentPrivacyFlags(input)
  const lenses = getStrategyLenses(locale)
  const lens = lenses[input.strategyLens] ?? lenses.rebalance_value

  const single = singleAgentSymbol(input.targetMode, input.focusSymbols, locale)
  const focusSymbols = Array.from(
    new Set((input.focusSymbols ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean))
  ).sort()
  if (focusSymbols.length > WATCHLIST_IPC_MAX_SYMBOLS) {
    throw new TypeError(tShared(locale, 'agent:cli_invalidFocus'))
  }
  if (input.targetMode === 'watchlist_batch' && focusSymbols.length === 0) {
    throw new TypeError(tShared(locale, 'agent:cli_invalidFocus'))
  }

  const totalAssetsBig = BigInt(Math.max(0, Math.trunc(input.summary.totalAssetsBaseMinor)))
  const totalLiabilitiesBig = BigInt(
    Math.max(0, Math.trunc(input.summary.totalLiabilitiesBaseMinor))
  )
  const cashAvailBig = BigInt(Math.max(0, Math.trunc(input.summary.cashAvailableBaseMinor)))

  const cashWeightBps =
    totalAssetsBig > 0n
      ? toSafeNumber(
          mulDivHalfEven(cashAvailBig, BPS_SCALE_BIGINT, totalAssetsBig),
          'agentContext.cashWeightBps'
        )
      : null

  const liabilityToAssetBps =
    totalAssetsBig > 0n
      ? toSafeNumber(
          mulDivHalfEven(totalLiabilitiesBig, BPS_SCALE_BIGINT, totalAssetsBig),
          'agentContext.liabilityToAssetBps'
        )
      : null

  const personalRealInvestable =
    input.cashMetrics.personalRealInvestableBaseMinor ??
    input.cashMetrics.familyRealInvestableBaseMinor

  // Build deterministic sorted holdings list
  const sortedPositions = input.positions
    .filter((p) => p.quantityScaled > 0 || (p.marketValueBaseMinor ?? 0) > 0)
    .slice()
    .sort((a, b) => {
      const aVal = a.marketValueBaseMinor ?? 0
      const bVal = b.marketValueBaseMinor ?? 0
      if (bVal !== aVal) return bVal - aVal
      return a.asset.symbol.localeCompare(b.asset.symbol)
    })

  const holdings: AnalysisContextHoldingItem[] = sortedPositions.map((p) => {
    const valBig = BigInt(Math.max(0, Math.trunc(p.marketValueBaseMinor ?? 0)))
    const weightBps =
      totalAssetsBig > 0n && p.marketValueBaseMinor != null && p.marketValueBaseMinor > 0
        ? toSafeNumber(
            mulDivHalfEven(valBig, BPS_SCALE_BIGINT, totalAssetsBig),
            'agentContext.holdingWeightBps'
          )
        : 0

    const baseItem: AnalysisContextHoldingItem = {
      symbol: p.asset.symbol,
      market: p.asset.market,
      assetClass: p.asset.assetClass,
      currency: p.asset.currency,
      weightBps,
      returnPct: roundPct(p.returnRatio),
      missingPrice: p.missingPrice,
      missingFx: p.missingFx,
      staleQuote: input.staleAssetIds?.has(p.assetId) ?? false,
      taxonomyTags: privacyRatioOnly
        ? []
        : (input.taxonomyTagsByAssetId?.[p.assetId] ?? []).slice().sort()
    }

    if (includeAmounts) {
      baseItem.name = p.asset.name
      baseItem.marketValueBaseMinor = p.marketValueBaseMinor
      baseItem.costBasisBaseMinor = p.costBasisBaseMinor
      baseItem.unrealizedPnlBaseMinor = p.unrealizedPnlBaseMinor
      baseItem.quantityScaled = p.quantityScaled
      baseItem.marketPriceScaled = p.marketPriceScaled
      baseItem.avgCostUnitPriceScaled = p.avgCostUnitPriceScaled
      const accName = input.accountNameById?.[p.accountId]
      if (accName) {
        baseItem.accountLabel = accName
      }
    }

    return baseItem
  })

  // Build deterministic sorted watchlist; strictly scope ONLY in single_symbol / watchlist_batch modes
  // (portfolio mode & MCP multi-focus calls preserve full watchlist context).
  const focusSet =
    single !== undefined
      ? new Set([single])
      : input.targetMode === 'watchlist_batch'
        ? new Set(focusSymbols)
        : null
  const watchlist: AnalysisContextWatchlistItem[] = input.watchlist
    .filter((w) => !focusSet || focusSet.has(w.symbol.trim().toUpperCase()))
    .slice()
    .sort((a, b) => a.symbol.localeCompare(b.symbol))
    .map((w) => {
      let distanceToTargetPct: number | null = null
      if (
        w.latestPriceScaled != null &&
        w.latestPriceScaled > 0 &&
        w.targetBuyPriceScaled != null &&
        w.targetBuyPriceScaled > 0
      ) {
        const bps = toSafeNumber(
          mulDivHalfEven(
            BigInt(Math.trunc(w.latestPriceScaled)) - BigInt(Math.trunc(w.targetBuyPriceScaled)),
            BPS_SCALE_BIGINT,
            BigInt(Math.trunc(w.targetBuyPriceScaled))
          ),
          'agentContext.watchlistDistanceBps'
        )
        distanceToTargetPct = Number((bps / 100).toFixed(2))
      }

      const item: AnalysisContextWatchlistItem = {
        symbol: w.symbol,
        market: w.market,
        assetClass: w.assetClass,
        currency: w.currency,
        triggerStatus: w.triggerStatus,
        strategyTag: privacyRatioOnly
          ? sanitizeStrategyTagForRatioMode(w.strategyTag)
          : w.strategyTag,
        distanceToTargetPct
      }

      if (includeAmounts) {
        item.name = w.name
        item.thesisNote = w.thesisNote
        item.latestPriceScaled = w.latestPriceScaled
        item.targetBuyPriceScaled = w.targetBuyPriceScaled
        item.high52wPriceScaled = w.high52wPriceScaled
      }

      return item
    })

  // Cashflow & obligations summary — NEVER sum mixed native-currency shortfalls!
  const shortfallItems = input.cashMetrics.accountShortfalls.filter((s) => s.shortfallMinor > 0)
  const shortfallBaseMap = new Map<string, number | null>()
  for (const sb of input.accountShortfallsBase ?? []) {
    shortfallBaseMap.set(`${sb.accountId}:${sb.currency}`, sb.shortfallBaseMinor)
  }

  let shortfallCoverageComplete = true
  let totalShortfallBig = 0n
  for (const s of shortfallItems) {
    const mapKey = `${s.accountId}:${s.currency}`
    let convertedBase: number | null = null
    if (shortfallBaseMap.has(mapKey)) {
      convertedBase = shortfallBaseMap.get(mapKey) ?? null
    } else if (s.shortfallBaseMinor !== undefined) {
      convertedBase = s.shortfallBaseMinor
    } else if (s.currency === input.baseCurrency) {
      convertedBase = s.shortfallMinor
    } else {
      convertedBase = null
    }

    if (convertedBase === null || !Number.isFinite(convertedBase)) {
      shortfallCoverageComplete = false
    } else {
      totalShortfallBig += BigInt(Math.max(0, Math.trunc(convertedBase)))
    }
  }

  const portfolioOverview: AnalysisContextPack['portfolioOverview'] = {
    holdingCount: holdings.length,
    cashWeightBps,
    liabilityToAssetBps,
    cumulativeTwrPct: roundPct(input.summary.twr.cumulativeTwr),
    maxDrawdownPct: roundPct(input.summary.twr.maxDrawdown),
    xirrPct: roundPct(input.summary.xirr.rate),
    valuationCoveragePct: input.valuationCoveragePct
  }

  const obligationFxComplete =
    input.obligationFxComplete !== undefined
      ? input.obligationFxComplete
      : (input.cashMetrics.missingFxCurrencies?.length ?? 0) === 0

  if (includeAmounts) {
    portfolioOverview.totalAssetsBaseMinor = input.summary.totalAssetsBaseMinor
    portfolioOverview.totalLiabilitiesBaseMinor = input.summary.totalLiabilitiesBaseMinor
    portfolioOverview.netWorthBaseMinor = input.summary.netWorthBaseMinor
    portfolioOverview.cashAvailableBaseMinor = input.summary.cashAvailableBaseMinor
    portfolioOverview.mandatoryReservedBaseMinor = obligationFxComplete
      ? input.cashMetrics.totalMandatoryReservedBaseMinor
      : null
    portfolioOverview.personalRealInvestableBaseMinor = obligationFxComplete
      ? personalRealInvestable
      : null
  }

  const cashflowAndObligations: AnalysisContextPack['cashflowAndObligations'] = {
    reserveWindowDays: input.reserveWindowDays,
    shortfallCount: shortfallItems.length,
    overdueCount: Math.max(0, Math.trunc(input.overdueObligationCount ?? 0)),
    upcomingCount: Math.max(0, Math.trunc(input.upcomingObligationCount ?? 0)),
    hasShortfall: shortfallItems.length > 0,
    shortfallCoverageComplete,
    obligationFxComplete
  }

  if (includeAmounts) {
    cashflowAndObligations.mandatoryReservedBaseMinor = obligationFxComplete
      ? input.cashMetrics.totalMandatoryReservedBaseMinor
      : null
    cashflowAndObligations.totalShortfallBaseMinor = shortfallCoverageComplete
      ? toSafeNumber(totalShortfallBig, 'agentContext.totalShortfall')
      : null
    cashflowAndObligations.personalRealInvestableBaseMinor = obligationFxComplete
      ? personalRealInvestable
      : null
  }

  const effectiveRiskExposure = privacyRatioOnly
    ? sanitizeRiskExposureForRatioMode(input.riskExposure, locale)
    : input.riskExposure

  const maxHeadlines = Math.max(0, Math.min(50, Math.trunc(input.maxIntelHeadlines ?? 20)))
  // When scoped to watchlist_batch or single_symbol, trim matchedSymbols to in-scope symbols so
  // intel items never leak out-of-batch watchlist tickers via matchedSymbols.
  const allowedMatchedSymbols =
    focusSet !== null
      ? single !== undefined
        ? new Set([single])
        : new Set([...holdings.map((h) => h.symbol.trim().toUpperCase()), ...focusSet])
      : null
  const recentIntelHeadlines = input.recentIntel
    .slice()
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, maxHeadlines)
    .map((item) => ({
      title: item.title,
      feedName: item.feedName,
      region: item.region,
      publishedAt: item.publishedAt,
      matchedSymbols: item.matchedSymbols
        .filter((s) => !allowedMatchedSymbols || allowedMatchedSymbols.has(s.trim().toUpperCase()))
        .slice()
        .sort()
    }))

  const technicalSnapshots: AgentTechnicalIndicatorContext[] | undefined =
    input.technicalSnapshots !== undefined
      ? input.technicalSnapshots
          .filter((t) => !allowedMatchedSymbols || allowedMatchedSymbols.has(t.symbol.trim().toUpperCase()))
          .map((t) => ({
            symbol: t.symbol,
            market: t.market,
            asOfDate: t.asOfDate,
            maAlignment: t.maAlignment,
            biasMa5Pct: t.biasMa5Pct,
            biasMa20Pct: t.biasMa20Pct,
            overextendedAboveMa5: t.overextendedAboveMa5,
            rsi14: t.rsi14,
            rsiZone: t.rsiZone,
            macdCross: t.macdCross,
            volumeRatio5d: t.volumeRatio5d,
            drawdownFrom180dHighPct: t.drawdownFrom180dHighPct,
            buyZoneSignal: t.buyZoneSignal
          }))
      : undefined

  const researchMemory: AgentResearchMemoryContext[] | undefined =
    input.researchMemory !== undefined
      ? input.researchMemory
          .filter((m) => !allowedMatchedSymbols || allowedMatchedSymbols.has(m.symbol.trim().toUpperCase()))
          .map((m) => {
            const base: AgentResearchMemoryContext = {
              symbol: m.symbol,
              market: m.market,
              strategyLens: m.strategyLens,
              asOfDate: m.asOfDate,
              action: m.action,
              adjustedScore: m.adjustedScore,
              outcome30dVerdict: m.outcome30dVerdict,
              outcome30dReturnBps: m.outcome30dReturnBps
            }
            if (!privacyRatioOnly) {
              if (m.thesisSummary !== undefined) base.thesisSummary = m.thesisSummary
              if (m.invalidationCondition !== undefined) {
                base.invalidationCondition = m.invalidationCondition
              }
            }
            return base
          })
      : undefined

  const marketRegimeSnapshot: MarketRegimeSnapshot | null | undefined =
    input.marketRegimeSnapshot === undefined
      ? undefined
      : input.marketRegimeSnapshot === null
        ? null
        : {
            asOfDate: input.marketRegimeSnapshot.asOfDate,
            regime: input.marketRegimeSnapshot.regime,
            advancingCount: input.marketRegimeSnapshot.advancingCount,
            decliningCount: input.marketRegimeSnapshot.decliningCount,
            totalIndices: input.marketRegimeSnapshot.totalIndices,
            breadthPct: input.marketRegimeSnapshot.breadthPct,
            indices: input.marketRegimeSnapshot.indices.map((idx) => ({
              code: idx.code,
              name: idx.name,
              symbol: idx.symbol,
              market: idx.market,
              currency: idx.currency,
              asOfDate: idx.asOfDate,
              latestClose: privacyRatioOnly ? null : idx.latestClose,
              return5dPct: idx.return5dPct,
              return20dPct: idx.return20dPct,
              rsi14: idx.rsi14,
              aboveMa20: idx.aboveMa20,
              aboveMa60: idx.aboveMa60,
              trend: idx.trend
            }))
          }

  const pack: AnalysisContextPack = {
    packVersion: 1,
    targetMode: single ? 'single_symbol' : input.targetMode,
    generatedAt: input.generatedAt,
    asOfDate: input.asOfDate,
    scope: input.scope,
    groupScopeKey: input.groupScopeKey,
    baseCurrency: input.baseCurrency,
    privacyMode,
    includeAmounts,
    strategyLens: lens,
    focusSymbols,
    dataHealthGrade: input.dataHealthGrade,
    portfolioOverview,
    holdings,
    watchlist,
    riskExposure: {
      overallStatus: effectiveRiskExposure.overallStatus,
      flags: effectiveRiskExposure.flags.map((f) => ({
        id: f.id,
        title: f.title,
        status: f.status,
        metricText: f.metricText,
        detail: f.detail
      })),
      marketExposureBps: effectiveRiskExposure.marketExposure.map((m) => ({
        market: m.key,
        weightBps: m.weightBps
      })),
      currencyExposureBps: effectiveRiskExposure.currencyExposure.map((c) => ({
        currency: c.key,
        weightBps: c.weightBps
      }))
    },
    cashflowAndObligations,
    recentIntelHeadlines,
    ...(technicalSnapshots !== undefined ? { technicalSnapshots } : {}),
    ...(researchMemory !== undefined ? { researchMemory } : {}),
    ...(marketRegimeSnapshot !== undefined ? { marketRegimeSnapshot } : {}),
    redactionAudit: {
      secretsStripped: true,
      amountsStripped: privacyRatioOnly,
      accountNamesStripped: privacyRatioOnly,
      forbiddenKeysFound: []
    }
  }

  const { pack: projected, reverseSymbolMap } = projectContextPackForPrivacyWithMap(pack, locale)
  if (privacyRatioOnly) return { pack: projected, reverseSymbolMap }

  projected.redactionAudit.forbiddenKeysFound = scanObjectForForbiddenKeys(
    {
      portfolioOverview: projected.portfolioOverview,
      holdings: projected.holdings,
      watchlist: projected.watchlist,
      riskExposure: projected.riskExposure,
      cashflowAndObligations: projected.cashflowAndObligations,
      recentIntelHeadlines: projected.recentIntelHeadlines,
      ...(projected.technicalSnapshots !== undefined
        ? { technicalSnapshots: projected.technicalSnapshots }
        : {}),
      ...(projected.researchMemory !== undefined
        ? { researchMemory: projected.researchMemory }
        : {}),
      ...(projected.marketRegimeSnapshot !== undefined
        ? { marketRegimeSnapshot: projected.marketRegimeSnapshot }
        : {})
    },
    false
  )

  return { pack: projected, reverseSymbolMap }
}

export function buildAnalysisContextPack(
  input: BuildAnalysisContextPackInput,
  locale: AppLocale = input.locale ?? getAppLocale()
): AnalysisContextPack {
  return buildAnalysisContextPackWithMap(input, locale).pack
}

// ---------------------------------------------------------------------------
// 4. JSON Schema draft-07 (Compatible with `agy --json-schema` & `codex exec --output-schema`)
// ---------------------------------------------------------------------------

export const RESEARCH_ARTIFACT_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'GildstepResearchArtifact',
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'title',
    'summary',
    'marketRegime',
    'portfolioDiagnosis',
    'actionPlan',
    'riskWarnings',
    'signals',
    'disclaimer'
  ],
  properties: {
    schemaVersion: {
      type: 'integer',
      const: 1
    },
    title: {
      type: 'string',
      minLength: 1,
      maxLength: 120
    },
    summary: {
      type: 'string',
      minLength: 1,
      maxLength: 2000
    },
    marketRegime: {
      type: 'string',
      minLength: 1,
      maxLength: 300
    },
    portfolioDiagnosis: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 400 },
      maxItems: 12
    },
    actionPlan: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 400 },
      maxItems: 12
    },
    riskWarnings: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 400 },
      maxItems: 12
    },
    signals: {
      type: 'array',
      maxItems: 30,
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'symbol',
          'name',
          'market',
          'rawScore',
          'rawAction',
          'confidence',
          'horizonDays',
          'thesis',
          'catalysts',
          'risks',
          'invalidationCondition',
          'entryPriceScaled',
          'targetPriceScaled',
          'stopLossPriceScaled'
        ],
        properties: {
          symbol: { type: 'string', minLength: 1, maxLength: 40 },
          name: { type: 'string', minLength: 1, maxLength: 120 },
          market: {
            anyOf: [{ type: 'string', enum: [...MARKETS] }, { type: 'null' }]
          },
          rawScore: { type: 'integer', minimum: 0, maximum: 100 },
          rawAction: {
            type: 'string',
            enum: ['strong_buy', 'buy', 'accumulate', 'hold', 'watch', 'trim', 'reduce', 'sell']
          },
          confidence: {
            type: 'string',
            enum: ['high', 'medium', 'low']
          },
          horizonDays: { type: 'integer', minimum: 1, maximum: 365 },
          thesis: { type: 'string', minLength: 1, maxLength: 1000 },
          catalysts: {
            type: 'array',
            items: { type: 'string', minLength: 1, maxLength: 240 },
            maxItems: 8
          },
          risks: {
            type: 'array',
            items: { type: 'string', minLength: 1, maxLength: 240 },
            maxItems: 8
          },
          invalidationCondition: {
            anyOf: [{ type: 'string', minLength: 1, maxLength: 300 }, { type: 'null' }]
          },
          entryPriceScaled: {
            anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }]
          },
          targetPriceScaled: {
            anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }]
          },
          stopLossPriceScaled: {
            anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }]
          }
        }
      }
    },
    disclaimer: {
      type: 'string',
      minLength: 1,
      maxLength: 400
    }
  }
} as const

/**
 * Derived JSON schema strictly for Copy Prompt / external manual-paste workflows (`P2-02`):
 * adds a fixed required top-level `promptRef` matching the copied request without altering
 * `RESEARCH_ARTIFACT_JSON_SCHEMA` used by strict `codex exec --output-schema` / `agy --json-schema`.
 */
export function buildCopyPromptJsonSchema(promptRef: string) {
  return {
    ...RESEARCH_ARTIFACT_JSON_SCHEMA,
    required: ['promptRef', ...RESEARCH_ARTIFACT_JSON_SCHEMA.required],
    properties: {
      promptRef: {
        type: 'string',
        const: promptRef
      },
      ...RESEARCH_ARTIFACT_JSON_SCHEMA.properties
    }
  }
}

const INVALIDATION_TRIGGER_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['symbol', 'direction', 'conditionText'],
  properties: {
    symbol: { type: 'string', minLength: 1, maxLength: 40 },
    market: {
      anyOf: [{ type: 'string', enum: [...MARKETS] }, { type: 'null' }]
    },
    direction: { type: 'string', enum: ['below', 'above'] },
    price: {
      anyOf: [{ type: 'number', exclusiveMinimum: 0 }, { type: 'null' }]
    },
    currency: {
      anyOf: [{ type: 'string', enum: [...CURRENCIES] }, { type: 'null' }]
    },
    conditionText: { type: 'string', minLength: 1, maxLength: 300 }
  }
} as const

/**
 * Extended JSON schema used ONLY when `debateMode: true` is enabled on local analysis.
 * Keeps `RESEARCH_ARTIFACT_JSON_SCHEMA` untouched for legacy / Golden Eval runs.
 */
export function buildDebateResearchArtifactJsonSchema() {
  const baseSignal = RESEARCH_ARTIFACT_JSON_SCHEMA.properties.signals.items
  return {
    ...RESEARCH_ARTIFACT_JSON_SCHEMA,
    properties: {
      ...RESEARCH_ARTIFACT_JSON_SCHEMA.properties,
      debate: {
        anyOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['bullCase', 'bearCase', 'riskOfficerVeto', 'synthesisConclusion'],
            properties: {
              bullCase: {
                type: 'array',
                items: { type: 'string', minLength: 1, maxLength: 300 },
                maxItems: 6
              },
              bearCase: {
                type: 'array',
                items: { type: 'string', minLength: 1, maxLength: 300 },
                maxItems: 6
              },
              riskOfficerVeto: {
                anyOf: [{ type: 'string', minLength: 1, maxLength: 300 }, { type: 'null' }]
              },
              synthesisConclusion: {
                anyOf: [{ type: 'string', minLength: 1, maxLength: 500 }, { type: 'null' }]
              }
            }
          },
          { type: 'null' }
        ]
      },
      invalidationTriggers: {
        type: 'array',
        items: INVALIDATION_TRIGGER_JSON_SCHEMA,
        maxItems: 20
      },
      signals: {
        ...RESEARCH_ARTIFACT_JSON_SCHEMA.properties.signals,
        items: {
          ...baseSignal,
          properties: {
            ...baseSignal.properties,
            bullCase: {
              type: 'array',
              items: { type: 'string', minLength: 1, maxLength: 240 },
              maxItems: 5
            },
            bearCase: {
              type: 'array',
              items: { type: 'string', minLength: 1, maxLength: 240 },
              maxItems: 5
            },
            riskOfficerVeto: {
              anyOf: [{ type: 'string', minLength: 1, maxLength: 240 }, { type: 'null' }]
            },
            invalidationTriggers: {
              type: 'array',
              items: INVALIDATION_TRIGGER_JSON_SCHEMA,
              maxItems: 6
            }
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Deterministic Prompt Builder & Prompt Hash (Pure FNV-1a 64-bit, Zero Node Crypto)
// ---------------------------------------------------------------------------

function computeDeterministicHashHex(text: string): string {
  // Two independent 32-bit FNV-1a lanes combined into a 16-char deterministic hex fingerprint
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= ch + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0')
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0')
  return `${part1}${part2}`
}

export interface BuiltLocalAgentPrompt {
  systemPrompt: string
  userPrompt: string
  combinedPrompt: string
  promptHash: string
}

export interface AgentScopedTargetIdentity {
  symbol: string
  market?: Market | null
}

export interface AgentPromptScopeBinding {
  /** Market-aware allowlist of in-scope targets for watchlist_batch / single_symbol (null = unconstrained portfolio mode). */
  allowedTargets: AgentScopedTargetIdentity[] | null
  /** Main-process-only reverse map from ratio-only opaque tokens (e.g. ITEM-1 / FOCUS-1) back to real identity. NEVER sent to Agent! */
  reverseSymbolMap: Record<string, AgentScopedTargetIdentity>
  /** Authoritative prompt metadata captured at build time (binds manual_paste imports to exact scope/date/lens/privacy). */
  promptMetadata?: {
    promptHash: string
    promptRef?: string
    scope: ViewScope
    groupScopeKey: string
    asOfDate: string
    strategyLens: StrategyLensId
    privacyMode: AgentPrivacyMode
    includeAmounts: boolean
  }
}

/**
 * Strict defensive projection applied BEFORE prompt serialization and promptHash computation
 * so ratio-only prompts can NEVER leak monetary values, account names, thesis notes, or custom free-text tags.
 * Also returns a main-process-only reverseSymbolMap so ratio-only responses (e.g. ITEM-1 / FOCUS-1) can be
 * unmasked before signal allowlist verification and persistence without ever exposing raw symbols to the Agent.
 */
export function projectContextPackForPrivacyWithMap(
  source: AnalysisContextPack,
  locale = getAppLocale()
): { pack: AnalysisContextPack; reverseSymbolMap: Record<string, AgentScopedTargetIdentity> } {
  const single = singleAgentSymbol(source.targetMode, source.focusSymbols, locale)
  // Reapply the boundary before serialization as well as when returning the IPC pack.
  // Headlines, risk narratives, notes and custom tags may mention other securities or accounts.
  const pack: AnalysisContextPack = single
    ? {
        ...source,
        targetMode: 'single_symbol',
        focusSymbols: [single],
        holdings: source.holdings
          .filter((h) => h.symbol.trim().toUpperCase() === single)
          .map((h) => ({ ...h, taxonomyTags: [] })),
        watchlist: source.watchlist
          .filter((w) => w.symbol.trim().toUpperCase() === single)
          .map((w) => ({ ...w, thesisNote: undefined, strategyTag: null })),
        riskExposure: {
          overallStatus: source.riskExposure.overallStatus,
          flags: [],
          marketExposureBps: [],
          currencyExposureBps: []
        },
        recentIntelHeadlines: [],
        ...(source.technicalSnapshots !== undefined
          ? {
              technicalSnapshots: source.technicalSnapshots.filter(
                (t) => t.symbol.trim().toUpperCase() === single
              )
            }
          : {}),
        ...(source.researchMemory !== undefined
          ? {
              researchMemory: source.researchMemory.filter(
                (m) => m.symbol.trim().toUpperCase() === single
              )
            }
          : {})
      }
    : source
  const ratioOnly = pack.privacyMode === 'privacy_ratio_only' || !pack.includeAmounts
  if (!single && !ratioOnly) return { pack, reverseSymbolMap: {} }

  const projectedOverview: AnalysisContextPack['portfolioOverview'] = {
    holdingCount: pack.holdings.length,
    cashWeightBps: pack.portfolioOverview.cashWeightBps,
    liabilityToAssetBps: pack.portfolioOverview.liabilityToAssetBps,
    cumulativeTwrPct: pack.portfolioOverview.cumulativeTwrPct,
    maxDrawdownPct: pack.portfolioOverview.maxDrawdownPct,
    xirrPct: pack.portfolioOverview.xirrPct,
    valuationCoveragePct: pack.portfolioOverview.valuationCoveragePct
  }

  const projectedCashflow: AnalysisContextPack['cashflowAndObligations'] = {
    reserveWindowDays: pack.cashflowAndObligations.reserveWindowDays,
    shortfallCount: pack.cashflowAndObligations.shortfallCount,
    overdueCount: pack.cashflowAndObligations.overdueCount,
    upcomingCount: pack.cashflowAndObligations.upcomingCount,
    hasShortfall: pack.cashflowAndObligations.hasShortfall,
    shortfallCoverageComplete: pack.cashflowAndObligations.shortfallCoverageComplete,
    obligationFxComplete: pack.cashflowAndObligations.obligationFxComplete
  }
  // Single-symbol full mode keeps amounts only on the selected instrument.
  if (!ratioOnly) {
    return {
      pack: { ...pack, portfolioOverview: projectedOverview, cashflowAndObligations: projectedCashflow },
      reverseSymbolMap: {}
    }
  }

  // Stable symbol -> sanitized token mapping shared across holdings, watchlist, focusSymbols, and news matchedSymbols.
  // Pre-reserve ALL literal safe tickers across holdings & watchlist so allocated opaque tokens (ASSET-n / ITEM-n / FOCUS-n)
  // can NEVER collide with a real ticker literally named e.g. `ITEM-1` (R3-B).
  const reservedLiteralTokens = new Set<string>()
  const isLiteralSafeTicker = (rawSym: string): boolean => {
    const trimmed = rawSym.trim().toUpperCase()
    if (!trimmed) return false
    return (
      sanitizeTickerForRatioMode(trimmed, 'ASSET', 0) === trimmed &&
      sanitizeTickerForRatioMode(trimmed, 'ITEM', 0) === trimmed
    )
  }
  for (const h of pack.holdings) {
    if (isLiteralSafeTicker(h.symbol)) reservedLiteralTokens.add(h.symbol.trim().toUpperCase())
  }
  for (const w of pack.watchlist) {
    if (isLiteralSafeTicker(w.symbol)) reservedLiteralTokens.add(w.symbol.trim().toUpperCase())
  }
  const allocatedOpaqueTokens = new Set<string>()
  const allocateUniqueOpaque = (prefix: 'ASSET' | 'ITEM' | 'FOCUS', preferredStart: number): string => {
    let n = Math.max(1, preferredStart)
    while (
      reservedLiteralTokens.has(`${prefix}-${n}`) ||
      allocatedOpaqueTokens.has(`${prefix}-${n}`)
    ) {
      n += 1
    }
    const token = `${prefix}-${n}`
    allocatedOpaqueTokens.add(token)
    return token
  }

  const symbolProjectionMap = new Map<string, string>()
  const reverseSymbolMap: Record<string, AgentScopedTargetIdentity> = {}

  const projectedHoldings: AnalysisContextHoldingItem[] = pack.holdings.map((h, idx) => {
    const rawKey = h.symbol.trim().toUpperCase()
    let projectedSym = symbolProjectionMap.get(rawKey)
    if (!projectedSym) {
      projectedSym = isLiteralSafeTicker(h.symbol)
        ? rawKey
        : allocateUniqueOpaque('ASSET', idx + 1)
    }
    if (rawKey) {
      symbolProjectionMap.set(rawKey, projectedSym)
      if (projectedSym.toUpperCase() !== rawKey) {
        const existingRev = reverseSymbolMap[projectedSym.toUpperCase()]
        if (!existingRev) {
          reverseSymbolMap[projectedSym.toUpperCase()] = { symbol: rawKey, market: h.market }
        } else if (existingRev.market && existingRev.market !== h.market) {
          reverseSymbolMap[projectedSym.toUpperCase()] = { symbol: rawKey, market: null }
        }
      }
    }
    return {
      symbol: projectedSym,
      market: h.market,
      assetClass: h.assetClass,
      currency: h.currency,
      weightBps: h.weightBps,
      returnPct: h.returnPct,
      missingPrice: h.missingPrice,
      missingFx: h.missingFx,
      staleQuote: h.staleQuote,
      taxonomyTags: []
    }
  })

  const projectedWatchlist: AnalysisContextWatchlistItem[] = pack.watchlist.map((w, idx) => {
    const rawKey = w.symbol.trim().toUpperCase()
    let projectedSym = symbolProjectionMap.get(rawKey)
    if (!projectedSym) {
      projectedSym = isLiteralSafeTicker(w.symbol)
        ? rawKey
        : allocateUniqueOpaque('ITEM', idx + 1)
    }
    if (rawKey) {
      symbolProjectionMap.set(rawKey, projectedSym)
      if (projectedSym.toUpperCase() !== rawKey) {
        const existingRev = reverseSymbolMap[projectedSym.toUpperCase()]
        if (!existingRev) {
          reverseSymbolMap[projectedSym.toUpperCase()] = { symbol: rawKey, market: w.market }
        } else if (existingRev.market && existingRev.market !== w.market) {
          reverseSymbolMap[projectedSym.toUpperCase()] = { symbol: rawKey, market: null }
        }
      }
    }
    return {
      symbol: projectedSym,
      market: w.market,
      assetClass: w.assetClass,
      currency: w.currency,
      triggerStatus: w.triggerStatus,
      strategyTag: sanitizeStrategyTagForRatioMode(w.strategyTag),
      distanceToTargetPct: w.distanceToTargetPct
    }
  })

  let focusOpaqueCounter = 0
  const projectExternalSymbol = (rawSym: string): string => {
    const key = rawSym.trim().toUpperCase()
    if (!key) {
      focusOpaqueCounter += 1
      return allocateUniqueOpaque('FOCUS', focusOpaqueCounter)
    }
    const existing = symbolProjectionMap.get(key)
    if (existing) return existing
    // Unresolved symbol outside trusted holdings/watchlist: map to collision-free opaque token (never echo raw input)
    focusOpaqueCounter += 1
    const opaque = allocateUniqueOpaque('FOCUS', focusOpaqueCounter)
    symbolProjectionMap.set(key, opaque)
    reverseSymbolMap[opaque.toUpperCase()] = { symbol: key, market: null }
    return opaque
  }

  const projectedFocusSymbols = Array.from(
    new Set((pack.focusSymbols ?? []).map((sym) => projectExternalSymbol(sym)))
  )

  const projectedIntelHeadlines = (pack.recentIntelHeadlines ?? []).map((item) => ({
    title: item.title,
    feedName: item.region === 'cn' ? 'CN_FEED' : item.region === 'global' ? 'GLOBAL_FEED' : 'NEWS_FEED',
    region: item.region,
    publishedAt: item.publishedAt,
    matchedSymbols: Array.from(
      new Set((item.matchedSymbols ?? []).map((sym) => projectExternalSymbol(sym)))
    ).sort()
  }))

  const projectedRiskFlags = pack.riskExposure.flags.map((f) => {
    const pctMatch = /(\d+(?:\.\d+)?%)/.exec(f.metricText)
    const safeMetricText =
      f.id === 'single_concentration'
        ? f.status === 'unavailable'
          ? tShared(locale, 'agent:incomplete')
          : `TOP-1 ${pctMatch ? pctMatch[1] : '0.00%'}`
        : f.metricText
    const safeDetail =
      f.id === 'single_concentration'
        ? f.status === 'unavailable'
          ? tShared(locale, 'agent:missingCoverage')
          : tShared(locale, 'agent:largest', { pct: pctMatch?.[1] ?? '0.00%', status: f.status })
        : f.id === 'stop_loss_or_target' || f.id === 'defensive_ai_signal' || f.id === 'price_fx_quality'
          ? tShared(locale, 'agent:riskStatus', { id: f.id, status: f.status })
          : f.detail
    return {
      ...f,
      metricText: safeMetricText,
      detail: safeDetail
    }
  })

  const projectedRiskExposure = {
    ...pack.riskExposure,
    flags: projectedRiskFlags
  }

  const projectedTechnicalSnapshots: AgentTechnicalIndicatorContext[] | undefined =
    pack.technicalSnapshots !== undefined
      ? pack.technicalSnapshots.map((t) => ({
          symbol: projectExternalSymbol(t.symbol),
          market: t.market,
          asOfDate: t.asOfDate,
          maAlignment: t.maAlignment,
          biasMa5Pct: t.biasMa5Pct,
          biasMa20Pct: t.biasMa20Pct,
          overextendedAboveMa5: t.overextendedAboveMa5,
          rsi14: t.rsi14,
          rsiZone: t.rsiZone,
          macdCross: t.macdCross,
          volumeRatio5d: t.volumeRatio5d,
          drawdownFrom180dHighPct: t.drawdownFrom180dHighPct,
          buyZoneSignal: t.buyZoneSignal
        }))
      : undefined

  const projectedResearchMemory: AgentResearchMemoryContext[] | undefined =
    pack.researchMemory !== undefined
      ? pack.researchMemory.map((m) => ({
          symbol: projectExternalSymbol(m.symbol),
          market: m.market,
          strategyLens: m.strategyLens,
          asOfDate: m.asOfDate,
          action: m.action,
          adjustedScore: m.adjustedScore,
          outcome30dVerdict: m.outcome30dVerdict,
          outcome30dReturnBps: m.outcome30dReturnBps
        }))
      : undefined

  const projectedMarketRegimeSnapshot: MarketRegimeSnapshot | null | undefined =
    pack.marketRegimeSnapshot === undefined
      ? undefined
      : pack.marketRegimeSnapshot === null
        ? null
        : {
            asOfDate: pack.marketRegimeSnapshot.asOfDate,
            regime: pack.marketRegimeSnapshot.regime,
            advancingCount: pack.marketRegimeSnapshot.advancingCount,
            decliningCount: pack.marketRegimeSnapshot.decliningCount,
            totalIndices: pack.marketRegimeSnapshot.totalIndices,
            breadthPct: pack.marketRegimeSnapshot.breadthPct,
            indices: pack.marketRegimeSnapshot.indices.map((idx) => ({
              code: idx.code,
              name: idx.name,
              symbol: idx.symbol,
              market: idx.market,
              currency: idx.currency,
              asOfDate: idx.asOfDate,
              latestClose: null,
              return5dPct: idx.return5dPct,
              return20dPct: idx.return20dPct,
              rsi14: idx.rsi14,
              aboveMa20: idx.aboveMa20,
              aboveMa60: idx.aboveMa60,
              trend: idx.trend
            }))
          }

  const forbiddenKeysFound = scanObjectForForbiddenKeys(
    {
      focusSymbols: projectedFocusSymbols,
      portfolioOverview: projectedOverview,
      holdings: projectedHoldings,
      watchlist: projectedWatchlist,
      riskExposure: projectedRiskExposure,
      cashflowAndObligations: projectedCashflow,
      recentIntelHeadlines: projectedIntelHeadlines,
      ...(projectedTechnicalSnapshots !== undefined
        ? { technicalSnapshots: projectedTechnicalSnapshots }
        : {}),
      ...(projectedResearchMemory !== undefined
        ? { researchMemory: projectedResearchMemory }
        : {}),
      ...(projectedMarketRegimeSnapshot
        ? {
            marketRegimeSnapshot: {
              ...projectedMarketRegimeSnapshot,
              indices: projectedMarketRegimeSnapshot.indices.map(
                ({ name: _publicIndexName, ...rest }) => rest
              )
            }
          }
        : {})
    },
    true
  )

  return {
    pack: {
      ...pack,
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      focusSymbols: projectedFocusSymbols,
      portfolioOverview: projectedOverview,
      holdings: projectedHoldings,
      watchlist: projectedWatchlist,
      riskExposure: projectedRiskExposure,
      cashflowAndObligations: projectedCashflow,
      recentIntelHeadlines: projectedIntelHeadlines,
      ...(projectedTechnicalSnapshots !== undefined
        ? { technicalSnapshots: projectedTechnicalSnapshots }
        : {}),
      ...(projectedResearchMemory !== undefined
        ? { researchMemory: projectedResearchMemory }
        : {}),
      ...(projectedMarketRegimeSnapshot !== undefined
        ? { marketRegimeSnapshot: projectedMarketRegimeSnapshot }
        : {}),
      redactionAudit: {
        secretsStripped: true,
        amountsStripped: true,
        accountNamesStripped: true,
        forbiddenKeysFound
      }
    },
    reverseSymbolMap
  }
}

export function projectContextPackForPrivacy(
  source: AnalysisContextPack,
  locale = getAppLocale()
): AnalysisContextPack {
  return projectContextPackForPrivacyWithMap(source, locale).pack
}

export function buildLocalAgentPrompt(
  pack: AnalysisContextPack,
  target: AgentProviderId | 'generic' = 'generic',
  locale: AppLocale = getAppLocale(),
  promptRef?: string
): BuiltLocalAgentPrompt {
  const projected = projectContextPackForPrivacy(pack, locale)
  const lens = getStrategyLenses(locale)[projected.strategyLens.id]
  const safePack = { ...projected, strategyLens: lens }
  const text = (key: string, params?: Record<string, unknown>) => tShared(locale, 'agent:' + key, params)
  const systemPrompt = [
    text('identity'),
    text('scope'),
    text('lens', {
      displayName: locale === 'en' ? lens.name : `${lens.name}（${lens.englishName}）`,
      summary: lens.summary
    }),
    text('focus', { points: lens.focusPoints.join(locale === 'en' ? ' ' : '；') }),
    text('guardrail', { guardrail: lens.guardrailPrompt }),
    text('actions'),
    text(safePack.privacyMode === 'privacy_ratio_only' ? 'private' : safePack.targetMode === 'single_symbol' ? 'singleFull' : 'full'),
    text(target === 'manual_paste' ? 'manual' : 'strict')
  ].join('\n')

  const contextJson = JSON.stringify(safePack, null, 2)
  const trimmedRef = promptRef?.trim() || undefined
  const activeSchema = trimmedRef ? buildCopyPromptJsonSchema(trimmedRef) : RESEARCH_ARTIFACT_JSON_SCHEMA
  const schemaJson =
    target === 'manual_paste' || target === 'custom_cli' || target === 'ollama'
      ? `\n\n### ${text('schema')}\n\`\`\`json\n${JSON.stringify(activeSchema, null, 2)}\n\`\`\``
      : ''
  const promptRefInstruction = trimmedRef
    ? locale === 'en'
      ? `\n\n[Prompt Binding] Include "promptRef": "${trimmedRef}" as a top-level field in your JSON response so Gildstep binds this result to the exact prompt you copied.`
      : `\n\n[Prompt 绑定标识] 请在返回的 JSON 根对象中包含字段 "promptRef": "${trimmedRef}"，用于将分析结果准确关联回本次复制的上下文。`
    : ''

  const userPrompt = [
    text('task', { date: safePack.asOfDate, scope: safePack.scope, group: safePack.groupScopeKey, currency: safePack.baseCurrency }),
    safePack.focusSymbols.length > 0 ? text('symbols', { symbols: safePack.focusSymbols.join(', ') }) : null,
    '',
    `### ${text('context')}`,
    '```json',
    contextJson,
    '```',
    schemaJson,
    promptRefInstruction
  ]
    .filter((line) => line !== null && line !== '')
    .join('\n')

  const combinedPrompt = `${systemPrompt}\n\n---\n\n${userPrompt}`
  const promptHash = computeDeterministicHashHex(combinedPrompt)

  return {
    systemPrompt,
    userPrompt,
    combinedPrompt,
    promptHash
  }
}

// ---------------------------------------------------------------------------
// 6. Strict Research Artifact JSON Parser & Guardrail Normalizer
// ---------------------------------------------------------------------------

const invalidationTriggerInputSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: z.enum(MARKETS).nullable().optional(),
  direction: z.enum(['below', 'above']),
  price: z.number().finite().positive().nullable().optional(),
  currency: z.enum(CURRENCIES).nullable().optional(),
  conditionText: z.string().trim().min(1).max(300)
})

const debateRoundInputSchema = z.object({
  bullCase: z.array(z.string().trim().min(1).max(300)).max(6).optional().default([]),
  bearCase: z.array(z.string().trim().min(1).max(300)).max(6).optional().default([]),
  riskOfficerVeto: z.string().trim().max(300).nullable().optional().default(null),
  synthesisConclusion: z.string().trim().max(500).nullable().optional().default(null)
})

const rawSignalInputSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  market: z.enum(MARKETS).nullable().optional(),
  rawScore: z.number().finite().min(0).max(100),
  rawAction: z.string().trim().min(1).max(40),
  confidence: z.enum(['high', 'medium', 'low']).optional().default('medium'),
  horizonDays: z.number().int().min(1).max(365).optional().default(30),
  thesis: z.string().trim().min(1).max(1000),
  catalysts: z.array(z.string().trim().min(1).max(240)).max(8).optional().default([]),
  risks: z.array(z.string().trim().min(1).max(240)).max(8).optional().default([]),
  invalidationCondition: z.string().trim().max(300).nullable().optional().default(null),
  entryPriceScaled: z.number().int().min(1).nullable().optional().default(null),
  targetPriceScaled: z.number().int().min(1).nullable().optional().default(null),
  stopLossPriceScaled: z.number().int().min(1).nullable().optional().default(null),
  bullCase: z.array(z.string().trim().min(1).max(240)).max(5).optional(),
  bearCase: z.array(z.string().trim().min(1).max(240)).max(5).optional(),
  riskOfficerVeto: z.string().trim().max(240).nullable().optional(),
  invalidationTriggers: z.array(invalidationTriggerInputSchema).max(6).optional()
})

const researchArtifactSchema = (locale: AppLocale) => z.object({
  schemaVersion: z.literal(1).optional().default(1),
  promptRef: z.string().trim().min(6).max(128).nullable().optional(),
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(2000),
  marketRegime: z.string().trim().min(1).max(300).optional().default(tShared(locale, 'agent:unspecified')),
  portfolioDiagnosis: z.array(z.string().trim().min(1).max(400)).max(12).optional().default([]),
  actionPlan: z.array(z.string().trim().min(1).max(400)).max(12).optional().default([]),
  riskWarnings: z.array(z.string().trim().min(1).max(400)).max(12).optional().default([]),
  signals: z.array(rawSignalInputSchema).max(30).optional().default([]),
  disclaimer: z.string().trim().max(400).optional(),
  debate: debateRoundInputSchema.nullable().optional(),
  invalidationTriggers: z.array(invalidationTriggerInputSchema).max(20).optional()
})

export const rawResearchArtifactSchema = researchArtifactSchema('zh-CN')
const englishResearchArtifactSchema = researchArtifactSchema('en')

function extractJsonCandidate(rawText: string): string | null {
  const trimmed = rawText.trim()
  if (!trimmed) return null

  // 1. Direct JSON object
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed
  }

  // 2. Markdown fenced code block (```json ... ``` or ``` ... ```)
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  if (fenceMatch && fenceMatch[1]) {
    const inner = fenceMatch[1].trim()
    if (inner.startsWith('{') && inner.endsWith('}')) {
      return inner
    }
  }

  // 3. Fallback: outermost balanced `{ ... }` span
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1)
  }

  return null
}

export type ParseResearchArtifactResult =
  | { ok: true; payload: ResearchArtifactPayload; warnings: string[] }
  | { ok: false; error: string; details?: string[] }

/**
 * Strictly parses raw text (plain JSON or Markdown-fenced JSON pasted manually),
 * validates against Zod schema, and applies deterministic score-vs-action risk guardrails
 * preserving `rawScore`, `adjustedScore`, `rawAction`, `finalAction`, and `guardrailReason`.
 */
export function parseAndValidateResearchArtifact(rawText: string, locale = getAppLocale()): ParseResearchArtifactResult {
  const candidate = extractJsonCandidate(rawText)
  if (!candidate) {
    return {
      ok: false,
      error: tShared(locale, 'agent:noJson')
    }
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(candidate)
  } catch (err) {
    return {
      ok: false,
      error: tShared(locale, 'agent:invalidJson'),
      details: [err instanceof Error ? err.message : String(err)]
    }
  }

  const schema = locale === 'en' ? englishResearchArtifactSchema : rawResearchArtifactSchema
  const zodResult = schema.safeParse(parsedJson)
  if (!zodResult.success) {
    return {
      ok: false,
      error: tShared(locale, 'agent:invalidFields'),
      details: zodResult.error.issues.map(
        (issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`
      )
    }
  }

  const raw = zodResult.data
  const warnings: string[] = []

  const normalizedSignals: ResearchSignalDraft[] = raw.signals.map((sig) => {
    const guardrail = applySignalGuardrail({
      rawScore: sig.rawScore,
      rawAction: sig.rawAction
    }, locale)
    if (guardrail.guardrailApplied && guardrail.guardrailReason) {
      warnings.push(`[${sig.symbol}] ${guardrail.guardrailReason}`)
    }
    return {
      symbol: sig.symbol.toUpperCase(),
      name: sig.name,
      market: sig.market ?? null,
      rawScore: guardrail.rawScore,
      adjustedScore: guardrail.adjustedScore,
      rawAction: guardrail.rawAction,
      finalAction: guardrail.finalAction,
      guardrailApplied: guardrail.guardrailApplied,
      guardrailReason: guardrail.guardrailReason,
      confidence: sig.confidence,
      horizonDays: sig.horizonDays,
      thesis: sig.thesis,
      catalysts: sig.catalysts,
      risks: sig.risks,
      invalidationCondition: sig.invalidationCondition ?? null,
      entryPriceScaled: sig.entryPriceScaled ?? null,
      targetPriceScaled: sig.targetPriceScaled ?? null,
      stopLossPriceScaled: sig.stopLossPriceScaled ?? null,
      ...(sig.bullCase && sig.bullCase.length > 0 ? { bullCase: sig.bullCase } : {}),
      ...(sig.bearCase && sig.bearCase.length > 0 ? { bearCase: sig.bearCase } : {}),
      ...(sig.riskOfficerVeto !== undefined ? { riskOfficerVeto: sig.riskOfficerVeto || null } : {}),
      ...(sig.invalidationTriggers && sig.invalidationTriggers.length > 0
        ? {
            invalidationTriggers: sig.invalidationTriggers.map(
              (tr): ResearchInvalidationTrigger => ({
                symbol: tr.symbol.toUpperCase(),
                market: tr.market ?? sig.market ?? null,
                direction: tr.direction,
                price: tr.price ?? null,
                currency: tr.currency ?? null,
                conditionText: tr.conditionText
              })
            )
          }
        : {})
    }
  })

  const disclaimer =
    raw.disclaimer && raw.disclaimer.trim().length > 0 ? raw.disclaimer.trim() : tShared(locale, 'backend:intelDisclaimer')

  const promptRef =
    raw.promptRef && raw.promptRef.trim().length > 0 ? raw.promptRef.trim() : undefined

  const normalizedDebate: ResearchDebateRound | undefined = raw.debate
    ? {
        bullCase: raw.debate.bullCase,
        bearCase: raw.debate.bearCase,
        riskOfficerVeto: raw.debate.riskOfficerVeto || null,
        synthesisConclusion: raw.debate.synthesisConclusion || null
      }
    : undefined

  const normalizedTriggers: ResearchInvalidationTrigger[] | undefined =
    raw.invalidationTriggers && raw.invalidationTriggers.length > 0
      ? raw.invalidationTriggers.map((tr) => ({
          symbol: tr.symbol.toUpperCase(),
          market: tr.market ?? null,
          direction: tr.direction,
          price: tr.price ?? null,
          currency: tr.currency ?? null,
          conditionText: tr.conditionText
        }))
      : undefined

  return {
    ok: true,
    payload: {
      schemaVersion: 1,
      ...(promptRef ? { promptRef } : {}),
      title: raw.title,
      summary: raw.summary,
      marketRegime: raw.marketRegime,
      portfolioDiagnosis: raw.portfolioDiagnosis,
      actionPlan: raw.actionPlan,
      riskWarnings: raw.riskWarnings,
      signals: normalizedSignals,
      disclaimer,
      ...(normalizedDebate ? { debateMode: true, debate: normalizedDebate } : {}),
      ...(normalizedTriggers ? { invalidationTriggers: normalizedTriggers } : {})
    },
    warnings
  }
}
