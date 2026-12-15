// Modular IPC Registrar for v1.9.0 Wealth Management Closure & Persistent AI Copilot Threads
// (Activities Explorer, Wealth Goals, Contribution Limits, SIP/DCA Plans, Dividend Tax Rules,
//  After-Tax 12M Income Forecast, Portfolio X-Ray, Core Holdings Correlation, Fees Drag, Copilot Threads).

import { IPC_CHANNELS } from '../../shared/types/ipc'
import {
  appendCopilotMessageSchema,
  batchTagActivitiesSchema,
  createCopilotThreadSchema,
  deleteByIdSchema,
  deleteCopilotThreadSchema,
  editLedgerActivitySchema,
  executeSipPlanSchema,
  getAfterTaxIncomeForecastSchema,
  getCopilotMessagesSchema,
  getFeesDragSummarySchema,
  getPortfolioXraySchema,
  getReturnCalendarSchema,
  getWealthCorrelationMatrixSchema,
  linkTransferPairsSchema,
  listContributionLimitsSchema,
  listCopilotThreadsSchema,
  listLedgerActivitiesSchema,
  listSipPlansSchema,
  listWealthGoalsSchema,
  reverseLedgerActivitySchema,
  scanUnmatchedTransfersSchema,
  upsertContributionLimitSchema,
  upsertDividendTaxRuleSchema,
  upsertSipPlanSchema,
  upsertWealthGoalSchema
} from '../../shared/schemas/ipc'
import { getProfileAutoBackupDir, type FolioStoragePaths } from '../db/engine'
import type { ProfileManager } from '../db/profiles'
import type { DomainRepositories } from '../db/repositories'
import type { IpcRegisterFn } from './registerIpc'

export interface RegisterWealthPlannerIpcDeps {
  register: IpcRegisterFn
  requireRepos: () => DomainRepositories
  storagePaths?: FolioStoragePaths
  profileManager?: ProfileManager
  markLedgerMutated: () => void
  assertNotFutureActualDate: (isoDate: string, fieldLabel: string) => void
  dialogText: (key: string) => string
}

export function registerWealthPlannerIpcHandlers(deps: RegisterWealthPlannerIpcDeps): void {
  const {
    register,
    requireRepos,
    storagePaths,
    profileManager,
    markLedgerMutated,
    assertNotFutureActualDate,
    dialogText
  } = deps

  // -------------------------------------------------------------------------
  // 1. Activities Explorer
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.WEALTH_LIST_ACTIVITIES, {}, (payload) => {
    const parsed = listLedgerActivitiesSchema.parse(payload)
    return requireRepos().wealthPlanner.listLedgerActivities(parsed ?? {})
  })

  register(IPC_CHANNELS.WEALTH_BATCH_TAG_ACTIVITIES, { mutatesDb: true }, (payload) => {
    const parsed = batchTagActivitiesSchema.parse(payload)
    const result = requireRepos().wealthPlanner.batchTagActivities(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.WEALTH_REVERSE_ACTIVITY, { mutatesDb: true }, (payload) => {
    const parsed = reverseLedgerActivitySchema.parse(payload)
    const result = requireRepos().wealthPlanner.reverseLedgerActivity(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.WEALTH_EDIT_LEDGER_ACTIVITY, { mutatesDb: true }, (payload) => {
    const parsed = editLedgerActivitySchema.parse(payload)
    if (parsed.eventDate) {
      assertNotFutureActualDate(parsed.eventDate, dialogText('event'))
    }
    const result = requireRepos().wealthPlanner.editLedgerActivity(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.WEALTH_GET_RETURN_CALENDAR, {}, (payload) => {
    const parsed = getReturnCalendarSchema.parse(payload)
    return requireRepos().wealthPlanner.getReturnCalendar(parsed ?? {})
  })

  // -------------------------------------------------------------------------
  // 2. Wealth Goals & FIRE Projections
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.WEALTH_LIST_GOALS, {}, (payload) => {
    const parsed = listWealthGoalsSchema.parse(payload)
    return requireRepos().wealthPlanner.listGoals(parsed)
  })

  register(IPC_CHANNELS.WEALTH_UPSERT_GOAL, { mutatesDb: true }, (payload) => {
    const parsed = upsertWealthGoalSchema.parse(payload)
    return requireRepos().wealthPlanner.upsertGoal(parsed)
  })

  register(IPC_CHANNELS.WEALTH_DELETE_GOAL, { mutatesDb: true }, (payload) => {
    const parsed = deleteByIdSchema.parse(payload)
    return requireRepos().wealthPlanner.deleteGoal(parsed.id)
  })

  // -------------------------------------------------------------------------
  // 3. Annual Contribution / Tax Limits
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.WEALTH_LIST_CONTRIBUTION_LIMITS, {}, (payload) => {
    const parsed = listContributionLimitsSchema.parse(payload)
    return requireRepos().wealthPlanner.listContributionLimits(parsed)
  })

  register(IPC_CHANNELS.WEALTH_UPSERT_CONTRIBUTION_LIMIT, { mutatesDb: true }, (payload) => {
    const parsed = upsertContributionLimitSchema.parse(payload)
    return requireRepos().wealthPlanner.upsertContributionLimit(parsed)
  })

  register(IPC_CHANNELS.WEALTH_DELETE_CONTRIBUTION_LIMIT, { mutatesDb: true }, (payload) => {
    const parsed = deleteByIdSchema.parse(payload)
    return requireRepos().wealthPlanner.deleteContributionLimit(parsed.id)
  })

  // -------------------------------------------------------------------------
  // 4. Recurring SIP / DCA Plans
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.WEALTH_LIST_SIP_PLANS, {}, (payload) => {
    const parsed = listSipPlansSchema.parse(payload)
    return requireRepos().wealthPlanner.listSipPlans(parsed)
  })

  register(IPC_CHANNELS.WEALTH_UPSERT_SIP_PLAN, { mutatesDb: true }, (payload) => {
    const parsed = upsertSipPlanSchema.parse(payload)
    return requireRepos().wealthPlanner.upsertSipPlan(parsed)
  })

  register(IPC_CHANNELS.WEALTH_DELETE_SIP_PLAN, { mutatesDb: true }, (payload) => {
    const parsed = deleteByIdSchema.parse(payload)
    return requireRepos().wealthPlanner.deleteSipPlan(parsed.id)
  })

  register(IPC_CHANNELS.WEALTH_EXECUTE_SIP_PLAN_NOW, { mutatesDb: true }, (payload) => {
    const parsed = executeSipPlanSchema.parse(payload)
    if (parsed.executionDate) {
      assertNotFutureActualDate(parsed.executionDate, dialogText('event'))
    }
    const result = requireRepos().wealthPlanner.executeSipPlanNow(parsed)
    markLedgerMutated()
    return result
  })

  // -------------------------------------------------------------------------
  // 5. Dividend Tax Rules & After-Tax Income Forecast
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.WEALTH_LIST_DIVIDEND_TAX_RULES, {}, () =>
    requireRepos().wealthPlanner.listDividendTaxRules()
  )

  register(IPC_CHANNELS.WEALTH_UPSERT_DIVIDEND_TAX_RULE, { mutatesDb: true }, (payload) => {
    const parsed = upsertDividendTaxRuleSchema.parse(payload)
    return requireRepos().wealthPlanner.upsertDividendTaxRule(parsed)
  })

  register(IPC_CHANNELS.WEALTH_DELETE_DIVIDEND_TAX_RULE, { mutatesDb: true }, (payload) => {
    const parsed = deleteByIdSchema.parse(payload)
    return requireRepos().wealthPlanner.deleteDividendTaxRule(parsed.id)
  })

  register(IPC_CHANNELS.WEALTH_GET_AFTER_TAX_INCOME_FORECAST, {}, (payload) => {
    const parsed = getAfterTaxIncomeForecastSchema.parse(payload)
    return requireRepos().wealthPlanner.getAfterTaxIncomeForecast(parsed)
  })

  // -------------------------------------------------------------------------
  // 6. Portfolio X-Ray, Core Holdings Correlation Matrix & Fees Drag Summary
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.WEALTH_GET_PORTFOLIO_XRAY, {}, (payload) => {
    const parsed = getPortfolioXraySchema.parse(payload)
    return requireRepos().wealthPlanner.getPortfolioXray(parsed)
  })

  register(IPC_CHANNELS.WEALTH_GET_CORRELATION_MATRIX, {}, (payload) => {
    const parsed = getWealthCorrelationMatrixSchema.parse(payload)
    return requireRepos().wealthPlanner.getCorrelationMatrix(parsed)
  })

  register(IPC_CHANNELS.WEALTH_GET_FEES_DRAG_SUMMARY, {}, (payload) => {
    const parsed = getFeesDragSummarySchema.parse(payload)
    return requireRepos().wealthPlanner.getFeesDragSummary(parsed)
  })

  // -------------------------------------------------------------------------
  // 7. Persistent AI Copilot Threads & Messages
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.COPILOT_LIST_THREADS, {}, (payload) => {
    const parsed = listCopilotThreadsSchema.parse(payload)
    return requireRepos().wealthPlanner.listCopilotThreads(parsed)
  })

  register(IPC_CHANNELS.COPILOT_CREATE_THREAD, { mutatesDb: true }, (payload) => {
    const parsed = createCopilotThreadSchema.parse(payload)
    return requireRepos().wealthPlanner.createCopilotThread(parsed ?? {})
  })

  register(IPC_CHANNELS.COPILOT_GET_MESSAGES, {}, (payload) => {
    const parsed = getCopilotMessagesSchema.parse(payload)
    return requireRepos().wealthPlanner.getCopilotMessages(parsed.threadId)
  })

  register(IPC_CHANNELS.COPILOT_APPEND_MESSAGE, { mutatesDb: true }, (payload) => {
    const parsed = appendCopilotMessageSchema.parse(payload)
    return requireRepos().wealthPlanner.appendCopilotMessage(parsed)
  })

  register(IPC_CHANNELS.COPILOT_DELETE_THREAD, { mutatesDb: true }, (payload) => {
    const parsed = deleteCopilotThreadSchema.parse(payload)
    return requireRepos().wealthPlanner.deleteCopilotThread(parsed.threadId)
  })

  // -------------------------------------------------------------------------
  // 8. Cross-Account Transfer Matching & Atomic Linking (v1.9.5)
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.WEALTH_SCAN_UNMATCHED_TRANSFERS, {}, (payload) => {
    const parsed = scanUnmatchedTransfersSchema.parse(payload ?? {}) ?? {}
    return requireRepos().wealthPlanner.scanUnmatchedTransfers(parsed)
  })

  register(IPC_CHANNELS.WEALTH_LINK_TRANSFER_PAIRS, { mutatesDb: true }, (payload) => {
    const parsed = linkTransferPairsSchema.parse(payload)
    const activeProfile = profileManager?.getActiveProfile() ?? 'real'
    const backupDir = storagePaths
      ? getProfileAutoBackupDir(storagePaths, activeProfile)
      : undefined
    const result = requireRepos().wealthPlanner.linkTransferPairs(parsed, {
      preWriteBackupDir: backupDir,
      expectedProfile: activeProfile
    })
    markLedgerMutated()
    return result
  })
}
