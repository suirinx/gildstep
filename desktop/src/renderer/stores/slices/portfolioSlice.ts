import type { QuickCheckinCommitResult, QuoteRefreshResult } from '@shared/types/domain'
import type { IpcResult } from '@shared/types/ipc'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { isSecurityBlocked, type AppStoreActions, type StoreSliceContext } from './sharedTypes'

export const PORTFOLIO_SLICE_ACTION_KEYS = [
  'loadWorkbenchData',
  'loadOverview',
  'loadHoldingsData',
  'loadObligationsData',
  'loadJournalsData',
  'loadAlertsData',
  'refreshQuotesNow',
  'handleQuotesUpdated',
  'handleAlertTriggered',
  'loadImportRules',
  'createImportRule',
  'updateImportRule',
  'deleteImportRule',
  'getQuickCheckinDraft',
  'commitQuickCheckinBatch',
  'previewPasteImport',
  'revalidateCsvPreview',
  'commitCsvImport',
  'loadBenchmarks',
  'createBlendBenchmark',
  'deleteBenchmark',
  'importBenchmarkPoints',
  'refreshBenchmarks',
  'setSelectedBenchmarkId',
  'setShowBuyAndHold',
  'loadAnalyticsSuite',
  'openAssetReviewDrawer',
  'closeAssetReviewDrawer',
  'loadBenchmarkPulse',
  'setLiveIndexSnapshots',
  'loadIncomeCalendar',
  'createIncomeAnnouncement',
  'deleteIncomeAnnouncement',
  'recordTaxAdjustment',
  'loadTaxonomies',
  'createTaxonomyDimension',
  'createTaxonomyNode',
  'setAssetTaxonomyAssignments',
  'loadTaxonomyBreakdown',
  'setSelectedTaxonomyDimensionId',
  'loadFundDisclosures',
  'importFundDisclosure',
  'refreshFundDisclosure',
  'computeLookthrough',
  'setTransactionPrefill',
  'openTransactionWithPrefill',
  'loadShareCardPayload',
  'loadOcrSettings',
  'updateOcrSettings',
  'pickAndParseOcrImage',
  'loadStressAndCorrelation',
  'loadWaterfallAndHealth',
  'loadFourBuckets',
  'loadRiskExposure',
  'simulatePreTradeImpact',
  'clearPreTradeImpact',
  'loadTradingBehaviorReview',
  'loadAnnualAttribution',
  'applyStockSplit',
  'loadCustomCsvMappings',
  'saveCustomCsvMapping',
  'deleteCustomCsvMapping',
  'loadHoldingsAsOfDate',
  'clearTimeMachineHoldings'
] as const

export type PortfolioSliceActions = Pick<
  AppStoreActions,
  (typeof PORTFOLIO_SLICE_ACTION_KEYS)[number]
>

export function createPortfolioSlice(ctx: StoreSliceContext): PortfolioSliceActions {
  const {
    set,
    get,
    apiProvider,
    seqs,
    t,
    syncClientContext,
    beginBusyFlag,
    handleLockedIpcError,
    runEpochGuarded,
    runApi
  } = ctx

  let lastHandledQuoteKey: string | null = null
  let marketValuationInFlight: Promise<void> | null = null

  const refreshMarketValuationOnly = async (): Promise<void> => {
    const api = apiProvider()
    if (!api || isSecurityBlocked(get().security)) return
    if (marketValuationInFlight) {
      await marketValuationInFlight
      return
    }
    const { viewScope, groupScopeKey, displayCurrency } = get()
    const run = (async () => {
      await Promise.all([
        typeof api.getOverview === 'function'
          ? runEpochGuarded(
              (a) =>
                a.getOverview({
                  scope: viewScope,
                  groupScopeKey,
                  displayCurrency
                }),
              (overview) => set({ overview })
            )
          : Promise.resolve(null),
        typeof api.listPositions === 'function'
          ? runEpochGuarded(
              (a) => a.listPositions({ scope: viewScope, groupScopeKey }),
              (positions) => set({ positions })
            )
          : Promise.resolve(null),
        typeof api.listQuotes === 'function'
          ? runEpochGuarded((a) => a.listQuotes(), (quotes) => set({ quotes }))
          : Promise.resolve(null),
        typeof api.listFxRates === 'function'
          ? runEpochGuarded((a) => a.listFxRates(), (fxRates) => set({ fxRates }))
          : Promise.resolve(null)
      ])
      if (!isSecurityBlocked(get().security)) {
        set((s) => ({ marketRevision: s.marketRevision + 1 }))
      }
    })()
    marketValuationInFlight = run
    try {
      await run
    } finally {
      if (marketValuationInFlight === run) {
        marketValuationInFlight = null
      }
    }
  }

  return {
    loadWorkbenchData: async () => {
      if (isSecurityBlocked(get().security)) return
      const endBusy = beginBusyFlag('loadingWorkbench')
      try {
        await Promise.all([
          get().loadOverview(),
          get().loadHoldingsData(),
          get().loadObligationsData(),
          get().loadAlertsData()
        ])
        if (!isSecurityBlocked(get().security)) {
          set((s) => ({ ledgerRevision: s.ledgerRevision + 1 }))
        }
      } finally {
        endBusy()
      }
    },

    loadOverview: async () => {
      const { viewScope, groupScopeKey, displayCurrency } = get()
      await runApi({
        method: 'getOverview',
        busyFlag: 'loadingOverview',
        invoke: (a) =>
          a.getOverview({
            scope: viewScope,
            groupScopeKey,
            displayCurrency
          }),
        onSuccess: (overview) => set({ overview })
      })
    },

    loadHoldingsData: async () => {
      const api = apiProvider()
      if (!api || isSecurityBlocked(get().security)) return
      const { viewScope, groupScopeKey } = get()

      await Promise.all([
        typeof api.listGroups === 'function'
          ? runEpochGuarded((a) => a.listGroups(), (groups) => set({ groups }))
          : Promise.resolve(null),
        typeof api.listAccounts === 'function'
          ? runEpochGuarded((a) => a.listAccounts({ includeArchived: false }), (accounts) =>
              set({ accounts })
            )
          : Promise.resolve(null),
        typeof api.listAssets === 'function'
          ? runEpochGuarded((a) => a.listAssets({ includeArchived: false }), (assets) =>
              set({ assets })
            )
          : Promise.resolve(null),
        typeof api.listPositions === 'function'
          ? runEpochGuarded(
              (a) => a.listPositions({ scope: viewScope, groupScopeKey }),
              (positions) => set({ positions })
            )
          : Promise.resolve(null),
        typeof api.listPendingFundSubscriptions === 'function'
          ? runEpochGuarded(
              (a) => a.listPendingFundSubscriptions(),
              (pendingFundSubscriptions) => set({ pendingFundSubscriptions })
            )
          : Promise.resolve(null),
        typeof api.listCashBalances === 'function'
          ? runEpochGuarded((a) => a.listCashBalances(), (cashBalances) => set({ cashBalances }))
          : Promise.resolve(null),
        typeof api.listQuotes === 'function'
          ? runEpochGuarded((a) => a.listQuotes(), (quotes) => set({ quotes }))
          : Promise.resolve(null),
        typeof api.listFxRates === 'function'
          ? runEpochGuarded((a) => a.listFxRates(), (fxRates) => set({ fxRates }))
          : Promise.resolve(null)
      ])
    },

    loadObligationsData: async () => {
      const api = apiProvider()
      if (!api || isSecurityBlocked(get().security)) return

      set({ statementsRemainingStatus: 'loading' })
      const remainingTask =
        typeof api.listStatementsWithRemaining === 'function'
          ? runEpochGuarded(
              (a) => a.listStatementsWithRemaining(),
              (statementsWithRemaining) =>
                set({ statementsWithRemaining, statementsRemainingStatus: 'ready' })
            ).then((res) => {
              if (res && !res.ok && res.error !== 'LOCKED' && !isSecurityBlocked(get().security)) {
                set({ statementsRemainingStatus: 'error' })
              }
            })
          : Promise.resolve().then(() => {
              if (!isSecurityBlocked(get().security)) {
                set({ statementsRemainingStatus: 'error' })
              }
            })

      await Promise.all([
        typeof api.listCards === 'function'
          ? runEpochGuarded((a) => a.listCards(), (cards) => set({ cards }))
          : Promise.resolve(null),
        typeof api.listStatements === 'function'
          ? runEpochGuarded((a) => a.listStatements(), (statements) => set({ statements }))
          : Promise.resolve(null),
        remainingTask,
        typeof api.listRecurringObligations === 'function'
          ? runEpochGuarded((a) => a.listRecurringObligations(), (recurringObligations) =>
              set({ recurringObligations })
            )
          : Promise.resolve(null),
        typeof api.listObligationInstances === 'function'
          ? runEpochGuarded((a) => a.listObligationInstances(), (obligationInstances) =>
              set({ obligationInstances })
            )
          : Promise.resolve(null),
        typeof api.getCashMetrics === 'function'
          ? runEpochGuarded((a) => a.getCashMetrics(), (cashMetrics) => set({ cashMetrics }))
          : Promise.resolve(null)
      ])
    },

    loadJournalsData: async () => {
      await runApi({
        method: 'listJournals',
        invoke: (a) => a.listJournals(),
        onSuccess: (journals) => set({ journals })
      })
    },

    loadAlertsData: async () => {
      const api = apiProvider()
      if (!api || isSecurityBlocked(get().security)) return

      await Promise.all([
        typeof api.listAlertRules === 'function'
          ? runEpochGuarded((a) => a.listAlertRules(), (alertRules) => set({ alertRules }))
          : Promise.resolve(null),
        typeof api.listAlertEvents === 'function'
          ? runEpochGuarded((a) => a.listAlertEvents({ limit: 100 }), (alertEvents) =>
              set({ alertEvents })
            )
          : Promise.resolve(null)
      ])
    },

    refreshQuotesNow: async () => {
      const api = apiProvider()
      if (
        !api ||
        typeof api.refreshQuotesNow !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return
      }
      if (get().refreshingQuotes) return

      const startPurge = ctx.getLocalPurgeSeq()
      const endBusy = beginBusyFlag('refreshingQuotes')
      let res: IpcResult<QuoteRefreshResult> | null = null
      try {
        res = await runEpochGuarded(
          (a) => a.refreshQuotesNow(),
          (result) => set({ lastQuoteRefresh: result })
        )
      } finally {
        endBusy()
      }

      if (ctx.getLocalPurgeSeq() !== startPurge || isSecurityBlocked(get().security)) return
      if (res && res.ok) {
        const quoteKey = `${res.data.refreshedAt ?? ''}:${res.data.updatedCount}:${res.data.fxUpdatedCount}`
        const alreadyHandledByBroadcast = lastHandledQuoteKey === quoteKey
        lastHandledQuoteKey = quoteKey
        if (res.data.updatedCount > 0 || res.data.fxUpdatedCount > 0) {
          set((s) => ({ snapshotRevision: s.snapshotRevision + 1 }))
        }
        // P0-13: Coalesced market-only refresh — never triggers duplicate 17-endpoint workbench reload!
        if (!alreadyHandledByBroadcast) {
          await refreshMarketValuationOnly()
        }
        if (ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
          get().pushToast({
            tone: res.data.offlineMode ? 'warn' : 'ok',
            title: res.data.offlineMode
              ? t('shell:notice.cached')
              : t('shell:notice.refreshed', {
                  quotes: res.data.updatedCount,
                  rates: res.data.fxUpdatedCount
                })
          })
        }
      } else if (
        res &&
        !res.ok &&
        res.error !== 'LOCKED' &&
        ctx.getLocalPurgeSeq() === startPurge &&
        !isSecurityBlocked(get().security)
      ) {
        get().pushToast({
          tone: 'warn',
          title: t('shell:notice.refreshFailed'),
          description: ipcErrorText(res.error, get().localeState.resolvedLocale)
        })
      }
    },

    handleQuotesUpdated: (result) => {
      const state = get()
      if (isSecurityBlocked(state.security)) return
      // Reject stale-generation quote broadcasts so old profile batches never pollute new profile
      if (
        typeof result.ledgerGeneration === 'number' &&
        result.ledgerGeneration !== state.ledgerGeneration
      ) {
        return
      }
      const quoteKey = `${result.refreshedAt ?? ''}:${result.updatedCount}:${result.fxUpdatedCount}`
      if (lastHandledQuoteKey === quoteKey) {
        return
      }
      lastHandledQuoteKey = quoteKey
      set((s) => ({
        lastQuoteRefresh: result,
        snapshotRevision:
          result.updatedCount > 0 || result.fxUpdatedCount > 0
            ? s.snapshotRevision + 1
            : s.snapshotRevision
      }))
      // P0-13: Lightweight market-only valuation refresh preserves scroll, focus, and static tables
      void refreshMarketValuationOnly()
    },

    handleAlertTriggered: (event) => {
      if (isSecurityBlocked(get().security)) return
      set((s) => ({ alertEvents: [event, ...s.alertEvents.slice(0, 99)] }))
    },

    loadImportRules: async (enabledOnly) =>
      runApi({
        method: 'listImportRules',
        invoke: (a) => a.listImportRules(enabledOnly !== undefined ? { enabledOnly } : undefined),
        onSuccess: (importRules) => set({ importRules })
      }),

    createImportRule: async (input) =>
      runApi({
        method: 'createImportRule',
        invoke: (a) => a.createImportRule(input),
        onSuccess: (created) =>
          set((state) => ({
            importRules: [...state.importRules, created].sort(
              (a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt)
            )
          }))
      }),

    updateImportRule: async (input) =>
      runApi({
        method: 'updateImportRule',
        invoke: (a) => a.updateImportRule(input),
        onSuccess: (updated) =>
          set((state) => ({
            importRules: state.importRules
              .map((r) => (r.id === updated.id ? updated : r))
              .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt))
          }))
      }),

    deleteImportRule: async (id) =>
      runApi({
        method: 'deleteImportRule',
        invoke: (a) => a.deleteImportRule({ id }),
        onSuccess: (data) => {
          if (data.deleted) {
            set((state) => ({
              importRules: state.importRules.filter((r) => r.id !== id)
            }))
          }
        }
      }),

    getQuickCheckinDraft: async (asOfDate) =>
      runApi({
        method: 'getQuickCheckinDraft',
        invoke: (a) => a.getQuickCheckinDraft(asOfDate ? { asOfDate } : undefined)
      }),

    commitQuickCheckinBatch: async (input) => {
      const api = apiProvider()
      if (
        !api ||
        typeof api.commitQuickCheckinBatch !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return null
      }
      const startState = get()
      const startEpoch = startState.security.sessionEpoch
      const startLockPurge = ctx.getLockPurgeSeq()
      const startProfile = startState.activeProfile
      const startGen = startState.ledgerGeneration
      syncClientContext(startProfile, startGen)

      let res: IpcResult<QuickCheckinCommitResult>
      try {
        res = await api.commitQuickCheckinBatch(input)
      } catch {
        return null
      }

      if (!res.ok) {
        if (res.error === 'LOCKED') {
          handleLockedIpcError(startEpoch)
        }
        return res
      }

      const latest = get()
      if (
        isSecurityBlocked(latest.security) ||
        latest.security.sessionEpoch !== startEpoch ||
        ctx.getLockPurgeSeq() !== startLockPurge ||
        latest.activeProfile !== startProfile
      ) {
        return { ok: false, error: 'LOCKED', message: t('shell:notice.checkinStale') }
      }
      if (typeof res.epoch === 'number' && res.epoch !== startEpoch) {
        return null
      }

      const incomingGen = res.data.ledgerGeneration
      const nextGen =
        typeof incomingGen === 'number' && incomingGen > latest.ledgerGeneration
          ? incomingGen
          : latest.ledgerGeneration

      set((s) => ({
        ledgerGeneration: nextGen,
        snapshotRevision: res.data.snapshotTaken ? s.snapshotRevision + 1 : s.snapshotRevision,
        ...(s.activeModal === 'quick_checkin' ? { activeModal: null, modalPayload: null } : {})
      }))
      syncClientContext(startProfile, nextGen)

      await Promise.all([
        get().loadWorkbenchData(),
        get().settings === null && typeof api.getSettings === 'function'
          ? runEpochGuarded((a) => a.getSettings(), (settings) => set({ settings }))
          : Promise.resolve(null)
      ])

      if (!isSecurityBlocked(get().security) && ctx.getLockPurgeSeq() === startLockPurge) {
        const d = res.data
        const totalUpdated = d.cashUpdatedCount + d.calibrationUpdatedCount + d.cardUpdatedCount
        get().pushToast({
          tone: 'ok',
          title: d.idempotentReplay
            ? t('shell:notice.repeated')
            : t(d.snapshotTaken ? 'shell:notice.snapshot' : 'shell:notice.checkin', {
                total: totalUpdated
              })
        })
      }
      return res
    },

    previewPasteImport: async (input) =>
      runApi({
        method: 'previewPasteCsv',
        invoke: (a) => a.previewPasteCsv(input)
      }),

    revalidateCsvPreview: async (input) =>
      runApi({
        method: 'revalidateCsvPreview',
        invoke: (a) => a.revalidateCsvPreview(input)
      }),

    commitCsvImport: async (input) => {
      const api = apiProvider()
      if (!api || typeof api.commitCsvImport !== 'function') {
        return { ok: false, error: 'INTERNAL_ERROR', message: t('shell:notice.offline') }
      }
      if (isSecurityBlocked(get().security)) {
        return { ok: false, error: 'LOCKED', message: t('shell:notice.locked') }
      }
      const startState = get()
      const startEpoch = startState.security.sessionEpoch
      const startLockPurge = ctx.getLockPurgeSeq()
      const startProfile = startState.activeProfile
      const startGen = startState.ledgerGeneration
      syncClientContext(startProfile, startGen)

      let res: IpcResult<{ importedCount: number; skippedCount: number }>
      try {
        res = await api.commitCsvImport(input)
      } catch {
        return { ok: false, error: 'INTERNAL_ERROR', message: t('shell:notice.importFailed') }
      }

      if (!res.ok) {
        if (res.error === 'LOCKED') {
          handleLockedIpcError(startEpoch)
        }
        return res
      }

      const latest = get()
      if (
        isSecurityBlocked(latest.security) ||
        latest.security.sessionEpoch !== startEpoch ||
        ctx.getLockPurgeSeq() !== startLockPurge ||
        latest.activeProfile !== startProfile
      ) {
        return { ok: false, error: 'LOCKED', message: t('shell:notice.importStale') }
      }
      if (typeof res.epoch === 'number' && res.epoch !== startEpoch) {
        return { ok: false, error: 'LOCKED', message: t('shell:notice.session') }
      }

      const incomingGen = (res.data as { ledgerGeneration?: number }).ledgerGeneration
      const nextGen =
        typeof incomingGen === 'number' && incomingGen > latest.ledgerGeneration
          ? incomingGen
          : latest.ledgerGeneration

      set((s) => ({
        ledgerGeneration: nextGen,
        ...(s.activeModal === 'csv_import' ? { activeModal: null, modalPayload: null } : {})
      }))
      syncClientContext(startProfile, nextGen)

      await Promise.all([
        get().loadWorkbenchData(),
        get().settings === null && typeof api.getSettings === 'function'
          ? runEpochGuarded((a) => a.getSettings(), (settings) => set({ settings }))
          : Promise.resolve(null)
      ])

      if (!isSecurityBlocked(get().security) && ctx.getLockPurgeSeq() === startLockPurge) {
        get().pushToast({
          tone: 'ok',
          title: t('shell:notice.imported', {
            added: res.data.importedCount,
            skipped: res.data.skippedCount
          })
        })
      }
      return res
    },

    loadBenchmarks: async () =>
      runApi({
        method: 'listBenchmarks',
        invoke: (a) => a.listBenchmarks(),
        onSuccess: (benchmarks) => set({ benchmarks })
      }),

    createBlendBenchmark: async (input) =>
      runApi({
        method: 'createBlendBenchmark',
        invoke: (a) => a.createBlendBenchmark(input),
        onSuccess: (created) =>
          set((state) => ({
            benchmarks: [...state.benchmarks.filter((b) => b.id !== created.id), created]
          }))
      }),

    deleteBenchmark: async (id) =>
      runApi({
        method: 'deleteBenchmark',
        invoke: (a) => a.deleteBenchmark({ id }),
        onSuccess: (data) => {
          if (data.deleted) {
            set((state) => ({
              benchmarks: state.benchmarks.filter((b) => b.id !== id),
              selectedBenchmarkId:
                state.selectedBenchmarkId === id ? null : state.selectedBenchmarkId,
              benchmarkComparison:
                state.selectedBenchmarkId === id ? null : state.benchmarkComparison
            }))
          }
        }
      }),

    importBenchmarkPoints: async (input) =>
      runApi({
        method: 'importBenchmarkPoints',
        invoke: (a) => a.importBenchmarkPoints(input)
      }),

    refreshBenchmarks: async (input) => {
      if (get().refreshingBenchmarks) return null
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'refreshBenchmarks',
        busyFlag: 'refreshingBenchmarks',
        invoke: (a) => a.refreshBenchmarks(input)
      })
      if (res && res.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().loadAnalyticsSuite()
      }
      return res
    },

    setSelectedBenchmarkId: (benchmarkId, options) => {
      if (isSecurityBlocked(get().security)) return
      set({
        selectedBenchmarkId: benchmarkId,
        ...(benchmarkId === null ? { benchmarkComparison: null } : {})
      })
      if (!benchmarkId) return
      const api = apiProvider()
      if (!api || typeof api.getBenchmarkComparison !== 'function') return
      const { viewScope, groupScopeKey } = get()
      void runEpochGuarded(
        (a) =>
          a.getBenchmarkComparison({
            benchmarkId,
            scope: viewScope,
            groupScopeKey,
            fromDate: options?.fromDate,
            toDate: options?.toDate
          }),
        (benchmarkComparison) => {
          if (get().selectedBenchmarkId === benchmarkId) {
            set({ benchmarkComparison })
          }
        }
      )
    },

    setShowBuyAndHold: (show, options) => {
      if (isSecurityBlocked(get().security)) return
      set({
        showBuyAndHold: show,
        ...(!show ? { buyAndHoldComparison: null } : {})
      })
      if (!show) return
      const api = apiProvider()
      if (!api || typeof api.getBuyAndHoldComparison !== 'function') return
      const { viewScope, groupScopeKey } = get()
      void runEpochGuarded(
        (a) =>
          a.getBuyAndHoldComparison({
            scope: viewScope,
            groupScopeKey,
            fromDate: options?.fromDate,
            toDate: options?.toDate
          }),
        (buyAndHoldComparison) => {
          if (get().showBuyAndHold) {
            set({ buyAndHoldComparison })
          }
        }
      )
    },

    loadAnalyticsSuite: async (options) => {
      const api = apiProvider()
      if (!api || isSecurityBlocked(get().security)) return
      const { viewScope, groupScopeKey, selectedBenchmarkId, showBuyAndHold } = get()

      const endBusy = beginBusyFlag('loadingAnalytics')
      try {
        await Promise.all([
          typeof api.getHeatmapAndRisk === 'function'
            ? runEpochGuarded(
                (a) => a.getHeatmapAndRisk({ scope: viewScope, groupScopeKey }),
                (heatmapAndRisk) => set({ heatmapAndRisk })
              )
            : Promise.resolve(null),
          typeof api.getHoldingContributions === 'function'
            ? runEpochGuarded(
                (a) =>
                  a.getHoldingContributions({
                    scope: viewScope,
                    groupScopeKey,
                    fromDate: options?.fromDate,
                    toDate: options?.toDate
                  }),
                (holdingContributions) => set({ holdingContributions })
              )
            : Promise.resolve(null),
          typeof api.getSankeyAndXray === 'function'
            ? runEpochGuarded(
                (a) => a.getSankeyAndXray({ scope: viewScope, groupScopeKey }),
                (sankeyAndXray) => set({ sankeyAndXray })
              )
            : Promise.resolve(null),
          selectedBenchmarkId && typeof api.getBenchmarkComparison === 'function'
            ? runEpochGuarded(
                (a) =>
                  a.getBenchmarkComparison({
                    benchmarkId: selectedBenchmarkId,
                    scope: viewScope,
                    groupScopeKey,
                    fromDate: options?.fromDate,
                    toDate: options?.toDate
                  }),
                (benchmarkComparison) => {
                  if (get().selectedBenchmarkId === selectedBenchmarkId) {
                    set({ benchmarkComparison })
                  }
                }
              )
            : Promise.resolve(null),
          showBuyAndHold && typeof api.getBuyAndHoldComparison === 'function'
            ? runEpochGuarded(
                (a) =>
                  a.getBuyAndHoldComparison({
                    scope: viewScope,
                    groupScopeKey,
                    fromDate: options?.fromDate,
                    toDate: options?.toDate
                  }),
                (buyAndHoldComparison) => {
                  if (get().showBuyAndHold) {
                    set({ buyAndHoldComparison })
                  }
                }
              )
            : Promise.resolve(null)
        ])
      } finally {
        endBusy()
      }
    },

    openAssetReviewDrawer: async (assetId, options) => {
      const api = apiProvider()
      if (isSecurityBlocked(get().security)) return null
      const adjusted = options?.splitAdjusted ?? true
      const startPurge = ctx.getLocalPurgeSeq()
      const dossierSeq = seqs.next('dossier')
      set((state) => ({
        assetReviewAssetId: assetId,
        assetReviewData: state.assetReviewAssetId === assetId ? state.assetReviewData : null,
        instrumentDossierRequest: { assetId, adjusted },
        instrumentDossierData:
          state.instrumentDossierRequest?.assetId === assetId ? state.instrumentDossierData : null,
        loadingAssetReview: true,
        loadingInstrumentDossier: typeof api?.getInstrumentDossier === 'function'
      }))
      if (!api || typeof api.getAssetReview !== 'function') {
        set({ loadingAssetReview: false, loadingInstrumentDossier: false })
        return null
      }
      try {
        const [res] = await Promise.all([
          runEpochGuarded(
            (a) =>
              a.getAssetReview({
                assetId,
                splitAdjusted: adjusted
              }),
            (assetReviewData) => {
              if (dossierSeq === seqs.current('dossier') && get().assetReviewAssetId === assetId) {
                set({ assetReviewData })
              }
            }
          ),
          typeof api.getInstrumentDossier === 'function'
            ? runEpochGuarded(
                (a) => a.getInstrumentDossier({ assetId, adjusted }),
                (instrumentDossierData) => {
                  if (
                    dossierSeq === seqs.current('dossier') &&
                    get().assetReviewAssetId === assetId
                  ) {
                    set({ instrumentDossierData })
                  }
                }
              )
            : Promise.resolve(null)
        ])
        return res
      } finally {
        if (
          (dossierSeq === seqs.current('dossier') &&
            ctx.getLocalPurgeSeq() === startPurge &&
            get().assetReviewAssetId === assetId) ||
          (isSecurityBlocked(get().security) &&
            (get().loadingAssetReview || get().loadingInstrumentDossier))
        ) {
          set({ loadingAssetReview: false, loadingInstrumentDossier: false })
        }
      }
    },

    closeAssetReviewDrawer: () => {
      seqs.bump('dossier')
      set({
        assetReviewAssetId: null,
        assetReviewData: null,
        loadingAssetReview: false,
        instrumentDossierRequest: null,
        instrumentDossierData: null,
        loadingInstrumentDossier: false
      })
    },

    loadBenchmarkPulse: async () =>
      runApi({
        method: 'getBenchmarkPulse',
        busyFlag: 'loadingBenchmarkPulse',
        invoke: (a) => a.getBenchmarkPulse(),
        onSuccess: (benchmarkPulse) => set({ benchmarkPulse })
      }),

    setLiveIndexSnapshots: (snapshots) =>
      set((state) => ({
        liveIndexSnapshots: { ...state.liveIndexSnapshots, ...snapshots }
      })),

    loadIncomeCalendar: async (input) => {
      const { viewScope, groupScopeKey } = get()
      return runApi({
        method: 'getIncomeCalendar',
        seqKey: 'income',
        returnNullOnStaleSeq: true,
        busyFlag: 'loadingIncomeCalendar',
        invoke: (a) =>
          a.getIncomeCalendar({
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey,
            asOfDate: input?.asOfDate,
            defaultTaxPreset: input?.defaultTaxPreset,
            customTaxRateBps: input?.customTaxRateBps,
            forecastTaxBpsByAssetId: input?.forecastTaxBpsByAssetId
          }),
        onSuccess: (incomeCalendar) => set({ incomeCalendar })
      })
    },

    createIncomeAnnouncement: async (input) => {
      const res = await runApi({
        method: 'createIncomeAnnouncement',
        invoke: (a) => a.createIncomeAnnouncement(input)
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().loadIncomeCalendar()
      }
      return res
    },

    deleteIncomeAnnouncement: async (id) => {
      const res = await runApi({
        method: 'deleteIncomeAnnouncement',
        invoke: (a) => a.deleteIncomeAnnouncement({ id })
      })
      if (res && res.ok && res.data.deleted && !isSecurityBlocked(get().security)) {
        await get().loadIncomeCalendar()
      }
      return res
    },

    recordTaxAdjustment: async (input) => {
      const res = await runApi({
        method: 'recordTaxAdjustment',
        invoke: (a) => a.recordTaxAdjustment(input)
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await Promise.all([get().loadIncomeCalendar(), get().loadWorkbenchData()])
      }
      return res
    },

    loadTaxonomies: async () =>
      runApi({
        method: 'listTaxonomies',
        busyFlag: 'loadingTaxonomy',
        invoke: (a) => a.listTaxonomies(),
        onSuccess: (taxonomyOverview) => {
          set((state) => {
            const hasSelected =
              state.selectedTaxonomyDimensionId !== null &&
              taxonomyOverview.dimensions.some((d) => d.id === state.selectedTaxonomyDimensionId)
            const nextDimId = hasSelected
              ? state.selectedTaxonomyDimensionId
              : (taxonomyOverview.dimensions[0]?.id ?? null)
            return {
              taxonomyOverview,
              selectedTaxonomyDimensionId: nextDimId
            }
          })
        }
      }),

    createTaxonomyDimension: async (input) => {
      const res = await runApi({
        method: 'createTaxonomyDimension',
        invoke: (a) => a.createTaxonomyDimension(input),
        onSuccess: (created) => {
          set((state) => ({
            selectedTaxonomyDimensionId: created.id,
            taxonomyOverview: state.taxonomyOverview
              ? {
                  ...state.taxonomyOverview,
                  dimensions: [...state.taxonomyOverview.dimensions, created]
                }
              : { dimensions: [created], nodes: [], assignments: [] }
          }))
        }
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().loadTaxonomyBreakdown({ dimensionId: res.data.id })
      }
      return res
    },

    createTaxonomyNode: async (input) => {
      const res = await runApi({
        method: 'createTaxonomyNode',
        invoke: (a) => a.createTaxonomyNode(input),
        onSuccess: (created) => {
          set((state) => ({
            taxonomyOverview: state.taxonomyOverview
              ? {
                  ...state.taxonomyOverview,
                  nodes: [...state.taxonomyOverview.nodes, created]
                }
              : null
          }))
        }
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().loadTaxonomyBreakdown({ dimensionId: input.dimensionId })
      }
      return res
    },

    setAssetTaxonomyAssignments: async (input) => {
      const res = await runApi({
        method: 'setAssetTaxonomyAssignments',
        invoke: (a) => a.setAssetTaxonomyAssignments(input),
        onSuccess: (updatedAssignments) => {
          set((state) => {
            if (!state.taxonomyOverview) return {}
            const kept = state.taxonomyOverview.assignments.filter(
              (a) => !(a.assetId === input.assetId && a.dimensionId === input.dimensionId)
            )
            return {
              taxonomyOverview: {
                ...state.taxonomyOverview,
                assignments: [...kept, ...updatedAssignments]
              }
            }
          })
        }
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().loadTaxonomyBreakdown({ dimensionId: input.dimensionId })
      }
      return res
    },

    loadTaxonomyBreakdown: async (input) => {
      const state = get()
      const targetDimId =
        input?.dimensionId ??
        state.selectedTaxonomyDimensionId ??
        state.taxonomyOverview?.dimensions[0]?.id ??
        null
      if (!targetDimId) return null

      return runApi({
        method: 'getTaxonomyBreakdown',
        busyFlag: 'loadingTaxonomy',
        invoke: (a) =>
          a.getTaxonomyBreakdown({
            dimensionId: targetDimId,
            scope: input?.scope ?? state.viewScope,
            groupScopeKey: input?.groupScopeKey ?? state.groupScopeKey,
            asOfDate: input?.asOfDate
          }),
        onSuccess: (taxonomyBreakdown) => {
          set({
            selectedTaxonomyDimensionId: targetDimId,
            taxonomyBreakdown
          })
        }
      })
    },

    setSelectedTaxonomyDimensionId: (dimensionId) => {
      if (isSecurityBlocked(get().security)) return
      set({
        selectedTaxonomyDimensionId: dimensionId,
        ...(dimensionId === null ? { taxonomyBreakdown: null } : {})
      })
      if (dimensionId) {
        void get().loadTaxonomyBreakdown({ dimensionId })
      }
    },

    loadFundDisclosures: async (input) =>
      runApi({
        method: 'listFundDisclosures',
        invoke: (a) => a.listFundDisclosures(input),
        onSuccess: (fundDisclosures) => set({ fundDisclosures })
      }),

    importFundDisclosure: async (input) => {
      const res = await runApi({
        method: 'importFundDisclosure',
        invoke: (a) => a.importFundDisclosure(input),
        onSuccess: (created) =>
          set((state) => ({
            fundDisclosures: [
              created,
              ...state.fundDisclosures.filter((d) => d.id !== created.id)
            ]
          }))
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().computeLookthrough()
      }
      return res
    },

    refreshFundDisclosure: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'refreshFundDisclosure',
        busyFlag: 'refreshingFundDisclosure',
        invoke: (a) => a.refreshFundDisclosure(input)
      })
      if (res && res.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await Promise.all([get().loadFundDisclosures(), get().computeLookthrough()])
      }
      return res
    },

    computeLookthrough: async (input) => {
      const { viewScope, groupScopeKey } = get()
      return runApi({
        method: 'computeLookthrough',
        busyFlag: 'loadingLookthrough',
        invoke: (a) =>
          a.computeLookthrough({
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey,
            asOfDate: input?.asOfDate
          }),
        onSuccess: (lookthroughResult) => set({ lookthroughResult })
      })
    },

    setTransactionPrefill: (prefill) => {
      if (isSecurityBlocked(get().security)) return
      set({ transactionPrefill: prefill })
    },

    openTransactionWithPrefill: (prefill) => {
      if (isSecurityBlocked(get().security)) return
      set({
        transactionPrefill: prefill,
        activeModal: 'quick_transaction',
        modalPayload: prefill.assetId ? { assetId: prefill.assetId } : null
      })
    },

    loadShareCardPayload: async (input) => {
      const { viewScope, groupScopeKey } = get()
      return runApi({
        method: 'getShareCardPayload',
        seqKey: 'shareCard',
        returnNullOnStaleSeq: true,
        busyFlag: 'loadingShareCard',
        invoke: (a) =>
          a.getShareCardPayload({
            ...input,
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey
          }),
        onSuccess: (shareCardPayload) => set({ shareCardPayload })
      })
    },

    loadOcrSettings: async () =>
      runApi({
        method: 'getOcrSettings',
        invoke: (a) => a.getOcrSettings(),
        onSuccess: (ocrSettings) => set({ ocrSettings })
      }),

    updateOcrSettings: async (input) =>
      runApi({
        method: 'updateOcrSettings',
        invoke: (a) => a.updateOcrSettings(input),
        onSuccess: (ocrSettings) => set({ ocrSettings })
      }),

    pickAndParseOcrImage: async (input) =>
      runApi({
        method: 'pickAndParseOcrImage',
        invoke: (a) => a.pickAndParseOcrImage(input)
      }),

    loadStressAndCorrelation: async (input) => {
      const { viewScope, groupScopeKey } = get()
      return runApi({
        method: 'getStressAndCorrelation',
        busyFlag: 'loadingStressAndCorrelation',
        invoke: (a) =>
          a.getStressAndCorrelation({
            ...input,
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey
          }),
        onSuccess: (stressAndCorrelation) => set({ stressAndCorrelation })
      })
    },

    loadWaterfallAndHealth: async (input) => {
      const { viewScope, groupScopeKey, localeState } = get()
      return runApi({
        method: 'getWaterfallAndHealth',
        busyFlag: 'loadingWaterfallAndBuckets',
        invoke: (a) =>
          a.getWaterfallAndHealth({
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey,
            fromDate: input?.fromDate,
            toDate: input?.toDate,
            asOfDate: input?.asOfDate
          }),
        onSuccess: (waterfallAndHealth) => {
          if (get().localeState.resolvedLocale === localeState.resolvedLocale) {
            set({ waterfallAndHealth })
          }
        }
      })
    },

    loadFourBuckets: async (input) => {
      const { viewScope, groupScopeKey, localeState } = get()
      return runApi({
        method: 'getFourBuckets',
        invoke: (a) =>
          a.getFourBuckets({
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey,
            asOfDate: input?.asOfDate,
            windowDays: input?.windowDays
          }),
        onSuccess: (fourBuckets) => {
          if (get().localeState.resolvedLocale === localeState.resolvedLocale) {
            set({ fourBuckets })
          }
        }
      })
    },

    loadRiskExposure: async (input) => {
      const { viewScope, groupScopeKey, localeState } = get()
      return runApi({
        method: 'getRiskExposure',
        busyFlag: 'loadingRiskExposure',
        invoke: (a) =>
          a.getRiskExposure({
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey,
            asOfDate: input?.asOfDate
          }),
        onSuccess: (riskExposure) => {
          if (get().localeState.resolvedLocale === localeState.resolvedLocale) {
            set({ riskExposure })
          }
        }
      })
    },

    simulatePreTradeImpact: async (input) =>
      runApi({
        method: 'simulatePreTradeImpact',
        busyFlag: 'simulatingPreTrade',
        invoke: (a) => a.simulatePreTradeImpact(input),
        onSuccess: (preTradeImpact) => set({ preTradeImpact })
      }),

    clearPreTradeImpact: () => set({ preTradeImpact: null }),

    loadTradingBehaviorReview: async (input) =>
      runApi({
        method: 'getTradingBehaviorReview',
        busyFlag: 'loadingBehaviorReview',
        invoke: (a) => a.getTradingBehaviorReview(input),
        onSuccess: (tradingBehaviorReview) => set({ tradingBehaviorReview })
      }),

    loadAnnualAttribution: async (input) => {
      const api = apiProvider()
      if (
        !api ||
        typeof api.getAnnualAttribution !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return null
      }
      const { viewScope, groupScopeKey, localeState } = get()
      const startPurge = ctx.getLocalPurgeSeq()
      const reqSeq = seqs.next('annualAttribution')
      const endBusy = beginBusyFlag('loadingAnnualAttribution')
      set({ annualAttributionError: null })
      try {
        const res = await runEpochGuarded(
          (a) =>
            a.getAnnualAttribution({
              ...input,
              scope: input?.scope ?? viewScope,
              groupScopeKey: input?.groupScopeKey ?? groupScopeKey
            }),
          (annualAttributionReport) => {
            if (
              seqs.current('annualAttribution') !== reqSeq ||
              ctx.getLocalPurgeSeq() !== startPurge ||
              get().localeState.resolvedLocale !== localeState.resolvedLocale
            ) {
              return
            }
            set({ annualAttributionReport, annualAttributionError: null })
          }
        )
        if (seqs.current('annualAttribution') !== reqSeq || ctx.getLocalPurgeSeq() !== startPurge) {
          return null
        }
        if (res && !res.ok && res.error !== 'LOCKED' && !isSecurityBlocked(get().security)) {
          set({
            annualAttributionError: ipcErrorText(res.error, get().localeState.resolvedLocale)
          })
        }
        return res
      } finally {
        endBusy()
      }
    },

    applyStockSplit: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'applyStockSplit',
        invoke: (a) => a.applyStockSplit(input)
      })
      if (!res) {
        return { ok: false, error: 'INTERNAL_ERROR' }
      }
      if (!res.ok) {
        return { ok: false, error: res.error, message: res.message }
      }
      if (ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        set((s) => ({ snapshotRevision: s.snapshotRevision + 1 }))
        await Promise.all([get().loadOverview(), get().loadHoldingsData()])
      }
      return { ok: true, eventId: res.data.eventId }
    },

    // -----------------------------------------------------------------------
    // v1.9.5 Saved Custom CSV Mappings & Portfolio Time Machine
    // -----------------------------------------------------------------------

    loadCustomCsvMappings: async () =>
      runApi({
        method: 'listCustomCsvMappings',
        invoke: (a) => a.listCustomCsvMappings(),
        onSuccess: (customCsvMappings) => set({ customCsvMappings })
      }),

    saveCustomCsvMapping: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'saveCustomCsvMapping',
        invoke: (a) => a.saveCustomCsvMapping(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadCustomCsvMappings()
      }
      return res
    },

    deleteCustomCsvMapping: async (id) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'deleteCustomCsvMapping',
        invoke: (a) => a.deleteCustomCsvMapping({ id })
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadCustomCsvMappings()
      }
      return res
    },

    loadHoldingsAsOfDate: async (input) => {
      const s = get()
      const resolved = {
        asOfDate: input.asOfDate,
        scope: input.scope ?? s.viewScope,
        groupScopeKey: input.groupScopeKey ?? s.groupScopeKey
      }
      return runApi({
        method: 'getHoldingsAsOfDate',
        seqKey: 'timeMachine',
        busyFlag: 'loadingTimeMachine',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.getHoldingsAsOfDate(resolved),
        onSuccess: (timeMachineHoldings) => set({ timeMachineHoldings })
      })
    },

    clearTimeMachineHoldings: () => set({ timeMachineHoldings: null })
  }
}
