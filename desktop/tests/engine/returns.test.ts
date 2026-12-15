import { describe, expect, it } from 'vitest'
import type {
  AccountRecord,
  AssetRecord,
  PortfolioSnapshotRecord,
  QuoteCacheRecord
} from '@shared/types/domain'
import { ALL_GROUP_SCOPE_KEY } from '@shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '@shared/engine/money'
import {
  buildTradeEventPlan,
  computeAllCashAccountBalances,
  extractExternalCashflows
} from '@shared/engine/ledger'
import { computeAssetPositions, computePortfolioSummary } from '@shared/engine/accounting'
import {
  computeForwardTwrSeries,
  computeXirr,
  externalCashflowsToXirrFlows
} from '@shared/engine/returns'

function makeSnapshot(
  date: string,
  netWorthMinor: number,
  bodExternalCashflowMinor = 0,
  overrides?: Partial<PortfolioSnapshotRecord>
): PortfolioSnapshotRecord {
  return {
    id: `snap-${date}`,
    scope: 'investment',
    groupScopeKey: ALL_GROUP_SCOPE_KEY,
    snapshotDate: date,
    baseCurrency: 'CNY',
    version: 1,
    valuationAsOf: `${date}T16:00:00Z`,
    totalAssetsMinor: netWorthMinor,
    totalLiabilitiesMinor: 0,
    netWorthMinor,
    bodExternalCashflowMinor,
    navUnitMicros: null,
    recalcDirty: false,
    valuationAuditJson: null,
    ...overrides
  }
}

describe('XIRR & Forward-Only BOD TWR Engine (Spec V2.2)', () => {
  it('Acceptance #5: Retained cash dividend inside portfolio (invest 100 on 2025-01-01, receive 5 cash dividend inside portfolio, ending value 105 on 2026-01-01) => XIRR = 5.00% (±0.0001)', () => {
    let n = 0
    const idGen = () => `ret-${++n}`
    const brokerAcc: AccountRecord = {
      id: 'acc-inv',
      name: 'Broker',
      institution: 'TestBroker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'group-core',
      notes: null,
      archived: false
    }
    const bondEtf: AssetRecord = {
      id: 'asset-etf',
      symbol: '511010',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: 'Bond ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(100),
      allowFractional: false,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: true,
      accountId: brokerAcc.id,
      groupId: 'group-core',
      metadataJson: null,
      archived: false
    }

    const depPlan = buildTradeEventPlan({
      input: {
        eventType: 'DEPOSIT',
        eventDate: '2025-01-01',
        accountId: brokerAcc.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(100, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: brokerAcc,
      cashAccount: brokerAcc,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })

    const buyPlan = buildTradeEventPlan({
      input: {
        eventType: 'BUY',
        eventDate: '2025-01-01',
        accountId: brokerAcc.id,
        assetId: bondEtf.id,
        cashAccountId: brokerAcc.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(1),
        unitPriceScaled: toScaledPrice(100),
        grossAmountMinor: toMinorUnits(100, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: brokerAcc,
      cashAccount: brokerAcc,
      asset: bondEtf,
      baseCurrency: 'CNY',
      seqInDay: 2,
      idGenerator: idGen
    })

    // Receive 5 cash dividend retained inside the SAME portfolio cash account
    const divPlan = buildTradeEventPlan({
      input: {
        eventType: 'DIVIDEND',
        eventDate: '2025-07-01',
        accountId: brokerAcc.id,
        assetId: bondEtf.id,
        cashAccountId: brokerAcc.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(5, 'CNY'),
        currency: 'CNY'
      },
      sourceAccount: brokerAcc,
      cashAccount: brokerAcc,
      asset: bondEtf,
      baseCurrency: 'CNY',
      seqInDay: 1,
      idGenerator: idGen
    })

    const events = [...depPlan.events, ...buyPlan.events, ...divPlan.events]
    const posEntries = [...depPlan.positionEntries, ...buyPlan.positionEntries, ...divPlan.positionEntries]
    const cashEntries = [...depPlan.cashEntries, ...buyPlan.cashEntries, ...divPlan.cashEntries]

    // External cashflows inside investment scope MUST NOT treat retained dividend as external flow!
    const extCfs = extractExternalCashflows(events, posEntries, cashEntries, {
      scope: 'investment',
      groupScopeKey: 'group-core'
    })
    expect(extCfs).toHaveLength(1)
    expect(extCfs[0].amountBaseMinor).toBe(10000)

    const quotes = new Map<string, QuoteCacheRecord>([
      [
        bondEtf.id,
        {
          assetId: bondEtf.id,
          officialPriceScaled: toScaledPrice(100),
          prevCloseScaled: null,
          changeBps: null,
          currency: 'CNY',
          priceUnit: 'share',
          quoteAt: '2026-01-01T15:00:00Z',
          fetchedAt: '2026-01-01T15:00:00Z',
          navDate: null,
          source: 'eastmoney',
          manualOverridePriceScaled: null,
          manualOverrideAt: null
        }
      ]
    ])
    const positions = computeAssetPositions([bondEtf], events, posEntries, [], quotes, new Map(), 'CNY', {
      accounts: [brokerAcc]
    })
    const cashBalances = computeAllCashAccountBalances([brokerAcc], events, [], cashEntries)
    const summary = computePortfolioSummary(
      'investment',
      'group-core',
      positions,
      cashBalances,
      0,
      0,
      new Map(),
      'CNY',
      'CNY',
      { externalCashflows: extCfs, asOf: '2026-01-01' }
    )
    expect(summary.netWorthBaseMinor).toBe(10500) // 100 ETF + 5 retained cash dividend

    const xirr = computeXirr(
      externalCashflowsToXirrFlows(extCfs),
      '2026-01-01',
      summary.netWorthBaseMinor
    )
    expect(xirr.status).toBe('ok')
    expect(xirr.rate).not.toBeNull()
    expect(Math.abs(xirr.rate! - 0.05)).toBeLessThanOrEqual(0.0001)
    expect(summary.xirr.status).toBe('ok')
    expect(Math.abs(summary.xirr.rate! - 0.05)).toBeLessThanOrEqual(0.0001)
  })

  it('Acceptance #9: Forward-Only BOD TWR (V_0 = 100, CF_1^BOD = +100, V_1 = 220) => exact 10.00% return; missing price or V_{k-1} + CF_k <= 0 outputs null curve break', () => {
    const res = computeForwardTwrSeries([
      makeSnapshot('2026-01-01', 10000, 0),
      makeSnapshot('2026-01-02', 22000, 10000)
    ])

    expect(res.hasBreaks).toBe(false)
    expect(res.points).toHaveLength(2)
    expect(res.points[0].navUnit).toBeCloseTo(1.0, 10)
    expect(res.points[1].dailyReturn).toBeCloseTo(0.1, 10) // Exact 10.00%, NOT 20%!
    expect(res.points[1].navUnit).toBeCloseTo(1.1, 10)
    expect(res.points[1].breakReason).toBeNull()
    expect(res.cumulativeTwr).toBeCloseTo(0.1, 10)
    expect(res.maxDrawdown).toBe(0)

    // Missing price break
    const missingPriceRes = computeForwardTwrSeries([
      makeSnapshot('2026-01-01', 10000, 0),
      makeSnapshot('2026-01-02', 10500, 0, {
        valuationAuditJson: JSON.stringify({ missingPrice: true, missingAssets: ['asset-1'] })
      })
    ])
    expect(missingPriceRes.hasBreaks).toBe(true)
    expect(missingPriceRes.points[1].dailyReturn).toBeNull()
    expect(missingPriceRes.points[1].navUnit).toBeNull()
    expect(missingPriceRes.points[1].breakReason).toBe('missing_price')
    expect(missingPriceRes.cumulativeTwr).toBeNull()

    // Non-positive denominator (V_{k-1} + CF_k <= 0) break
    const nonPosDenomRes = computeForwardTwrSeries([
      makeSnapshot('2026-01-01', 10000, 0),
      makeSnapshot('2026-01-02', 500, -10000) // 10000 + (-10000) = 0 <= 0
    ])
    expect(nonPosDenomRes.hasBreaks).toBe(true)
    expect(nonPosDenomRes.points[1].dailyReturn).toBeNull()
    expect(nonPosDenomRes.points[1].navUnit).toBeNull()
    expect(nonPosDenomRes.points[1].breakReason).toBe('non_positive_denominator')
    expect(nonPosDenomRes.cumulativeTwr).toBeNull()
  })

  it('TWR calculates maxDrawdown accurately and handles Day-1 unlinked backfill without bogus Day-1 gain', () => {
    // Unlinked backfill on Day 1 (V_0 = 0, CF_1 = +100,000, V_1 = 100,000) => 0% return!
    const backfillRes = computeForwardTwrSeries([
      makeSnapshot('2026-01-01', 0, 0),
      makeSnapshot('2026-01-02', 100000, 100000)
    ])
    expect(backfillRes.hasBreaks).toBe(false)
    expect(backfillRes.points[1].dailyReturn).toBeCloseTo(0, 10)
    expect(backfillRes.points[1].navUnit).toBeCloseTo(1.0, 10)
    expect(backfillRes.cumulativeTwr).toBeCloseTo(0, 10)

    // Peak 1.25 -> trough 1.00 => 20% drawdown
    const ddRes = computeForwardTwrSeries([
      makeSnapshot('2026-01-01', 10000, 0),
      makeSnapshot('2026-01-02', 12500, 0), // +25%, NAV 1.25
      makeSnapshot('2026-01-03', 10000, 0), // -20%, NAV 1.00 (drawdown 0.20)
      makeSnapshot('2026-01-04', 11000, 0)  // +10%, NAV 1.10
    ])
    expect(ddRes.hasBreaks).toBe(false)
    expect(ddRes.cumulativeTwr).toBeCloseTo(0.1, 10)
    expect(ddRes.maxDrawdown).toBeCloseTo(0.2, 10)
  })

  it('XIRR handles edge cases: < 7 days (too_short), missing valuation, insufficient cashflows, negative return, and multiple-root ambiguity (no_unique_root)', () => {
    // < 7 days -> too_short
    const shortRes = computeXirr([{ date: '2026-01-01', amountMinor: -10000 }], '2026-01-05', 10100)
    expect(shortRes).toEqual({ rate: null, status: 'too_short' })

    // Missing ending valuation -> missing_valuation
    const missingRes = computeXirr([{ date: '2025-01-01', amountMinor: -10000 }], '2026-01-01', null)
    expect(missingRes).toEqual({ rate: null, status: 'missing_valuation' })

    // All same-sign cashflows -> insufficient_cashflows
    const sameSignRes = computeXirr([{ date: '2025-01-01', amountMinor: -10000 }], '2026-01-01', 0)
    expect(sameSignRes).toEqual({ rate: null, status: 'insufficient_cashflows' })

    // Negative return (-20% over 1 year)
    const lossRes = computeXirr([{ date: '2025-01-01', amountMinor: -10000 }], '2026-01-01', 8000)
    expect(lossRes.status).toBe('ok')
    expect(lossRes.rate).toBeCloseTo(-0.2, 6)

    // Multi-root classic textbook cashflow: -100 at t=0, +230 at t=1, -132 at t=2
    // Has TWO positive real roots: r = 10% (0.10) and r = 20% (0.20) => must report no_unique_root!
    const multiRootRes = computeXirr(
      [
        { date: '2024-01-01', amountMinor: -10000 },
        { date: '2024-12-31', amountMinor: 23000 } // 365 days (2024 is leap year -> 365 days is Dec 31)
      ],
      '2025-12-31', // +365 days -> exact t=2
      -13200
    )
    expect(multiRootRes).toEqual({ rate: null, status: 'no_unique_root' })

    // Multi-cashflow irregular dates: verify solved rate yields NPV === 0
    const multiCf = computeXirr(
      [
        { date: '2025-01-01', amountMinor: -100000 },
        { date: '2025-05-01', amountMinor: -50000 },
        { date: '2025-09-01', amountMinor: 20000 }
      ],
      '2026-01-01',
      150000
    )
    expect(multiCf.status).toBe('ok')
    expect(multiCf.rate).not.toBeNull()
    const r = multiCf.rate!
    const npv =
      -100000 +
      -50000 / Math.pow(1 + r, 120 / 365) +
      20000 / Math.pow(1 + r, 243 / 365) +
      150000 / Math.pow(1 + r, 365 / 365)
    expect(Math.abs(npv)).toBeLessThan(1e-4)
  })

  it('TWR handles missing FX break and does not bridge cumulative TWR or maxDrawdown across gaps', () => {
    const res = computeForwardTwrSeries([
      makeSnapshot('2026-01-01', 10000, 0),
      makeSnapshot('2026-01-02', 11000, 0, {
        valuationAuditJson: JSON.stringify({ missingFx: true, missingFxPairs: ['USD/CNY'] })
      }),
      makeSnapshot('2026-01-03', 10000, 0),
      makeSnapshot('2026-01-04', 11000, 0),
      makeSnapshot('2026-01-05', 9900, 0) // -10% from Day 4 peak
    ])
    expect(res.hasBreaks).toBe(true)
    expect(res.cumulativeTwr).toBeNull()
    expect(res.points[1].dailyReturn).toBeNull()
    expect(res.points[1].navUnit).toBeNull()
    expect(res.points[1].breakReason).toBe('missing_fx')
    expect(res.points[2].dailyReturn).toBeNull()
    expect(res.points[2].breakReason).toBe('prior_valuation_missing')
    // Day 4 has valid Day 3 & Day 4 valuations => standalone daily return +10%
    expect(res.points[3].dailyReturn).toBeCloseTo(0.1, 10)
    // Day 5 drops 10% from Day 4 inside unbroken post-gap segment
    expect(res.points[4].dailyReturn).toBeCloseTo(-0.1, 10)
    expect(res.maxDrawdown).toBeCloseTo(0.1, 10)

    // Regression: negative first return immediately after a curve break anchors peak at baseNav = 1.0
    const postBreakDrop = computeForwardTwrSeries([
      makeSnapshot('2026-01-01', 10000, 0),
      makeSnapshot('2026-01-02', 10500, 0, {
        valuationAuditJson: JSON.stringify({ missingPrice: true })
      }),
      makeSnapshot('2026-01-03', 10000, 0),
      makeSnapshot('2026-01-04', 8000, 0) // -20% on first valid post-break return
    ])
    expect(postBreakDrop.hasBreaks).toBe(true)
    expect(postBreakDrop.points[3].dailyReturn).toBeCloseTo(-0.2, 10)
    expect(postBreakDrop.points[3].navUnit).toBeCloseTo(0.8, 10)
    expect(postBreakDrop.maxDrawdown).toBeCloseTo(0.2, 10)
  })

  it('Invariant: XIRR Rolle critical-point root isolation rejects arbitrarily close multiple roots (10.1%, 10.2%, 50%) as no_unique_root and never overflows on long spans', () => {
    // Exact Invariant:counterexample:
    // (x - 1.101)(x - 1.102)(x - 1.5) = x^3 - 3.703 x^2 + 4.517802 x - 1.819953
    // 365-day spaced cashflows => 3 positive roots at r = 10.1%, 10.2%, 50.0%
    const res = computeXirr(
      [
        { date: '2020-01-01', amountMinor: -1_000_000_000 },
        { date: '2020-12-31', amountMinor: 3_703_000_000 }, // +365 days (2020 is leap year)
        { date: '2021-12-31', amountMinor: -4_517_802_000 } // +730 days
      ],
      '2022-12-31', // +1095 days
      1_819_953_000
    )
    expect(res).toEqual({ rate: null, status: 'no_unique_root' })

    // Verify exact 100-year span does NOT overflow Math.exp for negative rates (scaled Dirichlet)
    const centuryRes = computeXirr(
      [{ date: '1925-01-01', amountMinor: -1_000_000 }],
      '2025-01-01',
      500_000 // ~-0.69% annualized over 100 years
    )
    expect(centuryRes.status).toBe('ok')
    expect(centuryRes.rate).not.toBeNull()
    expect(centuryRes.rate!).toBeCloseTo(Math.pow(0.5, 365 / 36525) - 1, 5)
  })

  it('Hardening: 65-term 3-root series (10.1%, 10.2%, 10.3%) rejects as no_unique_root, and BigInt same-day merge eliminates MAX_SAFE_INTEGER cancellation drift', () => {
    // Exact Hardening:counterexample:
    // P(x) = -(1000x - 1101)(1000x - 1102)(1000x - 1103)(1 + x + ... + x^61)
    // Multiply polynomials exactly in BigInt:
    const polyMul = (a: bigint[], b: bigint[]): bigint[] => {
      const out = new Array<bigint>(a.length + b.length - 1).fill(0n)
      for (let i = 0; i < a.length; i += 1) {
        for (let j = 0; j < b.length; j += 1) {
          out[i + j] += a[i] * b[j]
        }
      }
      return out
    }
    let poly: bigint[] = [-1n]
    poly = polyMul(poly, [-1101n, 1000n]) // 1000x - 1101
    poly = polyMul(poly, [-1102n, 1000n]) // 1000x - 1102
    poly = polyMul(poly, [-1103n, 1000n]) // 1000x - 1103
    poly = polyMul(poly, new Array<bigint>(62).fill(1n)) // 1 + x + ... + x^61
    expect(poly).toHaveLength(65)

    // Descending powers: coeff of x^(64 - k) at day k * 365
    const startUtcMs = Date.UTC(2000, 0, 1)
    const dayIso = (daysOffset: number): string =>
      new Date(startUtcMs + daysOffset * 86_400_000).toISOString().slice(0, 10)

    const longFlows = []
    for (let k = 0; k < 64; k += 1) {
      longFlows.push({
        date: dayIso(k * 365),
        amountMinor: Number(poly[64 - k])
      })
    }
    const endingVal = Number(poly[0])
    const longRes = computeXirr(longFlows, dayIso(64 * 365), endingVal)
    expect(longRes).toEqual({ rate: null, status: 'no_unique_root' })

    // Exact Hardening:counterexample:
    // M = Number.MAX_SAFE_INTEGER; same-day [-M, -2, +M], +365d ending value 2 => exact 0% (NOT 100%!)
    const M = Number.MAX_SAFE_INTEGER
    const bigIntMergeRes = computeXirr(
      [
        { date: '2025-01-01', amountMinor: -M },
        { date: '2025-01-01', amountMinor: -2 },
        { date: '2025-01-01', amountMinor: M }
      ],
      '2026-01-01',
      2
    )
    expect(bigIntMergeRes.status).toBe('ok')
    expect(bigIntMergeRes.rate).not.toBeNull()
    expect(Math.abs(bigIntMergeRes.rate!)).toBeLessThan(1e-10)
  })

  it('Invariant: TWR emits null break for unexplained_calibration & unperiodized_cashflow while allowing next day to resume from valid ending valuation and prioritizing missing valuation breaks', () => {
    const res = computeForwardTwrSeries([
      makeSnapshot('2026-01-01', 10000, 0),
      makeSnapshot('2026-01-02', 20000, 0, {
        valuationAuditJson: JSON.stringify({ breakReason: 'unexplained_calibration' })
      }),
      makeSnapshot('2026-01-03', 22000, 0), // +10% on valid Day 2 ending 20,000
      makeSnapshot('2026-01-05', 33000, 0, {
        valuationAuditJson: JSON.stringify({ breakReason: 'unperiodized_cashflow' })
      }),
      makeSnapshot('2026-01-06', 26400, 0) // -20% on valid Day 5 ending 33,000 => drawdown 0.20
    ])
    expect(res.hasBreaks).toBe(true)
    expect(res.cumulativeTwr).toBeNull()
    expect(res.points[1].dailyReturn).toBeNull()
    expect(res.points[1].navUnit).toBeNull()
    expect(res.points[1].breakReason).toBe('unexplained_calibration')
    // Day 3 resumes cleanly from Day 2's valid ending valuation
    expect(res.points[2].dailyReturn).toBeCloseTo(0.1, 10)
    expect(res.points[2].navUnit).toBeCloseTo(1.1, 10)
    expect(res.points[3].dailyReturn).toBeNull()
    expect(res.points[3].breakReason).toBe('unperiodized_cashflow')
    // Day 6 resumes from Day 5's valid ending valuation with drawdown anchored at 1.0
    expect(res.points[4].dailyReturn).toBeCloseTo(-0.2, 10)
    expect(res.points[4].navUnit).toBeCloseTo(0.8, 10)
    expect(res.maxDrawdown).toBeCloseTo(0.2, 10)

    // Missing price MUST take precedence over period-transition break so incomplete valuation is NEVER reused next day
    const combinedBreak = computeForwardTwrSeries([
      makeSnapshot('2026-01-01', 10000, 0),
      makeSnapshot('2026-01-02', 20000, 0, {
        valuationAuditJson: JSON.stringify({
          missingPrice: true,
          missingAssets: ['a1'],
          breakReason: 'unexplained_calibration'
        })
      }),
      makeSnapshot('2026-01-03', 22000, 0)
    ])
    expect(combinedBreak.points[1].breakReason).toBe('missing_price')
    expect(combinedBreak.points[2].dailyReturn).toBeNull()
    expect(combinedBreak.points[2].breakReason).toBe('prior_valuation_missing')
  })
})
