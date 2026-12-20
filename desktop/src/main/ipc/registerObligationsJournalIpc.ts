import crypto from 'node:crypto'
import { z } from 'zod'
import type { AppLocale } from '../../shared/i18n/core'
import type {
  AlertEventRecord,
  CrossAssetContextResult,
  ViewScope
} from '../../shared/types/domain'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import {
  acknowledgeAlertEventSchema,
  buildAgentContextPackSchema,
  cancelLocalAgentRunSchema,
  deleteByIdSchema,
  deleteResearchReportSchema,
  evaluateDecisionSignalOutcomesSchema,
  getCashMetricsSchema,
  getDecisionSignalStatsSchema,
  getResearchReportSchema,
  idSchema,
  importManualAgentResultSchema,
  listDecisionSignalsSchema,
  listResearchReportsSchema,
  listStatementsWithRemainingSchema,
  recordRepaymentSchema,
  reverseRepaymentSchema,
  runLocalAgentAnalysisSchema,
  updateDecisionSignalStatusSchema,
  updateLocalAgentConfigSchema,
  updateObligationInstanceSchema,
  upsertAlertRuleSchema,
  upsertCardSchema,
  upsertJournalSchema,
  upsertRecurringObligationSchema,
  upsertStatementSchema
} from '../../shared/schemas/ipc'
import {
  resolveAgentPrivacyFlags,
  type AgentPromptScopeBinding
} from '../../shared/engine/agentContext'
import { getTodayIsoInTimezone } from '../../shared/engine/obligations'
import {
  buildAgentContextPackWithScopeMeta,
  type DomainRepositories
} from '../db/repositories'
import { GuardIpcError, type SecurityGuard } from '../security/guard'
import type {
  AgentAnalysisRiskContext,
  LocalAgentService
} from '../services/agent/localAgentService'
import type { OhlcvService } from '../services/quotes/ohlcvService'
import type { DesktopDialogsLike, IpcRegisterFn } from './registerIpc'

const listStatementsOptSchema = z
  .object({
    cardId: idSchema.optional()
  })
  .optional()

const listInstancesOptSchema = z
  .object({
    obligationId: idSchema.optional(),
    cycleKey: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional()
  })
  .optional()

const listPaymentsOptSchema = z
  .object({
    statementId: idSchema.optional(),
    obligationInstanceId: idSchema.optional()
  })
  .optional()

const listJournalsOptSchema = z
  .object({
    strategyTag: z.string().max(64).optional(),
    emotionTag: z.string().max(64).optional()
  })
  .optional()

const listAlertEventsOptSchema = z
  .object({
    limit: z.number().int().min(1).max(500).optional()
  })
  .optional()

export interface RegisterObligationsJournalIpcDeps {
  register: IpcRegisterFn
  guard: SecurityGuard
  requireRepos: () => DomainRepositories
  markLedgerMutated: () => void
  assertNotFutureActualDate: (isoDate: string, fieldLabel: string) => void
  evaluateAlertsAndNotify: () => Promise<{ triggeredCount: number; events: AlertEventRecord[] }>
  localAgentService: LocalAgentService
  ohlcvService: OhlcvService
  assembleAgentCrossAssetAndRiskContext?: (args?: {
    scope?: ViewScope
    groupScopeKey?: string
    focusSymbols?: string[]
  }) => {
    crossAssetContext: CrossAssetContextResult
    riskContext: AgentAnalysisRiskContext
  }
  recordPromptScopeBinding: (
    promptHash: string,
    binding: AgentPromptScopeBinding,
    promptRef?: string,
    visibleLiteralTokens?: ReadonlyArray<{ token: string; market?: string | null }>
  ) => void
  locale: () => AppLocale
  dialogText: (key: string) => string
  nowProvider: () => Date
  dialogs: DesktopDialogsLike
  onSafeLog?: (event: string, code?: string) => void
}

/**
 * Registers 3-Layer Credit Cards & Recurring Obligations, Trade Journals,
 * Alerts, and Local Agent Research Workbench IPC handlers.
 */
export function registerObligationsJournalIpcHandlers(
  deps: RegisterObligationsJournalIpcDeps
): void {
  const {
    register,
    guard,
    requireRepos,
    markLedgerMutated,
    assertNotFutureActualDate,
    evaluateAlertsAndNotify,
    localAgentService,
    ohlcvService,
    assembleAgentCrossAssetAndRiskContext,
    recordPromptScopeBinding,
    locale,
    dialogText,
    nowProvider,
    dialogs,
    onSafeLog
  } = deps

  // -------------------------------------------------------------------------
  // 3-Layer Credit Cards & Recurring Obligations
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.OBLIGATIONS_LIST_CARDS, {}, () =>
    requireRepos().obligations.listCards({ includeInactive: true })
  )

  register(IPC_CHANNELS.OBLIGATIONS_UPSERT_CARD, { mutatesDb: true }, (payload) => {
    const parsed = upsertCardSchema.parse(payload)
    const saved = requireRepos().obligations.upsertCard(parsed)
    markLedgerMutated()
    return saved
  })

  register(IPC_CHANNELS.OBLIGATIONS_LIST_STATEMENTS, {}, (payload) => {
    const parsed = listStatementsOptSchema.parse(payload)
    return requireRepos().obligations.listStatements(parsed?.cardId)
  })

  // Invariant: Single source of truth for statement allocations & remaining due
  register(IPC_CHANNELS.OBLIGATIONS_LIST_STATEMENTS_WITH_REMAINING, {}, (payload) => {
    const parsed = listStatementsWithRemainingSchema.parse(payload)
    const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
    return requireRepos().obligations.listStatementsWithRemaining({
      cardId: parsed?.cardId,
      asOfDate: parsed?.asOfDate ?? todayIso
    })
  })

  register(IPC_CHANNELS.OBLIGATIONS_UPSERT_STATEMENT, { mutatesDb: true }, (payload) => {
    const parsed = upsertStatementSchema.parse(payload)
    const result = requireRepos().obligations.upsertStatement(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.OBLIGATIONS_LIST_RECURRING, {}, () =>
    requireRepos().obligations.listRecurringObligations({ includeInactive: true })
  )

  register(IPC_CHANNELS.OBLIGATIONS_UPSERT_RECURRING, { mutatesDb: true }, (payload) => {
    const parsed = upsertRecurringObligationSchema.parse(payload)
    const repos = requireRepos()
    const saved = repos.obligations.upsertRecurringObligation(parsed)
    const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
    repos.obligations.ensureMonthlyInstances(todayIso)
    markLedgerMutated()
    return saved
  })

  register(IPC_CHANNELS.OBLIGATIONS_LIST_INSTANCES, {}, (payload) => {
    const parsed = listInstancesOptSchema.parse(payload)
    return requireRepos().obligations.listObligationInstances(parsed)
  })

  register(IPC_CHANNELS.OBLIGATIONS_UPDATE_INSTANCE, { mutatesDb: true }, (payload) => {
    const parsed = updateObligationInstanceSchema.parse(payload)
    const updated = requireRepos().obligations.updateObligationInstance(parsed)
    markLedgerMutated()
    return updated
  })

  register(IPC_CHANNELS.OBLIGATIONS_LIST_PAYMENTS, {}, (payload) => {
    const parsed = listPaymentsOptSchema.parse(payload)
    return requireRepos().obligations.listPayments(parsed)
  })

  register(IPC_CHANNELS.OBLIGATIONS_RECORD_REPAYMENT, { mutatesDb: true }, (payload) => {
    const parsed = recordRepaymentSchema.parse(payload)
    assertNotFutureActualDate(parsed.paidDate, dialogText('repayment'))
    const result = requireRepos().obligations.recordRepayment(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.OBLIGATIONS_REVERSE_REPAYMENT, { mutatesDb: true }, (payload) => {
    const parsed = reverseRepaymentSchema.parse(payload)
    const result = requireRepos().obligations.reverseRepayment(parsed.paymentId, parsed.note)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.OBLIGATIONS_GET_CASH_METRICS, {}, (payload) => {
    const parsed = getCashMetricsSchema.parse(payload)
    return requireRepos().obligations.getCashMetrics(parsed?.asOfDate, parsed?.windowDays)
  })

  // -------------------------------------------------------------------------
  // Trade Journals
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.JOURNAL_LIST, {}, (payload) => {
    const parsed = listJournalsOptSchema.parse(payload)
    return requireRepos().settingsAlerts.listJournals(parsed)
  })

  register(IPC_CHANNELS.JOURNAL_UPSERT, { mutatesDb: true }, (payload) => {
    const parsed = upsertJournalSchema.parse(payload)
    return requireRepos().settingsAlerts.upsertJournal(parsed)
  })

  // -------------------------------------------------------------------------
  // Alerts
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.ALERTS_LIST_RULES, {}, () => requireRepos().settingsAlerts.listAlertRules())

  register(IPC_CHANNELS.ALERTS_UPSERT_RULE, { mutatesDb: true }, (payload) => {
    const parsed = upsertAlertRuleSchema.parse(payload)
    return requireRepos().settingsAlerts.upsertAlertRule(parsed)
  })

  register(IPC_CHANNELS.ALERTS_DELETE_RULE, { mutatesDb: true }, (payload) => {
    const parsed = deleteByIdSchema.parse(payload)
    return requireRepos().settingsAlerts.deleteAlertRule(parsed.id)
  })

  register(IPC_CHANNELS.ALERTS_LIST_EVENTS, {}, (payload) => {
    const parsed = listAlertEventsOptSchema.parse(payload)
    return requireRepos().settingsAlerts.listAlertEvents(parsed)
  })

  register(IPC_CHANNELS.ALERTS_ACK_EVENT, { mutatesDb: true }, (payload) => {
    const parsed = acknowledgeAlertEventSchema.parse(payload)
    return requireRepos().settingsAlerts.acknowledgeAlertEvent(parsed.id, parsed.status)
  })

  register(IPC_CHANNELS.ALERTS_EVALUATE_NOW, { mutatesDb: true }, async () => {
    const { triggeredCount } = await evaluateAlertsAndNotify()
    return { triggeredCount }
  })

  // -------------------------------------------------------------------------
  // Local Agent Research Workbench
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.AGENT_GET_CONFIG, {}, () => localAgentService.getConfig())

  register(IPC_CHANNELS.AGENT_UPDATE_CONFIG, {}, (payload) => {
    const parsed = updateLocalAgentConfigSchema.parse(payload)
    return localAgentService.updateConfig(parsed)
  })

  register(IPC_CHANNELS.AGENT_PICK_CUSTOM_CLI, { sensitive: false }, async () => {
    const startEpoch = guard.getEpoch()
    const picked = await dialogs.showOpenDialog({
      title: dialogText('cli'),
      filters:
        process.platform === 'win32'
          ? [{ name: dialogText('executable'), extensions: ['exe', 'cmd', 'bat'] }]
          : undefined
    })
    if (guard.isLocked() || guard.getEpoch() !== startEpoch) {
      throw new GuardIpcError('CONFLICT', 'Security context changed while picking custom CLI')
    }
    if (picked.canceled || picked.filePaths.length === 0) {
      const cur = localAgentService.getConfig()
      return {
        selected: false,
        customCliLabel: cur.customCliLabel,
        customCliConfigured: cur.customCliConfigured,
        config: cur
      }
    }
    const updated = localAgentService.setApprovedCustomCli(picked.filePaths[0])
    onSafeLog?.('agent_custom_cli_selected', updated.customCliLabel ?? 'none')
    return {
      selected: true,
      customCliLabel: updated.customCliLabel,
      customCliConfigured: updated.customCliConfigured,
      config: updated
    }
  })

  register(IPC_CHANNELS.AGENT_CLEAR_CUSTOM_CLI, { sensitive: false }, () => {
    const updated = localAgentService.clearApprovedCustomCli()
    onSafeLog?.('agent_custom_cli_cleared', 'ok')
    return updated
  })

  register(IPC_CHANNELS.AGENT_DETECT_PROVIDERS, { sensitive: false }, async () =>
    localAgentService.detectProviders()
  )

  register(IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK, {}, (payload) => {
    const parsed = buildAgentContextPackSchema.parse(payload)
    const repos = requireRepos()
    const cfg = localAgentService.getConfig()
    const { includeAmounts, privacyRatioOnly } = resolveAgentPrivacyFlags(
      parsed,
      cfg.privacyMode === 'full_amounts' && cfg.includeAmounts
    )
    // Assign a unique per-copy opaque request reference BEFORE building the prompt so the embedded
    // JSON schema (`additionalProperties: false`) explicitly declares `"promptRef": { const: requestRef }`
    // with zero schema contradiction (P2-02) and every Copy Prompt invocation gets an isolated binding (R4-B).
    const requestRef = `req-${crypto.randomBytes(8).toString('hex')}`
    const { result, scopeBinding } = buildAgentContextPackWithScopeMeta(
      { ...repos, ohlcvService },
      {
        ...parsed,
        includeAmounts,
        privacyRatioOnly
      },
      {
        locale: locale(),
        now: nowProvider,
        maxIntelHeadlines: cfg.maxIntelHeadlines,
        defaultStrategyLens: cfg.defaultStrategyLens,
        defaultIncludeAmounts: cfg.includeAmounts,
        promptRef: requestRef
      }
    )
    const enrichedBinding: AgentPromptScopeBinding = {
      ...scopeBinding,
      promptMetadata: scopeBinding.promptMetadata
        ? { ...scopeBinding.promptMetadata, promptHash: requestRef, promptRef: requestRef }
        : undefined
    }
    const visibleLiteralTokens: Array<{ token: string; market?: string | null }> = []
    for (const h of result.pack.holdings) {
      visibleLiteralTokens.push({ token: h.symbol, market: h.market })
    }
    for (const w of result.pack.watchlist) {
      visibleLiteralTokens.push({ token: w.symbol, market: w.market })
    }
    for (const sym of result.pack.focusSymbols) {
      const norm = sym.trim().toUpperCase()
      if (!norm || enrichedBinding.reverseSymbolMap[norm]) continue
      const matchingAllowed = (enrichedBinding.allowedTargets ?? []).filter(
        (t) => t.symbol.trim().toUpperCase() === norm
      )
      if (matchingAllowed.length > 0) {
        for (const t of matchingAllowed) {
          visibleLiteralTokens.push({ token: norm, market: t.market ?? null })
        }
      } else {
        visibleLiteralTokens.push({ token: norm, market: null })
      }
    }
    recordPromptScopeBinding(requestRef, enrichedBinding, requestRef, visibleLiteralTokens)
    return {
      ...result,
      promptHash: requestRef
    }
  })

  register(IPC_CHANNELS.AGENT_RUN_LOCAL_ANALYSIS, {}, async (payload) => {
    const parsed = runLocalAgentAnalysisSchema.parse(payload)
    if (guard.getWriteGate() !== 'open') {
      throw new GuardIpcError(
        guard.getWriteGate() === 'draining' ? 'WRITE_GATE_DRAINING' : 'DB_READONLY_CORRUPTED',
        'Database write gate is not open for saving agent analysis'
      )
    }
    const assembled = assembleAgentCrossAssetAndRiskContext?.({
      scope: parsed?.scope,
      groupScopeKey: parsed?.groupScopeKey,
      focusSymbols: parsed?.focusSymbols
    })
    const result = await localAgentService.runLocalAnalysis({
      ...(parsed ?? {}),
      ...(assembled
        ? {
            crossAssetContext: assembled.crossAssetContext,
            riskContext: assembled.riskContext
          }
        : {})
    })
    onSafeLog?.('local_agent_analysis_done', result.report.provider)
    return result
  })

  register(IPC_CHANNELS.AGENT_CANCEL_RUN, { sensitive: false }, (payload) => {
    const parsed = cancelLocalAgentRunSchema.parse(payload)
    return localAgentService.cancelRun(parsed)
  })

  register(IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT, { mutatesDb: true }, (payload) => {
    const parsed = importManualAgentResultSchema.parse(payload)
    const assembled = assembleAgentCrossAssetAndRiskContext?.({
      scope: parsed.scope,
      groupScopeKey: parsed.groupScopeKey
    })
    return localAgentService.importManualResult({
      ...parsed,
      ...(assembled
        ? {
            crossAssetContext: assembled.crossAssetContext,
            riskContext: assembled.riskContext
          }
        : {})
    })
  })

  register(IPC_CHANNELS.AGENT_LIST_REPORTS, {}, (payload) => {
    const parsed = listResearchReportsSchema.parse(payload)
    return requireRepos().portfolio.agentResearch.listReports(parsed)
  })

  register(IPC_CHANNELS.AGENT_GET_REPORT, {}, (payload) => {
    const parsed = getResearchReportSchema.parse(payload)
    return requireRepos().portfolio.agentResearch.getReport(parsed.id)
  })

  register(IPC_CHANNELS.AGENT_DELETE_REPORT, { mutatesDb: true }, (payload) => {
    const parsed = deleteResearchReportSchema.parse(payload)
    return requireRepos().portfolio.agentResearch.deleteReport(parsed.id)
  })

  register(IPC_CHANNELS.AGENT_LIST_SIGNALS, {}, (payload) => {
    const parsed = listDecisionSignalsSchema.parse(payload)
    return requireRepos().portfolio.agentResearch.listSignals(parsed)
  })

  register(IPC_CHANNELS.AGENT_UPDATE_SIGNAL_STATUS, { mutatesDb: true }, (payload) => {
    const parsed = updateDecisionSignalStatusSchema.parse(payload)
    return requireRepos().portfolio.agentResearch.updateSignalStatus(parsed)
  })

  register(IPC_CHANNELS.AGENT_EVALUATE_OUTCOMES, { mutatesDb: true }, (payload) => {
    const parsed = evaluateDecisionSignalOutcomesSchema.parse(payload)
    return requireRepos().portfolio.agentResearch.evaluateOutcomes(parsed)
  })

  register(IPC_CHANNELS.AGENT_GET_SIGNAL_STATS, {}, (payload) => {
    const parsed = getDecisionSignalStatsSchema.parse(payload)
    return requireRepos().portfolio.agentResearch.getSignalStats(parsed)
  })
}
