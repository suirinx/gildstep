// Dedicated IPC Registrar for Unified Bi-Directional Agent Runtime,
// 12-Rule Contradiction Audit, Beginner Coaching Brief, Undo Journal,
// Privacy-Safe Runtime Telemetry & UI Control Bus.

import { z } from 'zod'
import {
  AGENT_AUTONOMY_MODES,
  CONTRADICTION_RULE_CODES,
  RUNTIME_HEALTH_EVENT_KINDS,
  RUNTIME_HEALTH_SEVERITIES,
  type BeginnerEarningsScheduleSample
} from '../../shared/types/domain'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import type { SqliteEngine } from '../db/engine'
import { ReconciliationRepository, type DomainRepositories } from '../db/repositories'
import { GuardIpcError, type SecurityGuard } from '../security/guard'
import { getTodayIsoInTimezone } from '../../shared/engine/obligations'
import type { OhlcvService } from '../services/quotes/ohlcvService'
import type { AgentUndoJournal } from '../services/agent/agentUndoJournal'
import type { RuntimeTelemetryHub } from '../services/agent/runtimeTelemetryHub'
import type { UiControlBridge } from '../services/agent/uiControlBridge'
import {
  buildBeginnerBriefFromRepos,
  executeSafeRepairBatch,
  runContradictionAuditFromRepos
} from '../services/agent/agentRuntimeHelpers'
import type { IpcRegisterFn } from './registerIpc'

const isoDateRe = /^\d{4}-\d{2}-\d{2}$/

const setAutonomyModeSchema = z
  .object({
    autonomyMode: z.enum(AGENT_AUTONOMY_MODES)
  })
  .strict()

const listUndoJournalSchema = z
  .object({
    limit: z.number().int().min(1).max(50).optional(),
    includeUndone: z.boolean().optional()
  })
  .strict()
  .optional()

const undoActionSchema = z
  .object({
    entryId: z.string().trim().min(1).max(120).optional()
  })
  .strict()
  .optional()

const auditContradictionsSchema = z
  .object({
    asOfDate: z.string().regex(isoDateRe).optional(),
    rulesFilter: z.array(z.enum(CONTRADICTION_RULE_CODES)).max(12).optional(),
    privacyRatioOnly: z.boolean().optional()
  })
  .strict()
  .optional()

const beginnerBriefSchema = z
  .object({
    scope: z.enum(['investment', 'net_worth']).optional(),
    groupScopeKey: z.string().trim().min(1).max(120).optional(),
    asOfDate: z.string().regex(isoDateRe).optional(),
    privacyRatioOnly: z.boolean().optional()
  })
  .strict()
  .optional()

const safeRepairOperationSchema = z
  .object({
    action: z.enum([
      'edit_ledger_event',
      'reverse_ledger_event',
      'link_transfer_pairs',
      'apply_stock_split',
      'confirm_pending_fund',
      'set_manual_fx'
    ]),
    params: z.record(z.string(), z.unknown())
  })
  .strict()

const applySafeRepairSchema = z
  .object({
    dryRun: z.boolean().optional(),
    operations: z.array(safeRepairOperationSchema).min(1).max(30)
  })
  .strict()

const listRuntimeEventsSchema = z
  .object({
    limit: z.number().int().min(1).max(200).optional(),
    severity: z.enum(RUNTIME_HEALTH_SEVERITIES).optional(),
    kind: z.enum(RUNTIME_HEALTH_EVENT_KINDS).optional(),
    since: z.string().trim().max(64).optional()
  })
  .strict()
  .optional()

const reportRendererErrorSchema = z
  .object({
    code: z.string().trim().min(1).max(64),
    kind: z.enum(['renderer_ui_error', 'renderer_console_error']).optional(),
    activeView: z.string().trim().max(40).optional()
  })
  .strict()

const reportAgentUiStateSchema = z
  .object({
    activeView: z.string().trim().max(40).optional(),
    activeModal: z.string().trim().max(64).nullable().optional(),
    aiDrawerOpen: z.boolean().optional(),
    selectedSymbol: z.string().trim().max(32).nullable().optional(),
    viewScope: z.enum(['investment', 'net_worth']).optional(),
    displayCurrency: z.string().trim().max(8).optional(),
    hasBootstrapError: z.boolean().optional(),
    recentToastCodes: z.array(z.string().trim().max(64)).max(20).optional()
  })
  .strict()

export interface RegisterAgentRuntimeIpcDeps {
  register: IpcRegisterFn
  guard: SecurityGuard
  requireRepos: () => DomainRepositories
  getEngine: () => SqliteEngine | null
  ohlcvService: OhlcvService
  runtimeTelemetryHub: RuntimeTelemetryHub
  agentUndoJournal: AgentUndoJournal
  uiControlBridge: UiControlBridge
  markLedgerMutated: () => void
  runExclusiveDbLifecycle: <T>(fn: () => Promise<T>) => Promise<T>
  getUpcomingEarnings?: () => readonly BeginnerEarningsScheduleSample[]
  nowProvider: () => Date
  onSafeLog?: (event: string, code?: string) => void
}

export function registerAgentRuntimeIpcHandlers(deps: RegisterAgentRuntimeIpcDeps): void {
  const {
    register,
    guard,
    requireRepos,
    getEngine,
    ohlcvService,
    runtimeTelemetryHub,
    agentUndoJournal,
    uiControlBridge,
    markLedgerMutated,
    runExclusiveDbLifecycle,
    getUpcomingEarnings,
    nowProvider,
    onSafeLog
  } = deps

  register(
    IPC_CHANNELS.AGENT_RUNTIME_GET_TAKEOVER_STATE,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    () => uiControlBridge.getTakeoverState({ privacyRatioOnly: guard.isPrivacyBlurred() })
  )

  register(
    IPC_CHANNELS.AGENT_RUNTIME_SET_AUTONOMY_MODE,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    (payload) => {
      const parsed = setAutonomyModeSchema.parse(payload)
      const state = uiControlBridge.setAutonomyMode(parsed.autonomyMode)
      onSafeLog?.('agent_autonomy_mode_updated', parsed.autonomyMode)
      return state
    }
  )

  register(
    IPC_CHANNELS.AGENT_RUNTIME_PAUSE_TAKEOVER,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    () => {
      const state = uiControlBridge.pauseTakeover()
      onSafeLog?.('agent_takeover_paused', 'paused')
      return state
    }
  )

  register(
    IPC_CHANNELS.AGENT_RUNTIME_RESUME_TAKEOVER,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    () => {
      const state = uiControlBridge.resumeTakeover()
      onSafeLog?.('agent_takeover_resumed', 'resumed')
      return state
    }
  )

  register(
    IPC_CHANNELS.AGENT_RUNTIME_LIST_UNDO_JOURNAL,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    (payload) => {
      const parsed = listUndoJournalSchema.parse(payload ?? {})
      return agentUndoJournal.listEntries({
        limit: parsed?.limit,
        includeUndone: parsed?.includeUndone,
        privacyBlur: guard.isPrivacyBlurred()
      })
    }
  )

  register(
    IPC_CHANNELS.AGENT_RUNTIME_UNDO_ACTION,
    {
      allowLedgerGenerationChange: true,
      isLifecycleOp: true,
      allowStaleContext: true
    },
    (payload) => {
      const parsed = undoActionSchema.parse(payload ?? {})
      return runExclusiveDbLifecycle(async () => {
        const res = await agentUndoJournal.undoAction(parsed?.entryId)
        try {
          if (guard.getDbHealth() === 'healthy' && guard.getWriteGate() === 'open') {
            const activeRepos = requireRepos()
            const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
            activeRepos.obligations.ensureMonthlyInstances(todayIso)
          }
        } catch {
          // Best-effort monthly instance refresh after WriteGate reopens
        }
        onSafeLog?.('agent_undo_action_restored', res.entry.toolName)
        return res
      })
    }
  )

  register(
    IPC_CHANNELS.AGENT_RUNTIME_AUDIT_LEDGER_CONTRADICTIONS,
    { allowStaleContext: true },
    (payload) => {
      const parsed = auditContradictionsSchema.parse(payload ?? {})
      const repos = requireRepos()
      const privacyRatioOnly =
        parsed?.privacyRatioOnly === true || guard.isPrivacyBlurred()
      const engine = getEngine()
      const reconciliation =
        engine && engine.isOpen() ? new ReconciliationRepository(engine) : null
      return runContradictionAuditFromRepos(
        {
          portfolio: repos.portfolio,
          obligations: repos.obligations,
          reconciliation,
          wealthPlanner: repos.wealthPlanner,
          engine,
          ohlcvService
        },
        {
          asOfDate: parsed?.asOfDate,
          rulesFilter: parsed?.rulesFilter,
          privacyRatioOnly,
          nowProvider
        }
      )
    }
  )

  register(
    IPC_CHANNELS.AGENT_RUNTIME_GET_BEGINNER_BRIEF,
    { allowStaleContext: true },
    (payload) => {
      const parsed = beginnerBriefSchema.parse(payload ?? {})
      const repos = requireRepos()
      const privacyRatioOnly =
        parsed?.privacyRatioOnly === true || guard.isPrivacyBlurred()
      const engine = getEngine()
      const reconciliation =
        engine && engine.isOpen() ? new ReconciliationRepository(engine) : null
      return buildBeginnerBriefFromRepos(
        {
          portfolio: repos.portfolio,
          obligations: repos.obligations,
          reconciliation,
          wealthPlanner: repos.wealthPlanner,
          engine,
          ohlcvService,
          getUpcomingEarnings
        },
        {
          scope: parsed?.scope,
          groupScopeKey: parsed?.groupScopeKey,
          asOfDate: parsed?.asOfDate,
          privacyRatioOnly,
          nowProvider
        }
      )
    }
  )

  register(
    IPC_CHANNELS.AGENT_RUNTIME_APPLY_SAFE_REPAIR,
    { allowLedgerGenerationChange: true },
    async (payload) => {
      const parsed = applySafeRepairSchema.parse(payload)
      if (!parsed.dryRun && uiControlBridge.isTakeoverPaused()) {
        throw new GuardIpcError(
          'AGENT_TAKEOVER_PAUSED',
          'Agent takeover is paused; resume takeover before applying ledger repairs'
        )
      }
      const privacyBlur = guard.isPrivacyBlurred()
      if (!parsed.dryRun && privacyBlur) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          'Auto-repair is paused while Privacy Mode is active; disable Privacy Blur before applying repairs'
        )
      }
      const repos = requireRepos()
      if (!parsed.dryRun) {
        uiControlBridge.beginTask({
          actorLabel: 'Copilot Repair',
          taskZh: `正在执行 ${parsed.operations.length} 项账本修复`,
          taskEn: `Applying ${parsed.operations.length} ledger repair(s)`
        })
      }
      try {
        const engine = getEngine()
        const reconciliation =
          engine && engine.isOpen() ? new ReconciliationRepository(engine) : null
        const result = await executeSafeRepairBatch(
          {
            portfolio: repos.portfolio,
            obligations: repos.obligations,
            reconciliation,
            wealthPlanner: repos.wealthPlanner,
            engine,
            ohlcvService
          },
          parsed,
          {
            undoJournal: agentUndoJournal,
            actorLabel: 'Copilot Repair',
            privacyBlur,
            runMutationPhase: (fn) => guard.runWrite(fn),
            rollbackUndoEntry: async (entryId) => {
              await runExclusiveDbLifecycle(async () => {
                await agentUndoJournal.undoAction(entryId)
              })
            },
            onMutated: (affectedEventIds, undoEntryId) => {
              markLedgerMutated()
              uiControlBridge.notifyLedgerMutated({
                reason: 'safe_repair_batch',
                source: 'copilot',
                ledgerGeneration: guard.getLedgerGeneration(),
                undoEntryId,
                affectedEventIds
              })
            }
          }
        )
        if (!parsed.dryRun) {
          uiControlBridge.completeTask(
            result.undoEntryId
              ? {
                  lastUndoEntryId: result.undoEntryId,
                  lastUndoSummaryZh: `已修复 ${result.appliedCount} 项账本异常`,
                  lastUndoSummaryEn: `Repaired ${result.appliedCount} ledger item(s)`
                }
              : undefined
          )
        }
        return result
      } catch (err) {
        if (!parsed.dryRun) {
          uiControlBridge.completeTask()
        }
        throw err
      }
    }
  )

  register(
    IPC_CHANNELS.DIAGNOSTICS_LIST_RUNTIME_EVENTS,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    (payload) => {
      const parsed = listRuntimeEventsSchema.parse(payload ?? {})
      return runtimeTelemetryHub.getFeed(parsed ?? {})
    }
  )

  register(
    IPC_CHANNELS.DIAGNOSTICS_REPORT_RENDERER_ERROR,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    (payload) => {
      const parsed = reportRendererErrorSchema.parse(payload)
      runtimeTelemetryHub.emit({
        kind: parsed.kind ?? 'renderer_ui_error',
        code: parsed.code,
        source: 'renderer',
        view: parsed.activeView ?? null
      })
      return { recorded: true }
    }
  )

  register(
    IPC_CHANNELS.AGENT_UI_REPORT_STATE,
    { allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    (payload) => {
      const parsed = reportAgentUiStateSchema.parse(payload ?? {})
      return uiControlBridge.reportUiState(parsed)
    }
  )
}
