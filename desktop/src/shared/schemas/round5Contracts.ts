// Round 5 (Batches 1-5) Canonical Zod Data Contracts for Gildstep.
// Pure schema definitions covering:
// - Unified Data Credibility metadata (`CONFIRMED | REALTIME_ESTIMATE | DELAYED | CACHED | PARTIAL | UNAVAILABLE`)
// - Independent per-field QDII Quota rows (never mapping unknown limits to "unlimited")
// - Real public Market Calendar events (with verification state & timed UTC bounds)
// - Prediction Markets (Polymarket public read-only contracts)
// - Public Social Sentiment posts & summaries
// - Unified 13F / Form 4 / Congress PTR Directories, Subscriptions & Disclosure Inbox
// - Recurring SIP / DCA Auto-Post plans (`DAILY_TRADING_DAY`, `autoPostOnNav`, `lastSettledNavDate`)
// - Market Alert Hysteresis rules (band, cooldown, quiet hours)
// - Daily Brief records, UI Customization preferences, Valuation Snapshots & Calibration models
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { z } from 'zod'
import { CURRENCIES, MARKETS } from '../types/domain'
import { DATA_QUALITY_LEVELS } from '../engine/dataCredibility'

const isoDateRe = /^\d{4}-\d{2}-\d{2}$/
const r5IsoDateSchema = z.string().regex(isoDateRe, 'Expected YYYY-MM-DD')
const r5IsoTimestampSchema = z.string().trim().min(10).max(64)
const r5CurrencySchema = z.enum(CURRENCIES)
const r5MarketSchema = z.enum(MARKETS)

// ---------------------------------------------------------------------------
// 1. Unified Data Credibility
// ---------------------------------------------------------------------------

export const dataQualityLevelSchema = z.enum(DATA_QUALITY_LEVELS)

export const dataCredibilityMetadataSchema = z
  .object({
    source: z.string().trim().min(1).max(120),
    sourceUrl: z.string().trim().url().max(1024).nullable().optional(),
    observedAt: r5IsoTimestampSchema.nullable().optional(),
    publishedAt: r5IsoTimestampSchema.nullable().optional(),
    fetchedAt: r5IsoTimestampSchema.nullable().optional(),
    effectiveDate: r5IsoDateSchema.nullable().optional(),
    firstAvailableAt: r5IsoTimestampSchema.nullable().optional(),
    dataQuality: dataQualityLevelSchema,
    coverageBps: z.number().int().min(0).max(10_000).nullable().optional(),
    currency: r5CurrencySchema.nullable().optional(),
    methodology: z.string().trim().max(160).nullable().optional(),
    modelVersion: z.string().trim().max(64).nullable().optional(),
    unavailableReasonCode: z.string().trim().max(80).nullable().optional(),
    unavailableReasonZh: z.string().trim().max(400).nullable().optional(),
    unavailableReasonEn: z.string().trim().max(400).nullable().optional()
  })
  .strict()

export type DataCredibilityMetadataSchemaValue = z.infer<typeof dataCredibilityMetadataSchema>

// ---------------------------------------------------------------------------
// 2. Honest Independent Per-Field QDII Quota Row (P0-05)
// ---------------------------------------------------------------------------

export const quotaPurchaseStatusSchema = z.enum([
  'open_unlimited_verified',
  'open_limit_unverified',
  'limited',
  'suspended',
  'unknown'
])

export const quotaFieldStateSchema = <T extends z.ZodTypeAny>(valueSchema: T) =>
  z
    .object({
      value: valueSchema.nullable(),
      quality: dataQualityLevelSchema,
      verifiedAt: r5IsoTimestampSchema.nullable().optional(),
      source: z.string().trim().max(120).nullable().optional()
    })
    .strict()

export const independentQdiiQuotaRowSchema = z
  .object({
    fundCode: z.string().trim().min(1).max(32),
    fundNameZh: z.string().trim().min(1).max(160),
    fundNameEn: z.string().trim().min(1).max(160),
    fundCompanyZh: z.string().trim().max(120).optional(),
    fundCompanyEn: z.string().trim().max(120).optional(),
    category: z.enum(['nasdaq100', 'sp500', 'tech', 'global', 'gold']),
    currency: z.enum(['CNY', 'USD']),
    /** Strictly independent field states: unknown daily limit NEVER converts to unlimited! */
    statusField: quotaFieldStateSchema(quotaPurchaseStatusSchema),
    dailyLimitMinorField: quotaFieldStateSchema(z.number().int().min(0)),
    ytdReturnBpsField: quotaFieldStateSchema(z.number().int().min(-100_000).max(1_000_000)),
    oneYearReturnBpsField: quotaFieldStateSchema(z.number().int().min(-100_000).max(1_000_000)),
    limitNoticeZh: z.string().trim().max(300).nullable().optional(),
    limitNoticeEn: z.string().trim().max(300).nullable().optional(),
    credibility: dataCredibilityMetadataSchema
  })
  .strict()

export type IndependentQdiiQuotaRow = z.infer<typeof independentQdiiQuotaRowSchema>

// ---------------------------------------------------------------------------
// 3. Real Public Market Calendar Events (P0-03)
// ---------------------------------------------------------------------------

export const realCalendarEventKindSchema = z.enum([
  'MACRO_FOMC',
  'MACRO_CPI',
  'MACRO_NFP',
  'MACRO_GDP',
  'MACRO_CENTRAL_BANK',
  'EARNINGS',
  'DIVIDEND',
  'HOLIDAY',
  'OTHER'
])

export const calendarVerificationStateSchema = z.enum(['confirmed', 'estimated', 'unverified'])

export const realCalendarEventSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    kind: realCalendarEventKindSchema,
    verificationState: calendarVerificationStateSchema,
    /** Explicit ICS / OS calendar export eligibility: strictly false when unverified! */
    isIcsEligible: z.boolean(),
    dateIso: r5IsoDateSchema,
    startUtcIso: r5IsoTimestampSchema.nullable().optional(),
    endUtcIso: r5IsoTimestampSchema.nullable().optional(),
    symbol: z.string().trim().max(32).nullable().optional(),
    market: r5MarketSchema.nullable().optional(),
    titleZh: z.string().trim().min(1).max(300),
    titleEn: z.string().trim().min(1).max(300),
    descriptionZh: z.string().trim().max(1000).nullable().optional(),
    descriptionEn: z.string().trim().max(1000).nullable().optional(),
    importance: z.enum(['high', 'medium', 'low']).default('medium'),
    credibility: dataCredibilityMetadataSchema
  })
  .strict()

export type RealCalendarEventRecord = z.infer<typeof realCalendarEventSchema>

// ---------------------------------------------------------------------------
// 4. Prediction Markets (Polymarket Public Read-Only)
// ---------------------------------------------------------------------------

export const predictionMarketOutcomeSchema = z
  .object({
    label: z.string().trim().min(1).max(160),
    probabilityBps: z.number().int().min(0).max(10_000),
    priceUsd: z.number().min(0).max(1).nullable().optional()
  })
  .strict()

export const predictionMarketContractSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    slug: z.string().trim().min(1).max(200),
    questionZh: z.string().trim().min(1).max(400),
    questionEn: z.string().trim().min(1).max(400),
    category: z.enum(['macro_rates', 'inflation', 'geopolitics', 'earnings_tech', 'crypto', 'other']),
    outcomes: z.array(predictionMarketOutcomeSchema).min(2).max(12),
    volume24hUsd: z.number().min(0).nullable().optional(),
    totalVolumeUsd: z.number().min(0).nullable().optional(),
    liquidityUsd: z.number().min(0).nullable().optional(),
    endDateIso: r5IsoTimestampSchema.nullable().optional(),
    marketUrl: z.string().trim().url().max(1024),
    credibility: dataCredibilityMetadataSchema
  })
  .strict()

export const predictionMarketSnapshotSchema = z
  .object({
    contracts: z.array(predictionMarketContractSchema).max(100),
    credibility: dataCredibilityMetadataSchema
  })
  .strict()

export type PredictionMarketContract = z.infer<typeof predictionMarketContractSchema>
export type PredictionMarketSnapshot = z.infer<typeof predictionMarketSnapshotSchema>

// ---------------------------------------------------------------------------
// 5. Public Social Sentiment
// ---------------------------------------------------------------------------

export const socialSentimentPolaritySchema = z.enum(['bullish', 'bearish', 'neutral'])

export const socialSentimentPostSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    platform: z.string().trim().min(1).max(64),
    authorHandle: z.string().trim().min(1).max(120),
    symbols: z.array(z.string().trim().min(1).max(32)).max(20),
    title: z.string().trim().min(1).max(500),
    excerpt: z.string().trim().max(1500).nullable().optional(),
    polarity: socialSentimentPolaritySchema,
    engagementScore: z.number().int().min(0).nullable().optional(),
    publishedAt: r5IsoTimestampSchema,
    sourceUrl: z.string().trim().url().max(1024),
    credibility: dataCredibilityMetadataSchema
  })
  .strict()

export const socialSentimentSummarySchema = z
  .object({
    symbol: z.string().trim().min(1).max(32),
    sampleSize: z.number().int().min(0),
    bullishRatioBps: z.number().int().min(0).max(10_000).nullable(),
    bearishRatioBps: z.number().int().min(0).max(10_000).nullable(),
    neutralRatioBps: z.number().int().min(0).max(10_000).nullable(),
    posts: z.array(socialSentimentPostSchema).max(50),
    credibility: dataCredibilityMetadataSchema
  })
  .strict()

export type SocialSentimentPost = z.infer<typeof socialSentimentPostSchema>
export type SocialSentimentSummary = z.infer<typeof socialSentimentSummarySchema>

// ---------------------------------------------------------------------------
// 6. 13F / Form 4 / Congress PTR Directories, Subscriptions & Disclosure Inbox
// ---------------------------------------------------------------------------

export const disclosureEntityKindSchema = z.enum(['institution_13f', 'congress_ptr', 'insider_form4'])

export const disclosureDirectoryEntrySchema = z
  .object({
    entityId: z.string().trim().min(1).max(128),
    entityKind: disclosureEntityKindSchema,
    displayNameZh: z.string().trim().min(1).max(200),
    displayNameEn: z.string().trim().min(1).max(200),
    externalIdentifier: z.string().trim().max(64).nullable().optional(), // CIK / bioguideId / insider CIK
    subtitleZh: z.string().trim().max(240).nullable().optional(),
    subtitleEn: z.string().trim().max(240).nullable().optional(),
    latestFilingDate: r5IsoDateSchema.nullable().optional(),
    credibility: dataCredibilityMetadataSchema
  })
  .strict()

export const disclosureSubscriptionSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    entityKind: disclosureEntityKindSchema,
    entityId: z.string().trim().min(1).max(128),
    displayName: z.string().trim().min(1).max(200),
    externalIdentifier: z.string().trim().max(64).nullable().optional(),
    notifyOnNewFiling: z.boolean().default(true),
    createdAt: r5IsoTimestampSchema,
    updatedAt: r5IsoTimestampSchema
  })
  .strict()

export const disclosureInboxItemSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    subscriptionId: z.string().trim().max(128).nullable().optional(),
    entityKind: disclosureEntityKindSchema,
    entityId: z.string().trim().min(1).max(128),
    symbol: z.string().trim().max(32).nullable().optional(),
    titleZh: z.string().trim().min(1).max(400),
    titleEn: z.string().trim().min(1).max(400),
    summaryZh: z.string().trim().max(1200).nullable().optional(),
    summaryEn: z.string().trim().max(1200).nullable().optional(),
    filingDate: r5IsoDateSchema,
    disclosedAt: r5IsoTimestampSchema,
    sourceUrl: z.string().trim().url().max(1024).nullable().optional(),
    isRead: z.boolean().default(false),
    isPortfolioRelated: z.boolean().default(false),
    payloadJson: z.string().max(65_536).default('{}'),
    createdAt: r5IsoTimestampSchema
  })
  .strict()

export type DisclosureDirectoryEntry = z.infer<typeof disclosureDirectoryEntrySchema>
export type DisclosureSubscriptionRecord = z.infer<typeof disclosureSubscriptionSchema>
export type DisclosureInboxItemRecord = z.infer<typeof disclosureInboxItemSchema>

// ---------------------------------------------------------------------------
// 7. Recurring SIP / DCA Auto-Post Plan Contract
// ---------------------------------------------------------------------------

export const recurringPlanFrequencySchema = z.enum([
  'DAILY_TRADING_DAY',
  'weekly',
  'biweekly',
  'monthly'
])

export const recurringPlanHistoryEntrySchema = z
  .object({
    executedDate: r5IsoDateSchema,
    settledNavDate: r5IsoDateSchema.nullable().optional(),
    amountMinor: z.number().int().positive(),
    status: z.enum(['posted', 'skipped', 'failed']),
    ledgerEventId: z.string().trim().max(128).nullable().optional(),
    note: z.string().trim().max(300).nullable().optional()
  })
  .strict()

export const recurringSipPlanSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    assetId: z.string().trim().min(1).max(128),
    accountId: z.string().trim().min(1).max(128),
    amountMinor: z.number().int().positive(),
    currency: r5CurrencySchema,
    frequency: recurringPlanFrequencySchema,
    dayOfPeriod: z.number().int().min(1).max(31).default(1),
    nextRunDate: r5IsoDateSchema,
    active: z.boolean().default(true),
    autoPostOnNav: z.boolean().default(false),
    lastSettledNavDate: r5IsoDateSchema.nullable().optional(),
    planHistory: z.array(recurringPlanHistoryEntrySchema).max(500).default([]),
    note: z.string().trim().max(300).nullable().optional(),
    lastExecutedAt: r5IsoTimestampSchema.nullable().optional(),
    createdAt: r5IsoTimestampSchema,
    updatedAt: r5IsoTimestampSchema
  })
  .strict()

export type RecurringSipPlanRecord = z.infer<typeof recurringSipPlanSchema>

// ---------------------------------------------------------------------------
// 8. Market Alert Hysteresis Rules (Anti-Flap)
// ---------------------------------------------------------------------------

export const marketAlertRuleTypeSchema = z.enum([
  'price_above',
  'price_below',
  'intraday_change_above_bps',
  'intraday_change_below_bps',
  'drawdown_from_peak_bps',
  'qdii_quota_status_change',
  'fear_greed_threshold'
])

export const alertHysteresisRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    symbol: z.string().trim().min(1).max(32),
    market: r5MarketSchema.nullable().optional(),
    ruleType: marketAlertRuleTypeSchema,
    /** Trigger threshold (scaled by PRICE_SCALE for price rules, or integer bps/score for ratio rules). */
    triggerThreshold: z.number().int(),
    /** Reset hysteresis band width (must move back across trigger +/- band before re-arming). */
    hysteresisBand: z.number().int().min(0).default(0),
    /** Minimum cooldown in minutes between repeated triggers. */
    cooldownMinutes: z.number().int().min(0).max(10_080).default(60),
    /** Optional local quiet hours window in HH:MM format (e.g. '23:00' -> '07:00'). */
    quietHoursStart: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    quietHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    armedState: z.enum(['armed', 'triggered_waiting_reset', 'paused']).default('armed'),
    enabled: z.boolean().default(true),
    lastTriggeredAt: r5IsoTimestampSchema.nullable().optional(),
    lastEvaluatedValue: z.number().int().nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
    createdAt: r5IsoTimestampSchema,
    updatedAt: r5IsoTimestampSchema
  })
  .strict()

export type AlertHysteresisRuleRecord = z.infer<typeof alertHysteresisRuleSchema>

// ---------------------------------------------------------------------------
// 9. Daily Brief Record & UI Customization Preferences
// ---------------------------------------------------------------------------

export const dailyBriefSectionSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    titleZh: z.string().trim().min(1).max(160),
    titleEn: z.string().trim().min(1).max(160),
    summaryZh: z.string().trim().max(2000),
    summaryEn: z.string().trim().max(2000),
    dataQuality: dataQualityLevelSchema
  })
  .strict()

export const dailyBriefRecordSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    briefDate: r5IsoDateSchema,
    locale: z.enum(['zh-CN', 'en']),
    headlineZh: z.string().trim().min(1).max(300),
    headlineEn: z.string().trim().min(1).max(300),
    sections: z.array(dailyBriefSectionSchema).max(20),
    credibility: dataCredibilityMetadataSchema,
    generatedAt: r5IsoTimestampSchema
  })
  .strict()

export const uiCustomizationPreferencesSchema = z
  .object({
    homeCardOrder: z.array(z.string().trim().min(1).max(64)).max(30).default([]),
    hiddenHomeCards: z.array(z.string().trim().min(1).max(64)).max(30).default([]),
    pinnedMarketModules: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
    compactDensity: z.boolean().default(false),
    colorConvention: z.enum(['cn_red_up', 'us_green_up']).default('cn_red_up'),
    defaultMarketRadarTab: z.string().trim().max(64).default('overview_heatmap')
  })
  .strict()

export type DailyBriefRecord = z.infer<typeof dailyBriefRecordSchema>
export type UiCustomizationPreferences = z.infer<typeof uiCustomizationPreferencesSchema>

// ---------------------------------------------------------------------------
// 10. Valuation Snapshots, Calibrations & Market Watchlist Persistence Schemas
// ---------------------------------------------------------------------------

export const valuationSnapshotRecordSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    fundCode: z.string().trim().min(1).max(32),
    shareClass: z.string().trim().min(1).max(32).default('DEFAULT'),
    tradeDate: r5IsoDateSchema,
    session: z.enum(['pre_market', 'intraday', 'after_hours', 'overnight', 'close_estimate']),
    observedAt: r5IsoTimestampSchema,
    estimatedNavScaled: z.number().int().min(0).nullable(),
    estimatedChangeBps: z.number().int().nullable(),
    officialNavScaled: z.number().int().min(0).nullable().optional(),
    officialChangeBps: z.number().int().nullable().optional(),
    officialPublishedAt: r5IsoTimestampSchema.nullable().optional(),
    fxToBaseMicros: z.number().int().positive().nullable().optional(),
    fxChangeBps: z.number().int().nullable().optional(),
    coverageBps: z.number().int().min(0).max(10_000).default(0),
    dataQuality: dataQualityLevelSchema,
    modelVersion: z.string().trim().min(1).max(64),
    credibilityJson: z.string().max(32_768).default('{}'),
    createdAt: r5IsoTimestampSchema
  })
  .strict()

export const estimateCalibrationRecordSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    fundCode: z.string().trim().min(1).max(32),
    shareClass: z.string().trim().min(1).max(32).default('DEFAULT'),
    sampleCount: z.number().int().min(0),
    eligibleForCalibration: z.boolean(),
    signedBiasBps: z.number().int().nullable(),
    maeBps: z.number().int().min(0).nullable(),
    mae20dBps: z.number().int().min(0).nullable(),
    mae60dBps: z.number().int().min(0).nullable(),
    within50BpsHitRatePct: z.number().min(0).max(100).nullable(),
    recommendedShiftBps: z.number().int().min(-150).max(150),
    errorTrend: z.enum(['improving', 'stable', 'worsening', 'insufficient_data']),
    modelVersion: z.string().trim().min(1).max(64),
    updatedAt: r5IsoTimestampSchema
  })
  .strict()

export const marketWatchlistItemSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    listKind: z.enum(['watchlist', 'comparison', 'radar_pin']).default('watchlist'),
    symbol: z.string().trim().min(1).max(32),
    market: r5MarketSchema,
    displayName: z.string().trim().min(1).max(160),
    currency: r5CurrencySchema,
    sortOrder: z.number().int().min(0).default(0),
    tags: z.array(z.string().trim().min(1).max(40)).max(16).default([]),
    note: z.string().trim().max(400).nullable().optional(),
    createdAt: r5IsoTimestampSchema,
    updatedAt: r5IsoTimestampSchema
  })
  .strict()

export type ValuationSnapshotPersistedRecord = z.infer<typeof valuationSnapshotRecordSchema>
export type EstimateCalibrationPersistedRecord = z.infer<typeof estimateCalibrationRecordSchema>
export type MarketWatchlistPersistedRecord = z.infer<typeof marketWatchlistItemSchema>
