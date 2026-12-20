import { z } from 'zod'
import { containsEmergencyKitSecret } from '../engine/emergencyKit'
import { validateRepaymentConservation } from '../engine/money'
import {
  ACCOUNT_TYPES,
  ACCOUNT_TRACKING_MODES,
  AGENT_PRIVACY_MODES,
  AGENT_PROVIDER_IDS,
  AGENT_TARGET_MODES,
  ALERT_RULE_KINDS,
  ASSET_CLASSES,
  BACKUP_DRILL_SOURCE_KINDS,
  BENCHMARK_KINDS,
  BENCHMARK_REBALANCE_FREQS,
  BINDABLE_AGENT_PROVIDER_IDS,
  BROKER_LIVE_ORDER_SIDES,
  BROKER_LIVE_ORDER_TIFS,
  BROKER_LIVE_ORDER_TYPES,
  BROKER_LIVE_PROVIDER_IDS,
  BROKER_PRICE_HISTORY_INTERVALS,
  BROKER_READABLE_SCOPES_PRESETS,
  BROKER_SYNC_PROVIDER_IDS,
  BROKER_TRADE_SOURCES,
  SCHWAB_MOVER_INDICES,
  CALIBRATION_ENTRY_KINDS,
  CANDLESTICK_PATTERN_IDS,
  CAPITAL_FLOW_STATUSES,
  COLOR_CONVENTIONS,
  CSV_ROW_FX_STATUSES,
  CURRENCIES,
  CUSTOM_CLI_ARGS_PRESETS,
  CUTOFF_WINDOWS,
  DECLARATIVE_STRATEGY_IDS,
  DENSITY_MODES,
  DECISION_SIGNAL_ACTIONS,
  DECISION_SIGNAL_STATUSES,
  DISPLAY_CURRENCIES,
  DIVIDEND_TAX_PRESET_IDS,
  DUE_DAY_TYPES,
  DUE_MONTH_OFFSETS,
  FUND_WEIGHT_DENOMINATORS,
  IMPORT_FEE_HANDLINGS,
  IMPORT_PRESET_IDS,
  IMPORT_RULE_MATCH_FIELDS,
  IMPORT_RULE_MATCH_OPERATORS,
  IMPORT_SOURCE_ORIGINS,
  INCOME_ANNOUNCEMENT_KINDS,
  INSTRUMENT_TYPES,
  INTEL_REGIONS,
  INTEL_SOURCE_KINDS,
  KOL_HOLDING_CHANGE_KINDS,
  KOL_SOURCE_KINDS,
  LEDGER_EVENT_TYPES,
  MARKET_DATA_QUALITY_STATUSES,
  MARKETS,
  MCP_ACCESS_MODES,
  MCP_APPROVAL_STATUSES,
  NL_ACTION_DRAFT_KINDS,
  NON_INVESTMENT_ASSET_CLASSES,
  OBLIGATION_INSTANCE_STATUSES,
  OCR_ENGINE_MODES,
  PORTFOLIO_GROUP_SCOPES,
  PRICE_OBSERVATION_TYPES,
  PRICE_UNITS,
  PROFILE_IDS,
  PROXY_MODES,
  PROXY_PROTOCOLS,
  QUOTE_MODES,
  REBALANCE_FUNDING_SOURCES,
  REBALANCE_STRATEGIES,
  REBALANCE_TARGET_LEVELS,
  RECONCILIATION_DIFF_CATEGORIES,
  REDACTED_WEBHOOK_PROVIDERS,
  RECURRING_OBLIGATION_KINDS,
  REPAY_MODES,
  REPAYMENT_TARGET_KINDS,
  SCREENING_FUNNEL_TIERS,
  STRATEGY_LENS_IDS,
  STRESS_SCENARIO_IDS,
  SYNC_MIRROR_MODES,
  TAXONOMY_KINDS,
  THEME_MODES,
  THEME_PALETTES,
  TRACKING_MODES,
  UNLINKED_BACKFILL_EVENT_TYPES,
  US_MARKET_DATA_SOURCES,
  US_SECTOR_PRESETS,
  VIEW_SCOPES,
  CONTRIBUTION_LIMIT_CATEGORIES,
  COPILOT_MESSAGE_ROLES,
  DIVIDEND_TAX_SCOPE_KINDS,
  SIP_FREQUENCIES,
  WEALTH_GOAL_CATEGORIES
} from '../types/domain'

// ---------------------------------------------------------------------------
// Shared Primitives
// ---------------------------------------------------------------------------

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be formatted as YYYY-MM-DD')

export const cycleKeySchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Cycle key must be formatted as YYYY-MM')

export const hhmmSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be formatted as HH:mm')

export const idSchema = z.string().min(1).max(128)
export const safeIntSchema = z.number().int().refine(Number.isSafeInteger, 'Must be a safe integer')
export const nonNegIntSchema = safeIntSchema.min(0)
export const posIntSchema = safeIntSchema.min(1)

export const currencySchema = z.enum(CURRENCIES)
export const displayCurrencySchema = z.enum(DISPLAY_CURRENCIES)
export const marketSchema = z.enum(MARKETS)
export const assetClassSchema = z.enum(ASSET_CLASSES)
export const priceUnitSchema = z.enum(PRICE_UNITS)
export const quoteModeSchema = z.enum(QUOTE_MODES)
export const trackingModeSchema = z.enum(TRACKING_MODES)
export const viewScopeSchema = z.enum(VIEW_SCOPES)
export const profileIdSchema = z.enum(PROFILE_IDS)
export const priceObservationTypeSchema = z.enum(PRICE_OBSERVATION_TYPES)
export const importPresetIdSchema = z.enum(IMPORT_PRESET_IDS)
export const importSourceOriginSchema = z.enum(IMPORT_SOURCE_ORIGINS)
export const importRuleMatchFieldSchema = z.enum(IMPORT_RULE_MATCH_FIELDS)
export const importRuleMatchOperatorSchema = z.enum(IMPORT_RULE_MATCH_OPERATORS)
export const importFeeHandlingSchema = z.enum(IMPORT_FEE_HANDLINGS)
export const csvRowFxStatusSchema = z.enum(CSV_ROW_FX_STATUSES)
export const benchmarkKindSchema = z.enum(BENCHMARK_KINDS)
export const benchmarkRebalanceFreqSchema = z.enum(BENCHMARK_REBALANCE_FREQS)
export const dividendTaxPresetSchema = z.enum(DIVIDEND_TAX_PRESET_IDS)
export const incomeAnnouncementKindSchema = z.enum(INCOME_ANNOUNCEMENT_KINDS)
export const taxonomyKindSchema = z.enum(TAXONOMY_KINDS)
export const fundWeightDenominatorSchema = z.enum(FUND_WEIGHT_DENOMINATORS)
export const intelSourceKindSchema = z.enum(INTEL_SOURCE_KINDS)
export const intelRegionSchema = z.enum(INTEL_REGIONS)
export const kolSourceKindSchema = z.enum(KOL_SOURCE_KINDS)
export const kolHoldingChangeKindSchema = z.enum(KOL_HOLDING_CHANGE_KINDS)
export const ocrEngineModeSchema = z.enum(OCR_ENGINE_MODES)
export const mcpAccessModeSchema = z.enum(MCP_ACCESS_MODES)
export const mcpApprovalStatusSchema = z.enum(MCP_APPROVAL_STATUSES)
export const declarativeStrategyIdSchema = z.enum(DECLARATIVE_STRATEGY_IDS)
export const candlestickPatternIdSchema = z.enum(CANDLESTICK_PATTERN_IDS)
export const screeningFunnelTierSchema = z.enum(SCREENING_FUNNEL_TIERS)
export const usSectorPresetIdSchema = z.enum(US_SECTOR_PRESETS)

export const ipcClientContextSchema = z
  .object({
    expectedProfile: profileIdSchema.optional(),
    expectedGeneration: z.number().int().min(0).optional()
  })
  .optional()

// ---------------------------------------------------------------------------
// Settings & Proxy
// ---------------------------------------------------------------------------

export const proxyConfigSchema = z
  .object({
    mode: z.enum(PROXY_MODES),
    protocol: z.enum(PROXY_PROTOCOLS),
    host: z.string().max(255),
    port: z.number().int().min(0).max(65535)
  })
  .superRefine((val, ctx) => {
    if (val.mode === 'custom') {
      if (val.host.trim().length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['host'],
          message: 'Custom proxy requires a non-empty host'
        })
      }
      if (val.port < 1 || val.port > 65535) {
        ctx.addIssue({
          code: 'custom',
          path: ['port'],
          message: 'Custom proxy port must be between 1 and 65535'
        })
      }
    }
  })

export const updateSettingsSchema = z.object({
  displayCurrency: displayCurrencySchema.optional(),
  colorConvention: z.enum(COLOR_CONVENTIONS).optional(),
  theme: z.enum(THEME_MODES).optional(),
  quoteRefreshIntervalMinutes: z.number().int().min(1).max(1440).optional(),
  proxy: proxyConfigSchema.optional(),
  privacyBlurDefault: z.boolean().optional(),
  privacyBlurOnUnfocus: z.boolean().optional(),
  autoLockIdleMinutes: z.number().int().min(0).max(1440).optional(),
  lockOnSystemSleep: z.boolean().optional(),
  obligationReserveWindowDays: z.number().int().min(1).max(180).optional(),
  minimizeToTray: z.boolean().optional(),
  sidebarCollapsed: z.boolean().optional(),
  densityMode: z.enum(DENSITY_MODES).optional(),
  themePalette: z.enum(THEME_PALETTES).optional(),
  qdiiEstimateEnabled: z.boolean().optional(),
  allowOnlineSymbolSearch: z.boolean().optional(),
  quoteRefreshIntervalSec: z.union([z.literal(15), z.literal(30), z.literal(60), z.literal(300)]).optional(),
  overviewModules: z.array(z.string().min(1).max(64)).max(24).optional(),
  valuationTimezone: z.string().min(1).max(64).optional(),
  realtimeTranslationEnabled: z.boolean().optional(),
  usMarketDataSource: z.enum(US_MARKET_DATA_SOURCES).optional(),
  brokerReadOnlyLock: z.boolean().optional(),
  creditCardFeatureEnabled: z.boolean().optional(),
  creditCardRemindersEnabled: z.boolean().optional()
})

export const localePreferenceSchema = z.enum(['system', 'en', 'zh-CN'])
export const switchProfileSchema = profileIdSchema

// ---------------------------------------------------------------------------
// Security & Device Lock
// ---------------------------------------------------------------------------

export const pinInputSchema = z.object({
  pin: z.string().min(4, 'PIN must be at least 4 characters').max(64)
})

export const changePinSchema = z.object({
  currentPin: z.string().min(1).max(64),
  newPin: z.string().min(4, 'New PIN must be at least 4 characters').max(64)
})

export const disablePinSchema = z.object({
  currentPin: z.string().min(1).max(64)
})

export const setPrivacyBlurSchema = z.object({
  enabled: z.boolean()
})

export const resetCorruptedLockSchema = z.object({
  confirmPhrase: z.string().min(1).max(64)
})

// ---------------------------------------------------------------------------
// Portfolio, Groups, Accounts, Assets
// ---------------------------------------------------------------------------

export const getOverviewSchema = z.object({
  scope: viewScopeSchema,
  groupScopeKey: z.string().min(1).max(128).optional(),
  displayCurrency: displayCurrencySchema.optional(),
  asOfDate: isoDateSchema.optional()
})

export const upsertGroupSchema = z.object({
  id: idSchema.optional(),
  name: z.string().trim().min(1).max(64),
  scope: z.enum(PORTFOLIO_GROUP_SCOPES),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code'),
  sortOrder: z.number().int().min(0).max(10000).optional()
})

export const deleteByIdSchema = z.object({ id: idSchema })

export const upsertAccountSchema = z.object({
  id: idSchema.optional(),
  name: z.string().trim().min(1).max(80),
  institution: z.string().trim().min(1).max(80),
  accountType: z.enum(ACCOUNT_TYPES),
  defaultCurrency: currencySchema,
  defaultTrackingMode: z.enum(ACCOUNT_TRACKING_MODES).optional().default('transactions_full'),
  isLiquidCash: z.boolean(),
  includeInInvestment: z.boolean(),
  groupId: idSchema,
  notes: z.string().max(500).nullable().optional()
})

export const archiveEntitySchema = z.object({
  id: idSchema,
  archived: z.boolean()
})

export const upsertAssetSchema = z
  .object({
    id: idSchema.optional(),
    symbol: z.string().trim().min(1).max(40),
    market: marketSchema,
    assetClass: assetClassSchema,
    name: z.string().trim().min(1).max(100),
    currency: currencySchema,
    priceUnit: priceUnitSchema,
    quoteMode: quoteModeSchema,
    trackingMode: trackingModeSchema,
    lotSizeScaled: posIntSchema.optional(),
    allowFractional: z.boolean().optional(),
    minTradeMinor: nonNegIntSchema.optional(),
    defaultFeeBps: z.number().int().min(0).max(10_000).optional(),
    includeInInvestment: z.boolean(),
    accountId: idSchema,
    groupId: idSchema.nullable().optional(),
    metadataJson: z.string().max(4096).nullable().optional()
  })
  .superRefine((val, ctx) => {
    // Spec §3.3 DB CHECK enforcement: real_estate & liability MUST NOT enter investment scope
    if (
      (NON_INVESTMENT_ASSET_CLASSES as readonly string[]).includes(val.assetClass) &&
      val.includeInInvestment
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['includeInInvestment'],
        message: `Assets of class "${val.assetClass}" cannot be included in the investment portfolio`
      })
    }
    // Spec §5.1 gold unit separation guard
    if (val.market === 'GOLD_CN' && (val.currency !== 'CNY' || val.priceUnit !== 'gram')) {
      ctx.addIssue({
        code: 'custom',
        path: ['priceUnit'],
        message: 'GOLD_CN assets must use CNY and priceUnit "gram"'
      })
    }
    if (val.market === 'GOLD_INTL' && (val.currency !== 'USD' || val.priceUnit !== 'oz')) {
      ctx.addIssue({
        code: 'custom',
        path: ['priceUnit'],
        message: 'GOLD_INTL assets must use USD and priceUnit "oz"'
      })
    }
  })

export const listPositionsSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional()
  })
  .optional()

export const listCashBalancesSchema = z
  .object({
    asOfDate: isoDateSchema.optional()
  })
  .optional()

export const createSnapshotSchema = z
  .object({
    snapshotDate: isoDateSchema.optional()
  })
  .optional()

export const getTwrSeriesSchema = z.object({
  scope: viewScopeSchema,
  groupScopeKey: z.string().min(1).max(128).optional()
})

// ---------------------------------------------------------------------------
// Unified Economic Event Ledger
// ---------------------------------------------------------------------------

export const listEventsFilterSchema = z
  .object({
    accountId: idSchema.optional(),
    assetId: idSchema.optional(),
    eventTypes: z.array(z.enum(LEDGER_EVENT_TYPES)).optional(),
    fromDate: isoDateSchema.optional(),
    toDate: isoDateSchema.optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().min(0).optional()
  })
  .optional()

export const inlineJournalSchema = z.object({
  thesis: z.string().trim().min(1).max(2000),
  strategyTag: z.string().max(64).nullable().optional(),
  emotionTag: z.string().max(64).nullable().optional(),
  targetPriceScaled: posIntSchema.nullable().optional(),
  stopLossPriceScaled: posIntSchema.nullable().optional()
})

export const recordTradeSchema = z
  .object({
    eventType: z.enum([
      'BUY',
      'SELL',
      'DIVIDEND',
      'INTEREST',
      'DRIP',
      'FEE',
      'SPLIT',
      'TRANSFER_INTERNAL',
      'TRANSFER_EXTERNAL',
      'OPENING_POSITION',
      'LEGACY_MATCHED',
      'DEPOSIT',
      'WITHDRAW',
      'FUND_SUBSCRIBE_PENDING',
      'CALIBRATE_SHARES'
    ]),
    eventDate: isoDateSchema,
    accountId: idSchema,
    assetId: idSchema.nullable().optional(),
    targetAccountId: idSchema.nullable().optional(),
    targetAssetId: idSchema.nullable().optional(),
    cashAccountId: idSchema.nullable().optional(),
    linkCashAccount: z.boolean(),
    quantityScaled: nonNegIntSchema.optional(),
    unitPriceScaled: nonNegIntSchema.optional(),
    grossAmountMinor: nonNegIntSchema,
    feeMinor: nonNegIntSchema.optional().default(0),
    taxMinor: nonNegIntSchema.optional().default(0),
    currency: currencySchema,
    txFxRateMicros: posIntSchema.optional(),
    costBasisOverrideMinor: nonNegIntSchema.nullable().optional(),
    splitRatioNumerator: posIntSchema.optional(),
    splitRatioDenominator: posIntSchema.optional(),
    relatedEventId: idSchema.nullable().optional(),
    isSpecialDistribution: z.boolean().optional(),
    taxUnknown: z.boolean().optional(),
    pendingConfirmation: z.boolean().optional(),
    cutoffWindow: z.enum(CUTOFF_WINDOWS).nullable().optional(),
    calibrateOpeningSnapshot: z.boolean().optional(),
    allowShortMargin: z.boolean().optional(),
    note: z.string().max(1000).nullable().optional(),
    journal: inlineJournalSchema.nullable().optional()
  })
  .superRefine((val, ctx) => {
    const positionEvents = new Set([
      'BUY',
      'SELL',
      'DRIP',
      'SPLIT',
      'TRANSFER_EXTERNAL',
      'OPENING_POSITION',
      'LEGACY_MATCHED',
      'FUND_SUBSCRIBE_PENDING',
      'CALIBRATE_SHARES'
    ])
    if (positionEvents.has(val.eventType) && !val.assetId) {
      ctx.addIssue({
        code: 'custom',
        path: ['assetId'],
        message: `${val.eventType} requires an assetId`
      })
    }

    if (val.eventType === 'CALIBRATE_SHARES') {
      if (val.linkCashAccount) {
        ctx.addIssue({
          code: 'custom',
          path: ['linkCashAccount'],
          message: 'CALIBRATE_SHARES cannot deduct from cash (set linkCashAccount = false)'
        })
      }
      if (val.quantityScaled === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['quantityScaled'],
          message: 'CALIBRATE_SHARES requires explicit target quantityScaled'
        })
      }
    }

    // Spec §4.1: Unlinked position acquisition MUST explicitly classify semantics
    if (val.eventType === 'BUY' && !val.pendingConfirmation && !val.linkCashAccount) {
      ctx.addIssue({
        code: 'custom',
        path: ['eventType'],
        message:
          'Unlinked holding backfill must use explicit eventType: OPENING_POSITION, LEGACY_MATCHED, or TRANSFER_EXTERNAL'
      })
    }

    if (
      (UNLINKED_BACKFILL_EVENT_TYPES as readonly string[]).includes(val.eventType) &&
      val.linkCashAccount
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['linkCashAccount'],
        message: `${val.eventType} cannot deduct from current cash (set linkCashAccount = false)`
      })
    }

    if (
      (UNLINKED_BACKFILL_EVENT_TYPES as readonly string[]).includes(val.eventType) &&
      val.costBasisOverrideMinor == null &&
      val.grossAmountMinor === 0 &&
      (val.unitPriceScaled ?? 0) === 0
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['costBasisOverrideMinor'],
        message: `${val.eventType} requires a cost basis (costBasisOverrideMinor, grossAmountMinor, or unitPriceScaled)`
      })
    }

    if (val.eventType === 'TRANSFER_INTERNAL' && !val.targetAccountId) {
      ctx.addIssue({
        code: 'custom',
        path: ['targetAccountId'],
        message: 'TRANSFER_INTERNAL requires targetAccountId'
      })
    }

    if (val.eventType === 'SPLIT' && (!val.splitRatioNumerator || !val.splitRatioDenominator)) {
      ctx.addIssue({
        code: 'custom',
        path: ['splitRatioNumerator'],
        message: 'SPLIT requires splitRatioNumerator and splitRatioDenominator'
      })
    }

    if (
      ((val.eventType === 'BUY' && !val.pendingConfirmation) ||
        val.eventType === 'SELL' ||
        val.eventType === 'DRIP') &&
      (val.quantityScaled === undefined || val.quantityScaled < 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['quantityScaled'],
        message: `${val.eventType} requires a non-negative quantityScaled`
      })
    }
  })

export const recordCalibrationSchema = z.object({
  assetId: idSchema,
  entryKind: z.enum(CALIBRATION_ENTRY_KINDS),
  observedDate: isoDateSchema,
  observedBalanceMinor: safeIntSchema,
  principalCostMinor: nonNegIntSchema,
  flowAmountMinor: nonNegIntSchema.optional(),
  linkedCashAccountId: idSchema.nullable().optional(),
  txFxRateMicros: posIntSchema.optional(),
  note: z.string().max(1000).nullable().optional()
})

export const recordCashCheckpointSchema = z
  .object({
    accountId: idSchema,
    currency: currencySchema,
    observedDate: isoDateSchema,
    observedTotalBalanceMinor: safeIntSchema,
    frozenBalanceMinor: nonNegIntSchema,
    note: z.string().max(1000).nullable().optional()
  })
  .superRefine((val, ctx) => {
    if (val.observedTotalBalanceMinor >= 0 && val.frozenBalanceMinor > val.observedTotalBalanceMinor) {
      ctx.addIssue({
        code: 'custom',
        path: ['frozenBalanceMinor'],
        message: 'frozenBalanceMinor cannot exceed observedTotalBalanceMinor'
      })
    }
  })

export const confirmPendingFundSchema = z
  .object({
    pendingEventId: idSchema,
    confirmDate: isoDateSchema,
    officialNavScaled: nonNegIntSchema,
    confirmedUnitsScaled: nonNegIntSchema,
    feeMinor: nonNegIntSchema.optional().default(0),
    status: z.enum(['confirmed', 'cancelled']),
    note: z.string().max(1000).nullable().optional()
  })
  .superRefine((val, ctx) => {
    if (val.status === 'confirmed' && (val.officialNavScaled <= 0 || val.confirmedUnitsScaled <= 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmedUnitsScaled'],
        message: 'Confirmed fund subscription requires positive officialNavScaled and confirmedUnitsScaled'
      })
    }
  })

export const reverseEventSchema = z.object({
  eventId: idSchema,
  note: z.string().max(500).nullable().optional()
})

// ---------------------------------------------------------------------------
// 3-Layer Credit Cards & Recurring Obligations (Spec V2.2: dca | fixed_maturity | other_mandatory)
// ---------------------------------------------------------------------------

export const upsertCardSchema = z.object({
  id: idSchema.optional(),
  accountId: idSchema,
  cardName: z.string().trim().min(1).max(80),
  issuer: z.string().trim().min(1).max(80),
  last4: z.string().regex(/^\d{4}$/, 'Card last4 must be exactly 4 digits'),
  creditLimitMinor: posIntSchema,
  currency: currencySchema,
  calendarTz: z.string().min(1).max(64).optional().default('Asia/Shanghai'),
  statementDay: z.number().int().min(1).max(31),
  dueDayType: z.enum(DUE_DAY_TYPES),
  dueDayValue: z.number().int().min(1).max(60),
  dueMonthOffset: z.enum(DUE_MONTH_OFFSETS),
  defaultCashAccountId: idSchema,
  repayMode: z.enum(REPAY_MODES),
  remindDays: z.array(z.number().int().min(0).max(30)).max(10),
  remindTimeHhmm: hhmmSchema,
  active: z.boolean().optional().default(true),
  notes: z.string().trim().max(500).nullable().optional()
})

export const upsertCreditCardSchema = upsertCardSchema

export const listStatementsWithRemainingSchema = z
  .object({
    cardId: idSchema.optional(),
    asOfDate: isoDateSchema.optional()
  })
  .optional()

export const upsertStatementSchema = z.object({
  id: idSchema.optional(),
  cardId: idSchema,
  cycleKey: cycleKeySchema,
  statementDate: isoDateSchema,
  dueDate: isoDateSchema,
  currency: currencySchema,
  linkedCashAccountIdSnapshot: idSchema,
  priorBalanceCarriedMinor: nonNegIntSchema,
  newChargesMinor: nonNegIntSchema,
  adjustmentsMinor: safeIntSchema.optional().default(0),
  unbilledAmountMinor: nonNegIntSchema.optional().default(0)
})

export const upsertRecurringObligationSchema = z.object({
  id: idSchema.optional(),
  name: z.string().trim().min(1).max(80),
  kind: z.enum(RECURRING_OBLIGATION_KINDS), // Strictly dca | fixed_maturity | other_mandatory
  targetAssetId: idSchema.nullable().optional(),
  linkedCashAccountId: idSchema,
  amountMinor: posIntSchema,
  currency: currencySchema,
  dayOfMonth: z.number().int().min(1).max(31),
  repayMode: z.enum(REPAY_MODES),
  remindDays: z.array(z.number().int().min(0).max(30)).max(10),
  remindTimeHhmm: hhmmSchema,
  active: z.boolean().optional().default(true)
})

export const updateObligationInstanceSchema = z.object({
  instanceId: idSchema,
  dueDate: isoDateSchema.optional(),
  expectedAmountMinor: posIntSchema.optional(),
  linkedCashAccountIdSnapshot: idSchema.optional(),
  status: z.enum(OBLIGATION_INSTANCE_STATUSES).optional()
})

export const recordRepaymentSchema = z
  .object({
    targetKind: z.enum(REPAYMENT_TARGET_KINDS),
    cardId: idSchema.nullable().optional(),
    statementId: idSchema.nullable().optional(),
    obligationInstanceId: idSchema.nullable().optional(),
    cashAccountId: idSchema,
    billCurrency: currencySchema,
    billOffsetMinor: posIntSchema,
    cashCurrency: currencySchema,
    cashDeductedMinor: posIntSchema,
    fxRateMicros: posIntSchema,
    paidDate: isoDateSchema,
    idempotencyKey: z.string().trim().min(1).max(160),
    manualAllocations: z
      .array(
        z.object({
          statementId: idSchema,
          allocatedMinor: posIntSchema
        })
      )
      .nullable()
      .optional(),
    note: z.string().max(500).nullable().optional()
  })
  .superRefine((val, ctx) => {
    if (val.targetKind === 'card_statement' && !val.statementId && !val.cardId) {
      ctx.addIssue({
        code: 'custom',
        path: ['statementId'],
        message: 'Card repayment requires statementId or cardId'
      })
    }
    if (val.targetKind === 'obligation_instance' && !val.obligationInstanceId) {
      ctx.addIssue({
        code: 'custom',
        path: ['obligationInstanceId'],
        message: 'Obligation repayment requires obligationInstanceId'
      })
    }
    if (val.manualAllocations && val.manualAllocations.length > 0) {
      const sum = val.manualAllocations.reduce((acc, item) => acc + item.allocatedMinor, 0)
      if (sum !== val.billOffsetMinor) {
        ctx.addIssue({
          code: 'custom',
          path: ['manualAllocations'],
          message: `Manual allocations sum (${sum}) must equal billOffsetMinor (${val.billOffsetMinor})`
        })
      }
    }
    const conservation = validateRepaymentConservation({
      billCurrency: val.billCurrency,
      billOffsetMinor: val.billOffsetMinor,
      cashCurrency: val.cashCurrency,
      cashDeductedMinor: val.cashDeductedMinor,
      fxRateMicros: val.fxRateMicros
    })
    if (!conservation.ok) {
      ctx.addIssue({
        code: 'custom',
        path: [conservation.field],
        message: conservation.reason
      })
    }
  })

export const reverseRepaymentSchema = z.object({
  paymentId: idSchema,
  note: z.string().max(500).nullable().optional()
})

export const getCashMetricsSchema = z
  .object({
    asOfDate: isoDateSchema.optional(),
    windowDays: z.number().int().min(1).max(180).optional()
  })
  .optional()

// ---------------------------------------------------------------------------
// Rebalance
// ---------------------------------------------------------------------------

export const getRebalanceTargetSchema = z.object({
  groupScopeKey: z.string().min(1).max(128),
  targetLevel: z.enum(REBALANCE_TARGET_LEVELS)
})

const weightsBpsRecordSchema = z
  .record(z.string().min(1), z.number().int().min(0).max(10_000))
  .superRefine((weights, ctx) => {
    const sum = Object.values(weights).reduce((acc, w) => acc + w, 0)
    if (sum !== 10_000) {
      ctx.addIssue({
        code: 'custom',
        message: `Target weights must sum to 10,000 bps (100.00%), got ${sum}`
      })
    }
  })

export const saveRebalanceTargetSchema = z.object({
  groupScopeKey: z.string().min(1).max(128),
  targetLevel: z.enum(REBALANCE_TARGET_LEVELS),
  templateName: z.string().max(80).nullable().optional(),
  targetWeightsBps: weightsBpsRecordSchema,
  driftThresholdBps: z.number().int().min(0).max(5000),
  minTradeMinor: nonNegIntSchema
})

export const simulateRebalanceSchema = z.object({
  groupScopeKey: z.string().min(1).max(128),
  mode: z.enum(REBALANCE_TARGET_LEVELS),
  fundingSource: z.enum(REBALANCE_FUNDING_SOURCES),
  strategy: z.enum(REBALANCE_STRATEGIES),
  deployableCashBaseMinor: nonNegIntSchema.optional(),
  targetWeightsBps: weightsBpsRecordSchema.optional(),
  driftThresholdBps: z.number().int().min(0).max(5000).optional(),
  minTradeMinor: nonNegIntSchema.optional()
})

// ---------------------------------------------------------------------------
// Quotes, FX, Journals, Alerts
// ---------------------------------------------------------------------------

export const setManualQuoteOverrideSchema = z.object({
  assetId: idSchema,
  priceScaled: posIntSchema
})

export const clearManualQuoteOverrideSchema = z.object({
  assetId: idSchema
})

export const setManualFxOverrideSchema = z.object({
  pair: z.string().regex(/^[A-Z]{3}\/[A-Z]{3}$/, 'FX pair must match AAA/BBB'),
  rateMicros: posIntSchema.nullable()
})

export const upsertJournalSchema = z.object({
  eventId: idSchema,
  thesis: z.string().trim().min(1).max(4000),
  strategyTag: z.string().max(64).nullable().optional(),
  emotionTag: z.string().max(64).nullable().optional(),
  targetPriceScaled: posIntSchema.nullable().optional(),
  stopLossPriceScaled: posIntSchema.nullable().optional(),
  reviewNotes: z.string().max(4000).nullable().optional()
})

export const upsertAlertRuleSchema = z.object({
  id: idSchema.optional(),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(ALERT_RULE_KINDS),
  assetId: idSchema.nullable().optional(),
  accountId: idSchema.nullable().optional(),
  groupScopeKey: z.string().max(128).nullable().optional(),
  thresholdValue: safeIntSchema,
  thresholdCurrency: currencySchema.nullable().optional(),
  cooldownMinutes: z.number().int().min(1).max(10080),
  enabled: z.boolean()
})

export const acknowledgeAlertEventSchema = z.object({
  id: idSchema,
  status: z.enum(['acknowledged', 'dismissed'])
})

// ---------------------------------------------------------------------------
// Backups, Encryption Header, Reports & CSV
// ---------------------------------------------------------------------------

export const encryptedBackupHeaderSchema = z.object({
  magic: z.literal('GSBACKUP'),
  version: z.literal(1),
  kdf: z.literal('scrypt'),
  // Bounded scrypt cost params to prevent KDF DoS (Spec §5.2)
  scryptN: z.number().int().min(16384).max(65536),
  scryptR: z.number().int().min(8).max(16),
  scryptP: z.number().int().min(1).max(4),
  keyLen: z.literal(32),
  saltBase64: z.string().min(16).max(64),
  ivBase64: z.string().min(12).max(32),
  createdAt: z.string().min(1).max(64),
  appId: z.literal('io.github.suirinx.gildstep'),
  schemaVersion: z.number().int().min(1).max(1000),
  profile: profileIdSchema.default('real'),
  // Portable GSBACKUP v1 interop fields (present on HKDF-SHA256 portable archives; omitted on legacy Desktop manual archives)
  cipher: z.literal('aes-256-gcm').optional(),
  compression: z.enum(['none', 'gzip']).optional(),
  syncProtocolVersion: z.number().int().min(1).max(100).optional(),
  rulesVersion: z.number().int().min(1).max(100).optional()
})

export const exportEncryptedBackupSchema = z.object({
  passphrase: z.string().min(6, 'Passphrase must be at least 6 characters').max(256)
})

export const restoreFromBackupSchema = z.object({
  filePath: z.string().min(1).max(1024).optional(),
  passphrase: z.string().max(256).optional()
})

export const exportMonthlyReportSchema = z.object({
  scope: viewScopeSchema,
  groupScopeKey: z.string().min(1).max(128).optional(),
  periodLabel: z.string().trim().min(1).max(40),
  privacyBlur: z.boolean()
})

export const csvColumnMappingSchema = z.object({
  eventDateCol: z.number().int().min(0).max(200),
  eventTypeCol: z.number().int().min(0).max(200),
  symbolCol: z.number().int().min(0).max(200),
  quantityCol: z.number().int().min(0).max(200),
  unitPriceCol: z.number().int().min(0).max(200),
  grossAmountCol: z.number().int().min(0).max(200).nullable().optional(),
  feeCol: z.number().int().min(0).max(200).nullable().optional(),
  taxCol: z.number().int().min(0).max(200).nullable().optional(),
  currencyCol: z.number().int().min(0).max(200).nullable().optional(),
  externalTxIdCol: z.number().int().min(0).max(200).nullable().optional(),
  noteCol: z.number().int().min(0).max(200).nullable().optional(),
  txFxRateCol: z.number().int().min(0).max(200).nullable().optional(),
  counterpartyCol: z.number().int().min(0).max(200).nullable().optional(),
  institutionCode: z.string().trim().min(1).max(64),
  externalAccountRef: z.string().trim().min(1).max(64),
  targetAccountId: idSchema,
  defaultCurrency: currencySchema
})

export const pickAndPreviewCsvSchema = z
  .object({
    fileHandle: z.string().min(1).max(256).optional(),
    mapping: csvColumnMappingSchema.partial().optional(),
    targetAccountId: idSchema.optional(),
    defaultCurrency: currencySchema.optional(),
    institutionCode: z.string().trim().min(1).max(64).optional(),
    externalAccountRef: z.string().trim().min(1).max(64).optional(),
    presetId: importPresetIdSchema.optional(),
    applyRules: z.boolean().optional()
  })
  .strict()
  .optional()

export const csvRepaymentResolutionSchema = z.enum([
  'auto_exact',
  'link_existing',
  'new_unmatched',
  'skip'
])

export const csvRowOverrideSchema = z.object({
  rowIndex: z.number().int().min(0),
  txFxRateMicros: posIntSchema.nullable().optional(),
  eventType: z.enum(LEDGER_EVENT_TYPES).nullable().optional(),
  accountId: idSchema.nullable().optional(),
  skip: z.boolean().optional(),
  repaymentResolution: csvRepaymentResolutionSchema.nullable().optional(),
  linkedPaymentId: idSchema.nullable().optional()
})

export const previewPasteCsvSchema = z
  .object({
    rawText: z.string().min(1, 'Paste text cannot be empty').max(5_000_000),
    presetId: importPresetIdSchema.optional(),
    mapping: csvColumnMappingSchema.partial().optional(),
    targetAccountId: idSchema.optional(),
    defaultCurrency: currencySchema.optional(),
    institutionCode: z.string().trim().min(1).max(64).optional(),
    externalAccountRef: z.string().trim().min(1).max(64).optional(),
    applyRules: z.boolean().optional(),
    rowOverrides: z.array(csvRowOverrideSchema).max(50_000).optional()
  })
  .strict()

export const revalidateCsvPreviewSchema = z
  .object({
    previewToken: z.string().min(1).max(256),
    fileHandle: z.string().min(1).max(256).optional(),
    presetId: importPresetIdSchema.optional(),
    mapping: csvColumnMappingSchema.partial().optional(),
    targetAccountId: idSchema.optional(),
    defaultCurrency: currencySchema.optional(),
    institutionCode: z.string().trim().min(1).max(64).optional(),
    externalAccountRef: z.string().trim().min(1).max(64).optional(),
    applyRules: z.boolean().optional(),
    rowOverrides: z.array(csvRowOverrideSchema).max(50_000).optional()
  })
  .strict()

export const csvImportPreviewRowSchema = z.object({
  rowIndex: z.number().int().min(0),
  eventDate: isoDateSchema,
  eventType: z.enum(LEDGER_EVENT_TYPES),
  symbol: z.string().max(40),
  accountId: idSchema,
  quantityScaled: nonNegIntSchema,
  unitPriceScaled: nonNegIntSchema,
  grossAmountMinor: nonNegIntSchema,
  feeMinor: nonNegIntSchema,
  taxMinor: nonNegIntSchema,
  currency: currencySchema,
  institutionCode: z.string().max(64).nullable(),
  externalAccountRef: z.string().max(64).nullable(),
  externalTxId: z.string().max(128).nullable(),
  externalKey: z.string().max(300).nullable(),
  contentFingerprint: z.string().min(1).max(128),
  note: z.string().max(1000).nullable(),
  errorCode: z.string().max(64).optional(),
  errorField: z.string().max(64).optional(),
  repaymentResolution: csvRepaymentResolutionSchema.optional(),
  linkedPaymentId: idSchema.nullable().optional(),
  sourceOrigin: importSourceOriginSchema.optional(),
  presetId: importPresetIdSchema.optional(),
  txFxRateMicros: posIntSchema.nullable().optional(),
  fxStatus: csvRowFxStatusSchema.optional(),
  fxDateUsed: isoDateSchema.nullable().optional(),
  fxSourceUsed: z.string().max(128).nullable().optional(),
  matchedRuleId: idSchema.nullable().optional(),
  matchedRuleVersion: posIntSchema.nullable().optional(),
  matchedRuleName: z.string().max(100).nullable().optional(),
  feeSourceMode: importFeeHandlingSchema.optional(),
  unsupportedReason: z.string().max(500).nullable().optional(),
  counterparty: z.string().max(200).nullable().optional(),
  rawEventType: z.string().max(120).nullable().optional(),
  market: marketSchema.optional(),
  assetClass: assetClassSchema.optional(),
  assetName: z.string().max(120).nullable().optional(),
  accountName: z.string().max(80).nullable().optional(),
  accountType: z.enum(ACCOUNT_TYPES).optional()
})

export const csvCommitImportSchema = z.object({
  previewToken: z.string().min(1).max(256).optional(),
  rows: z.array(csvImportPreviewRowSchema).max(50_000),
  includeSuspectedRowIndices: z.array(z.number().int().min(0)).optional(),
  linkCashAccount: z.boolean(),
  repaymentResolutions: z
    .record(
      z.string(),
      z.object({
        resolution: csvRepaymentResolutionSchema,
        linkedPaymentId: idSchema.nullable().optional()
      })
    )
    .optional(),
  rowOverrides: z.array(csvRowOverrideSchema).max(50_000).optional(),
  autoCreateMissingEntities: z.boolean().optional()
})

// ---------------------------------------------------------------------------
// Schema v3: Import Rules
// ---------------------------------------------------------------------------

export const listImportRulesSchema = z
  .object({
    enabledOnly: z.boolean().optional()
  })
  .optional()

export const createImportRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean().optional().default(true),
    priority: z.number().int().min(0).max(100_000).optional().default(100),
    institutionFilter: z.string().trim().max(64).nullable().optional(),
    matchField: importRuleMatchFieldSchema,
    matchOperator: importRuleMatchOperatorSchema,
    pattern: z.string().trim().min(1).max(200),
    actionEventType: z.enum(LEDGER_EVENT_TYPES).nullable().optional(),
    actionAccountId: idSchema.nullable().optional(),
    actionFeeHandling: importFeeHandlingSchema.optional().default('source_included'),
    actionFeeBps: z.number().int().min(0).max(10_000).nullable().optional(),
    actionNoteAppend: z.string().max(300).nullable().optional()
  })
  .superRefine((val, ctx) => {
    if (val.actionFeeHandling === 'rule_added_bps' && (val.actionFeeBps == null || val.actionFeeBps <= 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['actionFeeBps'],
        message: 'actionFeeBps must be a positive integer when actionFeeHandling is "rule_added_bps"'
      })
    }
  })

export const updateImportRuleSchema = z
  .object({
    id: idSchema,
    name: z.string().trim().min(1).max(80).optional(),
    enabled: z.boolean().optional(),
    priority: z.number().int().min(0).max(100_000).optional(),
    institutionFilter: z.string().trim().max(64).nullable().optional(),
    matchField: importRuleMatchFieldSchema.optional(),
    matchOperator: importRuleMatchOperatorSchema.optional(),
    pattern: z.string().trim().min(1).max(200).optional(),
    actionEventType: z.enum(LEDGER_EVENT_TYPES).nullable().optional(),
    actionAccountId: idSchema.nullable().optional(),
    actionFeeHandling: importFeeHandlingSchema.optional(),
    actionFeeBps: z.number().int().min(0).max(10_000).nullable().optional(),
    actionNoteAppend: z.string().max(300).nullable().optional()
  })
  .superRefine((val, ctx) => {
    if (
      val.actionFeeHandling === 'rule_added_bps' &&
      val.actionFeeBps !== undefined &&
      (val.actionFeeBps === null || val.actionFeeBps <= 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['actionFeeBps'],
        message: 'actionFeeBps must be a positive integer when actionFeeHandling is "rule_added_bps"'
      })
    }
  })

export const deleteImportRuleSchema = deleteByIdSchema

// ---------------------------------------------------------------------------
// Schema v3: Quick Monthly Check-in (月底 3 分钟快速盘点)
// ---------------------------------------------------------------------------

export const getQuickCheckinDraftSchema = z
  .object({
    asOfDate: isoDateSchema.optional()
  })
  .optional()

export const quickCheckinCashUpdateSchema = z
  .object({
    accountId: idSchema,
    currency: currencySchema,
    unchanged: z.boolean(),
    observedTotalMinor: safeIntSchema,
    frozenBalanceMinor: nonNegIntSchema,
    expectedPriorTotalMinor: safeIntSchema,
    expectedPriorFrozenMinor: nonNegIntSchema,
    note: z.string().max(500).optional()
  })
  .superRefine((val, ctx) => {
    if (!val.unchanged && val.observedTotalMinor >= 0 && val.frozenBalanceMinor > val.observedTotalMinor) {
      ctx.addIssue({
        code: 'custom',
        path: ['frozenBalanceMinor'],
        message: 'frozenBalanceMinor cannot exceed observedTotalMinor'
      })
    }
  })

export const quickCheckinCalibrationUpdateSchema = z.object({
  assetId: idSchema,
  unchanged: z.boolean(),
  observedBalanceMinor: safeIntSchema,
  principalDeltaMinor: safeIntSchema.optional(),
  maturedInterestMinor: nonNegIntSchema.optional(),
  linkedCashAccountId: idSchema.nullable().optional(),
  expectedPriorBalanceMinor: safeIntSchema,
  note: z.string().max(500).optional()
})

export const quickCheckinCardUpdateSchema = z.object({
  cardId: idSchema,
  cycleKey: cycleKeySchema,
  unchanged: z.boolean(),
  unbilledAmountMinor: nonNegIntSchema,
  unbilledIncludesPrepayment: z.boolean(),
  expectedPriorUnbilledMinor: nonNegIntSchema,
  note: z.string().max(500).optional()
})

export const quickCheckinCommitSchema = z.object({
  asOfDate: isoDateSchema,
  expectedGeneration: nonNegIntSchema,
  idempotencyKey: z.string().trim().min(1).max(160),
  cashUpdates: z.array(quickCheckinCashUpdateSchema).max(500),
  calibrationUpdates: z.array(quickCheckinCalibrationUpdateSchema).max(500),
  cardUpdates: z.array(quickCheckinCardUpdateSchema).max(200),
  takeSnapshotAfter: z.boolean(),
  note: z.string().max(1000).optional()
})

// ---------------------------------------------------------------------------
// Schema v3: Instruments & Forward Price Observations
// ---------------------------------------------------------------------------

export const listInstrumentsSchema = z
  .object({
    market: marketSchema.optional(),
    search: z.string().trim().max(100).optional()
  })
  .optional()

export const listInstrumentObservationsSchema = z
  .object({
    instrumentId: idSchema.optional(),
    assetId: idSchema.optional(),
    fromDate: isoDateSchema.optional(),
    toDate: isoDateSchema.optional(),
    limit: z.number().int().min(1).max(5000).optional()
  })
  .optional()

export const openPathInExplorerSchema = z.object({
  target: z.enum(['backups', 'logs', 'corrupted'])
})

// ---------------------------------------------------------------------------
// Schema v4: Benchmarks & Analytics Workbench
// ---------------------------------------------------------------------------

export const listBenchmarksSchema = z
  .object({
    includeInactive: z.boolean().optional(),
    kind: benchmarkKindSchema.optional()
  })
  .optional()

export const benchmarkBlendComponentSchema = z.object({
  benchmarkId: idSchema,
  weightBps: z.number().int().min(1).max(10_000)
})

export const createBlendBenchmarkSchema = z
  .object({
    name: z.string().trim().min(1, 'Blend benchmark name is required').max(80),
    currency: currencySchema,
    components: z
      .array(benchmarkBlendComponentSchema)
      .min(2, 'Custom blend benchmark requires at least 2 components')
      .max(10, 'Custom blend benchmark supports at most 10 components'),
    rebalanceFreq: benchmarkRebalanceFreqSchema
  })
  .superRefine((val, ctx) => {
    const seenIds = new Set<string>()
    let weightSum = 0
    for (let i = 0; i < val.components.length; i += 1) {
      const comp = val.components[i]
      if (seenIds.has(comp.benchmarkId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['components', i, 'benchmarkId'],
          message: `Duplicate component benchmarkId "${comp.benchmarkId}"`
        })
      }
      seenIds.add(comp.benchmarkId)
      weightSum += comp.weightBps
    }
    if (weightSum !== 10_000) {
      ctx.addIssue({
        code: 'custom',
        path: ['components'],
        message: `Blend component weights must sum strictly to 10,000 bps (100.00%), got ${weightSum}`
      })
    }
  })

export const deleteBenchmarkSchema = deleteByIdSchema

export const importBenchmarkPointsSchema = z.object({
  benchmarkId: idSchema,
  points: z
    .array(
      z.object({
        pointDate: isoDateSchema,
        valueScaled: posIntSchema,
        source: z.string().trim().min(1).max(64).optional()
      })
    )
    .min(1, 'At least one benchmark point is required')
    .max(20_000)
})

export const refreshBenchmarksSchema = z
  .object({
    benchmarkIds: z.array(idSchema).max(50).optional(),
    fromDate: isoDateSchema.optional(),
    toDate: isoDateSchema.optional()
  })
  .optional()

export const getBenchmarkComparisonSchema = z.object({
  benchmarkId: idSchema,
  scope: viewScopeSchema.optional(),
  groupScopeKey: z.string().min(1).max(128).optional(),
  fromDate: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
  convertToBaseCurrency: z.boolean().optional()
})

export const getBuyAndHoldSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    fromDate: isoDateSchema.optional(),
    toDate: isoDateSchema.optional()
  })
  .optional()

export const getHeatmapAndRiskSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    riskFreeRateAnnualBps: z.number().int().min(-1000).max(5000).optional(),
    targetReturnAnnualBps: z.number().int().min(-5000).max(10_000).optional(),
    asOfDate: isoDateSchema.optional()
  })
  .optional()

export const getHoldingContributionsSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    fromDate: isoDateSchema.optional(),
    toDate: isoDateSchema.optional()
  })
  .optional()

export const getSankeyAndXraySchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional(),
    monthlyExpenseBaseMinor: nonNegIntSchema.optional()
  })
  .optional()

export const getAssetReviewSchema = z.object({
  assetId: idSchema,
  fromDate: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
  splitAdjusted: z.boolean().optional()
})

// ---------------------------------------------------------------------------
// Schema v5: Income Calendar, Multi-Dimensional Taxonomy, Watchlist & Look-Through
// ---------------------------------------------------------------------------

export const getIncomeCalendarSchema = z
  .object({
    asOfDate: isoDateSchema.optional(),
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    defaultTaxPreset: dividendTaxPresetSchema.optional(),
    customTaxRateBps: z.number().int().min(0).max(10_000).optional(),
    forecastTaxBpsByAssetId: z
      .record(idSchema, z.number().int().min(0).max(10_000))
      .optional()
  })
  .optional()

export const createIncomeAnnouncementSchema = z.object({
  assetId: idSchema,
  instrumentId: idSchema.nullable().optional(),
  kind: incomeAnnouncementKindSchema,
  exDate: isoDateSchema.nullable().optional(),
  payDate: isoDateSchema,
  perUnitGrossScaled: posIntSchema.nullable().optional(),
  estimatedTotalGrossMinor: posIntSchema,
  currency: currencySchema,
  isSpecial: z.boolean().optional().default(false),
  source: z.string().trim().min(1).max(80).optional().default('manual'),
  note: z.string().max(500).nullable().optional()
})

export const deleteIncomeAnnouncementSchema = deleteByIdSchema

export const recordTaxAdjustmentSchema = z.object({
  originalDividendEventId: idSchema,
  eventDate: isoDateSchema,
  adjustmentKind: z.enum(['refund', 'supplement']),
  amountMinor: posIntSchema,
  currency: currencySchema,
  txFxRateMicros: posIntSchema,
  linkedCashAccountId: idSchema,
  note: z.string().max(500).optional()
})

export const createTaxonomyDimensionSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Dimension code must be lowercase alphanumeric/underscore/hyphen'),
  name: z.string().trim().min(1).max(64),
  kind: taxonomyKindSchema,
  description: z.string().max(300).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional()
})

export const createTaxonomyNodeSchema = z.object({
  dimensionId: idSchema,
  parentId: idSchema.nullable().optional(),
  code: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Node code must be lowercase alphanumeric/underscore/hyphen'),
  name: z.string().trim().min(1).max(64),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code'),
  sortOrder: z.number().int().min(0).max(10_000).optional()
})

export const setAssetTaxonomyAssignmentsSchema = z
  .object({
    assetId: idSchema,
    dimensionId: idSchema,
    effectiveDate: isoDateSchema.optional(),
    assignments: z
      .array(
        z.object({
          nodeId: idSchema,
          weightBps: z.number().int().min(0).max(10_000)
        })
      )
      .max(64)
  })
  .superRefine((val, ctx) => {
    const seen = new Set<string>()
    for (let i = 0; i < val.assignments.length; i += 1) {
      const nodeId = val.assignments[i].nodeId
      if (seen.has(nodeId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['assignments', i, 'nodeId'],
          message: `Duplicate nodeId "${nodeId}" in taxonomy assignments`
        })
      }
      seen.add(nodeId)
    }
  })

export const getTaxonomyBreakdownSchema = z.object({
  dimensionId: idSchema,
  scope: viewScopeSchema.optional(),
  groupScopeKey: z.string().min(1).max(128).optional(),
  asOfDate: isoDateSchema.optional()
})

export const simulateTaxonomyRebalanceSchema = z.object({
  dimensionId: idSchema,
  scope: viewScopeSchema.optional(),
  groupScopeKey: z.string().min(1).max(128).optional(),
  targetWeightsBps: weightsBpsRecordSchema,
  fundingMode: z.enum(REBALANCE_FUNDING_SOURCES),
  externalCashBaseMinor: nonNegIntSchema.optional(),
  asOfDate: isoDateSchema.optional()
})

export const createWatchlistItemSchema = z
  .object({
    instrumentId: idSchema.nullable().optional(),
    market: marketSchema,
    symbol: z.string().trim().min(1).max(40),
    name: z.string().trim().min(1).max(100),
    currency: currencySchema,
    priceUnit: priceUnitSchema,
    assetClass: assetClassSchema,
    targetBuyPriceScaled: posIntSchema.nullable().optional(),
    drawdownFromHighBps: z.number().int().min(1).max(9_999).nullable().optional(),
    high52wPriceScaled: posIntSchema.nullable().optional(),
    thesisNote: z.string().max(2000).nullable().optional(),
    strategyTag: z.string().max(64).nullable().optional(),
    createPriceAlert: z.boolean().optional()
  })
  .superRefine((val, ctx) => {
    if (val.market === 'GOLD_CN' && (val.currency !== 'CNY' || val.priceUnit !== 'gram')) {
      ctx.addIssue({
        code: 'custom',
        path: ['priceUnit'],
        message: 'GOLD_CN watchlist items must use CNY and priceUnit "gram"'
      })
    }
    if (val.market === 'GOLD_INTL' && (val.currency !== 'USD' || val.priceUnit !== 'oz')) {
      ctx.addIssue({
        code: 'custom',
        path: ['priceUnit'],
        message: 'GOLD_INTL watchlist items must use USD and priceUnit "oz"'
      })
    }
  })

export const updateWatchlistItemSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(100).optional(),
  targetBuyPriceScaled: posIntSchema.nullable().optional(),
  drawdownFromHighBps: z.number().int().min(1).max(9_999).nullable().optional(),
  high52wPriceScaled: posIntSchema.nullable().optional(),
  thesisNote: z.string().max(2000).nullable().optional(),
  strategyTag: z.string().max(64).nullable().optional(),
  latestPriceScaled: posIntSchema.nullable().optional(),
  latestQuoteAt: z.string().max(64).nullable().optional(),
  alertRuleId: idSchema.nullable().optional()
})

export const removeWatchlistItemSchema = deleteByIdSchema

export const refreshWatchlistQuotesSchema = z
  .object({
    ids: z.array(idSchema).max(200).optional()
  })
  .optional()

export const listFundDisclosuresSchema = z
  .object({
    fundSymbol: z.string().trim().min(1).max(40).optional(),
    instrumentId: idSchema.optional()
  })
  .optional()

export const fundDisclosureHoldingSchema = z.object({
  rank: z.number().int().min(1).max(1000),
  underlyingSymbol: z.string().trim().min(1).max(40),
  underlyingName: z.string().trim().min(1).max(120),
  market: marketSchema.nullable(),
  weightBps: z.number().int().min(1).max(10_000)
})

export const importFundDisclosureSchema = z
  .object({
    instrumentId: idSchema.nullable().optional(),
    fundSymbol: z.string().trim().min(1).max(40),
    fundName: z.string().trim().min(1).max(120),
    reportPeriod: z.string().trim().min(1).max(32),
    disclosedAt: isoDateSchema,
    templateVersion: z.string().trim().min(1).max(40).optional(),
    weightDenominator: fundWeightDenominatorSchema.optional().default('nav'),
    sourceUrl: z.string().trim().max(500).nullable().optional(),
    sourceName: z.string().trim().min(1).max(100).optional().default('manual'),
    holdings: z.array(fundDisclosureHoldingSchema).max(500).optional(),
    rawCsvText: z.string().max(1_000_000).optional()
  })
  .superRefine((val, ctx) => {
    const hasHoldings = Array.isArray(val.holdings) && val.holdings.length > 0
    const hasCsv = typeof val.rawCsvText === 'string' && val.rawCsvText.trim().length > 0
    if (!hasHoldings && !hasCsv) {
      ctx.addIssue({
        code: 'custom',
        path: ['holdings'],
        message: 'Either holdings array or rawCsvText must be provided'
      })
    }
    if (hasHoldings) {
      const sum = val.holdings!.reduce((acc, h) => acc + h.weightBps, 0)
      if (sum > 10_000) {
        ctx.addIssue({
          code: 'custom',
          path: ['holdings'],
          message: `Disclosed holding weights cannot exceed 10,000 bps (100.00%), got ${sum}`
        })
      }
    }
  })

export const refreshFundDisclosureSchema = z
  .object({
    fundSymbol: z.string().trim().min(1).max(40).optional(),
    assetId: idSchema.optional(),
    instrumentId: idSchema.optional()
  })
  .superRefine((val, ctx) => {
    if (!val.fundSymbol && !val.assetId && !val.instrumentId) {
      ctx.addIssue({
        code: 'custom',
        path: ['fundSymbol'],
        message: 'At least one of fundSymbol, assetId, or instrumentId is required'
      })
    }
  })

export const computeLookthroughSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional()
  })
  .optional()

// ---------------------------------------------------------------------------
// Schema v6: Market Intel, KOL Sandbox, Share Card, OCR, Local MCP & Emergency Kit
// ---------------------------------------------------------------------------

const httpsUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine((val) => {
    try {
      const parsed = new URL(val)
      return parsed.protocol === 'https:'
    } catch {
      return false
    }
  }, 'URL must be a valid https:// address')

const localHttpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((val) => {
    try {
      const parsed = new URL(val)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
      return (
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '::1'
      )
    } catch {
      return false
    }
  }, 'Ollama base URL must be a localhost / 127.0.0.1 http(s) URL')

export const addCustomIntelFeedSchema = z.object({
  name: z.string().trim().min(1).max(80),
  url: httpsUrlSchema,
  region: intelRegionSchema.optional().default('global'),
  licenseNote: z.string().trim().max(240).optional().default('Custom user-supplied RSS/Atom feed')
})

export const toggleIntelFeedSchema = z.object({
  id: idSchema,
  enabled: z.boolean()
})

export const deleteIntelFeedSchema = deleteByIdSchema

export const refreshIntelFeedsSchema = z
  .object({
    feedIds: z.array(idSchema).max(50).optional(),
    force: z.boolean().optional()
  })
  .optional()

export const listIntelItemsSchema = z
  .object({
    feedId: idSchema.optional(),
    region: intelRegionSchema.optional(),
    matchedOnly: z.boolean().optional(),
    search: z.string().trim().max(100).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    asOfDate: isoDateSchema.optional()
  })
  .optional()

export const kolHoldingItemSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  market: marketSchema.nullable(),
  cusip: z.string().trim().max(20).nullable().optional(),
  weightBps: z.number().int().min(0).max(10_000),
  changeKind: kolHoldingChangeKindSchema.nullable().optional(),
  weightNote: z.string().trim().max(200).nullable().optional()
})

export const importCustomKolSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    rawText: z.string().max(500_000).optional(),
    holdings: z.array(kolHoldingItemSchema).max(500).optional(),
    disclosedAt: isoDateSchema.optional(),
    weightScopeNote: z.string().trim().max(200).optional(),
    sourceUrl: httpsUrlSchema.nullable().optional()
  })
  .superRefine((val, ctx) => {
    const hasHoldings = Array.isArray(val.holdings) && val.holdings.length > 0
    const hasRawText = typeof val.rawText === 'string' && val.rawText.trim().length > 0
    if (!hasHoldings && !hasRawText) {
      ctx.addIssue({
        code: 'custom',
        path: ['holdings'],
        message: 'Either holdings array or rawText must be provided'
      })
    }
  })

export const deleteKolPortfolioSchema = deleteByIdSchema

export const refresh13fSchema = z
  .object({
    ciks: z
      .array(z.string().trim().regex(/^\d{1,10}$/, 'CIK must be 1 to 10 digits'))
      .max(20)
      .optional()
  })
  .optional()

export const simulateKolSchema = z.object({
  kolPortfolioId: idSchema,
  budgetBaseMinor: posIntSchema,
  asOfDate: isoDateSchema.optional(),
  feeBps: z.number().int().min(0).max(500).optional().default(10),
  scope: viewScopeSchema.optional(),
  groupScopeKey: z.string().min(1).max(128).optional()
})

export const getShareCardPayloadSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    subtitle: z.string().trim().max(120).optional(),
    customNote: z.string().trim().max(160).optional(),
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    benchmarkId: idSchema.nullable().optional(),
    rangeDays: z.number().int().min(7).max(3650).nullable().optional()
  })
  .optional()

export const updateOcrSettingsSchema = z.object({
  engineMode: ocrEngineModeSchema.optional(),
  tesseractPath: z.string().trim().max(500).nullable().optional(),
  tesseractLang: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_+]+$/, 'Invalid Tesseract language code')
    .max(40)
    .optional(),
  ollamaBaseUrl: localHttpUrlSchema.optional(),
  ollamaModel: z.string().trim().min(1).max(100).optional(),
  byokEnabled: z.boolean().optional(),
  byokEndpointUrl: z.union([z.literal(''), httpsUrlSchema]).optional(),
  byokModel: z.string().trim().max(100).optional(),
  byokApiKey: z.string().max(512).nullable().optional(),
  clearByokApiKey: z.boolean().optional()
})

const MAX_OCR_IMAGE_DATA_URL_LEN = 14_500_000 // > 10 MiB decoded base64 (~13.98M chars + header)
const OCR_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/

export const pickAndParseOcrImageSchema = z
  .object({
    engineMode: ocrEngineModeSchema.optional(),
    filePath: z.string().trim().min(1).max(1024).optional(),
    imageDataUrl: z
      .string()
      .trim()
      .min(24)
      .max(MAX_OCR_IMAGE_DATA_URL_LEN)
      .regex(
        OCR_IMAGE_DATA_URL_RE,
        'imageDataUrl must be a valid base64 PNG, JPEG, or WebP data URL'
      )
      .optional(),
    confirmExternalUpload: z.boolean().optional()
  })
  .optional()

export const mcpDomainPermissionsPatchSchema = z
  .object({
    ledgerRead: z.boolean().optional(),
    ledgerWrite: z.boolean().optional(),
    marketSync: z.boolean().optional(),
    wealthPlanning: z.boolean().optional(),
    brokerReadPreview: z.boolean().optional(),
    liveTradeApproval: z.boolean().optional()
  })
  .strict()

export const updateMcpSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  accessMode: mcpAccessModeSchema.optional(),
  httpEnabled: z.boolean().optional(),
  httpPort: z.number().int().min(1024).max(65535).optional(),
  rotateToken: z.boolean().optional(),
  domainPermissions: mcpDomainPermissionsPatchSchema.optional(),
  killSwitchActive: z.boolean().optional()
})

export const emergencyKitContactSchema = z.object({
  role: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  note: z.string().trim().max(240)
})

export const exportEmergencyKitSchema = z.object({
  passphrase: z.string().min(8, 'Emergency kit passphrase must be at least 8 characters').max(256),
  ownerDisplayName: z.string().trim().min(1).max(80),
  contacts: z.array(emergencyKitContactSchema).max(20).optional(),
  handlingInstructions: z.string().max(2000).optional(),
  includeHoldingsSummary: z.boolean().optional().default(true),
  includeCreditCards: z.boolean().optional().default(true)
}).refine(
  ({ passphrase, ...fields }) => !containsEmergencyKitSecret(fields, passphrase),
  'Remove sensitive content from emergency kit fields'
)

export const verifyEmergencyKitSchema = z.object({
  filePath: z.string().trim().min(1).max(1024).optional(),
  passphrase: z.string().min(1).max(256)
})

// v0.6 Stress Testing, Asset Correlation & Cross-Device Sync Mirror Schemas
export const stressScenarioIdSchema = z.enum(STRESS_SCENARIO_IDS)
export const syncMirrorModeSchema = z.enum(SYNC_MIRROR_MODES)

const shockBpsValueSchema = z.number().int().min(-9900).max(30000)

export const stressShockConfigSchema = z.object({
  scenarioId: stressScenarioIdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300),
  assetClassShockBps: z.partialRecord(assetClassSchema, shockBpsValueSchema).optional().default({}),
  marketShockBps: z.partialRecord(marketSchema, shockBpsValueSchema).optional(),
  fxShockBpsByCurrency: z.partialRecord(currencySchema, shockBpsValueSchema).optional()
})

export const getStressAndCorrelationSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    scenarioId: stressScenarioIdSchema.optional(),
    customScenario: stressShockConfigSchema.optional(),
    asOfDate: isoDateSchema.optional()
  })
  .optional()

export const updateSyncMirrorSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  mode: syncMirrorModeSchema.optional(),
  folderPath: z.string().trim().max(1024).optional(),
  webdavUrl: z.string().trim().max(1024).optional(),
  webdavUsername: z.string().trim().max(256).optional(),
  webdavRemoteDir: z.string().trim().max(256).optional(),
  allowLocalHttpWebdav: z.boolean().optional(),
  maxSnapshots: z.number().int().min(3).max(100).optional(),
  deviceName: z.string().trim().min(1).max(64).optional(),
  syncPassphrase: z.string().max(256).optional(),
  clearSyncPassphrase: z.boolean().optional(),
  webdavPassword: z.string().max(512).optional(),
  clearWebdavPassword: z.boolean().optional(),
  publishMobileProjection: z.boolean().optional(),
  autoPublishMobileProjection: z.boolean().optional()
})

export const testSyncConnectionSchema = z
  .object({
    mode: syncMirrorModeSchema.optional(),
    folderPath: z.string().trim().max(1024).optional(),
    webdavUrl: z.string().trim().max(1024).optional(),
    webdavUsername: z.string().trim().max(256).optional(),
    webdavPassword: z.string().max(512).optional(),
    webdavRemoteDir: z.string().trim().max(256).optional(),
    allowLocalHttpWebdav: z.boolean().optional()
  })
  .optional()

export const syncPushNowSchema = z
  .object({
    passphrase: z.string().max(256).optional(),
    forceOverwriteOnConflict: z.boolean().optional(),
    expectedTargetIdentity: z.string().trim().min(1).max(2048).optional(),
    expectedRevision: z.number().int().min(1).optional(),
    expectedSha256: z
      .string()
      .trim()
      .regex(/^[a-fA-F0-9]{64}$/, 'Expected SHA-256 must be a 64-character hex digest')
      .optional(),
    publishMobileProjection: z.boolean().optional()
  })
  .superRefine((val, ctx) => {
    if (val.forceOverwriteOnConflict === true) {
      if (
        typeof val.expectedTargetIdentity !== 'string' ||
        val.expectedTargetIdentity.trim().length === 0
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['expectedTargetIdentity'],
          message:
            'Force overwrite on conflict requires expectedTargetIdentity bound to the inspected sync target'
        })
      }
      if (
        typeof val.expectedRevision !== 'number' ||
        !Number.isInteger(val.expectedRevision) ||
        val.expectedRevision < 1
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['expectedRevision'],
          message:
            'Force overwrite on conflict requires a positive integer expectedRevision bound to the inspected remote manifest'
        })
      }
      if (
        typeof val.expectedSha256 !== 'string' ||
        !/^[a-fA-F0-9]{64}$/.test(val.expectedSha256.trim())
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['expectedSha256'],
          message:
            'Force overwrite on conflict requires a 64-character hex expectedSha256 bound to the inspected remote manifest'
        })
      }
    }
  })
  .optional()

export const syncPullAndRestoreSchema = z
  .object({
    passphrase: z.string().max(256).optional(),
    verifyOnly: z.boolean().optional(),
    expectedRevision: z.number().int().min(1).optional(),
    expectedSha256: z
      .string()
      .trim()
      .regex(/^[a-fA-F0-9]{64}$/, 'Expected SHA-256 must be a 64-character hex digest')
      .optional()
  })
  .superRefine((val, ctx) => {
    if (val.verifyOnly !== true) {
      if (
        typeof val.expectedRevision !== 'number' ||
        !Number.isInteger(val.expectedRevision) ||
        val.expectedRevision < 1
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['expectedRevision'],
          message:
            'Real sync restore requires a positive integer expectedRevision (only verifyOnly=true may omit it)'
        })
      }
      if (
        typeof val.expectedSha256 !== 'string' ||
        !/^[a-fA-F0-9]{64}$/.test(val.expectedSha256.trim())
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['expectedSha256'],
          message:
            'Real sync restore requires a 64-character hex expectedSha256 (only verifyOnly=true may omit it)'
        })
      }
    }
  })

// ---------------------------------------------------------------------------
// v0.7 Reconciliation Lock, Waterfall/Health, Four-Buckets, Risk Exposure,
//      Backup Sandbox Drill, Update Check & Local Agent Research Workbench
// ---------------------------------------------------------------------------

export const reconciliationDiffCategorySchema = z.enum(RECONCILIATION_DIFF_CATEGORIES)
export const strategyLensIdSchema = z.enum(STRATEGY_LENS_IDS)
export const agentProviderIdSchema = z.enum(AGENT_PROVIDER_IDS)
export const agentPrivacyModeSchema = z.enum(AGENT_PRIVACY_MODES)
export const customCliArgsPresetSchema = z.enum(CUSTOM_CLI_ARGS_PRESETS)
export const backupDrillSourceKindSchema = z.enum(BACKUP_DRILL_SOURCE_KINDS)
export const decisionSignalActionSchema = z.enum(DECISION_SIGNAL_ACTIONS)
export const decisionSignalStatusSchema = z.enum(DECISION_SIGNAL_STATUSES)

export const reconciliationDiffItemSchema = z.object({
  category: reconciliationDiffCategorySchema,
  label: z.string().trim().min(1).max(120),
  amountBaseMinor: safeIntSchema,
  note: z.string().trim().max(400).nullable().optional()
})

export const listReconciliationLocksSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional()
  })
  .optional()

export const setReconciliationLockSchema = z.object({
  id: idSchema.optional(),
  scope: viewScopeSchema,
  groupScopeKey: z.string().min(1).max(128).optional().default('ALL'),
  lockedThroughDate: isoDateSchema,
  expectedNetWorthBaseMinor: safeIntSchema,
  observedNetWorthBaseMinor: safeIntSchema,
  diffItems: z.array(reconciliationDiffItemSchema).max(50).optional().default([]),
  note: z.string().trim().max(1000).nullable().optional()
})

export const deleteReconciliationLockSchema = deleteByIdSchema

export const getReconciliationStatusSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional()
  })
  .optional()

export const getWaterfallAndHealthSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    fromDate: isoDateSchema.optional(),
    toDate: isoDateSchema.optional(),
    asOfDate: isoDateSchema.optional()
  })
  .optional()

export const getFourBucketsSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional(),
    windowDays: z.number().int().min(1).max(180).optional()
  })
  .optional()

export const getRiskExposureSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional()
  })
  .optional()

export const runBackupSandboxDrillSchema = z
  .object({
    sourceKind: backupDrillSourceKindSchema,
    selectionToken: z.string().trim().min(1).max(256).optional(),
    passphrase: z.string().min(1).max(256).optional()
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.sourceKind === 'encrypted_hfbackup') {
      if (!val.selectionToken || val.selectionToken.trim().length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['selectionToken'],
          message: 'Encrypted backup drill requires a main-process selectionToken'
        })
      }
      if (!val.passphrase || val.passphrase.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['passphrase'],
          message: 'Encrypted backup drill requires a non-empty passphrase'
        })
      }
    }
  })

export const checkGithubUpdateSchema = z
  .object({
    force: z.boolean().optional()
  })
  .optional()

export const openGithubReleaseUrlSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .refine((val) => {
      try {
        const parsed = new URL(val)
        return (
          parsed.protocol === 'https:' &&
          parsed.username === '' &&
          parsed.password === '' &&
          parsed.port === '' &&
          parsed.hostname.toLowerCase() === 'github.com' &&
          (parsed.pathname === '/suirinx/gildstep/releases' ||
            parsed.pathname.startsWith('/suirinx/gildstep/releases/'))
        )
      } catch {
        return false
      }
    }, 'Release URL must be an https://github.com/suirinx/gildstep/releases or /releases/* URL with no credentials or custom port')
})

export const updateLocalAgentConfigSchema = z
  .object({
    preferredProvider: agentProviderIdSchema.optional(),
    includeAmounts: z.boolean().optional(),
    privacyMode: agentPrivacyModeSchema.optional(),
    defaultStrategyLens: strategyLensIdSchema.optional(),
    customCliArgsPreset: customCliArgsPresetSchema.optional(),
    marketCloseReminderEnabled: z.boolean().optional(),
    ollamaBaseUrl: z.string().trim().min(1).max(256).optional(),
    ollamaModel: z.string().trim().min(1).max(120).nullable().optional(),
    defaultModelOverride: z.string().trim().min(1).max(120).nullable().optional(),
    autoPostMarketReview: z.boolean().optional(),
    timeoutSeconds: z.number().int().min(15).max(600).optional(),
    maxIntelHeadlines: z.number().int().min(0).max(50).optional()
  })
  .strict()

const agentTargetFields = {
  targetMode: z.enum(AGENT_TARGET_MODES).optional(),
  focusSymbols: z.array(z.string().trim().min(1).max(40)).max(30).optional()
}

function hasValidAgentTarget(input: { targetMode?: string; focusSymbols?: string[] }): boolean {
  if (input.targetMode === 'single_symbol') return input.focusSymbols?.length === 1
  if (input.targetMode === 'watchlist_batch') return (input.focusSymbols?.length ?? 0) >= 1
  return true
}

export const buildAgentContextPackSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional(),
    strategyLens: strategyLensIdSchema.optional(),
    includeAmounts: z.boolean().optional(),
    privacyRatioOnly: z.boolean().optional(),
    ...agentTargetFields,
    target: z.union([agentProviderIdSchema, z.literal('generic')]).optional()
  })
  .refine(hasValidAgentTarget, { path: ['focusSymbols'] })
  .optional()

export const runLocalAgentAnalysisSchema = z
  .object({
    provider: agentProviderIdSchema.optional(),
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional(),
    strategyLens: strategyLensIdSchema.optional(),
    includeAmounts: z.boolean().optional(),
    privacyRatioOnly: z.boolean().optional(),
    ...agentTargetFields,
    modelOverride: z.string().trim().min(1).max(100).nullable().optional(),
    debateMode: z.boolean().optional(),
    runId: z.string().trim().min(1).max(128).optional()
  })
  .refine(hasValidAgentTarget, { path: ['focusSymbols'] })
  .optional()

export const cancelLocalAgentRunSchema = z
  .object({
    runId: z.string().trim().min(1).max(128).optional()
  })
  .optional()

export const importManualAgentResultSchema = z.object({
  rawText: z.string().trim().min(1).max(500_000),
  strategyLens: strategyLensIdSchema,
  scope: viewScopeSchema.optional(),
  groupScopeKey: z.string().min(1).max(128).optional(),
  asOfDate: isoDateSchema.optional(),
  privacyMode: agentPrivacyModeSchema.optional(),
  modelLabel: z.string().trim().max(120).nullable().optional(),
  promptHash: z.string().trim().max(128).optional()
})

export const listResearchReportsSchema = z
  .object({
    strategyLens: strategyLensIdSchema.optional(),
    provider: agentProviderIdSchema.optional(),
    limit: z.number().int().min(1).max(200).optional(),
    includeRawResponse: z.boolean().optional()
  })
  .optional()

export const getResearchReportSchema = deleteByIdSchema
export const deleteResearchReportSchema = deleteByIdSchema

export const listDecisionSignalsSchema = z
  .object({
    reportId: idSchema.optional(),
    symbol: z.string().trim().min(1).max(40).optional(),
    strategyLens: strategyLensIdSchema.optional(),
    status: decisionSignalStatusSchema.optional(),
    action: decisionSignalActionSchema.optional(),
    limit: z.number().int().min(1).max(500).optional()
  })
  .optional()

export const updateDecisionSignalStatusSchema = z.object({
  id: idSchema,
  status: decisionSignalStatusSchema,
  statusReason: z.string().trim().max(500).nullable().optional()
})

export const evaluateDecisionSignalOutcomesSchema = z
  .object({
    asOfDate: isoDateSchema.optional(),
    signalIds: z.array(idSchema).max(500).optional(),
    neutralBandBps: z.number().int().min(0).max(2000).optional()
  })
  .optional()

export const getDecisionSignalStatsSchema = z
  .object({
    strategyLens: strategyLensIdSchema.optional(),
    includeArchived: z.boolean().optional()
  })
  .optional()

export const getInstrumentDossierSchema = z
  .object({
    assetId: idSchema.nullable().optional(),
    symbol: z.string().trim().min(1).max(40).nullable().optional(),
    market: marketSchema.nullable().optional(),
    currency: currencySchema.nullable().optional(),
    adjusted: z.boolean().optional()
  })
  .refine(
    (val) => Boolean((val.assetId && val.assetId.trim().length > 0) || (val.symbol && val.symbol.trim().length > 0)),
    { message: 'Either assetId or symbol is required to open an instrument dossier' }
  )

export const runSystemDoctorSchema = z
  .object({
    includeNetworkProbes: z.boolean().optional()
  })
  .optional()

export const ohlcvAdjustmentModeSchema = z.enum(['none', 'qfq', 'hfq'])
export const instrumentTypeSchema = z.enum(INSTRUMENT_TYPES)
export const marketDataQualityStatusSchema = z.enum(MARKET_DATA_QUALITY_STATUSES)
export const capitalFlowStatusSchema = z.enum(CAPITAL_FLOW_STATUSES)

export const syncSymbolOhlcvSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  currency: currencySchema.optional(),
  adjMode: ohlcvAdjustmentModeSchema.optional(),
  rangeDays: z.number().int().min(30).max(1825).optional(),
  isIndex: z.boolean().optional(),
  instrumentType: instrumentTypeSchema.optional()
})

export const getOhlcvIndicatorsSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  adjMode: ohlcvAdjustmentModeSchema.optional(),
  limitBars: z.number().int().min(20).max(1000).optional(),
  instrumentType: instrumentTypeSchema.optional()
})

export const listResearchMemorySchema = z
  .object({
    symbol: z.string().trim().min(1).max(40).optional(),
    market: marketSchema.optional(),
    strategyLens: strategyLensIdSchema.optional(),
    limit: z.number().int().min(1).max(200).optional()
  })
  .optional()

// v0.12 Pre-Trade Impact Simulator, Zero-LLM Quant Trio, Trading Behavior Analytics & Batch OHLCV Sync

export const simulatePreTradeSchema = z
  .object({
    symbol: z.string().trim().min(1).max(40),
    market: marketSchema,
    assetId: idSchema.nullable().optional(),
    accountId: idSchema.nullable().optional(),
    action: z.enum(['buy', 'sell']),
    plannedAmountMinor: z.number().int().positive().max(1_000_000_000_000_000).nullable().optional(),
    plannedQuantityScaled: z.number().int().positive().max(1_000_000_000_000_000).nullable().optional(),
    unitPriceScaled: z.number().int().positive().max(1_000_000_000_000_000).nullable().optional(),
    currency: currencySchema.optional(),
    tranches: z.number().int().min(1).max(5).optional(),
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional()
  })
  .refine(
    (val) =>
      (typeof val.plannedAmountMinor === 'number' && val.plannedAmountMinor > 0) ||
      (typeof val.plannedQuantityScaled === 'number' && val.plannedQuantityScaled > 0),
    { message: 'Either plannedAmountMinor or plannedQuantityScaled must be positive' }
  )

export const quantFactorStrategySchema = z.enum([
  'quality_value',
  'low_vol_dividend',
  'momentum_anti_chase'
])

export const screenQuantUniverseSchema = z
  .object({
    strategyId: quantFactorStrategySchema.optional(),
    includeHoldings: z.boolean().optional(),
    includeWatchlist: z.boolean().optional(),
    includeBuiltinEtfs: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).optional()
  })
  .optional()

const quantUniverseEntrySchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  name: z.string().trim().max(80).optional()
})

export const etfRotationSchema = z
  .object({
    lookbackShortDays: z.number().int().min(5).max(120).optional(),
    lookbackLongDays: z.number().int().min(20).max(252).optional(),
    topN: z.number().int().min(1).max(10).optional(),
    absMomentumThresholdBps: z.number().int().min(-5000).max(5000).optional(),
    roundTripCostBps: z.number().int().min(0).max(500).optional(),
    universeSymbols: z.array(quantUniverseEntrySchema).max(40).optional()
  })
  .optional()

export const runQuantBacktestSchema = z.object({
  strategyId: z.enum(['etf_dual_momentum', 'ma_trend_filter', 'dca_periodic']),
  symbol: z.string().trim().min(1).max(40).optional(),
  market: marketSchema.optional(),
  universe: z.array(quantUniverseEntrySchema).max(30).optional(),
  lookbackDays: z.number().int().min(10).max(252).optional(),
  fastMa: z.number().int().min(2).max(60).optional(),
  slowMa: z.number().int().min(5).max(250).optional(),
  rebalanceIntervalDays: z.number().int().min(5).max(120).optional(),
  commissionBps: z.number().int().min(0).max(200).optional(),
  slippageBps: z.number().int().min(0).max(200).optional(),
  initialCapitalBaseMinor: z.number().int().positive().max(1_000_000_000_000_000).optional(),
  benchmarkSymbol: z.string().trim().min(1).max(40).optional(),
  benchmarkMarket: marketSchema.optional(),
  enableWalkForward: z.boolean().optional()
})

export const getTradingBehaviorReviewSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional(),
    fromDate: isoDateSchema.optional(),
    toDate: isoDateSchema.optional()
  })
  .optional()

export const syncBatchOhlcvSchema = z
  .object({
    includeHoldings: z.boolean().optional(),
    includeWatchlist: z.boolean().optional(),
    includeBuiltinBenchmarks: z.boolean().optional(),
    rangeDays: z.number().int().min(30).max(1825).optional(),
    adjMode: ohlcvAdjustmentModeSchema.optional(),
    maxSymbols: z.number().int().min(1).max(80).optional()
  })
  .optional()

// v0.13 CYQ Chip Distribution, Short-Term Sentiment/Ladder/LHB & Isolated Paper/Loopback Auto-Execution

export const getChipDistributionSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  adjMode: ohlcvAdjustmentModeSchema.optional(),
  bucketCount: z.number().int().min(12).max(120).optional()
})

export const refreshShortTermSentimentSchema = z
  .object({
    tradeDate: isoDateSchema.optional()
  })
  .optional()

export const executionBridgeAdapterSchema = z.enum([
  'paper_sim',
  'miniqmt_loopback',
  'futu_opend_loopback',
  'ibkr_tws_loopback',
  'custom_local_bridge'
])

export const updateExecutionConfigSchema = z.object({
  liveBridgeEnabled: z.boolean().optional(),
  adapter: executionBridgeAdapterSchema.optional(),
  loopbackEndpointUrl: z.string().trim().max(256).optional(),
  requireHumanConfirmForLive: z.boolean().optional(),
  emergencyKillSwitch: z.boolean().optional(),
  maxSingleOrderMinor: z.number().int().min(100_00).max(100_000_000_00).optional(),
  maxDailyOrderCount: z.number().int().min(1).max(200).optional(),
  maxDailyLossBps: z.number().int().min(-5000).max(-10).optional(),
  enforceCnTPlus1: z.boolean().optional(),
  paperCommissionBps: z.number().int().min(0).max(100).optional(),
  paperStampDutySellBps: z.number().int().min(0).max(100).optional(),
  paperSlippageBps: z.number().int().min(0).max(200).optional()
})

export const toggleExecutionKillSwitchSchema = z.object({
  active: z.boolean(),
  reason: z.string().trim().max(200).optional()
})

export const upsertAutoOrderRuleSchema = z.object({
  id: idSchema.optional(),
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  name: z.string().trim().min(1).max(80),
  side: z.enum(['buy', 'sell']),
  ruleKind: z.enum(['limit_up_breakout', 'pullback_buy', 'stop_profit_loss', 'manual_conditional']),
  triggerPriceScaled: z.number().int().positive().max(1_000_000_000_000_000).nullable().optional(),
  stopLossPriceScaled: z.number().int().positive().max(1_000_000_000_000_000).nullable().optional(),
  triggerPctBps: z.number().int().min(-3000).max(3000).nullable().optional(),
  limitPriceScaled: z.number().int().positive().max(1_000_000_000_000_000).nullable().optional(),
  quantityShares: z.number().int().positive().max(100_000_000),
  maxAmountMinor: z.number().int().positive().max(100_000_000_00),
  executionMode: z.enum(['paper', 'live_bridge']),
  requireHumanConfirm: z.boolean().optional(),
  status: z.enum(['active', 'paused', 'triggered', 'cancelled', 'expired']).optional(),
  note: z.string().trim().max(240).nullable().optional()
})

export const evaluateAutoRulesSchema = z
  .object({
    quotesBySymbol: z
      .record(
        z.string().min(1).max(40),
        z.object({
          priceScaled: z.number().int().positive(),
          changePctBps: z.number().int().min(-5000).max(5000).optional(),
          isLimitUp: z.boolean().optional(),
          isOffline: z.boolean().optional(),
          quoteDate: isoDateSchema.optional()
        })
      )
      .optional(),
    tradeDate: isoDateSchema.optional()
  })
  .optional()

export const placeExecutionOrderSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  name: z.string().trim().min(1).max(80),
  side: z.enum(['buy', 'sell']),
  quantityShares: z.number().int().positive().max(100_000_000),
  limitPriceScaled: z.number().int().positive().max(1_000_000_000_000_000),
  executionMode: z.enum(['paper', 'live_bridge']),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
  ruleId: idSchema.nullable().optional(),
  bypassConfirmIfAllowed: z.boolean().optional()
})

export const confirmExecutionOrderSchema = z.object({
  orderId: idSchema,
  approve: z.boolean(),
  note: z.string().trim().max(200).optional()
})

export const cancelExecutionOrderSchema = z.object({
  orderId: idSchema
})

export const resetPaperAccountSchema = z
  .object({
    initialCashMinor: z.number().int().min(10_000_00).max(1_000_000_000_00).optional()
  })
  .optional()

// v1.0.0 Fundamentals, Macro Risk Factors, Locked-Symbol Follow-Up Q&A & OCR Watchlist Batch

export const getFundamentalsSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  forceRefresh: z.boolean().optional()
})

export const getMacroRiskSchema = z
  .object({
    forceRefresh: z.boolean().optional()
  })
  .optional()

export const askSymbolFollowUpSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  assetId: idSchema.nullable().optional(),
  question: z.string().trim().min(2).max(600),
  privacyRatioOnly: z.boolean().optional(),
  provider: agentProviderIdSchema.optional(),
  modelOverride: z.string().trim().min(1).max(100).nullable().optional(),
  copyOnly: z.boolean().optional(),
  sessionId: idSchema.nullable().optional(),
  persistSession: z.boolean().optional()
})

export const importOcrWatchlistTextSchema = z.object({
  rawText: z.string().trim().min(1).max(120_000),
  commit: z.boolean().optional(),
  previewToken: z.string().trim().min(1).max(256).nullable().optional()
})

// v1.0.1 App Updater & Unified 3-CLI Bind (claude / codex / agy)

export const bindableAgentProviderIdSchema = z.enum(BINDABLE_AGENT_PROVIDER_IDS)

export const updateAppUpdateSettingsSchema = z
  .object({
    autoCheckOnStartup: z.boolean().optional(),
    autoDownloadUpdates: z.boolean().optional()
  })
  .strict()

export const downloadAppUpdateSchema = z
  .object({
    force: z.boolean().optional(),
    targetVersion: z.string().trim().min(1).max(40).optional()
  })
  .optional()

export const installAppUpdateSchema = z
  .object({
    silent: z.boolean().optional(),
    createBackupBeforeUpgrade: z.boolean().optional()
  })
  .optional()

export const bindProviderCliSchema = z
  .object({
    provider: bindableAgentProviderIdSchema,
    verifyProtocol: z.boolean().optional()
  })
  .strict()

// v1.1.0 Trusted Market Data Quality, Capital Flow & Bilingual Name-to-Code Resolution

export const getCapitalFlowSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  forceRefresh: z.boolean().optional()
})

export const resolveInstrumentQuerySchema = z.object({
  query: z.string().trim().min(1).max(80),
  market: marketSchema.optional(),
  limit: z.number().int().min(1).max(50).optional()
})

export const getMarketDataQualitySchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  instrumentType: instrumentTypeSchema.optional()
})

// v1.2.0 Full-Control MCP Approval/Audit, Persistent Research Sessions & Declarative Strategies

export const resolveMcpApprovalSchema = z.object({
  approvalId: idSchema,
  approved: z.boolean()
})

export const listMcpActionAuditSchema = z
  .object({
    limit: z.number().int().min(1).max(500).optional()
  })
  .optional()

export const listResearchSessionsSchema = z
  .object({
    symbol: z.string().trim().min(1).max(40).optional(),
    market: marketSchema.optional(),
    limit: z.number().int().min(1).max(200).optional()
  })
  .optional()

export const getResearchSessionSchema = z.object({
  sessionId: idSchema
})

export const deleteResearchSessionSchema = z.object({
  sessionId: idSchema
})

export const evaluateInstrumentStrategiesSchema = z.object({
  symbol: z.string().trim().min(1).max(40),
  market: marketSchema,
  assetId: idSchema.nullable().optional()
})

// v1.3.0 Sector Board Rankings & Market Breadth, 5-Tier Controlled Screening Funnel

export const getMarketBreadthSectorsSchema = z
  .object({
    forceRefresh: z.boolean().optional()
  })
  .optional()

export const runScreeningFunnelSchema = z
  .object({
    tiers: z.array(screeningFunnelTierSchema).max(8).optional(),
    usSector: usSectorPresetIdSchema.optional(),
    strategyFilter: z.union([declarativeStrategyIdSchema, z.literal('all')]).optional(),
    maxResults: z.number().int().min(1).max(200).optional(),
    plannedAmountBaseMinor: nonNegIntSchema.max(1_000_000_000_000_000).optional()
  })
  .optional()

// v1.4.0 Compliant Multi-Broker Read-Only Sync & Reconciliation (IBKR / Charles Schwab / Firstrade)

export const brokerSyncProviderIdSchema = z.enum(BROKER_SYNC_PROVIDER_IDS)

export const updateBrokerSyncConfigSchema = z
  .object({
    provider: brokerSyncProviderIdSchema,
    targetAccountId: idSchema.nullable().optional(),
    ibkrFlexToken: z.string().trim().max(512).optional(),
    ibkrQueryId: z.string().trim().max(128).nullable().optional(),
    schwabClientId: z.string().trim().max(512).optional(),
    schwabClientSecret: z.string().trim().max(512).optional(),
    schwabRefreshToken: z.string().trim().max(4096).optional(),
    schwabAccessToken: z.string().trim().max(4096).optional(),
    schwabAccountHash: z.string().trim().max(256).nullable().optional(),
    firstradeDropFolderPath: z.string().trim().max(1024).nullable().optional(),
    clearSecrets: z.boolean().optional()
  })
  .strict()

export const fetchBrokerSyncPreviewSchema = z
  .object({
    provider: brokerSyncProviderIdSchema,
    targetAccountId: idSchema,
    rawContent: z.string().max(10_000_000).optional(),
    fileName: z.string().trim().max(256).optional(),
    pickFile: z.boolean().optional(),
    scanDropFolder: z.boolean().optional()
  })
  .strict()

export const commitBrokerSyncPreviewSchema = z
  .object({
    previewToken: z.string().trim().min(1).max(256),
    selectedTxIndices: z.array(z.number().int().min(0)).max(50_000),
    applyCashCalibration: z.boolean().optional()
  })
  .strict()

export const buildSchwabAuthUrlSchema = z
  .object({
    redirectUri: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine((val) => {
        try {
          const parsed = new URL(val)
          return parsed.protocol === 'https:'
        } catch {
          return false
        }
      }, 'Schwab OAuth2 redirectUri must be a valid https:// URL')
      .optional()
  })
  .strict()
  .optional()

// v1.5.0 Agent Trajectory Eval, Funnel Prewarm, Custom Declarative Strategies,
//        Zero-API-Key Symbol Catalysts & Broker OAuth Listener / Drop-Folder Watcher

export const runAgentTrajectoryEvalSchema = z
  .object({
    scenarioIds: z.array(z.string().trim().min(1).max(64)).max(50).optional()
  })
  .strict()
  .optional()

export const prewarmFunnelUniverseSchema = z
  .object({
    tiers: z.array(screeningFunnelTierSchema).max(8).optional(),
    markets: z.array(marketSchema).max(12).optional(),
    usSector: usSectorPresetIdSchema.optional(),
    includeHoldings: z.boolean().optional(),
    includeWatchlist: z.boolean().optional(),
    includeBuiltinEtfs: z.boolean().optional(),
    includeL4Universe: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(),
    rangeDays: z.number().int().min(30).max(3650).optional(),
    adjMode: ohlcvAdjustmentModeSchema.optional(),
    minCachedBars: z.number().int().min(1).max(500).optional(),
    forceRefresh: z.boolean().optional()
  })
  .strict()
  .optional()

export const importCustomStrategiesSchema = z
  .object({
    rawText: z.string().min(1).max(60_000),
    replaceExisting: z.boolean().optional()
  })
  .strict()

export const deleteCustomStrategySchema = z
  .object({
    strategyId: z.string().trim().min(3).max(64)
  })
  .strict()

export const exportCustomStrategiesSchema = z
  .object({
    format: z.enum(['json', 'yaml']).optional(),
    strategyIds: z.array(z.string().trim().min(3).max(64)).max(50).optional()
  })
  .strict()
  .optional()

export const getSymbolCatalystsSchema = z
  .object({
    symbol: z.string().trim().min(1).max(40),
    market: marketSchema,
    forceRefresh: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).optional(),
    includeMarketNewsflash: z.boolean().optional()
  })
  .strict()

export const startSchwabListenerSchema = z
  .object({
    redirectUri: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine((val) => {
        try {
          const parsed = new URL(val)
          const host = parsed.hostname.toLowerCase()
          return (
            (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            (host === '127.0.0.1' || host === 'localhost') &&
            parsed.username === '' &&
            parsed.password === '' &&
            parsed.search === '' &&
            parsed.hash === ''
          )
        } catch {
          return false
        }
      }, 'Schwab OAuth callback listener redirectUri must be a clean http(s)://127.0.0.1 or localhost URL')
      .optional(),
    expectedState: z.string().trim().min(1).max(256).optional(),
    timeoutMs: z.number().int().min(50).max(600_000).optional(),
    autoGenerateTls: z.boolean().optional()
  })
  .strict()
  .optional()

export const setFirstradeWatcherSchema = z
  .object({
    enabled: z.boolean(),
    folderPath: z.string().trim().min(1).max(1024).optional(),
    debounceMs: z.number().int().min(0).max(60_000).optional()
  })
  .strict()

// v1.6.0 Annual Portfolio Attribution, Realized Tax P&L, US 30-Day Wash Sale & Rebalance Execution Progress

export const annualAttributionPeriodSchema = z.union([
  z.number().int().min(1970).max(2100),
  z.literal('trailing_12m'),
  z.literal('all_time')
])

export const getAnnualAttributionSchema = z
  .object({
    period: annualAttributionPeriodSchema.optional(),
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional(),
    usDividendWithholdingRateBps: z.number().int().min(0).max(5000).optional(),
    rebalanceLookbackDays: z.number().int().min(1).max(365).optional()
  })
  .strict()
  .optional()

// v1.7.0 Custom Strategy Backtesting & Cross-Asset Macro Context

export const runCustomStrategyBacktestSchema = z
  .object({
    strategyId: z.string().trim().min(2).max(64),
    symbol: z.string().trim().min(1).max(40),
    market: marketSchema,
    benchmarkSymbol: z.string().trim().min(1).max(40).optional(),
    benchmarkMarket: marketSchema.optional(),
    initialCapitalMinor: z.number().int().min(100_00).max(1_000_000_000_00).optional(),
    commissionBps: z.number().min(0).max(500).optional(),
    slippageBps: z.number().min(0).max(500).optional(),
    stopLossPct: z.number().min(0.1).max(99.9).nullable().optional(),
    takeProfitPct: z.number().min(0.1).max(10_000).nullable().optional(),
    positionSizePct: z.number().min(1).max(100).optional(),
    executionMode: z.enum(['next_open', 'same_close']).optional(),
    simulationMode: z.enum(['historical_strict', 'static_fundamental_scenario']).optional()
  })
  .strict()

export const getCrossAssetContextSchema = z
  .object({
    market: marketSchema.optional(),
    sector: z.string().trim().min(1).max(80).optional(),
    assetClass: assetClassSchema.optional(),
    forceRefresh: z.boolean().optional(),
    includeNewsflash: z.boolean().optional(),
    newsflashScope: z.enum(['all', 'cn', 'global']).optional(),
    newsflashLimit: z.number().int().min(1).max(150).optional()
  })
  .strict()
  .optional()

// v1.8.1 Global Market Trends & Corporate Action Stock Split

export const getGlobalMarketTrendsSchema = z
  .object({
    rangeDays: z.number().int().min(7).max(1825).optional(),
    forceRefresh: z.boolean().optional()
  })
  .strict()
  .optional()

export const applyStockSplitSchema = z
  .object({
    assetId: idSchema,
    eventDate: isoDateSchema,
    ratioNumerator: z.number().finite().positive().max(1_000_000),
    ratioDenominator: z.number().finite().positive().max(1_000_000),
    note: z.string().max(1000).nullable().optional()
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.ratioNumerator === val.ratioDenominator) {
      ctx.addIssue({
        code: 'custom',
        path: ['ratioNumerator'],
        message: 'Stock split ratioNumerator and ratioDenominator must differ'
      })
    }
  })

// v1.9.0 Wealth Management Closure & Persistent AI Copilot Threads

export const wealthGoalCategorySchema = z.enum(WEALTH_GOAL_CATEGORIES)
export const contributionLimitCategorySchema = z.enum(CONTRIBUTION_LIMIT_CATEGORIES)
export const sipFrequencySchema = z.enum(SIP_FREQUENCIES)
export const dividendTaxScopeKindSchema = z.enum(DIVIDEND_TAX_SCOPE_KINDS)
export const copilotMessageRoleSchema = z.enum(COPILOT_MESSAGE_ROLES)

export const listLedgerActivitiesSchema = z
  .object({
    accountId: idSchema.optional(),
    assetId: idSchema.optional(),
    eventTypes: z.array(z.enum(LEDGER_EVENT_TYPES)).max(30).optional(),
    dateFrom: isoDateSchema.optional(),
    dateTo: isoDateSchema.optional(),
    search: z.string().trim().max(120).optional(),
    tag: z.string().trim().max(40).optional(),
    includeReversed: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().min(0).max(100_000).optional()
  })
  .strict()
  .optional()

export const batchTagActivitiesSchema = z
  .object({
    eventIds: z.array(idSchema).min(1).max(500),
    tags: z.array(z.string().trim().min(1).max(40)).max(20),
    mode: z.enum(['add', 'replace'])
  })
  .strict()

export const reverseLedgerActivitySchema = z
  .object({
    eventId: idSchema,
    reason: z.string().trim().max(500).nullable().optional()
  })
  .strict()

export const editLedgerActivitySchema = z
  .object({
    eventId: idSchema,
    eventDate: isoDateSchema.optional(),
    quantityScaled: z.number().int().positive().max(1_000_000_000_000_000).nullable().optional(),
    unitPriceScaled: z.number().int().nonnegative().max(1_000_000_000_000_000).nullable().optional(),
    amountMinor: z.number().int().nonnegative().max(1_000_000_000_000_000).nullable().optional(),
    feeMinor: z.number().int().nonnegative().max(1_000_000_000_000_000).nullable().optional(),
    taxMinor: z.number().int().nonnegative().max(1_000_000_000_000_000).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional()
  })
  .strict()

export const getReturnCalendarSchema = z
  .object({
    year: z.number().int().min(1970).max(2100).optional(),
    month: z.number().int().min(1).max(12).optional(),
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional()
  })
  .strict()
  .optional()

export const listWealthGoalsSchema = z
  .object({
    includeArchived: z.boolean().optional(),
    asOfDate: isoDateSchema.optional()
  })
  .strict()
  .optional()

export const upsertWealthGoalSchema = z
  .object({
    id: idSchema.optional(),
    name: z.string().trim().min(1).max(120),
    category: wealthGoalCategorySchema,
    targetAmountMinor: z.number().int().positive().max(1_000_000_000_000_000),
    currency: currencySchema,
    targetDate: isoDateSchema,
    linkedAccountIds: z.array(idSchema).max(50).optional(),
    linkedGroupId: idSchema.nullable().optional(),
    monthlyContributionMinor: nonNegIntSchema.max(1_000_000_000_000_000).optional(),
    expectedAnnualReturnBps: z.number().int().min(-2000).max(5000).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    archived: z.boolean().optional()
  })
  .strict()

export const listContributionLimitsSchema = z
  .object({
    taxYear: z.number().int().min(1970).max(2100).optional()
  })
  .strict()
  .optional()

export const upsertContributionLimitSchema = z
  .object({
    id: idSchema.optional(),
    name: z.string().trim().min(1).max(120),
    taxYear: z.number().int().min(1970).max(2100),
    category: contributionLimitCategorySchema,
    annualLimitMinor: z.number().int().positive().max(1_000_000_000_000_000),
    contributedMinor: nonNegIntSchema.max(1_000_000_000_000_000).optional(),
    currency: currencySchema,
    linkedAccountId: idSchema.nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional()
  })
  .strict()

export const listSipPlansSchema = z
  .object({
    activeOnly: z.boolean().optional()
  })
  .strict()
  .optional()

export const upsertSipPlanSchema = z
  .object({
    id: idSchema.optional(),
    assetId: idSchema,
    accountId: idSchema,
    amountMinor: z.number().int().positive().max(1_000_000_000_000_000),
    currency: currencySchema,
    frequency: sipFrequencySchema,
    dayOfPeriod: z.number().int().min(1).max(31),
    nextRunDate: isoDateSchema.optional(),
    active: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional()
  })
  .strict()

export const executeSipPlanSchema = z
  .object({
    planId: idSchema,
    executionDate: isoDateSchema.optional(),
    unitPriceScaled: z.number().int().positive().max(1_000_000_000_000_000).nullable().optional(),
    feeMinor: nonNegIntSchema.max(1_000_000_000_000).optional(),
    linkCashAccount: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional()
  })
  .strict()

export const upsertDividendTaxRuleSchema = z
  .object({
    id: idSchema.optional(),
    scopeKind: dividendTaxScopeKindSchema,
    scopeKey: z.string().trim().min(1).max(40),
    withholdingBps: z.number().int().min(0).max(10_000)
  })
  .strict()

export const getAfterTaxIncomeForecastSchema = z
  .object({
    asOfDate: isoDateSchema.optional()
  })
  .strict()
  .optional()

export const getPortfolioXraySchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional()
  })
  .strict()
  .optional()

export const getWealthCorrelationMatrixSchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional(),
    asOfDate: isoDateSchema.optional()
  })
  .strict()
  .optional()

export const getFeesDragSummarySchema = z
  .object({
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional(),
    fromDate: isoDateSchema.optional(),
    toDate: isoDateSchema.optional(),
    asOfDate: isoDateSchema.optional()
  })
  .strict()
  .optional()

export const listCopilotThreadsSchema = z
  .object({
    limit: z.number().int().min(1).max(200).optional()
  })
  .strict()
  .optional()

export const createCopilotThreadSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    contextScope: z.string().trim().min(1).max(80).optional()
  })
  .strict()
  .optional()

export const getCopilotMessagesSchema = z
  .object({
    threadId: idSchema
  })
  .strict()

export const appendCopilotMessageSchema = z
  .object({
    threadId: idSchema,
    role: copilotMessageRoleSchema,
    content: z.string().trim().min(1).max(60_000),
    provider: z.string().trim().max(40).nullable().optional(),
    modelLabel: z.string().trim().max(120).nullable().optional(),
    proposedActionsJson: z.string().max(120_000).nullable().optional(),
    citedSymbols: z.array(z.string().trim().min(1).max(40)).max(30).optional()
  })
  .strict()

export const deleteCopilotThreadSchema = z
  .object({
    threadId: idSchema
  })
  .strict()

// ---------------------------------------------------------------------------
// v1.9.0 Local AI Agent Evolution Schemas
// ---------------------------------------------------------------------------

export const parseNlActionsSchema = z
  .object({
    rawText: z.string().trim().min(1).max(12_000),
    referenceDate: isoDateSchema.optional()
  })
  .strict()

export const parsedNlActionDraftSchema = z.object({
  id: z.string().trim().min(1).max(64),
  kind: z.enum(NL_ACTION_DRAFT_KINDS),
  sourceText: z.string().max(1000),
  confidence: z.enum(['high', 'medium', 'low']),
  eventDate: isoDateSchema,
  side: z.enum(['BUY', 'SELL']).nullable().optional(),
  accountId: idSchema.nullable().optional(),
  accountName: z.string().trim().max(120).nullable().optional(),
  suggestCreateAccount: z.boolean().optional(),
  assetId: idSchema.nullable().optional(),
  symbol: z.string().trim().max(40).nullable().optional(),
  assetName: z.string().trim().max(120).nullable().optional(),
  market: marketSchema.nullable().optional(),
  assetClass: assetClassSchema.nullable().optional(),
  priceUnit: priceUnitSchema.nullable().optional(),
  suggestCreateAsset: z.boolean().optional(),
  quantity: z.number().finite().positive().nullable().optional(),
  unitPrice: z.number().finite().positive().nullable().optional(),
  amount: z.number().finite().positive().nullable().optional(),
  fee: z.number().finite().min(0).nullable().optional(),
  currency: currencySchema,
  alertDirection: z.enum(['above', 'below']).nullable().optional(),
  alertThresholdPrice: z.number().finite().positive().nullable().optional(),
  sipFrequency: z.enum(['weekly', 'biweekly', 'monthly']).nullable().optional(),
  sipDayOfPeriod: z.number().int().min(1).max(31).nullable().optional(),
  goalName: z.string().trim().max(120).nullable().optional(),
  goalCategory: z.enum(['emergency', 'home', 'education', 'fire', 'custom']).nullable().optional(),
  goalTargetDate: isoDateSchema.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  warnings: z.array(z.string().max(300)).max(20).optional().default([])
})

export const executeNlDraftActionsSchema = z
  .object({
    drafts: z.array(parsedNlActionDraftSchema).min(1).max(50)
  })
  .strict()

export const listLocalOllamaModelsSchema = z
  .object({
    baseUrl: z.string().trim().min(1).max(256).optional()
  })
  .strict()
  .optional()

export const getSymbolThesisDriftSchema = z
  .object({
    symbol: z.string().trim().min(1).max(40),
    market: marketSchema.nullable().optional(),
    limit: z.number().int().min(1).max(100).optional()
  })
  .strict()

export const updateRedactedWebhookConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    provider: z.enum(REDACTED_WEBHOOK_PROVIDERS).optional(),
    webhookUrl: z.string().trim().max(2048).optional(),
    clearWebhookUrl: z.boolean().optional(),
    autoPostMarketReview: z.boolean().optional()
  })
  .strict()

export const sendRedactedBriefWebhookSchema = z.object({
  title: z.string().trim().min(1).max(200),
  asOfDate: isoDateSchema.optional(),
  marketRegime: z.string().trim().max(160).optional(),
  tickers: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
  marketTags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  signalDirection: z.union([z.enum(DECISION_SIGNAL_ACTIONS), z.literal('neutral')]).nullable().optional(),
  confidence: z.enum(['high', 'medium', 'low']).nullable().optional(),
  conclusion: z.string().trim().min(1).max(1000)
})

// ---------------------------------------------------------------------------
// v1.9.1 Dual-Broker Live API & Plan A Mandatory 2-Step Trade Approval Schemas
// ---------------------------------------------------------------------------

export const brokerLiveProviderSchema = z.enum(BROKER_LIVE_PROVIDER_IDS)

export const updateIbkrGatewayConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    baseUrl: z.string().trim().min(1).max(256).optional(),
    allowSelfSignedLoopbackTls: z.boolean().optional(),
    defaultAccountId: z.string().trim().max(64).nullable().optional()
  })
  .strict()

export const testIbkrGatewayConnectionSchema = z
  .object({
    baseUrl: z.string().trim().min(1).max(256).optional()
  })
  .strict()
  .optional()

export const getBrokerLiveSnapshotSchema = z
  .object({
    providers: z.array(brokerLiveProviderSchema).min(1).max(2).optional(),
    includeLocalLedgerDiff: z.boolean().optional(),
    forceRefresh: z.boolean().optional()
  })
  .strict()
  .optional()

export const getBrokerLiveQuotesSchema = z
  .object({
    provider: brokerLiveProviderSchema,
    symbols: z.array(z.string().trim().min(1).max(32)).min(1).max(50)
  })
  .strict()

export const getBrokerOptionChainSchema = z
  .object({
    provider: brokerLiveProviderSchema,
    symbol: z.string().trim().min(1).max(32),
    contractType: z.enum(['ALL', 'CALL', 'PUT']).optional(),
    strikeCount: z.number().int().min(1).max(20).optional(),
    fromDate: isoDateSchema.optional(),
    toDate: isoDateSchema.optional()
  })
  .strict()

export const brokerOrderIntentSchema = z
  .object({
    provider: brokerLiveProviderSchema,
    accountId: z.string().trim().min(1).max(128),
    action: z.string().trim().min(1).max(40),
    orderId: z.string().trim().max(128).nullable().optional(),
    symbol: z.string().trim().min(1).max(32),
    conid: z.string().trim().max(64).nullable().optional(),
    side: z.enum(BROKER_LIVE_ORDER_SIDES).optional(),
    quantity: z.number().finite().positive().optional(),
    orderType: z.enum(BROKER_LIVE_ORDER_TYPES).optional(),
    limitPrice: z.number().finite().positive().nullable().optional(),
    stopPrice: z.number().finite().positive().nullable().optional(),
    tif: z.enum(BROKER_LIVE_ORDER_TIFS).optional(),
    currency: currencySchema.optional(),
    reason: z.string().trim().max(300).nullable().optional()
  })
  .strict()

export const requestLiveTradeApprovalSchema = z
  .object({
    intent: brokerOrderIntentSchema,
    source: z.enum(BROKER_TRADE_SOURCES).optional()
  })
  .strict()

export const resolveLiveTradeApprovalSchema = z
  .object({
    approvalId: z.string().trim().min(1).max(128),
    nonce: z.string().trim().min(1).max(256),
    decision: z.enum(['approve', 'reject']),
    humanConfirmedCheckbox: z.boolean(),
    expectedDigest: z.string().trim().max(128).optional(),
    rejectReason: z.string().trim().max(300).nullable().optional()
  })
  .strict()

export const resolveIbkrOrderReplySchema = z
  .object({
    approvalId: z.string().trim().min(1).max(128),
    replyId: z.string().trim().min(1).max(128),
    nonce: z.string().trim().min(1).max(256),
    decision: z.enum(['confirm', 'decline']),
    humanConfirmedCheckbox: z.boolean()
  })
  .strict()

export const listBrokerLiveAuditSchema = z
  .object({
    limit: z.number().int().min(1).max(500).optional(),
    provider: brokerLiveProviderSchema.optional()
  })
  .strict()
  .optional()

export const brokerPriceHistoryIntervalSchema = z.enum(BROKER_PRICE_HISTORY_INTERVALS)

export const getBrokerPriceHistorySchema = z
  .object({
    provider: brokerLiveProviderSchema,
    symbol: z.string().trim().min(1).max(32),
    interval: brokerPriceHistoryIntervalSchema,
    range: z.string().trim().min(1).max(16).optional(),
    includeExtendedHours: z.boolean().optional()
  })
  .strict()

export const updateBrokerReadOnlyLockSchema = z
  .object({
    readOnlyLock: z.boolean(),
    confirmPhrase: z.string().trim().max(64).nullable().optional(),
    liveTradingBetaEnabled: z.boolean().optional(),
    acknowledgePendingCheckId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .refine((v) => v.toLowerCase() !== 'all', 'Bulk acknowledgement is not permitted')
      .nullable()
      .optional()
  })
  .strict()

export const updateBrokerReadableScopesSchema = z
  .object({
    preset: z.enum(BROKER_READABLE_SCOPES_PRESETS).optional(),
    schwab: z
      .object({
        accountsAndBalances: z.boolean().optional(),
        positions: z.boolean().optional(),
        orders: z.boolean().optional(),
        transactions: z.boolean().optional(),
        quotes: z.boolean().optional(),
        priceHistory: z.boolean().optional(),
        optionChains: z.boolean().optional(),
        movers: z.boolean().optional(),
        marketHours: z.boolean().optional(),
        instrumentsAndFundamentals: z.boolean().optional()
      })
      .strict()
      .optional(),
    ibkrGateway: z
      .object({
        accountsAndBalances: z.boolean().optional(),
        positions: z.boolean().optional(),
        orders: z.boolean().optional(),
        executionsAndTrades: z.boolean().optional(),
        quotes: z.boolean().optional(),
        priceHistory: z.boolean().optional(),
        contractInfo: z.boolean().optional(),
        fyiNotifications: z.boolean().optional()
      })
      .strict()
      .optional(),
    ibkrFlex: z
      .object({
        openPositions: z.boolean().optional(),
        trades: z.boolean().optional(),
        cashTransactions: z.boolean().optional(),
        corporateActions: z.boolean().optional(),
        accountSummary: z.boolean().optional()
      })
      .strict()
      .optional()
  })
  .strict()

export const fetchBrokerReadableFeedSchema = z
  .object({
    provider: brokerLiveProviderSchema,
    symbol: z.string().trim().min(1).max(32).optional(),
    moverIndex: z.enum(SCHWAB_MOVER_INDICES).optional()
  })
  .strict()

export const translateIntelItemsSchema = z
  .object({
    targetLocale: z.enum(['zh-CN', 'en']),
    items: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(160),
            title: z.string().max(1000),
            summary: z.string().max(4000).optional()
          })
          .strict()
      )
      .max(200)
  })
  .strict()

// v1.9.2 Mobile Companion Sync & SQLite Maintenance Schemas
export const publishMobileProjectionSchema = z
  .object({
    passphrase: z.string().max(256).optional()
  })
  .strict()
  .optional()

export const scanMobileDraftInboxSchema = z
  .object({
    passphrase: z.string().max(256).optional()
  })
  .strict()
  .optional()

export const commitMobileDraftInboxSchema = z
  .object({
    draftIds: z.array(z.string().trim().min(1).max(128)).min(1).max(100),
    passphrase: z.string().max(256).optional(),
    defaultAccountId: z.string().trim().min(1).max(128).optional()
  })
  .strict()

export const dismissMobileDraftInboxSchema = z
  .object({
    draftId: z.string().trim().min(1).max(128),
    fileName: z.string().trim().min(1).max(256).optional()
  })
  .strict()

// v1.9.5 LAN Wi-Fi Sync, Transfer Matching, Portable ZIP Export, Custom CSV Mappings, Health Center & Time Machine
export const startLanSyncSchema = z
  .object({
    port: z.number().int().min(1024).max(65535).optional(),
    bindHost: z.string().trim().min(1).max(64).optional(),
    idleTimeoutMs: z.number().int().min(10_000).max(60 * 60 * 1000).optional()
  })
  .strict()
  .optional()

export const scanUnmatchedTransfersSchema = z
  .object({
    maxDayGap: z.number().int().min(0).max(14).optional()
  })
  .strict()
  .optional()

export const linkTransferPairsSchema = z
  .object({
    pairs: z
      .array(
        z
          .object({
            outflowEventId: idSchema,
            inflowEventId: idSchema,
            note: z.string().trim().max(300).nullable().optional()
          })
          .strict()
      )
      .min(1)
      .max(100)
  })
  .strict()

export const exportPortableDataBundleSchema = z
  .object({
    outputPath: z.string().trim().min(1).max(1024).optional()
  })
  .strict()
  .optional()

export const saveCustomCsvMappingSchema = z
  .object({
    id: idSchema.optional(),
    name: z.string().trim().min(1).max(80),
    mapping: csvColumnMappingSchema.partial(),
    feeHandling: importFeeHandlingSchema.optional().default('source_included'),
    defaultCurrency: currencySchema.optional().default('CNY')
  })
  .strict()

export const deleteCustomCsvMappingSchema = z
  .object({
    id: idSchema
  })
  .strict()

export const healthIssueIdSchema = z
  .object({
    issueId: z.string().trim().min(1).max(160)
  })
  .strict()

export const getHoldingsAsOfDateSchema = z
  .object({
    asOfDate: isoDateSchema,
    scope: viewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(120).optional()
  })
  .strict()

export const getMarketRadarSnapshotSchema = z
  .object({
    sessionMode: z.enum(['current', 'last_close']).optional(),
    monthlyMatrixSymbol: z.enum(['^NDX', '^XNDX', '^GSPC', 'QQQ']).optional(),
    forceRefresh: z.boolean().optional(),
    locale: z.enum(['zh-CN', 'en']).optional()
  })
  .strict()
  .optional()

export const saveManualFundDisclosureSchema = z
  .object({
    fundCode: z.string().trim().min(1).max(32),
    fundName: z.string().trim().min(1).max(160).optional(),
    disclosureDate: isoDateSchema,
    holdings: z
      .array(
        z
          .object({
            underlyingSymbol: z.string().trim().min(1).max(32),
            underlyingName: z.string().trim().min(1).max(160),
            weightBps: z.number().int().min(1).max(10_000),
            market: marketSchema.nullable().optional(),
            sector: z.string().trim().max(80).optional(),
            region: z.string().trim().max(80).optional()
          })
          .strict()
      )
      .min(1)
      .max(30)
  })
  .strict()

// Round 7: Safe Maintenance Repo Schemas
export const editHoldingPositionSchema = z
  .object({
    assetId: idSchema,
    accountId: idSchema.optional(),
    targetSharesScaled: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    avgCostScaled: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    name: z.string().trim().min(1).max(160).optional(),
    moveAccountId: idSchema.optional(),
    note: z.string().trim().max(400).optional(),
    asOfDate: isoDateSchema.optional()
  })
  .strict()

export const deleteHoldingPositionSchema = z
  .object({
    assetId: idSchema,
    mode: z.enum(['close_out', 'purge_all']),
    closePriceScaled: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    date: isoDateSchema.optional(),
    note: z.string().trim().max(400).optional()
  })
  .strict()

export const clearAllLedgerHistorySchema = z
  .object({
    keepAccounts: z.boolean(),
    reason: z.string().trim().max(300).optional()
  })
  .strict()

export const deleteAccountCascadeSchema = z
  .object({
    accountId: idSchema,
    mode: z.enum(['archive', 'hard_delete'])
  })
  .strict()

export const saveManualQuoteOverrideSchema = z
  .object({
    symbol: z.string().trim().min(1).max(32),
    market: marketSchema.optional(),
    priceScaled: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    currency: currencySchema,
    asOfDate: isoDateSchema.optional(),
    priceUnit: priceUnitSchema.optional()
  })
  .strict()

export const recordCreditCardActivitySchema = z
  .object({
    accountId: idSchema,
    kind: z.enum(['charge', 'repayment']),
    amountMinor: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    currency: currencySchema,
    fromCashAccountId: idSchema.optional(),
    date: isoDateSchema,
    note: z.string().trim().max(400).optional(),
    statementId: idSchema.optional()
  })
  .strict()

// Round 7: EXE Agent Feature Config & Opt-In Handlers Schemas
export const agentFeatureToggleMapPartialSchema = z
  .object({
    newsDigestAndTranslate: z.boolean().optional(),
    disclosuresSynthesis: z.boolean().optional(),
    top50EarningsBrief: z.boolean().optional(),
    nlBookkeepingAndStatementFallback: z.boolean().optional(),
    rebalanceAndXrayCoach: z.boolean().optional(),
    customStrategyDslGenerator: z.boolean().optional(),
    dataHealthRootCauseDiagnosis: z.boolean().optional(),
    morningBriefSynthesis: z.boolean().optional(),
    dossierAndDecisionWorkbench: z.boolean().optional()
  })
  .strict()

export const setAgentFeatureConfigSchema = z
  .object({
    enhancementsEnabled: z.boolean().optional(),
    onboardingPrompted: z.boolean().optional(),
    toggles: agentFeatureToggleMapPartialSchema.optional()
  })
  .strict()

export const agentSummarizeFlashNews48hSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            title: z.string().trim().min(1).max(300),
            summary: z.string().trim().max(600).nullable().optional(),
            publishedAt: z.string().trim().max(64).nullable().optional(),
            source: z.string().trim().max(64).nullable().optional(),
            tickers: z.array(z.string().trim().min(1).max(20)).max(20).optional()
          })
          .strict()
      )
      .max(120),
    focusTickers: z.array(z.string().trim().min(1).max(20)).max(30).optional(),
    locale: z.enum(['zh-CN', 'en']).optional()
  })
  .strict()

export const agentAnalyzeDisclosureSchema = z
  .object({
    filingKind: z.enum(['13f', 'form4', 'congress_ptr', 'other']),
    entityName: z.string().trim().min(1).max(160),
    filingDate: z.string().trim().max(32).nullable().optional(),
    tickers: z.array(z.string().trim().min(1).max(20)).max(30).optional(),
    publicExcerptText: z.string().trim().min(1).max(12_000),
    locale: z.enum(['zh-CN', 'en']).optional()
  })
  .strict()

export const agentGenerateTop50EarningsBriefSchema = z
  .object({
    entries: z
      .array(
        z
          .object({
            symbol: z.string().trim().min(1).max(20),
            name: z.string().trim().min(1).max(160),
            marketCapRank: z.number().int().min(1).max(500).optional(),
            nextEarningsDate: z.string().trim().max(32).nullable(),
            dateStatus: z.enum(['confirmed', 'estimated', 'pending_announcement']),
            lastReportDate: z.string().trim().max(32).nullable().optional(),
            fiscalQuarter: z.string().trim().max(48).nullable().optional(),
            epsForecast: z.string().trim().max(48).nullable().optional()
          })
          .strict()
      )
      .max(100),
    focusTickers: z.array(z.string().trim().min(1).max(20)).max(30).optional(),
    locale: z.enum(['zh-CN', 'en']).optional()
  })
  .strict()

export const agentParseComplexBookkeepingSchema = z
  .object({
    rawText: z.string().trim().min(1).max(6000),
    defaultCurrency: currencySchema.optional(),
    defaultDate: isoDateSchema.optional()
  })
  .strict()

export const agentCoachRebalancePlanSchema = z
  .object({
    privacyMode: z.literal('privacy_ratio_only').optional(),
    driftThresholdBps: z.number().int().min(50).max(5000).optional(),
    allocations: z
      .array(
        z
          .object({
            bucketKey: z.string().trim().min(1).max(80),
            label: z.string().trim().min(1).max(120),
            currentWeightBps: z.number().int().min(0).max(10_000),
            targetWeightBps: z.number().int().min(0).max(10_000),
            driftBps: z.number().int().min(-10_000).max(10_000)
          })
          .strict()
      )
      .min(1)
      .max(40),
    riskHighlights: z.array(z.string().trim().min(1).max(200)).max(12).optional(),
    locale: z.enum(['zh-CN', 'en']).optional()
  })
  .strict()

export const agentGenerateCustomStrategyDslSchema = z
  .object({
    prompt: z.string().trim().min(3).max(1500),
    preferredCategory: z
      .enum(['trend', 'mean_reversion', 'breakout', 'fundamental', 'portfolio'])
      .optional(),
    locale: z.enum(['zh-CN', 'en']).optional()
  })
  .strict()

export const agentDiagnoseDataHealthSchema = z
  .object({
    issues: z
      .array(
        z
          .object({
            code: z.string().trim().min(1).max(64),
            symbol: z.string().trim().max(32).nullable().optional(),
            market: z.string().trim().max(32).nullable().optional(),
            severity: z.enum(['error', 'warning', 'info'])
          })
          .strict()
      )
      .max(60),
    locale: z.enum(['zh-CN', 'en']).optional()
  })
  .strict()

export * from './round5Contracts'
