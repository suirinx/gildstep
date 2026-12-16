import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { FundDisclosureRepository } from '../src/main/db/repositories/fundDisclosureRepo'
import { MarketAlertsRepository } from '../src/main/db/repositories/marketAlertsRepo'
import { PortfolioRiskRepository } from '../src/main/db/repositories/portfolioRiskRepo'
import { RecurringInvestmentRepository } from '../src/main/db/repositories/recurringInvestmentRepo'
import {
  assertPolicyOutboundUrl,
  isMarketIntelHostAllowed,
  isMarketQuoteHostAllowed
} from '../src/main/services/sync/NetworkPolicies'
import {
  computeGroupedSquarifiedTreemap,
  computeSquarifiedTreemap
} from '../src/shared/engine/squarifiedTreemap'
import {
  MAX_DISCOVERY_COMPANY_SELECTION,
  MAX_OVERLAP_COMPARE_FUNDS,
  buildDiscoveryCatalogFromQdii,
  computeFundQuarterlyHoldingsEvolution,
  computeTenFundOverlapComparison,
  extractDiscoverableCompanies,
  findFundsByCompanies,
  findFundsByDirection
} from '../src/shared/engine/fundDiscoveryEngine'
import { EXPANDED_QDII_FUND_CATALOG } from '../src/shared/engine/marketIntelligencePack'
import {
  PredictionMarketService,
  formatUtcIsoToBeijingDeadline
} from '../src/main/services/intel/predictionMarketService'
import {
  SocialSentimentService,
  computeSocialSentimentLeaderboard
} from '../src/main/services/intel/socialSentimentService'
import {
  CURATED_FORM4_EXECUTIVES,
  CURATED_PTR_POLITICIANS,
  DisclosureDirectoryService,
  FLAGSHIP_13F_INSTITUTIONS,
  addCustomInstitutionCik,
  importOfficialPtrDisclosures,
  parseSecForm4Xml
} from '../src/main/services/intel/disclosureDirectoryService'
import {
  RealCalendarService,
  annotateCalendarPortfolioRelevance
} from '../src/main/services/intel/realCalendarService'
import {
  computeSipSettledUnits,
  evaluateAndSettleRecurringSipPlans,
  resolveNextTradingDayIso
} from '../src/main/services/wealth/recurringSipSettlementService'
import { runPortfolioRiskBacktest } from '../src/main/services/wealth/portfolioRiskBacktestService'
import {
  detectQdiiQuotaChanges,
  evaluateIndexAndWatchlistDrawdownAlerts,
  generateMorningDailyBrief
} from '../src/main/services/wealth/proAlertsAndBriefService'
import {
  dailyBriefRecordSchema,
  type IndependentQdiiQuotaRow
} from '../src/shared/schemas/round5Contracts'
import { createCredibilityMetadata, createUnavailableCredibility } from '../src/shared/engine/dataCredibility'
import { PRICE_SCALE, QTY_SCALE } from '../src/shared/engine/money'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function textResponse(body: string, status = 200, contentType = 'text/plain'): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': contentType }
  })
}

describe('Round 5 Batches 3-5 Foundation — Shared Engines & Backend Services', () => {
  const engines: SqliteEngine[] = []

  afterEach(() => {
    while (engines.length > 0) {
      try {
        engines.pop()?.close()
      } catch {
        // ignore
      }
    }
  })

  it('1. Squarified Treemap: deterministic proportional layout, grouped sectors, and equal-weight fallback when weights missing', () => {
    const bounds = { x: 0, y: 0, width: 1000, height: 600 }
    const res = computeSquarifiedTreemap(
      [
        { id: 'NVDA', label: 'NVDA', weight: 3200, changeBps: 240 },
        { id: 'AAPL', label: 'AAPL', weight: 3000, changeBps: 85 },
        { id: 'MSFT', label: 'MSFT', weight: 2800, changeBps: -40 },
        { id: 'AVGO', label: 'AVGO', weight: 1000, changeBps: 190 }
      ],
      bounds
    )

    expect(res.layoutMode).toBe('squarified')
    expect(res.usedFallbackWeights).toBe(false)
    expect(res.nodes).toHaveLength(4)
    expect(res.totalWeight).toBe(10_000)

    const totalArea = res.nodes.reduce((acc, n) => acc + n.width * n.height, 0)
    expect(Math.abs(totalArea - 600_000)).toBeLessThan(5)
    for (const n of res.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0)
      expect(n.y).toBeGreaterThanOrEqual(0)
      expect(n.x + n.width).toBeLessThanOrEqual(1000.01)
      expect(n.y + n.height).toBeLessThanOrEqual(600.01)
      expect(n.width).toBeGreaterThan(0)
      expect(n.height).toBeGreaterThan(0)
    }
    const nvda = res.nodes.find((n) => n.id === 'NVDA')!
    const avgo = res.nodes.find((n) => n.id === 'AVGO')!
    expect(nvda.shareBps).toBe(3200)
    expect(avgo.shareBps).toBe(1000)
    expect(nvda.area / avgo.area).toBeCloseTo(3.2, 1)
    expect(res.maxAspectRatio).toBeLessThan(3.0)

    // Grouped sector treemap
    const grouped = computeGroupedSquarifiedTreemap(
      [
        { id: 'NVDA', label: 'NVDA', groupId: 'semi', groupLabel: 'Semiconductors', weight: 3000 },
        { id: 'AMD', label: 'AMD', groupId: 'semi', groupLabel: 'Semiconductors', weight: 500 },
        { id: 'AAPL', label: 'AAPL', groupId: 'mega', groupLabel: 'Mega Tech', weight: 3500 },
        { id: 'MSFT', label: 'MSFT', groupId: 'mega', groupLabel: 'Mega Tech', weight: 3000 }
      ],
      bounds,
      { groupHeaderHeight: 20, tilePadding: 1 }
    )
    expect(grouped.layoutMode).toBe('squarified')
    expect(grouped.groups).toHaveLength(2)
    expect(grouped.nodes).toHaveLength(4)

    // Missing area weights -> explicit equal-weight grid fallback
    const fallback = computeSquarifiedTreemap(
      [
        { id: 'A', label: 'A', weight: null },
        { id: 'B', label: 'B', weight: undefined },
        { id: 'C', label: 'C', weight: 0 },
        { id: 'D', label: 'D', weight: -10 }
      ],
      bounds
    )
    expect(fallback.layoutMode).toBe('equal_weight_fallback')
    expect(fallback.usedFallbackWeights).toBe(true)
    expect(fallback.fallbackReasonCode).toBe('MISSING_AREA_WEIGHTS')
    expect(fallback.nodes).toHaveLength(4)
    expect(fallback.nodes.every((n) => n.usedFallbackWeight && n.weight === null)).toBe(true)
  })

  it('2. Fund Discovery Engine: 3-step direction, 4-step company (up to 8, ALL/ANY), 10-fund overlap, and truthful quarterly evolution', () => {
    const catalog = buildDiscoveryCatalogFromQdii(EXPANDED_QDII_FUND_CATALOG)
    expect(catalog.length).toBeGreaterThanOrEqual(52)

    // 2a. 3-step Find Fund by Direction
    const dirRes = findFundsByDirection(catalog, {
      direction: 'nasdaq100',
      currencies: ['CNY'],
      quotaFilter: 'open_or_limited',
      sortBy: 'quota_friendly'
    })
    expect(dirRes.directionCounts.length).toBeGreaterThanOrEqual(5)
    expect(dirRes.directionMatchedCount).toBe(20)
    expect(dirRes.filteredCount).toBeGreaterThan(0)
    expect(dirRes.results.every((r) => r.entry.currency === 'CNY' && r.entry.quotaStatus !== 'suspended')).toBe(true)

    // 2b. 4-step Find Fund by Company (cap 8, ALL vs ANY)
    const companies = extractDiscoverableCompanies(catalog)
    expect(companies.some((c) => c.symbol === 'NVDA')).toBe(true)

    const nineCompanies = ['NVDA', 'AAPL', 'MSFT', 'AVGO', 'AMZN', 'META', 'TSLA', 'GOOGL', 'NFLX']
    const byCompAll = findFundsByCompanies(catalog, {
      companySymbols: nineCompanies,
      matchMode: 'ALL'
    })
    expect(byCompAll.maxCompaniesAllowed).toBe(MAX_DISCOVERY_COMPANY_SELECTION)
    expect(byCompAll.appliedCompanyKeys).toHaveLength(8)
    expect(byCompAll.truncatedCompanySymbols).toEqual(['NFLX'])
    expect(byCompAll.results.length).toBeGreaterThan(0)
    expect(byCompAll.results.every((r) => r.matchedCompanyCount === 8)).toBe(true)

    const byCompAny = findFundsByCompanies(catalog, {
      companySymbols: ['NVDA', '00700'],
      matchMode: 'ANY'
    })
    expect(byCompAny.results.some((r) => r.matchedCompanies.some((c) => c.symbol === '00700'))).toBe(true)
    expect(byCompAny.results.some((r) => r.matchedCompanies.some((c) => c.symbol === 'NVDA'))).toBe(true)

    // 2c. 10-fund overlap cap (up from 5 -> 10)
    const elevenCodes = catalog.slice(0, 11).map((c) => c.fundCode)
    const allDisclosures = catalog.map((c) => ({
      fundCode: c.fundCode,
      fundName: c.fundNameEn,
      disclosureDate: '2026-09-30',
      holdings: c.holdings
    }))
    const overlap10 = computeTenFundOverlapComparison(elevenCodes, allDisclosures)
    expect(overlap10.maxFundsAllowed).toBe(MAX_OVERLAP_COMPARE_FUNDS)
    expect(overlap10.selectedFunds).toHaveLength(10)
    expect(overlap10.truncatedFundCodes).toHaveLength(1)
    expect(overlap10.pairwise.pairs).toHaveLength(45) // C(10, 2) = 45

    // 2d. Multi-quarter holdings evolution truthfulness:
    //  - First quarter -> 'no_comparable_prior_report', NEVER all marked NEW
    //  - Top-10 diff -> absent stock MUST be 'dropped_from_top10', NEVER 'confirmed_exit'
    //  - Full portfolio diff -> absent stock IS 'confirmed_exit'
    const top10Evolution = computeFundQuarterlyHoldingsEvolution([
      {
        fundCode: '270042',
        reportDate: '2026-06-30',
        quarterLabel: '2026Q2',
        disclosureScope: 'top10',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 900, market: 'US' },
          { underlyingSymbol: 'NFLX', underlyingName: 'Netflix Inc.', weightBps: 250, market: 'US' }
        ],
        regionWeightsBps: { 'United States': 9200, Global: 800 }
      },
      {
        fundCode: '270042',
        reportDate: '2026-09-30',
        quarterLabel: '2026Q3',
        disclosureScope: 'top10',
        holdings: [
          { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 980, market: 'US' },
          { underlyingSymbol: 'AVGO', underlyingName: 'Broadcom Inc.', weightBps: 450, market: 'US' }
        ],
        regionWeightsBps: { 'United States': 9500, Global: 500 }
      }
    ])

    expect(top10Evolution.transitions[0].comparisonStatus).toBe('no_comparable_prior_report')
    expect(top10Evolution.transitions[0].enteredOrNewCount).toBe(0)
    expect(
      top10Evolution.transitions[0].holdingsDiff.every((h) => h.changeStatus === 'uncomparable_no_prior')
    ).toBe(true)

    const q3 = top10Evolution.transitions[1]
    expect(q3.comparisonStatus).toBe('comparable')
    expect(q3.droppedFromTop10Count).toBe(1)
    expect(q3.confirmedExitCount).toBe(0)
    const nflxRow = q3.holdingsDiff.find((h) => h.symbol === 'NFLX')!
    expect(nflxRow.changeStatus).toBe('dropped_from_top10')
    expect(nflxRow.statusLabelZh).toBe('本期未进入前十')
    expect(nflxRow.statusLabelEn).toBe('Not in Top-10 this quarter')
    expect(q3.regionEvolution.find((r) => r.region === 'United States')?.deltaBps).toBe(300)

    const fullEvolution = computeFundQuarterlyHoldingsEvolution([
      {
        fundCode: '270042',
        reportDate: '2026-06-30',
        quarterLabel: '2026H1',
        disclosureScope: 'full_portfolio',
        holdings: [{ underlyingSymbol: 'INTC', underlyingName: 'Intel Corp.', weightBps: 150, market: 'US' }]
      },
      {
        fundCode: '270042',
        reportDate: '2026-12-31',
        quarterLabel: '2026H2',
        disclosureScope: 'full_portfolio',
        holdings: [{ underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 950, market: 'US' }]
      }
    ])
    expect(fullEvolution.transitions[1].confirmedExitCount).toBe(1)
    expect(fullEvolution.transitions[1].holdingsDiff.find((h) => h.symbol === 'INTC')?.changeStatus).toBe(
      'confirmed_exit'
    )
    expect(fullEvolution.transitions[1].holdingsDiff.find((h) => h.symbol === 'NVDA')?.changeStatus).toBe(
      'confirmed_new'
    )
  })

  it('3. PredictionMarketService (Polymarket read-only via MarketIntelPolicy): categories, bookmarks, Beijing deadline, 1-4 outcome history & UNAVAILABLE fallback', async () => {
    expect(formatUtcIsoToBeijingDeadline('2026-12-31T00:00:00Z')).toBe('2026-12-31 08:00 (CST/UTC+8)')

    const mockFetch = async (url: string): Promise<Response> => {
      if (url.startsWith('https://gamma-api.polymarket.com/events')) {
        return jsonResponse([
          {
            id: 'pm-fed-dec',
            slug: 'fed-rate-decision-dec-2026',
            title: 'Fed Interest Rate Decision in December 2026?',
            endDate: '2026-12-17T19:00:00Z',
            volume24hr: 4_250_000,
            volume: 18_500_000,
            liquidity: 2_100_000,
            tags: [{ slug: 'economy' }],
            markets: [
              {
                groupItemTitle: '25 bps cut',
                outcomes: '["Yes", "No"]',
                outcomePrices: '["0.68", "0.32"]',
                clobTokenIds: '["tok-cut25", "tok-no1"]',
                oneDayPriceChange: 0.045
              },
              {
                groupItemTitle: 'No change',
                outcomes: '["Yes", "No"]',
                outcomePrices: '["0.29", "0.71"]',
                clobTokenIds: '["tok-hold", "tok-no2"]',
                oneDayPriceChange: -0.04
              }
            ]
          }
        ])
      }
      if (url.startsWith('https://clob.polymarket.com/prices-history')) {
        return jsonResponse({
          history: [
            { t: 1797379200, p: 0.62 },
            { t: 1797465600, p: 0.68 }
          ]
        })
      }
      return new Response('not found', { status: 404 })
    }

    const service = new PredictionMarketService({
      fetchFn: mockFetch,
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })
    expect(service.toggleBookmark('pm-fed-dec')).toBe(true)

    const feed = await service.fetchEventsByCategory('us_economy')
    expect(feed.credibility.dataQuality).toBe('REALTIME_ESTIMATE')
    expect(feed.events).toHaveLength(1)
    expect(feed.events[0].isBookmarked).toBe(true)
    expect(feed.events[0].deadlineBeijing).toBe('2026-12-18 03:00 (CST/UTC+8)')
    expect(feed.events[0].outcomes[0]).toMatchObject({
      label: '25 bps cut',
      probabilityBps: 6800,
      change24hBps: 450
    })

    // Cap 5 requested outcomes to max 4 cleanly
    const hist = await service.fetchEventPriceHistory({
      eventId: 'pm-fed-dec',
      range: '1W',
      outcomes: [
        { tokenId: 'tok-1', label: 'O1' },
        { tokenId: 'tok-2', label: 'O2' },
        { tokenId: 'tok-3', label: 'O3' },
        { tokenId: 'tok-4', label: 'O4' },
        { tokenId: 'tok-5', label: 'O5' }
      ]
    })
    expect(hist.series).toHaveLength(4)
    expect(hist.series[0].periodChangeBps).toBe(600)
    expect(hist.credibility.dataQuality).toBe('CONFIRMED')

    // Offline / error -> honest UNAVAILABLE + retryable
    const failingService = new PredictionMarketService({
      fetchFn: async () => {
        throw new Error('network down')
      }
    })
    const offline = await failingService.fetchEventsByCategory('hot')
    expect(offline.credibility.dataQuality).toBe('UNAVAILABLE')
    expect(offline.retryable).toBe(true)
    expect(offline.events).toEqual([])
  })

  it('4. SocialSentimentService: free public ApeWisdom/Stocktwits + explicit KEY_REQUIRED/RATE_LIMITED/secret scrubbing + zero fake scores', async () => {
    expect(isMarketIntelHostAllowed('apewisdom.io')).toBe(true)
    expect(isMarketIntelHostAllowed('api.x.com')).toBe(true)
    expect(isMarketQuoteHostAllowed('apewisdom.io')).toBe(false)
    expect(isMarketQuoteHostAllowed('api.x.com')).toBe(false)
    expect(() => assertPolicyOutboundUrl('MarketQuotePolicy', 'https://apewisdom.io/api/v1.0/filter/all-stocks/page/1')).toThrow()

    const mockFetch = async (url: string): Promise<Response> => {
      if (url.includes('apewisdom.io')) {
        return jsonResponse({
          results: [
            { ticker: 'NVDA', mentions: 420, upvotes: 950, mentions_24h_ago: 200 },
            { ticker: 'INTC', mentions: 80, upvotes: 40, mentions_24h_ago: 180 }
          ]
        })
      }
      if (url.includes('api.stocktwits.com')) {
        return jsonResponse({
          symbols: [
            { symbol: 'NVDA', bullish_count: 150, bearish_count: 20 },
            { symbol: 'INTC', bullish_count: 10, bearish_count: 90 }
          ]
        })
      }
      if (url.includes('api.x.com')) {
        return new Response('rate limit', { status: 429 })
      }
      return new Response('not found', { status: 404 })
    }

    const svc = new SocialSentimentService({
      fetchFn: mockFetch,
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })

    // Without X token -> X honestly reports KEY_REQUIRED while Reddit + Stocktwits populate leaderboards
    const snapNoX = await svc.fetchLeaderboard({})
    expect(snapNoX.channels.find((c) => c.channel === 'reddit')?.status).toBe('AVAILABLE')
    expect(snapNoX.channels.find((c) => c.channel === 'stocktwits')?.status).toBe('AVAILABLE')
    expect(snapNoX.channels.find((c) => c.channel === 'x')?.status).toBe('KEY_REQUIRED')
    expect(snapNoX.bullishTop15[0].symbol).toBe('NVDA')
    expect(snapNoX.bearishTop15[0].symbol).toBe('INTC')
    expect(snapNoX.byMentionVolume[0].symbol).toBe('NVDA')
    expect(snapNoX.byStockCount).toHaveLength(3)

    // With X token hitting 429 -> RATE_LIMITED
    const snapRateLimited = await svc.fetchLeaderboard({ xBearerToken: 'super-secret-token-xyz' })
    expect(snapRateLimited.channels.find((c) => c.channel === 'x')?.status).toBe('RATE_LIMITED')

    // Verify secret scrubbing if X fetch throws with token embedded in error
    const secretSvc = new SocialSentimentService({
      fetchFn: async (url) => {
        if (url.includes('api.x.com')) throw new Error('Rejected Bearer super-secret-token-xyz')
        throw new Error('offline')
      }
    })
    const allDown = await secretSvc.fetchLeaderboard({ xBearerToken: 'super-secret-token-xyz' })
    expect(allDown.credibility.dataQuality).toBe('UNAVAILABLE')
    expect(allDown.bullishTop15).toEqual([])
    expect(allDown.bearishTop15).toEqual([])
    const xReport = allDown.channels.find((c) => c.channel === 'x')!
    expect(xReport.reasonEn).not.toContain('super-secret-token-xyz')
    expect(xReport.reasonEn).toContain('[REDACTED]')

    // Pure dedupe check
    const deduped = computeSocialSentimentLeaderboard(
      [
        { id: 'p1', channel: 'reddit', symbol: 'AAPL', authorKey: 'u1', polarity: 'bullish', mentionsWeight: 1, observedAt: '2026-12-16T10:00:00Z' },
        { id: 'p1', channel: 'reddit', symbol: 'AAPL', authorKey: 'u1', polarity: 'bullish', mentionsWeight: 1, observedAt: '2026-12-16T10:00:00Z' }
      ],
      [],
      '2026-12-16T10:00:00Z'
    )
    expect(deduped.byMentionVolume[0].mentionCount).toBe(1)
  })

  it('5. DisclosureDirectoryService: 22 flagship 13F institutions, live 2Q diff (separate share vs weight ppt), Form 4 person grouping, PTR import & Subscription Watcher', async () => {
    expect(FLAGSHIP_13F_INSTITUTIONS).toHaveLength(22)
    const styles = new Set(FLAGSHIP_13F_INSTITUTIONS.map((f) => f.style))
    expect(styles).toEqual(new Set(['long_term_value', 'growth', 'macro_multi_strategy', 'quant_other']))
    expect(FLAGSHIP_13F_INSTITUTIONS.some((f) => f.displayNameEn === 'Berkshire Hathaway')).toBe(true)
    expect(FLAGSHIP_13F_INSTITUTIONS.some((f) => f.displayNameEn === 'Oaktree Capital Management')).toBe(true)
    expect(FLAGSHIP_13F_INSTITUTIONS.some((f) => f.displayNameEn === 'The Baupost Group')).toBe(true)
    expect(FLAGSHIP_13F_INSTITUTIONS.some((f) => f.displayNameEn === 'Himalaya Capital Management')).toBe(true)
    expect(FLAGSHIP_13F_INSTITUTIONS.some((f) => f.displayNameEn === 'Greenwoods Asset Management')).toBe(true)
    expect(FLAGSHIP_13F_INSTITUTIONS.some((f) => f.displayNameEn.includes('Oriental Harbor'))).toBe(true)
    expect(CURATED_FORM4_EXECUTIVES.length).toBeGreaterThanOrEqual(8)
    expect(CURATED_PTR_POLITICIANS.length).toBeGreaterThanOrEqual(6)

    const withCustom = addCustomInstitutionCik(FLAGSHIP_13F_INSTITUTIONS, {
      cik: '1234567',
      displayNameZh: '测试机构',
      displayNameEn: 'Custom Test Fund',
      style: 'long_term_value'
    })
    expect(withCustom).toHaveLength(23)
    expect(withCustom[22].cik).toBe('0001234567')

    // Mock SEC EDGAR 13F (including 13F-NT skipped + Q3 vs Q2 XML where AAPL shares unchanged but weight ppt changes!)
    const xmlQ3 = `<?xml version="1.0"?>
      <informationTable>
        <infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><cusip>037833100</cusip><value>70000</value><shrsOrPrnAmt><sshPrnamt>1000</sshPrnamt></shrsOrPrnAmt></infoTable>
        <infoTable><nameOfIssuer>MICROSOFT CORP</nameOfIssuer><cusip>594918104</cusip><value>20000</value><shrsOrPrnAmt><sshPrnamt>500</sshPrnamt></shrsOrPrnAmt></infoTable>
        <infoTable><nameOfIssuer>NVIDIA CORP</nameOfIssuer><cusip>67066G104</cusip><value>10000</value><shrsOrPrnAmt><sshPrnamt>200</sshPrnamt></shrsOrPrnAmt></infoTable>
      </informationTable>`
    const xmlQ2 = `<?xml version="1.0"?>
      <informationTable>
        <infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><cusip>037833100</cusip><value>50000</value><shrsOrPrnAmt><sshPrnamt>1000</sshPrnamt></shrsOrPrnAmt></infoTable>
        <infoTable><nameOfIssuer>MICROSOFT CORP</nameOfIssuer><cusip>594918104</cusip><value>30000</value><shrsOrPrnAmt><sshPrnamt>700</sshPrnamt></shrsOrPrnAmt></infoTable>
        <infoTable><nameOfIssuer>COCA COLA CO</nameOfIssuer><cusip>191216100</cusip><value>20000</value><shrsOrPrnAmt><sshPrnamt>400</sshPrnamt></shrsOrPrnAmt></infoTable>
      </informationTable>`

    const form4Xml = `<?xml version="1.0"?>
      <ownershipDocument>
        <issuer><issuerName>NVIDIA CORP</issuerName><issuerTradingSymbol>NVDA</issuerTradingSymbol></issuer>
        <reportingOwner>
          <reportingOwnerId><rptOwnerName>Huang Jen-Hsun</rptOwnerName></reportingOwnerId>
          <reportingOwnerRelationship><isOfficer>1</isOfficer><officerTitle>President and CEO</officerTitle></reportingOwnerRelationship>
        </reportingOwner>
        <nonDerivativeTable>
          <nonDerivativeTransaction>
            <transactionDate><value>2026-12-10</value></transactionDate>
            <transactionCoding><transactionCode>S</transactionCode></transactionCoding>
            <transactionAmounts>
              <transactionShares><value>120000</value></transactionShares>
              <transactionPricePerShare><value>142.50</value></transactionPricePerShare>
            </transactionAmounts>
          </nonDerivativeTransaction>
        </nonDerivativeTable>
      </ownershipDocument>`

    const mockSecFetch = async (url: string): Promise<Response> => {
      if (url.endsWith('CIK0001067983.json')) {
        return jsonResponse({
          name: 'BERKSHIRE HATHAWAY INC',
          filings: {
            recent: {
              form: ['13F-NT', '13F-HR', '13F-HR'],
              accessionNumber: ['0000950123-26-000001', '0000950123-26-000002', '0000950123-26-000003'],
              filingDate: ['2026-11-15', '2026-11-14', '2026-08-14'],
              reportDate: ['2026-09-30', '2026-09-30', '2026-06-30']
            }
          }
        })
      }
      if (url.includes('000095012326000002/index.json')) {
        return jsonResponse({ directory: { item: [{ name: 'infotable_q3.xml' }] } })
      }
      if (url.includes('000095012326000003/index.json')) {
        return jsonResponse({ directory: { item: [{ name: 'infotable_q2.xml' }] } })
      }
      if (url.endsWith('infotable_q3.xml')) return textResponse(xmlQ3, 200, 'application/xml')
      if (url.endsWith('infotable_q2.xml')) return textResponse(xmlQ2, 200, 'application/xml')
      if (url.endsWith('CIK0001045810.json')) {
        return jsonResponse({
          filings: {
            recent: {
              form: ['4'],
              accessionNumber: ['0001045810-26-000222'],
              primaryDocument: ['xslF345X05/form4_nvda.xml']
            }
          }
        })
      }
      if (url.endsWith('form4_nvda.xml')) return textResponse(form4Xml, 200, 'application/xml')
      return new Response('not found', { status: 404 })
    }

    const discSvc = new DisclosureDirectoryService({
      fetchFn: mockSecFetch,
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })

    const diff13f = await discSvc.fetch13fInstitutionQuarterlyDiff('0001067983')
    expect(diff13f.credibility.dataQuality).toBe('CONFIRMED')
    expect(diff13f.hasPriorQuarter).toBe(true)
    expect(diff13f.newCount).toBe(1) // NVDA
    expect(diff13f.decreasedCount).toBe(1) // MSFT (700 -> 500)
    expect(diff13f.exitedCount).toBe(1) // KO
    expect(diff13f.unchangedCount).toBe(1) // AAPL (shares 1000 -> 1000 even though weight jumped +20 ppt!)

    const aaplRow = diff13f.holdings.find((h) => h.symbol === 'AAPL')!
    expect(aaplRow.changeKind).toBe('unchanged')
    expect(aaplRow.shareDelta).toBe(0)
    expect(aaplRow.shareChangePct).toBe(0)
    expect(aaplRow.weightChangePpt).toBe(20) // 70% - 50% = +20.0 ppt!
    expect(diff13f.largestAdd?.symbol).toBe('NVDA')
    expect(diff13f.largestCut?.symbol).toBe('KO')

    // Form 4 person-grouped parsing + XXE guard
    const form4Res = await discSvc.fetchForm4ExecutiveActivity('0001045810')
    expect(form4Res.credibility.dataQuality).toBe('CONFIRMED')
    expect(form4Res.groups).toHaveLength(1)
    expect(form4Res.groups[0].personName).toBe('Huang Jen-Hsun')
    expect(form4Res.groups[0].trades[0].actionKind).toBe('sell')
    expect(form4Res.groups[0].trades[0].transactionCode).toBe('S')
    expect(() =>
      parseSecForm4Xml('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><ownershipDocument/>', {
        secFilingUrl: 'https://www.sec.gov/test.xml',
        accessionNo: 'test'
      })
    ).toThrow(/XXE/i)

    // Compliant PTR JSON import
    const ptrRes = importOfficialPtrDisclosures(
      JSON.stringify([
        {
          personName: 'Nancy Pelosi',
          symbol: 'NVDA',
          tradeType: 'purchase',
          transactionDate: '2026-11-20',
          disclosureDate: '2026-12-01',
          amountRangeUsd: '$1,000,001 - $5,000,000'
        }
      ])
    )
    expect(ptrRes.errors).toEqual([])
    expect(ptrRes.records).toHaveLength(1)
    expect(ptrRes.records[0].chamber).toBe('House')

    // Disclosure Update Watcher -> writes unread rows to disclosure_inbox_items idempotently
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const discRepo = new FundDisclosureRepository(engine)
    discRepo.upsertSubscription({
      entityKind: 'institution_13f',
      entityId: 'inst-berkshire',
      displayName: 'Berkshire Hathaway',
      externalIdentifier: '0001067983',
      notifyOnNewFiling: true
    })

    const notices = [
      {
        entityKind: 'institution_13f' as const,
        entityId: 'inst-berkshire',
        filingKey: '0000950123-26-000002',
        symbol: 'AAPL',
        referencedSymbols: ['AAPL', 'NVDA'],
        titleZh: '伯克希尔 Q3 13F 持仓披露更新',
        titleEn: 'Berkshire Hathaway Q3 13F Filing Update',
        filingDate: '2026-11-14',
        disclosedAt: '2026-11-14T21:00:00Z',
        sourceUrl: diff13f.secFilingUrl
      }
    ]
    const w1 = discSvc.checkDisclosureSubscriptionUpdates(discRepo, notices, {
      heldDirectSymbols: [],
      heldFundUnderlyingSymbols: ['NVDA']
    })
    expect(w1.newInboxItemsWritten).toBe(1)
    expect(w1.portfolioRelatedCount).toBe(1)

    // Idempotent second run writes 0 duplicates
    const w2 = discSvc.checkDisclosureSubscriptionUpdates(discRepo, notices, {
      heldFundUnderlyingSymbols: ['NVDA']
    })
    expect(w2.newInboxItemsWritten).toBe(0)
    expect(discRepo.listInboxItems({ unreadOnly: true, portfolioRelatedOnly: true })).toHaveLength(1)
  })

  it('6. RealCalendarService: official FOMC/BLS/Nasdaq parsing, zero synthetic dates, strict held vs watchlist/comparison isolation & cross-account fund dedupe', async () => {
    const fedHtml = `
      <div class="panel">
        <h4>2026 FOMC Meetings</h4>
        <div class="fomc-meeting__month"><strong>December</strong></div>
        <div class="fomc-meeting__date">16-17*</div>
      </div>`
    const blsHtml = `<table><tr><td>December 10, 2026</td><td>08:30 AM</td></tr></table>`
    const nasdaqJson = {
      data: {
        rows: [
          { symbol: 'NVDA', name: 'NVIDIA Corp.', time: 'time-after-hours', epsForecast: '$1.12', fiscalQuarterEnding: 'Oct/2026' },
          { symbol: 'ORCL', name: 'Oracle Corp.', time: 'time-pre-market', epsForecast: '$1.50', fiscalQuarterEnding: 'Nov/2026' }
        ]
      }
    }

    const calSvc = new RealCalendarService({
      fetchFn: async (url) => {
        if (url.includes('federalreserve.gov')) return textResponse(fedHtml, 200, 'text/html')
        if (url.includes('bls.gov')) return textResponse(blsHtml, 200, 'text/html')
        if (url.includes('api.nasdaq.com')) return jsonResponse(nasdaqJson)
        return new Response('not found', { status: 404 })
      },
      nowProvider: () => new Date('2026-12-01T08:00:00Z')
    })

    const macro = await calSvc.fetchPublicMacroCalendar()
    expect(macro.credibility.dataQuality).toBe('CONFIRMED')
    expect(macro.events).toHaveLength(2)
    const fomc = macro.events.find((e) => e.kind === 'MACRO_FOMC')!
    expect(fomc.dateIso).toBe('2026-12-17')
    expect(fomc.isIcsEligible).toBe(true)
    expect(fomc.originalTimezone).toBe('America/New_York')
    expect(fomc.beijingTimeDisplay).toContain('2026-12-18 03:00')

    // Earnings + strict isolation:
    //  - 270042 held in 2 accounts -> NVDA heldFundCount MUST be 1 (deduplicated!), NOT 2!
    //  - ORCL is ONLY in comparisonFunds & watchlistFunds -> isHeldRelated MUST be false!
    const earnings = await calSvc.fetchPublicEarningsCalendar('2026-12-17', {
      heldDirectSymbols: [],
      heldFunds: [
        { fundCode: '270042', fundName: 'GF Nasdaq-100 A', accountId: 'acc-1', holdings: [{ symbol: 'NVDA' }] },
        { fundCode: '270042', fundName: 'GF Nasdaq-100 A', accountId: 'acc-2', holdings: [{ symbol: 'NVDA' }] }
      ],
      watchlistFunds: [
        { fundCode: '019547', fundName: 'ChinaAMC Tech', holdings: [{ symbol: 'ORCL' }] }
      ],
      comparisonFunds: [
        { fundCode: '161128', fundName: 'E Fund Info Tech', holdings: [{ symbol: 'ORCL' }] }
      ]
    })

    const nvdaEv = earnings.events.find((e) => e.symbol === 'NVDA')!
    const orclEv = earnings.events.find((e) => e.symbol === 'ORCL')!
    expect(nvdaEv.isHeldRelated).toBe(true)
    expect(nvdaEv.heldFundCount).toBe(1) // Strictly deduplicated across acc-1 & acc-2!
    expect(nvdaEv.matchedHeldFundCodes).toEqual(['270042'])

    expect(orclEv.isHeldRelated).toBe(false) // Zero pollution from watchlist/comparison!
    expect(orclEv.heldFundCount).toBe(0)
    expect(orclEv.matchedWatchlistFundCodes).toEqual(['019547'])
    expect(orclEv.matchedComparisonFundCodes).toEqual(['161128'])

    // Offline -> honest UNAVAILABLE, ZERO synthetic today+N events
    const offlineCal = new RealCalendarService({
      fetchFn: async () => {
        throw new Error('offline')
      }
    })
    const offlineMacro = await offlineCal.fetchPublicMacroCalendar()
    expect(offlineMacro.credibility.dataQuality).toBe('UNAVAILABLE')
    expect(offlineMacro.events).toEqual([])
    expect(annotateCalendarPortfolioRelevance([], {})).toEqual([])
  })

  it('7. RecurringSipSettlementService: DAILY_TRADING_DAY deferral, official-NAV gate, quota warnings & lastSettledNavDate idempotency', async () => {
    // Saturday 2026-12-19 + Monday holiday 2026-12-21 -> defers to Tuesday 2026-12-22
    const deferral = resolveNextTradingDayIso('2026-12-19', new Set(['2026-12-21']))
    expect(deferral).toEqual({ effectiveDate: '2026-12-22', deferred: true })

    // Exact BigInt units math: 1000.00 CNY, 0 bps fee, NAV 2.500000 -> 400.00000000 units
    const units = computeSipSettledUnits({
      grossAmountMinor: 100_000,
      feeBps: 0,
      currency: 'CNY',
      officialNavScaled: Math.round(2.5 * PRICE_SCALE)
    })
    expect(units.quantityScaled).toBe(400 * QTY_SCALE)

    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const groupRow = engine.get<{ id: string }>('SELECT id FROM portfolio_groups LIMIT 1')!
    engine.run(
      `INSERT INTO accounts (id, name, institution, account_type, default_currency, is_liquid_cash, include_in_investment, group_id, archived)
       VALUES ('acc-sip', 'Fund Acc', 'Local', 'fund_platform', 'CNY', 0, 1, ?, 0)`,
      groupRow.id
    )
    engine.run(
      `INSERT INTO assets (id, symbol, name, market, asset_class, currency, price_unit, quote_mode, tracking_mode, lot_size_scaled, allow_fractional, default_fee_bps, include_in_investment, account_id, archived)
       VALUES ('asset-270042', '270042', 'GF Nasdaq-100 A', 'CN_OTC_FUND', 'mutual_fund', 'CNY', 'unit_nav', 'auto', 'ledger', 100000000, 1, 15, 1, 'acc-sip', 0)`
    )

    const sipRepo = new RecurringInvestmentRepository(engine)
    const plan = sipRepo.upsertPlan({
      assetId: 'asset-270042',
      accountId: 'acc-sip',
      amountMinor: 50_000, // 500 CNY
      currency: 'CNY',
      frequency: 'DAILY_TRADING_DAY',
      nextRunDate: '2026-12-16',
      active: true,
      autoPostOnNav: true
    })

    // 7a. Reference estimate (isOfficialNav: false) MUST NOT settle!
    const waiting = await evaluateAndSettleRecurringSipPlans([plan], {
      asOfDate: '2026-12-16',
      officialNavLookup: () => ({
        assetId: 'asset-270042',
        navDate: '2026-12-16',
        navScaled: Math.round(2.5 * PRICE_SCALE),
        currency: 'CNY',
        isOfficialNav: false,
        dataQuality: 'REALTIME_ESTIMATE'
      })
    })
    expect(waiting[0].status).toBe('waiting_official_nav')

    // 7b. Confirmed official NAV + quota cap warning (cap 100 CNY < plan 500 CNY) -> settles once + warns
    const postedProposals: string[] = []
    const cred = createCredibilityMetadata({ source: 'eastmoney_f10', dataQuality: 'CONFIRMED' })
    const limitedQuota: IndependentQdiiQuotaRow = {
      fundCode: '270042',
      fundNameZh: '广发纳斯达克100',
      fundNameEn: 'GF Nasdaq-100',
      category: 'nasdaq100',
      currency: 'CNY',
      statusField: { value: 'limited', quality: 'CONFIRMED' },
      dailyLimitMinorField: { value: 10_000, quality: 'CONFIRMED' },
      ytdReturnBpsField: { value: 2400, quality: 'CONFIRMED' },
      oneYearReturnBpsField: { value: 2900, quality: 'CONFIRMED' },
      credibility: cred
    }

    const settled = await evaluateAndSettleRecurringSipPlans([plan], {
      asOfDate: '2026-12-16',
      officialNavLookup: () => ({
        assetId: 'asset-270042',
        navDate: '2026-12-16',
        navScaled: Math.round(2.5 * PRICE_SCALE),
        currency: 'CNY',
        isOfficialNav: true,
        dataQuality: 'CONFIRMED'
      }),
      quotaLookup: () => limitedQuota,
      postLedgerBuy: (prop) => {
        postedProposals.push(prop.idempotencyKey)
        return 'evt-sip-1'
      },
      repo: sipRepo
    })
    expect(settled[0].status).toBe('settled')
    expect(settled[0].postedLedgerEventId).toBe('evt-sip-1')
    expect(settled[0].quotaWarning?.severity).toBe('exceeds_daily_limit')
    expect(settled[0].nextRunDate).toBe('2026-12-17')
    expect(postedProposals).toHaveLength(1)

    // 7c. Replay on same date with persisted lastSettledNavDate -> idempotent 'already_settled'
    const refreshedPlan = sipRepo.getPlanById(plan.id)!
    expect(refreshedPlan.lastSettledNavDate).toBe('2026-12-16')
    const replay = await evaluateAndSettleRecurringSipPlans(
      [{ ...refreshedPlan, nextRunDate: '2026-12-16' }],
      {
        asOfDate: '2026-12-16',
        officialNavLookup: () => ({
          assetId: 'asset-270042',
          navDate: '2026-12-16',
          navScaled: Math.round(2.5 * PRICE_SCALE),
          currency: 'CNY',
          isOfficialNav: true,
          dataQuality: 'CONFIRMED'
        }),
        postLedgerBuy: () => {
          postedProposals.push('SHOULD_NOT_RUN')
          return 'evt-dup'
        }
      }
    )
    expect(replay[0].status).toBe('already_settled')
    expect(postedProposals).toHaveLength(1)
  })

  it('8. PortfolioRiskBacktestService: separates actual vs current-weights simulation with anti-lookahead disclaimer, max drawdown, recovery & Sharpe', () => {
    const actualSeries = [
      { date: '2025-01-02', value: 1.0 },
      { date: '2025-04-01', value: 1.2 }, // peak
      { date: '2025-07-01', value: 0.9 }, // -25% trough
      { date: '2025-10-01', value: 1.25 }, // recovered above 1.2
      { date: '2026-01-02', value: 1.32 }
    ]
    const benchSeries = [
      { date: '2025-01-02', value: 100 },
      { date: '2025-04-01', value: 110 },
      { date: '2025-07-01', value: 99 },
      { date: '2025-10-01', value: 112 },
      { date: '2026-01-02', value: 120 }
    ]

    const actualRes = runPortfolioRiskBacktest({
      mode: 'actual_historical_portfolio',
      actualPortfolioSeries: actualSeries,
      benchmarkSymbol: '^NDX',
      benchmarkSeries: benchSeries,
      riskFreeRateBps: 200,
      returnFrequency: 'daily'
    })
    expect(actualRes.isHypotheticalSimulation).toBe(false)
    expect(actualRes.antiLookaheadDisclaimerEn).toBeNull()
    expect(actualRes.credibility.dataQuality).toBe('CONFIRMED')
    expect(actualRes.series[0].portfolioIndex).toBe(100)
    expect(actualRes.series[0].benchmarkIndex).toBe(100)
    expect(actualRes.portfolioMetrics!.totalReturnBps).toBe(3200)
    expect(actualRes.portfolioMetrics!.maxDrawdown).toMatchObject({
      depthBps: -2500,
      peakDate: '2025-04-01',
      troughDate: '2025-07-01',
      recoveryDate: '2025-10-01'
    })
    expect(actualRes.portfolioMetrics!.sharpeRatio).not.toBeNull()
    expect(actualRes.excessTotalReturnBps).toBe(1200) // 32% - 20% = +12%

    const simRes = runPortfolioRiskBacktest({
      mode: 'current_weights_simulation',
      rebalanceFrequency: 'quarterly',
      simulationComponents: [
        { symbol: 'QQQ', weightBps: 6000, priceSeries: actualSeries },
        { symbol: 'GLD', weightBps: 4000, priceSeries: benchSeries }
      ],
      benchmarkSymbol: '^GSPC',
      benchmarkSeries: benchSeries
    })
    expect(simRes.isHypotheticalSimulation).toBe(true)
    expect(simRes.antiLookaheadDisclaimerZh).toContain('前视偏差')
    expect(simRes.antiLookaheadDisclaimerEn).toContain('look-ahead')
    expect(simRes.series).toHaveLength(5)

    // Insufficient history -> honest UNAVAILABLE
    const emptyRes = runPortfolioRiskBacktest({
      mode: 'actual_historical_portfolio',
      actualPortfolioSeries: [{ date: '2026-01-01', value: 1.0 }]
    })
    expect(emptyRes.credibility.dataQuality).toBe('UNAVAILABLE')
    expect(emptyRes.portfolioMetrics).toBeNull()
  })

  it('9. ProAlertsAndBriefService: outage-immune QDII quota change detector, 52W drawdown hysteresis & privacy-safe Morning Daily Brief', () => {
    const confirmedCred = createCredibilityMetadata({ source: 'eastmoney_f10', dataQuality: 'CONFIRMED' })
    const unavailableCred = createUnavailableCredibility({
      source: 'eastmoney_f10',
      reasonCode: 'TIMEOUT',
      reasonZh: '网络超时',
      reasonEn: 'Timeout'
    })

    const makeQuota = (
      fundCode: string,
      status: IndependentQdiiQuotaRow['statusField']['value'],
      limitMinor: number | null,
      quality: 'CONFIRMED' | 'UNAVAILABLE' = 'CONFIRMED'
    ): IndependentQdiiQuotaRow => ({
      fundCode,
      fundNameZh: `基金 ${fundCode}`,
      fundNameEn: `Fund ${fundCode}`,
      category: 'nasdaq100',
      currency: 'CNY',
      statusField: { value: status, quality },
      dailyLimitMinorField: { value: limitMinor, quality },
      ytdReturnBpsField: { value: 2000, quality },
      oneYearReturnBpsField: { value: 2500, quality },
      credibility: quality === 'CONFIRMED' ? confirmedCred : unavailableCred
    })

    const quotaAlerts = detectQdiiQuotaChanges(
      [
        makeQuota('161130', 'suspended', 0),
        makeQuota('270042', 'limited', 10_000),
        makeQuota('017028', 'suspended', 0)
      ],
      [
        makeQuota('161130', 'limited', 50_000), // verified reopen!
        makeQuota('270042', 'limited', 100_000), // verified relax!
        makeQuota('017028', 'unknown', null, 'UNAVAILABLE') // outage -> MUST NOT alert!
      ],
      '2026-12-16T01:00:00Z'
    )
    expect(quotaAlerts).toHaveLength(2)
    expect(quotaAlerts.find((a) => a.fundCode === '161130')?.changeKind).toBe('quota_reopened')
    expect(quotaAlerts.find((a) => a.fundCode === '270042')?.changeKind).toBe('quota_relaxed')
    expect(quotaAlerts.some((a) => a.fundCode === '017028')).toBe(false)

    // 52W drawdown hysteresis via MarketAlertsRepository
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const alertsRepo = new MarketAlertsRepository(engine)
    const riskRepo = new PortfolioRiskRepository(engine)

    const ndxRule = alertsRepo.upsertAlert({
      symbol: '^NDX',
      market: 'US',
      ruleType: 'drawdown_from_peak_bps',
      triggerThreshold: -1000, // fire at -10% drawdown
      hysteresisBand: 300, // must recover above -7% to re-arm
      cooldownMinutes: 60,
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00'
    })

    // -11% drawdown during daytime -> fires!
    const ev1 = evaluateIndexAndWatchlistDrawdownAlerts(
      [ndxRule],
      [{ symbol: '^NDX', currentPrice: 17_800, peak52wOrAllTimePrice: 20_000, peakKind: '52w', dataQuality: 'CONFIRMED' }],
      { nowIso: '2026-12-16T14:00:00Z', localHhMm: '14:00', alertsRepo }
    )
    expect(ev1[0].observedDrawdownBps).toBe(-1100)
    expect(ev1[0].evaluation?.shouldFire).toBe(true)
    expect(ev1[0].evaluation?.nextArmedState).toBe('triggered_waiting_reset')

    // -9.5% drawdown (still inside hysteresis band) -> suppressed, stays waiting reset
    const ev2 = evaluateIndexAndWatchlistDrawdownAlerts(
      [alertsRepo.getAlertById(ndxRule.id)!],
      [{ symbol: '^NDX', currentPrice: 18_100, peak52wOrAllTimePrice: 20_000, peakKind: '52w', dataQuality: 'CONFIRMED' }],
      { nowIso: '2026-12-16T15:00:00Z', localHhMm: '15:00', alertsRepo }
    )
    expect(ev2[0].evaluation?.shouldFire).toBe(false)
    expect(ev2[0].evaluation?.suppressedReason).toBe('waiting_hysteresis_reset')

    // -6% drawdown (recovered past -7% band) -> re-arms!
    const ev3 = evaluateIndexAndWatchlistDrawdownAlerts(
      [alertsRepo.getAlertById(ndxRule.id)!],
      [{ symbol: '^NDX', currentPrice: 18_800, peak52wOrAllTimePrice: 20_000, peakKind: '52w', dataQuality: 'CONFIRMED' }],
      { nowIso: '2026-12-16T16:00:00Z', localHhMm: '16:00', alertsRepo }
    )
    expect(ev3[0].evaluation?.nextArmedState).toBe('armed')

    // Morning Portfolio Daily Brief with Privacy Canary 8362517 (83,625.17 CNY)
    const briefPrivate = generateMorningDailyBrief({
      briefDate: '2026-12-16',
      locale: 'zh-CN',
      baseCurrency: 'CNY',
      privacyMode: true,
      confirmedTotalPnlBaseMinor: 8_362_517,
      confirmedPortfolioReturnBps: 145,
      confirmedFundsCount: 3,
      totalTrackedFundsCount: 4,
      fundContributions: [
        { fundCode: '270042', fundNameZh: '广发纳斯达克100A', fundNameEn: 'GF Nasdaq-100 A', confirmedPnlBaseMinor: 8_362_517, confirmedChangeBps: 185 },
        { fundCode: '164701', fundNameZh: '汇添富黄金', fundNameEn: 'Gold LOF', confirmedPnlBaseMinor: -120_000, confirmedChangeBps: -45 }
      ],
      indices: [
        { symbol: '^NDX', nameZh: '纳斯达克100', nameEn: 'Nasdaq-100', changeBps: 120, drawdownFrom52wPeakBps: -320, dataQuality: 'CONFIRMED' },
        { symbol: '^GSPC', nameZh: '标普500', nameEn: 'S&P 500', changeBps: 75, drawdownFrom52wPeakBps: -180, dataQuality: 'CONFIRMED' },
        { symbol: '^DJI', nameZh: '道琼斯', nameEn: 'Dow Jones', changeBps: 40, drawdownFrom52wPeakBps: -210, dataQuality: 'CONFIRMED' }
      ],
      todayRelatedEarnings: [
        { symbol: 'NVDA', companyName: 'NVIDIA Corp.', beijingTimeDisplay: '2026-12-17 05:15 (北京时间)', heldFundCount: 2, matchedDirectly: false }
      ],
      quotaAlerts,
      upcomingSipCount: 2,
      settledSipCount: 1,
      riskRepo
    })

    expect(dailyBriefRecordSchema.safeParse(briefPrivate.record).success).toBe(true)
    expect(briefPrivate.navConfirmationRatioPct).toBe(75)
    expect(briefPrivate.topContributor?.fundCode).toBe('270042')
    expect(briefPrivate.topDrag?.fundCode).toBe('164701')

    // Hard Privacy Canary: ZERO raw monetary amount leakage when privacyMode = true!
    const serialized = JSON.stringify(briefPrivate)
    expect(serialized).not.toContain('83,625.17')
    expect(serialized).not.toContain('83625.17')
    expect(briefPrivate.notificationBodyZh).not.toContain('83,625')
    expect(briefPrivate.notificationBodyEn).not.toContain('83,625')
    expect(riskRepo.getDailyBrief('2026-12-16', 'zh-CN')?.id).toBe(briefPrivate.record.id)
  })
})
