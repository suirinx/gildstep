// Single-Instrument Research Dossier Repository (v0.10.0).
// Aggregates position snapshot, split-adjusted trade/price review, decision signals,
// historical Local Agent reports + structured latest-vs-previous diff, multi-lens
// consensus/disagreement, watchlist context, and locally matched RSS intel headlines.

import type {
  AgentPrivacyMode,
  AgentProviderId,
  AssetClass,
  AssetRecord,
  AssetReviewDrawerData,
  BenchmarkDefinitionRecord,
  CurrencyCode,
  DecisionSignalRecord,
  InstrumentDossierData,
  InstrumentDossierPositionSummary,
  InstrumentDossierReportSummary,
  InstrumentDossierRequest,
  IntelItemRecord,
  IntelRegion,
  Market,
  PriceUnit,
  ResearchArtifactPayload,
  ResearchSignalDraft,
  StrategyLensId,
  WatchlistItemRecord
} from '../../../shared/types/domain'
import { localizeBenchmark } from '../../../shared/engine/analytics'
import { getCuratedInstrumentAliases } from '../../../shared/engine/instrumentSearch'
import { matchLocalHoldingKeywords } from '../../../shared/engine/intel'
import {
  computeInstrumentReportDiff,
  computeMultiLensConsensus
} from '../../../shared/engine/researchDiff'
import { getAppLocale, type AppLocale } from '../../../shared/i18n/core'
import type { SqliteEngine } from '../engine'
import type { PortfolioRepository } from './portfolioRepo'

interface InstrumentTableRow {
  id: string
  canonical_key: string
  market: Market
  symbol: string
  name: string
  currency: CurrencyCode
  price_unit: PriceUnit
  asset_class: AssetClass
}

interface AgentReportQueryRow {
  id: string
  symbol: string | null
  strategy_lens: StrategyLensId
  provider: AgentProviderId
  model_label: string | null
  privacy_mode: AgentPrivacyMode
  as_of_date: string
  title: string
  summary: string
  artifact_json: string
  created_at: string
}

interface IntelCacheRow {
  id: string
  feed_id: string
  feed_name: string
  region: IntelRegion
  title: string
  summary_text: string
  link_url: string
  published_at: string
  fetched_at: string
}

function normalizeSymbol(raw: string | null | undefined): string {
  return (raw ?? '').trim().toUpperCase()
}

function stripCaret(symbol: string): string {
  return symbol.startsWith('^') ? symbol.slice(1) : symbol
}

function safeParseReportPayload(raw: string): ResearchArtifactPayload | null {
  try {
    const parsed = JSON.parse(raw) as ResearchArtifactPayload
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.signals)) {
      return parsed
    }
  } catch {
    // Ignore malformed artifact payload JSON
  }
  return null
}

function marketsCompatible(a: Market | null | undefined, b: Market | null | undefined): boolean {
  if (!a || !b) return true
  return a === b
}

export class DossierRepository {
  private readonly engine: SqliteEngine
  private readonly portfolioRepo: PortfolioRepository

  constructor(engine: SqliteEngine, portfolioRepo: PortfolioRepository) {
    this.engine = engine
    this.portfolioRepo = portfolioRepo
  }

  private resolveAsset(input: InstrumentDossierRequest): AssetRecord | null {
    if (input.assetId) {
      const byId = this.portfolioRepo.getAssetById(input.assetId)
      if (byId) return byId
    }

    const normSym = normalizeSymbol(input.symbol)
    if (!normSym) return null

    const allAssets = this.portfolioRepo.listAssets({ includeArchived: true })
    const candidates = allAssets.filter((a) => {
      if (normalizeSymbol(a.symbol) !== normSym) return false
      if (input.market && a.market !== input.market) return false
      return true
    })

    if (candidates.length === 0) return null

    // Prefer active (non-archived) assets, then matching currency if requested, then stable id order
    candidates.sort((a, b) => {
      if (a.archived !== b.archived) return a.archived ? 1 : -1
      if (input.currency) {
        const aCcy = a.currency === input.currency ? 0 : 1
        const bCcy = b.currency === input.currency ? 0 : 1
        if (aCcy !== bCcy) return aCcy - bCcy
      }
      return a.id.localeCompare(b.id)
    })
    return candidates[0]
  }

  private resolveWatchlistItem(
    symbol: string,
    market: Market | null,
    currency: CurrencyCode | null
  ): WatchlistItemRecord | null {
    if (!symbol) return null
    const all = this.portfolioRepo.listWatchlist()
    const matching = all.filter((w) => {
      if (normalizeSymbol(w.symbol) !== symbol) return false
      return marketsCompatible(w.market, market)
    })
    if (matching.length === 0) return null
    matching.sort((a, b) => {
      const aMkt = market && a.market === market ? 0 : 1
      const bMkt = market && b.market === market ? 0 : 1
      if (aMkt !== bMkt) return aMkt - bMkt
      if (currency) {
        const aCcy = a.currency === currency ? 0 : 1
        const bCcy = b.currency === currency ? 0 : 1
        if (aCcy !== bCcy) return aCcy - bCcy
      }
      return b.updatedAt.localeCompare(a.updatedAt)
    })
    return matching[0]
  }

  private resolveInstrumentRow(
    instrumentId: string | null,
    symbol: string,
    market: Market | null
  ): InstrumentTableRow | null {
    if (instrumentId) {
      const byId = this.engine.get<InstrumentTableRow>(
        `SELECT id, canonical_key, market, symbol, name, currency, price_unit, asset_class
         FROM instruments WHERE id = ?`,
        instrumentId
      )
      if (byId) return byId
    }
    if (!symbol) return null
    if (market) {
      const exact = this.engine.get<InstrumentTableRow>(
        `SELECT id, canonical_key, market, symbol, name, currency, price_unit, asset_class
         FROM instruments
         WHERE UPPER(symbol) = ? AND market = ?
         ORDER BY updated_at DESC, id ASC
         LIMIT 1`,
        symbol,
        market
      )
      if (exact) return exact
    }
    return (
      this.engine.get<InstrumentTableRow>(
        `SELECT id, canonical_key, market, symbol, name, currency, price_unit, asset_class
         FROM instruments
         WHERE UPPER(symbol) = ?
         ORDER BY updated_at DESC, id ASC
         LIMIT 1`,
        symbol
      ) ?? null
    )
  }

  private resolveBenchmark(
    symbol: string,
    market: Market | null,
    locale: AppLocale
  ): BenchmarkDefinitionRecord | null {
    if (!symbol) return null
    const stripped = stripCaret(symbol)
    const benchmarks = this.portfolioRepo.listBenchmarks({ includeInactive: true })
    const exact = benchmarks.find((bm) => {
      const bmSym = normalizeSymbol(bm.symbol)
      const bmCode = normalizeSymbol(bm.code)
      const symMatches =
        bmSym === symbol ||
        bmCode === symbol ||
        (stripped.length > 0 && (stripCaret(bmSym) === stripped || stripCaret(bmCode) === stripped))
      if (!symMatches) return false
      return marketsCompatible(bm.market, market)
    })
    return exact ? localizeBenchmark(exact, locale) : null
  }

  private buildPositionSummary(assetId: string): InstrumentDossierPositionSummary | null {
    const positions = this.portfolioRepo.listPositions()
    const pos = positions.find((p) => p.assetId === assetId)
    if (!pos) return null

    const accounts = this.portfolioRepo.listAccounts({ includeArchived: true })
    const accountName = accounts.find((a) => a.id === pos.accountId)?.name ?? ''

    return {
      assetId: pos.assetId,
      accountId: pos.accountId,
      accountName,
      quantityScaled: pos.quantityScaled,
      avgCostUnitPriceScaled: pos.quantityScaled > 0 ? pos.avgCostUnitPriceScaled : null,
      marketPriceScaled: pos.marketPriceScaled,
      marketValueMinor: pos.marketValueMinor,
      marketValueBaseMinor: pos.marketValueBaseMinor,
      costBasisMinor: pos.costBasisMinor,
      totalNetPnlBaseMinor: pos.totalNetPnlBaseMinor,
      returnRatio: pos.returnRatio,
      quoteAt: pos.quoteAt,
      priceSource: pos.priceSource,
      isManualOverride: pos.isManualOverride
    }
  }

  private loadMatchingSignals(
    resolvedAssetId: string | null,
    symbolCandidates: ReadonlySet<string>,
    resolvedMarket: Market | null
  ): DecisionSignalRecord[] {
    const allSignals = this.portfolioRepo.agentResearch.listSignals({ limit: 500 })
    return allSignals.filter((sig) => {
      if (resolvedAssetId && sig.assetId) {
        return sig.assetId === resolvedAssetId
      }
      const sigSym = normalizeSymbol(sig.symbol)
      if (!symbolCandidates.has(sigSym)) return false
      return marketsCompatible(sig.market, resolvedMarket)
    })
  }

  private loadMatchingReports(
    resolvedAssetId: string | null,
    symbolCandidates: ReadonlySet<string>,
    resolvedMarket: Market | null
  ): InstrumentDossierReportSummary[] {
    const rows = this.engine.all<AgentReportQueryRow>(
      `SELECT id, symbol, strategy_lens, provider, model_label, privacy_mode,
              as_of_date, title, summary, artifact_json, created_at
       FROM agent_analysis_reports
       ORDER BY as_of_date DESC, created_at DESC, id ASC
       LIMIT 200`
    )

    const out: InstrumentDossierReportSummary[] = []

    for (const row of rows) {
      const payload = safeParseReportPayload(row.artifact_json)
      const signals: ResearchSignalDraft[] = payload?.signals ?? []

      const matchedSignal =
        signals.find((s) => {
          if (resolvedAssetId && s.assetId) {
            return s.assetId === resolvedAssetId
          }
          const sSym = normalizeSymbol(s.symbol)
          if (!symbolCandidates.has(sSym)) return false
          return marketsCompatible(s.market ?? null, resolvedMarket)
        }) ?? null

      const rowSymbolMatches = row.symbol !== null && symbolCandidates.has(normalizeSymbol(row.symbol))

      if (!matchedSignal && !rowSymbolMatches) continue

      out.push({
        id: row.id,
        asOfDate: row.as_of_date,
        createdAt: row.created_at,
        strategyLens: row.strategy_lens,
        provider: row.provider,
        modelLabel: row.model_label,
        privacyMode: row.privacy_mode,
        title: row.title,
        summary: row.summary,
        signalAction: matchedSignal?.finalAction ?? null,
        signalScore: matchedSignal?.adjustedScore ?? null,
        signalConfidence: matchedSignal?.confidence ?? null,
        thesis: matchedSignal?.thesis ?? null,
        invalidationCondition: matchedSignal?.invalidationCondition ?? null,
        targetPriceScaled: matchedSignal?.targetPriceScaled ?? null,
        stopLossPriceScaled: matchedSignal?.stopLossPriceScaled ?? null,
        catalysts: Array.isArray(matchedSignal?.catalysts) ? matchedSignal.catalysts : [],
        risks: Array.isArray(matchedSignal?.risks) ? matchedSignal.risks : []
      })
    }

    return out
  }

  private loadMatchedIntelItems(
    symbol: string,
    name: string,
    extraAliases: string[]
  ): IntelItemRecord[] {
    if (!symbol && !name) return []
    const rows = this.engine.all<IntelCacheRow>(
      `SELECT id, feed_id, feed_name, region, title, summary_text, link_url, published_at, fetched_at
       FROM intel_items_cache
       ORDER BY published_at DESC, fetched_at DESC, id ASC
       LIMIT 200`
    )
    if (rows.length === 0) return []

    const baseItems: IntelItemRecord[] = rows.map((r) => ({
      id: r.id,
      feedId: r.feed_id,
      feedName: r.feed_name,
      region: r.region,
      title: r.title,
      summaryText: r.summary_text,
      linkUrl: r.link_url,
      publishedAt: r.published_at,
      matchedSymbols: [],
      fetchedAt: r.fetched_at
    }))

    const aliases = Array.from(
      new Set([...getCuratedInstrumentAliases(symbol), ...extraAliases])
    )
    const matched = matchLocalHoldingKeywords(baseItems, [
      {
        symbol: symbol || name,
        name: name || null,
        aliases
      }
    ])

    return matched.filter((item) => item.matchedSymbols.length > 0).slice(0, 10)
  }

  public getInstrumentDossier(
    input: InstrumentDossierRequest,
    locale: AppLocale = getAppLocale()
  ): InstrumentDossierData {
    const asset = this.resolveAsset(input)
    const initialSymbol = normalizeSymbol(asset?.symbol ?? input.symbol)
    const initialMarket = asset?.market ?? input.market ?? null
    const initialCurrency = asset?.currency ?? input.currency ?? null

    const watchlistItem = this.resolveWatchlistItem(initialSymbol, initialMarket, initialCurrency)
    const instrumentRow = this.resolveInstrumentRow(
      asset?.instrumentId ?? watchlistItem?.instrumentId ?? null,
      initialSymbol,
      initialMarket ?? watchlistItem?.market ?? null
    )
    const benchmark = this.resolveBenchmark(
      initialSymbol,
      initialMarket ?? watchlistItem?.market ?? instrumentRow?.market ?? null,
      locale
    )

    const resolvedSymbol = normalizeSymbol(
      asset?.symbol ??
        watchlistItem?.symbol ??
        instrumentRow?.symbol ??
        benchmark?.symbol ??
        benchmark?.code ??
        initialSymbol
    )
    const resolvedName =
      asset?.name ??
      watchlistItem?.name ??
      instrumentRow?.name ??
      benchmark?.name ??
      resolvedSymbol
    const resolvedMarket: Market | null =
      asset?.market ??
      watchlistItem?.market ??
      instrumentRow?.market ??
      benchmark?.market ??
      input.market ??
      null
    const resolvedCurrency: CurrencyCode | null =
      asset?.currency ??
      watchlistItem?.currency ??
      instrumentRow?.currency ??
      benchmark?.currency ??
      input.currency ??
      null
    const resolvedPriceUnit: PriceUnit | null =
      asset?.priceUnit ??
      watchlistItem?.priceUnit ??
      instrumentRow?.price_unit ??
      benchmark?.priceUnit ??
      null
    const resolvedAssetClass: AssetClass | null =
      asset?.assetClass ??
      watchlistItem?.assetClass ??
      instrumentRow?.asset_class ??
      null
    const resolvedAssetId = asset?.id ?? null
    const resolvedInstrumentId =
      asset?.instrumentId ?? watchlistItem?.instrumentId ?? instrumentRow?.id ?? null

    let positionSummary: InstrumentDossierPositionSummary | null = null
    let assetReview: AssetReviewDrawerData | null = null
    if (resolvedAssetId) {
      positionSummary = this.buildPositionSummary(resolvedAssetId)
      try {
        assetReview = this.portfolioRepo.getAssetReviewDrawer({
          assetId: resolvedAssetId,
          splitAdjusted: input.adjusted ?? true
        })
      } catch {
        assetReview = null
      }
    }

    const symbolCandidates = new Set<string>()
    if (resolvedSymbol) {
      symbolCandidates.add(resolvedSymbol)
      const stripped = stripCaret(resolvedSymbol)
      if (stripped) symbolCandidates.add(stripped)
    }
    if (initialSymbol) {
      symbolCandidates.add(initialSymbol)
      const stripped = stripCaret(initialSymbol)
      if (stripped) symbolCandidates.add(stripped)
    }
    if (benchmark?.code) symbolCandidates.add(normalizeSymbol(benchmark.code))
    if (benchmark?.symbol) symbolCandidates.add(normalizeSymbol(benchmark.symbol))

    const signals = this.loadMatchingSignals(resolvedAssetId, symbolCandidates, resolvedMarket)
    const reports = this.loadMatchingReports(resolvedAssetId, symbolCandidates, resolvedMarket)
    const latestReportDiff = computeInstrumentReportDiff(reports)
    const multiLensConsensus = computeMultiLensConsensus(resolvedSymbol, resolvedMarket, signals)

    const extraAliases: string[] = []
    if (benchmark?.code) extraAliases.push(benchmark.code)
    if (benchmark?.name) extraAliases.push(benchmark.name)
    const matchedIntelItems = this.loadMatchedIntelItems(
      resolvedSymbol,
      resolvedName,
      extraAliases
    )

    return {
      symbol: resolvedSymbol,
      name: resolvedName,
      market: resolvedMarket,
      currency: resolvedCurrency,
      priceUnit: resolvedPriceUnit,
      assetClass: resolvedAssetClass,
      assetId: resolvedAssetId,
      instrumentId: resolvedInstrumentId,
      watchlistItem,
      positionSummary,
      assetReview,
      signals,
      reports,
      latestReportDiff,
      multiLensConsensus,
      matchedIntelItems
    }
  }
}
