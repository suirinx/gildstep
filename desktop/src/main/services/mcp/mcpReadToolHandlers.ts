import { getAppLocale } from '../../../shared/i18n/core'
import {
  ASSET_CLASSES,
  BROKER_LIVE_ORDER_SIDES,
  BROKER_LIVE_ORDER_TIFS,
  BROKER_LIVE_ORDER_TYPES,
  BROKER_LIVE_PROVIDER_IDS,
  BROKER_TRADE_ACTIONS,
  CURRENCIES,
  type AnnualAttributionPeriod,
  type AssetClass,
  type BrokerLiveOrderSide,
  type BrokerLiveOrderTif,
  type BrokerLiveOrderType,
  type BrokerLiveProviderChannelStatus,
  type BrokerLiveProviderId,
  type BrokerOrderIntentInput,
  type BrokerTradeAction,
  type CurrencyCode,
  type FundamentalsSnapshotRecord,
  type MacroRiskIndicatorsSnapshot,
  type Market,
  type MarketNewsflashItem,
  type MarketNewsflashScope,
  type MarketRegimeSnapshot,
  type McpAccessMode,
  type ResearchMemoryRecord,
  type SymbolCatalystResponse,
  type ViewScope
} from '../../../shared/types/domain'
import { resolveFxRateMicros } from '../../../shared/engine/accounting'
import { buildCrossAssetContextPure } from '../../../shared/engine/crossAssetContext'
import { parseNaturalLanguageActions } from '../../../shared/engine/nlActionParser'
import {
  SIGNAL_STATS_MIN_SAMPLE,
  computeDecisionSignalStats
} from '../../../shared/engine/decisionSignals'
import { currencyMinorFactor } from '../../../shared/engine/money'
import { inferCurrencyForMarket } from '../../../shared/engine/preTradeSimulator'
import {
  sanitizeRiskExposureForRatioMode,
  sanitizeTickerForRatioMode
} from '../../../shared/engine/riskExposure'
import {
  MCP_ALLOWED_EMOTION_TAGS,
  MCP_ALLOWED_STRATEGY_TAGS,
  MCP_FORBIDDEN_BROKER_POLICY_VALUE_RE,
  MCP_SUPPORTED_TOOLS,
  type McpReadOnlyToolName
} from './mcpToolMetadata'
import {
  BUILTIN_QUANT_TICKER_SET,
  McpPolicyError,
  aggregateAllowlistedBehaviorTagMatrix,
  buildTrustedSymbolResolver,
  collectSensitivePrivacyContext,
  parseAdjMode,
  parseFocusSymbols,
  parseLimit,
  parseOptionalBoundedInt,
  parseOptionalIsoDate,
  parseOptionalMarket,
  parseOptionalPositiveInt,
  parseOptionalSymbol,
  parsePreTradeAction,
  parseQuantStrategyId,
  parseRequiredMarket,
  parseRequiredSymbol,
  parseStrategyLens,
  redactOutcomesForPrivacy,
  redactPrivacyText,
  round1,
  round2,
  sanitizeDiagnosticsString,
  stripMonetaryAndAccountFields
} from './mcpPrivacyHelpers'
import type { McpContextPackBuilder, McpReposAccess } from './mcpService'

export interface McpReadToolExecutionContext {
  nowProvider: () => Date
  contextPackBuilder: McpContextPackBuilder
  brokerReadPreviewAllowed?: boolean
}

const BROKER_RESPONSE_FORBIDDEN_SECRET_KEY_RE =
  /(nonce|token|secret|password|passphrase|apikey|api_key|credential|privatekey|private_key|cookie|authorization|dpapi|schwabaccounthash)/i

function stripBrokerSecretsDeep(value: unknown, depth = 0): unknown {
  if (depth > 32) return null
  if (Array.isArray(value)) {
    return value.map((item) => stripBrokerSecretsDeep(item, depth + 1))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (BROKER_RESPONSE_FORBIDDEN_SECRET_KEY_RE.test(key)) continue
      out[key] = stripBrokerSecretsDeep(child, depth + 1)
    }
    return out
  }
  if (typeof value === 'string') {
    return value.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
  }
  return value
}

function sanitizeBrokerProviderChannelStatus(
  status: BrokerLiveProviderChannelStatus,
  privacy: boolean
): Record<string, unknown> {
  return {
    provider: status.provider,
    connected: status.connected,
    liveTradingCapable: status.liveTradingCapable,
    accountCount: status.accountCount,
    ibkrFlexConfigured: Boolean(status.ibkrFlexConfigured),
    ibkrGatewayEnabled: Boolean(status.ibkrGatewayEnabled),
    ...(privacy || !status.ibkrGatewayBaseUrl
      ? {}
      : { ibkrGatewayBaseUrl: status.ibkrGatewayBaseUrl }),
    ...(status.ibkrGatewayAuthState ? { ibkrGatewayAuthState: status.ibkrGatewayAuthState } : {}),
    schwabOAuthConfigured: Boolean(status.schwabOAuthConfigured),
    schwabHasAccountHash: Boolean(status.schwabHasAccountHash),
    lastSyncedAt: status.lastSyncedAt,
    lastError: status.lastError ? sanitizeDiagnosticsString(status.lastError) : null
  }
}

function parseOptionalBrokerProvider(raw: unknown): BrokerLiveProviderId | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if ((BROKER_LIVE_PROVIDER_IDS as readonly string[]).includes(normalized)) {
      return normalized as BrokerLiveProviderId
    }
  }
  throw new McpPolicyError(
    'INVALID_ARGUMENT',
    `provider must be one of: ${BROKER_LIVE_PROVIDER_IDS.join(', ')}`,
    'error'
  )
}

function parseRequiredBrokerProvider(raw: unknown): BrokerLiveProviderId {
  const provider = parseOptionalBrokerProvider(raw)
  if (!provider) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `provider is required and must be one of: ${BROKER_LIVE_PROVIDER_IDS.join(', ')}`,
      'error'
    )
  }
  return provider
}

function parseOptionalBrokerProviders(raw: unknown): BrokerLiveProviderId[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) {
    throw new McpPolicyError('INVALID_ARGUMENT', 'providers must be an array of broker IDs', 'error')
  }
  const out: BrokerLiveProviderId[] = []
  for (const item of raw.slice(0, 2)) {
    const p = parseRequiredBrokerProvider(item)
    if (!out.includes(p)) out.push(p)
  }
  return out.length > 0 ? out : undefined
}

function normalizeBrokerOrderType(raw: unknown): BrokerLiveOrderType | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw !== 'string') {
    throw new McpPolicyError('INVALID_ARGUMENT', 'orderType must be a string', 'error')
  }
  const upper = raw.trim().toUpperCase()
  const aliasMap: Record<string, BrokerLiveOrderType> = {
    MKT: 'MKT',
    MARKET: 'MKT',
    LMT: 'LMT',
    LIMIT: 'LMT',
    STP: 'STP',
    STOP: 'STP',
    STP_LMT: 'STP_LMT',
    STOP_LIMIT: 'STP_LMT'
  }
  const mapped = aliasMap[upper]
  if (!mapped || !(BROKER_LIVE_ORDER_TYPES as readonly string[]).includes(mapped)) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `orderType must be one of: ${BROKER_LIVE_ORDER_TYPES.join(', ')}`,
      'error'
    )
  }
  return mapped
}

function parsePositiveFiniteNumber(raw: unknown, fieldName: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `${fieldName} must be a positive finite number`,
      'error'
    )
  }
  return raw
}

function parseOptionalNullablePositiveNumber(
  raw: unknown,
  fieldName: string
): number | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  return parsePositiveFiniteNumber(raw, fieldName)
}

function parseBrokerWhatIfIntent(args: Record<string, unknown>): BrokerOrderIntentInput {
  const provider = parseRequiredBrokerProvider(args.provider)
  if (typeof args.accountId !== 'string' || !args.accountId.trim() || args.accountId.trim().length > 120) {
    throw new McpPolicyError('INVALID_ARGUMENT', 'accountId must be a non-empty string up to 120 characters', 'error')
  }
  const accountId = args.accountId.trim()

  if (typeof args.action !== 'string' || !args.action.trim()) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `action is required and must be one of: ${BROKER_TRADE_ACTIONS.join(', ')}`,
      'error'
    )
  }
  const normalizedAction = args.action.trim().toUpperCase()
  if (MCP_FORBIDDEN_BROKER_POLICY_VALUE_RE.test(normalizedAction)) {
    throw new McpPolicyError(
      'MCP_POLICY_VIOLATION',
      `Action "${normalizedAction}" is strictly forbidden by Gildstep broker policy`,
      'blocked'
    )
  }
  if (!(BROKER_TRADE_ACTIONS as readonly string[]).includes(normalizedAction)) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `action must be one of: ${BROKER_TRADE_ACTIONS.join(', ')}`,
      'error'
    )
  }
  const action = normalizedAction as BrokerTradeAction
  const symbol = parseRequiredSymbol(args.symbol)

  let side: BrokerLiveOrderSide | undefined
  if (args.side !== undefined && args.side !== null && args.side !== '') {
    if (typeof args.side !== 'string') {
      throw new McpPolicyError('INVALID_ARGUMENT', 'side must be "BUY" or "SELL"', 'error')
    }
    const upperSide = args.side.trim().toUpperCase()
    if (!(BROKER_LIVE_ORDER_SIDES as readonly string[]).includes(upperSide)) {
      throw new McpPolicyError('INVALID_ARGUMENT', 'side must be "BUY" or "SELL"', 'error')
    }
    side = upperSide as BrokerLiveOrderSide
  } else if (action === 'BUY' || action === 'SELL') {
    side = action
  }

  const quantity =
    action === 'CANCEL'
      ? (parseOptionalNullablePositiveNumber(args.quantity, 'quantity') ?? undefined)
      : parsePositiveFiniteNumber(args.quantity, 'quantity')

  const limitPrice = parseOptionalNullablePositiveNumber(args.limitPrice, 'limitPrice')
  const stopPrice = parseOptionalNullablePositiveNumber(args.stopPrice, 'stopPrice')
  const orderType = normalizeBrokerOrderType(args.orderType) ?? (limitPrice != null ? 'LMT' : 'MKT')

  let tif: BrokerLiveOrderTif = 'DAY'
  if (args.tif !== undefined && args.tif !== null && args.tif !== '') {
    if (typeof args.tif !== 'string') {
      throw new McpPolicyError('INVALID_ARGUMENT', 'tif must be DAY, GTC, or IOC', 'error')
    }
    const upperTif = args.tif.trim().toUpperCase()
    if (!(BROKER_LIVE_ORDER_TIFS as readonly string[]).includes(upperTif)) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `tif must be one of: ${BROKER_LIVE_ORDER_TIFS.join(', ')}`,
        'error'
      )
    }
    tif = upperTif as BrokerLiveOrderTif
  }

  let currency: CurrencyCode | undefined
  if (args.currency !== undefined && args.currency !== null && args.currency !== '') {
    if (
      typeof args.currency !== 'string' ||
      !(CURRENCIES as readonly string[]).includes(args.currency.trim().toUpperCase())
    ) {
      throw new McpPolicyError('INVALID_ARGUMENT', `Invalid currency: ${String(args.currency)}`, 'error')
    }
    currency = args.currency.trim().toUpperCase() as CurrencyCode
  }

  const orderId =
    typeof args.orderId === 'string' && args.orderId.trim().length > 0
      ? args.orderId.trim().slice(0, 120)
      : null
  const conid =
    typeof args.conid === 'string' && args.conid.trim().length > 0
      ? args.conid.trim().slice(0, 64)
      : null
  const reason =
    typeof args.reason === 'string' && args.reason.trim().length > 0
      ? args.reason.trim().slice(0, 300)
      : null

  return {
    provider,
    accountId,
    action,
    orderId,
    symbol,
    conid,
    side,
    quantity,
    orderType,
    limitPrice: limitPrice ?? null,
    stopPrice: stopPrice ?? null,
    tif,
    currency,
    reason
  }
}

/**
 * Dispatches all 32 read-only MCP tools with identical `privacy_ratio_only` / `full_amounts` / `full_control`
 * projection and deep privacy fence semantics.
 */
export async function executeMcpReadTool(
  toolName: McpReadOnlyToolName,
  args: Record<string, unknown>,
  repos: McpReposAccess,
  accessMode: McpAccessMode,
  ctx: McpReadToolExecutionContext
): Promise<Record<string, unknown>> {
  const scope: ViewScope = args.scope === 'net_worth' ? 'net_worth' : 'investment'
  const groupScopeKey =
    typeof args.groupScopeKey === 'string' && args.groupScopeKey.trim()
      ? args.groupScopeKey.trim()
      : 'ALL'

  if (toolName === 'get_portfolio_ratios') {
    const overview = repos.portfolio.getOverview({ scope, groupScopeKey })
    const positions = repos.portfolio.listPositions({ scope, groupScopeKey })
    const activeHoldingsCount = positions.filter((p) => (p.marketValueBaseMinor ?? 0) > 0).length
    const totalAssets = Math.max(0, overview.totalAssetsBaseMinor)
    const cashRatioPct = totalAssets > 0 ? round1((overview.cashTotalBaseMinor / totalAssets) * 100) : 0
    const equityBps = overview.assetClassBreakdown
      .filter((c) => c.assetClass.startsWith('equity_') || c.assetClass === 'etf' || c.assetClass === 'mutual_fund')
      .reduce((acc, c) => acc + c.weightBps, 0)
    const fixedAndCashBps = overview.assetClassBreakdown
      .filter((c) => c.assetClass === 'cash' || c.assetClass === 'fixed_income' || c.assetClass === 'bank_wealth')
      .reduce((acc, c) => acc + c.weightBps, 0)

    const baseResult: Record<string, unknown> = {
      mode: accessMode,
      scope,
      asOf: overview.asOf,
      cumulativeTwrPct:
        overview.twr.cumulativeTwr !== null ? round1(overview.twr.cumulativeTwr * 100) : null,
      xirrPct:
        overview.xirr.status === 'ok' && overview.xirr.rate !== null
          ? round1(overview.xirr.rate * 100)
          : null,
      maxDrawdownPct:
        overview.twr.maxDrawdown !== null ? round1(overview.twr.maxDrawdown * 100) : null,
      dailyChangePct:
        overview.dailyChangeRatio !== null ? round1(overview.dailyChangeRatio * 100) : null,
      cashRatioPct,
      equityAndFundRatioPct: round1(equityBps / 100),
      fixedIncomeAndCashRatioPct: round1(fixedAndCashBps / 100),
      activeHoldingsCount,
      assetClassCount: overview.assetClassBreakdown.length
    }

    if (accessMode !== 'privacy_ratio_only') {
      baseResult.baseCurrency = overview.baseCurrency
      baseResult.totalAssetsBaseMinor = overview.totalAssetsBaseMinor
      baseResult.totalLiabilitiesBaseMinor = overview.totalLiabilitiesBaseMinor
      baseResult.netWorthBaseMinor = overview.netWorthBaseMinor
      baseResult.cashTotalBaseMinor = overview.cashTotalBaseMinor
    }
    return baseResult
  }

  if (toolName === 'get_allocation_breakdown') {
    const overview = repos.portfolio.getOverview({ scope, groupScopeKey })
    if (accessMode === 'privacy_ratio_only') {
      return {
        mode: 'privacy_ratio_only',
        scope,
        asOf: overview.asOf,
        byAssetClass: overview.assetClassBreakdown.map((item) => ({
          assetClass: item.assetClass,
          weightPct: round1(item.weightBps / 100)
        })),
        byCurrency: overview.currencyExposure.map((item) => ({
          currency: item.currency,
          weightPct: round1(item.weightBps / 100)
        }))
      }
    }
    return {
      mode: accessMode,
      scope,
      asOf: overview.asOf,
      baseCurrency: overview.baseCurrency,
      byAssetClass: overview.assetClassBreakdown.map((item) => ({
        assetClass: item.assetClass,
        weightPct: round1(item.weightBps / 100),
        valueBaseMinor: item.valueBaseMinor
      })),
      byCurrency: overview.currencyExposure.map((item) => ({
        currency: item.currency,
        weightPct: round1(item.weightBps / 100),
        valueBaseMinor: item.valueBaseMinor
      }))
    }
  }

  if (toolName === 'get_risk_and_performance') {
    const hr = repos.portfolio.getHeatmapAndRisk({ scope, groupScopeKey })
    const completeCells = hr.heatmap.cells.filter((c) => c.returnRatio !== null)
    const positiveMonths = completeCells.filter((c) => (c.returnRatio ?? 0) > 0).length
    const negativeMonths = completeCells.filter((c) => (c.returnRatio ?? 0) < 0).length
    return {
      mode: accessMode,
      scope,
      maxDrawdownPct:
        hr.underwater.maxDrawdownRatio !== null
          ? round1(hr.underwater.maxDrawdownRatio * 100)
          : null,
      currentDrawdownPct:
        hr.underwater.currentDrawdownRatio !== null
          ? round1(hr.underwater.currentDrawdownRatio * 100)
          : null,
      isRecovered: hr.underwater.isRecovered,
      annualizedVolatilityPct:
        hr.risk.annualizedVolatility !== null ? round1(hr.risk.annualizedVolatility * 100) : null,
      sharpeRatio: hr.risk.sharpeRatio !== null ? round2(hr.risk.sharpeRatio) : null,
      sortinoRatio: hr.risk.sortinoRatio !== null ? round2(hr.risk.sortinoRatio) : null,
      calmarRatio: hr.risk.calmarRatio !== null ? round2(hr.risk.calmarRatio) : null,
      positiveMonthsCount: positiveMonths,
      negativeMonthsCount: negativeMonths
    }
  }

  if (toolName === 'get_cashflow_status') {
    const cashMetrics = repos.obligations?.getCashMetrics() ?? null
    const cards = repos.obligations?.listCards().filter((c) => c.active) ?? []
    const obligations = repos.obligations?.listRecurringObligations().filter((o) => o.active) ?? []
    const shortfalls = cashMetrics?.accountShortfalls.filter((s) => s.shortfallMinor > 0) ?? []
    const overdueCount = (cashMetrics?.accountShortfalls ?? []).reduce(
      (acc, s) => acc + s.items.filter((i) => i.isOverdue).length,
      0
    )

    if (accessMode === 'privacy_ratio_only') {
      return {
        mode: 'privacy_ratio_only',
        hasAnyShortfall: shortfalls.length > 0,
        shortfallAccountCount: shortfalls.length,
        overdueItemCount: overdueCount,
        activeCardCount: cards.length,
        activeRecurringObligationCount: obligations.length
      }
    }

    const obligationFxComplete =
      cashMetrics == null
        ? true
        : cashMetrics.obligationFxComplete !== false &&
          (cashMetrics.missingObligationFxCurrencies?.length ?? 0) === 0 &&
          (cashMetrics.staleObligationFxCurrencies?.length ?? 0) === 0

    return {
      mode: accessMode,
      hasAnyShortfall: shortfalls.length > 0,
      shortfallAccountCount: shortfalls.length,
      overdueItemCount: overdueCount,
      activeCardCount: cards.length,
      activeRecurringObligationCount: obligations.length,
      obligationFxComplete,
      totalMandatoryReservedBaseMinor: obligationFxComplete
        ? (cashMetrics?.mandatoryReservedBaseMinorNullable ??
          cashMetrics?.totalMandatoryReservedBaseMinor ??
          0)
        : null,
      personalRealInvestableBaseMinor: obligationFxComplete
        ? (cashMetrics?.personalRealInvestableBaseMinor ??
          cashMetrics?.familyRealInvestableBaseMinor ??
          0)
        : null
    }
  }

  // get_watchlist_status: trigger state, ratio distances and next-action hints only.
  if (toolName === 'get_watchlist_status') {
    const privacy = accessMode === 'privacy_ratio_only'
    const items = repos.portfolio.getWatchlistNextActions()
    const mapped = items.map((item, idx) =>
      privacy
        ? {
            watchlistId: item.watchlistId,
            symbol: sanitizeTickerForRatioMode(item.symbol, 'ITEM', idx),
            market: item.market,
            currency: item.currency,
            severity: item.severity,
            changeLabel: item.changeLabel,
            statusLabel: item.statusLabel,
            nextActionLabel: item.nextActionLabel,
            distanceToTargetPct:
              item.distanceToTargetBps !== null ? round2(item.distanceToTargetBps / 100) : null,
            drawdownFromHighPct:
              item.drawdownFromHighBps !== null ? round2(item.drawdownFromHighBps / 100) : null,
            latestReportId: item.latestReportId,
            activeSignalAction: item.activeSignalAction,
            activeSignalScore: item.activeSignalScore
          }
        : {
            watchlistId: item.watchlistId,
            symbol: item.symbol,
            name: item.name,
            market: item.market,
            currency: item.currency,
            severity: item.severity,
            changeLabel: item.changeLabel,
            statusLabel: item.statusLabel,
            nextActionLabel: item.nextActionLabel,
            distanceToTargetPct:
              item.distanceToTargetBps !== null ? round2(item.distanceToTargetBps / 100) : null,
            drawdownFromHighPct:
              item.drawdownFromHighBps !== null ? round2(item.drawdownFromHighBps / 100) : null,
            latestReportId: item.latestReportId,
            activeSignalAction: item.activeSignalAction,
            activeSignalScore: item.activeSignalScore
          }
    )
    const severityCounts: Record<string, number> = {}
    for (const item of items) {
      severityCounts[item.severity] = (severityCounts[item.severity] ?? 0) + 1
    }
    const result = {
      mode: accessMode,
      totalCount: items.length,
      severityCounts,
      items: mapped
    }
    return privacy
      ? (stripMonetaryAndAccountFields(result) as Record<string, unknown>)
      : result
  }

  // get_risk_exposure: six risk flags + exposure weights (amounts only in full_amounts mode).
  if (toolName === 'get_risk_exposure') {
    const rawExposure = repos.portfolio.getRiskExposure({ scope, groupScopeKey })
    const exposure =
      accessMode === 'privacy_ratio_only'
        ? sanitizeRiskExposureForRatioMode(rawExposure)
        : rawExposure
    const result: Record<string, unknown> = {
      mode: accessMode,
      ...(exposure as unknown as Record<string, unknown>)
    }
    if (accessMode === 'privacy_ratio_only') {
      return stripMonetaryAndAccountFields(result) as Record<string, unknown>
    }
    return result
  }

  // get_analysis_context_pack: in privacy mode the pack is BUILT redacted (privacyRatioOnly) and deep-stripped again.
  if (toolName === 'get_analysis_context_pack') {
    const privacy = accessMode === 'privacy_ratio_only'
    const focusSymbols = parseFocusSymbols(args.focusSymbols)
    const contextRepos: McpReposAccess =
      ctx.brokerReadPreviewAllowed === false
        ? { ...repos, brokerLiveHubService: null }
        : repos
    const built = ctx.contextPackBuilder(contextRepos, {
      scope,
      groupScopeKey,
      strategyLens: parseStrategyLens(args.strategyLens),
      targetMode: focusSymbols?.length === 1 ? 'single_symbol' : undefined,
      focusSymbols,
      includeAmounts: !privacy,
      privacyRatioOnly: privacy,
      target: 'generic'
    })
    const result: Record<string, unknown> = {
      mode: accessMode,
      promptHash: built.promptHash,
      pack: privacy ? stripMonetaryAndAccountFields(built.pack) : built.pack
    }
    return result
  }

  // list_research_reports: explicit allowlisted ratio-only projection in privacy_ratio_only mode.
  // NEVER trust a report's stored `privacyMode` as proof that free text is sanitized!
  if (toolName === 'list_research_reports') {
    const privacy = accessMode === 'privacy_ratio_only'
    const reports = repos.portfolio.listResearchReports({
      strategyLens: parseStrategyLens(args.strategyLens),
      limit: parseLimit(args.limit, 20, 50)
    })
    const persistedSignalsForReport = (reportId: string) => {
      try {
        return typeof repos.portfolio.agentResearch?.listSignals === 'function'
          ? repos.portfolio.agentResearch.listSignals({ reportId })
          : null
      } catch {
        return null
      }
    }

    if (privacy) {
      const registeredGroupIds = new Set<string>()
      try {
        if (typeof repos.portfolio.listGroups === 'function') {
          for (const g of repos.portfolio.listGroups()) {
            registeredGroupIds.add(g.id)
          }
        }
      } catch {
        // ignore
      }
      const sanitizeGroupScopeKey = (key: string): string => {
        if (key === 'ALL') return 'ALL'
        return registeredGroupIds.has(key) ? key : 'GROUP'
      }

      // Build trusted registered instrument index so unresolved imported strings (even
      // ticker-shaped ones like 'BANK-12000-USD' or '12000.00') are NEVER echoed verbatim!
      const trustedAssetIdToTicker = new Map<string, string>()
      const trustedMarketSymToTicker = new Map<string, string>()
      const trustedSymCandidates = new Map<string, Set<string>>()
      const registerTrustedInstrument = (
        assetId: string | null | undefined,
        market: string | null | undefined,
        rawSym: string | null | undefined
      ): void => {
        const sym = (rawSym ?? '').trim().toUpperCase()
        if (!sym || !/^[A-Z0-9][A-Z0-9._-]{0,19}$/.test(sym)) return
        if (assetId) trustedAssetIdToTicker.set(assetId, sym)
        if (market) {
          const mKey = `${market}:${sym}`
          trustedMarketSymToTicker.set(mKey, sym)
          const set = trustedSymCandidates.get(sym) ?? new Set<string>()
          set.add(mKey)
          trustedSymCandidates.set(sym, set)
        }
      }
      try {
        if (typeof repos.portfolio.listPositions === 'function') {
          for (const p of repos.portfolio.listPositions({ scope: 'net_worth', groupScopeKey: 'ALL' })) {
            registerTrustedInstrument(p.assetId, p.asset?.market, p.asset?.symbol)
          }
        }
      } catch {
        // ignore
      }
      try {
        if (typeof repos.portfolio.listWatchlist === 'function') {
          for (const w of repos.portfolio.listWatchlist()) {
            registerTrustedInstrument(null, w.market, w.symbol)
          }
        }
      } catch {
        // ignore
      }
      const resolveTrustedReportSymbol = (
        assetId: string | null | undefined,
        market: string | null | undefined,
        rawSymbol: string | null | undefined,
        idx: number
      ): string => {
        if (assetId && trustedAssetIdToTicker.has(assetId)) {
          return trustedAssetIdToTicker.get(assetId)!
        }
        const sym = (rawSymbol ?? '').trim().toUpperCase()
        if (market && sym && trustedMarketSymToTicker.has(`${market}:${sym}`)) {
          return trustedMarketSymToTicker.get(`${market}:${sym}`)!
        }
        if (sym) {
          const candidates = trustedSymCandidates.get(sym)
          if (candidates && candidates.size === 1) {
            return sym
          }
        }
        return `SIG-${idx + 1}`
      }

      const mapped = reports.map((report) => {
        const persisted = persistedSignalsForReport(report.id)
        const canonicalActionCounts: Record<string, number> = {
          strong_buy: 0,
          buy: 0,
          watch: 0,
          reduce: 0,
          sell: 0
        }
        const signals =
          persisted && persisted.length > 0
            ? persisted.map((s, idx) => {
                canonicalActionCounts[s.finalAction] =
                  (canonicalActionCounts[s.finalAction] ?? 0) + 1
                return {
                  id: s.id,
                  symbol: resolveTrustedReportSymbol(s.assetId, s.market, s.symbol, idx),
                  market: s.market ?? null,
                  canonicalAction: s.finalAction,
                  rawScore: s.rawScore,
                  adjustedScore: s.adjustedScore,
                  guardrailApplied: s.guardrailApplied,
                  status: s.status,
                  horizon: s.expiresAtDate ?? null
                }
              })
            : (report.payload?.signals ?? []).map((s, idx) => {
                canonicalActionCounts[s.finalAction] =
                  (canonicalActionCounts[s.finalAction] ?? 0) + 1
                return {
                  id: `${report.id}#${idx}`,
                  symbol: resolveTrustedReportSymbol(null, s.market, s.symbol, idx),
                  market: s.market ?? null,
                  canonicalAction: s.finalAction,
                  rawScore: s.rawScore,
                  adjustedScore: s.adjustedScore,
                  guardrailApplied: s.guardrailApplied,
                  status: 'active',
                  horizon: `${s.horizonDays}d`
                }
              })
        return {
          id: report.id,
          asOfDate: report.asOfDate,
          scope: report.scope,
          groupScopeKey: sanitizeGroupScopeKey(report.groupScopeKey),
          strategyLens: report.strategyLens,
          provider: report.provider,
          signalCount: report.signalCount,
          canonicalActionCounts,
          signals
        }
      })
      return { mode: accessMode, totalCount: mapped.length, reports: mapped }
    }

    const mapped = reports.map((report) => {
      const signals = (report.payload?.signals ?? []).map((signal) => ({
        symbol: signal.symbol,
        name: signal.name,
        market: signal.market ?? null,
        finalAction: signal.finalAction,
        rawAction: signal.rawAction,
        rawScore: signal.rawScore,
        adjustedScore: signal.adjustedScore,
        guardrailApplied: signal.guardrailApplied,
        guardrailReason: signal.guardrailReason,
        confidence: signal.confidence,
        horizonDays: signal.horizonDays,
        thesis: signal.thesis,
        entryPriceScaled: signal.entryPriceScaled ?? null,
        targetPriceScaled: signal.targetPriceScaled ?? null,
        stopLossPriceScaled: signal.stopLossPriceScaled ?? null
      }))
      return {
        id: report.id,
        provider: report.provider,
        modelLabel: report.modelLabel,
        strategyLens: report.strategyLens,
        scope: report.scope,
        groupScopeKey: report.groupScopeKey,
        privacyMode: report.privacyMode,
        asOfDate: report.asOfDate,
        createdAt: report.createdAt,
        title: report.title,
        summary: report.summary,
        marketRegime: report.payload?.marketRegime ?? null,
        signalCount: report.signalCount,
        signals
      }
    })
    return { mode: accessMode, totalCount: mapped.length, reports: mapped }
  }

  // 10. get_instrument_dossier: single-instrument dossier overview, signals, report diff & multi-lens consensus
  if (toolName === 'get_instrument_dossier') {
    const privacy = accessMode === 'privacy_ratio_only'
    const symbol = parseRequiredSymbol(args.symbol)
    const market = parseOptionalMarket(args.market)
    if (!repos.dossier) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Instrument dossier repository is not wired in this context',
        symbol: privacy ? sanitizeTickerForRatioMode(symbol, 'ASSET', 0) : symbol,
        market: market ?? null,
        dossier: null
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const dossier = repos.dossier.getInstrumentDossier({ symbol, market: market ?? null })
    if (privacy) {
      const resolveSym = buildTrustedSymbolResolver(repos)
      const safeSymbol = resolveSym(
        dossier.assetId,
        dossier.market,
        dossier.symbol,
        'ASSET',
        0,
        symbol
      )
      const redactedResult: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        available: true,
        symbol: safeSymbol,
        market: dossier.market,
        currency: dossier.currency,
        assetClass: dossier.assetClass,
        hasPosition: dossier.positionSummary !== null,
        positionReturnPct:
          dossier.positionSummary?.returnRatio != null
            ? round2(dossier.positionSummary.returnRatio * 100)
            : null,
        inWatchlist: dossier.watchlistItem !== null,
        watchlistTriggerStatus: dossier.watchlistItem?.triggerStatus ?? null,
        reportCount: dossier.reports.length,
        matchedIntelCount: dossier.matchedIntelItems.length,
        signals: dossier.signals.map((s) => ({
          id: s.id,
          strategyLens: s.strategyLens,
          finalAction: s.finalAction,
          rawScore: s.rawScore,
          adjustedScore: s.adjustedScore,
          guardrailApplied: s.guardrailApplied,
          confidence: s.confidence,
          status: s.status,
          entryDate: s.entryDate,
          expiresAtDate: s.expiresAtDate,
          outcomes: redactOutcomesForPrivacy(s.outcomes)
        })),
        latestReportDiff: dossier.latestReportDiff
          ? {
              latestReportId: dossier.latestReportDiff.latestReportId,
              previousReportId: dossier.latestReportDiff.previousReportId,
              latestDate: dossier.latestReportDiff.latestDate,
              previousDate: dossier.latestReportDiff.previousDate,
              latestLens: dossier.latestReportDiff.latestLens,
              previousLens: dossier.latestReportDiff.previousLens,
              latestScore: dossier.latestReportDiff.latestScore,
              previousScore: dossier.latestReportDiff.previousScore,
              scoreDelta: dossier.latestReportDiff.scoreDelta,
              latestAction: dossier.latestReportDiff.latestAction,
              previousAction: dossier.latestReportDiff.previousAction,
              actionChanged: dossier.latestReportDiff.actionChanged,
              thesisChanged: dossier.latestReportDiff.thesisChanged,
              invalidationChanged: dossier.latestReportDiff.invalidationChanged
            }
          : null,
        multiLensConsensus: {
          symbol: safeSymbol,
          market: dossier.multiLensConsensus.market,
          lensCount: dossier.multiLensConsensus.lensCount,
          consensusState: dossier.multiLensConsensus.consensusState,
          buyCount: dossier.multiLensConsensus.buyCount,
          watchCount: dossier.multiLensConsensus.watchCount,
          sellCount: dossier.multiLensConsensus.sellCount,
          avgScore: dossier.multiLensConsensus.avgScore,
          minScore: dossier.multiLensConsensus.minScore,
          maxScore: dossier.multiLensConsensus.maxScore,
          scoreSpread: dossier.multiLensConsensus.scoreSpread,
          signals: dossier.multiLensConsensus.signals.map((entry) => ({
            signalId: entry.signalId,
            reportId: entry.reportId,
            strategyLens: entry.strategyLens,
            finalAction: entry.finalAction,
            adjustedScore: entry.adjustedScore,
            rawScore: entry.rawScore,
            confidence: entry.confidence,
            status: entry.status,
            entryDate: entry.entryDate
          }))
        }
      }
      return stripMonetaryAndAccountFields(redactedResult) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      available: true,
      symbol: dossier.symbol,
      name: dossier.name,
      market: dossier.market,
      currency: dossier.currency,
      assetClass: dossier.assetClass,
      positionSummary: dossier.positionSummary,
      watchlistItem: dossier.watchlistItem,
      signals: dossier.signals,
      reports: dossier.reports,
      latestReportDiff: dossier.latestReportDiff,
      multiLensConsensus: dossier.multiLensConsensus,
      matchedIntelItems: dossier.matchedIntelItems.map((item) => ({
        id: item.id,
        feedName: item.feedName,
        region: item.region,
        title: item.title,
        publishedAt: item.publishedAt
      }))
    }
  }

  // 11. get_ohlcv_indicators: deterministic technical indicators (strips raw prices in privacy_ratio_only!)
  if (toolName === 'get_ohlcv_indicators') {
    const privacy = accessMode === 'privacy_ratio_only'
    const symbol = parseRequiredSymbol(args.symbol)
    const market = parseRequiredMarket(args.market)
    const adjMode = parseAdjMode(args.adjMode)
    if (!repos.ohlcvService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'OHLCV technical indicator service is not wired in this context',
        symbol: privacy ? sanitizeTickerForRatioMode(symbol, 'ASSET', 0) : symbol,
        market,
        adjMode,
        indicators: null
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const res = repos.ohlcvService.getOhlcvWithIndicators({
      symbol,
      market,
      adjMode,
      limitBars: 180
    })
    const snap = res.snapshot
    if (privacy) {
      const safeSymbol = sanitizeTickerForRatioMode(res.symbol, 'ASSET', 0)
      const redacted: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        available: true,
        symbol: safeSymbol,
        market: res.market,
        currency: res.currency,
        adjMode: res.adjMode,
        barCount: snap.barCount,
        asOfDate: snap.asOfDate,
        lastSyncedAt: res.lastSyncedAt,
        source: res.source,
        indicators: {
          maAlignment: snap.maAlignment,
          biasMa5Pct: snap.biasMa5Pct,
          biasMa20Pct: snap.biasMa20Pct,
          overextendedAboveMa5: snap.overextendedAboveMa5,
          rsi14: snap.rsi14,
          rsiZone: snap.rsiZone,
          macdDif: snap.macdDif,
          macdDea: snap.macdDea,
          macdHist: snap.macdHist,
          macdCross: snap.macdCross,
          bollPositionPct: snap.bollPositionPct,
          atrPct: snap.atrPct,
          volumeRatio5d: snap.volumeRatio5d,
          volumeRatio20d: snap.volumeRatio20d,
          drawdownFrom180dHighPct: snap.drawdownFrom180dHighPct,
          buyZoneSignal: snap.buyZoneSignal
        }
      }
      return stripMonetaryAndAccountFields(redacted) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      available: true,
      symbol: res.symbol,
      market: res.market,
      currency: res.currency,
      adjMode: res.adjMode,
      barCount: snap.barCount,
      lastSyncedAt: res.lastSyncedAt,
      source: res.source,
      snapshot: snap,
      recentSeries: res.series.slice(-20)
    }
  }

  // 12. get_signal_evaluation_stats: 3d/7d/30d/60d hit rates, excess return, MFE/MAE & sample sufficiency
  if (toolName === 'get_signal_evaluation_stats') {
    const privacy = accessMode === 'privacy_ratio_only'
    const strategyLens = parseStrategyLens(args.strategyLens)
    const includeArchived = args.includeArchived === true
    const hasRepo = typeof repos.portfolio.agentResearch?.getSignalStats === 'function'
    const stats = hasRepo
      ? repos.portfolio.agentResearch.getSignalStats({ strategyLens, includeArchived })
      : computeDecisionSignalStats([])
    const result: Record<string, unknown> = {
      mode: accessMode,
      available: hasRepo,
      minSampleThreshold: SIGNAL_STATS_MIN_SAMPLE,
      stats
    }
    return privacy
      ? (stripMonetaryAndAccountFields(result) as Record<string, unknown>)
      : result
  }

  // 13. get_research_memory: structured prior research memory (redacts free-text thesis in privacy_ratio_only!)
  if (toolName === 'get_research_memory') {
    const privacy = accessMode === 'privacy_ratio_only'
    const symbol = parseOptionalSymbol(args.symbol)
    const market = parseOptionalMarket(args.market)
    const strategyLens = parseStrategyLens(args.strategyLens)
    const limit = parseLimit(args.limit, 20, 50)
    const hasRepo = typeof repos.portfolio.agentResearch?.listResearchMemory === 'function'
    if (!hasRepo) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        totalCount: 0,
        entries: []
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const entries: ResearchMemoryRecord[] = repos.portfolio.agentResearch.listResearchMemory({
      symbol,
      market,
      strategyLens,
      limit
    })

    if (privacy) {
      const resolveSym = buildTrustedSymbolResolver(repos)
      const mapped = entries.map((m, idx) => ({
        id: m.id,
        symbol: resolveSym(null, m.market, m.symbol, 'MEM', idx, symbol),
        market: m.market,
        strategyLens: m.strategyLens,
        reportId: m.reportId,
        signalId: m.signalId,
        asOfDate: m.asOfDate,
        action: m.action,
        adjustedScore: m.adjustedScore,
        outcome30dVerdict: m.outcome30dVerdict,
        outcome30dReturnBps: m.outcome30dReturnBps
      }))
      return stripMonetaryAndAccountFields({
        mode: 'privacy_ratio_only',
        available: true,
        totalCount: mapped.length,
        entries: mapped
      }) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      available: true,
      totalCount: entries.length,
      entries
    }
  }

  // 14. get_market_regime_snapshot: cross-market index regime breadth & trends
  if (toolName === 'get_market_regime_snapshot') {
    const privacy = accessMode === 'privacy_ratio_only'
    if (!repos.ohlcvService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Market regime service is not wired in this context',
        snapshot: null
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const fallbackPts =
      typeof repos.portfolio.getBenchmarkPointsMapForRegime === 'function'
        ? repos.portfolio.getBenchmarkPointsMapForRegime()
        : undefined
    const snap = repos.ohlcvService.getMarketRegimeSnapshot(getAppLocale(), fallbackPts)
    if (privacy) {
      const redactedSnapshot: MarketRegimeSnapshot = {
        asOfDate: snap.asOfDate,
        regime: snap.regime,
        advancingCount: snap.advancingCount,
        decliningCount: snap.decliningCount,
        totalIndices: snap.totalIndices,
        breadthPct: snap.breadthPct,
        indices: snap.indices.map((idx) => ({
          ...idx,
          latestClose: null
        }))
      }
      return stripMonetaryAndAccountFields({
        mode: 'privacy_ratio_only',
        available: true,
        snapshot: redactedSnapshot
      }) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      available: true,
      snapshot: snap
    }
  }

  // 15. get_data_diagnostics: redacted market/FX capability overview & independent cache stats (zero paths/secrets/balances!)
  if (toolName === 'get_data_diagnostics') {
    const privacy = accessMode === 'privacy_ratio_only'
    const rawOverview = repos.diagnosticsService?.getDataCapabilityOverview() ?? null
    const rawCache =
      typeof repos.ohlcvService?.getStatus === 'function'
        ? repos.ohlcvService.getStatus()
        : null
    const rawHealthCenter =
      typeof repos.healthCenterService?.getHealthCenter === 'function'
        ? repos.healthCenterService.getHealthCenter()
        : null
    let unmatchedTransferCount = rawHealthCenter?.countsByCategory.transfers ?? 0
    if (!rawHealthCenter && typeof repos.wealthPlanner?.scanUnmatchedTransfers === 'function') {
      try {
        unmatchedTransferCount = repos.wealthPlanner.scanUnmatchedTransfers().pairs.length
      } catch {
        unmatchedTransferCount = 0
      }
    }

    if (!rawOverview && !rawCache && !rawHealthCenter) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Diagnostics service is not wired in this context',
        overview: null,
        marketCache: null,
        healthCenterSummary: null,
        unmatchedTransferCount
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const sanitizedOverview = rawOverview
      ? {
          generatedAt: rawOverview.generatedAt,
          baseCurrency: rawOverview.baseCurrency,
          proxyMode: rawOverview.proxyMode,
          markets: rawOverview.markets.map((m) => ({
            market: m.market,
            label: sanitizeDiagnosticsString(m.label),
            primarySource: m.primarySource,
            fallbackSources: m.fallbackSources,
            trackedAssetCount: m.trackedAssetCount,
            watchlistCount: m.watchlistCount,
            freshCount: m.freshCount,
            staleCount: m.staleCount,
            missingCount: m.missingCount,
            lastSuccessAt: m.lastSuccessAt,
            lastSourceUsed: m.lastSourceUsed,
            status: m.status
          })),
          fxPairs: rawOverview.fxPairs.map((fx) => ({
            pair: fx.pair,
            source: fx.source,
            ...(privacy ? {} : { rateMicros: fx.rateMicros }),
            quoteAt: fx.quoteAt,
            isManual: fx.isManual,
            isStale: fx.isStale,
            status: fx.status
          })),
          intelSummary: rawOverview.intelSummary,
          agentSummary: {
            defaultProvider: rawOverview.agentSummary.defaultProvider,
            privacyMode: rawOverview.agentSummary.privacyMode,
            availableCliCount: rawOverview.agentSummary.availableCliCount
          },
          mcpSummary: {
            enabled: rawOverview.mcpSummary.enabled,
            running: rawOverview.mcpSummary.running,
            accessMode: rawOverview.mcpSummary.accessMode,
            toolCount: MCP_SUPPORTED_TOOLS.length,
            bridgeAvailable: rawOverview.mcpSummary.bridgeAvailable
          },
          dbSummary: {
            state: rawOverview.dbSummary.state,
            profile: rawOverview.dbSummary.profile,
            schemaVersion: rawOverview.dbSummary.schemaVersion,
            tableCount: rawOverview.dbSummary.tableCount,
            dbSizeBytes: rawOverview.dbSummary.dbSizeBytes,
            walSizeBytes: rawOverview.dbSummary.walSizeBytes
          }
        }
      : null

    const sanitizedCache = rawCache
      ? {
          healthy: rawCache.healthy,
          schemaVersion: rawCache.schemaVersion,
          symbolCount: rawCache.symbolCount,
          totalBars: rawCache.totalBars,
          calendarDaysCount: rawCache.calendarDaysCount,
          cacheSizeBytes: rawCache.cacheSizeBytes,
          walSizeBytes: rawCache.walSizeBytes,
          latestSyncedAt: rawCache.latestSyncedAt,
          rebuiltAt: rawCache.rebuiltAt
        }
      : null

    const sanitizedHealthCenter = rawHealthCenter
      ? {
          generatedAt: rawHealthCenter.generatedAt,
          totalActiveCount: rawHealthCenter.totalActiveCount,
          criticalCount: rawHealthCenter.criticalCount,
          warnCount: rawHealthCenter.warnCount,
          infoCount: rawHealthCenter.infoCount,
          dismissedCount: rawHealthCenter.dismissedCount,
          countsByCategory: { ...rawHealthCenter.countsByCategory },
          topIssues: rawHealthCenter.issues
            .filter((issue) => !issue.dismissed)
            .slice(0, 10)
            .map((issue) => ({
              id: issue.id,
              category: issue.category,
              severity: issue.severity,
              titleKey: issue.titleKey,
              messageKey: issue.messageKey,
              fixActionType: issue.fixAction.type,
              ...(privacy
                ? {}
                : {
                    params: Object.fromEntries(
                      Object.entries(issue.params).map(([k, v]) => [
                        k,
                        typeof v === 'string' ? sanitizeDiagnosticsString(v) : v
                      ])
                    )
                  })
            }))
        }
      : null

    const result: Record<string, unknown> = {
      mode: accessMode,
      available: true,
      overview: sanitizedOverview,
      marketCache: sanitizedCache,
      healthCenterSummary: sanitizedHealthCenter,
      unmatchedTransferCount
    }
    return privacy
      ? (stripMonetaryAndAccountFields(result) as Record<string, unknown>)
      : result
  }

  // 16. simulate_pretrade_impact: read-only pre-trade impact check (zero monetary/scaled fields in privacy_ratio_only!)
  if (toolName === 'simulate_pretrade_impact') {
    const privacy = accessMode === 'privacy_ratio_only'
    const symbol = parseRequiredSymbol(args.symbol)
    const market = parseRequiredMarket(args.market)
    const action = parsePreTradeAction(args.action)
    const plannedAmountMinor = parseOptionalPositiveInt(args.plannedAmountMinor, 'plannedAmountMinor')
    const plannedQuantityScaled = parseOptionalPositiveInt(
      args.plannedQuantityScaled,
      'plannedQuantityScaled'
    )
    const unitPriceScaled = parseOptionalPositiveInt(args.unitPriceScaled, 'unitPriceScaled')
    const tranches =
      args.tranches !== undefined && args.tranches !== null && args.tranches !== ''
        ? parseOptionalBoundedInt(args.tranches, 1, 1, 5)
        : undefined

    if (!repos.decisionWorkbenchService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Decision workbench service is not wired in this context',
        symbol: privacy ? sanitizeTickerForRatioMode(symbol, 'ASSET', 0) : symbol,
        market,
        action,
        impact: null
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    // P1-25: In privacy_ratio_only mode, NEVER feed caller-supplied minor-unit/quantity/price
    // probes into simulatePreTradeImpact (prevents binary-search oracle attacks on exact
    // investable cash or net worth). Substitute a fixed canonical portfolio-relative ratio slice
    // quantized to coarse 500 bps (5%) buckets so arbitrary minor-unit probes yield identical output.
    let effectivePlannedAmountMinor = plannedAmountMinor
    let effectivePlannedQuantityScaled = plannedQuantityScaled
    let effectiveUnitPriceScaled = unitPriceScaled
    let probeWeightBps: number | null = null
    let arbitraryAmountInputIgnored = false

    if (privacy) {
      const DEFAULT_PRIVACY_PROBE_WEIGHT_BPS = 500
      const requestedWeightBps =
        args.plannedPortfolioWeightBps !== undefined &&
        args.plannedPortfolioWeightBps !== null &&
        args.plannedPortfolioWeightBps !== ''
          ? parseOptionalBoundedInt(
              args.plannedPortfolioWeightBps,
              DEFAULT_PRIVACY_PROBE_WEIGHT_BPS,
              100,
              2500
            )
          : DEFAULT_PRIVACY_PROBE_WEIGHT_BPS
      const quantizedWeightBps = Math.min(
        2500,
        Math.max(500, Math.round(requestedWeightBps / 500) * 500)
      )
      probeWeightBps = quantizedWeightBps
      arbitraryAmountInputIgnored =
        plannedAmountMinor !== undefined ||
        plannedQuantityScaled !== undefined ||
        unitPriceScaled !== undefined

      let canonicalProbeMinor = 100_00
      try {
        const overview = repos.portfolio.getOverview({ scope, groupScopeKey })
        const basePortfolioMinor = Math.max(
          0,
          Math.trunc(overview.totalAssetsBaseMinor || overview.netWorthBaseMinor || 0)
        )
        if (basePortfolioMinor > 0) {
          canonicalProbeMinor = Math.max(
            100_00,
            Math.round((basePortfolioMinor * quantizedWeightBps) / 10_000)
          )
          const settings = repos.portfolio.getSettings()
          const normSym = symbol.trim().toUpperCase()
          const matchedAsset = repos.portfolio
            .listAssets({ includeArchived: false })
            .find((a) => a.market === market && a.symbol.trim().toUpperCase() === normSym)
          const targetCurrency = matchedAsset?.currency ?? inferCurrencyForMarket(market)
          if (targetCurrency !== settings.baseCurrency) {
            const fxMap = new Map(repos.portfolio.getFxRates().map((f) => [f.pair, f]))
            const rateToBase = resolveFxRateMicros(targetCurrency, settings.baseCurrency, fxMap)
            if (rateToBase !== null && rateToBase > 0) {
              const baseFactor = currencyMinorFactor(settings.baseCurrency)
              const targetFactor = currencyMinorFactor(targetCurrency)
              const converted = Math.round(
                ((canonicalProbeMinor / baseFactor) / (rateToBase / 1_000_000)) * targetFactor
              )
              if (Number.isFinite(converted) && converted >= 1) {
                canonicalProbeMinor = converted
              }
            }
          }
        }
      } catch {
        canonicalProbeMinor = 100_00
      }

      effectivePlannedAmountMinor = canonicalProbeMinor
      effectivePlannedQuantityScaled = undefined
      effectiveUnitPriceScaled = undefined
    }

    const impact = repos.decisionWorkbenchService.simulatePreTradeImpact(
      repos,
      {
        symbol,
        market,
        action,
        plannedAmountMinor: effectivePlannedAmountMinor,
        plannedQuantityScaled: effectivePlannedQuantityScaled,
        unitPriceScaled: effectiveUnitPriceScaled,
        tranches,
        scope,
        groupScopeKey
      },
      getAppLocale()
    )

    if (privacy) {
      const resolveSym = buildTrustedSymbolResolver(repos)
      const safeSymbol = resolveSym(null, impact.market, impact.symbol, 'ASSET', 0, symbol)
      const { sensitiveLabels, trustedNumericTickers } = collectSensitivePrivacyContext(repos, [
        impact.assetName,
        ...impact.overlapHits.map((h) => h.underlyingName),
        ...impact.overlapHits.flatMap((h) => h.sharedByFunds)
      ])

      const ci = impact.concentrationImpact
      const redacted: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        available: true,
        symbol: safeSymbol,
        market: impact.market,
        currency: impact.currency,
        action: impact.action,
        probeCalibrationMode: 'portfolio_ratio_bucket',
        probeWeightBps,
        arbitraryAmountInputIgnored,
        breachesReserveRedline: impact.cashImpact.breachesReserveRedline,
        concentrationImpact: {
          symbolWeightBeforeBps: ci.symbolWeightBeforeBps,
          symbolWeightAfterBps: ci.symbolWeightAfterBps,
          symbolWeightDeltaBps: ci.symbolWeightAfterBps - ci.symbolWeightBeforeBps,
          assetClass: ci.assetClass,
          assetClassWeightBeforeBps: ci.assetClassWeightBeforeBps,
          assetClassWeightAfterBps: ci.assetClassWeightAfterBps,
          assetClassWeightDeltaBps: ci.assetClassWeightAfterBps - ci.assetClassWeightBeforeBps,
          marketWeightBeforeBps: ci.marketWeightBeforeBps,
          marketWeightAfterBps: ci.marketWeightAfterBps,
          marketWeightDeltaBps: ci.marketWeightAfterBps - ci.marketWeightBeforeBps,
          currencyWeightBeforeBps: ci.currencyWeightBeforeBps,
          currencyWeightAfterBps: ci.currencyWeightAfterBps,
          currencyWeightDeltaBps: ci.currencyWeightAfterBps - ci.currencyWeightBeforeBps,
          maxDriftBeforeBps: ci.maxDriftBeforeBps,
          maxDriftAfterBps: ci.maxDriftAfterBps
        },
        riskFlagChanges: impact.riskFlagChanges.map((flag) => ({
          id: flag.id,
          statusBefore: flag.statusBefore,
          statusAfter: flag.statusAfter,
          metricBefore: redactPrivacyText(flag.metricBefore, sensitiveLabels, trustedNumericTickers, safeSymbol),
          metricAfter: redactPrivacyText(flag.metricAfter, sensitiveLabels, trustedNumericTickers, safeSymbol),
          escalated: flag.escalated
        })),
        overlapHits: impact.overlapHits.map((hit, idx) => ({
          underlyingSymbol: sanitizeTickerForRatioMode(hit.underlyingSymbol, 'ASSET', idx),
          existingWeightBps: hit.existingWeightBps,
          projectedWeightBps: hit.projectedWeightBps,
          deltaBps: hit.deltaBps,
          sharedFundCount: hit.sharedByFunds.length
        })),
        stressDeltas: impact.stressDeltas.map((s) => ({
          scenarioId: s.scenarioId,
          scenarioName: redactPrivacyText(s.scenarioName, sensitiveLabels, trustedNumericTickers),
          drawdownBeforeBps: s.drawdownBeforeBps,
          drawdownAfterBps: s.drawdownAfterBps,
          drawdownDeltaBps: s.drawdownAfterBps - s.drawdownBeforeBps
        })),
        technicalGuardrail: {
          available: impact.technicalGuardrail.available,
          biasMa5Pct: impact.technicalGuardrail.biasMa5Pct,
          overextendedAboveMa5: impact.technicalGuardrail.overextendedAboveMa5,
          buyZoneSignal: impact.technicalGuardrail.buyZoneSignal,
          maAlignment: impact.technicalGuardrail.maAlignment,
          recommendedTranches: impact.technicalGuardrail.recommendedTranches.map((tr) => ({
            index: tr.index,
            label: redactPrivacyText(tr.label, sensitiveLabels, trustedNumericTickers),
            weightBps:
              impact.plannedAmountMinor > 0
                ? Math.round((tr.amountMinor / impact.plannedAmountMinor) * 10_000)
                : null,
            rationale: redactPrivacyText(tr.rationale, sensitiveLabels, trustedNumericTickers)
          }))
        },
        overallVerdict: impact.overallVerdict,
        warnings: impact.warnings.map((w) =>
          redactPrivacyText(w, sensitiveLabels, trustedNumericTickers, safeSymbol)
        ),
        computedAt: impact.computedAt
      }
      return stripMonetaryAndAccountFields(redacted) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      available: true,
      impact
    }
  }

  // 17. get_quant_signals_snapshot: dimensionless Zero-LLM screener + ETF dual-momentum rotation (zero raw prices!)
  if (toolName === 'get_quant_signals_snapshot') {
    const privacy = accessMode === 'privacy_ratio_only'
    const strategyId = parseQuantStrategyId(args.strategyId)
    const limit = parseLimit(args.limit, 10, 30)
    const topN = parseLimit(args.topN, 2, 10)
    const lookbackShortDays = parseOptionalBoundedInt(args.lookbackShortDays, 20, 5, 120)
    const lookbackLongDays = parseOptionalBoundedInt(
      args.lookbackLongDays,
      60,
      Math.max(10, lookbackShortDays),
      252
    )
    const roundTripCostBps = parseOptionalBoundedInt(args.roundTripCostBps, 30, 0, 500)

    if (!repos.quantService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Quant service is not wired in this context',
        screener: null,
        etfRotation: null
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const locale = getAppLocale()
    const screener = repos.quantService.screenUniverse(repos, { strategyId, limit }, locale)
    const etfRotation = repos.quantService.computeEtfRotation(
      repos,
      { lookbackShortDays, lookbackLongDays, topN, roundTripCostBps },
      locale
    )

    if (privacy) {
      const resolveSym = buildTrustedSymbolResolver(repos)
      const resolveQuantSymbol = (
        market: Market,
        rawSym: string,
        prefix: string,
        idx: number
      ): string => {
        const upper = rawSym.trim().toUpperCase()
        if (BUILTIN_QUANT_TICKER_SET.has(upper)) return upper
        return resolveSym(null, market, rawSym, prefix, idx)
      }
      const { sensitiveLabels, trustedNumericTickers } = collectSensitivePrivacyContext(repos, [
        ...screener.items.map((item) => item.name),
        ...etfRotation.candidates.map((c) => c.name)
      ])

      const safeSymbolMap = new Map<string, string>()
      const redactedCandidates = etfRotation.candidates.map((c, idx) => {
        const safeSym = resolveQuantSymbol(c.market, c.symbol, 'ETF', idx)
        safeSymbolMap.set(c.symbol, safeSym)
        return {
          symbol: safeSym,
          market: c.market,
          isHeld: c.isHeld,
          shortReturnBps: c.shortReturnBps,
          longReturnBps: c.longReturnBps,
          compositeScoreBps: c.compositeScoreBps,
          absMomentumPass: c.absMomentumPass,
          annualizedVolBps: c.annualizedVolBps,
          targetWeightBps: c.targetWeightBps,
          currentWeightBps: c.currentWeightBps,
          rank: c.rank,
          barCount: c.barCount,
          asOfDate: c.asOfDate
        }
      })

      const redacted: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        available: true,
        screener: {
          strategyId: screener.strategyId,
          universeCount: screener.universeCount,
          qualifiedCount: screener.qualifiedCount,
          insufficientDataCount: screener.insufficientDataCount,
          computedAt: screener.computedAt,
          items: screener.items.map((item, idx) => ({
            symbol: resolveQuantSymbol(item.market, item.symbol, 'QUANT', idx),
            market: item.market,
            sourceBucket: item.sourceBucket,
            score: item.score,
            rank: item.rank,
            factorScores: item.factorScores,
            metrics: item.metrics,
            whySelected: item.whySelected.map((s) =>
              redactPrivacyText(s, sensitiveLabels, trustedNumericTickers)
            ),
            whyCaution: item.whyCaution.map((s) =>
              redactPrivacyText(s, sensitiveLabels, trustedNumericTickers)
            ),
            barCount: item.barCount,
            asOfDate: item.asOfDate
          }))
        },
        etfRotation: {
          regimeMode: etfRotation.regimeMode,
          topN: etfRotation.topN,
          lookbackShortDays: etfRotation.lookbackShortDays,
          lookbackLongDays: etfRotation.lookbackLongDays,
          absMomentumThresholdBps: etfRotation.absMomentumThresholdBps,
          roundTripCostBps: etfRotation.roundTripCostBps,
          recommendedSymbols: etfRotation.recommendedSymbols.map(
            (sym, idx) => safeSymbolMap.get(sym) ?? sanitizeTickerForRatioMode(sym, 'ASSET', idx)
          ),
          estimatedTurnoverBps: etfRotation.estimatedTurnoverBps,
          estimatedSwitchCostBps: etfRotation.estimatedSwitchCostBps,
          netExpectedEdgeNote: redactPrivacyText(
            etfRotation.netExpectedEdgeNote,
            sensitiveLabels,
            trustedNumericTickers
          ),
          candidates: redactedCandidates,
          computedAt: etfRotation.computedAt
        }
      }
      return stripMonetaryAndAccountFields(redacted) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      available: true,
      screener,
      etfRotation
    }
  }

  // 18. get_trading_behavior_summary: post-trade outcomes + allowlisted emotion/strategy matrix (strips fees & free-text notes!)
  if (toolName === 'get_trading_behavior_summary') {
    const privacy = accessMode === 'privacy_ratio_only'
    const fromDate = parseOptionalIsoDate(args.fromDate, 'fromDate')
    const toDate = parseOptionalIsoDate(args.toDate, 'toDate')

    if (!repos.decisionWorkbenchService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Decision workbench service is not wired in this context',
        review: null
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const review = repos.decisionWorkbenchService.getTradingBehaviorReview(
      repos,
      { scope, groupScopeKey, fromDate, toDate },
      getAppLocale()
    )

    if (privacy) {
      const { sanitizedCells, unallowlistedTags } = aggregateAllowlistedBehaviorTagMatrix(
        review.tagMatrix
      )
      const { sensitiveLabels, trustedNumericTickers } = collectSensitivePrivacyContext(
        repos,
        unallowlistedTags
      )

      const redacted: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        available: true,
        asOfDate: review.asOfDate,
        scope: review.scope,
        buyOutcomes: review.buyOutcomes,
        sellRegretOutcomes: review.sellRegretOutcomes,
        tagMatrix: sanitizedCells,
        frictionAudit: {
          totalTrades: review.frictionAudit.totalTrades,
          buyCount: review.frictionAudit.buyCount,
          sellCount: review.frictionAudit.sellCount,
          journalCoveragePct: review.frictionAudit.journalCoveragePct,
          feeDragBps: review.frictionAudit.feeDragBps,
          chaseBuyRatioPct: review.frictionAudit.chaseBuyRatioPct,
          soldEarlyRatioPct: review.frictionAudit.soldEarlyRatioPct,
          avgHoldingDaysEstimate: review.frictionAudit.avgHoldingDaysEstimate
        },
        topInsights: review.topInsights.map((line) =>
          redactPrivacyText(line, sensitiveLabels, trustedNumericTickers)
        ),
        computedAt: review.computedAt
      }
      return stripMonetaryAndAccountFields(redacted) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      available: true,
      review
    }
  }

  // 19. get_chip_distribution: deterministic CYQ chip distribution (strips ALL raw prices & bins in privacy_ratio_only!)
  if (toolName === 'get_chip_distribution') {
    const privacy = accessMode === 'privacy_ratio_only'
    const symbol = parseRequiredSymbol(args.symbol)
    const market = parseRequiredMarket(args.market)
    const adjMode = parseAdjMode(args.adjMode)
    const bucketCount =
      args.bucketCount !== undefined && args.bucketCount !== null && args.bucketCount !== ''
        ? parseOptionalBoundedInt(args.bucketCount, 60, 12, 120)
        : undefined

    if (!repos.shortTermDataService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Short-term CYQ chip distribution service is not wired in this context',
        symbol: privacy ? sanitizeTickerForRatioMode(symbol, 'ASSET', 0) : symbol,
        market,
        adjMode,
        chipState: 'insufficient',
        barCount: 0,
        asOfDate: null
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const cyq = repos.shortTermDataService.getChipDistribution({
      symbol,
      market,
      adjMode,
      bucketCount
    })

    if (privacy) {
      const safeSymbol = sanitizeTickerForRatioMode(cyq.symbol, 'ASSET', 0)
      const redacted: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        available: true,
        symbol: safeSymbol,
        market: cyq.market,
        adjMode,
        asOfDate: cyq.asOfDate,
        winnerRatioPct: cyq.winnerRatioPct,
        concentration90Pct: cyq.concentration90Pct,
        concentration70Pct: cyq.concentration70Pct,
        chipState: cyq.chipState,
        barCount: cyq.barCount
      }
      return stripMonetaryAndAccountFields(redacted) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      available: true,
      adjMode,
      ...cyq
    }
  }

  // 20. get_short_term_sentiment: read-only cached A-share short-term emotion cycle & board ladder summary (zero personal account fields!)
  if (toolName === 'get_short_term_sentiment') {
    const privacy = accessMode === 'privacy_ratio_only'
    if (!repos.shortTermDataService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Short-term sentiment service is not wired in this context',
        cached: false,
        emotionPhase: 'insufficient',
        emotionScore: 0
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const snap = repos.shortTermDataService.getCachedSentiment()
    if (!snap) {
      const uncached: Record<string, unknown> = {
        mode: accessMode,
        available: true,
        cached: false,
        emotionPhase: 'insufficient',
        emotionScore: 0,
        limitUpCount: 0,
        brokenBoardCount: 0,
        limitDownCount: 0,
        sealRatePct: null,
        brokenBoardRatePct: null,
        maxConsecutiveBoards: 0,
        spaceDragon: null,
        topThemes: [],
        boardLadderSummary: [],
        dragonTigerCount: 0
      }
      return privacy
        ? (stripMonetaryAndAccountFields(uncached) as Record<string, unknown>)
        : uncached
    }

    const spaceDragonSummary = snap.spaceDragon
      ? {
          symbol: snap.spaceDragon.symbol,
          name: snap.spaceDragon.name,
          market: snap.spaceDragon.market,
          consecutiveBoards: snap.spaceDragon.consecutiveBoards,
          changePct: snap.spaceDragon.changePct,
          firstSealTime: snap.spaceDragon.firstSealTime,
          reopenCount: snap.spaceDragon.reopenCount,
          industryOrTheme: snap.spaceDragon.industryOrTheme,
          ...(privacy
            ? {}
            : {
                latestPrice: snap.spaceDragon.latestPrice,
                sealedAmountYuan: snap.spaceDragon.sealedAmountYuan
              })
        }
      : null

    const boardLadderSummary = snap.boardLadder.slice(0, 6).map((tier) => ({
      boards: tier.boards,
      count: tier.count,
      leaders: tier.stocks.slice(0, 5).map((s) => ({
        symbol: s.symbol,
        name: s.name,
        consecutiveBoards: s.consecutiveBoards,
        changePct: s.changePct,
        firstSealTime: s.firstSealTime,
        reopenCount: s.reopenCount,
        industryOrTheme: s.industryOrTheme,
        ...(privacy
          ? {}
          : {
              latestPrice: s.latestPrice,
              sealedAmountYuan: s.sealedAmountYuan
            })
      }))
    }))

    const payload: Record<string, unknown> = {
      mode: accessMode,
      available: true,
      cached: true,
      tradeDate: snap.tradeDate,
      source: snap.source,
      offlineFallback: snap.offlineFallback,
      emotionPhase: snap.emotionPhase,
      emotionScore: snap.emotionScore,
      limitUpCount: snap.limitUpCount,
      brokenBoardCount: snap.brokenBoardCount,
      limitDownCount: snap.limitDownCount,
      sealRatePct: snap.sealRatePct,
      brokenBoardRatePct: snap.brokenBoardRatePct,
      maxConsecutiveBoards: snap.maxConsecutiveBoards,
      spaceDragon: spaceDragonSummary,
      topThemes: snap.topThemes.slice(0, 6),
      boardLadderSummary,
      dragonTigerCount: snap.dragonTigerList.length,
      riskDisciplineNote: snap.riskDisciplineNote,
      disclaimer: snap.disclaimer,
      fetchedAt: snap.fetchedAt
    }

    if (privacy) {
      return stripMonetaryAndAccountFields(payload) as Record<string, unknown>
    }
    return payload
  }

  // 21. get_fundamentals_snapshot: read-only public valuation snapshot (ratios preserved, market caps/names redacted in privacy_ratio_only!)
  if (toolName === 'get_fundamentals_snapshot') {
    const privacy = accessMode === 'privacy_ratio_only'
    const symbol = parseRequiredSymbol(args.symbol)
    const market = parseRequiredMarket(args.market)
    if (args.forceRefresh !== undefined && typeof args.forceRefresh !== 'boolean') {
      throw new TypeError('forceRefresh must be a boolean')
    }
    const forceRefresh = args.forceRefresh === true

    if (!repos.fundamentalsMacroService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Fundamentals service is not wired in this context',
        symbol: privacy ? sanitizeTickerForRatioMode(symbol, 'ASSET', 0) : symbol,
        market,
        ...(privacy ? {} : { name: null }),
        currency: null,
        peTtm: null,
        pbRatio: null,
        dividendYieldPct: null,
        roePct: null,
        totalMarketCap: null,
        floatMarketCap: null,
        valuationBand: 'unavailable',
        source: null,
        offlineFallback: true,
        fetchedAt: ctx.nowProvider().toISOString()
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const snap: FundamentalsSnapshotRecord =
      await repos.fundamentalsMacroService.getFundamentalsSnapshot({
        symbol,
        market,
        forceRefresh
      })

    if (privacy) {
      const safeSymbol = sanitizeTickerForRatioMode(snap.symbol, 'ASSET', 0)
      const redacted: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        available: true,
        symbol: safeSymbol,
        market: snap.market,
        currency: snap.currency,
        peTtm: snap.peTtm,
        pbRatio: snap.pbRatio,
        dividendYieldPct: snap.dividendYieldPct,
        roePct: snap.roePct,
        totalMarketCap: null,
        floatMarketCap: null,
        valuationBand: snap.valuationBand,
        source: snap.source,
        offlineFallback: snap.offlineFallback,
        fetchedAt: snap.fetchedAt
      }
      return stripMonetaryAndAccountFields(redacted) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      available: true,
      symbol: snap.symbol,
      market: snap.market,
      name: snap.name,
      currency: snap.currency,
      peTtm: snap.peTtm,
      pbRatio: snap.pbRatio,
      dividendYieldPct: snap.dividendYieldPct,
      roePct: snap.roePct,
      totalMarketCap: snap.totalMarketCap,
      floatMarketCap: snap.floatMarketCap,
      valuationBand: snap.valuationBand,
      source: snap.source,
      offlineFallback: snap.offlineFallback,
      fetchedAt: snap.fetchedAt
    }
  }

  // 22. get_symbol_catalysts: read-only public announcements & regulatory filings (zero PII, allowed in all 3 modes)
  if (toolName === 'get_symbol_catalysts') {
    const privacy = accessMode === 'privacy_ratio_only'
    const symbol = parseRequiredSymbol(args.symbol)
    const market = parseRequiredMarket(args.market)
    if (args.forceRefresh !== undefined && typeof args.forceRefresh !== 'boolean') {
      throw new TypeError('forceRefresh must be a boolean')
    }
    if (
      args.limit !== undefined &&
      (typeof args.limit !== 'number' ||
        !Number.isInteger(args.limit) ||
        args.limit < 1 ||
        args.limit > 50)
    ) {
      throw new TypeError('limit must be an integer between 1 and 50')
    }
    const forceRefresh = args.forceRefresh === true
    const limit = typeof args.limit === 'number' ? args.limit : 10

    if (!repos.symbolCatalystService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        symbol: privacy ? sanitizeTickerForRatioMode(symbol, 'ASSET', 0) : symbol,
        market,
        status: 'source_failed',
        items: [],
        sourcesTried: [],
        degradedReason: 'Symbol catalyst service is not wired in this context',
        fetchedAt: ctx.nowProvider().toISOString()
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const catalysts: SymbolCatalystResponse =
      await repos.symbolCatalystService.getSymbolCatalysts({
        symbol,
        market,
        limit,
        forceRefresh
      })

    const publicItems = catalysts.items.slice(0, limit).map((item) => ({
      id: item.id,
      title: item.title,
      publishedAt: item.publishedAt,
      source: item.source,
      category: item.category,
      url: item.url,
      ...(item.summary !== undefined ? { summary: item.summary } : {}),
      ...(item.sentimentHint !== undefined ? { sentimentHint: item.sentimentHint } : {})
    }))

    const payload: Record<string, unknown> = {
      mode: accessMode,
      available: true,
      symbol: privacy ? sanitizeTickerForRatioMode(catalysts.symbol, 'ASSET', 0) : catalysts.symbol,
      market: catalysts.market,
      status: catalysts.status,
      items: publicItems,
      sourcesTried: [...catalysts.sourcesTried],
      degradedReason: catalysts.degradedReason,
      fetchedAt: catalysts.fetchedAt,
      ...(catalysts.catalystSentimentSummary
        ? { catalystSentimentSummary: catalysts.catalystSentimentSummary }
        : {})
    }

    return privacy
      ? (stripMonetaryAndAccountFields(payload) as Record<string, unknown>)
      : payload
  }

  // 23. get_annual_attribution: read-only annual portfolio attribution, FX breakdown, FIFO realized tax P&L,
  //     US 30-day wash sale flags & rebalance execution progress (allowed in all 3 access modes;
  //     strictly strips ALL monetary minor amounts & quantities in privacy_ratio_only via stripMonetaryAndAccountFields!)
  if (toolName === 'get_annual_attribution') {
    const privacy = accessMode === 'privacy_ratio_only'
    let period: AnnualAttributionPeriod | undefined
    if (args.period !== undefined) {
      if (args.period === 'trailing_12m' || args.period === 'all_time') {
        period = args.period
      } else if (
        typeof args.period === 'number' &&
        Number.isInteger(args.period) &&
        args.period >= 1970 &&
        args.period <= 2100
      ) {
        period = args.period
      } else {
        throw new TypeError(
          'period must be a calendar year integer (1970..2100), "trailing_12m", or "all_time"'
        )
      }
    }

    let usDividendWithholdingRateBps: number | undefined
    if (args.usDividendWithholdingRateBps !== undefined) {
      if (
        typeof args.usDividendWithholdingRateBps !== 'number' ||
        !Number.isInteger(args.usDividendWithholdingRateBps) ||
        args.usDividendWithholdingRateBps < 0 ||
        args.usDividendWithholdingRateBps > 5000
      ) {
        throw new TypeError('usDividendWithholdingRateBps must be an integer between 0 and 5000')
      }
      usDividendWithholdingRateBps = args.usDividendWithholdingRateBps
    }

    let rebalanceLookbackDays: number | undefined
    if (args.rebalanceLookbackDays !== undefined) {
      if (
        typeof args.rebalanceLookbackDays !== 'number' ||
        !Number.isInteger(args.rebalanceLookbackDays) ||
        args.rebalanceLookbackDays < 1 ||
        args.rebalanceLookbackDays > 365
      ) {
        throw new TypeError('rebalanceLookbackDays must be an integer between 1 and 365')
      }
      rebalanceLookbackDays = args.rebalanceLookbackDays
    }

    const report = repos.portfolio.getAnnualAttribution(
      {
        scope,
        groupScopeKey,
        ...(period !== undefined ? { period } : {}),
        ...(usDividendWithholdingRateBps !== undefined ? { usDividendWithholdingRateBps } : {}),
        ...(rebalanceLookbackDays !== undefined ? { rebalanceLookbackDays } : {})
      },
      getAppLocale()
    )

    if (privacy) {
      const { sensitiveLabels, trustedNumericTickers } = collectSensitivePrivacyContext(repos)
      const { closedLots: _omittedClosedLots, ...redactedRealizedPnl } = report.realizedPnl
      const redactedRebalanceProgress = report.rebalanceProgress
        ? {
            ...report.rebalanceProgress,
            buckets: report.rebalanceProgress.buckets.map((b) => ({
              ...b,
              label: redactPrivacyText(b.label, sensitiveLabels, trustedNumericTickers)
            }))
          }
        : undefined
      const rawPrivacyPayload: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        scope,
        ...report,
        realizedPnl: redactedRealizedPnl,
        ...(redactedRebalanceProgress ? { rebalanceProgress: redactedRebalanceProgress } : {})
      }
      return stripMonetaryAndAccountFields(rawPrivacyPayload) as Record<string, unknown>
    }

    return {
      mode: accessMode,
      scope,
      groupScopeKey,
      ...report
    }
  }

  // 24. get_cross_asset_context: read-only public cross-asset macro regime, 6 factor signals,
  //     bilingual transmission summary, and optional fail-open market newsflash (zero PII, allowed in all 3 modes).
  if (toolName === 'get_cross_asset_context') {
    const privacy = accessMode === 'privacy_ratio_only'
    const locale = getAppLocale()
    const market = parseOptionalMarket(args.market)

    let sector: string | null = null
    if (args.sector !== undefined) {
      if (typeof args.sector !== 'string' || args.sector.trim().length === 0 || args.sector.trim().length > 80) {
        throw new TypeError('sector must be a non-empty string up to 80 characters')
      }
      sector = args.sector.trim()
    }

    let assetClass: AssetClass | null = null
    if (args.assetClass !== undefined) {
      if (
        typeof args.assetClass !== 'string' ||
        !(ASSET_CLASSES as readonly string[]).includes(args.assetClass)
      ) {
        throw new TypeError(`assetClass must be one of: ${ASSET_CLASSES.join(', ')}`)
      }
      assetClass = args.assetClass as AssetClass
    }

    if (args.forceRefresh !== undefined && typeof args.forceRefresh !== 'boolean') {
      throw new TypeError('forceRefresh must be a boolean')
    }
    if (args.includeNewsflash !== undefined && typeof args.includeNewsflash !== 'boolean') {
      throw new TypeError('includeNewsflash must be a boolean')
    }

    let newsflashScope: MarketNewsflashScope = 'all'
    if (args.newsflashScope !== undefined) {
      if (
        args.newsflashScope !== 'all' &&
        args.newsflashScope !== 'cn' &&
        args.newsflashScope !== 'global'
      ) {
        throw new TypeError('newsflashScope must be "all", "cn", or "global"')
      }
      newsflashScope = args.newsflashScope
    }

    let newsflashLimit = 10
    if (args.newsflashLimit !== undefined) {
      if (
        typeof args.newsflashLimit !== 'number' ||
        !Number.isInteger(args.newsflashLimit) ||
        args.newsflashLimit < 1 ||
        args.newsflashLimit > 50
      ) {
        throw new TypeError('newsflashLimit must be an integer between 1 and 50')
      }
      newsflashLimit = args.newsflashLimit
    }

    const forceRefresh = args.forceRefresh === true
    const includeNewsflash = args.includeNewsflash === true

    let macroSnapshot: MacroRiskIndicatorsSnapshot | null = null
    const macroSvc = repos.fundamentalsMacroService
    if (macroSvc) {
      if (forceRefresh && typeof macroSvc.getMacroRiskIndicators === 'function') {
        try {
          macroSnapshot = await macroSvc.getMacroRiskIndicators({ forceRefresh: true }, locale)
        } catch {
          macroSnapshot = macroSvc.getCachedMacroRiskIndicators?.(locale, { allowStale: true }) ?? null
        }
      } else {
        macroSnapshot = macroSvc.getCachedMacroRiskIndicators?.(locale) ?? null
        if (!macroSnapshot && typeof macroSvc.getMacroRiskIndicators === 'function') {
          try {
            macroSnapshot = await macroSvc.getMacroRiskIndicators({ forceRefresh: false }, locale)
          } catch {
            macroSnapshot =
              macroSvc.getCachedMacroRiskIndicators?.(locale, { allowStale: true }) ?? null
          }
        }
      }
    }

    let marketRegimeSnapshot: MarketRegimeSnapshot | null = null
    if (repos.ohlcvService) {
      try {
        const fallbackPts =
          typeof repos.portfolio.getBenchmarkPointsMapForRegime === 'function'
            ? repos.portfolio.getBenchmarkPointsMapForRegime()
            : undefined
        marketRegimeSnapshot = repos.ohlcvService.getMarketRegimeSnapshot(locale, fallbackPts)
      } catch {
        marketRegimeSnapshot = null
      }
    }

    const crossAsset = buildCrossAssetContextPure({
      asOfDate: ctx.nowProvider().toISOString().slice(0, 10),
      macroSnapshot,
      marketRegimeSnapshot,
      market: market ?? null,
      sector,
      assetClass
    })

    let marketNewsflash: MarketNewsflashItem[] | undefined
    if (includeNewsflash) {
      const catSvc = repos.symbolCatalystService
      if (catSvc) {
        try {
          const cachedNews =
            !forceRefresh ? catSvc.getCachedMarketNewsflash?.(newsflashScope) ?? null : null
          if (cachedNews && cachedNews.status !== 'source_failed') {
            marketNewsflash = cachedNews.items.slice(0, newsflashLimit).map((item) => ({
              id: item.id,
              title: item.title,
              ...(item.summary !== undefined ? { summary: item.summary } : {}),
              publishedAt: item.publishedAt,
              source: item.source,
              region: item.region,
              url: item.url,
              category: item.category,
              sentimentHint: item.sentimentHint,
              ...(item.important !== undefined ? { important: item.important } : {})
            }))
          } else if (typeof catSvc.getMarketNewsflash === 'function') {
            const liveNews = await catSvc.getMarketNewsflash({
              scope: newsflashScope,
              limit: newsflashLimit,
              forceRefresh
            })
            marketNewsflash = liveNews.items.slice(0, newsflashLimit).map((item) => ({
              id: item.id,
              title: item.title,
              ...(item.summary !== undefined ? { summary: item.summary } : {}),
              publishedAt: item.publishedAt,
              source: item.source,
              region: item.region,
              url: item.url,
              category: item.category,
              sentimentHint: item.sentimentHint,
              ...(item.important !== undefined ? { important: item.important } : {})
            }))
          } else {
            marketNewsflash = []
          }
        } catch {
          marketNewsflash = []
        }
      } else {
        marketNewsflash = []
      }
    }

    const payload: Record<string, unknown> = {
      mode: accessMode,
      available: crossAsset.macroRegime !== 'unavailable',
      ...crossAsset,
      ...(marketNewsflash !== undefined ? { marketNewsflash } : {})
    }

    return privacy
      ? (stripMonetaryAndAccountFields(payload) as Record<string, unknown>)
      : payload
  }

  // 25. parse_nl_bookkeeping_drafts: deterministic zero-network NL bookkeeping parser (read-only)
  if (toolName === 'parse_nl_bookkeeping_drafts') {
    const privacy = accessMode === 'privacy_ratio_only'
    const rawText = typeof args.rawText === 'string' ? args.rawText : ''
    if (!rawText.trim() || rawText.length > 8000) {
      throw new Error('rawText must be a non-empty string up to 8000 characters')
    }
    const refDate =
      parseOptionalIsoDate(args.referenceDate, 'referenceDate') ??
      ctx.nowProvider().toISOString().slice(0, 10)
    const settings = repos.portfolio.getSettings()
    const parsed = parseNaturalLanguageActions(rawText, {
      referenceDate: refDate,
      defaultCurrency: settings.baseCurrency,
      // Under privacy_ratio_only, NEVER expose local user account/asset names to caller
      accounts: privacy ? [] : repos.portfolio.listAccounts({ includeArchived: false }),
      assets: privacy ? [] : repos.portfolio.listAssets({ includeArchived: false })
    })
    const payload: Record<string, unknown> = {
      mode: accessMode,
      referenceDate: refDate,
      draftCount: parsed.drafts.length,
      drafts: privacy
        ? parsed.drafts.map((d) => ({
            id: d.id,
            kind: d.kind,
            confidence: d.confidence,
            eventDate: d.eventDate,
            side: d.side ?? null,
            symbol: d.symbol ?? null,
            market: d.market ?? null,
            currency: d.currency,
            alertDirection: d.alertDirection ?? null,
            sipFrequency: d.sipFrequency ?? null,
            goalCategory: d.goalCategory ?? null,
            warnings: d.warnings
          }))
        : parsed.drafts,
      warnings: parsed.warnings,
      unmatchedCount: parsed.unmatchedLines.length
    }
    return privacy
      ? (stripMonetaryAndAccountFields(payload) as Record<string, unknown>)
      : payload
  }

  // 26. get_portfolio_xray: 8-check Portfolio X-Ray health score and diagnostic checklist
  if (toolName === 'get_portfolio_xray') {
    const privacy = accessMode === 'privacy_ratio_only'
    const asOfDate = ctx.nowProvider().toISOString().slice(0, 10)
    if (repos.wealthPlanner && typeof repos.wealthPlanner.getPortfolioXray === 'function') {
      const xray = repos.wealthPlanner.getPortfolioXray({ scope, groupScopeKey, asOfDate })
      const payload: Record<string, unknown> = {
        mode: accessMode,
        scope,
        groupScopeKey,
        asOfDate,
        score: xray.score,
        passCount: xray.passCount,
        warnCount: xray.warnCount,
        failCount: xray.failCount,
        checks: privacy
          ? xray.checks.map((c) => ({
              id: c.id,
              status: c.status,
              actionView: c.actionView,
              actionTab: c.actionTab ?? null
            }))
          : xray.checks
      }
      return privacy
        ? (stripMonetaryAndAccountFields(payload) as Record<string, unknown>)
        : payload
    }
    // Minimal deterministic fallback when wealthPlanner repo is not wired in isolated mocks
    const risk = repos.portfolio.getRiskExposure({ scope, groupScopeKey })
    const safeRisk = privacy ? sanitizeRiskExposureForRatioMode(risk) : risk
    const failCount = safeRisk.flags.filter((f) => f.status === 'alert').length
    const warnCount = safeRisk.flags.filter((f) => f.status === 'warning').length
    const passCount = safeRisk.flags.filter((f) => f.status === 'normal').length
    const score = Math.max(0, Math.min(100, 100 - failCount * 20 - warnCount * 10))
    const fallbackPayload: Record<string, unknown> = {
      mode: accessMode,
      scope,
      groupScopeKey,
      asOfDate,
      score,
      passCount,
      warnCount,
      failCount,
      checks: safeRisk.flags.map((f) => ({
        id: f.id,
        status: f.status === 'alert' ? 'fail' : f.status === 'warning' ? 'warn' : 'pass',
        actionView: 'rebalance',
        actionTab: 'xray'
      }))
    }
    return privacy
      ? (stripMonetaryAndAccountFields(fallbackPayload) as Record<string, unknown>)
      : fallbackPayload
  }

  // 27. get_broker_live_status: sanitized IBKR Flex + Client Portal + Schwab connection status (ZERO secrets/tokens!)
  if (toolName === 'get_broker_live_status') {
    const privacy = accessMode === 'privacy_ratio_only'
    const providerFilter = parseOptionalBrokerProvider(args.provider)
    if (!repos.brokerLiveHubService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        planAEnforced: true,
        reason: 'Broker live hub service is not wired in this context',
        providers: []
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const cfg = repos.brokerLiveHubService.getBrokerLiveConfig()
    const filteredProviders = providerFilter
      ? cfg.providers.filter((p) => p.provider === providerFilter)
      : cfg.providers

    const payload: Record<string, unknown> = {
      mode: accessMode,
      available: true,
      brokerMode: cfg.mode,
      planAEnforced: true,
      approvalTtlSeconds: cfg.approvalTtlSeconds,
      ibkrFlex: {
        configured: cfg.ibkrFlexConfigured,
        hasQueryId: Boolean(cfg.ibkrFlexQueryId),
        ...(privacy ? {} : { queryId: cfg.ibkrFlexQueryId })
      },
      ibkrClientPortal: {
        enabled: cfg.ibkrGateway.enabled,
        loopbackConfigured: Boolean(cfg.ibkrGateway.baseUrl),
        ...(privacy
          ? {}
          : {
              baseUrl: cfg.ibkrGateway.baseUrl,
              defaultAccountId: cfg.ibkrGateway.defaultAccountId
            }),
        authState: cfg.ibkrGateway.lastAuthState,
        lastConnectedAt: cfg.ibkrGateway.lastConnectedAt,
        lastTickleAt: cfg.ibkrGateway.lastTickleAt,
        lastError: cfg.ibkrGateway.lastError
          ? sanitizeDiagnosticsString(cfg.ibkrGateway.lastError)
          : null
      },
      schwab: {
        configured: cfg.schwabConfigured,
        hasAccountHash: cfg.schwabHasAccountHash,
        oauthExpiresAt: cfg.schwabTokenExpiresAt
      },
      providers: filteredProviders.map((p) => sanitizeBrokerProviderChannelStatus(p, privacy))
    }

    const sanitized = stripBrokerSecretsDeep(payload) as Record<string, unknown>
    return privacy
      ? (stripMonetaryAndAccountFields(sanitized) as Record<string, unknown>)
      : sanitized
  }

  // 28. get_broker_live_positions_and_analytics: combined IBKR + Schwab live positions, margin, overlap, options DTE & ledger diff
  if (toolName === 'get_broker_live_positions_and_analytics') {
    const privacy = accessMode === 'privacy_ratio_only'
    const providers = parseOptionalBrokerProviders(args.providers)
    const includeLocalLedgerDiff =
      args.includeLocalLedgerDiff !== undefined ? Boolean(args.includeLocalLedgerDiff) : true
    const forceRefresh = args.forceRefresh === true

    if (!repos.brokerLiveHubService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Broker live hub service is not wired in this context',
        accounts: [],
        positions: [],
        optionPositions: [],
        analytics: null,
        overlap: [],
        optionsDte: [],
        ledgerDiff: []
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const snap = await repos.brokerLiveHubService.getBrokerLiveSnapshot({
      ...(providers ? { providers } : {}),
      includeLocalLedgerDiff,
      forceRefresh
    })

    if (privacy) {
      const { sensitiveLabels, trustedNumericTickers } = collectSensitivePrivacyContext(repos, [
        ...snap.accounts.map((a) => a.accountAlias),
        ...snap.accounts.map((a) => a.accountId),
        ...snap.positions.map((p) => p.name)
      ])
      const redactSym = (sym: string, prefix: 'ASSET' | 'ITEM', idx: number): string =>
        sanitizeTickerForRatioMode(sym, prefix, idx)

      const redactedOverlaps = (snap.analytics.overlaps ?? snap.overlap ?? []).map((ov, idx) => ({
        symbol: redactSym(ov.symbol, 'ASSET', idx),
        currency: ov.currency,
        providers: [...ov.providers],
        brokerCount: ov.providers.length,
        combinedWeightPct: ov.combinedWeightPct,
        concentrationRisk: ov.concentrationRisk
      }))
      const redactedOptionsDte = (snap.analytics.optionsDteBuckets ?? snap.optionsDte ?? []).map(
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
      const redactedLedgerDiff = (snap.analytics.ledgerDiff ?? snap.ledgerDiff ?? []).map(
        (d, idx) => ({
          symbol: redactSym(d.symbol, 'ASSET', idx),
          market: d.market,
          currency: d.currency,
          providers: [...d.providers],
          status: d.status
        })
      )
      const redactedContributors = (
        items: typeof snap.analytics.topPnlContributors,
        prefix: 'ASSET' | 'ITEM'
      ) =>
        items.map((c, idx) => ({
          symbol: redactSym(c.symbol, prefix, idx),
          providers: [...c.providers],
          unrealizedPnlPct: c.unrealizedPnlPct,
          weightPct: c.weightPct
        }))

      const redactedPayload: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        available: true,
        brokerMode: snap.mode,
        fetchedAt: snap.fetchedAt,
        baseCurrency: snap.baseCurrency,
        providerStatuses: snap.providerStatuses.map((p) =>
          sanitizeBrokerProviderChannelStatus(p, true)
        ),
        accounts: snap.accounts.map((a) => ({
          provider: a.provider,
          accountType: a.accountType,
          currency: a.currency,
          marginUtilizationPct: a.marginUtilizationPct,
          updatedAt: a.updatedAt
        })),
        positions: snap.positions.map((p, idx) => ({
          provider: p.provider,
          symbol: redactSym(p.symbol, 'ASSET', idx),
          market: p.market,
          assetClass: p.assetClass,
          sector: p.sector,
          currency: p.currency,
          unrealizedPnlPct: p.unrealizedPnlPct,
          weightPct: p.weightPct,
          isOption: p.isOption
        })),
        optionPositions: snap.optionPositions.map((o, idx) => ({
          provider: o.provider,
          underlyingSymbol: redactSym(o.underlyingSymbol, 'ASSET', idx),
          putCall: o.putCall,
          side: o.side,
          expirationDate: o.expirationDate,
          dteDays: o.dteDays,
          dteBucket: o.dteBucket,
          currency: o.currency,
          delta: o.delta,
          gamma: o.gamma,
          theta: o.theta,
          vega: o.vega,
          impliedVolatility: o.impliedVolatility,
          ...(o.strategyHint ? { strategyHint: o.strategyHint } : {})
        })),
        analytics: {
          baseCurrency: snap.analytics.baseCurrency,
          combinedMarginUtilizationPct: snap.analytics.combinedMarginUtilizationPct,
          totalPositionCount: snap.analytics.totalPositionCount,
          totalOptionPositionCount: snap.analytics.totalOptionPositionCount,
          crossBrokerOverlapCount: snap.analytics.crossBrokerOverlapCount,
          byBroker: snap.analytics.byBroker.map((b) => ({
            provider: b.provider,
            label: b.label,
            accountCount: b.accountCount,
            positionCount: b.positionCount,
            marginUtilizationPct: b.marginUtilizationPct,
            sharePct: b.sharePct
          })),
          byCurrency: snap.analytics.byCurrency.map((s) => ({
            key: s.key,
            label: s.label,
            weightPct: s.weightPct,
            count: s.count
          })),
          byAssetClass: snap.analytics.byAssetClass.map((s) => ({
            key: s.key,
            label: s.label,
            weightPct: s.weightPct,
            count: s.count
          })),
          bySector: snap.analytics.bySector.map((s) => ({
            key: s.key,
            label: s.label,
            weightPct: s.weightPct,
            count: s.count
          })),
          topPnlContributors: redactedContributors(snap.analytics.topPnlContributors, 'ASSET'),
          topPnlGainers: redactedContributors(snap.analytics.topPnlGainers, 'ASSET'),
          topPnlLosers: redactedContributors(snap.analytics.topPnlLosers, 'ASSET'),
          overlaps: redactedOverlaps,
          optionsDteBuckets: redactedOptionsDte,
          ledgerDiff: redactedLedgerDiff,
          ledgerDiffSummary: { ...snap.analytics.ledgerDiffSummary }
        },
        overlap: redactedOverlaps,
        optionsDte: redactedOptionsDte,
        ledgerDiff: redactedLedgerDiff,
        warnings: snap.warnings.map((w) =>
          redactPrivacyText(w, sensitiveLabels, trustedNumericTickers)
        )
      }
      return stripBrokerSecretsDeep(
        stripMonetaryAndAccountFields(redactedPayload)
      ) as Record<string, unknown>
    }

    const fullPayload: Record<string, unknown> = {
      mode: accessMode,
      available: true,
      brokerMode: snap.mode,
      fetchedAt: snap.fetchedAt,
      baseCurrency: snap.baseCurrency,
      fxRatesUsed: snap.fxRatesUsed,
      providerStatuses: snap.providerStatuses.map((p) =>
        sanitizeBrokerProviderChannelStatus(p, false)
      ),
      accounts: snap.accounts,
      positions: snap.positions,
      optionPositions: snap.optionPositions,
      analytics: snap.analytics,
      overlap: snap.overlap,
      optionsDte: snap.optionsDte,
      ledgerDiff: snap.ledgerDiff,
      warnings: snap.warnings.map((w) => sanitizeDiagnosticsString(w))
    }
    return stripBrokerSecretsDeep(fullPayload) as Record<string, unknown>
  }

  // 29. get_broker_live_orders: active/working orders across IBKR & Schwab
  if (toolName === 'get_broker_live_orders') {
    const privacy = accessMode === 'privacy_ratio_only'
    const provider = parseOptionalBrokerProvider(args.provider)
    if (!repos.brokerLiveHubService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        reason: 'Broker live hub service is not wired in this context',
        totalCount: 0,
        orders: []
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const rawOrders =
      typeof repos.brokerLiveHubService.getLiveWorkingOrders === 'function'
        ? await repos.brokerLiveHubService.getLiveWorkingOrders(provider)
        : (
            await repos.brokerLiveHubService.getBrokerLiveSnapshot(
              provider ? { providers: [provider], includeLocalLedgerDiff: false } : { includeLocalLedgerDiff: false }
            )
          ).workingOrders
    const orders = provider ? rawOrders.filter((o) => o.provider === provider) : rawOrders

    if (privacy) {
      const redactedOrders = orders.map((o, idx) => ({
        orderRef: `ORD-${idx + 1}`,
        provider: o.provider,
        symbol: sanitizeTickerForRatioMode(o.symbol, 'ITEM', idx),
        side: o.side,
        orderType: o.orderType,
        tif: o.tif,
        currency: o.currency,
        status: o.status,
        fillProgressPct: o.quantity > 0 ? round2((o.filledQuantity / o.quantity) * 100) : 0,
        submittedAt: o.submittedAt,
        updatedAt: o.updatedAt
      }))
      return stripBrokerSecretsDeep(
        stripMonetaryAndAccountFields({
          mode: 'privacy_ratio_only',
          available: true,
          totalCount: redactedOrders.length,
          orders: redactedOrders
        })
      ) as Record<string, unknown>
    }

    return stripBrokerSecretsDeep({
      mode: accessMode,
      available: true,
      totalCount: orders.length,
      orders
    }) as Record<string, unknown>
  }

  // 30. get_broker_live_quotes_or_options: live quote snapshot or option chain summary from Schwab / IBKR
  if (toolName === 'get_broker_live_quotes_or_options') {
    const privacy = accessMode === 'privacy_ratio_only'
    const provider = parseRequiredBrokerProvider(args.provider)
    const queryMode = args.mode === 'option_chain' ? 'option_chain' : 'quotes'
    if (args.mode !== undefined && args.mode !== 'quotes' && args.mode !== 'option_chain') {
      throw new McpPolicyError('INVALID_ARGUMENT', 'mode must be "quotes" or "option_chain"', 'error')
    }

    if (queryMode === 'option_chain') {
      const symbol = parseRequiredSymbol(args.symbol)
      let contractType: 'ALL' | 'CALL' | 'PUT' | undefined
      if (args.contractType !== undefined && args.contractType !== null && args.contractType !== '') {
        const upperCt = String(args.contractType).trim().toUpperCase()
        if (upperCt !== 'ALL' && upperCt !== 'CALL' && upperCt !== 'PUT') {
          throw new McpPolicyError('INVALID_ARGUMENT', 'contractType must be ALL, CALL, or PUT', 'error')
        }
        contractType = upperCt
      }
      const strikeCount =
        args.strikeCount !== undefined
          ? parseOptionalBoundedInt(args.strikeCount, 8, 1, 40)
          : undefined
      const fromDate = parseOptionalIsoDate(args.fromDate, 'fromDate')
      const toDate = parseOptionalIsoDate(args.toDate, 'toDate')

      if (!repos.brokerLiveHubService) {
        const unavailable: Record<string, unknown> = {
          mode: accessMode,
          queryMode: 'option_chain',
          provider,
          available: false,
          reason: 'Broker live hub service is not wired in this context',
          symbol: privacy ? sanitizeTickerForRatioMode(symbol, 'ITEM', 0) : symbol,
          optionChain: null
        }
        return privacy
          ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
          : unavailable
      }

      const chain = await repos.brokerLiveHubService.getBrokerOptionChain({
        provider,
        symbol,
        ...(contractType ? { contractType } : {}),
        ...(strikeCount !== undefined ? { strikeCount } : {}),
        ...(fromDate ? { fromDate } : {}),
        ...(toDate ? { toDate } : {})
      })

      if (privacy) {
        const sanitizeContracts = (contracts: typeof chain.calls) =>
          contracts.map((c) => ({
            putCall: c.putCall,
            expirationDate: c.expirationDate,
            dteDays: c.dteDays,
            volume: c.volume,
            openInterest: c.openInterest,
            delta: c.delta,
            gamma: c.gamma,
            theta: c.theta,
            vega: c.vega,
            impliedVolatility: c.impliedVolatility,
            inTheMoney: c.inTheMoney
          }))
        return stripBrokerSecretsDeep(
          stripMonetaryAndAccountFields({
            mode: 'privacy_ratio_only',
            queryMode: 'option_chain',
            available: true,
            provider: chain.provider,
            brokerMode: chain.mode,
            underlyingSymbol: sanitizeTickerForRatioMode(chain.underlyingSymbol, 'ITEM', 0),
            currency: chain.currency,
            fetchedAt: chain.fetchedAt,
            expirations: chain.expirations,
            callCount: chain.calls.length,
            putCount: chain.puts.length,
            calls: sanitizeContracts(chain.calls),
            puts: sanitizeContracts(chain.puts)
          })
        ) as Record<string, unknown>
      }

      return stripBrokerSecretsDeep({
        mode: accessMode,
        queryMode: 'option_chain',
        available: true,
        provider: chain.provider,
        brokerMode: chain.mode,
        optionChain: chain
      }) as Record<string, unknown>
    }

    // queryMode === 'quotes'
    let symbols: string[] = []
    if (Array.isArray(args.symbols)) {
      symbols = Array.from(
        new Set(args.symbols.slice(0, 30).map((s) => parseRequiredSymbol(s)))
      )
    }
    if (symbols.length === 0 && args.symbol !== undefined) {
      symbols = [parseRequiredSymbol(args.symbol)]
    }
    if (symbols.length === 0) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'symbols (or symbol) is required for quotes mode',
        'error'
      )
    }

    if (!repos.brokerLiveHubService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        queryMode: 'quotes',
        provider,
        available: false,
        reason: 'Broker live hub service is not wired in this context',
        quotes: []
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const quotes = await repos.brokerLiveHubService.getBrokerLiveQuotes({ provider, symbols })
    if (privacy) {
      return stripBrokerSecretsDeep(
        stripMonetaryAndAccountFields({
          mode: 'privacy_ratio_only',
          queryMode: 'quotes',
          available: true,
          provider,
          quotes: quotes.map((q, idx) => ({
            provider: q.provider,
            symbol: sanitizeTickerForRatioMode(q.symbol, 'ITEM', idx),
            currency: q.currency,
            changePct: q.changePct,
            volume: q.volume,
            quotedAt: q.quotedAt,
            delayed: Boolean(q.delayed)
          }))
        })
      ) as Record<string, unknown>
    }

    return stripBrokerSecretsDeep({
      mode: accessMode,
      queryMode: 'quotes',
      available: true,
      provider,
      quotes
    }) as Record<string, unknown>
  }

  // 31. preview_broker_order_whatif: official IBKR What-If / Schwab Preview Order (read-only, zero execution!)
  if (toolName === 'preview_broker_order_whatif') {
    const privacy = accessMode === 'privacy_ratio_only'
    const intent = parseBrokerWhatIfIntent(args)
    if (!repos.brokerLiveHubService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        readOnly: true,
        executed: false,
        reason: 'Broker live hub service is not wired in this context',
        preview: null
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const preview = await repos.brokerLiveHubService.previewBrokerOrderWhatIf(intent, 'mcp')
    if (privacy) {
      const { sensitiveLabels, trustedNumericTickers } = collectSensitivePrivacyContext(repos, [
        intent.accountId,
        preview.accountId
      ])
      const redactedPreview: Record<string, unknown> = {
        mode: 'privacy_ratio_only',
        available: true,
        readOnly: true,
        executed: false,
        brokerMode: preview.mode,
        source: preview.source,
        provider: preview.provider,
        action: preview.action,
        symbol: sanitizeTickerForRatioMode(preview.symbol, 'ITEM', 0),
        side: preview.side,
        orderType: preview.orderType,
        tif: preview.tif,
        currency: preview.currency,
        currentPositionWeightPct: preview.currentPositionWeightPct,
        postTradePositionWeightPct: preview.postTradePositionWeightPct,
        weightDeltaPct: preview.weightDeltaPct,
        warnings: preview.warnings.map((w) =>
          redactPrivacyText(w, sensitiveLabels, trustedNumericTickers)
        ),
        previewedAt: preview.previewedAt
      }
      return stripBrokerSecretsDeep(
        stripMonetaryAndAccountFields(redactedPreview)
      ) as Record<string, unknown>
    }

    return stripBrokerSecretsDeep({
      mode: accessMode,
      available: true,
      readOnly: true,
      executed: false,
      preview
    }) as Record<string, unknown>
  }

  // 32. trigger_broker_sync_preview: read-only live broker snapshot refresh + local ledger diff summary
  if (toolName === 'trigger_broker_sync_preview') {
    const privacy = accessMode === 'privacy_ratio_only'
    const providers = parseOptionalBrokerProviders(args.providers)
    const forceRefresh = args.forceRefresh !== undefined ? Boolean(args.forceRefresh) : true
    if (!repos.brokerLiveHubService) {
      const unavailable: Record<string, unknown> = {
        mode: accessMode,
        available: false,
        readOnly: true,
        mutatedLocalLedger: false,
        reason: 'Broker live hub service is not wired in this context',
        ledgerDiffSummary: null,
        ledgerDiff: []
      }
      return privacy
        ? (stripMonetaryAndAccountFields(unavailable) as Record<string, unknown>)
        : unavailable
    }

    const snap = await repos.brokerLiveHubService.getBrokerLiveSnapshot({
      ...(providers ? { providers } : {}),
      includeLocalLedgerDiff: true,
      forceRefresh
    })

    if (privacy) {
      const { sensitiveLabels, trustedNumericTickers } = collectSensitivePrivacyContext(repos, [
        ...snap.accounts.map((a) => a.accountAlias),
        ...snap.accounts.map((a) => a.accountId),
        ...snap.positions.map((p) => p.name)
      ])
      const redactedDiff = (snap.analytics.ledgerDiff ?? snap.ledgerDiff ?? []).map((d, idx) => ({
        symbol: sanitizeTickerForRatioMode(d.symbol, 'ASSET', idx),
        market: d.market,
        currency: d.currency,
        providers: [...d.providers],
        status: d.status
      }))
      return stripBrokerSecretsDeep(
        stripMonetaryAndAccountFields({
          mode: 'privacy_ratio_only',
          available: true,
          readOnly: true,
          mutatedLocalLedger: false,
          brokerMode: snap.mode,
          fetchedAt: snap.fetchedAt,
          baseCurrency: snap.baseCurrency,
          providerStatuses: snap.providerStatuses.map((p) =>
            sanitizeBrokerProviderChannelStatus(p, true)
          ),
          accountCount: snap.accounts.length,
          positionCount: snap.analytics.totalPositionCount,
          optionPositionCount: snap.analytics.totalOptionPositionCount,
          ledgerDiffSummary: { ...snap.analytics.ledgerDiffSummary },
          ledgerDiff: redactedDiff,
          warnings: snap.warnings.map((w) =>
            redactPrivacyText(w, sensitiveLabels, trustedNumericTickers)
          )
        })
      ) as Record<string, unknown>
    }

    return stripBrokerSecretsDeep({
      mode: accessMode,
      available: true,
      readOnly: true,
      mutatedLocalLedger: false,
      brokerMode: snap.mode,
      fetchedAt: snap.fetchedAt,
      baseCurrency: snap.baseCurrency,
      providerStatuses: snap.providerStatuses.map((p) =>
        sanitizeBrokerProviderChannelStatus(p, false)
      ),
      accountCount: snap.accounts.length,
      positionCount: snap.analytics.totalPositionCount,
      optionPositionCount: snap.analytics.totalOptionPositionCount,
      ledgerDiffSummary: { ...snap.analytics.ledgerDiffSummary },
      ledgerDiff: snap.analytics.ledgerDiff ?? snap.ledgerDiff ?? [],
      warnings: snap.warnings.map((w) => sanitizeDiagnosticsString(w))
    }) as Record<string, unknown>
  }

  // get_anonymized_journals: strictly aggregate strategy & emotion tags — NEVER expose raw thesis, notes, prices, or amounts!
  // In `privacy_ratio_only`, restrict tags to fixed allowlists so arbitrary user-typed labels map to 'other'.
  const journals = repos.settingsAlerts?.listJournals() ?? []
  const strategyTagCounts: Record<string, number> = {}
  const emotionTagCounts: Record<string, number> = {}
  let reviewedCount = 0
  for (const j of journals) {
    if (j.reviewedAt) reviewedCount += 1
    if (j.strategyTag && j.strategyTag.trim().length > 0) {
      const rawTag = j.strategyTag.trim()
      const bucket =
        accessMode === 'privacy_ratio_only'
          ? MCP_ALLOWED_STRATEGY_TAGS.has(rawTag)
            ? rawTag
            : 'other'
          : rawTag
      strategyTagCounts[bucket] = (strategyTagCounts[bucket] ?? 0) + 1
    }
    if (j.emotionTag && j.emotionTag.trim().length > 0) {
      const rawTag = j.emotionTag.trim()
      const bucket =
        accessMode === 'privacy_ratio_only'
          ? MCP_ALLOWED_EMOTION_TAGS.has(rawTag)
            ? rawTag
            : 'other'
          : rawTag
      emotionTagCounts[bucket] = (emotionTagCounts[bucket] ?? 0) + 1
    }
  }
  return {
    mode: accessMode,
    totalJournalCount: journals.length,
    reviewedCount,
    strategyTagCounts,
    emotionTagCounts
  }
}
