import { describe, expect, it, vi } from 'vitest'
import {
  ALL_GROUP_SCOPE_KEY,
  DEFAULT_APP_SETTINGS,
  type AccountRecord,
  type AlertEventRecord,
  type AlertRuleRecord,
  type AssetRecord,
  type AssetReviewDrawerData,
  type BackupFileEntry,
  type BenchmarkComparisonResult,
  type BenchmarkDefinitionRecord,
  type BootstrapState,
  type BuyAndHoldComparisonResult,
  type CardStatementRecord,
  type CashAccountBalance,
  type CashMetricsSummary,
  type ComputedPosition,
  type CreditCardRecord,
  type FundDisclosureRecord,
  type HeatmapAndRiskResult,
  type HoldingContributionResult,
  type ImportRuleRecord,
  type IncomeCalendarResult,
  type IntelFeedSourceRecord,
  type IntelItemRecord,
  type KolPortfolioRecord,
  type KolSimulationResult,
  type LookthroughResult,
  type McpSettingsRecord,
  type McpStatusSnapshot,
  type OcrSettingsRecord,
  type PortfolioGroupRecord,
  type PortfolioSummary,
  type QuickCheckinCommitResult,
  type QuickCheckinDraft,
  type QuoteCacheRecord,
  type SankeyAndXrayResult,
  type SecurityStatus,
  type ShareCardWhitelistPayload,
  type TaxonomyBreakdownResult,
  type TaxonomyOverviewResult,
  type TradeJournalRecord,
  type WatchlistItemRecord
} from '../../src/shared/types/domain'
import type { FolioApi, IpcResult } from '../../src/shared/types/ipc'
import { MoneyMathError, formatMoneyErrorLocalized, toMinorUnits } from '../../src/shared/engine/money'
import { createAppStore } from '../../src/renderer/stores/useAppStore'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const SAMPLE_OVERVIEW: PortfolioSummary = {
  scope: 'net_worth',
  groupScopeKey: 'ALL',
  baseCurrency: 'CNY',
  displayCurrency: 'CNY',
  displayFxRateMicros: 1_000_000,
  asOf: '2026-12-11T10:00:00Z',
  totalAssetsBaseMinor: 125_000_000,
  totalLiabilitiesBaseMinor: 1_200_000,
  netWorthBaseMinor: 123_800_000,
  cashTotalBaseMinor: 15_000_000,
  cashFrozenBaseMinor: 200_000,
  cashAvailableBaseMinor: 14_800_000,
  creditCardDebtBaseMinor: 1_200_000,
  otherLiabilitiesBaseMinor: 0,
  dailyChangeBaseMinor: 420_000,
  dailyChangeRatio: 0.0034,
  attribution: {
    pricePnlBaseMinor: 8_000_000,
    fxPnlBaseMinor: 400_000,
    dividendBaseMinor: 600_000,
    uncapitalizedFeeBaseMinor: 50_000,
    totalNetPnlBaseMinor: 8_950_000
  },
  xirr: { rate: 0.085, status: 'ok' },
  twr: { points: [], cumulativeTwr: 0.092, maxDrawdown: -0.041, hasBreaks: false },
  assetClassBreakdown: [],
  currencyExposure: []
}

const SAMPLE_GROUP: PortfolioGroupRecord = {
  id: 'grp-core',
  name: '核心稳健仓',
  scope: 'investment',
  color: '#1D4ED8',
  sortOrder: 0,
  isDefault: true
}

const SAMPLE_ACCOUNT: AccountRecord = {
  id: 'acc-cmb',
  name: '招商银行储蓄卡',
  institution: 'CMB',
  accountType: 'bank',
  defaultCurrency: 'CNY',
  isLiquidCash: true,
  includeInInvestment: true,
  groupId: 'grp-core',
  notes: null,
  archived: false
}

const SAMPLE_ASSET: AssetRecord = {
  id: 'ast-510300',
  symbol: '510300',
  market: 'CN_ETF',
  assetClass: 'etf',
  name: '沪深300ETF',
  currency: 'CNY',
  priceUnit: 'share',
  quoteMode: 'auto',
  trackingMode: 'ledger',
  lotSizeScaled: 10_000_000_000,
  allowFractional: false,
  minTradeMinor: 10_000,
  defaultFeeBps: 1,
  includeInInvestment: true,
  accountId: 'acc-cmb',
  groupId: 'grp-core',
  metadataJson: null,
  archived: false
}

const SAMPLE_POSITION: ComputedPosition = {
  assetId: 'ast-510300',
  asset: SAMPLE_ASSET,
  accountId: 'acc-cmb',
  effectiveGroupId: 'grp-core',
  includeInInvestment: true,
  quantityScaled: 100_000_000_000,
  pendingBuyAmountMinor: 0,
  avgCostUnitPriceScaled: 4_000_000,
  costBasisMinor: 400_000,
  costBasisBaseMinor: 400_000,
  marketPriceScaled: 4_200_000,
  priceSource: 'eastmoney',
  priceUnit: 'share',
  quoteAt: '2026-12-11T07:00:00Z',
  navDate: null,
  isManualOverride: false,
  marketValueMinor: 420_000,
  marketValueBaseMinor: 420_000,
  fxRateToBaseMicros: 1_000_000,
  missingPrice: false,
  missingFx: false,
  pricePnlBaseMinor: 20_000,
  fxPnlBaseMinor: 0,
  dividendBaseMinor: 0,
  uncapitalizedFeeBaseMinor: 0,
  realizedPnlBaseMinor: 0,
  unrealizedPnlBaseMinor: 20_000,
  totalNetPnlBaseMinor: 20_000,
  returnRatio: 0.05
}

const SAMPLE_CASH: CashAccountBalance = {
  accountId: 'acc-cmb',
  currency: 'CNY',
  groupId: 'grp-core',
  includeInInvestment: true,
  isLiquidCash: true,
  totalMinor: 1_000_000,
  frozenMinor: 100_000,
  availableMinor: 900_000,
  reconciliationDiscrepancyMinor: 0,
  latestCheckpointDate: '2026-12-11'
}

const SAMPLE_CASH_METRICS: CashMetricsSummary = {
  familyRealInvestableBaseMinor: 800_000,
  totalMandatoryReservedBaseMinor: 100_000,
  accountShortfalls: [],
  reservedByAccountCurrency: { 'acc-cmb:CNY': 100_000 }
}

const SAMPLE_CARD: CreditCardRecord = {
  id: 'card-1',
  accountId: 'acc-cmb',
  cardName: '招行经典白',
  issuer: 'CMB',
  last4: '8888',
  creditLimitMinor: 10_000_000,
  currency: 'CNY',
  calendarTz: 'Asia/Shanghai',
  statementDay: 5,
  dueDayType: 'fixed_day',
  dueDayValue: 23,
  dueMonthOffset: 'same_month',
  defaultCashAccountId: 'acc-cmb',
  repayMode: 'manual',
  remindDaysJson: '[3,1,0]',
  remindTimeHhmm: '09:00',
  active: true
}

const SAMPLE_STATEMENT: CardStatementRecord = {
  id: 'st-1',
  cardId: 'card-1',
  cycleKey: '2026-12',
  statementDate: '2026-12-05',
  dueDate: '2026-12-23',
  currency: 'CNY',
  linkedCashAccountIdSnapshot: 'acc-cmb',
  priorBalanceCarriedMinor: 0,
  newChargesMinor: 100_000,
  adjustmentsMinor: 0,
  statementTotalMinor: 100_000,
  unbilledAmountMinor: 0,
  status: 'billed'
}

const SAMPLE_QUOTE: QuoteCacheRecord = {
  assetId: 'ast-510300',
  officialPriceScaled: 4_200_000,
  prevCloseScaled: 4_150_000,
  changeBps: 120,
  currency: 'CNY',
  priceUnit: 'share',
  quoteAt: '2026-12-11T07:00:00Z',
  fetchedAt: '2026-12-11T07:01:00Z',
  navDate: null,
  source: 'eastmoney',
  manualOverridePriceScaled: null,
  manualOverrideAt: null
}

const SAMPLE_JOURNAL: TradeJournalRecord = {
  id: 'j-1',
  eventId: 'ev-1',
  thesis: '宽基定投底仓',
  strategyTag: 'core',
  emotionTag: 'calm',
  targetPriceScaled: null,
  stopLossPriceScaled: null,
  reviewNotes: null,
  reviewedAt: null
}

const SAMPLE_RULE: AlertRuleRecord = {
  id: 'r-1',
  name: '300ETF 提醒',
  kind: 'price_below',
  assetId: 'ast-510300',
  accountId: null,
  groupScopeKey: null,
  thresholdValue: 3_800_000,
  cooldownMinutes: 60,
  enabled: true,
  createdAt: '2026-12-01T00:00:00Z'
}

const SAMPLE_ALERT_EVENT: AlertEventRecord = {
  id: 'ae-1',
  ruleId: 'r-1',
  triggeredAt: '2026-12-11T08:00:00Z',
  status: 'unread',
  contextSummary: '触发价格提醒',
  metricsJson: null
}

const SAMPLE_BACKUP: BackupFileEntry = {
  fileName: 'auto-20261211-080000-001.db',
  fullPath: 'C:\\Users\\test\\AppData\\Roaming\\Gildstep\\backups\\auto\\auto-20261211-080000-001.db',
  category: 'auto',
  createdAt: '2026-12-11T08:00:00Z',
  sizeBytes: 65536
}

const SAMPLE_IMPORT_RULE: ImportRuleRecord = {
  id: 'ir-1',
  name: '股息红利自动归类',
  enabled: true,
  priority: 10,
  institutionFilter: 'FUTU',
  matchField: 'note',
  matchOperator: 'contains',
  pattern: '股息',
  actionEventType: 'DIVIDEND',
  actionAccountId: 'acc-cmb',
  actionFeeHandling: 'source_included',
  actionFeeBps: null,
  actionNoteAppend: '[自动规则]',
  version: 1,
  createdAt: '2026-12-11T08:00:00Z',
  updatedAt: '2026-12-11T08:00:00Z'
}

const SAMPLE_CHECKIN_DRAFT: QuickCheckinDraft = {
  asOfDate: '2026-12-31',
  baseGeneration: 1,
  cashItems: [],
  calibrationItems: [],
  cardItems: []
}

const SAMPLE_CHECKIN_RESULT: QuickCheckinCommitResult = {
  batchId: 'batch-1',
  idempotentReplay: false,
  cashUpdatedCount: 1,
  calibrationUpdatedCount: 0,
  cardUpdatedCount: 0,
  createdEventIds: ['ev-1'],
  unexplainedGapAccounts: [],
  snapshotTaken: true,
  ledgerGeneration: 1
}

const SAMPLE_BENCHMARK: BenchmarkDefinitionRecord = {
  id: 'bm-csi300',
  code: 'CSI300',
  name: '沪深300',
  kind: 'index_price',
  currency: 'CNY',
  priceUnit: 'share',
  symbol: '000300',
  market: 'CN_A',
  providerSource: 'eastmoney_index',
  licenseNote: '价格指数仅供个人复盘对照。',
  blendComponentsJson: null,
  rebalanceFreq: 'none',
  isBuiltin: true,
  active: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z'
}

const SAMPLE_BENCHMARK_COMPARISON: BenchmarkComparisonResult = {
  benchmarkId: 'bm-csi300',
  benchmarkName: '沪深300',
  kind: 'index_price',
  currency: 'CNY',
  licenseNote: '价格指数仅供个人复盘对照。',
  commonStartDate: '2026-01-02',
  missingDates: [],
  points: [
    { date: '2026-01-02', portfolioNav: 1, benchmarkNav: 1, excessBps: 0 },
    { date: '2026-12-11', portfolioNav: 1.12, benchmarkNav: 1.05, excessBps: 700 }
  ],
  portfolioTotalReturn: 0.12,
  benchmarkTotalReturn: 0.05,
  alpha: 0.07,
  status: 'ok',
  statusReason: null
}

const SAMPLE_BUY_AND_HOLD: BuyAndHoldComparisonResult = {
  startDate: '2026-01-02',
  frozenHoldingsCount: 2,
  ruleSummary: '首日冻结初始持仓与现金。',
  points: [
    { date: '2026-01-02', actualNav: 1, shadowNav: 1, alphaBps: 0 },
    { date: '2026-12-11', actualNav: 1.12, shadowNav: 1.09, alphaBps: 300 }
  ],
  actualTotalReturn: 0.12,
  shadowTotalReturn: 0.09,
  timingAlpha: 0.03,
  status: 'ok',
  statusReason: null
}

const SAMPLE_HEATMAP_AND_RISK: HeatmapAndRiskResult = {
  heatmap: {
    years: [2026],
    cells: [
      { year: 2026, month: 1, returnRatio: 0.025, status: 'complete', snapshotCount: 20 }
    ],
    yearlyTotals: { 2026: { returnRatio: 0.025, completeMonths: 1, isCompleteYear: false } }
  },
  underwater: {
    points: [{ date: '2026-12-11', drawdownRatio: -0.02, peakDate: '2026-11-01', peakNav: 1.14, daysUnderWater: 40 }],
    maxDrawdownRatio: -0.04,
    maxDrawdownPeakDate: '2026-06-01',
    maxDrawdownTroughDate: '2026-07-15',
    maxRecoveryDays: 60,
    currentDrawdownRatio: -0.02,
    currentDaysUnderWater: 40,
    isRecovered: false
  },
  risk: {
    completeMonthCount: 1,
    riskFreeRateAnnualBps: 200,
    targetReturnAnnualBps: 0,
    monthlyWinRate: null,
    monthlyWinRateEligible: false,
    annualizedVolatility: null,
    sharpeRatio: null,
    sortinoRatio: null,
    calmarRatio: null,
    riskMetricsEligible: false,
    eligibilityNote: '当前已累积 1 个完整自然月。',
    nonComputableReasons: {}
  }
}

const SAMPLE_HOLDING_CONTRIBUTIONS: HoldingContributionResult = {
  startDate: '2026-01-02',
  endDate: '2026-12-11',
  totalTwrBps: 920,
  sumContributionBps: 920,
  reconciliationDeltaBps: 0,
  items: [
    {
      key: 'asset:ast-510300',
      label: '沪深300ETF',
      kind: 'asset',
      assetId: 'ast-510300',
      symbol: '510300',
      isClosed: false,
      contributionBps: 920,
      pnlBaseMinor: 8_950_000
    }
  ],
  status: 'ok',
  statusReason: null
}

const SAMPLE_SANKEY_AND_XRAY: SankeyAndXrayResult = {
  sankey: {
    asOfDate: '2026-12-11',
    totalAssetsBaseMinor: 125_000_000,
    totalLiabilitiesBaseMinor: 1_200_000,
    nodes: [
      { id: 'acc:acc-cmb', label: '招商银行储蓄卡', column: 0, valueBaseMinor: 125_000_000 },
      { id: 'cls:etf', label: '场内 ETF', column: 1, valueBaseMinor: 125_000_000, color: '#0284C7' }
    ],
    links: [{ sourceId: 'acc:acc-cmb', targetId: 'cls:etf', valueBaseMinor: 125_000_000 }]
  },
  xrayChecks: [
    {
      id: 'xray-single',
      severity: 'ok',
      category: 'single_holding',
      title: '单一标的集中度',
      detail: '分布均衡',
      metricText: '20.0%'
    }
  ],
  feeDrag: {
    totalCommissionMinor: 12_000,
    totalTaxMinor: 3_000,
    totalStandaloneFeeMinor: 5_000,
    totalCapitalizedFeeMinor: 10_000,
    totalExplicitFrictionMinor: 20_000,
    frictionToNavBps: 2,
    note: '资本化买入手续费已计入成本基础，不重复扣减。'
  }
}

const SAMPLE_ASSET_REVIEW: AssetReviewDrawerData = {
  assetId: 'ast-510300',
  instrumentId: 'ins-510300',
  symbol: '510300',
  name: '沪深300ETF',
  market: 'CN_ETF',
  currency: 'CNY',
  priceUnit: 'share',
  priceSeries: [
    { date: '2026-01-02', priceScaled: 4_000_000, source: 'eastmoney', isManual: false },
    { date: '2026-12-11', priceScaled: 4_200_000, source: 'eastmoney', isManual: false }
  ],
  tradeMarkers: [
    {
      eventId: 'ev-1',
      eventDate: '2026-01-02',
      eventType: 'BUY',
      quantityScaled: 100_000_000_000,
      unitPriceScaled: 4_000_000,
      amountMinor: 400_000,
      currency: 'CNY',
      journal: {
        thesis: '宽基定投底仓',
        strategyTag: 'core',
        emotionTag: 'calm',
        targetPriceScaled: 5_000_000,
        stopLossPriceScaled: 3_500_000,
        reviewNotes: '执行纪律良好'
      }
    }
  ],
  splitAdjusted: true,
  missingPriceDates: []
}

const SAMPLE_INCOME_CALENDAR: IncomeCalendarResult = {
  asOfDate: '2026-12-11',
  months: [
    {
      monthKey: '2026-12',
      receivedNetBaseMinor: 120_000,
      announcedNetBaseMinor: 30_000,
      estimatedNetBaseMinor: 50_000
    }
  ],
  entries: [],
  yocSummaries: [],
  totalReceived12mBaseMinor: 120_000,
  totalTax12mBaseMinor: 12_000,
  totalForecast12mNetBaseMinor: 80_000,
  forecastDisclaimer: '仅预测参考，账本以对账单实扣为准。'
}

const SAMPLE_TAXONOMY_OVERVIEW: TaxonomyOverviewResult = {
  dimensions: [
    {
      id: 'dim-four-buckets',
      code: 'four_buckets',
      name: '四笔钱',
      kind: 'allocation',
      description: '四笔钱视角',
      isBuiltin: true,
      sortOrder: 1,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z'
    }
  ],
  nodes: [
    {
      id: 'node-fb-growth',
      dimensionId: 'dim-four-buckets',
      parentId: null,
      code: 'long_growth',
      name: '长期成长',
      color: '#6366F1',
      sortOrder: 1
    }
  ],
  assignments: []
}

const SAMPLE_TAXONOMY_BREAKDOWN: TaxonomyBreakdownResult = {
  dimensionId: 'dim-four-buckets',
  dimensionName: '四笔钱',
  kind: 'allocation',
  asOfDate: '2026-12-11',
  totalAssetsBaseMinor: 420_000,
  nodes: [
    {
      nodeId: 'node-fb-growth',
      parentId: null,
      name: '长期成长',
      color: '#6366F1',
      valueBaseMinor: 420_000,
      weightBps: 10_000,
      isUnclassified: false,
      isLeaf: true,
      assetCount: 1
    }
  ],
  conservationDeltaMinor: 0
}

const SAMPLE_WATCHLIST_ITEM: WatchlistItemRecord = {
  id: 'wl-1',
  instrumentId: null,
  market: 'US',
  symbol: 'AAPL',
  name: 'Apple Inc.',
  currency: 'USD',
  priceUnit: 'share',
  assetClass: 'equity_us',
  targetBuyPriceScaled: 180_000_000,
  drawdownFromHighBps: 1500,
  high52wPriceScaled: 220_000_000,
  thesisNote: '回调至目标区间分批建仓',
  strategyTag: '核心成长',
  latestPriceScaled: 178_000_000,
  latestQuoteAt: '2026-12-11T10:00:00Z',
  alertRuleId: null,
  triggerStatus: 'target_hit',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-11T10:00:00Z'
}

const SAMPLE_FUND_DISCLOSURE: FundDisclosureRecord = {
  id: 'fd-1',
  instrumentId: 'ins-510300',
  fundSymbol: '510300',
  fundName: '沪深300ETF',
  reportPeriod: '2026Q3',
  disclosedAt: '2026-10-25',
  templateVersion: '1.0',
  weightDenominator: 'nav',
  coverageBps: 2450,
  sourceUrl: 'https://example.com/report',
  sourceName: '季报导入',
  holdings: [
    { rank: 1, underlyingSymbol: '600519', underlyingName: '贵州茅台', market: 'CN_A', weightBps: 500 }
  ],
  createdAt: '2026-10-26T00:00:00Z'
}

const SAMPLE_LOOKTHROUGH: LookthroughResult = {
  asOfDate: '2026-12-11',
  totalPortfolioBaseMinor: 1_000_000,
  knownDisclosedBps: 2450,
  unknownUndisclosedBps: 7550,
  items: [],
  disclosuresUsed: [],
  staleOrMissingFunds: []
}

const SAMPLE_INTEL_FEED: IntelFeedSourceRecord = {
  id: 'feed-1',
  name: 'SEC Press Releases',
  url: 'https://www.sec.gov/news/pressreleases.rss',
  kind: 'official_rss',
  region: 'global',
  licenseNote: 'Public official feed',
  isBuiltin: true,
  enabled: true,
  etag: null,
  lastModified: null,
  lastSuccessAt: '2026-12-11T10:00:00Z',
  pausedUntil: null,
  lastError: null,
  createdAt: '2026-12-01T00:00:00Z'
}

const SAMPLE_INTEL_ITEM: IntelItemRecord = {
  id: 'item-1',
  feedId: 'feed-1',
  feedName: 'SEC Press Releases',
  region: 'global',
  title: 'Quarterly Market Disclosure Update',
  summaryText: 'Plain text summary only.',
  linkUrl: 'https://www.sec.gov/news/example',
  publishedAt: '2026-12-11T09:00:00Z',
  matchedSymbols: ['AAPL'],
  fetchedAt: '2026-12-11T10:00:00Z'
}

const SAMPLE_KOL_PORTFOLIO: KolPortfolioRecord = {
  id: 'kol-1',
  name: 'Berkshire Hathaway 13F',
  sourceKind: 'sec_13f',
  cik: '0001067983',
  reportPeriod: '2026Q3',
  accessionNo: '0000950123-26-000001',
  amendmentType: null,
  disclosedAt: '2026-11-14',
  weightScopeNote: '仅包含美股 13F 多头股票申报口径',
  sourceUrl: 'https://www.sec.gov/edgar/browse/?CIK=0001067983',
  holdings: [{ symbol: 'AAPL', name: 'Apple Inc.', market: 'US', weightBps: 3000, changeKind: 'unchanged' }],
  createdAt: '2026-11-15T00:00:00Z',
  updatedAt: '2026-11-15T00:00:00Z'
}

const SAMPLE_KOL_SIMULATION: KolSimulationResult = {
  kolPortfolioId: 'kol-1',
  kolName: 'Berkshire Hathaway 13F',
  disclaimer: '仅模拟沙盘，不写入真实账本。',
  simulationStartDate: '2026-11-15',
  startDateBasis: 'post_disclosure_next_tradable',
  frozenBudgetBaseMinor: 10_000_000,
  frozenFeeBps: 5,
  overlapWithUserBps: 1500,
  comparisonRows: [
    {
      symbol: 'AAPL',
      name: 'Apple Inc.',
      kolWeightBps: 3000,
      userWeightBps: 1500,
      diffBps: 1500,
      simulatedAllocBaseMinor: 3_000_000,
      simulatedEstFeeMinor: 1_500
    }
  ],
  unmappedOrNonTradable: [],
  note: '仅模拟沙盘'
}

const SAMPLE_SHARE_CARD: ShareCardWhitelistPayload = {
  title: '个人投资组合脱敏复盘',
  subtitle: '归一化净值与配置比例',
  generatedDate: '2026-12-11',
  scopeLabel: '纯金融投资组合',
  disclaimer: '仅供参考，零金额脱敏导出。',
  portfolioReturnPct: 9.2,
  xirrPct: 8.5,
  maxDrawdownPct: -4.1,
  benchmarkName: '沪深300',
  benchmarkReturnPct: 5.0,
  alphaPct: 4.2,
  normalizedNavCurve: [
    { date: '2026-01-02', portfolioNav: 1.0, benchmarkNav: 1.0 },
    { date: '2026-12-11', portfolioNav: 1.092, benchmarkNav: 1.05 }
  ],
  allocationSlices: [{ label: '场内 ETF', weightPct: 100, color: '#0284C7' }],
  customNote: null
}

const SAMPLE_OCR_SETTINGS: OcrSettingsRecord = {
  engineMode: 'local_tesseract',
  tesseractPath: null,
  tesseractLang: 'chi_sim+eng',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen2.5vl:7b',
  byokEnabled: false,
  byokEndpointUrl: '',
  byokModel: '',
  hasByokApiKey: false,
  safeStorageAvailable: true
}

const SAMPLE_MCP_SETTINGS: McpSettingsRecord = {
  enabled: false,
  accessMode: 'privacy_ratio_only',
  httpEnabled: false,
  httpPort: 37291,
  hasHttpToken: false,
  permissionEpoch: 1,
  stdioBridgeCommand: 'gildstep-mcp --stdio',
  offlineBoundaryNote: '仅只读接口'
}

const SAMPLE_MCP_STATUS: McpStatusSnapshot = {
  enabled: false,
  runningHttp: false,
  httpUrl: null,
  accessMode: 'privacy_ratio_only',
  permissionEpoch: 1,
  activeRequests: 0,
  lastRequestAt: null,
  blockedByLockCount: 0
}

function createMockApi(overrides: Partial<FolioApi> = {}): FolioApi {
  return {
    getOverview: vi.fn(async () => ({ ok: true, data: SAMPLE_OVERVIEW })),
    listGroups: vi.fn(async () => ({ ok: true, data: [SAMPLE_GROUP] })),
    listAccounts: vi.fn(async () => ({ ok: true, data: [SAMPLE_ACCOUNT] })),
    listAssets: vi.fn(async () => ({ ok: true, data: [SAMPLE_ASSET] })),
    listPositions: vi.fn(async () => ({ ok: true, data: [SAMPLE_POSITION] })),
    listCashBalances: vi.fn(async () => ({ ok: true, data: [SAMPLE_CASH] })),
    getCashMetrics: vi.fn(async () => ({ ok: true, data: SAMPLE_CASH_METRICS })),
    listCards: vi.fn(async () => ({ ok: true, data: [SAMPLE_CARD] })),
    listStatements: vi.fn(async () => ({ ok: true, data: [SAMPLE_STATEMENT] })),
    listRecurringObligations: vi.fn(async () => ({ ok: true, data: [] })),
    listObligationInstances: vi.fn(async () => ({ ok: true, data: [] })),
    listQuotes: vi.fn(async () => ({ ok: true, data: [SAMPLE_QUOTE] })),
    listFxRates: vi.fn(async () => ({ ok: true, data: [] })),
    listJournals: vi.fn(async () => ({ ok: true, data: [SAMPLE_JOURNAL] })),
    listAlertRules: vi.fn(async () => ({ ok: true, data: [SAMPLE_RULE] })),
    listAlertEvents: vi.fn(async () => ({ ok: true, data: [SAMPLE_ALERT_EVENT] })),
    listImportRules: vi.fn(async () => ({ ok: true, data: [SAMPLE_IMPORT_RULE] })),
    createImportRule: vi.fn(async () => ({ ok: true, data: SAMPLE_IMPORT_RULE })),
    updateImportRule: vi.fn(async () => ({ ok: true, data: { ...SAMPLE_IMPORT_RULE, version: 2 } })),
    deleteImportRule: vi.fn(async () => ({ ok: true, data: { deleted: true } })),
    getQuickCheckinDraft: vi.fn(async () => ({ ok: true, data: SAMPLE_CHECKIN_DRAFT })),
    commitQuickCheckinBatch: vi.fn(async () => ({ ok: true, data: SAMPLE_CHECKIN_RESULT })),
    commitCsvImport: vi.fn(async () => ({ ok: true, data: { importedCount: 2, skippedCount: 0 } })),
    listBenchmarks: vi.fn(async () => ({ ok: true, data: [SAMPLE_BENCHMARK] })),
    createBlendBenchmark: vi.fn(async () => ({
      ok: true,
      data: { ...SAMPLE_BENCHMARK, id: 'bm-blend-1', name: '60/40', kind: 'custom_blend' as const, isBuiltin: false }
    })),
    deleteBenchmark: vi.fn(async () => ({ ok: true, data: { deleted: true } })),
    importBenchmarkPoints: vi.fn(async () => ({
      ok: true,
      data: { benchmarkId: 'bm-csi300', importedCount: 2, updatedCount: 0 }
    })),
    refreshBenchmarks: vi.fn(async () => ({
      ok: true,
      data: { updatedCount: 1, failedCount: 0, offlineMode: false, errors: [], refreshedAt: '2026-12-11T10:00:00Z' }
    })),
    getBenchmarkComparison: vi.fn(async () => ({ ok: true, data: SAMPLE_BENCHMARK_COMPARISON })),
    getBuyAndHoldComparison: vi.fn(async () => ({ ok: true, data: SAMPLE_BUY_AND_HOLD })),
    getHeatmapAndRisk: vi.fn(async () => ({ ok: true, data: SAMPLE_HEATMAP_AND_RISK })),
    getHoldingContributions: vi.fn(async () => ({ ok: true, data: SAMPLE_HOLDING_CONTRIBUTIONS })),
    getSankeyAndXray: vi.fn(async () => ({ ok: true, data: SAMPLE_SANKEY_AND_XRAY })),
    getAssetReview: vi.fn(async () => ({ ok: true, data: SAMPLE_ASSET_REVIEW })),
    getIncomeCalendar: vi.fn(async () => ({ ok: true, data: SAMPLE_INCOME_CALENDAR })),
    createIncomeAnnouncement: vi.fn(async () => ({
      ok: true,
      data: {
        id: 'ann-1',
        assetId: 'ast-510300',
        instrumentId: null,
        kind: 'dividend' as const,
        exDate: '2026-12-15',
        payDate: '2026-12-25',
        perUnitGrossScaled: null,
        estimatedTotalGrossMinor: 50_000,
        currency: 'CNY' as const,
        isSpecial: false,
        source: 'manual',
        note: null,
        createdAt: '2026-12-11T00:00:00Z'
      }
    })),
    deleteIncomeAnnouncement: vi.fn(async () => ({ ok: true, data: { deleted: true } })),
    recordTaxAdjustment: vi.fn(async () => ({
      ok: true,
      data: {
        event: {
          id: 'ev-tax-1',
          eventType: 'DIVIDEND_TAX_ADJUSTMENT' as const,
          eventDate: '2026-12-11',
          seqInDay: 1,
          reversesEventId: null,
          transferPairId: null,
          source: 'manual' as const,
          institutionCode: null,
          externalAccountRef: null,
          externalTxId: null,
          contentFingerprint: 'fp-1',
          note: null,
          createdAt: '2026-12-11T00:00:00Z'
        },
        positionEntries: [],
        cashEntries: [],
        calibrationEntries: [],
        cashCheckpoints: [],
        journal: null
      }
    })),
    listTaxonomies: vi.fn(async () => ({ ok: true, data: SAMPLE_TAXONOMY_OVERVIEW })),
    createTaxonomyDimension: vi.fn(async () => ({
      ok: true,
      data: SAMPLE_TAXONOMY_OVERVIEW.dimensions[0]
    })),
    createTaxonomyNode: vi.fn(async () => ({
      ok: true,
      data: SAMPLE_TAXONOMY_OVERVIEW.nodes[0]
    })),
    setAssetTaxonomyAssignments: vi.fn(async () => ({ ok: true, data: [] })),
    getTaxonomyBreakdown: vi.fn(async () => ({ ok: true, data: SAMPLE_TAXONOMY_BREAKDOWN })),
    simulateTaxonomyRebalance: vi.fn(async () => ({
      ok: true,
      data: {
        dimensionId: 'dim-four-buckets',
        dimensionName: '四笔钱',
        deployableCashBaseMinor: 100_000,
        diagnostics: [],
        suggestedTrades: [],
        residualDriftBps: {},
        unreachableReason: null
      }
    })),
    listWatchlist: vi.fn(async () => ({ ok: true, data: [SAMPLE_WATCHLIST_ITEM] })),
    addWatchlistItem: vi.fn(async () => ({ ok: true, data: SAMPLE_WATCHLIST_ITEM })),
    updateWatchlistItem: vi.fn(async () => ({ ok: true, data: SAMPLE_WATCHLIST_ITEM })),
    removeWatchlistItem: vi.fn(async () => ({ ok: true, data: { deleted: true } })),
    refreshWatchlistQuotes: vi.fn(async () => ({
      ok: true,
      data: {
        updatedCount: 1,
        failedCount: 0,
        triggeredCount: 1,
        offlineMode: false,
        errors: [],
        refreshedAt: '2026-12-11T10:00:00Z'
      }
    })),
    listFundDisclosures: vi.fn(async () => ({ ok: true, data: [SAMPLE_FUND_DISCLOSURE] })),
    importFundDisclosure: vi.fn(async () => ({ ok: true, data: SAMPLE_FUND_DISCLOSURE })),
    refreshFundDisclosure: vi.fn(async () => ({
      ok: true,
      data: {
        updated: true,
        disclosure: SAMPLE_FUND_DISCLOSURE,
        offlineMode: false,
        message: 'ok'
      }
    })),
    computeLookthrough: vi.fn(async () => ({ ok: true, data: SAMPLE_LOOKTHROUGH })),
    listIntelFeeds: vi.fn(async () => ({ ok: true, data: [SAMPLE_INTEL_FEED] })),
    addCustomIntelFeed: vi.fn(async () => ({ ok: true, data: SAMPLE_INTEL_FEED })),
    toggleIntelFeed: vi.fn(async () => ({ ok: true, data: SAMPLE_INTEL_FEED })),
    deleteIntelFeed: vi.fn(async () => ({ ok: true, data: { deleted: true } })),
    refreshIntelFeeds: vi.fn(async () => ({
      ok: true,
      data: {
        refreshedCount: 1,
        newItemCount: 1,
        failedCount: 0,
        offlineMode: false,
        errors: [],
        refreshedAt: '2026-12-11T10:00:00Z'
      }
    })),
    listIntelItems: vi.fn(async () => ({ ok: true, data: [SAMPLE_INTEL_ITEM] })),
    listKolPortfolios: vi.fn(async () => ({ ok: true, data: [SAMPLE_KOL_PORTFOLIO] })),
    importCustomKol: vi.fn(async () => ({ ok: true, data: SAMPLE_KOL_PORTFOLIO })),
    deleteKolPortfolio: vi.fn(async () => ({ ok: true, data: { deleted: true } })),
    refreshSec13f: vi.fn(async () => ({
      ok: true,
      data: {
        updatedCount: 1,
        failedCount: 0,
        offlineMode: false,
        portfolios: [SAMPLE_KOL_PORTFOLIO],
        errors: [],
        refreshedAt: '2026-12-11T10:00:00Z'
      }
    })),
    simulateKolPortfolio: vi.fn(async () => ({ ok: true, data: SAMPLE_KOL_SIMULATION })),
    getShareCardPayload: vi.fn(async () => ({ ok: true, data: SAMPLE_SHARE_CARD })),
    getOcrSettings: vi.fn(async () => ({ ok: true, data: SAMPLE_OCR_SETTINGS })),
    updateOcrSettings: vi.fn(async () => ({ ok: true, data: SAMPLE_OCR_SETTINGS })),
    pickAndParseOcrImage: vi.fn(async () => ({
      ok: true,
      data: {
        engineUsed: 'local_tesseract' as const,
        status: 'ok' as const,
        message: 'ok',
        rawTextPreview: '510300 100 4.20',
        candidates: [],
        csvTextForPreview: 'date,type,symbol,qty,price\n2026-12-11,BUY,510300,100,4.20',
        externalHostUsed: null
      }
    })),
    getMcpStatus: vi.fn(async () => ({
      ok: true,
      data: { settings: SAMPLE_MCP_SETTINGS, status: SAMPLE_MCP_STATUS }
    })),
    updateMcpSettings: vi.fn(async () => ({
      ok: true,
      data: { settings: SAMPLE_MCP_SETTINGS, status: SAMPLE_MCP_STATUS }
    })),
    rotateMcpToken: vi.fn(async () => ({
      ok: true,
      data: { token: 'tok-secret-once', permissionEpoch: 2, settings: SAMPLE_MCP_SETTINGS }
    })),
    exportEmergencyKit: vi.fn(async () => ({
      ok: true,
      data: {
        filePath: 'C:\\kit.html',
        format: 'encrypted_html' as const,
        sha256Hex: 'abc123',
        accountCount: 1,
        holdingCount: 1,
        cardCount: 1
      }
    })),
    verifyEmergencyKit: vi.fn(async () => ({
      ok: true,
      data: {
        valid: true,
        sha256Hex: 'abc123',
        generatedAt: '2026-12-11T10:00:00Z',
        ownerDisplayName: '张先生',
        accountCount: 1,
        holdingCount: 1,
        cardCount: 1,
        message: 'ok'
      }
    })),
    getSettings: vi.fn(async () => ({ ok: true, data: DEFAULT_APP_SETTINGS })),
    listBackups: vi.fn(async () => ({ ok: true, data: [SAMPLE_BACKUP] })),
    lock: vi.fn(async () => ({
      ok: true,
      data: {
        lockConfigState: 'active' as const,
        isLockEnabled: true,
        isLocked: true,
        privacyBlur: false,
        sessionEpoch: 2,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })),
    ...overrides
  } as unknown as FolioApi
}

describe('useAppStore security & sessionEpoch closure (Review Focus #5)', () => {
  it('purges ALL sensitive slices, closes open modals, and clears export previews immediately on lock', () => {
    const api = createMockApi()
    const store = createAppStore(() => api)

    // Populate sensitive workbench state + open modal + export preview + toast
    store.setState({
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      },
      overview: SAMPLE_OVERVIEW,
      groups: [SAMPLE_GROUP],
      accounts: [SAMPLE_ACCOUNT],
      assets: [SAMPLE_ASSET],
      positions: [SAMPLE_POSITION],
      cashBalances: [SAMPLE_CASH],
      cashMetrics: SAMPLE_CASH_METRICS,
      cards: [SAMPLE_CARD],
      statements: [SAMPLE_STATEMENT],
      quotes: [SAMPLE_QUOTE],
      journals: [SAMPLE_JOURNAL],
      alertRules: [SAMPLE_RULE],
      alertEvents: [SAMPLE_ALERT_EVENT],
      importRules: [SAMPLE_IMPORT_RULE],
      backups: [SAMPLE_BACKUP],
      exportPreviewMarkdown: '# Secret Report ¥1,250,000',
      activeModal: 'quick_transaction',
      modalPayload: { assetId: 'ast-510300', amount: '125000' },
      toasts: [{ id: 't-1', tone: 'ok', title: '已记录买入 ¥3,000' }]
    })

    const lockedStatus: SecurityStatus = {
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 2,
      failedAttempts: 0,
      lockedUntilIso: null
    }
    store.getState().handleLockStateChanged(lockedStatus)

    const s = store.getState()
    expect(s.security.isLocked).toBe(true)
    expect(s.security.sessionEpoch).toBe(2)
    expect(s.overview).toBeNull()
    expect(s.groups).toEqual([])
    expect(s.accounts).toEqual([])
    expect(s.assets).toEqual([])
    expect(s.positions).toEqual([])
    expect(s.cashBalances).toEqual([])
    expect(s.cashMetrics).toBeNull()
    expect(s.cards).toEqual([])
    expect(s.statements).toEqual([])
    expect(s.recurringObligations).toEqual([])
    expect(s.obligationInstances).toEqual([])
    expect(s.quotes).toEqual([])
    expect(s.fxRates).toEqual([])
    expect(s.journals).toEqual([])
    expect(s.alertRules).toEqual([])
    expect(s.alertEvents).toEqual([])
    expect(s.importRules).toEqual([])
    expect(s.backups).toEqual([])
    expect(s.exportPreviewMarkdown).toBeNull()
    expect(s.lastQuoteRefresh).toBeNull()
    expect(s.activeModal).toBeNull()
    expect(s.modalPayload).toBeNull()
    expect(s.toasts).toEqual([])
  })

  it('discards in-flight async IPC responses captured under an older sessionEpoch when lock fires mid-flight', async () => {
    const deferredOverview = createDeferred<IpcResult<PortfolioSummary>>()
    const api = createMockApi({
      getOverview: vi.fn(() => deferredOverview.promise)
    })
    const store = createAppStore(() => api)

    store.setState({
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 3,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // Start async overview load while unlocked at epoch 3
    const pendingLoad = store.getState().loadOverview()

    // Mid-flight lock arrives (epoch increments 3 -> 4)
    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 4,
      failedAttempts: 0,
      lockedUntilIso: null
    })

    // Even if an old plaintext IPC response resolves late, store MUST discard it
    deferredOverview.resolve({ ok: true, data: SAMPLE_OVERVIEW, epoch: 3 })
    await pendingLoad

    expect(store.getState().security.isLocked).toBe(true)
    expect(store.getState().security.sessionEpoch).toBe(4)
    expect(store.getState().overview).toBeNull()
  })

  it('discards stale epoch response even if user unlocks quickly into epoch 5 before epoch-3 response resolves', async () => {
    const deferredOverview = createDeferred<IpcResult<PortfolioSummary>>()
    const api = createMockApi({
      getOverview: vi.fn(() => deferredOverview.promise)
    })
    const store = createAppStore(() => api)

    store.setState({
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 3,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    const staleLoad = store.getState().loadOverview()

    // Lock (epoch 4) then unlock (epoch 5)
    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 4,
      failedAttempts: 0,
      lockedUntilIso: null
    })
    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: false,
      privacyBlur: false,
      sessionEpoch: 5,
      failedAttempts: 0,
      lockedUntilIso: null
    })

    // Stale epoch-3 response finally arrives -> MUST be ignored!
    deferredOverview.resolve({ ok: true, data: SAMPLE_OVERVIEW, epoch: 3 })
    await staleLoad

    expect(store.getState().security.sessionEpoch).toBe(5)
    expect(store.getState().overview).toBeNull()
  })

  it('purges sensitive state including settings (proxy credentials) immediately if Main Process returns { ok: false, error: LOCKED } without inflating sessionEpoch', async () => {
    const api = createMockApi({
      getOverview: vi.fn(async () => ({
        ok: false as const,
        error: 'LOCKED' as const,
        message: 'Application is locked'
      }))
    })
    const store = createAppStore(() => api)

    store.setState({
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      },
      settings: {
        ...DEFAULT_APP_SETTINGS,
        proxy: {
          mode: 'custom',
          protocol: 'http',
          host: '127.0.0.1',
          port: 7890
        }
      },
      overview: SAMPLE_OVERVIEW,
      activeModal: 'export_preview',
      exportPreviewMarkdown: '# Sensitive'
    })

    await store.getState().loadOverview()

    const s = store.getState()
    expect(s.security.isLocked).toBe(true)
    // Invariant: Main Process is the sole authority for sessionEpoch (no local epoch inflation!)
    expect(s.security.sessionEpoch).toBe(1)
    expect(s.settings).toBeNull()
    expect(s.overview).toBeNull()
    expect(s.activeModal).toBeNull()
    expect(s.exportPreviewMarkdown).toBeNull()
  })

  it('Invariant: multiple concurrent in-flight LOCKED responses stay idempotent so a single unlock cleanly reloads data', async () => {
    const d1 = createDeferred<IpcResult<PortfolioSummary>>()
    const d2 = createDeferred<IpcResult<PortfolioGroupRecord[]>>()
    const d3 = createDeferred<IpcResult<CashMetricsSummary>>()

    const api = createMockApi({
      getOverview: vi
        .fn()
        .mockImplementationOnce(() => d1.promise)
        .mockImplementation(async () => ({ ok: true as const, data: SAMPLE_OVERVIEW, epoch: 3 })),
      listGroups: vi
        .fn()
        .mockImplementationOnce(() => d2.promise)
        .mockImplementation(async () => ({ ok: true as const, data: [SAMPLE_GROUP], epoch: 3 })),
      getCashMetrics: vi
        .fn()
        .mockImplementationOnce(() => d3.promise)
        .mockImplementation(async () => ({
          ok: true as const,
          data: SAMPLE_CASH_METRICS,
          epoch: 3
        })),
      verifyPin: vi.fn(async () => ({
        ok: true as const,
        data: {
          lockConfigState: 'active' as const,
          isLockEnabled: true,
          isLocked: false,
          privacyBlur: false,
          sessionEpoch: 3,
          failedAttempts: 0,
          lockedUntilIso: null
        }
      })),
      getBootstrapState: vi.fn(async () => ({
        ok: true as const,
        data: {
          appVersion: '0.1.0',
          activeProfile: 'real' as const,
          ledgerGeneration: 1,
          dbHealth: {
            state: 'healthy' as const,
            profile: 'real' as const,
            dbPath: 'C:\\gildstep.db',
            engineKind: 'node:sqlite' as const,
            quarantineDir: null,
            writeGate: 'open' as const,
            errorCode: null,
            message: null,
            detectedSchemaVersion: 1,
            expectedSchemaVersion: 1,
            ledgerGeneration: 1
          },
          security: {
            lockConfigState: 'active' as const,
            isLockEnabled: true,
            isLocked: false,
            privacyBlur: false,
            sessionEpoch: 3,
            failedAttempts: 0,
            lockedUntilIso: null
          },
          settings: DEFAULT_APP_SETTINGS,
          dataSources: []
        }
      }))
    })
    const store = createAppStore(() => api)

    store.setState({
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      },
      settings: DEFAULT_APP_SETTINGS
    })

    // Fire 3 concurrent IPC requests at epoch 1
    const p1 = store.getState().loadOverview()
    const p2 = store.getState().runEpochGuarded((a) => a.listGroups(), (groups) => store.setState({ groups }))
    const p3 = store.getState().runEpochGuarded((a) => a.getCashMetrics(), (cashMetrics) => store.setState({ cashMetrics }))

    // Main Process locks (epoch 1 -> 2) and rejects all 3 with LOCKED
    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 2,
      failedAttempts: 0,
      lockedUntilIso: null
    })
    d1.resolve({ ok: false, error: 'LOCKED', message: 'Locked' })
    d2.resolve({ ok: false, error: 'LOCKED', message: 'Locked' })
    d3.resolve({ ok: false, error: 'LOCKED', message: 'Locked' })
    await Promise.all([p1, p2, p3])

    // Must remain at exact Main Process epoch 2 (NOT locally inflated to 5!) and clear settings
    expect(store.getState().security.sessionEpoch).toBe(2)
    expect(store.getState().security.isLocked).toBe(true)
    expect(store.getState().settings).toBeNull()

    // Single unlock -> Main advances to epoch 3 -> store unlocks and reloads overview cleanly!
    const unlockRes = await store.getState().unlockWithPin('123456')
    expect(unlockRes.ok).toBe(true)
    expect(store.getState().security.isLocked).toBe(false)
    expect(store.getState().security.sessionEpoch).toBe(3)
    expect(store.getState().overview).toEqual(SAMPLE_OVERVIEW)
  })

  it('Invariant: late LOCKED error from a prior epoch NEVER re-locks a newer unlocked session', async () => {
    const staleDeferred = createDeferred<IpcResult<PortfolioSummary>>()
    const api = createMockApi({
      getOverview: vi
        .fn()
        .mockImplementationOnce(() => staleDeferred.promise)
        .mockImplementation(async () => ({ ok: true as const, data: SAMPLE_OVERVIEW, epoch: 3 }))
    })
    const store = createAppStore(() => api)

    // Request starts at epoch 1
    store.setState({
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })
    const staleLoad = store.getState().loadOverview()

    // Lock at epoch 2, then unlock at epoch 3 and load fresh epoch-3 data
    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 2,
      failedAttempts: 0,
      lockedUntilIso: null
    })
    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: false,
      privacyBlur: false,
      sessionEpoch: 3,
      failedAttempts: 0,
      lockedUntilIso: null
    })
    store.setState({ settings: DEFAULT_APP_SETTINGS })
    await store.getState().loadOverview()
    expect(store.getState().overview).toEqual(SAMPLE_OVERVIEW)

    // Now the stale epoch-1 LOCKED rejection arrives late -> MUST be ignored!
    staleDeferred.resolve({ ok: false, error: 'LOCKED', message: 'Locked at epoch 2' })
    await staleLoad

    const s = store.getState()
    expect(s.security.isLocked).toBe(false)
    expect(s.security.sessionEpoch).toBe(3)
    expect(s.overview).toEqual(SAMPLE_OVERVIEW)
    expect(s.settings).toEqual(DEFAULT_APP_SETTINGS)
  })

  it('Invariant: advancing ledgerGeneration purges stale slices, closes active modal, and discards in-flight responses from prior generation', async () => {
    const deferredOverview = createDeferred<IpcResult<PortfolioSummary>>()
    const api = createMockApi({
      getOverview: vi.fn(() => deferredOverview.promise)
    })
    const store = createAppStore(() => api)

    store.setState({
      activeProfile: 'demo',
      ledgerGeneration: 1,
      overview: SAMPLE_OVERVIEW,
      activeModal: 'quick_transaction',
      modalPayload: { assetId: 'ast-510300' },
      security: {
        lockConfigState: 'disabled',
        isLockEnabled: false,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // Start overview load under ledgerGeneration 1
    const pending = store.getState().loadOverview()

    // Profile switch / backup restore broadcasts ledgerGeneration 2
    store.getState().handleDbHealthChanged({
      profile: 'real',
      ledgerGeneration: 2,
      dbHealth: {
        state: 'healthy',
        profile: 'real',
        dbPath: 'C:\\gildstep.db',
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: 1,
        expectedSchemaVersion: 1,
        ledgerGeneration: 2
      }
    })

    // Stale generation-1 overview resolves late -> MUST be discarded!
    deferredOverview.resolve({ ok: true, data: SAMPLE_OVERVIEW })
    await pending

    const s = store.getState()
    expect(s.ledgerGeneration).toBe(2)
    expect(s.activeProfile).toBe('real')
    expect(s.activeModal).toBeNull()
    expect(s.overview).toBeNull()
  })

  it('prevents opening modals or loading sensitive data while locked', async () => {
    const getOverviewMock = vi.fn(async () => ({ ok: true as const, data: SAMPLE_OVERVIEW }))
    const api = createMockApi({ getOverview: getOverviewMock })
    const store = createAppStore(() => api)

    store.setState({
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: true,
        privacyBlur: false,
        sessionEpoch: 2,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    store.getState().openModal('quick_transaction', { test: 1 })
    expect(store.getState().activeModal).toBeNull()
    expect(store.getState().modalPayload).toBeNull()

    await store.getState().loadOverview()
    expect(getOverviewMock).not.toHaveBeenCalled()
    expect(store.getState().overview).toBeNull()
  })

  it('prevents a late-resolving setPrivacyBlur from an older epoch from falsely unlocking LockScreen', async () => {
    const deferredBlur = createDeferred<IpcResult<SecurityStatus>>()
    const api = createMockApi({
      setPrivacyBlur: vi.fn(() => deferredBlur.promise)
    })
    const store = createAppStore(() => api)

    store.setState({
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // Start setPrivacyBlur while unlocked at epoch 1
    const blurPromise = store.getState().togglePrivacyBlur(true)

    // User presses Ctrl+L -> locks immediately, advancing epoch to 2
    await store.getState().lockApp()
    expect(store.getState().security.isLocked).toBe(true)
    expect(store.getState().security.sessionEpoch).toBe(2)

    // Stale setPrivacyBlur response from epoch 1 arrives claiming isLocked: false
    deferredBlur.resolve({
      ok: true,
      data: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: true,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })
    await blurPromise

    // LockScreen MUST stay locked at epoch 2!
    expect(store.getState().security.isLocked).toBe(true)
    expect(store.getState().security.sessionEpoch).toBe(2)
  })

  it('prevents late-resolving switchProfile and stale handleLockStateChanged from unlocking or leaking data', async () => {
    const deferredSwitch = createDeferred<IpcResult<BootstrapState>>()
    const getOverviewMock = vi.fn(async () => ({ ok: true as const, data: SAMPLE_OVERVIEW }))
    const api = createMockApi({
      switchProfile: vi.fn(() => deferredSwitch.promise),
      getOverview: getOverviewMock
    })
    const store = createAppStore(() => api)

    store.setState({
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 2,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // Initiate profile switch at epoch 2
    const switchPromise = store.getState().switchProfile('demo')

    // Lock happens mid-flight (epoch -> 3)
    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 3,
      failedAttempts: 0,
      lockedUntilIso: null
    })

    // Stale switchProfile response from epoch 2 resolves with unlocked status & settings
    deferredSwitch.resolve({
      ok: true,
      data: {
        appVersion: '0.1.0',
        activeProfile: 'demo',
        dbHealth: {
          state: 'healthy',
          profile: 'demo',
          dbPath: 'C:\\demo.db',
          engineKind: 'node:sqlite',
          quarantineDir: null,
          writeGate: 'open',
          errorCode: null,
          message: null,
          detectedSchemaVersion: 1,
          expectedSchemaVersion: 1
        },
        security: {
          lockConfigState: 'active',
          isLockEnabled: true,
          isLocked: false,
          privacyBlur: false,
          sessionEpoch: 2,
          failedAttempts: 0,
          lockedUntilIso: null
        },
        settings: DEFAULT_APP_SETTINGS,
        dataSources: []
      }
    })
    await switchPromise

    // Also test out-of-order stale lock broadcast from epoch 2
    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: false,
      privacyBlur: false,
      sessionEpoch: 2,
      failedAttempts: 0,
      lockedUntilIso: null
    })

    const s = store.getState()
    expect(s.security.isLocked).toBe(true)
    expect(s.security.sessionEpoch).toBe(3)
    expect(s.overview).toBeNull()
    expect(s.toasts).toEqual([])
    expect(getOverviewMock).not.toHaveBeenCalled()
  })

  it('resets net_worth_only groupScopeKey to ALL when switching viewScope to investment', () => {
    const getOverviewMock = vi.fn(async () => ({ ok: true as const, data: SAMPLE_OVERVIEW }))
    const api = createMockApi({ getOverview: getOverviewMock })
    const store = createAppStore(() => api)

    const netWorthGroup: PortfolioGroupRecord = {
      id: 'grp-house',
      name: '个人房产与非标',
      scope: 'net_worth_only',
      color: '#64748B',
      sortOrder: 1,
      isDefault: false
    }

    store.setState({
      viewScope: 'net_worth',
      groups: [SAMPLE_GROUP, netWorthGroup],
      groupScopeKey: netWorthGroup.id
    })

    // Switching to investment while a net_worth_only group is active must reset to ALL
    store.getState().setViewScope('investment')
    expect(store.getState().viewScope).toBe('investment')
    expect(store.getState().groupScopeKey).toBe(ALL_GROUP_SCOPE_KEY)
    expect(getOverviewMock).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'investment', groupScopeKey: ALL_GROUP_SCOPE_KEY })
    )

    // Keeping a valid investment group active should remain intact
    store.setState({ viewScope: 'net_worth', groupScopeKey: SAMPLE_GROUP.id })
    store.getState().setViewScope('investment')
    expect(store.getState().groupScopeKey).toBe(SAMPLE_GROUP.id)
  })

  it('Hardening: switchProfile succeeds deterministically across ALL 3 arrival orders (broadcast-first, reply-first, mid-flight lock) and syncs clientContext', async () => {
    const makeBootstrap = (
      profile: 'real' | 'demo',
      gen: number,
      displayCurrency: 'CNY' | 'USD' | 'HKD',
      epoch = 1
    ): BootstrapState => ({
      appVersion: '0.1.0',
      activeProfile: profile,
      ledgerGeneration: gen,
      dbHealth: {
        state: 'healthy',
        profile,
        dbPath: `C:\\${profile}.db`,
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: 1,
        expectedSchemaVersion: 1,
        ledgerGeneration: gen
      },
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: epoch,
        failedAttempts: 0,
        lockedUntilIso: null
      },
      settings: {
        ...DEFAULT_APP_SETTINGS,
        activeProfile: profile,
        displayCurrency
      },
      dataSources: []
    })

    // --- Order 1: DB_HEALTH_CHANGED broadcast arrives BEFORE switchProfile IPC reply (Hardening:exact counterexample) ---
    const deferredSwitch1 = createDeferred<IpcResult<BootstrapState>>()
    const setClientContextMock1 = vi.fn()
    const api1 = createMockApi({
      setClientContext: setClientContextMock1,
      switchProfile: vi.fn(() => deferredSwitch1.promise)
    })
    const store1 = createAppStore(() => api1)
    store1.setState({
      activeProfile: 'real',
      ledgerGeneration: 1,
      displayCurrency: 'CNY',
      settings: { ...DEFAULT_APP_SETTINGS, displayCurrency: 'CNY' },
      overview: SAMPLE_OVERVIEW,
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    const pSwitch1 = store1.getState().switchProfile('real')
    const nextRealBootstrap2 = makeBootstrap('real', 2, 'USD', 1)
    // Broadcast arrives FIRST!
    store1.getState().handleDbHealthChanged({
      profile: 'real',
      ledgerGeneration: 2,
      dbHealth: nextRealBootstrap2.dbHealth
    })
    // Now IPC reply arrives!
    deferredSwitch1.resolve({ ok: true, data: nextRealBootstrap2 })
    await pSwitch1

    const s1 = store1.getState()
    expect(s1.activeProfile).toBe('real')
    expect(s1.ledgerGeneration).toBe(2)
    expect(s1.settings).not.toBeNull()
    expect(s1.settings?.displayCurrency).toBe('USD')
    expect(s1.displayCurrency).toBe('USD')
    expect(s1.overview).toEqual(SAMPLE_OVERVIEW)
    expect(setClientContextMock1).toHaveBeenLastCalledWith({
      expectedProfile: 'real',
      expectedGeneration: 2
    })

    // --- Order 2: switchProfile IPC reply arrives BEFORE DB_HEALTH_CHANGED broadcast ---
    const deferredSwitch2 = createDeferred<IpcResult<BootstrapState>>()
    const api2 = createMockApi({
      switchProfile: vi.fn(() => deferredSwitch2.promise)
    })
    const store2 = createAppStore(() => api2)
    store2.setState({
      activeProfile: 'real',
      ledgerGeneration: 1,
      displayCurrency: 'CNY',
      settings: { ...DEFAULT_APP_SETTINGS, displayCurrency: 'CNY' },
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    const pSwitch2 = store2.getState().switchProfile('real')
    deferredSwitch2.resolve({ ok: true, data: nextRealBootstrap2 })
    await pSwitch2
    // Late matching broadcast arrives AFTER reply
    store2.getState().handleDbHealthChanged({
      profile: 'real',
      ledgerGeneration: 2,
      dbHealth: nextRealBootstrap2.dbHealth
    })
    const s2 = store2.getState()
    expect(s2.activeProfile).toBe('real')
    expect(s2.ledgerGeneration).toBe(2)
    expect(s2.settings?.displayCurrency).toBe('USD')
    expect(s2.displayCurrency).toBe('USD')
    expect(s2.overview).toEqual(SAMPLE_OVERVIEW)

    // --- Order 3: restoreFromBackup broadcast-first returns ok=true (NEVER bogus LOCKED!), while real mid-flight lock returns LOCKED ---
    const deferredRestoreOk = createDeferred<IpcResult<BootstrapState>>()
    const api3 = createMockApi({
      restoreFromBackupFile: vi.fn(() => deferredRestoreOk.promise)
    })
    const store3 = createAppStore(() => api3)
    store3.setState({
      activeProfile: 'real',
      ledgerGeneration: 1,
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })
    const restoreBootstrap2 = makeBootstrap('real', 2, 'HKD', 1)
    const pRestoreOk = store3.getState().restoreFromBackup('C:\\backup.gsbackup', 'secret123')
    store3.getState().handleDbHealthChanged({
      profile: 'real',
      ledgerGeneration: 2,
      dbHealth: restoreBootstrap2.dbHealth
    })
    deferredRestoreOk.resolve({ ok: true, data: restoreBootstrap2 })
    const restoreResOk = await pRestoreOk
    expect(restoreResOk.ok).toBe(true)
    expect(store3.getState().settings?.displayCurrency).toBe('HKD')
    expect(store3.getState().displayCurrency).toBe('HKD')

    // Real mid-flight lock during restore MUST reject with LOCKED & purge settings
    const deferredRestoreLocked = createDeferred<IpcResult<BootstrapState>>()
    const api4 = createMockApi({
      restoreFromBackupFile: vi.fn(() => deferredRestoreLocked.promise)
    })
    const store4 = createAppStore(() => api4)
    store4.setState({
      activeProfile: 'real',
      ledgerGeneration: 2,
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })
    const pRestoreLocked = store4.getState().restoreFromBackup('C:\\backup.gsbackup', 'secret123')
    store4.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 2,
      failedAttempts: 0,
      lockedUntilIso: null
    })
    deferredRestoreLocked.resolve({ ok: true, data: makeBootstrap('real', 3, 'HKD', 1) })
    const restoreResLocked = await pRestoreLocked
    expect(restoreResLocked.ok).toBe(false)
    if (!restoreResLocked.ok) {
      expect(restoreResLocked.error).toBe('LOCKED')
    }
    expect(store4.getState().security.isLocked).toBe(true)
    expect(store4.getState().settings).toBeNull()
  })

  it('Hardening: handleQuotesUpdated drops stale-generation and locked quote broadcasts', () => {
    const getOverviewMock = vi.fn(async () => ({ ok: true as const, data: SAMPLE_OVERVIEW }))
    const api = createMockApi({ getOverview: getOverviewMock })
    const store = createAppStore(() => api)

    store.setState({
      activeProfile: 'demo',
      ledgerGeneration: 2,
      security: {
        lockConfigState: 'disabled',
        isLockEnabled: false,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // Broadcast from stale generation 1 MUST be dropped
    store.getState().handleQuotesUpdated({
      updatedCount: 1,
      failedCount: 1,
      fxUpdatedCount: 0,
      offlineMode: false,
      proxyMode: 'direct',
      errors: [{ target: 'SECRET_REAL_TICKER', reason: 'timeout', code: 'TIMEOUT' }],
      refreshedAt: '2026-12-11T05:00:00Z',
      ledgerGeneration: 1
    })
    expect(store.getState().lastQuoteRefresh).toBeNull()
    expect(getOverviewMock).not.toHaveBeenCalled()

    // Broadcast from matching generation 2 IS accepted
    store.getState().handleQuotesUpdated({
      updatedCount: 3,
      failedCount: 0,
      fxUpdatedCount: 2,
      offlineMode: false,
      proxyMode: 'direct',
      errors: [],
      refreshedAt: '2026-12-11T05:01:00Z',
      ledgerGeneration: 2
    })
    expect(store.getState().lastQuoteRefresh?.updatedCount).toBe(3)
    expect(getOverviewMock).toHaveBeenCalledTimes(1)
  })

  it('Hardening: localized money parse errors never leak raw input digits and statementsRemainingStatus tracks authoritative loading/error states', async () => {
    let caught: unknown
    try {
      toMinorUnits('12345.6.7', 'CNY')
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(MoneyMathError)
    const msg = formatMoneyErrorLocalized((caught as MoneyMathError).code, '成交金额')
    expect(msg).not.toContain('12345')
    expect(msg).not.toContain('6.7')

    const apiFail = createMockApi({
      listStatementsWithRemaining: vi.fn(async () => ({
        ok: false as const,
        error: 'INTERNAL_ERROR' as const,
        message: 'db unavailable'
      }))
    })
    const storeFail = createAppStore(() => apiFail)
    await storeFail.getState().loadObligationsData()
    expect(storeFail.getState().statementsRemainingStatus).toBe('error')

    const apiOk = createMockApi({
      listStatementsWithRemaining: vi.fn(async () => ({ ok: true as const, data: [] }))
    })
    const storeOk = createAppStore(() => apiOk)
    await storeOk.getState().loadObligationsData()
    expect(storeOk.getState().statementsRemainingStatus).toBe('ready')
  })

  it('v0.2 security: purges importRules on lock & ledgerGeneration advance, closes quick_checkin modal on lock, and guards new v0.2 actions', async () => {
    const getOverviewMock = vi.fn(async () => ({ ok: true as const, data: SAMPLE_OVERVIEW }))
    const api = createMockApi({ getOverview: getOverviewMock })
    const store = createAppStore(() => api)

    store.setState({
      activeProfile: 'real',
      ledgerGeneration: 1,
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // Load importRules and open quick_checkin modal while unlocked
    await store.getState().loadImportRules()
    expect(store.getState().importRules).toEqual([SAMPLE_IMPORT_RULE])

    store.getState().openModal('quick_checkin')
    expect(store.getState().activeModal).toBe('quick_checkin')

    // Commit quick check-in batch increments snapshotRevision and reloads workbench
    const commitRes = await store.getState().commitQuickCheckinBatch({
      asOfDate: '2026-12-31',
      expectedGeneration: 1,
      idempotencyKey: 'checkin-2026-12-31-test',
      cashUpdates: [],
      calibrationUpdates: [],
      cardUpdates: [],
      takeSnapshotAfter: true
    })
    expect(commitRes?.ok).toBe(true)
    expect(store.getState().snapshotRevision).toBe(1)
    expect(getOverviewMock).toHaveBeenCalled()

    // Profile switch / generation advance MUST purge importRules and close quick_checkin modal
    store.getState().handleDbHealthChanged({
      profile: 'demo',
      ledgerGeneration: 2,
      dbHealth: {
        state: 'healthy',
        profile: 'demo',
        dbPath: 'C:\\demo.db',
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: 3,
        expectedSchemaVersion: 3,
        ledgerGeneration: 2
      }
    })
    expect(store.getState().importRules).toEqual([])
    expect(store.getState().activeModal).toBeNull()

    // Reload importRules, open quick_checkin, then lock -> MUST purge importRules & close modal
    await store.getState().loadImportRules()
    store.getState().openModal('quick_checkin')
    expect(store.getState().importRules).toHaveLength(1)
    expect(store.getState().activeModal).toBe('quick_checkin')

    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 2,
      failedAttempts: 0,
      lockedUntilIso: null
    })
    expect(store.getState().importRules).toEqual([])
    expect(store.getState().activeModal).toBeNull()

    // While locked, opening quick_checkin or loading importRules / draft MUST be blocked
    store.getState().openModal('quick_checkin')
    expect(store.getState().activeModal).toBeNull()
    expect(await store.getState().loadImportRules()).toBeNull()
    expect(await store.getState().getQuickCheckinDraft('2026-12-31')).toBeNull()
  })

  it('v0.2 ledgerGeneration sync: commitQuickCheckinBatch & commitCsvImport survive DB_HEALTH_CHANGED broadcast-first without discarding reply or losing settings', async () => {
    const deferredCheckin = createDeferred<IpcResult<QuickCheckinCommitResult>>()
    const deferredCsv = createDeferred<IpcResult<{ importedCount: number; skippedCount: number }>>()
    const setClientContextMock = vi.fn()
    const api = createMockApi({
      setClientContext: setClientContextMock,
      commitQuickCheckinBatch: vi.fn(() => deferredCheckin.promise),
      commitCsvImport: vi.fn(() => deferredCsv.promise)
    })
    const store = createAppStore(() => api)
    store.setState({
      activeProfile: 'real',
      ledgerGeneration: 1,
      settings: DEFAULT_APP_SETTINGS,
      activeModal: 'quick_checkin',
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // 1. commitQuickCheckinBatch with DB_HEALTH_CHANGED broadcast arriving BEFORE reply
    const pCheckin = store.getState().commitQuickCheckinBatch({
      asOfDate: '2026-12-31',
      expectedGeneration: 1,
      idempotencyKey: 'checkin-2026-12-31-sync',
      cashUpdates: [],
      calibrationUpdates: [],
      cardUpdates: [],
      takeSnapshotAfter: true
    })
    store.getState().handleDbHealthChanged({
      profile: 'real',
      ledgerGeneration: 2,
      dbHealth: {
        state: 'healthy',
        profile: 'real',
        dbPath: 'C:\\gildstep.db',
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: 3,
        expectedSchemaVersion: 3,
        ledgerGeneration: 2
      }
    })
    deferredCheckin.resolve({
      ok: true,
      data: { ...SAMPLE_CHECKIN_RESULT, ledgerGeneration: 2 }
    })
    const checkinRes = await pCheckin
    expect(checkinRes?.ok).toBe(true)
    expect(store.getState().ledgerGeneration).toBe(2)
    expect(store.getState().overview).toEqual(SAMPLE_OVERVIEW)
    expect(store.getState().settings).toEqual(DEFAULT_APP_SETTINGS)
    expect(setClientContextMock).toHaveBeenLastCalledWith({
      expectedProfile: 'real',
      expectedGeneration: 2
    })

    // 2. commitCsvImport with DB_HEALTH_CHANGED broadcast arriving BEFORE reply
    store.getState().openModal('csv_import')
    const pCsv = store.getState().commitCsvImport({
      previewToken: 'tok-1',
      rows: [],
      linkCashAccount: true
    })
    store.getState().handleDbHealthChanged({
      profile: 'real',
      ledgerGeneration: 3,
      dbHealth: {
        state: 'healthy',
        profile: 'real',
        dbPath: 'C:\\gildstep.db',
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: 3,
        expectedSchemaVersion: 3,
        ledgerGeneration: 3
      }
    })
    deferredCsv.resolve({ ok: true, data: { importedCount: 3, skippedCount: 1 } })
    const csvRes = await pCsv
    expect(csvRes.ok).toBe(true)
    expect(store.getState().ledgerGeneration).toBe(3)
    expect(store.getState().overview).toEqual(SAMPLE_OVERVIEW)
    expect(store.getState().settings).toEqual(DEFAULT_APP_SETTINGS)
    expect(setClientContextMock).toHaveBeenLastCalledWith({
      expectedProfile: 'real',
      expectedGeneration: 3
    })
  })

  it('v0.3 security: purges all analytics slices & closes AssetReviewDrawer on lock and profile/generation switch, and blocks locked analytics IPC', async () => {
    const getAssetReviewMock = vi.fn(async () => ({ ok: true as const, data: SAMPLE_ASSET_REVIEW }))
    const listBenchmarksMock = vi.fn(async () => ({ ok: true as const, data: [SAMPLE_BENCHMARK] }))
    const api = createMockApi({
      getAssetReview: getAssetReviewMock,
      listBenchmarks: listBenchmarksMock
    })
    const store = createAppStore(() => api)

    store.setState({
      activeProfile: 'real',
      ledgerGeneration: 1,
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // Populate all v0.3 analytics slices & open AssetReviewDrawer while unlocked
    await store.getState().loadBenchmarks()
    store.getState().setSelectedBenchmarkId('bm-csi300')
    store.getState().setShowBuyAndHold(true)
    await store.getState().loadAnalyticsSuite()
    await store.getState().openAssetReviewDrawer('ast-510300')

    let s = store.getState()
    expect(s.benchmarks).toEqual([SAMPLE_BENCHMARK])
    expect(s.selectedBenchmarkId).toBe('bm-csi300')
    expect(s.showBuyAndHold).toBe(true)
    expect(s.benchmarkComparison).toEqual(SAMPLE_BENCHMARK_COMPARISON)
    expect(s.buyAndHoldComparison).toEqual(SAMPLE_BUY_AND_HOLD)
    expect(s.heatmapAndRisk).toEqual(SAMPLE_HEATMAP_AND_RISK)
    expect(s.holdingContributions).toEqual(SAMPLE_HOLDING_CONTRIBUTIONS)
    expect(s.sankeyAndXray).toEqual(SAMPLE_SANKEY_AND_XRAY)
    expect(s.assetReviewAssetId).toBe('ast-510300')
    expect(s.assetReviewData).toEqual(SAMPLE_ASSET_REVIEW)

    // 1. Profile switch / ledgerGeneration advance MUST purge all v0.3 slices & close AssetReviewDrawer
    store.getState().handleDbHealthChanged({
      profile: 'demo',
      ledgerGeneration: 2,
      dbHealth: {
        state: 'healthy',
        profile: 'demo',
        dbPath: 'C:\\demo.db',
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: 4,
        expectedSchemaVersion: 4,
        ledgerGeneration: 2
      }
    })

    s = store.getState()
    expect(s.benchmarks).toEqual([])
    expect(s.selectedBenchmarkId).toBeNull()
    expect(s.showBuyAndHold).toBe(false)
    expect(s.benchmarkComparison).toBeNull()
    expect(s.buyAndHoldComparison).toBeNull()
    expect(s.heatmapAndRisk).toBeNull()
    expect(s.holdingContributions).toBeNull()
    expect(s.sankeyAndXray).toBeNull()
    expect(s.assetReviewAssetId).toBeNull()
    expect(s.assetReviewData).toBeNull()

    // 2. Re-populate and trigger lock -> MUST purge all v0.3 slices & close drawer atomically
    await store.getState().loadBenchmarks()
    store.getState().setSelectedBenchmarkId('bm-csi300')
    store.getState().setShowBuyAndHold(true)
    await store.getState().loadAnalyticsSuite()
    await store.getState().openAssetReviewDrawer('ast-510300')
    expect(store.getState().assetReviewData).toEqual(SAMPLE_ASSET_REVIEW)

    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 2,
      failedAttempts: 0,
      lockedUntilIso: null
    })

    s = store.getState()
    expect(s.benchmarks).toEqual([])
    expect(s.selectedBenchmarkId).toBeNull()
    expect(s.showBuyAndHold).toBe(false)
    expect(s.benchmarkComparison).toBeNull()
    expect(s.buyAndHoldComparison).toBeNull()
    expect(s.heatmapAndRisk).toBeNull()
    expect(s.holdingContributions).toBeNull()
    expect(s.sankeyAndXray).toBeNull()
    expect(s.assetReviewAssetId).toBeNull()
    expect(s.assetReviewData).toBeNull()

    // 3. While locked, v0.3 actions MUST NOT invoke IPC or mutate drawer/selection state
    const reviewCallsBefore = getAssetReviewMock.mock.calls.length
    const bmCallsBefore = listBenchmarksMock.mock.calls.length
    expect(await store.getState().openAssetReviewDrawer('ast-510300')).toBeNull()
    expect(await store.getState().loadBenchmarks()).toBeNull()
    store.getState().setSelectedBenchmarkId('bm-csi300')
    store.getState().setShowBuyAndHold(true)
    await store.getState().loadAnalyticsSuite()

    expect(getAssetReviewMock.mock.calls.length).toBe(reviewCallsBefore)
    expect(listBenchmarksMock.mock.calls.length).toBe(bmCallsBefore)
    expect(store.getState().assetReviewAssetId).toBeNull()
    expect(store.getState().selectedBenchmarkId).toBeNull()
    expect(store.getState().showBuyAndHold).toBe(false)
  })

  it('v0.4 security: purges incomeCalendar, taxonomy, watchlist, lookthrough & transactionPrefill on lock and profile switch, and blocks locked v0.4 IPC', async () => {
    const getIncomeMock = vi.fn(async () => ({ ok: true as const, data: SAMPLE_INCOME_CALENDAR }))
    const listWatchlistMock = vi.fn(async () => ({ ok: true as const, data: [SAMPLE_WATCHLIST_ITEM] }))
    const computeLookthroughMock = vi.fn(async () => ({ ok: true as const, data: SAMPLE_LOOKTHROUGH }))
    const api = createMockApi({
      getIncomeCalendar: getIncomeMock,
      listWatchlist: listWatchlistMock,
      computeLookthrough: computeLookthroughMock
    })
    const store = createAppStore(() => api)

    store.setState({
      activeProfile: 'real',
      ledgerGeneration: 1,
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // Populate all v0.4 slices + transactionPrefill while unlocked
    await store.getState().loadIncomeCalendar()
    await store.getState().loadTaxonomies()
    await store.getState().loadTaxonomyBreakdown({ dimensionId: 'dim-four-buckets' })
    await store.getState().loadWatchlist()
    await store.getState().loadFundDisclosures()
    await store.getState().computeLookthrough()
    store.getState().openTransactionWithPrefill({
      symbol: 'AAPL',
      name: 'Apple Inc.',
      market: 'US',
      currency: 'USD',
      eventType: 'BUY',
      unitPriceScaled: 178_000_000,
      thesisNote: '目标价触发买入',
      strategyTag: '核心成长'
    })

    let s = store.getState()
    expect(s.incomeCalendar).toEqual(SAMPLE_INCOME_CALENDAR)
    expect(s.taxonomyOverview).toEqual(SAMPLE_TAXONOMY_OVERVIEW)
    expect(s.selectedTaxonomyDimensionId).toBe('dim-four-buckets')
    expect(s.taxonomyBreakdown).toEqual(SAMPLE_TAXONOMY_BREAKDOWN)
    expect(s.watchlistItems).toEqual([SAMPLE_WATCHLIST_ITEM])
    expect(s.fundDisclosures).toEqual([SAMPLE_FUND_DISCLOSURE])
    expect(s.lookthroughResult).toEqual(SAMPLE_LOOKTHROUGH)
    expect(s.transactionPrefill?.symbol).toBe('AAPL')
    expect(s.activeModal).toBe('quick_transaction')

    // 1. Profile switch / ledgerGeneration advance MUST purge all v0.4 slices & transactionPrefill
    store.getState().handleDbHealthChanged({
      profile: 'demo',
      ledgerGeneration: 2,
      dbHealth: {
        state: 'healthy',
        profile: 'demo',
        dbPath: 'C:\\demo.db',
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: 5,
        expectedSchemaVersion: 5,
        ledgerGeneration: 2
      }
    })

    s = store.getState()
    expect(s.incomeCalendar).toBeNull()
    expect(s.taxonomyOverview).toBeNull()
    expect(s.selectedTaxonomyDimensionId).toBeNull()
    expect(s.taxonomyBreakdown).toBeNull()
    expect(s.watchlistItems).toEqual([])
    expect(s.fundDisclosures).toEqual([])
    expect(s.lookthroughResult).toBeNull()
    expect(s.transactionPrefill).toBeNull()
    expect(s.activeModal).toBeNull()

    // 2. Re-populate and trigger lock -> MUST purge all v0.4 slices & transactionPrefill atomically
    await store.getState().loadIncomeCalendar()
    await store.getState().loadTaxonomies()
    await store.getState().loadTaxonomyBreakdown({ dimensionId: 'dim-four-buckets' })
    await store.getState().loadWatchlist()
    await store.getState().loadFundDisclosures()
    await store.getState().computeLookthrough()
    store.getState().openTransactionWithPrefill({
      symbol: 'AAPL',
      eventType: 'BUY',
      unitPriceScaled: 178_000_000,
      thesisNote: '敏感策略笔记'
    })
    expect(store.getState().transactionPrefill?.thesisNote).toBe('敏感策略笔记')

    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 2,
      failedAttempts: 0,
      lockedUntilIso: null
    })

    s = store.getState()
    expect(s.incomeCalendar).toBeNull()
    expect(s.taxonomyOverview).toBeNull()
    expect(s.selectedTaxonomyDimensionId).toBeNull()
    expect(s.taxonomyBreakdown).toBeNull()
    expect(s.watchlistItems).toEqual([])
    expect(s.fundDisclosures).toEqual([])
    expect(s.lookthroughResult).toBeNull()
    expect(s.transactionPrefill).toBeNull()
    expect(s.activeModal).toBeNull()

    // 3. While locked, v0.4 actions MUST NOT invoke IPC or mutate prefill/selection state
    const incBefore = getIncomeMock.mock.calls.length
    const wlBefore = listWatchlistMock.mock.calls.length
    const ltBefore = computeLookthroughMock.mock.calls.length

    expect(await store.getState().loadIncomeCalendar()).toBeNull()
    expect(await store.getState().loadWatchlist()).toBeNull()
    expect(await store.getState().computeLookthrough()).toBeNull()
    store.getState().setSelectedTaxonomyDimensionId('dim-four-buckets')
    store.getState().openTransactionWithPrefill({ symbol: 'AAPL', eventType: 'BUY' })

    expect(getIncomeMock.mock.calls.length).toBe(incBefore)
    expect(listWatchlistMock.mock.calls.length).toBe(wlBefore)
    expect(computeLookthroughMock.mock.calls.length).toBe(ltBefore)
    expect(store.getState().selectedTaxonomyDimensionId).toBeNull()
    expect(store.getState().transactionPrefill).toBeNull()
    expect(store.getState().activeModal).toBeNull()
  })

  it('v0.5 security: purges intel, KOL sandbox, shareCard, OCR & MCP slices and closes share_card modal on lock and profile switch', async () => {
    const listFeedsMock = vi.fn(async () => ({ ok: true as const, data: [SAMPLE_INTEL_FEED] }))
    const listItemsMock = vi.fn(async () => ({ ok: true as const, data: [SAMPLE_INTEL_ITEM] }))
    const getShareCardMock = vi.fn(async () => ({ ok: true as const, data: SAMPLE_SHARE_CARD }))
    const getMcpMock = vi.fn(async () => ({
      ok: true as const,
      data: { settings: SAMPLE_MCP_SETTINGS, status: SAMPLE_MCP_STATUS }
    }))

    const api = createMockApi({
      listIntelFeeds: listFeedsMock,
      listIntelItems: listItemsMock,
      getShareCardPayload: getShareCardMock,
      getMcpStatus: getMcpMock
    })
    const store = createAppStore(() => api)

    store.setState({
      activeProfile: 'real',
      ledgerGeneration: 1,
      security: {
        lockConfigState: 'active',
        isLockEnabled: true,
        isLocked: false,
        privacyBlur: false,
        sessionEpoch: 1,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    })

    // Populate ALL v0.5 slices + open share_card modal while unlocked
    await store.getState().loadIntelFeeds()
    await store.getState().loadIntelItems()
    await store.getState().loadKolPortfolios()
    await store.getState().simulateKolPortfolio({ kolPortfolioId: 'kol-1', budgetBaseMinor: 10_000_000 })
    await store.getState().loadShareCardPayload()
    await store.getState().loadOcrSettings()
    await store.getState().loadMcpStatus()
    store.getState().openModal('share_card')

    let s = store.getState()
    expect(s.intelFeeds).toEqual([SAMPLE_INTEL_FEED])
    expect(s.intelItems).toEqual([SAMPLE_INTEL_ITEM])
    expect(s.kolPortfolios).toEqual([SAMPLE_KOL_PORTFOLIO])
    expect(s.kolSimulation).toEqual(SAMPLE_KOL_SIMULATION)
    expect(s.shareCardPayload).toEqual(SAMPLE_SHARE_CARD)
    expect(s.ocrSettings).toEqual(SAMPLE_OCR_SETTINGS)
    expect(s.mcpSettings).toEqual(SAMPLE_MCP_SETTINGS)
    expect(s.mcpStatus).toEqual(SAMPLE_MCP_STATUS)
    expect(s.activeModal).toBe('share_card')

    // 1. Profile switch / ledgerGeneration advance MUST purge all v0.5 slices & close share_card modal
    store.getState().handleDbHealthChanged({
      profile: 'demo',
      ledgerGeneration: 2,
      dbHealth: {
        state: 'healthy',
        profile: 'demo',
        dbPath: 'C:\\demo.db',
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: 6,
        expectedSchemaVersion: 6,
        ledgerGeneration: 2
      }
    })

    s = store.getState()
    expect(s.intelFeeds).toEqual([])
    expect(s.intelItems).toEqual([])
    expect(s.kolPortfolios).toEqual([])
    expect(s.kolSimulation).toBeNull()
    expect(s.shareCardPayload).toBeNull()
    expect(s.ocrSettings).toBeNull()
    expect(s.mcpSettings).toBeNull()
    expect(s.mcpStatus).toBeNull()
    expect(s.activeModal).toBeNull()

    // 2. Re-populate and trigger lock -> MUST purge all v0.5 slices & close share_card modal atomically
    await store.getState().loadIntelFeeds()
    await store.getState().loadIntelItems()
    await store.getState().loadKolPortfolios()
    await store.getState().simulateKolPortfolio({ kolPortfolioId: 'kol-1', budgetBaseMinor: 10_000_000 })
    await store.getState().loadShareCardPayload()
    await store.getState().loadOcrSettings()
    await store.getState().loadMcpStatus()
    store.getState().openModal('share_card')
    expect(store.getState().activeModal).toBe('share_card')

    store.getState().handleLockStateChanged({
      lockConfigState: 'active',
      isLockEnabled: true,
      isLocked: true,
      privacyBlur: false,
      sessionEpoch: 2,
      failedAttempts: 0,
      lockedUntilIso: null
    })

    s = store.getState()
    expect(s.intelFeeds).toEqual([])
    expect(s.intelItems).toEqual([])
    expect(s.kolPortfolios).toEqual([])
    expect(s.kolSimulation).toBeNull()
    expect(s.shareCardPayload).toBeNull()
    expect(s.ocrSettings).toBeNull()
    expect(s.mcpSettings).toBeNull()
    expect(s.mcpStatus).toBeNull()
    expect(s.activeModal).toBeNull()

    // 3. While locked, v0.5 actions MUST NOT invoke IPC or open share_card modal
    const feedsBefore = listFeedsMock.mock.calls.length
    const itemsBefore = listItemsMock.mock.calls.length
    const shareBefore = getShareCardMock.mock.calls.length
    const mcpBefore = getMcpMock.mock.calls.length

    expect(await store.getState().loadIntelFeeds()).toBeNull()
    expect(await store.getState().loadIntelItems()).toBeNull()
    expect(await store.getState().loadShareCardPayload()).toBeNull()
    expect(await store.getState().loadMcpStatus()).toBeNull()
    store.getState().openModal('share_card')

    expect(listFeedsMock.mock.calls.length).toBe(feedsBefore)
    expect(listItemsMock.mock.calls.length).toBe(itemsBefore)
    expect(getShareCardMock.mock.calls.length).toBe(shareBefore)
    expect(getMcpMock.mock.calls.length).toBe(mcpBefore)
    expect(store.getState().activeModal).toBeNull()
  })
})
