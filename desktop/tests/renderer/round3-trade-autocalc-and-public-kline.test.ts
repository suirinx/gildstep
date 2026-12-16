import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildTradeEventPlan } from '../../src/shared/engine/ledger'
import { QTY_SCALE, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { recordTradeSchema } from '../../src/shared/schemas/ipc'
import type { AccountRecord, AssetRecord } from '../../src/shared/types/domain'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  computeTradeAutoCalcOnGrossAmountChange,
  computeTradeAutoCalcOnPriceChange,
  computeTradeAutoCalcOnQuantityChange,
  formatLivePrefillPrice,
  TransactionModal
} from '../../src/renderer/components/modals/TransactionModal'
import { PublicQuoteAndKlineWorkbench } from '../../src/renderer/components/wavec/PublicQuoteAndKlineWorkbench'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import { MarketIntelView } from '../../src/renderer/views/MarketIntelView'
import { useAppStore } from '../../src/renderer/stores/useAppStore'

const originalStoreInitial = { ...useAppStore.getInitialState() }

const SAMPLE_ACCOUNT: AccountRecord = {
  id: 'acc-r3-1',
  name: 'Primary Brokerage',
  institution: 'Broker',
  accountType: 'broker',
  defaultCurrency: 'USD',
  isLiquidCash: true,
  includeInInvestment: true,
  groupId: 'grp-default-invest',
  notes: null,
  archived: false
}

const SAMPLE_ASSET: AssetRecord = {
  id: 'ast-r3-nvda',
  symbol: 'NVDA',
  market: 'US',
  assetClass: 'equity_us',
  name: 'NVIDIA Corp.',
  currency: 'USD',
  priceUnit: 'share',
  quoteMode: 'auto',
  trackingMode: 'ledger',
  lotSizeScaled: QTY_SCALE,
  minTradeMinor: 0,
  allowFractional: true,
  defaultFeeBps: 0,
  includeInInvestment: true,
  accountId: 'acc-r3-1',
  groupId: 'grp-default-invest',
  archived: false,
  metadataJson: null
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial)
  setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
  vi.restoreAllMocks()
})

describe('Round 3 — Trade Auto-Calc, Default-0 Submission & Public K-Line Workbench UI', () => {
  it('1. formats live prefill prices cleanly and synchronously computes Qty×Price while clearing stale totals', () => {
    expect(formatLivePrefillPrice(toScaledPrice('135.2'), 'US')).toBe('135.20')
    expect(formatLivePrefillPrice(toScaledPrice('1.2468'), 'CN_OTC_FUND')).toBe('1.2468')
    expect(formatLivePrefillPrice(toScaledPrice('3.742'), 'CN_ETF')).toBe('3.7420')

    // Typing quantity with prefilled live price immediately computes total
    const calc1 = computeTradeAutoCalcOnQuantityChange({
      quantityStr: '10',
      unitPriceStr: '135.20',
      currency: 'USD'
    })
    expect(calc1.grossAmountStr).toBe('1352.00')
    expect(calc1.isAutoCalculated).toBe(true)

    // Clearing quantity immediately clears stale total (never leaves 1352.00 behind)
    const calcCleared = computeTradeAutoCalcOnQuantityChange({
      quantityStr: '',
      unitPriceStr: '135.20',
      currency: 'USD'
    })
    expect(calcCleared.grossAmountStr).toBe('')
    expect(calcCleared.isAutoCalculated).toBe(false)

    // Editing unit price synchronously recalculates total
    const calcPriceEdit = computeTradeAutoCalcOnPriceChange({
      quantityStr: '10',
      unitPriceStr: '140.50',
      currency: 'USD',
      amountManuallyEdited: false
    })
    expect(calcPriceEdit.grossAmountStr).toBe('1405.00')
    expect(calcPriceEdit.isAutoCalculated).toBe(true)

    // Clearing unit price clears auto-calculated total
    const calcPriceCleared = computeTradeAutoCalcOnPriceChange({
      quantityStr: '10',
      unitPriceStr: '',
      currency: 'USD',
      amountManuallyEdited: false
    })
    expect(calcPriceCleared.grossAmountStr).toBe('')
    expect(calcPriceCleared.isAutoCalculated).toBe(false)

    // Entering total amount while quantity is blank auto-derives shares (great for OTC funds)
    const calcReverse = computeTradeAutoCalcOnGrossAmountChange({
      quantityStr: '',
      unitPriceStr: '2.5000',
      grossAmountStr: '1000',
      currency: 'CNY'
    })
    expect(calcReverse.derivedQuantityStr).toBe('400')
  })

  it('2. allows default-0 submission for OPENING_POSITION & BUY without validation blocks while preserving unlinked-BUY redline', () => {
    const openingZero = {
      eventType: 'OPENING_POSITION' as const,
      eventDate: '2026-12-16',
      accountId: SAMPLE_ACCOUNT.id,
      assetId: SAMPLE_ASSET.id,
      linkCashAccount: false,
      quantityScaled: 0,
      unitPriceScaled: 0,
      grossAmountMinor: 0,
      feeMinor: 0,
      taxMinor: 0,
      currency: 'USD' as const,
      costBasisOverrideMinor: 0
    }
    expect(recordTradeSchema.safeParse(openingZero).success).toBe(true)
    const openingPlan = buildTradeEventPlan({
      input: openingZero,
      sourceAccount: SAMPLE_ACCOUNT,
      asset: SAMPLE_ASSET,
      baseCurrency: 'USD',
      seqInDay: 1
    })
    expect(openingPlan.events).toHaveLength(1)
    expect(openingPlan.positionEntries[0].quantityDeltaScaled).toBe(0)
    expect(openingPlan.positionEntries[0].grossAmountMinor).toBe(0)

    const buyZero = {
      eventType: 'BUY' as const,
      eventDate: '2026-12-16',
      accountId: SAMPLE_ACCOUNT.id,
      assetId: SAMPLE_ASSET.id,
      cashAccountId: SAMPLE_ACCOUNT.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty('10'),
      unitPriceScaled: 0,
      grossAmountMinor: 0,
      feeMinor: 0,
      taxMinor: 0,
      currency: 'USD' as const
    }
    expect(recordTradeSchema.safeParse(buyZero).success).toBe(true)
    const buyPlan = buildTradeEventPlan({
      input: buyZero,
      sourceAccount: SAMPLE_ACCOUNT,
      cashAccount: SAMPLE_ACCOUNT,
      asset: SAMPLE_ASSET,
      baseCurrency: 'USD',
      seqInDay: 2
    })
    expect(buyPlan.events).toHaveLength(1)
    expect(buyPlan.positionEntries[0].grossAmountMinor).toBe(0)

    // Unlinked BUY redline remains strictly rejected!
    expect(
      recordTradeSchema.safeParse({
        ...buyZero,
        linkCashAccount: false
      }).success
    ).toBe(false)
  })

  it('3. renders TransactionModal with noValidate, zero HTML5 required attributes on numeric/date fields, and 0 placeholders', () => {
    setRendererLocale('zh-CN')
    useAppStore.setState({
      accounts: [SAMPLE_ACCOUNT],
      assets: [SAMPLE_ASSET],
      activeModal: 'quick_transaction',
      localeState: { preference: 'zh-CN', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' }
    })

    const html = renderToStaticMarkup(
      React.createElement(TransactionModal, { open: true, initialMode: 'BUY' })
    )
    expect(html).toContain('id="record-trade-form"')
    expect(html).toContain('noValidate=""')
    expect(html).not.toContain('required=""')
    expect(html).toContain('placeholder="0"')
    expect(html).toContain('placeholder="0.00"')
    expect(html).toContain('data-testid="tx-autocalc-helper"')
  })

  it('4. renders PublicQuoteAndKlineWorkbench cleanly in zh-CN (Scheme A) and en (0 Han), and exposes market_kline in Everyday Mode', () => {
    const sampleData = {
      symbol: 'NVDA',
      market: 'US' as const,
      interval: '1d' as const,
      currency: 'USD' as const,
      source: 'yahoo_v8',
      isOfficialBroker: false,
      quoteSummary: {
        lastPriceScaled: toScaledPrice('138.50'),
        prevCloseScaled: toScaledPrice('135.00'),
        changePct: 2.59,
        openScaled: toScaledPrice('136.20'),
        highScaled: toScaledPrice('139.40'),
        lowScaled: toScaledPrice('135.80'),
        volume: 42_100_000,
        week52HighScaled: toScaledPrice('152.89'),
        week52LowScaled: toScaledPrice('75.60'),
        observedAt: '2026-12-16T15:00:00Z'
      },
      bars: [
        { timestamp: '2026-12-12T21:00:00Z', dateLabel: '2026-12-12', open: 130, high: 134, low: 129, close: 133, volume: 35_000_000 },
        { timestamp: '2026-12-13T21:00:00Z', dateLabel: '2026-12-13', open: 133, high: 136, low: 132, close: 135, volume: 38_000_000 },
        { timestamp: '2026-12-16T21:00:00Z', dateLabel: '2026-12-16', open: 136.2, high: 139.4, low: 135.8, close: 138.5, volume: 42_100_000 }
      ],
      fetchedAt: '2026-12-16T15:00:02Z'
    }

    // zh-CN Scheme A render
    setRendererLocale('zh-CN')
    useAppStore.setState({
      uiExperienceMode: 'simple',
      localeState: { preference: 'zh-CN', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' }
    })
    const zhHtml = renderToStaticMarkup(
      React.createElement(PublicQuoteAndKlineWorkbench, {
        initialTarget: { symbol: 'NVDA', name: 'NVIDIA Corp.', market: 'US', currency: 'USD' },
        initialData: sampleData
      })
    )
    expect(zhHtml).toContain('data-testid="public-quote-kline-workbench"')
    expect(zhHtml).toContain('NVIDIA Corp.')
    expect(zhHtml).toContain('公网免费源 · Yahoo')
    expect(zhHtml).toContain('data-testid="public-kline-svg"')
    expect(zhHtml).toContain('记一笔')
    expect(zhHtml).toContain('日K')

    // Everyday Mode HoldingsView exposes `holdings-market-kline-tab` WITHOUT requiring Pro Mode!
    const holdingsHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'investment',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(holdingsHtml).toContain('data-testid="holdings-market-kline-tab"')
    expect(holdingsHtml).toContain('行情与 K 线')
    expect(holdingsHtml).not.toContain('data-testid="holdings-broker-live-tab"')

    // MarketIntelView also exposes `intel-kline-tab`
    const intelHtml = renderToStaticMarkup(
      React.createElement(MarketIntelView, {
        viewScope: 'investment',
        groupScopeKey: 'all',
        displayCurrency: 'CNY',
        initialTab: 'kline'
      })
    )
    expect(intelHtml).toContain('data-testid="intel-kline-tab"')
    expect(intelHtml).toContain('data-testid="public-quote-kline-workbench"')

    // en render -> strictly 0 Han characters!
    setRendererLocale('en')
    useAppStore.setState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' }
    })
    const enHtml = renderToStaticMarkup(
      React.createElement(PublicQuoteAndKlineWorkbench, {
        initialTarget: { symbol: 'NVDA', name: 'NVIDIA Corp.', market: 'US', currency: 'USD' },
        initialData: sampleData
      })
    )
    expect(enHtml).toContain('NVIDIA Corp.')
    expect(enHtml).toContain('Public Free · Yahoo')
    expect(enHtml).toContain('Record Trade')
    expect(enHtml).toContain('data-testid="public-kline-svg"')
    expect(/[\u4e00-\u9fff]/.test(enHtml)).toBe(false)
  })
})
