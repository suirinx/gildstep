import { z } from 'zod'
import {
  AGENT_API_KEY_PROTOCOLS,
  AGENT_DATA_SHARING_MODES,
  CURRENCIES,
  IMPORT_PRESET_IDS,
  MARKETS,
  VIEW_SCOPES
} from '../types/domain'
import { NL_QUICK_ENTRY_EVENT_TYPES, NL_QUICK_ENTRY_SCHEMA_VERSION } from '../engine/nlQuickEntry'

const isoDateRe = /^\d{4}-\d{2}-\d{2}$/
const safeIsoDateSchema = z.string().regex(isoDateRe)
const safeViewScopeSchema = z.enum(VIEW_SCOPES)
const safeCurrencySchema = z.enum(CURRENCIES)
const safeMarketSchema = z.enum(MARKETS)

export const getTwrrBenchmarkOverlaySchema = z
  .object({
    scope: safeViewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional(),
    benchmarkSymbol: z.enum(['^GSPC', '^NDX', '000300.SH']).optional(),
    fxAdjusted: z.boolean().optional(),
    startDate: safeIsoDateSchema.optional(),
    endDate: safeIsoDateSchema.optional(),
    refreshOnline: z.boolean().optional()
  })
  .strict()
  .optional()

export const getThreeFactorAttributionSchema = z
  .object({
    scope: safeViewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional(),
    startDate: safeIsoDateSchema.optional(),
    endDate: safeIsoDateSchema.optional()
  })
  .strict()
  .optional()

export const getDividendCalendarV14Schema = z
  .object({
    asOfDate: safeIsoDateSchema.optional(),
    defaultTaxPreset: z
      .enum(['us_nra_30', 'us_treaty_10', 'hk_h_share_10', 'cn_a_exempt_0', 'custom'])
      .optional(),
    customTaxRateBps: z.number().int().min(0).max(5000).optional()
  })
  .strict()
  .optional()

export const runWhatIfStressSchema = z
  .object({
    scope: safeViewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional(),
    scenario: z
      .object({
        scenarioId: z.string().trim().min(1).max(120),
        marketShockBps: z.record(z.string(), z.number().int().min(-9900).max(30000)).optional(),
        assetClassShockBps: z.record(z.string(), z.number().int().min(-9900).max(30000)).optional(),
        fxShockBpsByCurrency: z.record(z.string(), z.number().int().min(-9900).max(30000)).optional()
      })
      .strict()
  })
  .strict()

export const simulateLumpSumVsDcaSchema = z
  .object({
    deployAmountBaseMinor: z.number().int().positive().max(1_000_000_000_000_000),
    monthsN: z.number().int().min(1).max(60),
    feeBps: z.number().int().min(0).max(1000).optional(),
    cashMonthlyReturnBps: z.number().int().min(-2000).max(5000).optional(),
    scope: safeViewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional(),
    buckets: z
      .array(
        z
          .object({
            bucketId: z.string().trim().min(1).max(80),
            currentValueBaseMinor: z.number().int().min(0).max(1_000_000_000_000_000),
            targetWeightBps: z.number().int().min(0).max(10_000)
          })
          .strict()
      )
      .max(40)
      .optional(),
    monthlyReturnBpsByBucket: z
      .record(z.string(), z.number().int().min(-9500).max(50000))
      .optional()
  })
  .strict()

export const saveDirectApiKeyConfigSchema = z
  .object({
    apiKey: z.string().trim().min(1).max(2048).optional(),
    protocol: z.enum(AGENT_API_KEY_PROTOCOLS).optional(),
    baseUrl: z.string().trim().min(1).max(512).optional(),
    model: z.string().trim().min(1).max(120).optional(),
    dataSharingMode: z.enum(AGENT_DATA_SHARING_MODES).optional(),
    setAsPreferred: z.boolean().optional()
  })
  .strict()

export const updateWeeklyPatrolScheduleSchema = z
  .object({
    enabled: z.boolean().optional(),
    dayOfWeek: z.number().int().min(0).max(6).optional(),
    hourLocal: z.number().int().min(0).max(23).optional()
  })
  .strict()

export const runWeeklyPatrolNowSchema = z
  .object({
    locale: z.enum(['zh-CN', 'en']).optional(),
    emitToSync: z.boolean().optional()
  })
  .strict()
  .optional()

export const parseNlQuickEntrySchema = z
  .object({
    rawText: z.string().trim().min(1).max(4000),
    referenceDate: safeIsoDateSchema.optional(),
    defaultCurrency: safeCurrencySchema.optional(),
    useAiAssist: z.boolean().optional()
  })
  .strict()

export const nlQuickEntryDraftV1Schema = z
  .object({
    schemaVersion: z.literal(NL_QUICK_ENTRY_SCHEMA_VERSION),
    draftId: z.string().trim().min(1).max(120),
    source: z.enum(['rule_parser', 'ai_assisted']),
    eventType: z.enum(NL_QUICK_ENTRY_EVENT_TYPES),
    eventDate: safeIsoDateSchema,
    symbol: z.string().trim().max(40).nullable(),
    market: safeMarketSchema.nullable(),
    accountHint: z.string().trim().max(120).nullable(),
    currency: safeCurrencySchema,
    quantityStr: z.string().trim().max(40).nullable(),
    unitPriceStr: z.string().trim().max(40).nullable(),
    grossAmountStr: z.string().trim().max(40).nullable(),
    feeStr: z.string().trim().max(40).nullable(),
    taxStr: z.string().trim().max(40).nullable(),
    note: z.string().trim().max(400).nullable(),
    confidence: z.enum(['high', 'medium', 'low']),
    validationErrors: z.array(z.string().max(200)).max(20),
    warnings: z.array(z.string().max(200)).max(20),
    requiresConfirmation: z.literal(true)
  })
  .strict()

export const confirmNlQuickEntryDraftSchema = z
  .object({
    draft: nlQuickEntryDraftV1Schema,
    accountId: z.string().trim().min(1).max(128),
    targetAccountId: z.string().trim().min(1).max(128).nullable().optional(),
    cashAccountId: z.string().trim().min(1).max(128).nullable().optional(),
    linkCashAccount: z.boolean().optional(),
    market: safeMarketSchema.optional(),
    name: z.string().trim().min(1).max(160).optional()
  })
  .strict()

export const enterDemoSandboxSchema = z
  .object({
    locale: z.enum(['zh-CN', 'en']).optional(),
    demoAnchorDate: safeIsoDateSchema.optional()
  })
  .strict()
  .optional()

export const getImportSampleCsvSchema = z
  .object({
    presetId: z.enum(IMPORT_PRESET_IDS)
  })
  .strict()

export const listStrategyTagsSchema = z
  .object({
    scope: safeViewScopeSchema.optional(),
    groupScopeKey: z.string().trim().min(1).max(128).optional()
  })
  .strict()
  .optional()

export const setAssetStrategyTagsSchema = z
  .object({
    assetId: z.string().trim().min(1).max(128),
    strategyTags: z.array(z.string().trim().min(1).max(48)).max(12),
    goalBucket: z.string().trim().min(1).max(48).nullable().optional()
  })
  .strict()

export const upsertCustomStrategyTagSchema = z
  .object({
    id: z.string().trim().min(1).max(48).optional(),
    nameZh: z.string().trim().min(1).max(40),
    nameEn: z.string().trim().min(1).max(40),
    kind: z.enum(['strategy', 'goal_bucket']).optional(),
    color: z.string().trim().min(1).max(32).optional()
  })
  .strict()

export const deleteCustomStrategyTagSchema = z
  .object({
    tagId: z.string().trim().min(1).max(48)
  })
  .strict()

export const saveDesktopS3ConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    endpointUrl: z.string().trim().max(512).optional(),
    region: z.string().trim().max(64).optional(),
    bucket: z.string().trim().max(128).optional(),
    prefix: z.string().trim().max(256).optional(),
    addressingStyle: z.enum(['path', 'virtual_host']).optional(),
    accessKeyId: z.string().trim().max(256).optional(),
    secretAccessKey: z.string().trim().max(512).optional(),
    clearSecretAccessKey: z.boolean().optional()
  })
  .strict()

export const previewOverwriteSyncSchema = z
  .object({
    direction: z.enum(['push_overwrite_remote', 'pull_overwrite_local']),
    targetFolderPath: z.string().trim().min(1).max(1024).optional(),
    targetFilePath: z.string().trim().min(1).max(1024).optional(),
    passphrase: z.string().min(1).max(256),
    locale: z.enum(['zh-CN', 'en']).optional()
  })
  .strict()

export const executeOverwriteSyncSchema = z
  .object({
    direction: z.enum(['push_overwrite_remote', 'pull_overwrite_local']),
    targetFolderPath: z.string().trim().min(1).max(1024).optional(),
    targetFilePath: z.string().trim().min(1).max(1024).optional(),
    passphrase: z.string().min(1).max(256),
    confirmedOverwrite: z.boolean(),
    previewToken: z.string().trim().min(1).max(128).optional(),
    locale: z.enum(['zh-CN', 'en']).optional()
  })
  .strict()
