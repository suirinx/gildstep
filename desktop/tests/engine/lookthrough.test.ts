import { describe, expect, it } from 'vitest'
import type {
  AssetClass,
  AssetRecord,
  ComputedPosition,
  FundDisclosureRecord,
  Market
} from '../../src/shared/types/domain'
import {
  computeSingleLayerLookthrough,
  normalizeUnderlyingKey,
  parseFundDisclosureCsv
} from '../../src/shared/engine/lookthrough'
import { toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

function makePosition(
  id: string,
  symbol: string,
  name: string,
  market: Market,
  assetClass: AssetClass,
  marketValueBaseMinor: number
): ComputedPosition {
  const asset: AssetRecord = {
    id,
    symbol,
    market,
    assetClass,
    name,
    currency: 'CNY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty(100),
    allowFractional: false,
    minTradeMinor: 0,
    defaultFeeBps: 5,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: 'grp-1',
    metadataJson: null,
    archived: false
  }
  return {
    assetId: id,
    asset,
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    quantityScaled: toScaledQty(100),
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: toScaledPrice(10),
    costBasisMinor: marketValueBaseMinor,
    costBasisBaseMinor: marketValueBaseMinor,
    marketPriceScaled: toScaledPrice(10),
    priceSource: 'test',
    priceUnit: 'share',
    quoteAt: '2026-06-15T15:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: marketValueBaseMinor,
    marketValueBaseMinor,
    fxRateToBaseMicros: toFxMicros(1),
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    interestBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 0,
    totalNetPnlBaseMinor: 0,
    returnRatio: 0
  }
}

describe('Single-Layer Fund/ETF Look-Through & CSV Disclosure Parser (v0.4)', () => {
  it('Canonical check: Direct A 5% + Fund F 20% holding A at 8% NAV => A known exposure = 6.6% (660 bps), unknown preserved, zero double counting', () => {
    // Total portfolio = ¥100,000
    // - Direct stock A (600519): ¥5,000 (5% = 500 bps)
    // - Fund F (110011): ¥20,000 (20% = 2000 bps) -> discloses 60% of NAV: A=8%, B=12%, C=40% (undisclosed 40% of fund = 8% of portfolio = 800 bps)
    // - Direct stock D (000858): ¥75,000 (75% = 7500 bps)
    const directA = makePosition('p-a', '600519', '贵州茅台', 'CN_A', 'equity_cn', toMinorUnits(5000, 'CNY'))
    const fundF = makePosition('p-f', '110011', '易方达中小盘', 'CN_OTC_FUND', 'mutual_fund', toMinorUnits(20000, 'CNY'))
    const directD = makePosition('p-d', '000858', '五粮液', 'CN_A', 'equity_cn', toMinorUnits(75000, 'CNY'))

    const disclosureF: FundDisclosureRecord = {
      id: 'disc-1',
      instrumentId: null,
      fundSymbol: '110011',
      fundName: '易方达中小盘',
      reportPeriod: '2026Q1',
      disclosedAt: '2026-04-20',
      templateVersion: 'CSRC-2026-05',
      weightDenominator: 'nav',
      coverageBps: 6000,
      sourceUrl: 'https://example.com/110011-2026q1',
      sourceName: '季报披露',
      holdings: [
        { rank: 1, underlyingSymbol: '600519.SH', underlyingName: '贵州茅台', market: 'CN_A', weightBps: 800 },
        { rank: 2, underlyingSymbol: '00700.HK', underlyingName: '腾讯控股', market: 'HK', weightBps: 1200 },
        { rank: 3, underlyingSymbol: '601318', underlyingName: '中国平安', market: 'CN_A', weightBps: 4000 }
      ],
      createdAt: '2026-04-21T00:00:00Z'
    }

    const result = computeSingleLayerLookthrough({
      asOfDate: '2026-06-15',
      positions: [directA, fundF, directD],
      disclosures: [disclosureF]
    })

    expect(result.totalPortfolioBaseMinor).toBe(toMinorUnits(100000, 'CNY'))

    // Fund F itself MUST NOT appear as an underlying exposure item (zero double-counting!)
    expect(result.items.find((i) => i.underlyingKey === '110011')).toBeUndefined()

    // Stock A merged exposure: direct 5% (500 bps) + indirect 20% * 8% = 1.6% (160 bps) => 6.6% (660 bps)
    const itemA = result.items.find((i) => i.underlyingKey === '600519')!
    expect(itemA.directWeightBps).toBe(500)
    expect(itemA.indirectWeightBps).toBe(160)
    expect(itemA.totalKnownWeightBps).toBe(660)
    expect(itemA.directValueBaseMinor).toBe(toMinorUnits(5000, 'CNY'))
    expect(itemA.indirectValueBaseMinor).toBe(toMinorUnits(1600, 'CNY'))
    expect(itemA.totalKnownValueBaseMinor).toBe(toMinorUnits(6600, 'CNY'))
    expect(itemA.contributors).toHaveLength(2)

    // Known vs Unknown:
    // Direct A (500) + Direct D (7500) + Disclosed Fund F (20% * 60% = 1200) = 9200 bps (92%)
    // Undisclosed Fund F (20% * 40% = 800 bps = 8%) preserved — NEVER re-normalized to 100%!
    expect(result.knownDisclosedBps).toBe(9200)
    expect(result.unknownUndisclosedBps).toBe(800)
    expect(result.knownDisclosedBps + result.unknownUndisclosedBps).toBe(10000)
    expect(result.disclosuresUsed).toHaveLength(1)
    expect(result.staleOrMissingFunds).toHaveLength(0)
  })

  it('Preserves tied ranks (duplicate rank numbers), normalizes symbols, and flags stale or missing funds', () => {
    expect(normalizeUnderlyingKey('600519.SH')).toBe('600519')
    expect(normalizeUnderlyingKey('SH600519')).toBe('600519')
    expect(normalizeUnderlyingKey('700.HK')).toBe('00700')
    expect(normalizeUnderlyingKey('00700', 'HK')).toBe('00700')

    // Active equity fund (not a canonical passive index ETF) MUST keep undisclosed sleeve in unknownUndisclosedBps
    const staleFund = makePosition('f-stale', '110011', '易方达中小盘混合', 'CN_OTC_FUND', 'mutual_fund', toMinorUnits(50000, 'CNY'))
    const missingFund = makePosition('f-miss', '001938', '中欧时代先锋股票', 'CN_OTC_FUND', 'mutual_fund', toMinorUnits(50000, 'CNY'))

    const staleDisclosure: FundDisclosureRecord = {
      id: 'disc-stale',
      instrumentId: null,
      fundSymbol: '110011',
      fundName: '易方达中小盘混合',
      reportPeriod: '2025Q3',
      disclosedAt: '2025-10-20', // > 150 days before 2026-06-15
      templateVersion: 'CSRC-2026-05',
      weightDenominator: 'nav',
      coverageBps: 1000,
      sourceUrl: null,
      sourceName: '季报',
      holdings: [
        // Tied rank 10 for two different stocks
        { rank: 10, underlyingSymbol: '600519', underlyingName: '贵州茅台', market: 'CN_A', weightBps: 500 },
        { rank: 10, underlyingSymbol: '300750', underlyingName: '宁德时代', market: 'CN_A', weightBps: 500 }
      ],
      createdAt: '2025-10-21T00:00:00Z'
    }

    const res = computeSingleLayerLookthrough({
      asOfDate: '2026-06-15',
      positions: [staleFund, missingFund],
      disclosures: [staleDisclosure]
    })

    // Both tied-rank holdings are included (50% * 5% = 2.5% = 250 bps each -> total known = 500 bps)
    expect(res.items).toHaveLength(2)
    expect(res.knownDisclosedBps).toBe(500)
    expect(res.unknownUndisclosedBps).toBe(9500)
    // Both staleFund and missingFund are flagged
    expect(res.staleOrMissingFunds).toHaveLength(2)
    expect(res.staleOrMissingFunds.map((f) => f.symbol).sort()).toEqual(['001938', '110011'])
  })

  it('parseFundDisclosureCsv parses standard CSV, TSV, CSRC-2026-05 Chinese headers & tied ranks', () => {
    const csrcCsv = [
      '\uFEFF序号,证券代码,证券名称,占基金资产净值比例(%),市场',
      '1,600519,贵州茅台,8.50%,CN_A',
      '2,00700,腾讯控股,7.25%,HK',
      '10,601318,中国平安,2.10%,CN_A',
      '10,300750,宁德时代,2.10%,CN_A'
    ].join('\r\n')

    const parsed = parseFundDisclosureCsv(csrcCsv)
    expect(parsed.errors).toHaveLength(0)
    expect(parsed.templateVersion).toBe('CSRC-2026-05')
    expect(parsed.holdings).toHaveLength(4)
    expect(parsed.holdings[0]).toEqual({
      rank: 1,
      underlyingSymbol: '600519',
      underlyingName: '贵州茅台',
      market: 'CN_A',
      weightBps: 850
    })
    // Tied rank 10 preserved!
    expect(parsed.holdings[2].rank).toBe(10)
    expect(parsed.holdings[3].rank).toBe(10)
    expect(parsed.coverageBps).toBe(1995)

    // Standard English TSV with weight_bps
    const englishTsv = [
      'rank\tsymbol\tname\tweight_bps',
      '1\tAAPL\tApple Inc.\t750',
      '2\tMSFT\tMicrosoft\t700'
    ].join('\n')
    const parsedTsv = parseFundDisclosureCsv(englishTsv)
    expect(parsedTsv.errors).toHaveLength(0)
    expect(parsedTsv.templateVersion).toBe('standard-v1')
    expect(parsedTsv.holdings).toHaveLength(2)
    expect(parsedTsv.coverageBps).toBe(1450)
  })
})
