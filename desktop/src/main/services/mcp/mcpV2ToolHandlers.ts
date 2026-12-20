// MCP v2 Tool Handlers (18 Tools: 6 Read/Audit/Coaching/Diagnostics + 12 Write/UI/Repair/Rollback)
// and MCP Resources Reader (4 `gildstep://` resources) for Gildstep.
// Clean modular handler invoked from `mcpService.ts` with strict privacy redaction,
// snapshot-backed Undo Journal captures, and live post-write refresh signaling.

import { ZodError } from 'zod'
import { getAppLocale } from '../../../shared/i18n/core'
import {
  recordCreditCardActivitySchema,
  recordRepaymentSchema,
  upsertCardSchema,
  upsertStatementSchema
} from '../../../shared/schemas/ipc'
import {
  AGENT_UI_COMMAND_ACTIONS,
  CONTRADICTION_RULE_CODES,
  LEDGER_EVENT_TYPES,
  MARKET_DATA_SOURCE_PREFERENCES,
  MARKETS,
  REBALANCE_TARGET_LEVELS,
  RUNTIME_HEALTH_EVENT_KINDS,
  RUNTIME_HEALTH_SEVERITIES,
  type AgentUiCommandAction,
  type ContradictionRuleCode,
  type CurrencyCode,
  type LedgerEventType,
  type Market,
  type MarketDataSourcePreference,
  type McpAccessMode,
  type RebalanceTargetLevel,
  type RuntimeHealthEventKind,
  type RuntimeHealthSeverity,
  type SafeRepairOperationInput,
  type ViewScope
} from '../../../shared/types/domain'
import type {
  RecordRepaymentInput,
  UpsertCardInput,
  UpsertStatementInput
} from '../../../shared/types/ipc'
import {
  buildBeginnerBriefFromRepos,
  executeSafeRepairBatch,
  runContradictionAuditFromRepos
} from '../agent/agentRuntimeHelpers'
import {
  MCP_RESOURCES,
  MCP_V2_READ_TOOLS,
  MCP_V2_WRITE_TOOLS,
  type McpResourceDescriptor,
  type McpV2ReadToolName,
  type McpV2WriteToolName
} from './mcpToolMetadata'
import {
  McpPolicyError,
  collectSensitivePrivacyContext,
  isValidIsoCalendarDate,
  parseOptionalBoundedInt,
  parseOptionalCurrency,
  parseOptionalIsoDate,
  parseOptionalNonNegativeInt,
  parseOptionalNullablePositiveInt,
  parseOptionalNullableString,
  parseRequiredMarket,
  parseRequiredNonEmptyString,
  parseRequiredPositiveInt,
  parseRequiredSymbol,
  redactPrivacyText,
  sanitizeDiagnosticsString,
  stripMonetaryAndAccountFields
} from './mcpPrivacyHelpers'
import type { McpReposAccess } from './mcpService'

const V2_READ_SET = new Set<string>(MCP_V2_READ_TOOLS)
const V2_WRITE_SET = new Set<string>(MCP_V2_WRITE_TOOLS)
const RULE_CODE_SET = new Set<string>(CONTRADICTION_RULE_CODES)
const EVENT_TYPE_SET = new Set<string>(LEDGER_EVENT_TYPES)
const SEVERITY_SET = new Set<string>(RUNTIME_HEALTH_SEVERITIES)
const KIND_SET = new Set<string>(RUNTIME_HEALTH_EVENT_KINDS)
const UI_ACTION_SET = new Set<string>(AGENT_UI_COMMAND_ACTIONS)
const MARKET_SET = new Set<string>(MARKETS)
const QUOTE_PREF_SET = new Set<string>(MARKET_DATA_SOURCE_PREFERENCES)
const REBALANCE_LEVEL_SET = new Set<string>(REBALANCE_TARGET_LEVELS)

export function isMcpV2ReadTool(name: string): name is McpV2ReadToolName {
  return V2_READ_SET.has(name)
}

export function isMcpV2WriteTool(name: string): name is McpV2WriteToolName {
  return V2_WRITE_SET.has(name)
}

export function listMcpResources(): readonly McpResourceDescriptor[] {
  return MCP_RESOURCES
}

function parseScope(raw: unknown): ViewScope {
  return raw === 'net_worth' ? 'net_worth' : 'investment'
}

function parseGroupScopeKey(raw: unknown): string {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim().slice(0, 120) : 'ALL'
}

function parseWithZodForMcp<T>(
  schema: { parse: (v: unknown) => T },
  raw: unknown,
  label: string
): T {
  try {
    return schema.parse(raw)
  } catch (err) {
    if (err instanceof ZodError) {
      const details = err.issues
        .map((i) => `${i.path.length > 0 ? i.path.join('.') : 'payload'}: ${i.message}`)
        .join('; ')
      throw new McpPolicyError('INVALID_ARGUMENT', `Invalid ${label} payload: ${details}`, 'error')
    }
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      err instanceof Error ? err.message : `Invalid ${label} payload`,
      'error'
    )
  }
}

function assertNotFutureDate(isoDate: string, fieldName: string, nowProvider: () => Date): void {
  if (!isValidIsoCalendarDate(isoDate)) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `${fieldName} "${isoDate}" must be a valid ISO calendar date (YYYY-MM-DD)`,
      'error'
    )
  }
  const todayIso = nowProvider().toISOString().slice(0, 10)
  if (isoDate > todayIso) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `Future ${fieldName} "${isoDate}" is strictly rejected (today=${todayIso})`,
      'blocked'
    )
  }
}

function sanitizeDoctorReportForMcp(report: Record<string, unknown>): Record<string, unknown> {
  const walk = (val: unknown, depth = 0): unknown => {
    if (depth > 12) return null
    if (typeof val === 'string') return sanitizeDiagnosticsString(val)
    if (Array.isArray(val)) return val.map((item) => walk(item, depth + 1))
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (k === 'dbPath' || k === 'filePath' || k === 'executablePath' || k === 'quarantineDir') {
          continue
        }
        out[k] = walk(v, depth + 1)
      }
      return out
    }
    return val
  }
  return walk(report) as Record<string, unknown>
}

// ---------------------------------------------------------------------------
// 1. MCP v2 Read / Audit / Coaching / Diagnostics Tools (6 Tools)
// ---------------------------------------------------------------------------

export async function executeMcpV2ReadTool(
  toolName: McpV2ReadToolName,
  args: Record<string, unknown>,
  repos: McpReposAccess,
  accessMode: McpAccessMode,
  ctx: { nowProvider: () => Date }
): Promise<Record<string, unknown>> {
  const isPrivacyRatioOnly = accessMode === 'privacy_ratio_only'

  // 1. list_ledger_events
  if (toolName === 'list_ledger_events') {
    const accountId =
      args.accountId !== undefined
        ? parseRequiredNonEmptyString(args.accountId, 'accountId', 120)
        : undefined
    const assetId =
      args.assetId !== undefined
        ? parseRequiredNonEmptyString(args.assetId, 'assetId', 120)
        : undefined
    const fromDate = parseOptionalIsoDate(args.fromDate, 'fromDate')
    const toDate = parseOptionalIsoDate(args.toDate, 'toDate')
    const includeReversed = args.includeReversed === true
    const limit = parseOptionalBoundedInt(args.limit, 50, 1, 200)
    const offset = parseOptionalBoundedInt(args.offset, 0, 0, 10_000)
    const search =
      typeof args.search === 'string' && args.search.trim().length > 0
        ? args.search.trim().slice(0, 120)
        : undefined
    let eventTypes: LedgerEventType[] | undefined
    if (Array.isArray(args.eventTypes) && args.eventTypes.length > 0) {
      eventTypes = args.eventTypes
        .filter((t): t is LedgerEventType => typeof t === 'string' && EVENT_TYPE_SET.has(t))
        .slice(0, 25)
    }

    if (repos.wealthPlanner && typeof repos.wealthPlanner.listLedgerActivities === 'function') {
      const res = repos.wealthPlanner.listLedgerActivities({
        accountId,
        assetId,
        eventTypes,
        dateFrom: fromDate,
        dateTo: toDate,
        search,
        includeReversed,
        limit,
        offset
      })
      if (!isPrivacyRatioOnly) {
        return {
          mode: accessMode,
          totalCount: res.totalCount,
          limit: res.limit,
          offset: res.offset,
          items: res.items
        }
      }
      const privacyCtx = collectSensitivePrivacyContext(repos)
      const redactedItems = res.items.map((item) => ({
        eventId: item.eventId,
        eventType: item.eventType,
        eventDate: item.eventDate,
        seqInDay: item.seqInDay,
        assetId: item.assetId,
        symbol: item.symbol,
        market: item.market,
        currency: item.currency,
        source: item.source,
        isReversed: item.isReversed,
        canReverse: item.canReverse,
        reversesEventId: item.reversesEventId,
        tags: item.tags.map((tag) =>
          redactPrivacyText(tag, privacyCtx.sensitiveLabels, privacyCtx.trustedNumericTickers)
        ),
        createdAt: item.createdAt
      }))
      return {
        mode: accessMode,
        redacted: true,
        totalCount: res.totalCount,
        limit: res.limit,
        offset: res.offset,
        items: redactedItems
      }
    }

    // Fallback directly to PortfolioRepository.listEvents
    const rawEvents = repos.portfolio.listEvents({
      accountId,
      assetId,
      eventTypes,
      fromDate,
      toDate,
      limit,
      offset
    })
    const items = rawEvents.map((ev) => {
      const pos = ev.positionEntries[0]
      const cash = ev.cashEntries[0]
      const base = {
        eventId: ev.event.id,
        eventType: ev.event.eventType,
        eventDate: ev.event.eventDate,
        seqInDay: ev.event.seqInDay,
        assetId: pos?.assetId ?? null,
        currency: pos?.currency ?? cash?.currency ?? null,
        source: ev.event.source,
        reversesEventId: ev.event.reversesEventId,
        createdAt: ev.event.createdAt
      }
      if (isPrivacyRatioOnly) return base
      return {
        ...base,
        accountId: pos?.accountId ?? cash?.accountId ?? null,
        quantityDeltaScaled: pos?.quantityDeltaScaled ?? null,
        unitPriceScaled: pos?.unitPriceScaled ?? null,
        grossAmountMinor: pos?.grossAmountMinor ?? Math.abs(cash?.amountDeltaMinor ?? 0),
        feeMinor: pos?.feeMinor ?? 0,
        taxMinor: pos?.taxMinor ?? 0,
        note: ev.event.note
      }
    })
    return {
      mode: accessMode,
      redacted: isPrivacyRatioOnly,
      totalCount: items.length,
      limit,
      offset,
      items
    }
  }

  // 2. audit_ledger_contradictions
  if (toolName === 'audit_ledger_contradictions') {
    const asOfDate = parseOptionalIsoDate(args.asOfDate, 'asOfDate')
    let rulesFilter: ContradictionRuleCode[] | undefined
    if (Array.isArray(args.rulesFilter) && args.rulesFilter.length > 0) {
      rulesFilter = args.rulesFilter.filter(
        (r): r is ContradictionRuleCode => typeof r === 'string' && RULE_CODE_SET.has(r)
      )
    }
    const report = runContradictionAuditFromRepos(
      {
        portfolio: repos.portfolio,
        obligations: repos.obligations ?? null,
        reconciliation: repos.reconciliation ?? null,
        wealthPlanner: repos.wealthPlanner ?? null,
        engine: repos.engine ?? null,
        ohlcvService: repos.ohlcvService ?? null
      },
      {
        asOfDate,
        rulesFilter,
        privacyRatioOnly: isPrivacyRatioOnly,
        nowProvider: ctx.nowProvider
      }
    )
    const payload = isPrivacyRatioOnly
      ? (stripMonetaryAndAccountFields(report) as Record<string, unknown>)
      : (report as unknown as Record<string, unknown>)
    return {
      mode: accessMode,
      ...payload
    }
  }

  // 3. get_beginner_portfolio_brief
  if (toolName === 'get_beginner_portfolio_brief') {
    const scope = parseScope(args.scope)
    const groupScopeKey = parseGroupScopeKey(args.groupScopeKey)
    const asOfDate = parseOptionalIsoDate(args.asOfDate, 'asOfDate')
    const brief = buildBeginnerBriefFromRepos(
      {
        portfolio: repos.portfolio,
        obligations: repos.obligations ?? null,
        reconciliation: repos.reconciliation ?? null,
        wealthPlanner: repos.wealthPlanner ?? null,
        engine: repos.engine ?? null,
        ohlcvService: repos.ohlcvService ?? null,
        getUpcomingEarnings: repos.getUpcomingEarnings
      },
      {
        scope,
        groupScopeKey,
        asOfDate,
        privacyRatioOnly: isPrivacyRatioOnly,
        nowProvider: ctx.nowProvider
      }
    )
    const payload = isPrivacyRatioOnly
      ? (stripMonetaryAndAccountFields(brief) as Record<string, unknown>)
      : (brief as unknown as Record<string, unknown>)
    return {
      mode: accessMode,
      ...payload
    }
  }

  // 4. get_runtime_health_feed
  if (toolName === 'get_runtime_health_feed') {
    const limit = parseOptionalBoundedInt(args.limit, 50, 1, 200)
    const severity =
      typeof args.severity === 'string' && SEVERITY_SET.has(args.severity)
        ? (args.severity as RuntimeHealthSeverity)
        : undefined
    const kind =
      typeof args.kind === 'string' && KIND_SET.has(args.kind)
        ? (args.kind as RuntimeHealthEventKind)
        : undefined
    const since =
      typeof args.since === 'string' && args.since.trim().length > 0
        ? args.since.trim().slice(0, 64)
        : undefined

    const feed = repos.runtimeTelemetryHub
      ? repos.runtimeTelemetryHub.getFeed({ limit, severity, kind, since })
      : {
          events: [],
          summary: {
            totalBuffered: 0,
            errorCount: 0,
            warnCount: 0,
            criticalCount: 0,
            latestTimestamp: null,
            countsByKind: {}
          }
        }
    return {
      mode: accessMode,
      ...feed
    }
  }

  // 5. get_ui_runtime_state
  if (toolName === 'get_ui_runtime_state') {
    const uiState = repos.uiControlBridge?.getUiState() ?? null
    const takeoverState =
      repos.uiControlBridge?.getTakeoverState({ privacyRatioOnly: isPrivacyRatioOnly }) ?? null
    return {
      mode: accessMode,
      available: Boolean(repos.uiControlBridge),
      uiState,
      takeoverState
    }
  }

  // 6. run_system_doctor
  if (toolName === 'run_system_doctor') {
    const includeProxyProbe = args.includeProxyProbe === true
    if (
      repos.diagnosticsService &&
      typeof repos.diagnosticsService.runSystemDoctor === 'function'
    ) {
      const doctor = await repos.diagnosticsService.runSystemDoctor({
        includeNetworkProbes: includeProxyProbe,
        locale: getAppLocale()
      })
      return {
        mode: accessMode,
        ...sanitizeDoctorReportForMcp(doctor as unknown as Record<string, unknown>)
      }
    }
    const capability = repos.diagnosticsService?.getDataCapabilityOverview(getAppLocale()) ?? null
    return {
      mode: accessMode,
      available: Boolean(capability),
      capability: capability
        ? sanitizeDoctorReportForMcp(capability as unknown as Record<string, unknown>)
        : null
    }
  }

  throw new McpPolicyError('UNKNOWN_TOOL', `Unsupported MCP v2 read tool "${String(toolName)}"`, 'error')
}

// ---------------------------------------------------------------------------
// 2. MCP v2 Write / UI Control / Repair / Rollback Tools (12 Tools)
// ---------------------------------------------------------------------------

export function preValidateMcpV2WriteTool(
  toolName: McpV2WriteToolName,
  args: Record<string, unknown>,
  nowProvider: () => Date
): void {
  if (toolName === 'navigate_desktop_ui') {
    if (typeof args.action !== 'string' || !UI_ACTION_SET.has(args.action)) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `navigate_desktop_ui action must be one of: ${AGENT_UI_COMMAND_ACTIONS.join(', ')}`,
        'error'
      )
    }
    return
  }

  if (toolName === 'switch_quote_source') {
    if (typeof args.preference !== 'string' || !QUOTE_PREF_SET.has(args.preference)) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `switch_quote_source preference must be one of: ${MARKET_DATA_SOURCE_PREFERENCES.join(', ')}`,
        'error'
      )
    }
    return
  }

  if (toolName === 'edit_ledger_event') {
    parseRequiredNonEmptyString(args.eventId, 'eventId', 120)
    if (typeof args.eventDate === 'string') {
      assertNotFutureDate(args.eventDate.trim(), 'eventDate', nowProvider)
    }
    return
  }

  if (toolName === 'reverse_ledger_event') {
    parseRequiredNonEmptyString(args.eventId, 'eventId', 120)
    return
  }

  if (toolName === 'batch_repair_ledger') {
    if (!Array.isArray(args.operations) || args.operations.length === 0 || args.operations.length > 30) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'batch_repair_ledger requires a non-empty operations array (1..30 items)',
        'error'
      )
    }
    return
  }

  if (toolName === 'link_transfer_pairs') {
    if (!Array.isArray(args.pairs) || args.pairs.length === 0 || args.pairs.length > 30) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'link_transfer_pairs requires a non-empty pairs array (1..30 items)',
        'error'
      )
    }
    return
  }

  if (toolName === 'apply_stock_split') {
    parseRequiredNonEmptyString(args.assetId, 'assetId', 120)
    const eventDate = parseRequiredNonEmptyString(args.eventDate, 'eventDate', 10)
    assertNotFutureDate(eventDate, 'eventDate', nowProvider)
    parseRequiredPositiveInt(args.ratioNumerator, 'ratioNumerator')
    parseRequiredPositiveInt(args.ratioDenominator, 'ratioDenominator')
    return
  }

  if (toolName === 'confirm_pending_fund') {
    parseRequiredNonEmptyString(args.pendingEventId, 'pendingEventId', 120)
    const confirmDate = parseRequiredNonEmptyString(args.confirmDate, 'confirmDate', 10)
    assertNotFutureDate(confirmDate, 'confirmDate', nowProvider)
    parseRequiredPositiveInt(args.officialNavScaled, 'officialNavScaled')
    parseRequiredPositiveInt(args.confirmedUnitsScaled, 'confirmedUnitsScaled')
    if (args.status !== 'confirmed' && args.status !== 'cancelled') {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'confirm_pending_fund status must be "confirmed" or "cancelled"',
        'error'
      )
    }
    return
  }

  if (toolName === 'set_manual_price_or_fx') {
    if (args.kind !== 'price' && args.kind !== 'fx') {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'set_manual_price_or_fx kind must be "price" or "fx"',
        'error'
      )
    }
    if (args.kind === 'price') {
      parseRequiredPositiveInt(args.priceScaled, 'priceScaled')
      if (!args.assetId && !args.symbol) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          'set_manual_price_or_fx (kind="price") requires assetId or symbol',
          'error'
        )
      }
    } else {
      const pair = parseRequiredNonEmptyString(args.pair, 'pair', 12)
      if (!/^[A-Z]{3}\/[A-Z]{3}$/i.test(pair)) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          'set_manual_price_or_fx (kind="fx") requires pair formatted like "USD/CNY"',
          'error'
        )
      }
    }
    return
  }

  if (toolName === 'manage_rebalance_targets') {
    parseRequiredNonEmptyString(args.groupScopeKey, 'groupScopeKey', 120)
    if (typeof args.targetLevel !== 'string' || !REBALANCE_LEVEL_SET.has(args.targetLevel)) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `targetLevel must be one of: ${REBALANCE_TARGET_LEVELS.join(', ')}`,
        'error'
      )
    }
    if (!args.targetWeightsBps || typeof args.targetWeightsBps !== 'object' || Array.isArray(args.targetWeightsBps)) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'targetWeightsBps must be an object mapping bucket keys to integer basis points',
        'error'
      )
    }
    return
  }

  if (toolName === 'manage_credit_cards_or_bills') {
    if (
      args.action !== 'upsert_card' &&
      args.action !== 'upsert_statement' &&
      args.action !== 'record_repayment' &&
      args.action !== 'record_card_activity'
    ) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'manage_credit_cards_or_bills action must be upsert_card, upsert_statement, record_repayment, or record_card_activity',
        'error'
      )
    }
    if (!args.payload || typeof args.payload !== 'object' || Array.isArray(args.payload)) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        'manage_credit_cards_or_bills requires a payload object',
        'error'
      )
    }
    if (args.action === 'upsert_card') {
      parseWithZodForMcp(upsertCardSchema, args.payload, 'upsert_card')
    } else if (args.action === 'upsert_statement') {
      parseWithZodForMcp(upsertStatementSchema, args.payload, 'upsert_statement')
    } else if (args.action === 'record_repayment') {
      parseWithZodForMcp(recordRepaymentSchema, args.payload, 'record_repayment')
    } else if (args.action === 'record_card_activity') {
      parseWithZodForMcp(recordCreditCardActivitySchema, args.payload, 'record_card_activity')
    }
    return
  }

  if (toolName === 'undo_last_agent_action') {
    if (args.entryId !== undefined) {
      parseRequiredNonEmptyString(args.entryId, 'entryId', 120)
    }
  }
}

export async function executeMcpV2WriteTool(
  toolName: McpV2WriteToolName,
  args: Record<string, unknown>,
  repos: McpReposAccess,
  accessMode: McpAccessMode,
  preWriteBackupPath: string | null,
  ctx: {
    nowProvider: () => Date
    undoEntryId?: string | null
  }
): Promise<{
  data: Record<string, unknown>
  summary: string
  backupPath?: string | null
  undoEntryId?: string | null
  mutatedLedger?: boolean
  affectedEventIds?: string[]
}> {
  // 1. navigate_desktop_ui (no SQLite mutation)
  if (toolName === 'navigate_desktop_ui') {
    if (!repos.uiControlBridge) {
      throw new McpPolicyError('INTERNAL_ERROR', 'UI Control Bridge is not configured', 'error')
    }
    const action = args.action as AgentUiCommandAction
    const cmd = repos.uiControlBridge.dispatchUiCommand({
      action,
      view: typeof args.view === 'string' ? args.view : undefined,
      modal: typeof args.modal === 'string' ? args.modal : undefined,
      symbol: typeof args.symbol === 'string' ? args.symbol : undefined,
      market:
        typeof args.market === 'string' && MARKET_SET.has(args.market)
          ? (args.market as Market)
          : undefined,
      eventIds: Array.isArray(args.eventIds)
        ? args.eventIds.filter((x): x is string => typeof x === 'string')
        : undefined,
      reasonZh: typeof args.reasonZh === 'string' ? args.reasonZh : undefined,
      reasonEn: typeof args.reasonEn === 'string' ? args.reasonEn : undefined
    })
    return {
      data: {
        mode: accessMode,
        dispatched: true,
        command: cmd
      },
      summary: `Dispatched UI command ${cmd.action}${cmd.view ? ` -> ${cmd.view}` : ''}${cmd.modal ? ` (${cmd.modal})` : ''}`,
      mutatedLedger: false
    }
  }

  // 2. switch_quote_source (self-healing quote source switch)
  if (toolName === 'switch_quote_source') {
    const preference = args.preference as MarketDataSourcePreference
    if (typeof repos.setMarketDataSourcePreference !== 'function') {
      throw new McpPolicyError(
        'INTERNAL_ERROR',
        'Market data source switcher is not configured',
        'error'
      )
    }
    const applied = repos.setMarketDataSourcePreference(preference)
    repos.runtimeTelemetryHub?.emit({
      kind: 'self_heal_action',
      severity: 'info',
      code: `QUOTE_SOURCE_${applied.toUpperCase()}`,
      source: 'mcp',
      message: `Switched market quote source preference to ${applied}`
    })
    let refreshResult: Record<string, unknown> | null = null
    if (args.refreshQuotesNow === true && typeof repos.refreshQuotes === 'function') {
      refreshResult = await repos.refreshQuotes({ scope: 'all' })
    }
    return {
      data: {
        mode: accessMode,
        preference: applied,
        refreshResult
      },
      summary: `Switched quote data source preference to ${applied}`,
      mutatedLedger: false
    }
  }

  // 3. edit_ledger_event
  if (toolName === 'edit_ledger_event') {
    if (!repos.wealthPlanner || typeof repos.wealthPlanner.editLedgerActivity !== 'function') {
      throw new McpPolicyError('INTERNAL_ERROR', 'WealthPlannerRepository is unavailable', 'error')
    }
    const eventId = parseRequiredNonEmptyString(args.eventId, 'eventId', 120)
    const edited = repos.wealthPlanner.editLedgerActivity({
      eventId,
      eventDate: parseOptionalIsoDate(args.eventDate, 'eventDate'),
      quantityScaled: parseOptionalNullablePositiveInt(args.quantityScaled, 'quantityScaled'),
      unitPriceScaled: parseOptionalNullablePositiveInt(args.unitPriceScaled, 'unitPriceScaled'),
      amountMinor: parseOptionalNullablePositiveInt(args.amountMinor, 'amountMinor'),
      feeMinor:
        args.feeMinor === undefined
          ? undefined
          : args.feeMinor === null
            ? null
            : parseOptionalNonNegativeInt(args.feeMinor, 'feeMinor'),
      taxMinor:
        args.taxMinor === undefined
          ? undefined
          : args.taxMinor === null
            ? null
            : parseOptionalNonNegativeInt(args.taxMinor, 'taxMinor'),
      note: parseOptionalNullableString(args.note, 'note', 500)
    })
    repos.portfolio.invalidateReadCache()
    return {
      data: {
        mode: accessMode,
        originalEventId: eventId,
        reversalEventId: edited.reversedEventId,
        replacementEventId: edited.newEventId,
        undoEntryId: ctx.undoEntryId ?? null,
        backupPath: preWriteBackupPath
      },
      summary: `Edited ledger event ${eventId} -> ${edited.newEventId}`,
      undoEntryId: ctx.undoEntryId ?? null,
      mutatedLedger: true,
      affectedEventIds: [eventId, edited.newEventId]
    }
  }

  // 4. reverse_ledger_event
  if (toolName === 'reverse_ledger_event') {
    const eventId = parseRequiredNonEmptyString(args.eventId, 'eventId', 120)
    const reason =
      parseOptionalNullableString(args.reason, 'reason', 300) ?? 'Reversed via MCP agent'
    const rev =
      repos.wealthPlanner && typeof repos.wealthPlanner.reverseLedgerActivity === 'function'
        ? repos.wealthPlanner.reverseLedgerActivity({ eventId, reason })
        : repos.portfolio.reverseEvent(eventId, reason)
    repos.portfolio.invalidateReadCache()
    return {
      data: {
        mode: accessMode,
        reversedEventId: eventId,
        reversalEventId: rev.event.id,
        undoEntryId: ctx.undoEntryId ?? null,
        backupPath: preWriteBackupPath
      },
      summary: `Reversed ledger event ${eventId} (${rev.event.id})`,
      undoEntryId: ctx.undoEntryId ?? null,
      mutatedLedger: true,
      affectedEventIds: [eventId, rev.event.id]
    }
  }

  // 5. batch_repair_ledger (supports dryRun: true without mutating or snapshotting!)
  if (toolName === 'batch_repair_ledger') {
    const dryRun = args.dryRun === true
    const operations = args.operations as SafeRepairOperationInput[]
    const affected: string[] = []
    const res = await executeSafeRepairBatch(
      {
        portfolio: repos.portfolio,
        obligations: repos.obligations ?? null,
        reconciliation: repos.reconciliation ?? null,
        wealthPlanner: repos.wealthPlanner ?? null,
        engine: repos.engine ?? null,
        ohlcvService: repos.ohlcvService ?? null
      },
      { dryRun, operations },
      {
        // Note: `executeSafeRepairBatch` owns pre-validation, snapshot capture,
        // automatic mid-batch rollback (routed through exclusive DB lifecycle when available),
        // and unused-snapshot cleanup so invalid or rolled-back batches leave zero orphan snapshots.
        undoJournal: !dryRun && !ctx.undoEntryId ? (repos.agentUndoJournal ?? null) : null,
        actorLabel: 'MCP Agent',
        rollbackUndoEntry: async (entryId) => {
          if (repos.undoAgentAction) {
            await repos.undoAgentAction({ entryId })
          } else if (repos.agentUndoJournal) {
            await repos.agentUndoJournal.undoAction(entryId)
          }
        },
        onMutated: (ids) => {
          affected.push(...ids)
        }
      }
    )
    const effectiveUndoId = ctx.undoEntryId ?? res.undoEntryId ?? null
    return {
      data: {
        mode: accessMode,
        ...res,
        undoEntryId: dryRun ? null : effectiveUndoId,
        backupPath: dryRun ? null : preWriteBackupPath
      },
      summary: dryRun
        ? `Previewed batch_repair_ledger (${operations.length} op(s), dryRun=true)`
        : `Executed batch_repair_ledger (${res.appliedCount} applied, ${res.failedCount} failed)`,
      undoEntryId: dryRun ? null : effectiveUndoId,
      mutatedLedger: !dryRun && res.appliedCount > 0,
      affectedEventIds: affected
    }
  }

  // 6. link_transfer_pairs
  if (toolName === 'link_transfer_pairs') {
    if (!repos.wealthPlanner || typeof repos.wealthPlanner.linkTransferPairs !== 'function') {
      throw new McpPolicyError('INTERNAL_ERROR', 'WealthPlannerRepository is unavailable', 'error')
    }
    const rawPairs = args.pairs as Array<{ outflowEventId: string; inflowEventId: string }>
    const pairs = rawPairs.map((p, idx) => ({
      outflowEventId: parseRequiredNonEmptyString(p.outflowEventId, `pairs[${idx}].outflowEventId`, 120),
      inflowEventId: parseRequiredNonEmptyString(p.inflowEventId, `pairs[${idx}].inflowEventId`, 120)
    }))
    const linked = repos.wealthPlanner.linkTransferPairs({ pairs })
    repos.portfolio.invalidateReadCache()
    const transferEventIds = linked.receipts.map((r) => r.transferEventId)
    return {
      data: {
        mode: accessMode,
        ...linked,
        createdTransferEventIds: transferEventIds,
        undoEntryId: ctx.undoEntryId ?? null,
        backupPath: preWriteBackupPath
      },
      summary: `Linked ${linked.linkedCount} transfer pair(s)`,
      undoEntryId: ctx.undoEntryId ?? null,
      mutatedLedger: true,
      affectedEventIds: transferEventIds
    }
  }

  // 7. apply_stock_split
  if (toolName === 'apply_stock_split') {
    const assetId = parseRequiredNonEmptyString(args.assetId, 'assetId', 120)
    const eventDate = parseRequiredNonEmptyString(args.eventDate, 'eventDate', 10)
    const ratioNumerator = parseRequiredPositiveInt(args.ratioNumerator, 'ratioNumerator')
    const ratioDenominator = parseRequiredPositiveInt(args.ratioDenominator, 'ratioDenominator')
    const note = parseOptionalNullableString(args.note, 'note', 300) ?? null
    const splitRes = repos.portfolio.applyStockSplit({
      assetId,
      eventDate,
      ratioNumerator,
      ratioDenominator,
      note
    })
    return {
      data: {
        mode: accessMode,
        eventId: splitRes.eventId,
        assetId: splitRes.assetId,
        eventDate: splitRes.eventDate,
        ratioNumerator: splitRes.ratioNumerator,
        ratioDenominator: splitRes.ratioDenominator,
        splitRatioMicros: splitRes.splitRatioMicros,
        undoEntryId: ctx.undoEntryId ?? null,
        backupPath: preWriteBackupPath
      },
      summary: `Applied ${ratioNumerator}:${ratioDenominator} stock split on ${assetId} (${eventDate})`,
      undoEntryId: ctx.undoEntryId ?? null,
      mutatedLedger: true,
      affectedEventIds: [splitRes.eventId]
    }
  }

  // 8. confirm_pending_fund
  if (toolName === 'confirm_pending_fund') {
    const pendingEventId = parseRequiredNonEmptyString(args.pendingEventId, 'pendingEventId', 120)
    const confirmDate = parseRequiredNonEmptyString(args.confirmDate, 'confirmDate', 10)
    const officialNavScaled = parseRequiredPositiveInt(args.officialNavScaled, 'officialNavScaled')
    const confirmedUnitsScaled = parseRequiredPositiveInt(
      args.confirmedUnitsScaled,
      'confirmedUnitsScaled'
    )
    const feeMinor = parseOptionalNonNegativeInt(args.feeMinor, 'feeMinor') ?? 0
    const status = args.status === 'cancelled' ? 'cancelled' : 'confirmed'
    const note = parseOptionalNullableString(args.note, 'note', 300) ?? null
    const confirmed = repos.portfolio.confirmPendingFund({
      pendingEventId,
      confirmDate,
      officialNavScaled,
      confirmedUnitsScaled,
      feeMinor,
      status,
      note
    })
    return {
      data: {
        mode: accessMode,
        pendingEventId,
        confirmedEventId: confirmed.event.id,
        status,
        undoEntryId: ctx.undoEntryId ?? null,
        backupPath: preWriteBackupPath
      },
      summary: `Confirmed pending fund ${pendingEventId} (${status})`,
      undoEntryId: ctx.undoEntryId ?? null,
      mutatedLedger: true,
      affectedEventIds: [pendingEventId, confirmed.event.id]
    }
  }

  // 9. set_manual_price_or_fx
  if (toolName === 'set_manual_price_or_fx') {
    if (args.kind === 'fx') {
      const pair = parseRequiredNonEmptyString(args.pair, 'pair', 12).toUpperCase()
      const rateMicros =
        args.rateMicros === null ? null : parseRequiredPositiveInt(args.rateMicros, 'rateMicros')
      const updated = repos.portfolio.setManualFxOverride(pair, rateMicros)
      return {
        data: {
          mode: accessMode,
          kind: 'fx',
          fxRate: updated,
          undoEntryId: ctx.undoEntryId ?? null,
          backupPath: preWriteBackupPath
        },
        summary: `Updated manual FX override for ${pair}`,
        undoEntryId: ctx.undoEntryId ?? null,
        mutatedLedger: true
      }
    }

    const priceScaled = parseRequiredPositiveInt(args.priceScaled, 'priceScaled')
    if (typeof args.assetId === 'string' && args.assetId.trim().length > 0) {
      const assetId = args.assetId.trim()
      const quote = repos.portfolio.setManualQuoteOverride(assetId, priceScaled)
      return {
        data: {
          mode: accessMode,
          kind: 'price',
          quote,
          undoEntryId: ctx.undoEntryId ?? null,
          backupPath: preWriteBackupPath
        },
        summary: `Set manual quote override for asset ${assetId}`,
        undoEntryId: ctx.undoEntryId ?? null,
        mutatedLedger: true
      }
    }

    const symbol = parseRequiredSymbol(args.symbol)
    const market = args.market !== undefined ? parseRequiredMarket(args.market) : undefined
    const currency = (parseOptionalCurrency(args.currency) ?? 'CNY') as CurrencyCode
    if (repos.maintenanceRepo) {
      const saved = repos.maintenanceRepo.saveManualQuoteOverride({
        symbol,
        market,
        priceScaled,
        currency,
        asOfDate: parseOptionalIsoDate(args.asOfDate, 'asOfDate')
      })
      repos.portfolio.invalidateReadCache()
      return {
        data: {
          mode: accessMode,
          kind: 'price',
          saved,
          undoEntryId: ctx.undoEntryId ?? null,
          backupPath: preWriteBackupPath
        },
        summary: `Set manual quote override for ${symbol}`,
        undoEntryId: ctx.undoEntryId ?? null,
        mutatedLedger: true
      }
    }

    const matched = repos.portfolio
      .listAssets({ includeArchived: false })
      .find((a) => a.symbol.toUpperCase() === symbol && (!market || a.market === market))
    if (!matched) {
      throw new McpPolicyError('INVALID_ARGUMENT', `Asset not found for symbol "${symbol}"`, 'error')
    }
    const quote = repos.portfolio.setManualQuoteOverride(matched.id, priceScaled)
    return {
      data: {
        mode: accessMode,
        kind: 'price',
        quote,
        undoEntryId: ctx.undoEntryId ?? null,
        backupPath: preWriteBackupPath
      },
      summary: `Set manual quote override for ${symbol} (${matched.id})`,
      undoEntryId: ctx.undoEntryId ?? null,
      mutatedLedger: true
    }
  }

  // 10. manage_rebalance_targets
  if (toolName === 'manage_rebalance_targets') {
    const groupScopeKey = parseRequiredNonEmptyString(args.groupScopeKey, 'groupScopeKey', 120)
    const targetLevel = args.targetLevel as RebalanceTargetLevel
    const templateName = parseOptionalNullableString(args.templateName, 'templateName', 120) ?? null
    const driftThresholdBps = parseOptionalBoundedInt(args.driftThresholdBps, 300, 10, 5000)
    const minTradeMinor = parseOptionalNonNegativeInt(args.minTradeMinor, 'minTradeMinor') ?? 0
    const rawWeights = args.targetWeightsBps as Record<string, unknown>
    const targetWeightsBps: Record<string, number> = {}
    let sum = 0
    for (const [k, v] of Object.entries(rawWeights)) {
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 10_000) {
        throw new McpPolicyError(
          'INVALID_ARGUMENT',
          `targetWeightsBps["${k}"] must be an integer between 0 and 10000`,
          'error'
        )
      }
      targetWeightsBps[k] = v
      sum += v
    }
    if (sum !== 10_000) {
      throw new McpPolicyError(
        'INVALID_ARGUMENT',
        `targetWeightsBps must sum to exactly 10000 bps (got ${sum})`,
        'error'
      )
    }
    const saved = repos.portfolio.saveRebalanceTarget({
      groupScopeKey,
      targetLevel,
      templateName,
      targetWeightsBps,
      driftThresholdBps,
      minTradeMinor
    })
    return {
      data: {
        mode: accessMode,
        target: saved,
        undoEntryId: ctx.undoEntryId ?? null,
        backupPath: preWriteBackupPath
      },
      summary: `Saved rebalance target (${groupScopeKey}/${targetLevel})`,
      undoEntryId: ctx.undoEntryId ?? null,
      mutatedLedger: true
    }
  }

  // 11. manage_credit_cards_or_bills
  if (toolName === 'manage_credit_cards_or_bills') {
    const action = args.action as
      | 'upsert_card'
      | 'upsert_statement'
      | 'record_repayment'
      | 'record_card_activity'
    const payload = args.payload as Record<string, unknown>

    if (action === 'record_card_activity') {
      if (!repos.maintenanceRepo) {
        throw new McpPolicyError(
          'INTERNAL_ERROR',
          'PortfolioMaintenanceRepository is unavailable for record_card_activity',
          'error'
        )
      }
      const parsedActivity = parseWithZodForMcp(
        recordCreditCardActivitySchema,
        payload,
        'record_card_activity'
      )
      const res = repos.maintenanceRepo.recordCreditCardActivity(parsedActivity)
      repos.portfolio.invalidateReadCache()
      return {
        data: {
          mode: accessMode,
          action,
          result: res,
          undoEntryId: ctx.undoEntryId ?? null,
          backupPath: preWriteBackupPath
        },
        summary: `Recorded credit card ${res.kind} (${res.ledgerEventId})`,
        undoEntryId: ctx.undoEntryId ?? null,
        mutatedLedger: true,
        affectedEventIds: [res.ledgerEventId]
      }
    }

    if (!repos.obligations) {
      throw new McpPolicyError('INTERNAL_ERROR', 'ObligationsRepository is unavailable', 'error')
    }

    if (action === 'upsert_card') {
      const parsedCard = parseWithZodForMcp(upsertCardSchema, payload, 'upsert_card')
      const card = repos.obligations.upsertCard(parsedCard as UpsertCardInput)
      return {
        data: {
          mode: accessMode,
          action,
          card,
          undoEntryId: ctx.undoEntryId ?? null,
          backupPath: preWriteBackupPath
        },
        summary: `Upserted credit card ${card.id}`,
        undoEntryId: ctx.undoEntryId ?? null,
        mutatedLedger: true
      }
    }

    if (action === 'upsert_statement') {
      const parsedStatement = parseWithZodForMcp(upsertStatementSchema, payload, 'upsert_statement')
      const statement = repos.obligations.upsertStatement(parsedStatement as UpsertStatementInput)
      return {
        data: {
          mode: accessMode,
          action,
          statement,
          undoEntryId: ctx.undoEntryId ?? null,
          backupPath: preWriteBackupPath
        },
        summary: `Upserted credit card statement ${statement.id} (${statement.cycleKey})`,
        undoEntryId: ctx.undoEntryId ?? null,
        mutatedLedger: true
      }
    }

    const parsedRepayment = parseWithZodForMcp(recordRepaymentSchema, payload, 'record_repayment')
    const payment = repos.obligations.recordRepayment(parsedRepayment as RecordRepaymentInput)
    return {
      data: {
        mode: accessMode,
        action,
        payment,
        undoEntryId: ctx.undoEntryId ?? null,
        backupPath: preWriteBackupPath
      },
      summary: `Recorded repayment ${payment.id}`,
      undoEntryId: ctx.undoEntryId ?? null,
      mutatedLedger: true,
      affectedEventIds: payment.ledgerEventId ? [payment.ledgerEventId] : []
    }
  }

  // 12. undo_last_agent_action
  if (toolName === 'undo_last_agent_action') {
    if (!repos.undoAgentAction && !repos.agentUndoJournal) {
      throw new McpPolicyError('INTERNAL_ERROR', 'AgentUndoJournal is not configured', 'error')
    }
    const entryId =
      typeof args.entryId === 'string' && args.entryId.trim().length > 0
        ? args.entryId.trim()
        : undefined
    const undone = repos.undoAgentAction
      ? await repos.undoAgentAction({ entryId })
      : await repos.agentUndoJournal!.undoAction(entryId)
    return {
      data: {
        mode: accessMode,
        undone: undone.undone,
        entry: undone.entry,
        ledgerGeneration: undone.ledgerGeneration
      },
      summary: `Rolled back agent action ${undone.entry.entryId} (${undone.entry.toolName})`,
      mutatedLedger: true
    }
  }

  throw new McpPolicyError('UNKNOWN_TOOL', `Unsupported MCP v2 write tool "${String(toolName)}"`, 'error')
}

// ---------------------------------------------------------------------------
// 3. MCP v2 Resources Reader (`gildstep://*`)
// ---------------------------------------------------------------------------

export async function readMcpResource(
  uri: string,
  repos: McpReposAccess,
  accessMode: McpAccessMode,
  ctx: { nowProvider: () => Date }
): Promise<{ uri: string; mimeType: 'application/json'; data: Record<string, unknown> }> {
  const isPrivacyRatioOnly = accessMode === 'privacy_ratio_only'

  if (uri === 'gildstep://runtime/health-feed') {
    const data = await executeMcpV2ReadTool('get_runtime_health_feed', {}, repos, accessMode, ctx)
    return { uri, mimeType: 'application/json', data }
  }

  if (uri === 'gildstep://runtime/ui-state') {
    const data = await executeMcpV2ReadTool('get_ui_runtime_state', {}, repos, accessMode, ctx)
    return { uri, mimeType: 'application/json', data }
  }

  if (uri === 'gildstep://audit/ledger-contradictions') {
    const data = await executeMcpV2ReadTool(
      'audit_ledger_contradictions',
      {},
      repos,
      accessMode,
      ctx
    )
    return { uri, mimeType: 'application/json', data }
  }

  if (uri === 'gildstep://agent/undo-journal') {
    const entries = repos.agentUndoJournal
      ? repos.agentUndoJournal.listEntries({
          includeUndone: true,
          privacyBlur: isPrivacyRatioOnly
        })
      : []
    const safeEntries = entries.map((e) => ({
      entryId: e.entryId,
      toolName: e.toolName,
      actorLabel: e.actorLabel,
      summaryZh: e.summaryZh,
      summaryEn: e.summaryEn,
      profile: e.profile,
      createdAt: e.createdAt,
      sizeBytes: e.sizeBytes,
      undone: e.undone,
      undoneAt: e.undoneAt,
      privacyRedacted: e.privacyRedacted
    }))
    return {
      uri,
      mimeType: 'application/json',
      data: {
        mode: accessMode,
        count: safeEntries.length,
        entries: safeEntries
      }
    }
  }

  throw new McpPolicyError('NOT_FOUND', `Unknown MCP resource URI "${uri}"`, 'error')
}
