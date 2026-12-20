// Round 5/6 Main-Process IPC Registrar (`round5:*` channels).
// Strictly validates every payload via Zod, routes all network access through `MarketQuotePolicy`
// or `MarketIntelPolicy`, enforces allowlisted `https://` public URLs on `round5:openPublicUrl`,
// removes Social Sentiment completely (with one-time legacy preference cleanup), and uses ONLY
// modular repositories (ZERO edits to `portfolioRepo.ts`).

import { z } from 'zod'
import { getAppLocale } from '../../shared/i18n/core'
import {
  CURRENCIES,
  MARKETS,
  MARKET_DATA_SOURCE_PREFERENCES,
  type MarketDataSourcePreference
} from '../../shared/types/domain'
import {
  DATA_QUALITY_LEVELS,
  combineDataQuality,
  createCredibilityMetadata,
  createUnavailableCredibility
} from '../../shared/engine/dataCredibility'
import { EXPANDED_QDII_FUND_CATALOG } from '../../shared/engine/marketIntelligencePack'
import {
  MIN_CALIBRATION_CONFIRMED_SAMPLES,
  evaluateCalibrationModel
} from '../../shared/engine/valuationCalibrationEngine'
import {
  independentQdiiQuotaRowSchema,
  marketAlertRuleTypeSchema,
  recurringPlanFrequencySchema,
  uiCustomizationPreferencesSchema
} from '../../shared/schemas/round5Contracts'
import {
  ROUND5_IPC_CHANNELS,
  type CalibrationDiagnosticsResult,
  type ExtendedUiCustomizationPreferences
} from '../../shared/schemas/round5PreloadTypes'
import type { SqliteEngine } from '../db/engine'
import { runAtomicWrite, type DomainRepositories, type RepositoryWriteGate } from '../db/repositories'
import { EstimateCalibrationRepository } from '../db/repositories/estimateCalibrationRepo'
import { FundDisclosureRepository } from '../db/repositories/fundDisclosureRepo'
import { MarketAlertsRepository } from '../db/repositories/marketAlertsRepo'
import { MarketWatchlistRepository } from '../db/repositories/marketWatchlistRepo'
import { PortfolioRiskRepository } from '../db/repositories/portfolioRiskRepo'
import { RecurringInvestmentRepository } from '../db/repositories/recurringInvestmentRepo'
import { ValuationHistoryRepository } from '../db/repositories/valuationHistoryRepo'
import { GuardIpcError, type SecurityGuard } from '../security/guard'
import type {
  DisclosureDirectoryService,
  Flagship13fInstitutionEntry,
  ObservedFilingNotice
} from '../services/intel/disclosureDirectoryService'
import type { PredictionMarketService } from '../services/intel/predictionMarketService'
import type {
  CalendarFundOwnershipInput,
  RealCalendarService
} from '../services/intel/realCalendarService'
import type { SafeStorageLike } from '../services/ocr/ocrService'
import { Round5MarketFeedService } from '../services/quotes/round5MarketFeedService'
import type { DueReminderCandidate } from '../services/scheduler'
import {
  DEFAULT_DAILY_BRIEF_SCHEDULE_PREFS,
  detectQdiiQuotaChanges,
  evaluateIndexAndWatchlistDrawdownAlerts,
  generateMorningDailyBrief,
  type DailyBriefSchedulePreferences,
  type QdiiQuotaChangeAlert
} from '../services/wealth/proAlertsAndBriefService'
import {
  evaluateAndSettleRecurringSipPlans,
  summarizeSipSettlementOutcomes
} from '../services/wealth/recurringSipSettlementService'
import type { IpcRegisterFn } from './registerIpc'

const PREF_KEY_BOOKMARKS = 'round5:prediction_bookmarks'
const PREF_KEY_CUSTOM_CIKS = 'round5:custom_13f_ciks'
const PREF_KEY_CALIBRATION_TOGGLES = 'round5:calibration_toggles'
const PREF_KEY_UI_CUSTOMIZATION = 'round5:ui_customization'
const PREF_KEY_MARKET_DATA_SOURCE = 'round7:market_data_source_pref'
export const LEGACY_PREF_KEY_SOCIAL_KEYS_ENC = 'round5:social_provider_keys_enc'

export const ALLOWED_PUBLIC_EXTERNAL_HOSTS: ReadonlySet<string> = new Set([
  'www.sec.gov',
  'sec.gov',
  'data.sec.gov',
  'polymarket.com',
  'www.federalreserve.gov',
  'www.bls.gov',
  'www.nasdaq.com',
  'disclosures-clerk.house.gov',
  'efdsearch.senate.gov',
  'fundf10.eastmoney.com',
  'www.cnn.com'
])

/**
 * Validates that an external public URL uses strict `https://`, carries zero credentials or
 * non-standard ports, and targets an exact allowlisted public institutional/market host.
 */
export function validateSafePublicExternalUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new GuardIpcError('VALIDATION_ERROR', 'Invalid external URL')
  }
  if (parsed.protocol !== 'https:') {
    throw new GuardIpcError('VALIDATION_ERROR', 'Only https:// public URLs are allowed')
  }
  if (parsed.username || parsed.password) {
    throw new GuardIpcError('VALIDATION_ERROR', 'External URL must not contain embedded credentials')
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    throw new GuardIpcError('VALIDATION_ERROR', 'Non-standard ports are blocked for external URLs')
  }
  if (!ALLOWED_PUBLIC_EXTERNAL_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new GuardIpcError(
      'VALIDATION_ERROR',
      `External host '${parsed.hostname}' is not in the public disclosure allowlist`
    )
  }
  return parsed
}

/**
 * One-time startup cleanup removing ONLY the retired `round5:social_provider_keys_enc` preference
 * key after Social Sentiment removal while leaving every other `local_preferences` entry intact.
 */
export function cleanupLegacySocialProviderKeys(
  engine: SqliteEngine | null,
  writeGate: RepositoryWriteGate
): { removed: boolean } {
  if (!engine || !engine.isOpen()) return { removed: false }
  try {
    const tableRow = engine.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'local_preferences'"
    )
    if (!tableRow) return { removed: false }
    const existing = engine.get<{ key: string }>(
      'SELECT key FROM local_preferences WHERE key = ?',
      LEGACY_PREF_KEY_SOCIAL_KEYS_ENC
    )
    if (!existing) return { removed: false }
    runAtomicWrite(engine, writeGate, () => {
      engine.run('DELETE FROM local_preferences WHERE key = ?', LEGACY_PREF_KEY_SOCIAL_KEYS_ENC)
    })
    return { removed: true }
  } catch {
    return { removed: false }
  }
}

function shiftIsoDateDays(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(ms)) return isoDate
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10)
}

function getBeijingDateAndHhmm(now: Date): { isoDate: string; hhmm: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now)
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  const rawHour = parts.find((p) => p.type === 'hour')?.value ?? '00'
  const hour = rawHour === '24' ? '00' : rawHour.padStart(2, '0')
  const minute = (parts.find((p) => p.type === 'minute')?.value ?? '00').padStart(2, '0')
  return {
    isoDate: `${year}-${month}-${day}`,
    hhmm: `${hour}:${minute}`
  }
}

const isoDateRe = /^\d{4}-\d{2}-\d{2}$/
const currencyEnum = z.enum(CURRENCIES)
const marketEnum = z.enum(MARKETS)
const qualityEnum = z.enum(DATA_QUALITY_LEVELS)

// ---------------------------------------------------------------------------
// Zod Request Validation Schemas
// ---------------------------------------------------------------------------

const predictionFetchListSchema = z
  .object({
    category: z.enum(['hot', 'us_economy', 'stocks_companies', 'tech']).default('hot'),
    limit: z.number().int().min(1).max(50).optional(),
    bookmarkedOnly: z.boolean().optional()
  })
  .strict()

const predictionFetchHistorySchema = z
  .object({
    eventId: z.string().trim().min(1).max(160),
    range: z.enum(['1D', '1W', '1M', 'ALL']).default('1W'),
    outcomes: z
      .array(
        z
          .object({
            tokenId: z.string().trim().min(1).max(200),
            label: z.string().trim().min(1).max(160)
          })
          .strict()
      )
      .min(1)
      .max(8)
  })
  .strict()

const toggleBookmarkSchema = z.object({ eventId: z.string().trim().min(1).max(160) }).strict()

const openPublicUrlSchema = z.union([
  z.string().trim().min(1).max(2048),
  z.object({ url: z.string().trim().min(1).max(2048) }).strict()
])

const fetch13fDetailSchema = z
  .object({
    cik: z.string().trim().min(1).max(20),
    filerNameOverride: z.string().trim().max(200).optional()
  })
  .strict()

const addCustomCikSchema = z
  .object({
    cik: z.string().trim().min(1).max(20),
    displayNameZh: z.string().trim().min(1).max(160),
    displayNameEn: z.string().trim().min(1).max(160),
    managerZh: z.string().trim().max(120).optional(),
    managerEn: z.string().trim().max(120).optional(),
    style: z.enum(['long_term_value', 'growth', 'macro_multi_strategy', 'quant_other']).optional()
  })
  .strict()

const fetchForm4ActivitySchema = z
  .object({
    companyCik: z.string().trim().min(1).max(20).optional(),
    symbol: z.string().trim().min(1).max(20).optional(),
    personName: z.string().trim().min(1).max(160).optional(),
    includeAllInsiders: z.boolean().optional(),
    maxFilings: z.number().int().min(1).max(20).optional()
  })
  .strict()
  .refine((v) => Boolean(v.companyCik || v.symbol), {
    message: 'Either companyCik or symbol is required for Form 4 activity lookup'
  })

const fetchCongressMemberDetailSchema = z
  .object({
    query: z.string().trim().max(120).optional(),
    lastName: z.string().trim().max(80).optional(),
    firstName: z.string().trim().max(80).optional(),
    bioguideId: z.string().trim().max(24).optional(),
    year: z.number().int().min(2020).max(2035).optional(),
    maxPdfs: z.number().int().min(0).max(8).optional()
  })
  .strict()

const setMarketDataSourcePreferenceSchema = z
  .object({
    preference: z.enum(MARKET_DATA_SOURCE_PREFERENCES)
  })
  .strict()

const fetchUsTop50EarningsSchema = z
  .object({
    forceRefresh: z.boolean().optional()
  })
  .strict()
  .optional()

const importPtrFileSchema = z
  .object({
    rawJsonText: z.string().min(2).max(2_000_000)
  })
  .strict()

const disclosureKindEnum = z.enum(['institution_13f', 'congress_ptr', 'insider_form4'])

const toggleSubscriptionSchema = z
  .object({
    entityKind: disclosureKindEnum,
    entityId: z.string().trim().min(1).max(128),
    displayName: z.string().trim().min(1).max(200),
    externalIdentifier: z.string().trim().max(64).nullable().optional(),
    notifyOnNewFiling: z.boolean().optional()
  })
  .strict()

const listSubscriptionsSchema = z
  .object({ entityKind: disclosureKindEnum.optional() })
  .strict()
  .optional()

const listInboxSchema = z
  .object({
    unreadOnly: z.boolean().optional(),
    portfolioRelatedOnly: z.boolean().optional(),
    entityKind: disclosureKindEnum.optional(),
    limit: z.number().int().min(1).max(500).optional()
  })
  .strict()
  .optional()

const markInboxReadSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    isRead: z.boolean().optional()
  })
  .strict()

const checkDisclosureUpdatesSchema = z
  .object({
    observedFilings: z
      .array(
        z
          .object({
            entityKind: disclosureKindEnum,
            entityId: z.string().trim().min(1).max(128),
            filingKey: z.string().trim().min(1).max(128),
            symbol: z.string().trim().max(32).nullable().optional(),
            referencedSymbols: z.array(z.string().trim().max(32)).max(200).optional(),
            titleZh: z.string().trim().min(1).max(400),
            titleEn: z.string().trim().min(1).max(400),
            summaryZh: z.string().trim().max(1200).nullable().optional(),
            summaryEn: z.string().trim().max(1200).nullable().optional(),
            filingDate: z.string().regex(isoDateRe),
            disclosedAt: z.string().trim().min(10).max(64),
            sourceUrl: z.string().trim().url().max(1024).nullable().optional()
          })
          .strict()
      )
      .max(200)
      .optional()
  })
  .strict()
  .optional()

const fetchCalendarSchema = z
  .object({
    dateIso: z.string().regex(isoDateRe).optional(),
    fromDateIso: z.string().regex(isoDateRe).optional(),
    toDateIso: z.string().regex(isoDateRe).optional(),
    watchlistFundCodes: z.array(z.string().trim().min(1).max(32)).max(100).optional(),
    comparisonFundCodes: z.array(z.string().trim().min(1).max(32)).max(100).optional()
  })
  .strict()
  .optional()

const fetchOvernightQuotesSchema = z
  .object({
    symbols: z.array(z.string().trim().min(1).max(32)).min(1).max(30)
  })
  .strict()

const fetchFearGreedTrendSchema = z
  .object({
    lookbackDays: z.number().int().min(30).max(400).optional()
  })
  .strict()
  .optional()

const fetchXndxMatrixSchema = z
  .object({
    primarySymbol: z.enum(['^XNDX', '^NDX', '^GSPC', 'QQQ']).optional(),
    window: z.enum(['5Y', '10Y', '20Y', 'ALL']).optional(),
    includeComparisons: z.boolean().optional()
  })
  .strict()
  .optional()

const fetchHeatmapSchema = z
  .object({
    width: z.number().int().min(200).max(4000).optional(),
    height: z.number().int().min(150).max(3000).optional(),
    areaMode: z.enum(['change_abs', 'market_cap', 'my_holdings']).optional(),
    holdingWeightsBySymbol: z.record(z.string().trim().min(1).max(32), z.number().finite().positive()).optional(),
    symbols: z
      .array(
        z
          .object({
            symbol: z.string().trim().min(1).max(32),
            name: z.string().trim().min(1).max(160),
            groupId: z.string().trim().min(1).max(64),
            groupLabel: z.string().trim().min(1).max(120),
            instrumentKind: z.enum(['equity', 'etf'])
          })
          .strict()
      )
      .max(120)
      .optional()
  })
  .strict()
  .optional()

const fetchFundFullHoldingsSchema = z
  .object({
    fundCode: z.string().trim().min(1).max(32),
    year: z.number().int().min(2005).max(2100).optional()
  })
  .strict()

const fetchFundQuarterlyHistorySchema = z
  .object({
    fundCode: z.string().trim().min(1).max(32),
    years: z.array(z.number().int().min(2005).max(2100)).max(6).optional()
  })
  .strict()

const findByDirectionSchema = z
  .object({
    direction: z.enum([
      'nasdaq100',
      'sp500',
      'tech',
      'global',
      'gold',
      'china_internet',
      'semiconductor',
      'all'
    ]),
    markets: z.array(marketEnum).optional(),
    fundTypes: z
      .array(z.enum(['qdii_index', 'qdii_active', 'etf_feeder', 'lof', 'etf', 'mutual_fund']))
      .optional(),
    currencies: z.array(currencyEnum).optional(),
    quotaFilter: z.enum(['all', 'open', 'limited', 'suspended', 'open_or_limited']).optional(),
    searchText: z.string().max(120).optional(),
    sortBy: z.enum(['quota_friendly', 'one_year_return', 'ytd_return', 'coverage', 'code']).optional()
  })
  .strict()

const findByCompaniesSchema = z
  .object({
    companySymbols: z.array(z.string().trim().min(1).max(32)).min(1).max(20),
    matchMode: z.enum(['ALL', 'ANY']),
    markets: z.array(marketEnum).optional(),
    fundTypes: z
      .array(z.enum(['qdii_index', 'qdii_active', 'etf_feeder', 'lof', 'etf', 'mutual_fund']))
      .optional(),
    currencies: z.array(currencyEnum).optional(),
    quotaFilter: z.enum(['all', 'open', 'limited', 'suspended', 'open_or_limited']).optional(),
    searchText: z.string().max(120).optional()
  })
  .strict()

const compareTenFundsSchema = z
  .object({
    fundCodes: z.array(z.string().trim().min(1).max(32)).min(1).max(20)
  })
  .strict()

const recordValuationSnapshotSchema = z
  .object({
    fundCode: z.string().trim().min(1).max(32),
    shareClass: z.string().trim().min(1).max(32).optional(),
    tradeDate: z.string().regex(isoDateRe),
    session: z.enum(['pre_market', 'intraday', 'after_hours', 'overnight', 'close_estimate']),
    observedAt: z.string().trim().min(10).max(64),
    estimatedNavScaled: z.number().int().min(0).nullable(),
    estimatedChangeBps: z.number().int().nullable(),
    officialNavScaled: z.number().int().min(0).nullable().optional(),
    officialChangeBps: z.number().int().nullable().optional(),
    officialPublishedAt: z.string().trim().min(10).max(64).nullable().optional(),
    fxToBaseMicros: z.number().int().positive().nullable().optional(),
    fxChangeBps: z.number().int().nullable().optional(),
    coverageBps: z.number().int().min(0).max(10_000),
    dataQuality: qualityEnum,
    modelVersion: z.string().trim().min(1).max(64),
    credibilityJson: z.string().max(32_768).optional()
  })
  .strict()

const deviationReviewSchema = z
  .object({
    fundCode: z.string().trim().min(1).max(32),
    shareClass: z.string().trim().min(1).max(32).optional(),
    limit: z.number().int().min(1).max(200).optional()
  })
  .strict()

const toggleFundCalibrationSchema = z
  .object({
    fundCode: z.string().trim().min(1).max(32),
    shareClass: z.string().trim().min(1).max(32).optional(),
    enabled: z.boolean()
  })
  .strict()

const getCalibrationDiagnosticsSchema = z
  .object({
    fundCodes: z.array(z.string().trim().min(1).max(32)).max(100).optional()
  })
  .strict()
  .optional()

const listSipPlansSchema = z.object({ activeOnly: z.boolean().optional() }).strict().optional()

const upsertSipPlanSchema = z
  .object({
    id: z.string().trim().min(1).max(128).optional(),
    assetId: z.string().trim().min(1).max(128),
    accountId: z.string().trim().min(1).max(128),
    amountMinor: z.number().int().positive(),
    currency: currencyEnum,
    frequency: recurringPlanFrequencySchema,
    dayOfPeriod: z.number().int().min(1).max(31).optional(),
    nextRunDate: z.string().regex(isoDateRe),
    active: z.boolean().optional(),
    autoPostOnNav: z.boolean().optional(),
    note: z.string().trim().max(300).nullable().optional()
  })
  .strict()

const deleteSipPlanSchema = z.object({ planId: z.string().trim().min(1).max(128) }).strict()

const settleDueSipSchema = z
  .object({
    asOfDate: z.string().regex(isoDateRe),
    officialNavs: z
      .array(
        z
          .object({
            assetId: z.string().trim().min(1).max(128),
            navDate: z.string().regex(isoDateRe),
            navScaled: z.number().int().positive(),
            currency: currencyEnum,
            isOfficialNav: z.boolean(),
            dataQuality: qualityEnum
          })
          .strict()
      )
      .max(200),
    holidays: z.array(z.string().regex(isoDateRe)).max(100).optional(),
    dryRun: z.boolean().optional()
  })
  .strict()

const datedValueSchema = z.object({ date: z.string().regex(isoDateRe), value: z.number().positive() }).strict()

const runRiskBacktestSchema = z
  .object({
    mode: z.enum(['actual_historical_portfolio', 'current_weights_simulation']),
    actualPortfolioSeries: z.array(datedValueSchema).max(5000).optional(),
    simulationComponents: z
      .array(
        z
          .object({
            symbol: z.string().trim().min(1).max(32),
            name: z.string().trim().max(160).optional(),
            weightBps: z.number().int().positive().max(10_000),
            priceSeries: z.array(datedValueSchema).max(5000)
          })
          .strict()
      )
      .max(50)
      .optional(),
    rebalanceFrequency: z.enum(['none', 'monthly', 'quarterly', 'annual']).optional(),
    benchmarkSymbol: z.string().trim().max(32).nullable().optional(),
    benchmarkName: z.string().trim().max(160).nullable().optional(),
    benchmarkSeries: z.array(datedValueSchema).max(5000).nullable().optional(),
    riskFreeRateBps: z.number().int().min(-500).max(2000).optional(),
    returnFrequency: z.enum(['daily', 'weekly', 'monthly']).optional(),
    startDate: z.string().regex(isoDateRe).nullable().optional(),
    endDate: z.string().regex(isoDateRe).nullable().optional()
  })
  .strict()

const listAlertRulesSchema = z
  .object({
    enabledOnly: z.boolean().optional(),
    symbol: z.string().trim().max(32).optional()
  })
  .strict()
  .optional()

const upsertAlertRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(128).optional(),
    symbol: z.string().trim().min(1).max(32),
    market: marketEnum.nullable().optional(),
    ruleType: marketAlertRuleTypeSchema,
    triggerThreshold: z.number().int(),
    hysteresisBand: z.number().int().min(0).optional(),
    cooldownMinutes: z.number().int().min(0).max(10_080).optional(),
    quietHoursStart: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    quietHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    enabled: z.boolean().optional(),
    note: z.string().trim().max(300).nullable().optional()
  })
  .strict()

const deleteAlertRuleSchema = z.object({ id: z.string().trim().min(1).max(128) }).strict()

const evaluateDrawdownAlertsSchema = z
  .object({
    observations: z
      .array(
        z
          .object({
            symbol: z.string().trim().min(1).max(32),
            currentPrice: z.number().positive().nullable(),
            peak52wOrAllTimePrice: z.number().positive().nullable(),
            peakKind: z.enum(['52w', 'all_time']),
            dataQuality: qualityEnum
          })
          .strict()
      )
      .max(100),
    localHhMm: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional()
  })
  .strict()

const evaluateQuotaAlertsSchema = z
  .object({
    previousRows: z.array(independentQdiiQuotaRowSchema).max(200),
    currentRows: z.array(independentQdiiQuotaRowSchema).max(200)
  })
  .strict()

const generateDailyBriefSchema = z
  .object({
    briefDate: z.string().regex(isoDateRe).optional(),
    locale: z.enum(['zh-CN', 'en']).optional(),
    baseCurrency: currencyEnum.optional(),
    privacyMode: z.boolean().optional(),
    confirmedTotalPnlBaseMinor: z.number().int().nullable().optional(),
    confirmedPortfolioReturnBps: z.number().int().nullable().optional(),
    confirmedFundsCount: z.number().int().min(0).optional(),
    totalTrackedFundsCount: z.number().int().min(0).optional(),
    fundContributions: z
      .array(
        z
          .object({
            fundCode: z.string().trim().min(1).max(32),
            fundNameZh: z.string().trim().min(1).max(160),
            fundNameEn: z.string().trim().min(1).max(160),
            confirmedPnlBaseMinor: z.number().int(),
            confirmedChangeBps: z.number().int()
          })
          .strict()
      )
      .max(200)
      .optional(),
    indices: z
      .array(
        z
          .object({
            symbol: z.string().trim().min(1).max(32),
            nameZh: z.string().trim().min(1).max(120),
            nameEn: z.string().trim().min(1).max(120),
            changeBps: z.number().int().nullable(),
            drawdownFrom52wPeakBps: z.number().int().nullable(),
            dataQuality: qualityEnum
          })
          .strict()
      )
      .max(20)
      .optional(),
    todayRelatedEarnings: z
      .array(
        z
          .object({
            symbol: z.string().trim().min(1).max(32),
            companyName: z.string().trim().min(1).max(160),
            beijingTimeDisplay: z.string().trim().min(1).max(80),
            heldFundCount: z.number().int().min(0),
            matchedDirectly: z.boolean()
          })
          .strict()
      )
      .max(100)
      .optional(),
    quotaAlerts: z.array(z.any()).max(100).optional(),
    upcomingSipCount: z.number().int().min(0).optional(),
    settledSipCount: z.number().int().min(0).optional()
  })
  .strict()
  .optional()

const listDailyBriefsSchema = z.object({ limit: z.number().int().min(1).max(90).optional() }).strict().optional()

const watchlistKindEnum = z.enum(['watchlist', 'comparison', 'radar_pin'])

const listWatchlistSchema = z.object({ listKind: watchlistKindEnum.optional() }).strict().optional()

const saveWatchlistOrderSchema = z
  .object({
    listKind: watchlistKindEnum.optional(),
    items: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(128).optional(),
            symbol: z.string().trim().min(1).max(32),
            market: marketEnum,
            displayName: z.string().trim().min(1).max(160),
            currency: currencyEnum,
            sortOrder: z.number().int().min(0).optional(),
            tags: z.array(z.string().trim().min(1).max(40)).max(16).optional(),
            note: z.string().trim().max(400).nullable().optional()
          })
          .strict()
      )
      .max(200)
  })
  .strict()

const dailyBriefSchedulePrefsSchema = z
  .object({
    enabled: z.boolean().optional(),
    pushTimeHhMm: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    drawdownThresholdBps: z.number().int().min(-9500).max(0).optional(),
    quotaChangeNotify: z.boolean().optional(),
    privacySafeNotification: z.boolean().optional()
  })
  .strict()

const extendedUiCustomizationSchema = uiCustomizationPreferencesSchema
  .extend({
    defaultLandingRoute: z.string().trim().max(64).optional(),
    hideTrendCharts: z.boolean().optional(),
    pinnedMarketTools: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
    dailyBriefPrefs: dailyBriefSchedulePrefsSchema.optional()
  })
  .partial()

// ---------------------------------------------------------------------------
// Local Preference Helpers (stored in `local_preferences`, zero portfolioRepo edits)
// ---------------------------------------------------------------------------

function readLocalPrefJson<T>(engine: SqliteEngine | null, key: string, fallback: T): T {
  if (!engine) return fallback
  try {
    const row = engine.get<{ value_json: string }>(
      'SELECT value_json FROM local_preferences WHERE key = ?',
      key
    )
    if (!row?.value_json) return fallback
    return JSON.parse(row.value_json) as T
  } catch {
    return fallback
  }
}

function writeLocalPrefJson(
  engine: SqliteEngine,
  writeGate: RepositoryWriteGate,
  key: string,
  value: unknown,
  nowIso: string
): void {
  runAtomicWrite(engine, writeGate, () => {
    engine.exec(`
      CREATE TABLE IF NOT EXISTS local_preferences (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `)
    engine.run(
      `INSERT INTO local_preferences (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      key,
      JSON.stringify(value),
      nowIso
    )
  })
}

export interface RegisterRound5IpcDeps {
  register: IpcRegisterFn
  getEngine: () => SqliteEngine | null
  getRepositories: () => DomainRepositories | null
  writeGateBridge: RepositoryWriteGate
  guard: SecurityGuard
  safeStorage?: SafeStorageLike | null
  openExternalUrl?: (url: string) => Promise<void>
  isNetworkAllowed?: () => boolean
  nowProvider?: () => Date
  predictionMarketService?: PredictionMarketService
  disclosureDirectoryService?: DisclosureDirectoryService
  realCalendarService?: RealCalendarService
  marketFeedService?: Round5MarketFeedService
}

export interface Round5IpcRuntimeHandle {
  cleanupLegacySocialKeys: () => { removed: boolean }
  getDailyBriefPrefs: () => DailyBriefSchedulePreferences
  getMarketDataSourcePreference: () => MarketDataSourcePreference
  setMarketDataSourcePreference: (preference: MarketDataSourcePreference) => MarketDataSourcePreference
  getCachedUsTop50Earnings: () => Array<{
    symbol: string
    companyName?: string | null
    earningsDate: string
    timing?: string | null
  }>
  runBackgroundDrawdownAlerts: (nowIso: string) => Promise<DueReminderCandidate[]>
  runBackgroundDisclosureCheck: (nowIso: string) => Promise<DueReminderCandidate[]>
  runBackgroundMorningBrief: (nowIso: string) => Promise<DueReminderCandidate | null>
  getMarketFeedService: () => Round5MarketFeedService
}

export function registerRound5IpcHandlers(deps: RegisterRound5IpcDeps): Round5IpcRuntimeHandle {
  const { register, getEngine, getRepositories, writeGateBridge, guard } = deps
  const nowProvider = deps.nowProvider ?? (() => new Date())
  const isNetworkAllowed = deps.isNetworkAllowed ?? (() => true)

  const getMarketDataSourcePreference = (): MarketDataSourcePreference => {
    const raw = readLocalPrefJson<string>(getEngine(), PREF_KEY_MARKET_DATA_SOURCE, 'auto')
    return (MARKET_DATA_SOURCE_PREFERENCES as readonly string[]).includes(raw)
      ? (raw as MarketDataSourcePreference)
      : 'auto'
  }

  let predictionService: PredictionMarketService | null = deps.predictionMarketService ?? null
  let disclosureService: DisclosureDirectoryService | null = deps.disclosureDirectoryService ?? null
  let calendarService: RealCalendarService | null = deps.realCalendarService ?? null

  const getPredictionService = async (): Promise<PredictionMarketService> => {
    if (!predictionService) {
      const { PredictionMarketService } = await import('../services/intel/predictionMarketService')
      predictionService = new PredictionMarketService({ nowProvider })
    }
    return predictionService
  }
  const getDisclosureService = async (): Promise<DisclosureDirectoryService> => {
    if (!disclosureService) {
      const { DisclosureDirectoryService } = await import(
        '../services/intel/disclosureDirectoryService'
      )
      disclosureService = new DisclosureDirectoryService({ nowProvider })
    }
    return disclosureService
  }
  const getCalendarService = async (): Promise<RealCalendarService> => {
    if (!calendarService) {
      const { RealCalendarService } = await import('../services/intel/realCalendarService')
      calendarService = new RealCalendarService({ nowProvider })
    }
    return calendarService
  }
  const feedService =
    deps.marketFeedService ??
    new Round5MarketFeedService({ nowProvider, getMarketDataSourcePreference })
  feedService.setMarketDataSourcePreferenceProvider?.(getMarketDataSourcePreference)

  const requireEngine = (): SqliteEngine => {
    const engine = getEngine()
    if (!engine) {
      throw new GuardIpcError('DB_READONLY_CORRUPTED', 'Active database engine is unavailable')
    }
    return engine
  }

  // -------------------------------------------------------------------------
  // 1. Prediction Markets (Polymarket Read-Only)
  // -------------------------------------------------------------------------

  register(ROUND5_IPC_CHANNELS.PREDICTION_FETCH_LIST, { allowStaleContext: true }, async (payload) => {
    const parsed = predictionFetchListSchema.parse(payload ?? {})
    const svc = await getPredictionService()
    const savedBookmarks = readLocalPrefJson<string[]>(getEngine(), PREF_KEY_BOOKMARKS, [])
    for (const id of savedBookmarks) {
      if (!svc.isBookmarked(id)) svc.toggleBookmark(id)
    }
    return svc.fetchEventsByCategory(parsed.category, {
      limit: parsed.limit,
      bookmarkedOnly: parsed.bookmarkedOnly
    })
  })

  register(ROUND5_IPC_CHANNELS.PREDICTION_FETCH_HISTORY, { allowStaleContext: true }, async (payload) => {
    const parsed = predictionFetchHistorySchema.parse(payload)
    return (await getPredictionService()).fetchEventPriceHistory(parsed)
  })

  register(ROUND5_IPC_CHANNELS.PREDICTION_TOGGLE_BOOKMARK, { mutatesDb: true }, (payload) => {
    const parsed = toggleBookmarkSchema.parse(payload)
    const engine = requireEngine()
    const saved = new Set(readLocalPrefJson<string[]>(engine, PREF_KEY_BOOKMARKS, []))
    let bookmarked: boolean
    if (saved.has(parsed.eventId)) {
      saved.delete(parsed.eventId)
      bookmarked = false
    } else {
      saved.add(parsed.eventId)
      bookmarked = true
    }
    if (predictionService && predictionService.isBookmarked(parsed.eventId) !== bookmarked) {
      predictionService.toggleBookmark(parsed.eventId)
    }
    const bookmarks = Array.from(saved).sort()
    writeLocalPrefJson(engine, writeGateBridge, PREF_KEY_BOOKMARKS, bookmarks, nowProvider().toISOString())
    return { eventId: parsed.eventId, bookmarked, bookmarks }
  })

  register(ROUND5_IPC_CHANNELS.PREDICTION_LIST_BOOKMARKS, { allowStaleContext: true }, () => {
    const bookmarks = readLocalPrefJson<string[]>(getEngine(), PREF_KEY_BOOKMARKS, [])
    return { bookmarks }
  })

  // -------------------------------------------------------------------------
  // 2. Safe Allowlisted External Public URL Opener (Round 6)
  // -------------------------------------------------------------------------

  register(ROUND5_IPC_CHANNELS.OPEN_PUBLIC_URL, { allowStaleContext: true }, async (payload) => {
    const parsed = openPublicUrlSchema.parse(payload)
    const rawUrl = typeof parsed === 'string' ? parsed : parsed.url
    const safeUrl = validateSafePublicExternalUrl(rawUrl)
    await deps.openExternalUrl?.(safeUrl.toString())
    return { opened: true, url: safeUrl.toString() }
  })

  // -------------------------------------------------------------------------
  // 3. Disclosures (13F / Form 4 / PTR / Subscriptions / Inbox)
  // -------------------------------------------------------------------------

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_13F_DIRECTORY, { allowStaleContext: true }, async () => {
    const { FLAGSHIP_13F_INSTITUTIONS } = await import(
      '../services/intel/disclosureDirectoryService'
    )
    const custom = readLocalPrefJson<Flagship13fInstitutionEntry[]>(getEngine(), PREF_KEY_CUSTOM_CIKS, [])
    const combined = [...FLAGSHIP_13F_INSTITUTIONS]
    for (const c of custom) {
      if (!combined.some((b) => b.cik === c.cik)) combined.push(c)
    }
    return { institutions: combined }
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_13F_DETAIL, { allowStaleContext: true }, async (payload) => {
    const parsed = fetch13fDetailSchema.parse(payload)
    return (await getDisclosureService()).fetch13fInstitutionQuarterlyDiff(parsed.cik, {
      filerNameOverride: parsed.filerNameOverride
    })
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_ADD_CUSTOM_CIK, { mutatesDb: true }, async (payload) => {
    const parsed = addCustomCikSchema.parse(payload)
    const { FLAGSHIP_13F_INSTITUTIONS, addCustomInstitutionCik } = await import(
      '../services/intel/disclosureDirectoryService'
    )
    const engine = requireEngine()
    const existingCustom = readLocalPrefJson<Flagship13fInstitutionEntry[]>(engine, PREF_KEY_CUSTOM_CIKS, [])
    const merged = addCustomInstitutionCik([...FLAGSHIP_13F_INSTITUTIONS, ...existingCustom], parsed)
    const customOnly = merged.filter((m) => m.isCustom)
    writeLocalPrefJson(engine, writeGateBridge, PREF_KEY_CUSTOM_CIKS, customOnly, nowProvider().toISOString())
    return { institutions: merged }
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_FORM4_DIRECTORY, { allowStaleContext: true }, async () => {
    const { CURATED_FORM4_EXECUTIVES } = await import(
      '../services/intel/disclosureDirectoryService'
    )
    return { executives: [...CURATED_FORM4_EXECUTIVES] }
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_FORM4_ACTIVITY, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchForm4ActivitySchema.parse(payload)
    return (await getDisclosureService()).fetchForm4ExecutiveActivity(parsed.companyCik, {
      symbol: parsed.symbol,
      personName: parsed.personName,
      includeAllInsiders: parsed.includeAllInsiders,
      maxFilings: parsed.maxFilings
    })
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_PTR_DIRECTORY, { allowStaleContext: true }, async () => {
    const { CURATED_PTR_POLITICIANS } = await import(
      '../services/intel/disclosureDirectoryService'
    )
    return { politicians: [...CURATED_PTR_POLITICIANS] }
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_IMPORT_PTR_FILE, { allowStaleContext: true }, async (payload) => {
    const parsed = importPtrFileSchema.parse(payload)
    const { importOfficialPtrDisclosures } = await import(
      '../services/intel/disclosureDirectoryService'
    )
    return importOfficialPtrDisclosures(parsed.rawJsonText)
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_FETCH_CONGRESS_MEMBER_DETAIL, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchCongressMemberDetailSchema.parse(payload ?? {})
    return (await getDisclosureService()).fetchCongressMemberDetail(parsed)
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_TOGGLE_SUBSCRIPTION, { mutatesDb: true }, (payload) => {
    const parsed = toggleSubscriptionSchema.parse(payload)
    const repo = new FundDisclosureRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    const existing = repo
      .listSubscriptions(parsed.entityKind)
      .find((s) => s.entityId === parsed.entityId)
    if (existing) {
      repo.deleteSubscription(existing.id)
      return { subscribed: false, subscription: null }
    }
    const created = repo.upsertSubscription(parsed)
    return { subscribed: true, subscription: created }
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_LIST_SUBSCRIPTIONS, { allowStaleContext: true }, (payload) => {
    const parsed = listSubscriptionsSchema.parse(payload)
    const repo = new FundDisclosureRepository(requireEngine(), { nowProvider })
    return repo.listSubscriptions(parsed?.entityKind)
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_LIST_INBOX, { allowStaleContext: true }, (payload) => {
    const parsed = listInboxSchema.parse(payload)
    const repo = new FundDisclosureRepository(requireEngine(), { nowProvider })
    return repo.listInboxItems(parsed)
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_MARK_INBOX_READ, { mutatesDb: true }, (payload) => {
    const parsed = markInboxReadSchema.parse(payload)
    const repo = new FundDisclosureRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    return { updated: repo.markInboxRead(parsed.id, parsed.isRead ?? true) }
  })

  register(ROUND5_IPC_CHANNELS.DISCLOSURE_CHECK_UPDATES_NOW, { mutatesDb: true }, async (payload) => {
    const parsed = checkDisclosureUpdatesSchema.parse(payload)
    const repo = new FundDisclosureRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    const heldDirectSymbols = (getRepositories()?.portfolio.listAssets({ includeArchived: false }) ?? []).map(
      (a) => a.symbol
    )
    return (await getDisclosureService()).checkDisclosureSubscriptionUpdates(
      repo,
      parsed?.observedFilings ?? [],
      {
        heldDirectSymbols
      }
    )
  })

  // -------------------------------------------------------------------------
  // 4. Real Calendar with Strict Portfolio Relevance Isolation
  // -------------------------------------------------------------------------

  register(ROUND5_IPC_CHANNELS.CALENDAR_FETCH_WITH_RELEVANCE, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchCalendarSchema.parse(payload)
    const todayIso = parsed?.dateIso ?? nowProvider().toISOString().slice(0, 10)
    const repos = getRepositories()
    const assets = repos ? repos.portfolio.listAssets({ includeArchived: false }) : []
    const heldDirectSymbols = assets
      .filter((a) => a.assetClass !== 'mutual_fund' && a.market !== 'CN_OTC_FUND')
      .map((a) => a.symbol)

    const catalogByCode = new Map(EXPANDED_QDII_FUND_CATALOG.map((c) => [c.fundCode, c]))
    const heldFunds: CalendarFundOwnershipInput[] = assets
      .filter((a) => a.assetClass === 'mutual_fund' || a.market === 'CN_OTC_FUND')
      .map((a) => {
        const cat = catalogByCode.get(a.symbol.trim().toUpperCase())
        return {
          fundCode: a.symbol,
          fundName: a.name,
          accountId: a.accountId,
          holdings: (cat?.topHoldings ?? []).map((h) => ({ symbol: h.symbol }))
        }
      })

    const mapExtraFunds = (codes: readonly string[] | undefined): CalendarFundOwnershipInput[] =>
      (codes ?? []).map((code) => {
        const cat = catalogByCode.get(code.trim().toUpperCase())
        return {
          fundCode: code,
          fundName: cat?.fundNameEn ?? code,
          holdings: (cat?.topHoldings ?? []).map((h) => ({ symbol: h.symbol }))
        }
      })

    const defaultFromDateIso = parsed?.fromDateIso ?? shiftIsoDateDays(todayIso, -7)
    const defaultToDateIso = parsed?.toDateIso ?? shiftIsoDateDays(todayIso, 180)
    const earningsDates = [
      todayIso,
      shiftIsoDateDays(todayIso, 1),
      shiftIsoDateDays(todayIso, 2)
    ]
    const earningsScope = {
      heldDirectSymbols,
      heldFunds,
      watchlistFunds: mapExtraFunds(parsed?.watchlistFundCodes),
      comparisonFunds: mapExtraFunds(parsed?.comparisonFundCodes)
    }

    const [calSvc, { sortCalendarEventsByPriority }] = await Promise.all([
      getCalendarService(),
      import('../services/intel/realCalendarService')
    ])
    const fetchMultiDayEarnings = async () => {
      if (typeof calSvc.fetchPublicEarningsCalendarRange === 'function') {
        return calSvc.fetchPublicEarningsCalendarRange(earningsDates, earningsScope)
      }
      const slices = await Promise.all(
        earningsDates.map((d) => calSvc.fetchPublicEarningsCalendar(d, earningsScope))
      )
      const byId = new Map<string, (typeof slices)[number]['events'][number]>()
      for (const s of slices) {
        for (const ev of s.events) {
          if (!byId.has(ev.id)) byId.set(ev.id, ev)
        }
      }
      return {
        events: sortCalendarEventsByPriority(Array.from(byId.values())),
        retryable: slices.some((s) => s.retryable),
        credibility: slices[0].credibility
      }
    }

    const [macro, earnings] = await Promise.all([
      calSvc.fetchPublicMacroCalendar({
        fromDateIso: defaultFromDateIso,
        toDateIso: defaultToDateIso
      }),
      fetchMultiDayEarnings()
    ])

    const combinedEvents = sortCalendarEventsByPriority([...macro.events, ...earnings.events])
    const combinedQuality = combineDataQuality([
      macro.credibility.dataQuality,
      earnings.credibility.dataQuality
    ])
    const fetchedAt = nowProvider().toISOString()
    const credibility =
      combinedQuality === 'UNAVAILABLE'
        ? createUnavailableCredibility({
            source: 'gildstep_real_calendar',
            fetchedAt,
            reasonCode: 'CALENDAR_UPSTREAMS_UNAVAILABLE',
            reasonZh: '宏观与财报公开数据源暂不可用',
            reasonEn: 'Public macro and earnings calendar feeds are currently unavailable'
          })
        : createCredibilityMetadata({
            source: 'gildstep_real_calendar',
            fetchedAt,
            observedAt: fetchedAt,
            effectiveDate: todayIso,
            dataQuality: combinedQuality,
            methodology: 'fed-bls-nasdaq-priority-calendar'
          })

    return { macro, earnings, events: combinedEvents, credibility }
  })

  register(ROUND5_IPC_CHANNELS.CALENDAR_FETCH_US_TOP50_EARNINGS, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchUsTop50EarningsSchema.parse(payload)
    return (await getCalendarService()).fetchUsTop50NextEarnings({ forceRefresh: parsed?.forceRefresh })
  })

  // -------------------------------------------------------------------------
  // 5. Market Feeds, Manual Data Source Switcher, Connectivity Probe & 8-Dim Sentiment
  // -------------------------------------------------------------------------

  register(ROUND5_IPC_CHANNELS.MARKET_GET_SOURCE_PREF, { allowStaleContext: true }, () => ({
    preference: getMarketDataSourcePreference()
  }))

  register(ROUND5_IPC_CHANNELS.MARKET_SET_SOURCE_PREF, { mutatesDb: true }, (payload) => {
    const parsed = setMarketDataSourcePreferenceSchema.parse(payload)
    const engine = requireEngine()
    writeLocalPrefJson(
      engine,
      writeGateBridge,
      PREF_KEY_MARKET_DATA_SOURCE,
      parsed.preference,
      nowProvider().toISOString()
    )
    return { preference: parsed.preference }
  })

  register(ROUND5_IPC_CHANNELS.MARKET_PROBE_SOURCES, { allowStaleContext: true }, async () =>
    feedService.probeMarketDataSources()
  )

  register(ROUND5_IPC_CHANNELS.FEED_FETCH_CATEGORIZED_INDICES, { allowStaleContext: true }, async () =>
    feedService.fetchCategorizedIndices()
  )

  register(ROUND5_IPC_CHANNELS.FEED_FETCH_OVERNIGHT_QUOTES, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchOvernightQuotesSchema.parse(payload)
    return feedService.fetchOvernightQuotes(parsed.symbols)
  })

  register(ROUND5_IPC_CHANNELS.FEED_FETCH_FEAR_GREED_TREND, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchFearGreedTrendSchema.parse(payload)
    return feedService.fetchFearGreedTrend({ lookbackDays: parsed?.lookbackDays })
  })

  register(ROUND5_IPC_CHANNELS.FEED_FETCH_US_SENTIMENT_COCKPIT, { allowStaleContext: true }, async () =>
    feedService.fetchUsSentimentCockpit()
  )

  register(ROUND5_IPC_CHANNELS.FEED_FETCH_XNDX_MATRIX, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchXndxMatrixSchema.parse(payload)
    return feedService.fetchXndxMatrix(parsed)
  })

  register(ROUND5_IPC_CHANNELS.FEED_FETCH_HEATMAP_WITH_MARKET_CAP, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchHeatmapSchema.parse(payload)
    return feedService.fetchHeatmapWithMarketCap(parsed)
  })

  // -------------------------------------------------------------------------
  // 6. Fund Discovery & Single-Fund Full / Multi-Quarter Holdings
  // -------------------------------------------------------------------------

  register(ROUND5_IPC_CHANNELS.FUND_FETCH_FULL_HOLDINGS, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchFundFullHoldingsSchema.parse(payload)
    return feedService.fetchFundFullHoldings(parsed.fundCode, { year: parsed.year })
  })

  register(ROUND5_IPC_CHANNELS.FUND_FETCH_QUARTERLY_HISTORY, { allowStaleContext: true }, async (payload) => {
    const parsed = fetchFundQuarterlyHistorySchema.parse(payload)
    return feedService.fetchFundQuarterlyHistory(parsed.fundCode, { years: parsed.years })
  })

  register(ROUND5_IPC_CHANNELS.FUND_FIND_BY_DIRECTION, { allowStaleContext: true }, async (payload) => {
    const parsed = findByDirectionSchema.parse(payload)
    const { buildDiscoveryCatalogFromQdii, findFundsByDirection } = await import(
      '../../shared/engine/fundDiscoveryEngine'
    )
    const catalog = buildDiscoveryCatalogFromQdii(EXPANDED_QDII_FUND_CATALOG)
    return findFundsByDirection(catalog, parsed)
  })

  register(ROUND5_IPC_CHANNELS.FUND_FIND_BY_COMPANIES, { allowStaleContext: true }, async (payload) => {
    const parsed = findByCompaniesSchema.parse(payload)
    const { buildDiscoveryCatalogFromQdii, findFundsByCompanies } = await import(
      '../../shared/engine/fundDiscoveryEngine'
    )
    const catalog = buildDiscoveryCatalogFromQdii(EXPANDED_QDII_FUND_CATALOG)
    return findFundsByCompanies(catalog, parsed)
  })

  register(ROUND5_IPC_CHANNELS.FUND_COMPARE_UP_TO_TEN, { allowStaleContext: true }, async (payload) => {
    const parsed = compareTenFundsSchema.parse(payload)
    const { computeTenFundOverlapComparison } = await import(
      '../../shared/engine/fundDiscoveryEngine'
    )
    const allDisclosures = EXPANDED_QDII_FUND_CATALOG.map((c) => ({
      fundCode: c.fundCode,
      fundName: c.fundNameEn,
      fundNameZh: c.fundNameZh,
      fundNameEn: c.fundNameEn,
      disclosureDate: null,
      holdings: c.topHoldings.map((h) => ({
        underlyingSymbol: h.symbol,
        underlyingName: h.name,
        weightBps: h.weightBps,
        market: h.market
      }))
    }))
    return computeTenFundOverlapComparison(parsed.fundCodes, allDisclosures)
  })

  // -------------------------------------------------------------------------
  // 7. Calibration & Diagnostics (>= 10 Confirmed Samples Gate)
  // -------------------------------------------------------------------------

  const buildCalibrationDiagnostic = (
    engine: SqliteEngine,
    fundCode: string,
    shareClass = 'DEFAULT',
    limit = 60
  ): CalibrationDiagnosticsResult => {
    const valRepo = new ValuationHistoryRepository(engine, { nowProvider })
    const calRepo = new EstimateCalibrationRepository(engine, { nowProvider })
    const pairing = valRepo.getConfirmedResidualsForFund(fundCode, shareClass)
    const evaluation = evaluateCalibrationModel(fundCode, shareClass, pairing.pairs)
    const persistedCalibration = calRepo.getCalibration(fundCode, shareClass)
    const recentSnapshots = valRepo.listSnapshotsForFund(fundCode, shareClass, limit)
    const toggles = readLocalPrefJson<Record<string, boolean>>(engine, PREF_KEY_CALIBRATION_TOGGLES, {})
    const toggleKey = `${fundCode.trim().toUpperCase()}::${shareClass.trim().toUpperCase()}`
    const calibrationEnabledByUser = Boolean(toggles[toggleKey]) && evaluation.eligibleForCalibration
    return {
      fundCode: fundCode.trim().toUpperCase(),
      shareClass: shareClass.trim().toUpperCase(),
      calibrationEnabledByUser,
      persistedCalibration,
      evaluation,
      recentSnapshots
    }
  }

  register(ROUND5_IPC_CHANNELS.CALIBRATION_RECORD_SNAPSHOT, { mutatesDb: true }, (payload) => {
    const parsed = recordValuationSnapshotSchema.parse(payload)
    const engine = requireEngine()
    const valRepo = new ValuationHistoryRepository(engine, { writeGate: writeGateBridge, nowProvider })
    const calRepo = new EstimateCalibrationRepository(engine, { writeGate: writeGateBridge, nowProvider })
    const saved = valRepo.recordSnapshot(parsed)
    if (
      parsed.officialNavScaled !== undefined &&
      parsed.officialNavScaled !== null &&
      parsed.officialChangeBps !== undefined &&
      parsed.officialChangeBps !== null &&
      parsed.officialPublishedAt
    ) {
      valRepo.recordOfficialNavConfirmation({
        fundCode: parsed.fundCode,
        shareClass: parsed.shareClass,
        tradeDate: parsed.tradeDate,
        officialNavScaled: parsed.officialNavScaled,
        officialChangeBps: parsed.officialChangeBps,
        officialPublishedAt: parsed.officialPublishedAt
      })
      calRepo.recomputeFromHistory(valRepo, parsed.fundCode, parsed.shareClass ?? 'DEFAULT', parsed.modelVersion)
    }
    return saved
  })

  register(ROUND5_IPC_CHANNELS.CALIBRATION_GET_DEVIATION_REVIEW, { allowStaleContext: true }, (payload) => {
    const parsed = deviationReviewSchema.parse(payload)
    return buildCalibrationDiagnostic(
      requireEngine(),
      parsed.fundCode,
      parsed.shareClass ?? 'DEFAULT',
      parsed.limit ?? 60
    )
  })

  register(ROUND5_IPC_CHANNELS.CALIBRATION_TOGGLE_FUND, { mutatesDb: true }, (payload) => {
    const parsed = toggleFundCalibrationSchema.parse(payload)
    const engine = requireEngine()
    const fundCode = parsed.fundCode.trim().toUpperCase()
    const shareClass = (parsed.shareClass ?? 'DEFAULT').trim().toUpperCase()
    const valRepo = new ValuationHistoryRepository(engine, { nowProvider })
    const pairing = valRepo.getConfirmedResidualsForFund(fundCode, shareClass)
    const eligible = pairing.pairs.length >= MIN_CALIBRATION_CONFIRMED_SAMPLES

    if (parsed.enabled && !eligible) {
      throw new GuardIpcError(
        'VALIDATION_ERROR',
        `Cannot enable calibration for ${fundCode}: requires >= ${MIN_CALIBRATION_CONFIRMED_SAMPLES} confirmed samples (found ${pairing.pairs.length})`
      )
    }

    const toggles = readLocalPrefJson<Record<string, boolean>>(engine, PREF_KEY_CALIBRATION_TOGGLES, {})
    toggles[`${fundCode}::${shareClass}`] = parsed.enabled
    writeLocalPrefJson(engine, writeGateBridge, PREF_KEY_CALIBRATION_TOGGLES, toggles, nowProvider().toISOString())
    return {
      fundCode,
      shareClass,
      enabled: parsed.enabled,
      eligible,
      sampleCount: pairing.pairs.length
    }
  })

  register(ROUND5_IPC_CHANNELS.CALIBRATION_GET_DIAGNOSTICS, { allowStaleContext: true }, (payload) => {
    const parsed = getCalibrationDiagnosticsSchema.parse(payload)
    const engine = requireEngine()
    const codes =
      parsed?.fundCodes && parsed.fundCodes.length > 0
        ? parsed.fundCodes
        : (getRepositories()?.portfolio
            .listAssets({ includeArchived: false })
            .filter((a) => a.assetClass === 'mutual_fund' || a.market === 'CN_OTC_FUND')
            .map((a) => a.symbol) ?? [])
    return Array.from(new Set(codes.map((c) => c.trim().toUpperCase()))).map((code) =>
      buildCalibrationDiagnostic(engine, code)
    )
  })

  // -------------------------------------------------------------------------
  // 8. Auto-SIP Plans & Settlement
  // -------------------------------------------------------------------------

  register(ROUND5_IPC_CHANNELS.SIP_LIST_PLANS, { allowStaleContext: true }, (payload) => {
    const parsed = listSipPlansSchema.parse(payload)
    const repo = new RecurringInvestmentRepository(requireEngine(), { nowProvider })
    return repo.listPlans({ activeOnly: parsed?.activeOnly })
  })

  register(ROUND5_IPC_CHANNELS.SIP_UPSERT_PLAN, { mutatesDb: true }, (payload) => {
    const parsed = upsertSipPlanSchema.parse(payload)
    const repo = new RecurringInvestmentRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    return repo.upsertPlan(parsed)
  })

  register(ROUND5_IPC_CHANNELS.SIP_DELETE_PLAN, { mutatesDb: true }, (payload) => {
    const parsed = deleteSipPlanSchema.parse(payload)
    const repo = new RecurringInvestmentRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    return { deleted: repo.deletePlan(parsed.planId) }
  })

  register(ROUND5_IPC_CHANNELS.SIP_SETTLE_DUE_PLANS, { mutatesDb: true }, async (payload) => {
    const parsed = settleDueSipSchema.parse(payload)
    const engine = requireEngine()
    const repos = getRepositories()
    const repo = new RecurringInvestmentRepository(engine, {
      writeGate: writeGateBridge,
      nowProvider
    })
    const plans = repo.listPlans({ activeOnly: true })
    const navMap = new Map(parsed.officialNavs.map((n) => [`${n.assetId}::${n.navDate}`, n]))

    const findExistingLedgerEventByIdempotencyKey = (idempotencyKey: string): string | null => {
      try {
        const row = engine.get<{ id: string }>(
          'SELECT id FROM ledger_events WHERE external_tx_id = ? LIMIT 1',
          idempotencyKey
        )
        return row?.id ?? null
      } catch {
        return null
      }
    }

    const postLedgerBuy = repos?.portfolio
      ? async (proposal: {
          idempotencyKey: string
          assetId: string
          accountId: string
          tradeDate: string
          grossAmountMinor: number
          feeMinor: number
          currency: (typeof CURRENCIES)[number]
          officialNavScaled: number
          quantityScaled: number
          note: string
        }): Promise<string> => {
          const created = repos.portfolio.recordTrade(
            {
              eventType: 'BUY',
              eventDate: proposal.tradeDate,
              accountId: proposal.accountId,
              assetId: proposal.assetId,
              cashAccountId: proposal.accountId,
              linkCashAccount: true,
              quantityScaled: proposal.quantityScaled,
              unitPriceScaled: proposal.officialNavScaled,
              grossAmountMinor: proposal.grossAmountMinor,
              feeMinor: proposal.feeMinor,
              currency: proposal.currency,
              note: proposal.note
            },
            {
              source: 'manual',
              externalTxId: proposal.idempotencyKey
            }
          )
          return created.event.id
        }
      : undefined

    const outcomes = await evaluateAndSettleRecurringSipPlans(plans, {
      asOfDate: parsed.asOfDate,
      holidays: parsed.holidays ? new Set(parsed.holidays) : undefined,
      officialNavLookup: (assetId, navDate) => navMap.get(`${assetId}::${navDate}`) ?? null,
      findExistingLedgerEventByIdempotencyKey,
      postLedgerBuy,
      repo,
      dryRun: parsed.dryRun ?? false,
      nowIso: nowProvider().toISOString()
    })

    return summarizeSipSettlementOutcomes(outcomes)
  })

  // -------------------------------------------------------------------------
  // 9. Portfolio Risk Backtest (Real Point-in-Time TWR + Stored Benchmarks)
  // -------------------------------------------------------------------------

  register(ROUND5_IPC_CHANNELS.RISK_RUN_BACKTEST, { allowStaleContext: true }, async (payload) => {
    const parsed = runRiskBacktestSchema.parse(payload)
    const { buildActualTwrSeriesFromSnapshots, runPortfolioRiskBacktest } = await import(
      '../services/wealth/portfolioRiskBacktestService'
    )
    const repos = getRepositories()

    let actualPortfolioSeries = parsed.actualPortfolioSeries
    if (
      parsed.mode === 'actual_historical_portfolio' &&
      (!actualPortfolioSeries || actualPortfolioSeries.length === 0) &&
      repos?.portfolio
    ) {
      try {
        const twr = repos.portfolio.getTwrSeries({ scope: 'investment' })
        actualPortfolioSeries = buildActualTwrSeriesFromSnapshots(twr.points)
      } catch {
        actualPortfolioSeries = []
      }
    }

    let benchmarkSeries = parsed.benchmarkSeries
    if (
      parsed.benchmarkSymbol &&
      (!benchmarkSeries || benchmarkSeries.length === 0) &&
      repos?.portfolio
    ) {
      try {
        const wantSym = parsed.benchmarkSymbol.trim().toUpperCase()
        const pointsMap = repos.portfolio.getBenchmarkPointsMapForRegime({
          toDate: parsed.endDate ?? undefined
        })
        for (const [sym, pts] of pointsMap.entries()) {
          if (sym.trim().toUpperCase() === wantSym && pts.length > 0) {
            benchmarkSeries = pts
              .filter((p) => Number.isFinite(p.valueScaled) && p.valueScaled > 0)
              .map((p) => ({ date: p.date, value: p.valueScaled / 1_000_000 }))
            break
          }
        }
      } catch {
        // Degrade honestly without fabricating benchmark series
      }
    }

    return runPortfolioRiskBacktest({
      ...parsed,
      actualPortfolioSeries,
      benchmarkSeries,
      nowIso: nowProvider().toISOString()
    })
  })

  // -------------------------------------------------------------------------
  // 10. Pro Alerts, Daily Brief & Watchlist
  // -------------------------------------------------------------------------

  register(ROUND5_IPC_CHANNELS.ALERTS_LIST_RULES, { allowStaleContext: true }, (payload) => {
    const parsed = listAlertRulesSchema.parse(payload)
    const repo = new MarketAlertsRepository(requireEngine(), { nowProvider })
    return repo.listAlerts(parsed)
  })

  register(ROUND5_IPC_CHANNELS.ALERTS_UPSERT_RULE, { mutatesDb: true }, (payload) => {
    const parsed = upsertAlertRuleSchema.parse(payload)
    const repo = new MarketAlertsRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    return repo.upsertAlert(parsed)
  })

  register(ROUND5_IPC_CHANNELS.ALERTS_DELETE_RULE, { mutatesDb: true }, (payload) => {
    const parsed = deleteAlertRuleSchema.parse(payload)
    const repo = new MarketAlertsRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    return { deleted: repo.deleteAlert(parsed.id) }
  })

  register(ROUND5_IPC_CHANNELS.ALERTS_EVALUATE_DRAWDOWN, { mutatesDb: true }, (payload) => {
    const parsed = evaluateDrawdownAlertsSchema.parse(payload)
    const repo = new MarketAlertsRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    const rules = repo.listAlerts({ enabledOnly: true })
    return evaluateIndexAndWatchlistDrawdownAlerts(rules, parsed.observations, {
      nowIso: nowProvider().toISOString(),
      localHhMm: parsed.localHhMm ?? null,
      alertsRepo: repo
    })
  })

  register(ROUND5_IPC_CHANNELS.ALERTS_EVALUATE_QUOTA, { allowStaleContext: true }, (payload) => {
    const parsed = evaluateQuotaAlertsSchema.parse(payload)
    return detectQdiiQuotaChanges(
      parsed.previousRows,
      parsed.currentRows,
      nowProvider().toISOString()
    )
  })

  const buildDailyBriefInput = async (
    parsed: z.infer<typeof generateDailyBriefSchema>,
    nowIso: string
  ) => {
    const engine = requireEngine()
    const repos = getRepositories()
    const settings = repos?.portfolio.getSettings()
    const { isoDate: todayBeijing } = getBeijingDateAndHhmm(new Date(nowIso))
    const briefDate = parsed?.briefDate ?? todayBeijing
    const locale: 'zh-CN' | 'en' =
      parsed?.locale ?? (getAppLocale() === 'en' ? 'en' : 'zh-CN')
    const baseCurrency = parsed?.baseCurrency ?? settings?.baseCurrency ?? 'CNY'
    const effectivePrivacy = Boolean(parsed?.privacyMode) || guard.isPrivacyBlurred()

    let totalTrackedFundsCount = parsed?.totalTrackedFundsCount
    let confirmedFundsCount = parsed?.confirmedFundsCount
    const fundContributions = parsed?.fundContributions ?? []
    if (totalTrackedFundsCount === undefined) {
      const positions = repos?.portfolio.listPositions({ scope: 'investment' }) ?? []
      const activePositions = positions.filter((p) => p.quantityScaled > 0)
      totalTrackedFundsCount = activePositions.length
    }
    if (confirmedFundsCount === undefined) {
      confirmedFundsCount = fundContributions.length
    }

    let upcomingSipCount = parsed?.upcomingSipCount
    let settledSipCount = parsed?.settledSipCount
    if (upcomingSipCount === undefined || settledSipCount === undefined) {
      const sipRepo = new RecurringInvestmentRepository(engine, { nowProvider })
      const plans = sipRepo.listPlans({ activeOnly: true })
      if (upcomingSipCount === undefined) {
        upcomingSipCount = plans.filter((p) => p.nextRunDate >= briefDate).length
      }
      if (settledSipCount === undefined) {
        settledSipCount = plans.filter((p) => p.lastSettledNavDate === briefDate).length
      }
    }

    let indices = parsed?.indices
    if (indices === undefined) {
      if (isNetworkAllowed()) {
        try {
          const bundle = await feedService.fetchCategorizedIndices()
          const targetSyms = new Set(['^NDX', '^GSPC', '^DJI'])
          indices = bundle.categories.us_broad
            .filter((row) => targetSyms.has(row.symbol))
            .map((row) => ({
              symbol: row.symbol,
              nameZh: row.nameZh,
              nameEn: row.nameEn,
              changeBps: row.changeBps,
              drawdownFrom52wPeakBps: row.drawdownFrom52wPeakBps,
              dataQuality: row.credibility.dataQuality
            }))
        } catch {
          indices = []
        }
      } else {
        indices = []
      }
    }

    return {
      briefDate,
      locale,
      baseCurrency,
      privacyMode: effectivePrivacy,
      confirmedTotalPnlBaseMinor: parsed?.confirmedTotalPnlBaseMinor ?? null,
      confirmedPortfolioReturnBps: parsed?.confirmedPortfolioReturnBps ?? null,
      confirmedFundsCount,
      totalTrackedFundsCount,
      fundContributions,
      indices,
      todayRelatedEarnings: parsed?.todayRelatedEarnings ?? [],
      quotaAlerts: (parsed?.quotaAlerts ?? []) as QdiiQuotaChangeAlert[],
      upcomingSipCount,
      settledSipCount
    }
  }

  register(ROUND5_IPC_CHANNELS.BRIEF_GENERATE_DAILY, { mutatesDb: true }, async (payload) => {
    const parsed = generateDailyBriefSchema.parse(payload)
    const nowIso = nowProvider().toISOString()
    const riskRepo = new PortfolioRiskRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    const briefInput = await buildDailyBriefInput(parsed, nowIso)
    return generateMorningDailyBrief({
      ...briefInput,
      generatedAt: nowIso,
      riskRepo
    })
  })

  register(ROUND5_IPC_CHANNELS.BRIEF_LIST_DAILY, { allowStaleContext: true }, (payload) => {
    const parsed = listDailyBriefsSchema.parse(payload)
    const riskRepo = new PortfolioRiskRepository(requireEngine(), { nowProvider })
    return riskRepo.listRecentBriefs(undefined, parsed?.limit ?? 30)
  })

  register(ROUND5_IPC_CHANNELS.WATCHLIST_LIST, { allowStaleContext: true }, (payload) => {
    const parsed = listWatchlistSchema.parse(payload)
    const repo = new MarketWatchlistRepository(requireEngine(), { nowProvider })
    return repo.listItems(parsed?.listKind ?? 'watchlist')
  })

  register(ROUND5_IPC_CHANNELS.WATCHLIST_SAVE_ORDER, { mutatesDb: true }, (payload) => {
    const parsed = saveWatchlistOrderSchema.parse(payload)
    const repo = new MarketWatchlistRepository(requireEngine(), {
      writeGate: writeGateBridge,
      nowProvider
    })
    const listKind = parsed.listKind ?? 'watchlist'
    return repo.replaceListItems(listKind, parsed.items)
  })

  // -------------------------------------------------------------------------
  // 11. UI Customization Preferences (including Daily Brief schedule prefs)
  // -------------------------------------------------------------------------

  const defaultUiPrefs: ExtendedUiCustomizationPreferences = {
    homeCardOrder: [],
    hiddenHomeCards: [],
    pinnedMarketModules: [],
    compactDensity: false,
    colorConvention: 'cn_red_up',
    defaultMarketRadarTab: 'overview_heatmap',
    defaultLandingRoute: 'overview',
    hideTrendCharts: false,
    pinnedMarketTools: [],
    dailyBriefPrefs: { ...DEFAULT_DAILY_BRIEF_SCHEDULE_PREFS }
  }

  const readUiPrefs = (): ExtendedUiCustomizationPreferences => {
    const stored = readLocalPrefJson<Partial<ExtendedUiCustomizationPreferences>>(
      getEngine(),
      PREF_KEY_UI_CUSTOMIZATION,
      {}
    )
    return {
      ...defaultUiPrefs,
      ...stored,
      dailyBriefPrefs: {
        ...DEFAULT_DAILY_BRIEF_SCHEDULE_PREFS,
        ...(stored.dailyBriefPrefs ?? {})
      }
    }
  }

  register(ROUND5_IPC_CHANNELS.UI_GET_CUSTOMIZATION, { allowStaleContext: true }, () => {
    return readUiPrefs()
  })

  register(ROUND5_IPC_CHANNELS.UI_SAVE_CUSTOMIZATION, { mutatesDb: true }, (payload) => {
    const parsed = extendedUiCustomizationSchema.parse(payload ?? {})
    const engine = requireEngine()
    const current = readUiPrefs()
    const merged: ExtendedUiCustomizationPreferences = {
      ...current,
      ...parsed,
      dailyBriefPrefs: {
        ...DEFAULT_DAILY_BRIEF_SCHEDULE_PREFS,
        ...(current.dailyBriefPrefs ?? {}),
        ...(parsed.dailyBriefPrefs ?? {})
      }
    }
    writeLocalPrefJson(engine, writeGateBridge, PREF_KEY_UI_CUSTOMIZATION, merged, nowProvider().toISOString())
    return merged
  })

  // -------------------------------------------------------------------------
  // 12. BackgroundScheduler Runtime Hooks (wired into main/index.ts)
  // -------------------------------------------------------------------------

  const getDailyBriefPrefs = (): DailyBriefSchedulePreferences => {
    return readUiPrefs().dailyBriefPrefs ?? { ...DEFAULT_DAILY_BRIEF_SCHEDULE_PREFS }
  }

  const runBackgroundDrawdownAlerts = async (nowIso: string): Promise<DueReminderCandidate[]> => {
    const engine = getEngine()
    if (!engine || !engine.isOpen()) return []
    const repo = new MarketAlertsRepository(engine, {
      writeGate: writeGateBridge,
      nowProvider
    })
    const enabledRules = repo.listAlerts({ enabledOnly: true }).filter((r) => r.ruleType === 'drawdown_from_peak_bps')
    if (enabledRules.length === 0 || !isNetworkAllowed()) return []
    try {
      const bundle = await feedService.fetchCategorizedIndices()
      const allRows = [
        ...bundle.categories.us_broad,
        ...bundle.categories.us_sectors,
        ...bundle.categories.index_futures,
        ...bundle.categories.global
      ]
      const observations = allRows.map((row) => ({
        symbol: row.symbol,
        currentPrice: row.price,
        peak52wOrAllTimePrice: row.fiftyTwoWeekHigh,
        peakKind: '52w' as const,
        dataQuality: row.credibility.dataQuality
      }))
      const { isoDate, hhmm } = getBeijingDateAndHhmm(new Date(nowIso))
      const results = evaluateIndexAndWatchlistDrawdownAlerts(enabledRules, observations, {
        nowIso,
        localHhMm: hhmm,
        alertsRepo: repo
      })
      return results
        .filter((r) => r.evaluation?.shouldFire)
        .map((r) => ({
          targetKey: `round5:drawdown:${r.ruleId}`,
          triggerKey: `${isoDate}:${r.symbol}`,
          category: 'alert' as const
        }))
    } catch {
      return []
    }
  }

  const runBackgroundDisclosureCheck = async (nowIso: string): Promise<DueReminderCandidate[]> => {
    const engine = getEngine()
    if (!engine || !engine.isOpen() || !isNetworkAllowed()) return []
    const repo = new FundDisclosureRepository(engine, {
      writeGate: writeGateBridge,
      nowProvider
    })
    const subs = repo.listSubscriptions('institution_13f').filter((s) => s.notifyOnNewFiling).slice(0, 5)
    if (subs.length === 0) return []
    const discSvc = await getDisclosureService()
    const observed: ObservedFilingNotice[] = []
    for (const sub of subs) {
      const cik = (sub.externalIdentifier ?? sub.entityId).trim()
      if (!cik) continue
      try {
        const diff = await discSvc.fetch13fInstitutionQuarterlyDiff(cik)
        if (diff.credibility.dataQuality !== 'UNAVAILABLE' && diff.accessionNo) {
          observed.push({
            entityKind: 'institution_13f',
            entityId: sub.entityId,
            filingKey: diff.accessionNo,
            referencedSymbols: diff.holdings.slice(0, 25).map((h) => h.symbol),
            titleZh: `${diff.filerName} 发布 ${diff.reportPeriod} 13F 持仓披露`,
            titleEn: `${diff.filerName} filed ${diff.reportPeriod} Form 13F`,
            summaryZh: `新进 ${diff.newCount} · 增持 ${diff.increasedCount} · 减持 ${diff.decreasedCount} · 清仓 ${diff.exitedCount}`,
            summaryEn: `New ${diff.newCount} · Added ${diff.increasedCount} · Trimmed ${diff.decreasedCount} · Exited ${diff.exitedCount}`,
            filingDate: diff.disclosedAt.slice(0, 10),
            disclosedAt: diff.disclosedAt,
            sourceUrl: diff.secFilingUrl
          })
        }
      } catch {
        // Never abort remaining subscriptions on single-CIK network failure
      }
    }
    if (observed.length === 0) return []
    const heldDirectSymbols = (getRepositories()?.portfolio.listAssets({ includeArchived: false }) ?? []).map(
      (a) => a.symbol
    )
    const outcome = discSvc.checkDisclosureSubscriptionUpdates(repo, observed, {
      heldDirectSymbols
    })
    if (outcome.newInboxItemsWritten <= 0) return []
    const { isoDate } = getBeijingDateAndHhmm(new Date(nowIso))
    return [
      {
        targetKey: 'round5:disclosure_inbox',
        triggerKey: `${isoDate}:${outcome.writtenIds[0] ?? 'batch'}`,
        category: 'alert'
      }
    ]
  }

  const runBackgroundMorningBrief = async (nowIso: string): Promise<DueReminderCandidate | null> => {
    const engine = getEngine()
    if (!engine || !engine.isOpen()) return null
    const prefs = getDailyBriefPrefs()
    if (!prefs.enabled) return null
    const { isoDate: todayBeijing, hhmm } = getBeijingDateAndHhmm(new Date(nowIso))
    if (hhmm < prefs.pushTimeHhMm) return null

    const riskRepo = new PortfolioRiskRepository(engine, {
      writeGate: writeGateBridge,
      nowProvider
    })
    const recent = riskRepo.listRecentBriefs(undefined, 1)
    if (recent.some((b) => b.briefDate === todayBeijing)) {
      return null
    }
    try {
      const briefInput = await buildDailyBriefInput(
        {
          briefDate: todayBeijing,
          privacyMode: prefs.privacySafeNotification || guard.isPrivacyBlurred()
        },
        nowIso
      )
      generateMorningDailyBrief({
        ...briefInput,
        generatedAt: nowIso,
        riskRepo
      })
      return {
        targetKey: 'round5:daily_brief',
        triggerKey: todayBeijing,
        category: 'alert'
      }
    } catch {
      return null
    }
  }

  return {
    cleanupLegacySocialKeys: () => cleanupLegacySocialProviderKeys(getEngine(), writeGateBridge),
    getDailyBriefPrefs,
    getMarketDataSourcePreference,
    setMarketDataSourcePreference: (preference: MarketDataSourcePreference) => {
      const parsed = setMarketDataSourcePreferenceSchema.parse({ preference })
      const engine = requireEngine()
      writeLocalPrefJson(
        engine,
        writeGateBridge,
        PREF_KEY_MARKET_DATA_SOURCE,
        parsed.preference,
        nowProvider().toISOString()
      )
      return parsed.preference
    },
    getCachedUsTop50Earnings: () => {
      const cached = calendarService?.getCachedUsTop50Earnings()
      if (!cached) return []
      return cached.rows
        .filter((r) => typeof r.nextEarningsDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.nextEarningsDate))
        .map((r) => ({
          symbol: r.symbol,
          companyName: r.name || null,
          earningsDate: r.nextEarningsDate!,
          timing: null
        }))
    },
    runBackgroundDrawdownAlerts,
    runBackgroundDisclosureCheck,
    runBackgroundMorningBrief,
    getMarketFeedService: () => feedService
  }
}
