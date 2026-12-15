import type { AppStoreActions, StoreSliceContext } from './sharedTypes'
import { isSecurityBlocked } from './sharedTypes'

export const WEALTH_PLANNER_SLICE_ACTION_KEYS = [
  'loadLedgerActivities',
  'batchTagActivities',
  'reverseLedgerActivity',
  'editLedgerActivity',
  'loadReturnCalendar',
  'loadWealthGoals',
  'upsertWealthGoal',
  'deleteWealthGoal',
  'loadContributionLimits',
  'upsertContributionLimit',
  'deleteContributionLimit',
  'loadSipPlans',
  'upsertSipPlan',
  'deleteSipPlan',
  'executeSipPlanNow',
  'loadDividendTaxRules',
  'upsertDividendTaxRule',
  'deleteDividendTaxRule',
  'loadAfterTaxIncomeForecast',
  'loadPortfolioXray',
  'loadWealthCorrelationMatrix',
  'loadFeesDragSummary',
  'loadCopilotThreads',
  'createCopilotThread',
  'selectCopilotThread',
  'loadCopilotMessages',
  'appendCopilotMessage',
  'deleteCopilotThread',
  'scanUnmatchedTransfers',
  'linkTransferPairs',
  'navigateToViewTab',
  'consumePendingViewTab'
] as const

export type WealthPlannerSliceActions = Pick<
  AppStoreActions,
  (typeof WEALTH_PLANNER_SLICE_ACTION_KEYS)[number]
>

export function createWealthPlannerSlice(ctx: StoreSliceContext): WealthPlannerSliceActions {
  const { set, get, seqs, runApi } = ctx

  return {
    // -----------------------------------------------------------------------
    // Activities Explorer
    // -----------------------------------------------------------------------

    loadLedgerActivities: async (input) =>
      runApi({
        method: 'listLedgerActivities',
        seqKey: 'ledgerActivities',
        busyFlag: 'loadingActivities',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.listLedgerActivities(input),
        onSuccess: (ledgerActivities) => set({ ledgerActivities })
      }),

    batchTagActivities: async (input) =>
      runApi({
        method: 'batchTagActivities',
        busyFlag: 'loadingActivities',
        invoke: (a) => a.batchTagActivities(input)
      }),

    reverseLedgerActivity: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'reverseLedgerActivity',
        busyFlag: 'loadingActivities',
        invoke: (a) => a.reverseLedgerActivity(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        get().bumpSnapshotRevision()
        void get().loadOverview()
      }
      return res
    },

    editLedgerActivity: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'editLedgerActivity',
        busyFlag: 'loadingActivities',
        invoke: (a) => a.editLedgerActivity(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        get().bumpSnapshotRevision()
        void get().loadOverview()
      }
      return res
    },

    // -----------------------------------------------------------------------
    // Monthly & Yearly Return Calendar (v1.9.4)
    // -----------------------------------------------------------------------

    loadReturnCalendar: async (input) => {
      const s = get()
      const resolved = {
        year: input?.year,
        month: input?.month,
        scope: input?.scope ?? s.viewScope,
        groupScopeKey: input?.groupScopeKey ?? s.groupScopeKey
      }
      return runApi({
        method: 'getReturnCalendar',
        seqKey: 'returnCalendar',
        busyFlag: 'loadingReturnCalendar',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.getReturnCalendar(resolved),
        onSuccess: (returnCalendar) => set({ returnCalendar })
      })
    },

    // -----------------------------------------------------------------------
    // Wealth Goals & FIRE Projections
    // -----------------------------------------------------------------------

    loadWealthGoals: async (input) =>
      runApi({
        method: 'listWealthGoals',
        seqKey: 'wealthGoals',
        busyFlag: 'loadingWealthPlanner',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.listWealthGoals(input),
        onSuccess: (wealthGoals) => set({ wealthGoals })
      }),

    upsertWealthGoal: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'upsertWealthGoal',
        busyFlag: 'loadingWealthPlanner',
        invoke: (a) => a.upsertWealthGoal(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadWealthGoals()
      }
      return res
    },

    deleteWealthGoal: async (id) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'deleteWealthGoal',
        busyFlag: 'loadingWealthPlanner',
        invoke: (a) => a.deleteWealthGoal({ id })
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadWealthGoals()
      }
      return res
    },

    // -----------------------------------------------------------------------
    // Annual Contribution / Tax Limits
    // -----------------------------------------------------------------------

    loadContributionLimits: async (input) =>
      runApi({
        method: 'listContributionLimits',
        busyFlag: 'loadingWealthPlanner',
        invoke: (a) => a.listContributionLimits(input),
        onSuccess: (contributionLimits) => set({ contributionLimits })
      }),

    upsertContributionLimit: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'upsertContributionLimit',
        busyFlag: 'loadingWealthPlanner',
        invoke: (a) => a.upsertContributionLimit(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadContributionLimits()
      }
      return res
    },

    deleteContributionLimit: async (id) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'deleteContributionLimit',
        busyFlag: 'loadingWealthPlanner',
        invoke: (a) => a.deleteContributionLimit({ id })
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadContributionLimits()
      }
      return res
    },

    // -----------------------------------------------------------------------
    // Recurring SIP / DCA Plans
    // -----------------------------------------------------------------------

    loadSipPlans: async (input) =>
      runApi({
        method: 'listSipPlans',
        busyFlag: 'loadingWealthPlanner',
        invoke: (a) => a.listSipPlans(input),
        onSuccess: (sipPlans) => set({ sipPlans })
      }),

    upsertSipPlan: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'upsertSipPlan',
        busyFlag: 'loadingWealthPlanner',
        invoke: (a) => a.upsertSipPlan(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadSipPlans()
      }
      return res
    },

    deleteSipPlan: async (id) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'deleteSipPlan',
        busyFlag: 'loadingWealthPlanner',
        invoke: (a) => a.deleteSipPlan({ id })
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadSipPlans()
      }
      return res
    },

    executeSipPlanNow: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'executeSipPlanNow',
        busyFlag: 'loadingWealthPlanner',
        invoke: (a) => a.executeSipPlanNow(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        get().bumpSnapshotRevision()
        await get().loadSipPlans()
        void get().loadOverview()
      }
      return res
    },

    // -----------------------------------------------------------------------
    // Dividend Tax Rules & After-Tax Income Forecast
    // -----------------------------------------------------------------------

    loadDividendTaxRules: async () =>
      runApi({
        method: 'listDividendTaxRules',
        busyFlag: 'loadingIncomeCalendar',
        invoke: (a) => a.listDividendTaxRules(),
        onSuccess: (dividendTaxRules) => set({ dividendTaxRules })
      }),

    upsertDividendTaxRule: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'upsertDividendTaxRule',
        busyFlag: 'loadingIncomeCalendar',
        invoke: (a) => a.upsertDividendTaxRule(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await Promise.all([get().loadDividendTaxRules(), get().loadAfterTaxIncomeForecast()])
      }
      return res
    },

    deleteDividendTaxRule: async (id) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'deleteDividendTaxRule',
        busyFlag: 'loadingIncomeCalendar',
        invoke: (a) => a.deleteDividendTaxRule({ id })
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await Promise.all([get().loadDividendTaxRules(), get().loadAfterTaxIncomeForecast()])
      }
      return res
    },

    loadAfterTaxIncomeForecast: async (input) =>
      runApi({
        method: 'getAfterTaxIncomeForecast',
        seqKey: 'afterTaxIncome',
        busyFlag: 'loadingIncomeCalendar',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.getAfterTaxIncomeForecast(input),
        onSuccess: (afterTaxIncomeForecast) => set({ afterTaxIncomeForecast })
      }),

    // -----------------------------------------------------------------------
    // Portfolio X-Ray, Core Holdings Correlation Matrix & Fees Drag
    // -----------------------------------------------------------------------

    loadPortfolioXray: async (input) => {
      const s = get()
      const resolved = {
        scope: input?.scope ?? s.viewScope,
        groupScopeKey: input?.groupScopeKey ?? s.groupScopeKey,
        asOfDate: input?.asOfDate
      }
      return runApi({
        method: 'getPortfolioXray',
        seqKey: 'portfolioXray',
        busyFlag: 'loadingPortfolioXray',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.getPortfolioXray(resolved),
        onSuccess: (portfolioXray) => set({ portfolioXray })
      })
    },

    loadWealthCorrelationMatrix: async (input) => {
      const s = get()
      const resolved = {
        scope: input?.scope ?? s.viewScope,
        groupScopeKey: input?.groupScopeKey ?? s.groupScopeKey,
        asOfDate: input?.asOfDate
      }
      return runApi({
        method: 'getWealthCorrelationMatrix',
        busyFlag: 'loadingPortfolioXray',
        invoke: (a) => a.getWealthCorrelationMatrix(resolved),
        onSuccess: (wealthCorrelationMatrix) => set({ wealthCorrelationMatrix })
      })
    },

    loadFeesDragSummary: async (input) => {
      const s = get()
      const resolved = {
        scope: input?.scope ?? s.viewScope,
        groupScopeKey: input?.groupScopeKey ?? s.groupScopeKey,
        fromDate: input?.fromDate,
        toDate: input?.toDate,
        asOfDate: input?.asOfDate
      }
      return runApi({
        method: 'getFeesDragSummary',
        busyFlag: 'loadingPortfolioXray',
        invoke: (a) => a.getFeesDragSummary(resolved),
        onSuccess: (feesDragSummary) => set({ feesDragSummary })
      })
    },

    // -----------------------------------------------------------------------
    // Persistent AI Copilot Threads & Messages
    // -----------------------------------------------------------------------

    loadCopilotThreads: async (input) =>
      runApi({
        method: 'listCopilotThreads',
        seqKey: 'copilotThreads',
        busyFlag: 'loadingCopilot',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.listCopilotThreads(input),
        onSuccess: (copilotThreads) => {
          const currentActive = get().activeCopilotThreadId
          const stillExists =
            currentActive && copilotThreads.some((t) => t.id === currentActive)
          set({
            copilotThreads,
            activeCopilotThreadId: stillExists ? currentActive : (copilotThreads[0]?.id ?? null)
          })
        }
      }),

    createCopilotThread: async (input) =>
      runApi({
        method: 'createCopilotThread',
        busyFlag: 'loadingCopilot',
        invoke: (a) => a.createCopilotThread(input),
        onSuccess: (thread) => {
          seqs.bump('copilotThreads')
          set((s) => ({
            copilotThreads: [thread, ...s.copilotThreads.filter((t) => t.id !== thread.id)],
            activeCopilotThreadId: thread.id,
            copilotMessages: []
          }))
        }
      }),

    selectCopilotThread: async (threadId) => {
      set({ activeCopilotThreadId: threadId })
      if (!threadId) {
        set({ copilotMessages: [] })
        return null
      }
      return get().loadCopilotMessages(threadId)
    },

    loadCopilotMessages: async (threadId) =>
      runApi({
        method: 'getCopilotMessages',
        seqKey: 'copilotMessages',
        busyFlag: 'loadingCopilot',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.getCopilotMessages({ threadId }),
        onSuccess: (copilotMessages) => set({ copilotMessages })
      }),

    appendCopilotMessage: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'appendCopilotMessage',
        busyFlag: 'loadingCopilot',
        invoke: (a) => a.appendCopilotMessage(input),
        onSuccess: (message) => {
          if (get().activeCopilotThreadId === input.threadId) {
            set((s) => ({
              copilotMessages: [...s.copilotMessages, message],
              copilotThreads: s.copilotThreads.map((t) =>
                t.id === input.threadId
                  ? { ...t, messageCount: t.messageCount + 1, updatedAt: message.createdAt }
                  : t
              )
            }))
          }
        }
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        // Keep thread ordering refreshed cleanly
        void get().loadCopilotThreads()
      }
      return res
    },

    deleteCopilotThread: async (threadId) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'deleteCopilotThread',
        busyFlag: 'loadingCopilot',
        invoke: (a) => a.deleteCopilotThread({ threadId }),
        onSuccess: () => {
          seqs.bump('copilotThreads')
          set((s) => {
            const remaining = s.copilotThreads.filter((t) => t.id !== threadId)
            const wasActive = s.activeCopilotThreadId === threadId
            return {
              copilotThreads: remaining,
              activeCopilotThreadId: wasActive
                ? (remaining[0]?.id ?? null)
                : s.activeCopilotThreadId,
              copilotMessages: wasActive ? [] : s.copilotMessages
            }
          })
        }
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        const nextActive = get().activeCopilotThreadId
        if (nextActive) {
          await get().loadCopilotMessages(nextActive)
        }
      }
      return res
    },

    // -----------------------------------------------------------------------
    // Cross-Account Transfer Review & Atomic Linking (v1.9.5)
    // -----------------------------------------------------------------------

    scanUnmatchedTransfers: async (input) =>
      runApi({
        method: 'scanUnmatchedTransfers',
        seqKey: 'unmatchedTransfers',
        busyFlag: 'scanningTransfers',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.scanUnmatchedTransfers(input),
        onSuccess: (unmatchedTransfers) => set({ unmatchedTransfers })
      }),

    linkTransferPairs: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'linkTransferPairs',
        busyFlag: 'linkingTransfers',
        invoke: (a) => a.linkTransferPairs(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        get().bumpSnapshotRevision()
        void get().loadOverview()
        void get().scanUnmatchedTransfers()
      }
      return res
    },

    // -----------------------------------------------------------------------
    // Cross-View Deep-Link Navigation Helper (e.g., X-Ray Check -> Target Tab)
    // -----------------------------------------------------------------------

    navigateToViewTab: (view, tab) => {
      set({
        activeView: view,
        pendingViewTab: tab ? { view, tab } : null
      })
    },

    consumePendingViewTab: () => {
      set({ pendingViewTab: null })
    }
  }
}
