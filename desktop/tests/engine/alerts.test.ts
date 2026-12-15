import { describe, expect, it } from 'vitest'
import type {
  AccountShortfallItem,
  AlertRuleRecord,
  AssetRecord,
  CashAccountBalance,
  ComputedPosition,
  QuoteCacheRecord,
  RebalanceTargetRecord
} from '../../src/shared/types/domain'
import { evaluateAlertRules, isNotificationTextPrivacySafe } from '../../src/shared/engine/alerts'
import { FX_SCALE, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

function makeQuote(overrides: Partial<QuoteCacheRecord> = {}): QuoteCacheRecord {
  return {
    assetId: 'asset-aapl',
    officialPriceScaled: toScaledPrice('210.00'),
    prevCloseScaled: toScaledPrice('200.00'),
    changeBps: 500, // +5.00%
    currency: 'USD',
    priceUnit: 'share',
    quoteAt: '2026-12-11T08:00:00Z',
    fetchedAt: '2026-12-11T08:01:00Z',
    navDate: null,
    source: 'eastmoney',
    manualOverridePriceScaled: null,
    manualOverrideAt: null,
    ...overrides
  }
}

function makePosition(assetId: string, assetClass: AssetRecord['assetClass'], valueBaseMinor: number): ComputedPosition {
  const asset: AssetRecord = {
    id: assetId,
    symbol: assetId.toUpperCase(),
    market: 'US',
    assetClass,
    name: assetId,
    currency: 'CNY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty('1'),
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: 0,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: 'grp-1',
    metadataJson: null,
    archived: false
  }
  return {
    assetId,
    asset,
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    quantityScaled: toScaledQty('10'),
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: toScaledPrice('100'),
    costBasisMinor: valueBaseMinor,
    costBasisBaseMinor: valueBaseMinor,
    marketPriceScaled: toScaledPrice('100'),
    priceSource: 'eastmoney',
    priceUnit: 'share',
    quoteAt: '2026-12-11T08:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: valueBaseMinor,
    marketValueBaseMinor: valueBaseMinor,
    fxRateToBaseMicros: FX_SCALE,
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 0,
    totalNetPnlBaseMinor: 0,
    returnRatio: 0
  }
}

describe('alerts engine — price/daily_pct/drift/low_balance/shortfall, cooldown & privacy-safe notifications', () => {
  it('evaluates all alert rule kinds and suppresses monetary amounts in notification titles & bodies', () => {
    const rules: AlertRuleRecord[] = [
      {
        id: 'rule-price-up',
        name: 'AAPL 突破 $205',
        kind: 'price_above',
        assetId: 'asset-aapl',
        accountId: null,
        groupScopeKey: null,
        thresholdValue: toScaledPrice('205.00'),
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-price-down',
        name: 'BTC 跌破 $50,000',
        kind: 'price_below',
        assetId: 'asset-btc',
        accountId: null,
        groupScopeKey: null,
        thresholdValue: toScaledPrice('50000.00'),
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-daily-pct',
        name: 'AAPL 单日涨跌超 4%',
        kind: 'daily_change_pct',
        assetId: 'asset-aapl',
        accountId: null,
        groupScopeKey: null,
        thresholdValue: 400, // 4.00%
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-drift',
        name: '组合偏离度超 5%',
        kind: 'drift_bps',
        assetId: null,
        accountId: null,
        groupScopeKey: 'ALL',
        thresholdValue: 500, // 5.00%
        cooldownMinutes: 120,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-low-bal',
        name: '招行活期低于 ¥5,000',
        kind: 'low_balance',
        assetId: null,
        accountId: 'acc-bank',
        groupScopeKey: null,
        thresholdValue: toMinorUnits('5000', 'CNY'),
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-shortfall',
        name: '账单缺口提醒 ¥12,400',
        kind: 'shortfall',
        assetId: null,
        accountId: 'acc-bank',
        groupScopeKey: null,
        thresholdValue: 1,
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-disabled',
        name: '已停用规则',
        kind: 'price_above',
        assetId: 'asset-aapl',
        accountId: null,
        groupScopeKey: null,
        thresholdValue: toScaledPrice('1.00'),
        cooldownMinutes: 1,
        enabled: false,
        createdAt: '2026-12-01T00:00:00Z'
      }
    ]

    const quotes: QuoteCacheRecord[] = [
      makeQuote({ assetId: 'asset-aapl', officialPriceScaled: toScaledPrice('210.00'), changeBps: 500 }),
      makeQuote({ assetId: 'asset-btc', officialPriceScaled: toScaledPrice('48500.00'), changeBps: -300 })
    ]

    // Equity 70% vs target 60% -> drift +1000 bps >= 500 bps
    const positions: ComputedPosition[] = [
      makePosition('asset-aapl', 'equity_us', toMinorUnits('70000', 'CNY')),
      makePosition('asset-bond', 'fixed_income', toMinorUnits('30000', 'CNY'))
    ]
    const rebalanceTargets: RebalanceTargetRecord[] = [
      {
        id: 'rt-1',
        groupScopeKey: 'ALL',
        targetLevel: 'asset_class',
        templateName: '60/40',
        targetWeightsJson: JSON.stringify({ equity_us: 6000, fixed_income: 4000 }),
        driftThresholdBps: 500,
        minTradeMinor: 0,
        updatedAt: '2026-12-01T00:00:00Z'
      }
    ]

    const cashBalances: CashAccountBalance[] = [
      {
        accountId: 'acc-bank',
        currency: 'CNY',
        groupId: 'grp-1',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: toMinorUnits('3200', 'CNY'),
        frozenMinor: toMinorUnits('200', 'CNY'),
        availableMinor: toMinorUnits('3000', 'CNY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-12-10'
      }
    ]

    const shortfalls: AccountShortfallItem[] = [
      {
        accountId: 'acc-bank',
        currency: 'CNY',
        availableCashMinor: toMinorUnits('3000', 'CNY'),
        frozenCashMinor: toMinorUnits('200', 'CNY'),
        totalDueMinor: toMinorUnits('15400', 'CNY'),
        shortfallMinor: toMinorUnits('12400', 'CNY'),
        items: [
          {
            targetKind: 'card_statement',
            targetId: 'stmt-1',
            label: '招行信用卡',
            dueDate: '2026-12-12',
            remainingMinor: toMinorUnits('15400', 'CNY'),
            isOverdue: false
          }
        ]
      }
    ]

    const triggered = evaluateAlertRules({
      rules,
      quotes,
      positions,
      rebalanceTargets,
      cashBalances,
      shortfalls,
      lastFiredMap: {},
      nowIso: '2026-12-11T09:00:00Z'
    })

    expect(triggered.map((t) => t.ruleId)).toEqual([
      'rule-price-up',
      'rule-price-down',
      'rule-daily-pct',
      'rule-drift',
      'rule-low-bal',
      'rule-shortfall'
    ])

    // Strict Spec §5.3 privacy check: ZERO monetary amounts, currency symbols, or digits in OS notification strings
    for (const alert of triggered) {
      expect(isNotificationTextPrivacySafe(alert.safeNotificationTitle)).toBe(true)
      expect(isNotificationTextPrivacySafe(alert.safeNotificationBody)).toBe(true)
      expect(alert.safeNotificationTitle).not.toMatch(/[¥$€£\d]/)
      expect(alert.safeNotificationBody).not.toMatch(/[¥$€£\d]/)
    }
  })

  it('enforces cooldown window strictly and re-fires once cooldown expires', () => {
    const rule: AlertRuleRecord = {
      id: 'rule-cooldown',
      name: '价格提醒',
      kind: 'price_above',
      assetId: 'asset-aapl',
      accountId: null,
      groupScopeKey: null,
      thresholdValue: toScaledPrice('200.00'),
      cooldownMinutes: 30,
      enabled: true,
      createdAt: '2026-12-01T00:00:00Z'
    }
    const quotes = [makeQuote({ officialPriceScaled: toScaledPrice('210.00') })]

    // 29 minutes since last fire -> MUST suppress
    const suppressed = evaluateAlertRules({
      rules: [rule],
      quotes,
      positions: [],
      cashBalances: [],
      shortfalls: [],
      lastFiredMap: { 'rule-cooldown': '2026-12-11T09:00:00Z' },
      nowIso: '2026-12-11T09:29:00Z'
    })
    expect(suppressed).toHaveLength(0)

    // Exactly 30 minutes since last fire -> allowed to fire again
    const refired = evaluateAlertRules({
      rules: [rule],
      quotes,
      positions: [],
      cashBalances: [],
      shortfalls: [],
      lastFiredMap: new Map([['rule-cooldown', '2026-12-11T09:00:00Z']]),
      nowIso: '2026-12-11T09:30:00Z'
    })
    expect(refired).toHaveLength(1)
    expect(refired[0].ruleId).toBe('rule-cooldown')
  })

  it('respects manual quote override, downside-only daily_change_pct threshold & fallback changeBps computation', () => {
    const rules: AlertRuleRecord[] = [
      {
        id: 'rule-manual-price',
        name: '手动覆写价触发',
        kind: 'price_below',
        assetId: 'asset-aapl',
        accountId: null,
        groupScopeKey: null,
        thresholdValue: toScaledPrice('190.00'),
        cooldownMinutes: 10,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-drop-only',
        name: '仅大跌触发',
        kind: 'daily_change_pct',
        assetId: 'asset-aapl',
        accountId: null,
        groupScopeKey: null,
        thresholdValue: -500, // <= -5.00%
        cooldownMinutes: 10,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      }
    ]

    // Official price is 210, but manual override is 185 (prevClose 200 -> -7.50%, changeBps null)
    const quotes: QuoteCacheRecord[] = [
      makeQuote({
        assetId: 'asset-aapl',
        officialPriceScaled: toScaledPrice('210.00'),
        manualOverridePriceScaled: toScaledPrice('185.00'),
        prevCloseScaled: toScaledPrice('200.00'),
        changeBps: null
      })
    ]

    const triggered = evaluateAlertRules({
      rules,
      quotes,
      positions: [],
      cashBalances: [],
      shortfalls: [],
      lastFiredMap: {},
      nowIso: '2026-12-11T10:00:00Z'
    })
    expect(triggered.map((t) => t.ruleId)).toEqual(['rule-manual-price', 'rule-drop-only'])
    expect(triggered[1].metrics.changeBps).toBe(-750)
  })

  it('Invariant: enforces thresholdCurrency alignment so JPY 0-decimal balances never trigger CNY 2-decimal rules', () => {
    const multiCurrencyAccountBalances: CashAccountBalance[] = [
      {
        accountId: 'acc-multi',
        currency: 'CNY',
        groupId: 'grp-1',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: toMinorUnits('6000', 'CNY'), // 600,000 fen (above 500,000 CNY threshold)
        frozenMinor: 0,
        availableMinor: toMinorUnits('6000', 'CNY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-12-10'
      },
      {
        accountId: 'acc-multi',
        currency: 'JPY',
        groupId: 'grp-1',
        includeInInvestment: true,
        isLiquidCash: true,
        totalMinor: toMinorUnits('50000', 'JPY'), // 50,000 yen (numerically < 500,000 fen, but JPY!)
        frozenMinor: 0,
        availableMinor: toMinorUnits('50000', 'JPY'),
        reconciliationDiscrepancyMinor: 0,
        latestCheckpointDate: '2026-12-10'
      }
    ]

    const rules: AlertRuleRecord[] = [
      {
        id: 'rule-cny-low',
        name: 'CNY 低余额预警',
        kind: 'low_balance',
        assetId: null,
        accountId: 'acc-multi',
        groupScopeKey: null,
        thresholdValue: toMinorUnits('5000', 'CNY'), // 500,000 fen
        thresholdCurrency: 'CNY',
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-jpy-low',
        name: 'JPY 低余额预警',
        kind: 'low_balance',
        assetId: null,
        accountId: 'acc-multi',
        groupScopeKey: null,
        thresholdValue: toMinorUnits('100000', 'JPY'), // 100,000 yen
        thresholdCurrency: 'JPY',
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-cny-shortfall',
        name: 'CNY 缺口预警',
        kind: 'shortfall',
        assetId: null,
        accountId: 'acc-multi',
        groupScopeKey: null,
        thresholdValue: toMinorUnits('1000', 'CNY'), // 100,000 fen
        thresholdCurrency: 'CNY',
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      }
    ]

    const shortfalls: AccountShortfallItem[] = [
      {
        accountId: 'acc-multi',
        currency: 'JPY',
        availableCashMinor: 50_000,
        frozenCashMinor: 0,
        totalDueMinor: 200_000,
        shortfallMinor: 150_000, // 150,000 JPY > 100,000 fen numerically, but MUST NOT trigger CNY shortfall rule!
        items: []
      }
    ]

    const triggered = evaluateAlertRules({
      rules,
      quotes: [],
      positions: [],
      cashBalances: multiCurrencyAccountBalances,
      shortfalls,
      lastFiredMap: {},
      nowIso: '2026-12-11T10:00:00Z'
    })

    // ONLY rule-jpy-low triggers; CNY low_balance & CNY shortfall MUST NOT cross-match JPY sub-balance!
    expect(triggered.map((t) => t.ruleId)).toEqual(['rule-jpy-low'])
    expect(triggered[0].metrics.currency).toBe('JPY')
    expect(isNotificationTextPrivacySafe(triggered[0].safeNotificationTitle)).toBe(true)
    expect(isNotificationTextPrivacySafe(triggered[0].safeNotificationBody)).toBe(true)
  })
})
