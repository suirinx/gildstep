import path from 'node:path'
import { getAppLocale } from '../../../shared/i18n/core'
import type {
  AccountType,
  AgentProviderId,
  AssetClass,
  AutoOrderRuleKind,
  AutoOrderRuleStatus,
  AutoOrderSide,
  BrokerLiveOrderSide,
  BrokerLiveOrderTif,
  BrokerLiveOrderType,
  BrokerLiveProviderId,
  BrokerOrderIntentInput,
  ColorConvention,
  DecisionSignalStatus,
  DisplayCurrencyCode,
  McpAccessMode,
  PriceUnit,
  QuoteMode,
  ThemeMode,
  TrackingMode
} from '../../../shared/types/domain'
import {
  ACCOUNT_TYPES,
  ASSET_CLASSES,
  BROKER_LIVE_ORDER_SIDES,
  BROKER_LIVE_ORDER_TIFS,
  BROKER_LIVE_ORDER_TYPES,
  BROKER_LIVE_PROVIDER_IDS,
  COLOR_CONVENTIONS,
  DECISION_SIGNAL_STATUSES,
  DISPLAY_CURRENCIES,
  PRICE_UNITS,
  QUOTE_MODES,
  THEME_MODES,
  TRACKING_MODES,
  isNonInvestmentAssetClass
} from '../../../shared/types/domain'
import { inferCurrencyForMarket } from '../../../shared/engine/preTradeSimulator'
import type { RecordTradeInput, UpdateSettingsInput } from '../../../shared/types/ipc'
import {
  MCP_FORBIDDEN_BROKER_POLICY_KEY_RE,
  MCP_FORBIDDEN_BROKER_POLICY_VALUE_RE,
  type McpBrokerTradeToolName,
  type McpDestructiveToolName,
  type McpWriteToolName
} from './mcpToolMetadata'
import {
  McpPolicyError,
  containsLiveBridgeMode,
  extractBackupPath,
  findForbiddenSecretKey,
  inferDefaultAssetClassForMarket,
  inferDefaultPriceUnitForMarket,
  isValidIsoCalendarDate,
  parseAdjMode,
  parseOptionalBoundedInt,
  parseOptionalCurrency,
  parseOptionalIsoDate,
  parseOptionalNonNegativeInt,
  parseOptionalNullablePositiveInt,
  parseOptionalNullableString,
  parseRequiredCurrency,
  parseRequiredMarket,
  parseRequiredNonEmptyString,
  parseRequiredPositiveInt,
  parseRequiredSymbol,
  parseStrategyLens,
  validateBackupPathForRestore
} from './mcpPrivacyHelpers'
import type { McpReposAccess } from './mcpService'

const ALLOWED_APP_PREFERENCE_KEYS = new Set([
  'displayCurrency',
  'theme',
  'colorConvention',
  'obligationReserveWindowDays',
  'quoteRefreshIntervalMinutes',
  'privacyBlurDefault',
  'privacyBlurOnUnfocus',
  'autoLockIdleMinutes',
  'lockOnSystemSleep'
])

const ALLOWED_MCP_TRADE_TYPES = new Set(['BUY', 'SELL', 'DIVIDEND', 'INTEREST'] as const)
const ALLOWED_AUTO_RULE_KINDS = new Set<AutoOrderRuleKind>([
  'limit_up_breakout',
  'pullback_buy',
  'stop_profit_loss',
  'manual_conditional'
])
const ALLOWED_AUTO_RULE_STATUSES = new Set<AutoOrderRuleStatus>([
  'active',
  'paused',
  'triggered',
  'cancelled',
  'expired'
])
const ALLOWED_SESSION_PROVIDERS = new Set<AgentProviderId | 'copy_only'>([
  'agy',
  'codex',
  'claude',
  'ollama',
  'custom_cli',
  'copy_only'
])

const ALLOWED_GOAL_CATEGORIES = new Set(['emergency', 'home', 'education', 'fire', 'custom'] as const)
const ALLOWED_SIP_FREQUENCIES = new Set(['weekly', 'biweekly', 'monthly'] as const)

export type DestructiveEntityKind =
  | 'account'
  | 'asset'
  | 'research_report'
  | 'research_session'
  | 'paper_account_reset'

export type DestructivePlan =
  | {
      toolName: 'destructive_delete_entity'
      entityKind: DestructiveEntityKind
      id: string | null
      reason: string
      initialCashMinor?: number
      riskLevel: 'high' | 'critical'
      actionSummary: string
      impactDetail: string
    }
  | {
      toolName: 'destructive_restore_or_reset'
      action: 'reset_demo_profile' | 'restore_verified_backup'
      backupPath: string | null
      reason: string
      riskLevel: 'critical'
      actionSummary: string
      impactDetail: string
    }

export interface McpWriteToolExecutionContext {
  nowProvider: () => Date
  onBackupCreated?: (backupPath: string) => void
}

// ---------------------------------------------------------------------------
// Standard Write Tool Validators & Dispatchers (Tools 22..30)
// ---------------------------------------------------------------------------

export function parseAllowedAppPreferences(args: Record<string, unknown>): UpdateSettingsInput {
  const keys = Object.keys(args)
  if (keys.length === 0) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'update_app_preferences requires at least one non-secret preference field',
      'error'
    )
  }
  const patch: UpdateSettingsInput = {}
  for (const key of keys) {
    if (!ALLOWED_APP_PREFERENCE_KEYS.has(key)) {
      throw new McpPolicyError(
        'FORBIDDEN_ARGUMENT',
        `Setting "${key}" cannot be mutated via MCP (only non-secret display preferences are permitted)`,
        'blocked'
      )
    }
  }

  if (args.displayCurrency !== undefined) {
    if (
      typeof args.displayCurrency !== 'string' ||
      !(DISPLAY_CURRENCIES as readonly string[]).includes(args.displayCurrency)
    ) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `displayCurrency must be one of: ${DISPLAY_CURRENCIES.join(', ')}`,
        'error'
      )
    }
    patch.displayCurrency = args.displayCurrency as DisplayCurrencyCode
  }
  if (args.theme !== undefined) {
    if (typeof args.theme !== 'string' || !(THEME_MODES as readonly string[]).includes(args.theme)) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `theme must be one of: ${THEME_MODES.join(', ')}`,
        'error'
      )
    }
    patch.theme = args.theme as ThemeMode
  }
  if (args.colorConvention !== undefined) {
    if (
      typeof args.colorConvention !== 'string' ||
      !(COLOR_CONVENTIONS as readonly string[]).includes(args.colorConvention)
    ) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `colorConvention must be one of: ${COLOR_CONVENTIONS.join(', ')}`,
        'error'
      )
    }
    patch.colorConvention = args.colorConvention as ColorConvention
  }
  if (args.obligationReserveWindowDays !== undefined) {
    const days = args.obligationReserveWindowDays
    if (typeof days !== 'number' || !Number.isSafeInteger(days) || days < 1 || days > 365) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'obligationReserveWindowDays must be an integer between 1 and 365',
        'error'
      )
    }
    patch.obligationReserveWindowDays = days
  }
  if (args.quoteRefreshIntervalMinutes !== undefined) {
    const mins = args.quoteRefreshIntervalMinutes
    if (typeof mins !== 'number' || !Number.isSafeInteger(mins) || mins < 1 || mins > 1440) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'quoteRefreshIntervalMinutes must be an integer between 1 and 1440',
        'error'
      )
    }
    patch.quoteRefreshIntervalMinutes = mins
  }
  if (args.privacyBlurDefault !== undefined) {
    if (typeof args.privacyBlurDefault !== 'boolean') {
      throw new McpPolicyError('INVALID_ARGUMENT', 'privacyBlurDefault must be a boolean', 'error')
    }
    patch.privacyBlurDefault = args.privacyBlurDefault
  }
  if (args.privacyBlurOnUnfocus !== undefined) {
    if (typeof args.privacyBlurOnUnfocus !== 'boolean') {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'privacyBlurOnUnfocus must be a boolean',
        'error'
      )
    }
    patch.privacyBlurOnUnfocus = args.privacyBlurOnUnfocus
  }
  if (args.autoLockIdleMinutes !== undefined) {
    const mins = args.autoLockIdleMinutes
    if (typeof mins !== 'number' || !Number.isSafeInteger(mins) || mins < 0 || mins > 1440) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'autoLockIdleMinutes must be an integer between 0 and 1440',
        'error'
      )
    }
    patch.autoLockIdleMinutes = mins
  }
  if (args.lockOnSystemSleep !== undefined) {
    if (typeof args.lockOnSystemSleep !== 'boolean') {
      throw new McpPolicyError('INVALID_ARGUMENT', 'lockOnSystemSleep must be a boolean', 'error')
    }
    patch.lockOnSystemSleep = args.lockOnSystemSleep
  }

  return patch
}

export function parseRecordTradeArgs(
  args: Record<string, unknown>,
  nowProvider: () => Date
): RecordTradeInput {
  const rawType = args.eventType
  if (
    typeof rawType !== 'string' ||
    !(ALLOWED_MCP_TRADE_TYPES as ReadonlySet<string>).has(rawType)
  ) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'eventType must be one of BUY, SELL, DIVIDEND, INTEREST',
      'error'
    )
  }
  const eventType = rawType as 'BUY' | 'SELL' | 'DIVIDEND' | 'INTEREST'

  const eventDate = parseRequiredNonEmptyString(args.eventDate, 'eventDate', 10)
  if (!isValidIsoCalendarDate(eventDate)) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `eventDate "${eventDate}" must be a valid ISO calendar date (YYYY-MM-DD)`,
      'error'
    )
  }
  const todayIso = nowProvider().toISOString().slice(0, 10)
  if (eventDate > todayIso) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `Future eventDate "${eventDate}" is strictly rejected (today=${todayIso})`,
      'blocked'
    )
  }

  const accountId = parseRequiredNonEmptyString(args.accountId, 'accountId', 120)
  const assetId =
    eventType === 'BUY' || eventType === 'SELL'
      ? parseRequiredNonEmptyString(args.assetId, 'assetId', 120)
      : (parseOptionalNullableString(args.assetId, 'assetId', 120) ?? null)
  const cashAccountId = parseOptionalNullableString(args.cashAccountId, 'cashAccountId', 120) ?? null
  const linkCashAccount =
    args.linkCashAccount === undefined ? true : Boolean(args.linkCashAccount)
  const grossAmountMinor = parseRequiredPositiveInt(args.grossAmountMinor, 'grossAmountMinor')
  const currency = parseRequiredCurrency(args.currency, 'currency')

  const quantityScaled =
    eventType === 'BUY' || eventType === 'SELL'
      ? parseRequiredPositiveInt(args.quantityScaled, 'quantityScaled')
      : (parseOptionalNullablePositiveInt(args.quantityScaled, 'quantityScaled') ?? undefined)
  const unitPriceScaled =
    eventType === 'BUY' || eventType === 'SELL'
      ? parseRequiredPositiveInt(args.unitPriceScaled, 'unitPriceScaled')
      : (parseOptionalNullablePositiveInt(args.unitPriceScaled, 'unitPriceScaled') ?? undefined)
  const feeMinor = parseOptionalNonNegativeInt(args.feeMinor, 'feeMinor') ?? 0
  const taxMinor = parseOptionalNonNegativeInt(args.taxMinor, 'taxMinor') ?? 0
  const txFxRateMicros =
    parseOptionalNullablePositiveInt(args.txFxRateMicros, 'txFxRateMicros') ?? undefined
  const note = parseOptionalNullableString(args.note, 'note', 500) ?? null

  let journal: RecordTradeInput['journal'] = null
  if (args.journal !== undefined && args.journal !== null) {
    if (typeof args.journal !== 'object' || Array.isArray(args.journal)) {
      throw new McpPolicyError('INVALID_ARGUMENT', 'journal must be an object', 'error')
    }
    const jObj = args.journal as Record<string, unknown>
    journal = {
      thesis: parseRequiredNonEmptyString(jObj.thesis, 'journal.thesis', 2000),
      strategyTag: parseOptionalNullableString(jObj.strategyTag, 'journal.strategyTag', 80) ?? null,
      emotionTag: parseOptionalNullableString(jObj.emotionTag, 'journal.emotionTag', 80) ?? null,
      targetPriceScaled:
        parseOptionalNullablePositiveInt(jObj.targetPriceScaled, 'journal.targetPriceScaled') ?? null,
      stopLossPriceScaled:
        parseOptionalNullablePositiveInt(
          jObj.stopLossPriceScaled,
          'journal.stopLossPriceScaled'
        ) ?? null
    }
  }

  return {
    eventType,
    eventDate,
    accountId,
    assetId,
    cashAccountId,
    linkCashAccount,
    quantityScaled,
    unitPriceScaled,
    grossAmountMinor,
    feeMinor,
    taxMinor,
    currency,
    txFxRateMicros,
    note,
    journal
  }
}

export function preValidateMcpWriteTool(
  toolName: McpWriteToolName,
  args: Record<string, unknown>,
  nowProvider: () => Date
): void {
  // Bottom Line #3: Unconditionally reject live_bridge EVEN BEFORE touching repos/backup!
  if (toolName === 'manage_paper_execution') {
    if (containsLiveBridgeMode(args)) {
      throw new McpPolicyError(
        'LIVE_DISPATCH_FORBIDDEN',
        'Live broker dispatch (executionMode="live_bridge") is strictly forbidden via MCP even in full_control mode',
        'blocked'
      )
    }
  }

  // Bottom Line #1: Strictly allowlist app preferences before backup/mutation
  if (toolName === 'update_app_preferences') {
    parseAllowedAppPreferences(args)
  }

  // Reject future dates or malformed trade payloads before backup/mutation
  if (toolName === 'record_trade_event') {
    parseRecordTradeArgs(args, nowProvider)
  }

  // Non-destructive guard & onboarding validation on manage_asset_or_account
  if (toolName === 'manage_asset_or_account') {
    const assertNonDestructiveItem = (item: Record<string, unknown>, label: string): void => {
      if (item.archived === true || item.action === 'delete' || item.action === 'archive') {
        throw new McpPolicyError(
          'FORBIDDEN_ARGUMENT',
          `${label} is strictly non-destructive; use destructive_delete_entity for archiving/deleting`,
          'blocked'
        )
      }
      if (item.openingDate !== undefined && item.openingDate !== null) {
        const openingDate = parseRequiredNonEmptyString(item.openingDate, `${label}.openingDate`, 10)
        if (!isValidIsoCalendarDate(openingDate)) {
          throw new McpPolicyError(
            'INVALID_ARGUMENT',
            `${label}.openingDate "${openingDate}" must be a valid ISO calendar date (YYYY-MM-DD)`,
            'error'
          )
        }
        const todayIso = nowProvider().toISOString().slice(0, 10)
        if (openingDate > todayIso) {
          throw new McpPolicyError(
            'INVALID_ARGUMENT',
            `Future ${label}.openingDate "${openingDate}" is strictly rejected (today=${todayIso})`,
            'blocked'
          )
        }
      }
    }

    if (args.dryRun !== undefined && typeof args.dryRun !== 'boolean') {
      throw new McpPolicyError('INVALID_ARGUMENT', 'dryRun must be a boolean', 'error')
    }

    assertNonDestructiveItem(args, 'manage_asset_or_account')

    if (args.batchItems !== undefined) {
      if (!Array.isArray(args.batchItems) || args.batchItems.length === 0 || args.batchItems.length > 50) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          'batchItems must be a non-empty array with at most 50 onboarding items',
          'error'
        )
      }
      for (let i = 0; i < args.batchItems.length; i += 1) {
        const raw = args.batchItems[i]
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new McpPolicyError(
            'INVALID_ARGUMENT',
            `batchItems[${i}] must be a JSON object`,
            'error'
          )
        }
        const rec = raw as Record<string, unknown>
        assertNonDestructiveItem(rec, `batchItems[${i}]`)
        if (rec.entityKind !== 'account' && rec.entityKind !== 'asset') {
          throw new McpPolicyError(
            'INVALID_ARGUMENT',
            `batchItems[${i}].entityKind must be "account" or "asset"`,
            'error'
          )
        }
      }
    } else if (args.entityKind !== 'account' && args.entityKind !== 'asset') {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'manage_asset_or_account requires entityKind ("account" or "asset") or batchItems',
        'error'
      )
    }
  }
}

export async function executeMcpWriteTool(
  toolName: McpWriteToolName,
  args: Record<string, unknown>,
  repos: McpReposAccess,
  accessMode: McpAccessMode,
  preWriteBackupPath: string | null,
  ctx: McpWriteToolExecutionContext
): Promise<{
  data: Record<string, unknown>
  summary: string
  backupPath?: string | null
}> {
  // 22. record_trade_event
  if (toolName === 'record_trade_event') {
    const tradeInput = parseRecordTradeArgs(args, ctx.nowProvider)
    const created = repos.portfolio.recordTrade(tradeInput, { source: 'system' })
    return {
      data: {
        mode: accessMode,
        eventId: created.event.id,
        eventType: created.event.eventType,
        eventDate: created.event.eventDate,
        accountId: tradeInput.accountId,
        assetId: tradeInput.assetId ?? null,
        grossAmountMinor: tradeInput.grossAmountMinor,
        currency: tradeInput.currency,
        positionEntryCount: created.positionEntries.length,
        cashEntryCount: created.cashEntries.length,
        backupPath: preWriteBackupPath
      },
      summary: `Recorded ${created.event.eventType} on ${created.event.eventDate} (${created.event.id})`
    }
  }

  // 23. manage_watchlist
  if (toolName === 'manage_watchlist') {
    const action = args.action
    if (action === 'add') {
      const symbol = parseRequiredSymbol(args.symbol)
      const market = parseRequiredMarket(args.market)
      const name = parseRequiredNonEmptyString(args.name ?? symbol, 'name', 120)
      const currency = parseOptionalCurrency(args.currency) ?? inferCurrencyForMarket(market)
      const priceUnit =
        args.priceUnit !== undefined
          ? (PRICE_UNITS as readonly string[]).includes(String(args.priceUnit))
            ? (args.priceUnit as PriceUnit)
            : (() => {
                throw new McpPolicyError(
                  'INVALID_ARGUMENT',
                  `Invalid priceUnit: ${String(args.priceUnit)}`,
                  'error'
                )
              })()
          : inferDefaultPriceUnitForMarket(market)
      const assetClass =
        args.assetClass !== undefined
          ? (ASSET_CLASSES as readonly string[]).includes(String(args.assetClass))
            ? (args.assetClass as AssetClass)
            : (() => {
                throw new McpPolicyError(
                  'INVALID_ARGUMENT',
                  `Invalid assetClass: ${String(args.assetClass)}`,
                  'error'
                )
              })()
          : inferDefaultAssetClassForMarket(market)

      const item = repos.portfolio.addWatchlistItem({
        symbol,
        market,
        name,
        currency,
        priceUnit,
        assetClass,
        targetBuyPriceScaled:
          parseOptionalNullablePositiveInt(args.targetBuyPriceScaled, 'targetBuyPriceScaled') ??
          null,
        drawdownFromHighBps:
          args.drawdownFromHighBps === undefined || args.drawdownFromHighBps === null
            ? null
            : parseOptionalBoundedInt(args.drawdownFromHighBps, 0, 0, 10_000),
        high52wPriceScaled:
          parseOptionalNullablePositiveInt(args.high52wPriceScaled, 'high52wPriceScaled') ?? null,
        thesisNote: parseOptionalNullableString(args.thesisNote, 'thesisNote', 1000) ?? null,
        strategyTag: parseOptionalNullableString(args.strategyTag, 'strategyTag', 80) ?? null
      })
      return {
        data: {
          mode: accessMode,
          action: 'add',
          item,
          backupPath: preWriteBackupPath
        },
        summary: `Added watchlist item ${item.market}:${item.symbol} (${item.id})`
      }
    }

    if (action === 'update') {
      const id = parseRequiredNonEmptyString(args.id, 'id', 120)
      const updated = repos.portfolio.updateWatchlistItem({
        id,
        name:
          args.name !== undefined
            ? parseRequiredNonEmptyString(args.name, 'name', 120)
            : undefined,
        targetBuyPriceScaled: parseOptionalNullablePositiveInt(
          args.targetBuyPriceScaled,
          'targetBuyPriceScaled'
        ),
        drawdownFromHighBps:
          args.drawdownFromHighBps === undefined
            ? undefined
            : args.drawdownFromHighBps === null
              ? null
              : parseOptionalBoundedInt(args.drawdownFromHighBps, 0, 0, 10_000),
        high52wPriceScaled: parseOptionalNullablePositiveInt(
          args.high52wPriceScaled,
          'high52wPriceScaled'
        ),
        thesisNote: parseOptionalNullableString(args.thesisNote, 'thesisNote', 1000),
        strategyTag: parseOptionalNullableString(args.strategyTag, 'strategyTag', 80),
        latestPriceScaled: parseOptionalNullablePositiveInt(
          args.latestPriceScaled,
          'latestPriceScaled'
        ),
        latestQuoteAt: parseOptionalNullableString(args.latestQuoteAt, 'latestQuoteAt', 64),
        alertRuleId: parseOptionalNullableString(args.alertRuleId, 'alertRuleId', 120)
      })
      return {
        data: {
          mode: accessMode,
          action: 'update',
          item: updated,
          backupPath: preWriteBackupPath
        },
        summary: `Updated watchlist item ${updated.market}:${updated.symbol} (${updated.id})`
      }
    }

    if (action === 'remove') {
      const id = parseRequiredNonEmptyString(args.id, 'id', 120)
      const res = repos.portfolio.removeWatchlistItem(id)
      return {
        data: {
          mode: accessMode,
          action: 'remove',
          id,
          deleted: res.deleted,
          backupPath: preWriteBackupPath
        },
        summary: `Removed watchlist item ${id} (deleted=${res.deleted})`
      }
    }

    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'manage_watchlist action must be "add", "update", or "remove"',
      'error'
    )
  }

  // 24. manage_asset_or_account (strictly non-destructive single or batch onboarding + dryRun preview)
  if (toolName === 'manage_asset_or_account') {
    const dryRun = args.dryRun === true
    const todayIso = ctx.nowProvider().toISOString().slice(0, 10)

    const resolveAccountPayload = (item: Record<string, unknown>) => {
      const id = item.id !== undefined ? parseRequiredNonEmptyString(item.id, 'id', 120) : undefined
      const existing = id ? repos.portfolio.getAccountById(id) : null
      const name =
        item.name !== undefined
          ? parseRequiredNonEmptyString(item.name, 'name', 120)
          : existing?.name
      if (!name) {
        throw new McpPolicyError('INVALID_ARGUMENT', 'name is required to create an account', 'error')
      }
      const institution =
        item.institution !== undefined
          ? (parseOptionalNullableString(item.institution, 'institution', 120) ?? '')
          : (existing?.institution ?? '')
      const rawAccountType = item.accountType ?? existing?.accountType ?? 'broker'
      if (
        typeof rawAccountType !== 'string' ||
        !(ACCOUNT_TYPES as readonly string[]).includes(rawAccountType)
      ) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          `Invalid accountType: ${String(rawAccountType)}`,
          'error'
        )
      }
      const defaultCurrency =
        parseOptionalCurrency(item.defaultCurrency, 'defaultCurrency') ??
        existing?.defaultCurrency ??
        'CNY'
      const isLiquidCash =
        item.isLiquidCash !== undefined
          ? Boolean(item.isLiquidCash)
          : (existing?.isLiquidCash ?? true)
      const includeInInvestment =
        item.includeInInvestment !== undefined
          ? Boolean(item.includeInInvestment)
          : (existing?.includeInInvestment ?? true)
      let groupId =
        item.groupId !== undefined
          ? parseRequiredNonEmptyString(item.groupId, 'groupId', 120)
          : existing?.groupId
      if (!groupId) {
        const groups =
          typeof repos.portfolio.listGroups === 'function' ? repos.portfolio.listGroups() : []
        groupId =
          groups.find((g) => g.isDefault && g.scope === 'investment')?.id ??
          groups[0]?.id ??
          'grp-default-invest'
      }
      const notes =
        item.notes !== undefined
          ? parseOptionalNullableString(item.notes, 'notes', 500)
          : existing?.notes ?? null
      const refKey =
        item.refKey !== undefined
          ? parseRequiredNonEmptyString(item.refKey, 'refKey', 80)
          : null

      return {
        existing,
        refKey,
        payload: {
          id,
          name,
          institution,
          accountType: rawAccountType as AccountType,
          defaultCurrency,
          isLiquidCash,
          includeInInvestment,
          groupId,
          notes
        }
      }
    }

    const resolveOpeningSpec = (
      item: Record<string, unknown>,
      assetCurrency: ReturnType<typeof inferCurrencyForMarket>
    ) => {
      const hasOpening =
        item.openingQuantityScaled !== undefined ||
        item.openingUnitPriceScaled !== undefined ||
        item.openingAmountMinor !== undefined ||
        item.openingDate !== undefined
      if (!hasOpening) return null

      const quantityScaled = parseRequiredPositiveInt(
        item.openingQuantityScaled,
        'openingQuantityScaled'
      )
      const unitPriceScaled = parseRequiredPositiveInt(
        item.openingUnitPriceScaled,
        'openingUnitPriceScaled'
      )
      const currency =
        parseOptionalCurrency(item.openingCurrency, 'openingCurrency') ?? assetCurrency
      const grossAmountMinor =
        item.openingAmountMinor !== undefined
          ? parseRequiredPositiveInt(item.openingAmountMinor, 'openingAmountMinor')
          : Math.max(1, Math.round((quantityScaled / 1e8) * (unitPriceScaled / 1e6) * 100))
      const eventDate =
        item.openingDate !== undefined && item.openingDate !== null
          ? parseRequiredNonEmptyString(item.openingDate, 'openingDate', 10)
          : todayIso
      if (!isValidIsoCalendarDate(eventDate)) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          `openingDate "${eventDate}" must be a valid ISO calendar date (YYYY-MM-DD)`,
          'error'
        )
      }
      if (eventDate > todayIso) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          `Future openingDate "${eventDate}" is strictly rejected (today=${todayIso})`,
          'blocked'
        )
      }
      const note =
        parseOptionalNullableString(item.openingNote, 'openingNote', 500) ??
        'MCP batch onboarding opening position'

      return {
        eventType: 'OPENING_POSITION' as const,
        eventDate,
        quantityScaled,
        unitPriceScaled,
        grossAmountMinor,
        feeMinor: 0,
        taxMinor: 0,
        currency,
        linkCashAccount: false,
        note
      }
    }

    const resolveAssetPayload = (
      item: Record<string, unknown>,
      batchAccountRefMap: ReadonlyMap<string, string>
    ) => {
      const id = item.id !== undefined ? parseRequiredNonEmptyString(item.id, 'id', 120) : undefined
      const existing = id ? repos.portfolio.getAssetById(id) : null
      const symbol =
        item.symbol !== undefined ? parseRequiredSymbol(item.symbol) : existing?.symbol
      const market =
        item.market !== undefined ? parseRequiredMarket(item.market) : existing?.market
      const name =
        item.name !== undefined
          ? parseRequiredNonEmptyString(item.name, 'name', 120)
          : (existing?.name ?? symbol)

      let accountId: string | undefined
      const rawAccountRef =
        item.accountRef !== undefined
          ? parseRequiredNonEmptyString(item.accountRef, 'accountRef', 80)
          : null
      if (rawAccountRef) {
        accountId = batchAccountRefMap.get(rawAccountRef)
        if (!accountId) {
          throw new McpPolicyError(
            'INVALID_ARGUMENT',
            `Unknown accountRef "${rawAccountRef}" — ensure a matching account item with refKey="${rawAccountRef}" is included in batchItems`,
            'error'
          )
        }
      } else if (item.accountId !== undefined) {
        const rawAccId = parseRequiredNonEmptyString(item.accountId, 'accountId', 120)
        accountId = batchAccountRefMap.get(rawAccId) ?? rawAccId
      } else {
        accountId = existing?.accountId
      }

      if (!symbol || !market || !name || !accountId) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          'symbol, market, name, and accountId (or accountRef) are required to create an asset',
          'error'
        )
      }
      const rawAssetClass =
        item.assetClass ?? existing?.assetClass ?? inferDefaultAssetClassForMarket(market)
      if (
        typeof rawAssetClass !== 'string' ||
        !(ASSET_CLASSES as readonly string[]).includes(rawAssetClass)
      ) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          `Invalid assetClass: ${String(rawAssetClass)}`,
          'error'
        )
      }
      const assetClass = rawAssetClass as AssetClass
      const currency =
        parseOptionalCurrency(item.currency) ??
        existing?.currency ??
        inferCurrencyForMarket(market)
      const rawPriceUnit =
        item.priceUnit ?? existing?.priceUnit ?? inferDefaultPriceUnitForMarket(market)
      if (
        typeof rawPriceUnit !== 'string' ||
        !(PRICE_UNITS as readonly string[]).includes(rawPriceUnit)
      ) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          `Invalid priceUnit: ${String(rawPriceUnit)}`,
          'error'
        )
      }
      const rawQuoteMode = item.quoteMode ?? existing?.quoteMode ?? 'auto'
      if (
        typeof rawQuoteMode !== 'string' ||
        !(QUOTE_MODES as readonly string[]).includes(rawQuoteMode)
      ) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          `Invalid quoteMode: ${String(rawQuoteMode)}`,
          'error'
        )
      }
      const rawTrackingMode = item.trackingMode ?? existing?.trackingMode ?? 'ledger'
      if (
        typeof rawTrackingMode !== 'string' ||
        !(TRACKING_MODES as readonly string[]).includes(rawTrackingMode)
      ) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          `Invalid trackingMode: ${String(rawTrackingMode)}`,
          'error'
        )
      }
      const includeInInvestment =
        item.includeInInvestment !== undefined
          ? Boolean(item.includeInInvestment)
          : (existing?.includeInInvestment ?? !isNonInvestmentAssetClass(assetClass))

      const opening = resolveOpeningSpec(item, currency)

      return {
        existing,
        opening,
        payload: {
          id,
          symbol,
          market,
          assetClass,
          name,
          currency,
          priceUnit: rawPriceUnit as PriceUnit,
          quoteMode: rawQuoteMode as QuoteMode,
          trackingMode: rawTrackingMode as TrackingMode,
          includeInInvestment,
          accountId,
          groupId:
            item.groupId !== undefined
              ? parseOptionalNullableString(item.groupId, 'groupId', 120)
              : existing?.groupId,
          lotSizeScaled:
            parseOptionalNullablePositiveInt(item.lotSizeScaled, 'lotSizeScaled') ?? undefined,
          allowFractional:
            item.allowFractional !== undefined ? Boolean(item.allowFractional) : undefined,
          minTradeMinor: parseOptionalNonNegativeInt(item.minTradeMinor, 'minTradeMinor'),
          defaultFeeBps:
            item.defaultFeeBps !== undefined
              ? parseOptionalBoundedInt(item.defaultFeeBps, 0, 0, 10_000)
              : undefined
        }
      }
    }

    // Batch onboarding mode (`batchItems`)
    if (Array.isArray(args.batchItems)) {
      const rawItems = args.batchItems as Array<Record<string, unknown>>
      const indexed = rawItems.map((item, index) => ({ index, item }))
      const accountItems = indexed.filter((x) => x.item.entityKind === 'account')
      const assetItems = indexed.filter((x) => x.item.entityKind === 'asset')
      const warnings: string[] = []

      if (dryRun) {
        const previewRefMap = new Map<string, string>()
        const previewItems: Array<Record<string, unknown>> = []
        let wouldCreateAccounts = 0
        let wouldUpdateAccounts = 0
        let wouldCreateAssets = 0
        let wouldUpdateAssets = 0
        let wouldRecordOpeningHoldings = 0

        for (const { index, item } of accountItems) {
          const spec = resolveAccountPayload(item)
          const previewAccountId = spec.payload.id ?? `preview-account-${index}`
          if (spec.refKey) {
            previewRefMap.set(spec.refKey, previewAccountId)
          }
          if (spec.existing) {
            wouldUpdateAccounts += 1
          } else {
            wouldCreateAccounts += 1
          }
          previewItems.push({
            index,
            entityKind: 'account',
            operation: spec.existing ? 'update' : 'create',
            refKey: spec.refKey,
            id: spec.payload.id ?? null,
            name: spec.payload.name,
            accountType: spec.payload.accountType,
            defaultCurrency: spec.payload.defaultCurrency
          })
        }

        for (const { index, item } of assetItems) {
          const spec = resolveAssetPayload(item, previewRefMap)
          if (!spec.payload.accountId.startsWith('preview-account-')) {
            const existsAcc = repos.portfolio.getAccountById(spec.payload.accountId)
            if (!existsAcc) {
              warnings.push(
                `batchItems[${index}]: accountId "${spec.payload.accountId}" does not currently exist`
              )
            }
          }
          if (spec.existing) {
            wouldUpdateAssets += 1
          } else {
            wouldCreateAssets += 1
          }
          if (spec.opening) {
            wouldRecordOpeningHoldings += 1
          }
          previewItems.push({
            index,
            entityKind: 'asset',
            operation: spec.existing ? 'update' : 'create',
            id: spec.payload.id ?? null,
            symbol: spec.payload.symbol,
            market: spec.payload.market,
            name: spec.payload.name,
            currency: spec.payload.currency,
            accountId: spec.payload.accountId,
            openingHolding: spec.opening
              ? {
                  eventDate: spec.opening.eventDate,
                  quantityScaled: spec.opening.quantityScaled,
                  unitPriceScaled: spec.opening.unitPriceScaled,
                  grossAmountMinor: spec.opening.grossAmountMinor,
                  currency: spec.opening.currency
                }
              : null
          })
        }

        previewItems.sort((a, b) => Number(a.index) - Number(b.index))
        return {
          data: {
            mode: accessMode,
            dryRun: true,
            batch: true,
            summaryCounts: {
              totalItems: rawItems.length,
              wouldCreateAccounts,
              wouldUpdateAccounts,
              wouldCreateAssets,
              wouldUpdateAssets,
              wouldRecordOpeningHoldings
            },
            items: previewItems,
            warnings,
            backupPath: null
          },
          summary: `Dry-run preview for ${rawItems.length} onboarding item(s): +${wouldCreateAccounts} accounts, +${wouldCreateAssets} assets, +${wouldRecordOpeningHoldings} opening holdings (0 writes)`,
          backupPath: null
        }
      }

      // Real batch commit: validate all accounts first, upsert accounts, then resolve & upsert assets + opening holdings
      const resolvedRefMap = new Map<string, string>()
      const createdOrUpdatedAccounts: Array<Record<string, unknown>> = []
      const createdOrUpdatedAssets: Array<Record<string, unknown>> = []
      const recordedOpeningEvents: Array<Record<string, unknown>> = []
      let createdAccounts = 0
      let updatedAccounts = 0
      let createdAssets = 0
      let updatedAssets = 0

      // Pre-validate all account specs before writing
      const preparedAccounts = accountItems.map(({ index, item }) => ({
        index,
        spec: resolveAccountPayload(item)
      }))
      const tempPreviewRefMap = new Map<string, string>()
      for (const { index, spec } of preparedAccounts) {
        if (spec.refKey) {
          tempPreviewRefMap.set(spec.refKey, spec.payload.id ?? `pending-account-${index}`)
        }
      }
      // Pre-validate all asset specs before mutating DB so invalid batch items fail cleanly upfront
      for (const { item } of assetItems) {
        resolveAssetPayload(item, tempPreviewRefMap)
      }

      for (const { index, spec } of preparedAccounts) {
        const account = repos.portfolio.upsertAccount(spec.payload)
        if (spec.refKey) {
          resolvedRefMap.set(spec.refKey, account.id)
        }
        if (spec.existing) {
          updatedAccounts += 1
        } else {
          createdAccounts += 1
        }
        createdOrUpdatedAccounts.push({
          index,
          refKey: spec.refKey,
          created: spec.existing === null,
          account
        })
      }

      for (const { index, item } of assetItems) {
        const spec = resolveAssetPayload(item, resolvedRefMap)
        const asset = repos.portfolio.upsertAsset(spec.payload)
        if (spec.existing) {
          updatedAssets += 1
        } else {
          createdAssets += 1
        }
        let openingEventId: string | null = null
        if (spec.opening) {
          const ev = repos.portfolio.recordTrade(
            {
              ...spec.opening,
              accountId: asset.accountId,
              assetId: asset.id
            },
            { source: 'system' }
          )
          openingEventId = ev.event.id
          recordedOpeningEvents.push({
            index,
            assetId: asset.id,
            symbol: asset.symbol,
            eventId: ev.event.id,
            eventDate: ev.event.eventDate,
            grossAmountMinor: spec.opening.grossAmountMinor,
            currency: spec.opening.currency
          })
        }
        createdOrUpdatedAssets.push({
          index,
          created: spec.existing === null,
          asset,
          openingEventId
        })
      }

      return {
        data: {
          mode: accessMode,
          dryRun: false,
          batch: true,
          summaryCounts: {
            totalItems: rawItems.length,
            createdAccounts,
            updatedAccounts,
            createdAssets,
            updatedAssets,
            recordedOpeningHoldings: recordedOpeningEvents.length
          },
          accounts: createdOrUpdatedAccounts,
          assets: createdOrUpdatedAssets,
          openingEvents: recordedOpeningEvents,
          warnings,
          backupPath: preWriteBackupPath
        },
        summary: `Batch onboarded ${rawItems.length} item(s): ${createdAccounts} created/${updatedAccounts} updated accounts, ${createdAssets} created/${updatedAssets} updated assets, ${recordedOpeningEvents.length} opening holdings`
      }
    }

    // Single-entity mode (`entityKind: 'account' | 'asset'`)
    const entityKind = args.entityKind
    if (entityKind === 'account') {
      const spec = resolveAccountPayload(args)
      if (dryRun) {
        return {
          data: {
            mode: accessMode,
            dryRun: true,
            entityKind: 'account',
            wouldCreate: spec.existing === null,
            wouldUpdate: spec.existing !== null,
            preview: spec.payload,
            backupPath: null
          },
          summary: `Dry-run preview: would ${spec.existing ? 'update' : 'create'} account "${spec.payload.name}" (${spec.payload.accountType})`,
          backupPath: null
        }
      }
      const account = repos.portfolio.upsertAccount(spec.payload)
      return {
        data: {
          mode: accessMode,
          entityKind: 'account',
          created: spec.existing === null,
          account,
          backupPath: preWriteBackupPath
        },
        summary: `${spec.existing ? 'Updated' : 'Created'} account ${account.id} (${account.accountType})`
      }
    }

    if (entityKind === 'asset') {
      const spec = resolveAssetPayload(args, new Map())
      if (dryRun) {
        return {
          data: {
            mode: accessMode,
            dryRun: true,
            entityKind: 'asset',
            wouldCreate: spec.existing === null,
            wouldUpdate: spec.existing !== null,
            wouldRecordOpeningHolding: spec.opening !== null,
            preview: spec.payload,
            openingHolding: spec.opening,
            backupPath: null
          },
          summary: `Dry-run preview: would ${spec.existing ? 'update' : 'create'} asset ${spec.payload.market}:${spec.payload.symbol}`,
          backupPath: null
        }
      }
      const asset = repos.portfolio.upsertAsset(spec.payload)
      let openingEvent: { eventId: string; eventDate: string; grossAmountMinor: number } | undefined
      if (spec.opening) {
        const createdEv = repos.portfolio.recordTrade(
          {
            ...spec.opening,
            accountId: asset.accountId,
            assetId: asset.id
          },
          { source: 'system' }
        )
        openingEvent = {
          eventId: createdEv.event.id,
          eventDate: createdEv.event.eventDate,
          grossAmountMinor: spec.opening.grossAmountMinor
        }
      }
      return {
        data: {
          mode: accessMode,
          entityKind: 'asset',
          created: spec.existing === null,
          asset,
          ...(openingEvent ? { openingEvent } : {}),
          backupPath: preWriteBackupPath
        },
        summary: `${spec.existing ? 'Updated' : 'Created'} asset ${asset.market}:${asset.symbol} (${asset.id})`
      }
    }

    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'manage_asset_or_account entityKind must be "account" or "asset"',
      'error'
    )
  }

  // 25. trigger_market_sync
  if (toolName === 'trigger_market_sync') {
    const target = args.target
    if (target === 'ohlcv') {
      const symbol = parseRequiredSymbol(args.symbol)
      const market = parseRequiredMarket(args.market)
      const adjMode = parseAdjMode(args.adjMode)
      const rangeDays = parseOptionalBoundedInt(args.rangeDays, 365, 30, 3650)
      const currency = parseOptionalCurrency(args.currency)
      if (!repos.ohlcvService?.syncSymbolOhlcv) {
        return {
          data: {
            mode: accessMode,
            target,
            available: false,
            reason: 'OHLCV sync service is not wired in this context'
          },
          summary: `trigger_market_sync(${target}) skipped: OHLCV sync service not wired`
        }
      }
      const syncRes = await repos.ohlcvService.syncSymbolOhlcv({
        symbol,
        market,
        adjMode,
        rangeDays,
        currency
      })
      return {
        data: {
          mode: accessMode,
          target,
          available: true,
          result: syncRes
        },
        summary: `Synced OHLCV for ${market}:${symbol} (${syncRes.insertedOrUpdatedBars} bars)`
      }
    }

    if (target === 'quotes' || target === 'watchlist_quotes') {
      const scope =
        args.scope === 'all' || args.scope === 'watchlist' || args.scope === 'holdings'
          ? args.scope
          : target === 'watchlist_quotes'
            ? 'watchlist'
            : 'all'
      const symbols = Array.isArray(args.symbols)
        ? args.symbols.slice(0, 50).map((s) => parseRequiredSymbol(s))
        : undefined
      if (!repos.refreshQuotes) {
        return {
          data: {
            mode: accessMode,
            target,
            available: false,
            reason: 'Quote refresh callback is not wired in this context'
          },
          summary: `trigger_market_sync(${target}) skipped: refreshQuotes not wired`
        }
      }
      const refreshRes = await repos.refreshQuotes({ scope, symbols })
      return {
        data: {
          mode: accessMode,
          target,
          scope,
          available: true,
          result: refreshRes
        },
        summary: `Refreshed ${target} (scope=${scope})`
      }
    }

    if (target === 'short_term_sentiment') {
      const tradeDate = parseOptionalIsoDate(args.tradeDate, 'tradeDate')
      if (!repos.shortTermDataService?.refreshSentiment) {
        return {
          data: {
            mode: accessMode,
            target,
            available: false,
            reason: 'Short-term sentiment refresh service is not wired in this context'
          },
          summary: 'trigger_market_sync(short_term_sentiment) skipped: service not wired'
        }
      }
      const sentiment = await repos.shortTermDataService.refreshSentiment(
        { tradeDate },
        getAppLocale()
      )
      return {
        data: {
          mode: accessMode,
          target,
          available: true,
          tradeDate: sentiment.tradeDate,
          emotionPhase: sentiment.emotionPhase,
          emotionScore: sentiment.emotionScore,
          limitUpCount: sentiment.limitUpCount,
          offlineFallback: sentiment.offlineFallback,
          fetchedAt: sentiment.fetchedAt
        },
        summary: `Refreshed short-term sentiment (${sentiment.tradeDate}, phase=${sentiment.emotionPhase})`
      }
    }

    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'trigger_market_sync target must be "ohlcv", "quotes", "watchlist_quotes", or "short_term_sentiment"',
      'error'
    )
  }

  // 26. manage_paper_execution (IRONCLAD BOTTOM LINE #3: paper ONLY, live_bridge strictly rejected!)
  if (toolName === 'manage_paper_execution') {
    if (containsLiveBridgeMode(args)) {
      throw new McpPolicyError(
        'LIVE_DISPATCH_FORBIDDEN',
        'Live broker dispatch (executionMode="live_bridge") is strictly forbidden via MCP even in full_control mode',
        'blocked'
      )
    }
    if (!repos.autoExecutionService) {
      return {
        data: {
          mode: accessMode,
          available: false,
          reason: 'Paper auto-execution service is not wired in this context',
          backupPath: preWriteBackupPath
        },
        summary: 'manage_paper_execution skipped: autoExecutionService not wired'
      }
    }

    const action = args.action
    if (action === 'upsert_rule') {
      const symbol = parseRequiredSymbol(args.symbol)
      const market = parseRequiredMarket(args.market)
      const name = parseRequiredNonEmptyString(args.name ?? symbol, 'name', 120)
      const side = args.side
      if (side !== 'buy' && side !== 'sell') {
        throw new McpPolicyError('INVALID_ARGUMENT', 'side must be "buy" or "sell"', 'error')
      }
      const ruleKind = args.ruleKind
      if (
        typeof ruleKind !== 'string' ||
        !ALLOWED_AUTO_RULE_KINDS.has(ruleKind as AutoOrderRuleKind)
      ) {
        throw new McpPolicyError('INVALID_ARGUMENT', `Invalid ruleKind: ${String(ruleKind)}`, 'error')
      }
      const quantityShares = parseRequiredPositiveInt(args.quantityShares, 'quantityShares')
      const triggerPriceScaled =
        parseOptionalNullablePositiveInt(args.triggerPriceScaled, 'triggerPriceScaled') ?? null
      const stopLossPriceScaled =
        parseOptionalNullablePositiveInt(args.stopLossPriceScaled, 'stopLossPriceScaled') ?? null
      const limitPriceScaled =
        parseOptionalNullablePositiveInt(args.limitPriceScaled, 'limitPriceScaled') ?? null
      const triggerPctBps =
        args.triggerPctBps === undefined || args.triggerPctBps === null
          ? null
          : parseOptionalBoundedInt(args.triggerPctBps, 0, -5000, 5000)
      const maxAmountMinor =
        args.maxAmountMinor !== undefined
          ? parseRequiredPositiveInt(args.maxAmountMinor, 'maxAmountMinor')
          : Math.max(
              100,
              Math.round(
                (quantityShares * (limitPriceScaled ?? triggerPriceScaled ?? 1_000_000) * 100) /
                  1_000_000
              )
            )
      const status =
        args.status !== undefined
          ? ALLOWED_AUTO_RULE_STATUSES.has(args.status as AutoOrderRuleStatus)
            ? (args.status as AutoOrderRuleStatus)
            : (() => {
                throw new McpPolicyError(
                  'INVALID_ARGUMENT',
                  `Invalid rule status: ${String(args.status)}`,
                  'error'
                )
              })()
          : undefined

      const rule = repos.autoExecutionService.upsertRule({
        id:
          args.id !== undefined ? parseRequiredNonEmptyString(args.id, 'id', 120) : undefined,
        symbol,
        market,
        name,
        side: side as AutoOrderSide,
        ruleKind: ruleKind as AutoOrderRuleKind,
        triggerPriceScaled,
        stopLossPriceScaled,
        triggerPctBps,
        limitPriceScaled,
        quantityShares,
        maxAmountMinor,
        executionMode: 'paper',
        requireHumanConfirm:
          args.requireHumanConfirm !== undefined ? Boolean(args.requireHumanConfirm) : false,
        status,
        note: parseOptionalNullableString(args.note, 'note', 300) ?? null
      })
      return {
        data: {
          mode: accessMode,
          action: 'upsert_rule',
          executionMode: 'paper',
          rule,
          backupPath: preWriteBackupPath
        },
        summary: `Upserted paper rule ${rule.id} (${rule.market}:${rule.symbol} ${rule.side})`
      }
    }

    if (action === 'delete_rule') {
      const ruleId = parseRequiredNonEmptyString(args.ruleId ?? args.id, 'ruleId', 120)
      const res = repos.autoExecutionService.deleteRule(ruleId)
      return {
        data: {
          mode: accessMode,
          action: 'delete_rule',
          ruleId,
          deleted: res.deleted,
          backupPath: preWriteBackupPath
        },
        summary: `Deleted paper rule ${ruleId} (deleted=${res.deleted})`
      }
    }

    if (action === 'place_order') {
      const symbol = parseRequiredSymbol(args.symbol)
      const market = parseRequiredMarket(args.market)
      const name = parseRequiredNonEmptyString(args.name ?? symbol, 'name', 120)
      const side = args.side
      if (side !== 'buy' && side !== 'sell') {
        throw new McpPolicyError('INVALID_ARGUMENT', 'side must be "buy" or "sell"', 'error')
      }
      const quantityShares = parseRequiredPositiveInt(args.quantityShares, 'quantityShares')
      const limitPriceScaled = parseRequiredPositiveInt(args.limitPriceScaled, 'limitPriceScaled')
      const order = await repos.autoExecutionService.placeOrder({
        symbol,
        market,
        name,
        side: side as AutoOrderSide,
        quantityShares,
        limitPriceScaled,
        executionMode: 'paper',
        idempotencyKey:
          args.idempotencyKey !== undefined
            ? parseRequiredNonEmptyString(args.idempotencyKey, 'idempotencyKey', 120)
            : undefined,
        ruleId: parseOptionalNullableString(args.ruleId, 'ruleId', 120) ?? null,
        bypassConfirmIfAllowed:
          args.bypassConfirmIfAllowed !== undefined
            ? Boolean(args.bypassConfirmIfAllowed)
            : undefined
      })
      return {
        data: {
          mode: accessMode,
          action: 'place_order',
          executionMode: 'paper',
          order,
          backupPath: preWriteBackupPath
        },
        summary: `Placed paper ${order.side} order ${order.id} for ${order.market}:${order.symbol}`
      }
    }

    if (action === 'confirm_order') {
      const orderId = parseRequiredNonEmptyString(args.orderId ?? args.id, 'orderId', 120)
      const approve =
        typeof args.approve === 'boolean'
          ? args.approve
          : typeof args.approved === 'boolean'
            ? args.approved
            : null
      if (approve === null) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          'confirm_order requires boolean approve/approved',
          'error'
        )
      }
      // Extra Bottom Line #3 defense: refuse confirming any pre-existing live_bridge order!
      const state = repos.autoExecutionService.getState?.()
      if (state) {
        const matched =
          state.pendingConfirmOrders?.find((o) => o.id === orderId) ??
          state.orders.find((o) => o.id === orderId)
        if (matched && matched.executionMode === 'live_bridge') {
          throw new McpPolicyError(
            'LIVE_DISPATCH_FORBIDDEN',
            `Order "${orderId}" uses live_bridge and cannot be confirmed via MCP`,
            'blocked'
          )
        }
      }
      const order = await repos.autoExecutionService.confirmOrder({
        orderId,
        approve,
        note: parseOptionalNullableString(args.note, 'note', 200) ?? undefined
      })
      return {
        data: {
          mode: accessMode,
          action: 'confirm_order',
          executionMode: 'paper',
          order,
          backupPath: preWriteBackupPath
        },
        summary: `Confirmed paper order ${order.id} (approve=${approve}, status=${order.status})`
      }
    }

    if (action === 'cancel_order') {
      const orderId = parseRequiredNonEmptyString(args.orderId ?? args.id, 'orderId', 120)
      const order = repos.autoExecutionService.cancelOrder(orderId)
      return {
        data: {
          mode: accessMode,
          action: 'cancel_order',
          order,
          backupPath: preWriteBackupPath
        },
        summary: `Cancelled paper order ${order.id}`
      }
    }

    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'manage_paper_execution action must be upsert_rule, delete_rule, place_order, confirm_order, or cancel_order',
      'error'
    )
  }

  // 27. update_signal_or_reassess
  if (toolName === 'update_signal_or_reassess') {
    const action = args.action
    if (action === 'update_status') {
      const id = parseRequiredNonEmptyString(args.signalId ?? args.id, 'signalId', 120)
      const rawStatus = args.status
      if (
        typeof rawStatus !== 'string' ||
        !(DECISION_SIGNAL_STATUSES as readonly string[]).includes(rawStatus)
      ) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          `status must be one of: ${DECISION_SIGNAL_STATUSES.join(', ')}`,
          'error'
        )
      }
      const statusReason = parseOptionalNullableString(args.statusReason, 'statusReason', 500)
      const signal = repos.portfolio.agentResearch.updateSignalStatus({
        id,
        status: rawStatus as DecisionSignalStatus,
        statusReason
      })
      return {
        data: {
          mode: accessMode,
          action: 'update_status',
          signal,
          backupPath: preWriteBackupPath
        },
        summary: `Updated decision signal ${signal.id} to ${signal.status}`
      }
    }

    if (action === 'evaluate_outcomes') {
      const asOfDate = parseOptionalIsoDate(args.asOfDate, 'asOfDate')
      const signalIds = Array.isArray(args.signalIds)
        ? args.signalIds
            .slice(0, 100)
            .map((id) => parseRequiredNonEmptyString(id, 'signalIds[]', 120))
        : undefined
      const neutralBandBps =
        args.neutralBandBps !== undefined
          ? parseOptionalBoundedInt(args.neutralBandBps, 0, 0, 5000)
          : undefined
      const evalResult = repos.portfolio.agentResearch.evaluateOutcomes({
        asOfDate,
        signalIds,
        neutralBandBps
      })
      return {
        data: {
          mode: accessMode,
          action: 'evaluate_outcomes',
          result: evalResult,
          backupPath: preWriteBackupPath
        },
        summary: `Evaluated decision signal outcomes (${evalResult.evaluatedSignalsCount} signals, ${evalResult.updatedHorizonsCount} horizons)`
      }
    }

    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'update_signal_or_reassess action must be "update_status" or "evaluate_outcomes"',
      'error'
    )
  }

  // 28. save_research_session_note
  if (toolName === 'save_research_session_note') {
    const symbol = parseRequiredSymbol(args.symbol)
    const market = parseRequiredMarket(args.market)
    const sessionId = parseOptionalNullableString(args.sessionId, 'sessionId', 120) ?? null
    const strategyLens = parseStrategyLens(args.strategyLens) ?? 'rebalance_value'
    const rawQuestion = parseOptionalNullableString(args.question, 'question', 4000) ?? null
    const rawAnswer = parseOptionalNullableString(args.answerText, 'answerText', 16000) ?? null
    const rawNote = parseOptionalNullableString(args.note, 'note', 16000) ?? null
    if (!rawQuestion && !rawNote) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'save_research_session_note requires either "question" or "note"',
        'error'
      )
    }
    const question = rawQuestion ?? 'Agent research note'
    const answerText = rawAnswer ?? rawNote
    const rawProvider = args.provider ?? 'copy_only'
    if (
      typeof rawProvider !== 'string' ||
      !ALLOWED_SESSION_PROVIDERS.has(rawProvider as AgentProviderId | 'copy_only')
    ) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `Invalid provider: ${String(rawProvider)}`,
        'error'
      )
    }
    const warnings = Array.isArray(args.warnings)
      ? args.warnings
          .slice(0, 20)
          .filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
          .map((w) => w.trim().slice(0, 300))
      : undefined

    if (!repos.researchSessions) {
      return {
        data: {
          mode: accessMode,
          available: false,
          reason: 'Persistent research sessions repository is not wired in this context',
          backupPath: preWriteBackupPath
        },
        summary: `save_research_session_note skipped for ${market}:${symbol}: repo not wired`
      }
    }

    const detail = repos.researchSessions.appendTurn({
      sessionId,
      symbol,
      market,
      strategyLens,
      privacyMode: 'full_amounts',
      question,
      answerText,
      provider: rawProvider as AgentProviderId | 'copy_only',
      warnings
    })
    return {
      data: {
        mode: accessMode,
        available: true,
        session: detail.session,
        messageCount: detail.messages.length,
        backupPath: preWriteBackupPath
      },
      summary: `Saved research note to session ${detail.session.id} (${market}:${symbol})`
    }
  }

  // 29. create_verified_backup
  if (toolName === 'create_verified_backup') {
    const label = parseOptionalNullableString(args.label, 'label', 80) ?? undefined
    const category =
      args.category === 'manual' || args.category === 'auto' || args.category === 'pre_restore'
        ? args.category
        : 'manual'
    const callback = repos.createVerifiedBackup
    if (!callback && !repos.createPreWriteBackup) {
      return {
        data: {
          mode: accessMode,
          available: false,
          reason: 'Verified backup callback is not wired in this context',
          backupPath: null
        },
        summary: 'create_verified_backup skipped: callback not wired',
        backupPath: null
      }
    }
    const res = callback
      ? await callback({ label, category })
      : await repos.createPreWriteBackup!(label ?? 'create_verified_backup')
    const createdPath = extractBackupPath(res)
    if (createdPath) {
      ctx.onBackupCreated?.(createdPath)
    }
    return {
      data: {
        mode: accessMode,
        available: true,
        category,
        backupPath: createdPath,
        detail: res && typeof res === 'object' ? res : null
      },
      summary: `Created verified SQLite backup (${category})`,
      backupPath: createdPath
    }
  }

  // 30. manage_wealth_goals_or_sip
  if (toolName === 'manage_wealth_goals_or_sip') {
    const entityKind = args.entityKind
    const action = args.action
    if (entityKind !== 'goal' && entityKind !== 'sip') {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'manage_wealth_goals_or_sip entityKind must be "goal" or "sip"',
        'error'
      )
    }
    if (action !== 'upsert' && action !== 'delete') {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'manage_wealth_goals_or_sip action must be "upsert" or "delete"',
        'error'
      )
    }
    if (!repos.wealthPlanner) {
      return {
        data: {
          mode: accessMode,
          available: false,
          entityKind,
          action,
          reason: 'Wealth planner repository is not wired in this context',
          backupPath: preWriteBackupPath
        },
        summary: `manage_wealth_goals_or_sip skipped (${entityKind}/${action}): repo not wired`
      }
    }

    if (entityKind === 'goal') {
      if (action === 'delete') {
        const id = parseRequiredNonEmptyString(args.id, 'id', 120)
        const res = repos.wealthPlanner.deleteGoal(id)
        return {
          data: {
            mode: accessMode,
            entityKind: 'goal',
            action: 'delete',
            id,
            deleted: res.deleted,
            backupPath: preWriteBackupPath
          },
          summary: `Deleted wealth goal ${id}`
        }
      }
      const name = parseRequiredNonEmptyString(args.name, 'name', 120)
      const rawCat = typeof args.category === 'string' ? args.category : 'custom'
      if (!(ALLOWED_GOAL_CATEGORIES as ReadonlySet<string>).has(rawCat)) {
        throw new McpPolicyError('INVALID_ARGUMENT', `Invalid goal category "${rawCat}"`, 'error')
      }
      const targetAmountMinor = parseRequiredPositiveInt(args.targetAmountMinor, 'targetAmountMinor')
      const currency = parseRequiredCurrency(args.currency, 'currency')
      const todayIso = ctx.nowProvider().toISOString().slice(0, 10)
      const defaultTargetDate = `${Number(todayIso.slice(0, 4)) + 3}-${todayIso.slice(5)}`
      const targetDate =
        args.targetDate === null || args.targetDate === undefined
          ? defaultTargetDate
          : (parseOptionalIsoDate(args.targetDate, 'targetDate') ?? defaultTargetDate)
      const goal = repos.wealthPlanner.upsertGoal({
        id: parseOptionalNullableString(args.id, 'id', 120) ?? undefined,
        name,
        category: rawCat as 'emergency' | 'home' | 'education' | 'fire' | 'custom',
        targetAmountMinor,
        currency,
        targetDate,
        linkedAccountIds: Array.isArray(args.linkedAccountIds)
          ? args.linkedAccountIds
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .slice(0, 50)
          : undefined,
        linkedGroupId: parseOptionalNullableString(args.linkedGroupId, 'linkedGroupId', 120) ?? null,
        monthlyContributionMinor:
          args.monthlyContributionMinor !== undefined
            ? parseOptionalNonNegativeInt(args.monthlyContributionMinor, 'monthlyContributionMinor') ?? 0
            : undefined,
        expectedAnnualReturnBps:
          args.expectedAnnualReturnBps !== undefined
            ? parseOptionalBoundedInt(args.expectedAnnualReturnBps, 600, -5000, 5000)
            : undefined,
        notes: parseOptionalNullableString(args.notes, 'notes', 500) ?? null,
        archived: typeof args.archived === 'boolean' ? args.archived : undefined
      })
      return {
        data: {
          mode: accessMode,
          entityKind: 'goal',
          action: 'upsert',
          goal,
          backupPath: preWriteBackupPath
        },
        summary: `Upserted wealth goal "${goal.name}" (${goal.id})`
      }
    }

    // entityKind === 'sip'
    if (action === 'delete') {
      const id = parseRequiredNonEmptyString(args.id, 'id', 120)
      const res = repos.wealthPlanner.deleteSipPlan(id)
      return {
        data: {
          mode: accessMode,
          entityKind: 'sip',
          action: 'delete',
          id,
          deleted: res.deleted,
          backupPath: preWriteBackupPath
        },
        summary: `Deleted SIP plan ${id}`
      }
    }
    const assetId = parseRequiredNonEmptyString(args.assetId, 'assetId', 120)
    const accountId = parseRequiredNonEmptyString(args.accountId, 'accountId', 120)
    const amountMinor = parseRequiredPositiveInt(args.amountMinor, 'amountMinor')
    const currency = parseRequiredCurrency(args.currency, 'currency')
    const rawFreq = typeof args.frequency === 'string' ? args.frequency : 'monthly'
    if (!(ALLOWED_SIP_FREQUENCIES as ReadonlySet<string>).has(rawFreq)) {
      throw new McpPolicyError('INVALID_ARGUMENT', `Invalid SIP frequency "${rawFreq}"`, 'error')
    }
    const dayOfPeriod = parseOptionalBoundedInt(args.dayOfPeriod, 1, 1, 31)
    const nextRunDate = parseOptionalIsoDate(args.nextRunDate, 'nextRunDate')
    const sip = repos.wealthPlanner.upsertSipPlan({
      id: parseOptionalNullableString(args.id, 'id', 120) ?? undefined,
      assetId,
      accountId,
      amountMinor,
      currency,
      frequency: rawFreq as 'weekly' | 'biweekly' | 'monthly',
      dayOfPeriod,
      nextRunDate,
      active: typeof args.active === 'boolean' ? args.active : true,
      note: parseOptionalNullableString(args.note, 'note', 500) ?? null
    })
    return {
      data: {
        mode: accessMode,
        entityKind: 'sip',
        action: 'upsert',
        sip,
        backupPath: preWriteBackupPath
      },
      summary: `Upserted SIP plan ${sip.id} (${sip.frequency})`
    }
  }

  // 31. update_app_preferences (IRONCLAD BOTTOM LINE #1: strictly non-secret allowlist!)
  const patch = parseAllowedAppPreferences(args)
  const updated = repos.portfolio.updateSettings(patch)
  return {
    data: {
      mode: accessMode,
      updatedKeys: Object.keys(patch),
      preferences: {
        displayCurrency: updated.displayCurrency,
        theme: updated.theme,
        colorConvention: updated.colorConvention,
        obligationReserveWindowDays: updated.obligationReserveWindowDays,
        quoteRefreshIntervalMinutes: updated.quoteRefreshIntervalMinutes,
        privacyBlurDefault: updated.privacyBlurDefault,
        privacyBlurOnUnfocus: updated.privacyBlurOnUnfocus,
        autoLockIdleMinutes: updated.autoLockIdleMinutes,
        lockOnSystemSleep: updated.lockOnSystemSleep
      },
      backupPath: preWriteBackupPath
    },
    summary: `Updated non-secret app preferences (${Object.keys(patch).join(', ')})`
  }
}

// ---------------------------------------------------------------------------
// High-Risk Destructive Tools (Tools 31..32, Desktop Confirmation Required!)
// ---------------------------------------------------------------------------

export function prepareMcpDestructivePlan(
  toolName: McpDestructiveToolName,
  args: Record<string, unknown>
): DestructivePlan {
  const reason = parseRequiredNonEmptyString(args.reason, 'reason', 300)

  if (toolName === 'destructive_delete_entity') {
    const entityKind = args.entityKind
    if (
      entityKind !== 'account' &&
      entityKind !== 'asset' &&
      entityKind !== 'research_report' &&
      entityKind !== 'research_session' &&
      entityKind !== 'paper_account_reset'
    ) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'entityKind must be account, asset, research_report, research_session, or paper_account_reset',
        'error'
      )
    }
    const id =
      entityKind === 'paper_account_reset'
        ? (parseOptionalNullableString(args.id, 'id', 120) ?? null)
        : parseRequiredNonEmptyString(args.id, 'id', 120)
    const initialCashMinor =
      entityKind === 'paper_account_reset' && args.initialCashMinor !== undefined
        ? parseRequiredPositiveInt(args.initialCashMinor, 'initialCashMinor')
        : undefined
    const riskLevel: 'high' | 'critical' =
      entityKind === 'account' || entityKind === 'paper_account_reset' ? 'critical' : 'high'
    const targetDesc = id ? `${entityKind} (${id})` : entityKind
    return {
      toolName,
      entityKind,
      id,
      reason,
      initialCashMinor,
      riskLevel,
      actionSummary: `Delete/reset ${targetDesc}`,
      impactDetail: `Target: ${targetDesc}. Reason: ${reason}. A fresh pre-write SQLite backup will be created before executing.`
    }
  }

  const action = args.action
  if (action !== 'reset_demo_profile' && action !== 'restore_verified_backup') {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'action must be "reset_demo_profile" or "restore_verified_backup"',
      'error'
    )
  }
  const backupPath =
    action === 'restore_verified_backup'
      ? validateBackupPathForRestore(args.backupPath)
      : null
  const backupLabel = backupPath ? path.basename(backupPath) : null
  return {
    toolName: 'destructive_restore_or_reset',
    action,
    backupPath,
    reason,
    riskLevel: 'critical',
    actionSummary:
      action === 'reset_demo_profile'
        ? 'Reset demo profile database'
        : `Restore verified backup (${backupLabel})`,
    impactDetail:
      action === 'reset_demo_profile'
        ? `Reinitializes the demo profile ledger. Reason: ${reason}.`
        : `Replaces active database from verified backup ${backupLabel}. Reason: ${reason}.`
  }
}

export async function executeMcpDestructiveTool(
  plan: DestructivePlan,
  repos: McpReposAccess,
  accessMode: McpAccessMode,
  backupPath: string | null
): Promise<{ data: Record<string, unknown>; summary: string }> {
  if (plan.toolName === 'destructive_delete_entity') {
    if (plan.entityKind === 'account') {
      const account = repos.portfolio.archiveAccount(plan.id!, true)
      return {
        data: {
          mode: accessMode,
          entityKind: 'account',
          id: account.id,
          archived: account.archived,
          backupPath
        },
        summary: `Approved & archived account ${account.id}`
      }
    }
    if (plan.entityKind === 'asset') {
      const asset = repos.portfolio.archiveAsset(plan.id!, true)
      return {
        data: {
          mode: accessMode,
          entityKind: 'asset',
          id: asset.id,
          archived: asset.archived,
          backupPath
        },
        summary: `Approved & archived asset ${asset.id}`
      }
    }
    if (plan.entityKind === 'research_report') {
      const res = repos.portfolio.agentResearch.deleteReport(plan.id!)
      return {
        data: {
          mode: accessMode,
          entityKind: 'research_report',
          id: plan.id,
          deleted: res.deleted,
          backupPath
        },
        summary: `Approved & deleted research report ${plan.id} (deleted=${res.deleted})`
      }
    }
    if (plan.entityKind === 'research_session') {
      if (!repos.researchSessions) {
        return {
          data: {
            mode: accessMode,
            entityKind: 'research_session',
            id: plan.id,
            available: false,
            reason: 'Persistent research sessions repository is not wired in this context',
            backupPath
          },
          summary: `Approved delete research_session ${plan.id} (repository not wired)`
        }
      }
      const res = repos.researchSessions.deleteSession(plan.id!)
      return {
        data: {
          mode: accessMode,
          entityKind: 'research_session',
          id: plan.id,
          deleted: res.deleted,
          backupPath
        },
        summary: `Approved & deleted research session ${plan.id} (deleted=${res.deleted})`
      }
    }
    // paper_account_reset
    if (!repos.autoExecutionService?.resetPaperAccount) {
      return {
        data: {
          mode: accessMode,
          entityKind: 'paper_account_reset',
          available: false,
          reason: 'Paper auto-execution service is not wired in this context',
          backupPath
        },
        summary: 'Approved paper_account_reset (service not wired)'
      }
    }
    const nextState = repos.autoExecutionService.resetPaperAccount(
      plan.initialCashMinor !== undefined ? { initialCashMinor: plan.initialCashMinor } : undefined,
      getAppLocale()
    )
    return {
      data: {
        mode: accessMode,
        entityKind: 'paper_account_reset',
        reset: true,
        paperAccount: nextState.paperAccount,
        backupPath
      },
      summary: 'Approved & reset isolated paper trading account'
    }
  }

  // destructive_restore_or_reset
  if (plan.action === 'reset_demo_profile') {
    if (!repos.resetDemoProfile) {
      return {
        data: {
          mode: accessMode,
          action: 'reset_demo_profile',
          available: false,
          reason: 'Demo profile reset callback is not wired in this context',
          backupPath
        },
        summary: 'Approved reset_demo_profile (callback not wired)'
      }
    }
    const res = await repos.resetDemoProfile({ reason: plan.reason })
    return {
      data: {
        mode: accessMode,
        action: 'reset_demo_profile',
        available: true,
        result: res,
        backupPath
      },
      summary: 'Approved & executed reset_demo_profile'
    }
  }

  if (!repos.restoreVerifiedBackup) {
    return {
      data: {
        mode: accessMode,
        action: 'restore_verified_backup',
        available: false,
        reason: 'Verified backup restore callback is not wired in this context',
        backupPath
      },
      summary: 'Approved restore_verified_backup (callback not wired)'
    }
  }
  const res = await repos.restoreVerifiedBackup({
    backupPath: plan.backupPath!,
    reason: plan.reason
  })
  return {
    data: {
      mode: accessMode,
      action: 'restore_verified_backup',
      available: true,
      result: res,
      backupPath
    },
    summary: `Approved & restored verified backup (${path.basename(plan.backupPath!)})`
  }
}

// ---------------------------------------------------------------------------
// Plan A Live Broker Order Book Intent Tools (Tools 45..46)
// PERMANENTLY LOCKED TO HUMAN 2-STEP CONFIRMATION — NEVER EXECUTES DIRECTLY!
// ---------------------------------------------------------------------------

const BROKER_POLICY_VALUE_KEYS = new Set([
  'action',
  'operation',
  'op',
  'type',
  'ordertype',
  'order_type',
  'side',
  'method',
  'executionmode',
  'execution_mode',
  'intent'
])

const BROKER_TRADE_SECRET_STRIP_RE =
  /(nonce|token|secret|password|passphrase|apikey|api_key|credential|privatekey|private_key|cookie|authorization|dpapi|schwabaccounthash)/i

function stripBrokerTradeSecretsDeep(value: unknown, depth = 0): unknown {
  if (depth > 32) return null
  if (Array.isArray(value)) {
    return value.map((item) => stripBrokerTradeSecretsDeep(item, depth + 1))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (BROKER_TRADE_SECRET_STRIP_RE.test(key)) continue
      out[key] = stripBrokerTradeSecretsDeep(child, depth + 1)
    }
    return out
  }
  if (typeof value === 'string') {
    return value.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
  }
  return value
}

/**
 * Recursively detects forbidden fund-transfer, withdrawal, credential, or Plan A approval-bypass
 * parameters/values on broker MCP tools (`MCP_POLICY_VIOLATION`).
 */
export function findForbiddenBrokerPolicyParam(value: unknown, depth = 0): string | null {
  if (depth > 10 || !value || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenBrokerPolicyParam(item, depth + 1)
      if (hit) return hit
    }
    return null
  }
  const secretHit = findForbiddenSecretKey(value, depth)
  if (secretHit) return secretHit
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (MCP_FORBIDDEN_BROKER_POLICY_KEY_RE.test(key)) {
      return key
    }
    if (typeof child === 'string') {
      const lowerKey = key.toLowerCase()
      const trimmedVal = child.trim()
      if (
        BROKER_POLICY_VALUE_KEYS.has(lowerKey) &&
        MCP_FORBIDDEN_BROKER_POLICY_VALUE_RE.test(trimmedVal)
      ) {
        return `${key}=${trimmedVal}`
      }
    }
    const nested = findForbiddenBrokerPolicyParam(child, depth + 1)
    if (nested) return nested
  }
  return null
}

function parsePositiveBrokerNumber(raw: unknown, fieldName: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `${fieldName} is required and must be a positive finite number`,
      'error'
    )
  }
  return raw
}

function parseOptionalPositiveBrokerNumber(
  raw: unknown,
  fieldName: string
): number | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  return parsePositiveBrokerNumber(raw, fieldName)
}

function normalizeBrokerTradeOrderType(raw: unknown): BrokerLiveOrderType | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw !== 'string') {
    throw new McpPolicyError('INVALID_ARGUMENT', 'orderType must be a string', 'error')
  }
  const upper = raw.trim().toUpperCase()
  const aliasMap: Record<string, BrokerLiveOrderType> = {
    MKT: 'MKT',
    MARKET: 'MKT',
    LMT: 'LMT',
    LIMIT: 'LMT',
    STP: 'STP',
    STOP: 'STP',
    STP_LMT: 'STP_LMT',
    STOP_LIMIT: 'STP_LMT'
  }
  const mapped = aliasMap[upper]
  if (!mapped || !(BROKER_LIVE_ORDER_TYPES as readonly string[]).includes(mapped)) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `orderType must be one of: ${BROKER_LIVE_ORDER_TYPES.join(', ')}`,
      'error'
    )
  }
  return mapped
}

export function parseMcpBrokerTradeIntent(
  toolName: McpBrokerTradeToolName,
  args: Record<string, unknown>
): BrokerOrderIntentInput {
  const forbidden = findForbiddenBrokerPolicyParam(args)
  if (forbidden) {
    throw new McpPolicyError(
      'MCP_POLICY_VIOLATION',
      `Forbidden transfer, withdrawal, credential, or confirmation-bypass parameter "${forbidden}" rejected by Plan A policy`,
      'blocked'
    )
  }

  const rawProvider = typeof args.provider === 'string' ? args.provider.trim().toLowerCase() : ''
  if (!(BROKER_LIVE_PROVIDER_IDS as readonly string[]).includes(rawProvider)) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `provider must be one of: ${BROKER_LIVE_PROVIDER_IDS.join(', ')}`,
      'error'
    )
  }
  const provider = rawProvider as BrokerLiveProviderId
  const accountId = parseRequiredNonEmptyString(args.accountId, 'accountId', 120)
  const symbol = parseRequiredSymbol(args.symbol)
  const conid = parseOptionalNullableString(args.conid, 'conid', 64) ?? null
  const reason = parseOptionalNullableString(args.reason, 'reason', 300) ?? null

  if (toolName === 'request_broker_cancel_order') {
    const orderId = parseRequiredNonEmptyString(args.orderId, 'orderId', 120)
    return {
      provider,
      accountId,
      action: 'CANCEL',
      orderId,
      symbol,
      conid,
      reason
    }
  }

  // request_broker_live_order (BUY / SELL / REPLACE)
  if (typeof args.action !== 'string' || !args.action.trim()) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'action is required and must be "BUY", "SELL", or "REPLACE"',
      'error'
    )
  }
  const normalizedAction = args.action.trim().toUpperCase()
  if (MCP_FORBIDDEN_BROKER_POLICY_VALUE_RE.test(normalizedAction)) {
    throw new McpPolicyError(
      'MCP_POLICY_VIOLATION',
      `Broker action "${normalizedAction}" is strictly forbidden by Plan A policy`,
      'blocked'
    )
  }
  if (normalizedAction === 'CANCEL') {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'Use request_broker_cancel_order for cancelling live orders',
      'error'
    )
  }
  if (normalizedAction !== 'BUY' && normalizedAction !== 'SELL' && normalizedAction !== 'REPLACE') {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'action must be "BUY", "SELL", or "REPLACE"',
      'error'
    )
  }

  const orderId =
    normalizedAction === 'REPLACE'
      ? parseRequiredNonEmptyString(args.orderId, 'orderId', 120)
      : (parseOptionalNullableString(args.orderId, 'orderId', 120) ?? null)

  let side: BrokerLiveOrderSide | undefined
  if (args.side !== undefined && args.side !== null && args.side !== '') {
    if (typeof args.side !== 'string') {
      throw new McpPolicyError('INVALID_ARGUMENT', 'side must be "BUY" or "SELL"', 'error')
    }
    const upperSide = args.side.trim().toUpperCase()
    if (!(BROKER_LIVE_ORDER_SIDES as readonly string[]).includes(upperSide)) {
      throw new McpPolicyError('INVALID_ARGUMENT', 'side must be "BUY" or "SELL"', 'error')
    }
    if ((normalizedAction === 'BUY' || normalizedAction === 'SELL') && upperSide !== normalizedAction) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `Conflicting order action "${normalizedAction}" and side "${upperSide}"; side must match action or be omitted`,
        'error'
      )
    }
    side = upperSide as BrokerLiveOrderSide
  } else if (normalizedAction === 'BUY' || normalizedAction === 'SELL') {
    side = normalizedAction
  }

  const quantity = parsePositiveBrokerNumber(args.quantity, 'quantity')
  const limitPrice = parseOptionalPositiveBrokerNumber(args.limitPrice, 'limitPrice') ?? null
  const stopPrice = parseOptionalPositiveBrokerNumber(args.stopPrice, 'stopPrice') ?? null
  const orderType = normalizeBrokerTradeOrderType(args.orderType) ?? (limitPrice !== null ? 'LMT' : 'MKT')
  if ((orderType === 'LMT' || orderType === 'STP_LMT') && limitPrice === null) {
    throw new McpPolicyError('INVALID_ARGUMENT', `limitPrice is required for ${orderType} orders`, 'error')
  }
  if ((orderType === 'STP' || orderType === 'STP_LMT') && stopPrice === null) {
    throw new McpPolicyError('INVALID_ARGUMENT', `stopPrice is required for ${orderType} orders`, 'error')
  }

  let tif: BrokerLiveOrderTif = 'DAY'
  if (args.tif !== undefined && args.tif !== null && args.tif !== '') {
    if (typeof args.tif !== 'string') {
      throw new McpPolicyError('INVALID_ARGUMENT', 'tif must be DAY, GTC, or IOC', 'error')
    }
    const upperTif = args.tif.trim().toUpperCase()
    if (!(BROKER_LIVE_ORDER_TIFS as readonly string[]).includes(upperTif)) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `tif must be one of: ${BROKER_LIVE_ORDER_TIFS.join(', ')}`,
        'error'
      )
    }
    tif = upperTif as BrokerLiveOrderTif
  }

  const currency = parseOptionalCurrency(args.currency)

  return {
    provider,
    accountId,
    action: normalizedAction,
    orderId,
    symbol,
    conid,
    side,
    quantity,
    orderType,
    limitPrice,
    stopPrice,
    tif,
    ...(currency ? { currency } : {}),
    reason
  }
}

/**
 * Unbypassable Plan A Live Trade Intent Handler:
 * - NEVER dispatches directly to a live broker API even in `full_control` mode.
 * - ALWAYS routes exclusively through `brokerLiveHubService.requestLiveTradeApproval(intent, 'mcp')`.
 * - Explicitly strips `nonce` and any secret/token fields so the MCP caller can NEVER self-approve.
 */
export async function executeMcpBrokerTradeIntent(
  toolName: McpBrokerTradeToolName,
  args: Record<string, unknown>,
  repos: McpReposAccess,
  accessMode: McpAccessMode
): Promise<{ data: Record<string, unknown>; summary: string }> {
  const intent = parseMcpBrokerTradeIntent(toolName, args)
  if (!repos.brokerLiveHubService) {
    throw new McpPolicyError(
      'SERVICE_UNAVAILABLE',
      'Broker live hub service is not wired in this context',
      'error'
    )
  }

  const approval = await repos.brokerLiveHubService.requestLiveTradeApproval(intent, 'mcp')
  const sanitizedIntent = stripBrokerTradeSecretsDeep(approval.intent)
  const sanitizedPreview = stripBrokerTradeSecretsDeep(approval.preview)

  const responsePayload = stripBrokerTradeSecretsDeep({
    mode: accessMode,
    status: 'pending_human_confirmation' as const,
    approvalId: approval.approvalId,
    digest: approval.digest,
    source: 'mcp' as const,
    brokerMode: approval.mode,
    requestedAt: approval.requestedAt,
    expiresAt: approval.expiresAt,
    ttlSeconds: approval.ttlSeconds,
    intent: sanitizedIntent,
    preview: sanitizedPreview,
    message: approval.message,
    humanConfirmationRequired: true,
    executedDirectly: false
  }) as Record<string, unknown>

  return {
    data: responsePayload,
    summary: `Plan A pending human confirmation (${approval.approvalId}): ${intent.provider} ${intent.action} ${intent.symbol}${intent.orderId ? ` #${intent.orderId}` : ''}`
  }
}
