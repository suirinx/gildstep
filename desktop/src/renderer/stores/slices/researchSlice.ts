import {
  chunkWatchlistSymbols,
  resolveAgentPrivacyFlags,
  WATCHLIST_AUTO_BATCH_SIZE
} from '@shared/engine/agentContextHelpers'
import type { InstrumentDossierRequest } from '@shared/types/domain'
import {
  EMPTY_AGENT_STREAM_STATE,
  isSecurityBlocked,
  MAX_AGENT_STREAM_TEXT_CHARS,
  resultHasSelected,
  symbolCatalystKey,
  type AppStoreActions,
  type StoreSliceContext
} from './sharedTypes'

export const RESEARCH_SLICE_ACTION_KEYS = [
  'setLastAgentPromptHash',
  'openInstrumentDossier',
  'closeInstrumentDossier',
  'loadMarketCacheStatus',
  'syncSymbolOhlcv',
  'loadInstrumentOhlcv',
  'rebuildMarketCache',
  'loadMarketRegime',
  'syncBatchOhlcv',
  'loadResearchMemory',
  'loadChipDistribution',
  'loadShortTermSentiment',
  'refreshShortTermSentiment',
  'loadAutoExecutionState',
  'updateExecutionConfig',
  'toggleExecutionKillSwitch',
  'upsertAutoOrderRule',
  'deleteAutoOrderRule',
  'evaluateAutoOrderRules',
  'placeExecutionOrder',
  'confirmExecutionOrder',
  'cancelExecutionOrder',
  'resetPaperAccount',
  'loadInstrumentFundamentals',
  'loadMacroRiskIndicators',
  'loadCrossAssetContext',
  'askSymbolFollowUp',
  'clearSymbolFollowUpHistory',
  'bindClaudeCli',
  'bindProviderCli',
  'importOcrWatchlistText',
  'loadInstrumentCapitalFlow',
  'loadInstrumentDataQuality',
  'resolveInstrumentQuery',
  'loadResearchSessions',
  'openResearchSession',
  'deleteResearchSession',
  'clearActiveResearchSession',
  'loadMarketBreadthSectors',
  'setFocusGlobalIndexCode',
  'loadGlobalMarketTrends',
  'handleAgentStreamEvent',
  'clearAgentStream',
  'runAgentTrajectoryEval',
  'loadSymbolCatalysts',
  'loadWatchlist',
  'addWatchlistItem',
  'updateWatchlistItem',
  'removeWatchlistItem',
  'refreshWatchlistQuotes',
  'loadIntelFeeds',
  'addCustomIntelFeed',
  'toggleIntelFeed',
  'deleteIntelFeed',
  'refreshIntelFeeds',
  'loadIntelItems',
  'loadKolPortfolios',
  'importCustomKol',
  'deleteKolPortfolio',
  'refreshSec13f',
  'simulateKolPortfolio',
  'loadAgentWorkbenchData',
  'loadAgentFeatureConfig',
  'setAgentFeatureConfig',
  'markAgentOnboardingPrompted',
  'setMarketDataSourcePreferenceLocal',
  'handleLedgerMutated',
  'handleAgentUiCommand',
  'handleAgentTakeoverState',
  'handleRuntimeHealthEvent',
  'loadAgentTakeoverState',
  'setAgentAutonomyMode',
  'pauseAgentTakeover',
  'resumeAgentTakeover',
  'dismissTakeoverUndoBanner',
  'loadAgentUndoJournal',
  'undoAgentAction',
  'runLedgerContradictionAudit',
  'loadBeginnerPortfolioBrief',
  'applySafeLedgerRepair',
  'loadRuntimeHealthEvents',
  'clearHighlightedEventIds',
  'setAiDrawerInitialMode',
  'updateAgentConfig',
  'pickCustomAgentCli',
  'clearCustomAgentCli',
  'detectAgentProviders',
  'buildAgentContextPack',
  'runLocalAgentAnalysis',
  'runWatchlistBatchAnalysis',
  'resumeWatchlistBatchAnalysis',
  'clearResumableAgentBatch',
  'cancelLocalAgentRun',
  'importManualAgentResult',
  'loadResearchReports',
  'deleteResearchReport',
  'loadDecisionSignals',
  'updateDecisionSignalStatus',
  'evaluateDecisionSignalOutcomes',
  'loadDecisionSignalStats',
  'loadWatchlistNextActions',
  'openAgentWorkbenchForSymbol',
  'consumeMarketIntelInitialTab'
] as const

export type ResearchSliceActions = Pick<
  AppStoreActions,
  (typeof RESEARCH_SLICE_ACTION_KEYS)[number]
>

export function createResearchSlice(ctx: StoreSliceContext): ResearchSliceActions {
  const {
    set,
    get,
    apiProvider,
    seqs,
    beginBusyFlag,
    runEpochGuarded,
    runApi,
    cancelActiveAgentBatch
  } = ctx

  return {
    setLastAgentPromptHash: (promptHash) => set({ lastAgentPromptHash: promptHash }),

    openInstrumentDossier: async (request) => {
      const api = apiProvider()
      if (isSecurityBlocked(get().security)) return null
      const normalized: InstrumentDossierRequest = {
        assetId: request.assetId ?? null,
        symbol: request.symbol ? request.symbol.trim().toUpperCase() : null,
        market: request.market ?? null,
        currency: request.currency ?? null,
        adjusted: request.adjusted ?? true
      }
      const startPurge = ctx.getLocalPurgeSeq()
      const seq = seqs.next('dossier')
      set((state) => ({
        assetReviewAssetId: normalized.assetId ?? null,
        assetReviewData:
          normalized.assetId && state.assetReviewAssetId === normalized.assetId
            ? state.assetReviewData
            : null,
        instrumentDossierRequest: normalized,
        instrumentDossierData: null,
        loadingInstrumentDossier: true,
        loadingAssetReview: Boolean(normalized.assetId)
      }))
      if (!api || typeof api.getInstrumentDossier !== 'function') {
        if (normalized.assetId && typeof api?.getAssetReview === 'function') {
          await get().openAssetReviewDrawer(normalized.assetId, {
            splitAdjusted: normalized.adjusted ?? true
          })
        } else {
          set({ loadingInstrumentDossier: false, loadingAssetReview: false })
        }
        return null
      }
      try {
        return await runEpochGuarded(
          (a) => a.getInstrumentDossier(normalized),
          (instrumentDossierData) => {
            if (seq === seqs.current('dossier')) {
              set({
                instrumentDossierData,
                assetReviewAssetId: instrumentDossierData.assetId ?? normalized.assetId ?? null,
                assetReviewData: instrumentDossierData.assetReview ?? null
              })
            }
          }
        )
      } finally {
        if (
          (seq === seqs.current('dossier') && ctx.getLocalPurgeSeq() === startPurge) ||
          (isSecurityBlocked(get().security) &&
            (get().loadingInstrumentDossier || get().loadingAssetReview))
        ) {
          set({ loadingInstrumentDossier: false, loadingAssetReview: false })
        }
      }
    },

    closeInstrumentDossier: () => {
      seqs.bump('dossier')
      seqs.bump('capitalFlow')
      seqs.bump('dataQuality')
      seqs.bump('researchSessions')
      seqs.bump('researchSessionDetail')
      seqs.bump('strategies')
      set({
        assetReviewAssetId: null,
        assetReviewData: null,
        loadingAssetReview: false,
        instrumentDossierRequest: null,
        instrumentDossierData: null,
        loadingInstrumentDossier: false,
        instrumentCapitalFlow: null,
        instrumentDataQuality: null,
        loadingCapitalFlow: false,
        loadingDataQuality: false,
        activeResearchSession: null,
        instrumentStrategies: null,
        loadingResearchSessions: false,
        loadingStrategies: false
      })
    },

    loadMarketCacheStatus: async () =>
      runApi({
        method: 'getMarketCacheStatus',
        invoke: (a) => a.getMarketCacheStatus(),
        onSuccess: (marketCacheStatus) => set({ marketCacheStatus })
      }),

    syncSymbolOhlcv: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'syncSymbolOhlcv',
        busyFlag: 'syncingOhlcv',
        invoke: (a) => a.syncSymbolOhlcv(input)
      })
      if (res && res.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadInstrumentOhlcv({
          symbol: input.symbol,
          market: input.market,
          adjMode: input.adjMode ?? 'qfq',
          limitBars: 180,
          instrumentType: input.instrumentType
        })
        void get().loadMarketCacheStatus()
      }
      return res
    },

    loadInstrumentOhlcv: async (input) =>
      runApi({
        method: 'getOhlcvIndicators',
        busyFlag: 'loadingOhlcv',
        invoke: (a) => a.getOhlcvIndicators(input),
        onSuccess: (instrumentOhlcv) => set({ instrumentOhlcv })
      }),

    rebuildMarketCache: async () =>
      runApi({
        method: 'rebuildMarketCache',
        busyFlag: 'rebuildingMarketCache',
        invoke: (a) => a.rebuildMarketCache(),
        onSuccess: (marketCacheStatus) => set({ marketCacheStatus, instrumentOhlcv: null })
      }),

    loadMarketRegime: async () =>
      runApi({
        method: 'getMarketRegimeSnapshot',
        invoke: (a) => a.getMarketRegimeSnapshot(),
        onSuccess: (marketRegime) => set({ marketRegime })
      }),

    syncBatchOhlcv: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'syncBatchOhlcv',
        busyFlag: 'syncingBatchOhlcv',
        invoke: (a) => a.syncBatchOhlcv(input),
        onSuccess: (lastBatchOhlcvSync) => set({ lastBatchOhlcvSync })
      })
      if (res && res.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().loadMarketCacheStatus()
        void get().loadMarketRegime()
      }
      return res
    },

    loadResearchMemory: async (input) =>
      runApi({
        method: 'listResearchMemory',
        invoke: (a) => a.listResearchMemory(input),
        onSuccess: (instrumentMemory) => set({ instrumentMemory })
      }),

    loadChipDistribution: async (input) =>
      runApi({
        method: 'getChipDistribution',
        busyFlag: 'loadingChipDistribution',
        invoke: (a) => a.getChipDistribution(input),
        onSuccess: (instrumentChipDistribution) => set({ instrumentChipDistribution })
      }),

    loadShortTermSentiment: async () =>
      runApi({
        method: 'getShortTermSentiment',
        invoke: (a) => a.getShortTermSentiment(),
        onSuccess: (shortTermSentiment) => set({ shortTermSentiment })
      }),

    refreshShortTermSentiment: async (input) =>
      runApi({
        method: 'refreshShortTermSentiment',
        busyFlag: 'refreshingShortTermSentiment',
        invoke: (a) => a.refreshShortTermSentiment(input),
        onSuccess: (shortTermSentiment) => set({ shortTermSentiment })
      }),

    loadAutoExecutionState: async () =>
      runApi({
        method: 'getAutoExecutionState',
        busyFlag: 'loadingAutoExecution',
        invoke: (a) => a.getAutoExecutionState(),
        onSuccess: (autoExecutionState) => set({ autoExecutionState })
      }),

    updateExecutionConfig: async (input) =>
      runApi({
        method: 'updateExecutionConfig',
        invoke: (a) => a.updateExecutionConfig(input),
        onSuccess: (autoExecutionState) => set({ autoExecutionState })
      }),

    toggleExecutionKillSwitch: async (input) =>
      runApi({
        method: 'toggleExecutionKillSwitch',
        invoke: (a) => a.toggleExecutionKillSwitch(input),
        onSuccess: (autoExecutionState) => set({ autoExecutionState })
      }),

    upsertAutoOrderRule: async (input) => {
      const res = await runApi({
        method: 'upsertAutoOrderRule',
        invoke: (a) => a.upsertAutoOrderRule(input)
      })
      if (res?.ok && !isSecurityBlocked(get().security)) {
        void get().loadAutoExecutionState()
      }
      return res
    },

    deleteAutoOrderRule: async (id) => {
      const res = await runApi({
        method: 'deleteAutoOrderRule',
        invoke: (a) => a.deleteAutoOrderRule({ id })
      })
      if (res?.ok && !isSecurityBlocked(get().security)) {
        void get().loadAutoExecutionState()
      }
      return res
    },

    evaluateAutoOrderRules: async (input) =>
      runApi({
        method: 'evaluateAutoOrderRules',
        busyFlag: 'evaluatingAutoRules',
        invoke: (a) => a.evaluateAutoOrderRules(input),
        onSuccess: (evaluated) => set({ autoExecutionState: evaluated.state })
      }),

    placeExecutionOrder: async (input) => {
      const res = await runApi({
        method: 'placeExecutionOrder',
        invoke: (a) => a.placeExecutionOrder(input)
      })
      if (res?.ok && !isSecurityBlocked(get().security)) {
        void get().loadAutoExecutionState()
      }
      return res
    },

    confirmExecutionOrder: async (input) => {
      const res = await runApi({
        method: 'confirmExecutionOrder',
        invoke: (a) => a.confirmExecutionOrder(input)
      })
      if (res?.ok && !isSecurityBlocked(get().security)) {
        void get().loadAutoExecutionState()
      }
      return res
    },

    cancelExecutionOrder: async (orderId) => {
      const res = await runApi({
        method: 'cancelExecutionOrder',
        invoke: (a) => a.cancelExecutionOrder({ orderId })
      })
      if (res?.ok && !isSecurityBlocked(get().security)) {
        void get().loadAutoExecutionState()
      }
      return res
    },

    resetPaperAccount: async (input) =>
      runApi({
        method: 'resetPaperAccount',
        invoke: (a) => a.resetPaperAccount(input),
        onSuccess: (autoExecutionState) => set({ autoExecutionState })
      }),

    loadInstrumentFundamentals: async (input) =>
      runApi({
        method: 'getFundamentalsSnapshot',
        busyFlag: 'loadingFundamentals',
        invoke: (a) => a.getFundamentalsSnapshot(input),
        onSuccess: (instrumentFundamentals) => set({ instrumentFundamentals })
      }),

    loadMacroRiskIndicators: async (input) =>
      runApi({
        method: 'getMacroRiskIndicators',
        busyFlag: 'loadingMacroRisk',
        invoke: (a) => a.getMacroRiskIndicators(input),
        onSuccess: (macroRiskIndicators) => set({ macroRiskIndicators })
      }),

    loadCrossAssetContext: async (input) =>
      runApi({
        method: 'getCrossAssetContext',
        seqKey: 'crossAssetContext',
        returnNullOnStaleSeq: true,
        busyFlag: 'loadingCrossAssetContext',
        invoke: (a) => a.getCrossAssetContext(input),
        onSuccess: (crossAssetContext) => set({ crossAssetContext })
      }),

    askSymbolFollowUp: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'askSymbolFollowUp',
        busyFlag: 'askingSymbolFollowUp',
        invoke: (a) => a.askSymbolFollowUp(input),
        onSuccess: (answer) =>
          set((s) => ({
            symbolFollowUpHistory: [answer, ...s.symbolFollowUpHistory.slice(0, 19)],
            ...(answer.telemetry
              ? {
                  agentStreamState: {
                    ...s.agentStreamState,
                    phase: 'completed',
                    lastTelemetry: answer.telemetry
                  }
                }
              : {})
          }))
      })
      if (
        res?.ok &&
        res.data.sessionId &&
        ctx.getLocalPurgeSeq() === startPurge &&
        !isSecurityBlocked(get().security)
      ) {
        void get().openResearchSession(res.data.sessionId)
        void get().loadResearchSessions({ symbol: input.symbol, market: input.market })
      }
      return res
    },

    clearSymbolFollowUpHistory: () => set({ symbolFollowUpHistory: [] }),

    bindClaudeCli: async () => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'bindClaudeCli',
        invoke: (a) => a.bindClaudeCli(),
        onSuccess: (bound) => set({ agentConfig: bound.config, agentConfigLoaded: true })
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().detectAgentProviders()
      }
      return res
    },

    bindProviderCli: async (provider, verifyProtocol) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'bindProviderCli',
        invoke: (a) => a.bindProviderCli({ provider, verifyProtocol }),
        onSuccess: (bound) => set({ agentConfig: bound.config, agentConfigLoaded: true })
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().detectAgentProviders()
      }
      return res
    },

    importOcrWatchlistText: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'importOcrWatchlistText',
        invoke: (a) => a.importOcrWatchlistText(input)
      })
      if (
        res?.ok &&
        input.commit &&
        ctx.getLocalPurgeSeq() === startPurge &&
        !isSecurityBlocked(get().security)
      ) {
        void get().loadWatchlist()
      }
      return res
    },

    loadInstrumentCapitalFlow: async (input) =>
      runApi({
        method: 'getCapitalFlowSnapshot',
        seqKey: 'capitalFlow',
        busyFlag: 'loadingCapitalFlow',
        invoke: (a) => a.getCapitalFlowSnapshot(input),
        onSuccess: (instrumentCapitalFlow) => set({ instrumentCapitalFlow })
      }),

    loadInstrumentDataQuality: async (input) =>
      runApi({
        method: 'getInstrumentDataQuality',
        seqKey: 'dataQuality',
        busyFlag: 'loadingDataQuality',
        invoke: (a) => a.getInstrumentDataQuality(input),
        onSuccess: (instrumentDataQuality) => set({ instrumentDataQuality })
      }),

    resolveInstrumentQuery: async (input) =>
      runApi({
        method: 'resolveInstrumentQuery',
        invoke: (a) => a.resolveInstrumentQuery(input)
      }),

    loadResearchSessions: async (input) =>
      runApi({
        method: 'listResearchSessions',
        seqKey: 'researchSessions',
        busyFlag: 'loadingResearchSessions',
        invoke: (a) => a.listResearchSessions(input),
        onSuccess: (researchSessions) => set({ researchSessions })
      }),

    openResearchSession: async (sessionId) =>
      runApi({
        method: 'getResearchSession',
        seqKey: 'researchSessionDetail',
        busyFlag: 'loadingResearchSessions',
        invoke: (a) => a.getResearchSession({ sessionId }),
        onSuccess: (activeResearchSession) => set({ activeResearchSession })
      }),

    deleteResearchSession: async (sessionId) =>
      runApi({
        method: 'deleteResearchSession',
        invoke: (a) => a.deleteResearchSession({ sessionId }),
        onSuccess: (data) => {
          if (data.deleted) {
            set((s) => ({
              researchSessions: s.researchSessions.filter((item) => item.id !== sessionId),
              activeResearchSession:
                s.activeResearchSession?.session.id === sessionId ? null : s.activeResearchSession
            }))
          }
        }
      }),

    clearActiveResearchSession: () => {
      seqs.bump('researchSessionDetail')
      set({ activeResearchSession: null })
    },

    loadMarketBreadthSectors: async (input) =>
      runApi({
        method: 'getMarketBreadthAndSectors',
        seqKey: 'breadthSectors',
        busyFlag: 'loadingBreadthSectors',
        invoke: (a) => a.getMarketBreadthAndSectors(input),
        onSuccess: (marketBreadthSectors) => set({ marketBreadthSectors })
      }),

    setFocusGlobalIndexCode: (code) =>
      set({
        focusGlobalIndexCode: code && code.trim().length > 0 ? code.trim().toUpperCase() : null
      }),

    loadGlobalMarketTrends: async (input) => {
      const res = await runApi({
        method: 'getGlobalMarketTrends',
        seqKey: 'globalMarketTrends',
        returnNullOnStaleSeq: true,
        busyFlag: 'loadingGlobalMarketTrends',
        invoke: (a) => a.getGlobalMarketTrends(input),
        onSuccess: (globalMarketTrends) => set({ globalMarketTrends })
      })
      return res?.ok ? res.data : null
    },

    handleAgentStreamEvent: (ev) => {
      if (isSecurityBlocked(get().security) || ctx.isIgnoredAgentRunId(ev.runId)) return
      if (
        ev.phase === 'error' &&
        !get().runningLocalAgent &&
        !get().askingSymbolFollowUp &&
        typeof ev.chunkText === 'string' &&
        /\[CANCELLED\]/i.test(ev.chunkText)
      ) {
        return
      }
      set((s) => {
        const prev = s.agentStreamState
        const isNewRun =
          prev.activeRunId === null || prev.activeRunId !== ev.runId || ev.phase === 'starting'

        const prevText = isNewRun ? '' : prev.liveText
        const nextRawText = ev.chunkText ? `${prevText}${ev.chunkText}` : prevText
        const liveText =
          nextRawText.length > MAX_AGENT_STREAM_TEXT_CHARS
            ? nextRawText.slice(-MAX_AGENT_STREAM_TEXT_CHARS)
            : nextRawText

        const prevTools = isNewRun ? [] : prev.toolCalls
        const toolCalls =
          ev.toolName && !prevTools.includes(ev.toolName)
            ? [...prevTools, ev.toolName]
            : prevTools

        const prevDegraded = isNewRun ? [] : prev.degradedReasons
        const incomingDegraded = ev.degradedReasons ?? []
        const degradedReasons =
          incomingDegraded.length > 0
            ? Array.from(new Set([...prevDegraded, ...incomingDegraded]))
            : prevDegraded

        return {
          agentStreamState: {
            activeRunId: ev.runId,
            kind: ev.kind,
            phase: ev.phase,
            provider: ev.provider,
            symbol: ev.symbol ?? (isNewRun ? null : prev.symbol),
            liveText,
            toolCalls,
            degradedReasons,
            elapsedMs: isNewRun ? Math.max(0, ev.elapsedMs) : Math.max(prev.elapsedMs, ev.elapsedMs),
            lastTelemetry: prev.lastTelemetry
          }
        }
      })
    },

    clearAgentStream: () => {
      set({ agentStreamState: { ...EMPTY_AGENT_STREAM_STATE } })
    },

    runAgentTrajectoryEval: async (input) =>
      runApi({
        method: 'runAgentTrajectoryEval',
        busyFlag: 'runningTrajectoryEval',
        invoke: (a) => a.runAgentTrajectoryEval(input),
        onSuccess: (agentTrajectoryEval) => set({ agentTrajectoryEval })
      }),

    loadSymbolCatalysts: async (symbol, market, forceRefresh) => {
      const api = apiProvider()
      if (
        !api ||
        typeof api.getSymbolCatalysts !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return null
      }
      const key = symbolCatalystKey(symbol, market)
      const startPurge = ctx.getLocalPurgeSeq()
      const seq = seqs.nextCatalystSeq(key)
      set({ loadingSymbolCatalystsKey: key })
      try {
        return await runEpochGuarded(
          (a) => a.getSymbolCatalysts({ symbol, market, forceRefresh }),
          (data) => {
            if (seqs.currentCatalystSeq(key) === seq) {
              set((s) => {
                const next = { ...s.symbolCatalystsByKey }
                delete next[key]
                next[key] = data
                const keys = Object.keys(next)
                if (keys.length > 40) {
                  for (const oldKey of keys.slice(0, keys.length - 40)) {
                    delete next[oldKey]
                  }
                }
                return { symbolCatalystsByKey: next }
              })
            }
          }
        )
      } finally {
        if (
          ctx.getLocalPurgeSeq() === startPurge &&
          !isSecurityBlocked(get().security) &&
          seqs.currentCatalystSeq(key) === seq
        ) {
          set((s) =>
            s.loadingSymbolCatalystsKey === key ? { loadingSymbolCatalystsKey: null } : {}
          )
        }
      }
    },

    loadWatchlist: async () =>
      runApi({
        method: 'listWatchlist',
        busyFlag: 'loadingWatchlist',
        invoke: (a) => a.listWatchlist(),
        onSuccess: (watchlistItems) => set({ watchlistItems })
      }),

    addWatchlistItem: async (input) =>
      runApi({
        method: 'addWatchlistItem',
        invoke: (a) => a.addWatchlistItem(input),
        onSuccess: (created) =>
          set((state) => ({
            watchlistItems: [created, ...state.watchlistItems.filter((w) => w.id !== created.id)]
          }))
      }),

    updateWatchlistItem: async (input) =>
      runApi({
        method: 'updateWatchlistItem',
        invoke: (a) => a.updateWatchlistItem(input),
        onSuccess: (updated) =>
          set((state) => ({
            watchlistItems: state.watchlistItems.map((w) => (w.id === updated.id ? updated : w))
          }))
      }),

    removeWatchlistItem: async (id) =>
      runApi({
        method: 'removeWatchlistItem',
        invoke: (a) => a.removeWatchlistItem({ id }),
        onSuccess: (data) => {
          if (data.deleted) {
            set((state) => ({
              watchlistItems: state.watchlistItems.filter((w) => w.id !== id)
            }))
          }
        }
      }),

    refreshWatchlistQuotes: async (input) => {
      if (get().refreshingWatchlist) return null
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'refreshWatchlistQuotes',
        busyFlag: 'refreshingWatchlist',
        invoke: (a) => a.refreshWatchlistQuotes(input)
      })
      if (res && res.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadWatchlist()
      }
      return res
    },

    loadIntelFeeds: async () =>
      runApi({
        method: 'listIntelFeeds',
        invoke: (a) => a.listIntelFeeds(),
        onSuccess: (intelFeeds) => set({ intelFeeds })
      }),

    addCustomIntelFeed: async (input) =>
      runApi({
        method: 'addCustomIntelFeed',
        invoke: (a) => a.addCustomIntelFeed(input),
        onSuccess: (created) =>
          set((s) => ({
            intelFeeds: [...s.intelFeeds.filter((f) => f.id !== created.id), created]
          }))
      }),

    toggleIntelFeed: async (input) =>
      runApi({
        method: 'toggleIntelFeed',
        invoke: (a) => a.toggleIntelFeed(input),
        onSuccess: (updated) =>
          set((s) => ({
            intelFeeds: s.intelFeeds.map((f) => (f.id === updated.id ? updated : f))
          }))
      }),

    deleteIntelFeed: async (id) =>
      runApi({
        method: 'deleteIntelFeed',
        invoke: (a) => a.deleteIntelFeed({ id }),
        onSuccess: () =>
          set((s) => ({
            intelFeeds: s.intelFeeds.filter((f) => f.id !== id),
            intelItems: s.intelItems.filter((item) => item.feedId !== id)
          }))
      }),

    refreshIntelFeeds: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'refreshIntelFeeds',
        busyFlag: 'refreshingIntel',
        invoke: (a) => a.refreshIntelFeeds(input)
      })
      if (res && res.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await Promise.all([get().loadIntelFeeds(), get().loadIntelItems()])
      }
      return res
    },

    loadIntelItems: async (input) =>
      runApi({
        method: 'listIntelItems',
        busyFlag: 'loadingIntel',
        invoke: (a) => a.listIntelItems(input),
        onSuccess: (intelItems) => set({ intelItems })
      }),

    loadKolPortfolios: async () =>
      runApi({
        method: 'listKolPortfolios',
        invoke: (a) => a.listKolPortfolios(),
        onSuccess: (kolPortfolios) => set({ kolPortfolios })
      }),

    importCustomKol: async (input) =>
      runApi({
        method: 'importCustomKol',
        invoke: (a) => a.importCustomKol(input),
        onSuccess: (created) =>
          set((s) => ({
            kolPortfolios: [created, ...s.kolPortfolios.filter((p) => p.id !== created.id)]
          }))
      }),

    deleteKolPortfolio: async (id) =>
      runApi({
        method: 'deleteKolPortfolio',
        invoke: (a) => a.deleteKolPortfolio({ id }),
        onSuccess: () =>
          set((s) => ({
            kolPortfolios: s.kolPortfolios.filter((p) => p.id !== id),
            kolSimulation: s.kolSimulation?.kolPortfolioId === id ? null : s.kolSimulation
          }))
      }),

    refreshSec13f: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'refreshSec13f',
        busyFlag: 'refreshing13f',
        invoke: (a) => a.refreshSec13f(input),
        onSuccess: (data) => {
          if (data.portfolios.length > 0) {
            set((s) => {
              const byId = new Map(s.kolPortfolios.map((p) => [p.id, p]))
              for (const p of data.portfolios) byId.set(p.id, p)
              return { kolPortfolios: Array.from(byId.values()) }
            })
          }
        }
      })
      if (res && res.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadKolPortfolios()
      }
      return res
    },

    simulateKolPortfolio: async (input) => {
      const { viewScope, groupScopeKey } = get()
      return runApi({
        method: 'simulateKolPortfolio',
        busyFlag: 'simulatingKol',
        invoke: (a) =>
          a.simulateKolPortfolio({
            ...input,
            scope: input.scope ?? viewScope,
            groupScopeKey: input.groupScopeKey ?? groupScopeKey
          }),
        onSuccess: (kolSimulation) => set({ kolSimulation })
      })
    },

    loadAgentWorkbenchData: async () => {
      const api = apiProvider()
      if (!api || isSecurityBlocked(get().security)) return
      const endBusy = beginBusyFlag('loadingAgentWorkbench')
      try {
        const tasks: Array<Promise<unknown>> = []
        if (typeof api.getAgentConfig === 'function') {
          tasks.push(
            runEpochGuarded(
              (a) => a.getAgentConfig(),
              (agentConfig) => set({ agentConfig, agentConfigLoaded: true })
            )
          )
        }
        if (typeof api.getAgentFeatureConfig === 'function') {
          tasks.push(
            runEpochGuarded(
              (a) => a.getAgentFeatureConfig(),
              (agentFeatureConfig) => set({ agentFeatureConfig, agentFeatureConfigLoaded: true })
            )
          )
        }
        if (typeof api.detectAgentProviders === 'function') {
          tasks.push(
            runEpochGuarded(
              (a) => a.detectAgentProviders(),
              (detectedAgentProviders) => set({ detectedAgentProviders })
            )
          )
        }
        if (typeof api.listResearchReports === 'function') {
          tasks.push(
            runEpochGuarded(
              (a) => a.listResearchReports({ limit: 30 }),
              (researchReports) => set({ researchReports })
            )
          )
        }
        if (typeof api.listDecisionSignals === 'function') {
          tasks.push(
            runEpochGuarded(
              (a) => a.listDecisionSignals({ limit: 80 }),
              (decisionSignals) => set({ decisionSignals })
            )
          )
        }
        if (typeof api.getDecisionSignalStats === 'function') {
          tasks.push(
            runEpochGuarded(
              (a) => a.getDecisionSignalStats(),
              (decisionSignalStats) => set({ decisionSignalStats })
            )
          )
        }
        if (typeof api.listWatchlist === 'function') {
          tasks.push(
            runEpochGuarded(
              (a) => a.listWatchlist(),
              (watchlistItems) => set({ watchlistItems })
            )
          )
        }
        await Promise.all(tasks)
      } finally {
        endBusy()
      }
    },

    loadAgentFeatureConfig: async () =>
      runApi({
        method: 'getAgentFeatureConfig',
        invoke: (a) => a.getAgentFeatureConfig(),
        onSuccess: (agentFeatureConfig) => set({ agentFeatureConfig, agentFeatureConfigLoaded: true })
      }),

    setAgentFeatureConfig: async (input) =>
      runApi({
        method: 'setAgentFeatureConfig',
        invoke: (a) => a.setAgentFeatureConfig(input),
        onSuccess: (agentFeatureConfig) => set({ agentFeatureConfig, agentFeatureConfigLoaded: true })
      }),

    markAgentOnboardingPrompted: async () =>
      runApi({
        method: 'markAgentOnboardingPrompted',
        invoke: (a) => a.markAgentOnboardingPrompted(),
        onSuccess: (agentFeatureConfig) => set({ agentFeatureConfig, agentFeatureConfigLoaded: true })
      }),

    setMarketDataSourcePreferenceLocal: (pref) => set({ marketDataSourcePreference: pref }),

    handleLedgerMutated: async (event) => {
      const state = get()
      if (isSecurityBlocked(state.security)) return
      const nextGen =
        event.ledgerGeneration > state.ledgerGeneration
          ? event.ledgerGeneration
          : state.ledgerGeneration
      const genChanged = nextGen !== state.ledgerGeneration
      set((s) => {
        const nextTakeover =
          s.agentTakeoverState && event.undoEntryId !== undefined
            ? {
                ...s.agentTakeoverState,
                lastUndoEntryId: event.undoEntryId
              }
            : s.agentTakeoverState
        const nextDismissed =
          event.undoEntryId && s.dismissedTakeoverUndoId === event.undoEntryId
            ? null
            : event.undoEntryId
              ? null
              : s.dismissedTakeoverUndoId
        return {
          ...(genChanged ? { ledgerGeneration: nextGen } : {}),
          ledgerRevision: s.ledgerRevision + 1,
          snapshotRevision: s.snapshotRevision + 1,
          ...(event.affectedEventIds && event.affectedEventIds.length > 0
            ? { highlightedEventIds: event.affectedEventIds.slice(0, 50) }
            : {}),
          ...(nextTakeover !== s.agentTakeoverState ? { agentTakeoverState: nextTakeover } : {}),
          ...(nextDismissed !== s.dismissedTakeoverUndoId
            ? { dismissedTakeoverUndoId: nextDismissed }
            : {})
        }
      })
      if (genChanged) {
        ctx.syncClientContext(state.activeProfile, nextGen)
      }
      const latest = get()
      if (isSecurityBlocked(latest.security)) return
      const refreshTasks: Array<Promise<unknown>> = [
        latest.loadOverview(),
        latest.loadHoldingsData(),
        latest.activeView === 'overview' ||
        latest.activeView === 'obligations' ||
        latest.activeView === 'plan' ||
        latest.activeView === 'rebalance'
          ? latest.loadObligationsData()
          : Promise.resolve(),
        latest.activeView === 'journal' ? latest.loadJournalsData() : Promise.resolve(),
        latest.activeView === 'alerts' ? latest.loadAlertsData() : Promise.resolve(),
        latest.healthCenter ? latest.loadHealthCenter() : Promise.resolve()
      ]
      if (
        event.undoEntryId !== undefined ||
        event.source === 'mcp' ||
        event.source === 'copilot' ||
        event.source === 'undo'
      ) {
        refreshTasks.push(
          latest.loadAgentTakeoverState(),
          latest.loadAgentUndoJournal({ limit: 15, includeUndone: true })
        )
      }
      await Promise.allSettled(refreshTasks)
    },

    handleAgentUiCommand: (command) => {
      const state = get()
      if (isSecurityBlocked(state.security)) return
      const allowedViews = new Set([
        'overview',
        'holdings',
        'journal',
        'returns',
        'plan',
        'market',
        'tools',
        'rebalance',
        'obligations',
        'alerts',
        'intel',
        'short_term',
        'settings'
      ])
      const allowedModals = new Set([
        'command_palette',
        'quick_transaction',
        'calibration',
        'quick_checkin',
        'recurring_obligation',
        'repayment',
        'csv_import',
        'backup',
        'share_card',
        'transfer_review',
        'health_center',
        'conflict_center',
        'find_fund'
      ])
      switch (command.action) {
        case 'navigate':
          if (command.view && allowedViews.has(command.view)) {
            state.setActiveView(command.view as Parameters<typeof state.setActiveView>[0])
          }
          break
        case 'open_modal':
          if (command.modal && allowedModals.has(command.modal)) {
            state.openModal(command.modal as Parameters<typeof state.openModal>[0])
          }
          break
        case 'focus_symbol':
          if (command.symbol && command.symbol.trim().length > 0) {
            void state.openInstrumentDossier({
              symbol: command.symbol.trim().toUpperCase(),
              market: command.market ?? null
            })
          }
          break
        case 'highlight_events':
          if (command.eventIds && command.eventIds.length > 0) {
            set({ highlightedEventIds: command.eventIds.slice(0, 50) })
            state.setActiveView('journal')
          }
          break
        case 'refresh_data':
          set((s) => ({
            ledgerRevision: s.ledgerRevision + 1,
            snapshotRevision: s.snapshotRevision + 1
          }))
          void Promise.allSettled([
            state.loadOverview(),
            state.loadHoldingsData(),
            state.loadObligationsData(),
            state.healthCenter ? state.loadHealthCenter() : Promise.resolve()
          ])
          break
      }
    },

    handleAgentTakeoverState: (takeoverState) => {
      if (isSecurityBlocked(get().security)) return
      set((s) => ({
        agentTakeoverState: takeoverState,
        dismissedTakeoverUndoId:
          !takeoverState.lastUndoEntryId ||
          (s.dismissedTakeoverUndoId &&
            s.dismissedTakeoverUndoId !== takeoverState.lastUndoEntryId)
            ? null
            : s.dismissedTakeoverUndoId
      }))
    },

    handleRuntimeHealthEvent: (event) => {
      if (isSecurityBlocked(get().security)) return
      set((s) => ({
        runtimeHealthEvents: [
          event,
          ...s.runtimeHealthEvents.filter((item) => item.id !== event.id)
        ].slice(0, 200)
      }))
    },

    loadAgentTakeoverState: async () =>
      runApi({
        method: 'getAgentTakeoverState',
        invoke: (a) => a.getAgentTakeoverState(),
        onSuccess: (agentTakeoverState) =>
          set((s) => ({
            agentTakeoverState,
            dismissedTakeoverUndoId:
              !agentTakeoverState.lastUndoEntryId ||
              (s.dismissedTakeoverUndoId &&
                s.dismissedTakeoverUndoId !== agentTakeoverState.lastUndoEntryId)
                ? null
                : s.dismissedTakeoverUndoId
          }))
      }),

    setAgentAutonomyMode: async (autonomyMode) =>
      runApi({
        method: 'setAgentAutonomyMode',
        invoke: (a) => a.setAgentAutonomyMode({ autonomyMode }),
        onSuccess: (agentTakeoverState) => set({ agentTakeoverState })
      }),

    pauseAgentTakeover: async () =>
      runApi({
        method: 'pauseAgentTakeover',
        invoke: (a) => a.pauseAgentTakeover(),
        onSuccess: (agentTakeoverState) => set({ agentTakeoverState })
      }),

    resumeAgentTakeover: async () =>
      runApi({
        method: 'resumeAgentTakeover',
        invoke: (a) => a.resumeAgentTakeover(),
        onSuccess: (agentTakeoverState) => set({ agentTakeoverState })
      }),

    dismissTakeoverUndoBanner: (undoEntryId) => set({ dismissedTakeoverUndoId: undoEntryId }),

    loadAgentUndoJournal: async (input) =>
      runApi({
        method: 'listAgentUndoJournal',
        invoke: (a) => a.listAgentUndoJournal(input ?? { limit: 15, includeUndone: true }),
        onSuccess: (agentUndoJournal) => set({ agentUndoJournal })
      }),

    undoAgentAction: async (entryId) => {
      const api = apiProvider()
      if (!api || typeof api.undoAgentAction !== 'function' || isSecurityBlocked(get().security)) {
        return null
      }
      const startEpoch = get().security.sessionEpoch
      const startLockPurge = ctx.getLockPurgeSeq()
      const endBusy = beginBusyFlag('undoingAgentAction')
      try {
        const res = await api.undoAgentAction(entryId ? { entryId } : undefined)
        if (!res.ok) {
          if (res.error === 'LOCKED') {
            ctx.handleLockedIpcError(startEpoch)
          }
          return res
        }
        const latest = get()
        if (
          isSecurityBlocked(latest.security) ||
          latest.security.sessionEpoch !== startEpoch ||
          ctx.getLockPurgeSeq() !== startLockPurge
        ) {
          return null
        }
        const nextGen =
          typeof res.data.ledgerGeneration === 'number' &&
          res.data.ledgerGeneration > latest.ledgerGeneration
            ? res.data.ledgerGeneration
            : latest.ledgerGeneration
        if (nextGen !== latest.ledgerGeneration) {
          ctx.syncClientContext(latest.activeProfile, nextGen)
        }
        set((s) => ({
          ledgerGeneration: nextGen,
          ledgerRevision: s.ledgerRevision + 1,
          snapshotRevision: s.snapshotRevision + 1,
          agentUndoJournal: s.agentUndoJournal.map((item) =>
            item.entryId === res.data.entry.entryId ? res.data.entry : item
          ),
          agentTakeoverState:
            s.agentTakeoverState && s.agentTakeoverState.lastUndoEntryId === res.data.entry.entryId
              ? {
                  ...s.agentTakeoverState,
                  lastUndoEntryId: null,
                  lastUndoSummaryZh: null,
                  lastUndoSummaryEn: null
                }
              : s.agentTakeoverState,
          dismissedTakeoverUndoId: null
        }))
        void Promise.allSettled([
          get().loadAgentTakeoverState(),
          get().loadAgentUndoJournal({ limit: 15, includeUndone: true }),
          get().loadOverview(),
          get().loadHoldingsData(),
          get().loadObligationsData(),
          get().activeView === 'journal' ? get().loadJournalsData() : Promise.resolve()
        ])
        return res
      } catch {
        return null
      } finally {
        endBusy()
      }
    },

    runLedgerContradictionAudit: async (input) =>
      runApi({
        method: 'auditLedgerContradictions',
        busyFlag: 'auditingLedgerContradictions',
        invoke: (a) =>
          a.auditLedgerContradictions({
            ...input,
            privacyRatioOnly: input?.privacyRatioOnly ?? get().security.privacyBlur
          }),
        onSuccess: (latestContradictionAudit) => set({ latestContradictionAudit })
      }),

    loadBeginnerPortfolioBrief: async (input) => {
      const { viewScope, groupScopeKey, security } = get()
      return runApi({
        method: 'getBeginnerPortfolioBrief',
        busyFlag: 'loadingBeginnerBrief',
        invoke: (a) =>
          a.getBeginnerPortfolioBrief({
            ...input,
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey,
            privacyRatioOnly: input?.privacyRatioOnly ?? security.privacyBlur
          }),
        onSuccess: (latestBeginnerBrief) => set({ latestBeginnerBrief })
      })
    },

    applySafeLedgerRepair: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'applySafeLedgerRepair',
        busyFlag: 'applyingSafeRepair',
        invoke: (a) => a.applySafeLedgerRepair(input)
      })
      if (
        res &&
        res.ok &&
        !input.dryRun &&
        res.data.appliedCount > 0 &&
        ctx.getLocalPurgeSeq() === startPurge &&
        !isSecurityBlocked(get().security)
      ) {
        set((s) => ({
          ledgerRevision: s.ledgerRevision + 1,
          snapshotRevision: s.snapshotRevision + 1
        }))
        void Promise.allSettled([
          get().loadAgentTakeoverState(),
          get().loadAgentUndoJournal({ limit: 15, includeUndone: true }),
          get().loadOverview(),
          get().loadHoldingsData(),
          get().loadObligationsData()
        ])
      }
      return res
    },

    loadRuntimeHealthEvents: async (input) =>
      runApi({
        method: 'listRuntimeHealthEvents',
        busyFlag: 'loadingRuntimeHealthEvents',
        invoke: (a) => a.listRuntimeHealthEvents(input ?? { limit: 100 }),
        onSuccess: (feed) =>
          set((s) => {
            const merged = new Map<string, (typeof feed.events)[number]>()
            for (const ev of feed.events) merged.set(ev.id, ev)
            for (const ev of s.runtimeHealthEvents) {
              if (!merged.has(ev.id)) merged.set(ev.id, ev)
            }
            const sorted = Array.from(merged.values()).sort((a, b) =>
              b.timestamp.localeCompare(a.timestamp)
            )
            return { runtimeHealthEvents: sorted.slice(0, 200) }
          })
      }),

    clearHighlightedEventIds: () => set({ highlightedEventIds: [] }),

    setAiDrawerInitialMode: (mode) => set({ aiDrawerInitialMode: mode }),

    updateAgentConfig: async (input) => {
      const api = apiProvider()
      if (!api || typeof api.updateAgentConfig !== 'function' || isSecurityBlocked(get().security)) {
        return null
      }
      // If user tightens privacy, bump agentPrivacyTightenSeq SYNCHRONOUSLY before awaiting IPC
      // so both running batches AND in-flight Copy Prompt flows abort immediately.
      const tighteningPrivacy =
        input.privacyMode === 'privacy_ratio_only' || input.includeAmounts === false
      if (tighteningPrivacy) {
        set((s) => ({ agentPrivacyTightenSeq: s.agentPrivacyTightenSeq + 1 }))
        if (ctx.getActiveAgentBatchMeta()?.frozenIncludeAmounts === true) {
          cancelActiveAgentBatch(true)
        }
      }
      return runEpochGuarded(
        (a) => a.updateAgentConfig(input),
        (agentConfig) => set({ agentConfig, agentConfigLoaded: true })
      )
    },

    pickCustomAgentCli: async () => {
      const res = await runApi({
        method: 'pickCustomAgentCli',
        invoke: (a) => a.pickCustomAgentCli(),
        onSuccess: (result) => {
          if (result.config) {
            set({ agentConfig: result.config, agentConfigLoaded: true })
          }
        }
      })
      if (res && res.ok && resultHasSelected(res.data) && !isSecurityBlocked(get().security)) {
        await get().detectAgentProviders()
      }
      return res
    },

    clearCustomAgentCli: async () => {
      const res = await runApi({
        method: 'clearCustomAgentCli',
        invoke: (a) => a.clearCustomAgentCli(),
        onSuccess: (agentConfig) => set({ agentConfig, agentConfigLoaded: true })
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().detectAgentProviders()
      }
      return res
    },

    detectAgentProviders: async () =>
      runApi({
        method: 'detectAgentProviders',
        invoke: (a) => a.detectAgentProviders(),
        onSuccess: (detectedAgentProviders) => set({ detectedAgentProviders })
      }),

    buildAgentContextPack: async (input) => {
      const { viewScope, groupScopeKey } = get()
      return runApi({
        method: 'buildAgentContextPack',
        invoke: (a) =>
          a.buildAgentContextPack({
            ...input,
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey
          })
      })
    },

    runLocalAgentAnalysis: async (input) => {
      const { viewScope, groupScopeKey } = get()
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'runLocalAgentAnalysis',
        busyFlag: 'runningLocalAgent',
        invoke: (a) =>
          a.runLocalAgentAnalysis({
            ...input,
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey
          }),
        onSuccess: (result) => {
          if (result.telemetry || result.multiLensSynthesis || result.crossAssetContext) {
            set((s) => ({
              ...(result.telemetry
                ? {
                    agentStreamState: {
                      ...s.agentStreamState,
                      phase: 'completed',
                      lastTelemetry: result.telemetry ?? null
                    }
                  }
                : {}),
              ...(result.multiLensSynthesis
                ? { latestMultiLensSynthesis: result.multiLensSynthesis }
                : {}),
              ...(result.crossAssetContext
                ? { crossAssetContext: result.crossAssetContext }
                : {})
            }))
          }
        }
      })
      if (res && res.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await Promise.all([
          get().loadResearchReports({ limit: 30 }),
          get().loadDecisionSignals({ limit: 80 }),
          get().loadDecisionSignalStats(),
          get().loadRiskExposure(),
          get().loadWatchlistNextActions()
        ])
      }
      return res
    },

    runWatchlistBatchAnalysis: async (input) => {
      if (ctx.getActiveAgentBatchMeta()) {
        return {
          status: 'busy',
          completedBatches: 0,
          totalBatches: 0,
          completedSymbols: 0,
          totalSymbols: 0,
          totalSignals: 0,
          lastReportId: null
        }
      }
      const api = apiProvider()
      const startState = get()
      if (
        !api ||
        typeof api.runLocalAgentAnalysis !== 'function' ||
        isSecurityBlocked(startState.security)
      ) {
        return {
          status: 'cancelled',
          completedBatches: 0,
          totalBatches: 0,
          completedSymbols: 0,
          totalSymbols: 0,
          totalSignals: 0,
          lastReportId: null
        }
      }

      // Freeze scope, group, profile, ledger generation, purge seq, session epoch, and privacy settings
      // SYNCHRONOUSLY BEFORE any async work and claim the single-flight token.
      const frozenScope = input.scope ?? startState.viewScope
      const frozenGroupScopeKey = input.groupScopeKey ?? startState.groupScopeKey
      const frozenProfile = startState.activeProfile
      const frozenGen = startState.ledgerGeneration
      const frozenEpoch = startState.security.sessionEpoch
      const frozenPurge = ctx.getLocalPurgeSeq()
      const frozenPrivacyTightenSeq = startState.agentPrivacyTightenSeq
      const cfg = startState.agentConfig
      const { includeAmounts, privacyRatioOnly } = resolveAgentPrivacyFlags(
        input,
        cfg ? cfg.privacyMode === 'full_amounts' && cfg.includeAmounts : false
      )

      const batchMeta = ctx.startActiveAgentBatch({
        cancelled: false,
        frozenIncludeAmounts: includeAmounts,
        frozenScope,
        frozenGroupScopeKey
      })
      const seq = batchMeta.seq
      set({
        agentBatchProgress: {
          currentBatch: 0,
          totalBatches: 0,
          completedSymbols: 0,
          totalSymbols: 0
        }
      })

      const isAborted = (): boolean => {
        const s = get()
        const liveCfg = s.agentConfig
        const privacyTightened =
          includeAmounts &&
          (s.agentPrivacyTightenSeq !== frozenPrivacyTightenSeq ||
            (liveCfg !== null &&
              (liveCfg.privacyMode === 'privacy_ratio_only' || !liveCfg.includeAmounts)))
        return (
          batchMeta.cancelled ||
          ctx.getActiveAgentBatchMeta()?.seq !== seq ||
          isSecurityBlocked(s.security) ||
          s.security.sessionEpoch !== frozenEpoch ||
          s.activeProfile !== frozenProfile ||
          s.ledgerGeneration !== frozenGen ||
          ctx.getLocalPurgeSeq() !== frozenPurge ||
          privacyTightened
        )
      }

      let completedBatches = 0
      let completedSymbols = 0
      let totalSignals = 0
      let lastReportId: string | null = null

      const saveResumableBatch = (remainingSymbols: string[], totalSymbols: number): void => {
        const liveState = get()
        const safeToSave =
          remainingSymbols.length > 0 &&
          !isSecurityBlocked(liveState.security) &&
          liveState.activeProfile === frozenProfile &&
          liveState.ledgerGeneration === frozenGen &&
          liveState.agentPrivacyTightenSeq === frozenPrivacyTightenSeq
        if (safeToSave && input.strategyLens) {
          set({
            resumableAgentBatch: {
              remainingSymbols,
              completedSymbols,
              totalSymbols,
              provider: input.provider,
              strategyLens: input.strategyLens,
              scope: frozenScope,
              groupScopeKey: frozenGroupScopeKey,
              asOfDate: input.asOfDate,
              includeAmounts,
              privacyRatioOnly,
              modelOverride: input.modelOverride
            }
          })
        }
      }

      try {
        let rawSymbols = input.symbols
          ? [...input.symbols]
          : get().watchlistItems.map((w) => w.symbol)
        if (rawSymbols.length === 0 && typeof api.listWatchlist === 'function') {
          await get().loadWatchlist()
          if (isAborted()) {
            return {
              status: 'cancelled',
              completedBatches: 0,
              totalBatches: 0,
              completedSymbols: 0,
              totalSymbols: 0,
              totalSignals: 0,
              lastReportId: null
            }
          }
          rawSymbols = get().watchlistItems.map((w) => w.symbol)
        }
        if (isAborted()) {
          return {
            status: 'cancelled',
            completedBatches: 0,
            totalBatches: 0,
            completedSymbols: 0,
            totalSymbols: 0,
            totalSignals: 0,
            lastReportId: null
          }
        }
        const chunks = chunkWatchlistSymbols(rawSymbols, WATCHLIST_AUTO_BATCH_SIZE)
        if (chunks.length === 0) {
          return {
            status: 'empty',
            completedBatches: 0,
            totalBatches: 0,
            completedSymbols: 0,
            totalSymbols: 0,
            totalSignals: 0,
            lastReportId: null
          }
        }

        const totalSymbols = chunks.reduce((sum, c) => sum + c.length, 0)

        for (let i = 0; i < chunks.length; i += 1) {
          if (isAborted()) {
            return {
              status: 'cancelled',
              completedBatches,
              totalBatches: chunks.length,
              completedSymbols,
              totalSymbols,
              totalSignals,
              lastReportId
            }
          }
          const chunk = chunks[i]
          set({
            agentBatchProgress: {
              currentBatch: i + 1,
              totalBatches: chunks.length,
              completedSymbols,
              totalSymbols
            }
          })
          const res = await get().runLocalAgentAnalysis({
            provider: input.provider,
            strategyLens: input.strategyLens,
            targetMode: 'watchlist_batch',
            scope: frozenScope,
            groupScopeKey: frozenGroupScopeKey,
            asOfDate: input.asOfDate,
            includeAmounts,
            privacyRatioOnly,
            focusSymbols: chunk,
            modelOverride: input.modelOverride
          })
          if (!res) {
            saveResumableBatch(chunks.slice(i).flat(), totalSymbols)
            return {
              status: 'cancelled',
              completedBatches,
              totalBatches: chunks.length,
              completedSymbols,
              totalSymbols,
              totalSignals,
              lastReportId
            }
          }
          if (!res.ok) {
            saveResumableBatch(chunks.slice(i).flat(), totalSymbols)
            return {
              status: res.error === 'CANCELLED' ? 'cancelled' : 'error',
              completedBatches,
              totalBatches: chunks.length,
              completedSymbols,
              totalSymbols,
              totalSignals,
              lastReportId,
              errorCode: res.error,
              errorMessage: res.message
            }
          }
          completedBatches += 1
          completedSymbols += chunk.length
          totalSignals += res.data.signals.length
          lastReportId = res.data.report.id
          if (res.data.telemetry && !isSecurityBlocked(get().security)) {
            set((s) => ({
              agentStreamState: {
                ...s.agentStreamState,
                phase: 'completed',
                lastTelemetry: res.data.telemetry ?? null
              }
            }))
          }

          if (isAborted()) {
            saveResumableBatch(chunks.slice(i + 1).flat(), totalSymbols)
            return {
              status: 'cancelled',
              completedBatches,
              totalBatches: chunks.length,
              completedSymbols,
              totalSymbols,
              totalSignals,
              lastReportId
            }
          }
        }
        set({ resumableAgentBatch: null })
        return {
          status: 'completed',
          completedBatches,
          totalBatches: chunks.length,
          completedSymbols,
          totalSymbols,
          totalSignals,
          lastReportId
        }
      } finally {
        if (ctx.getActiveAgentBatchMeta()?.seq === seq) {
          ctx.clearActiveAgentBatchIfSeq(seq)
          if (!isSecurityBlocked(get().security)) {
            set({ agentBatchProgress: null })
          }
        }
      }
    },

    resumeWatchlistBatchAnalysis: async () => {
      const saved = get().resumableAgentBatch
      if (!saved || saved.remainingSymbols.length === 0) {
        return {
          status: 'completed',
          completedBatches: 0,
          totalBatches: 0,
          completedSymbols: 0,
          totalSymbols: 0,
          totalSignals: 0,
          lastReportId: null
        }
      }
      set({ resumableAgentBatch: null })
      return get().runWatchlistBatchAnalysis({
        provider: saved.provider,
        strategyLens: saved.strategyLens,
        scope: saved.scope,
        groupScopeKey: saved.groupScopeKey,
        asOfDate: saved.asOfDate,
        includeAmounts: saved.includeAmounts,
        privacyRatioOnly: saved.privacyRatioOnly,
        focusSymbols: saved.remainingSymbols,
        modelOverride: saved.modelOverride
      })
    },

    clearResumableAgentBatch: () => set({ resumableAgentBatch: null }),

    cancelLocalAgentRun: async (input) => {
      cancelActiveAgentBatch(false)
      const res = await runApi({
        method: 'cancelLocalAgentRun',
        invoke: (a) => a.cancelLocalAgentRun(input)
      })
      if (!isSecurityBlocked(get().security)) {
        set({ runningLocalAgent: false })
      }
      return res
    },

    importManualAgentResult: async (input) => {
      const { viewScope, groupScopeKey } = get()
      const res = await runApi({
        method: 'importManualAgentResult',
        invoke: (a) =>
          a.importManualAgentResult({
            ...input,
            scope: input.scope ?? viewScope,
            groupScopeKey: input.groupScopeKey ?? groupScopeKey
          }),
        onSuccess: (result) => {
          if (result.telemetry || result.multiLensSynthesis || result.crossAssetContext) {
            set((s) => ({
              ...(result.telemetry
                ? {
                    agentStreamState: {
                      ...s.agentStreamState,
                      phase: 'completed',
                      lastTelemetry: result.telemetry ?? null
                    }
                  }
                : {}),
              ...(result.multiLensSynthesis
                ? { latestMultiLensSynthesis: result.multiLensSynthesis }
                : {}),
              ...(result.crossAssetContext
                ? { crossAssetContext: result.crossAssetContext }
                : {})
            }))
          }
        }
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await Promise.all([
          get().loadResearchReports({ limit: 30 }),
          get().loadDecisionSignals({ limit: 80 }),
          get().loadDecisionSignalStats(),
          get().loadRiskExposure(),
          get().loadWatchlistNextActions()
        ])
      }
      return res
    },

    loadResearchReports: async (input) =>
      runApi({
        method: 'listResearchReports',
        invoke: (a) => a.listResearchReports(input),
        onSuccess: (researchReports) => set({ researchReports })
      }),

    deleteResearchReport: async (id) => {
      const res = await runApi({
        method: 'deleteResearchReport',
        invoke: (a) => a.deleteResearchReport({ id })
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await Promise.all([
          get().loadResearchReports({ limit: 30 }),
          get().loadDecisionSignals({ limit: 80 }),
          get().loadDecisionSignalStats()
        ])
      }
      return res
    },

    loadDecisionSignals: async (input) =>
      runApi({
        method: 'listDecisionSignals',
        invoke: (a) => a.listDecisionSignals(input),
        onSuccess: (decisionSignals) => set({ decisionSignals })
      }),

    updateDecisionSignalStatus: async (input) => {
      const res = await runApi({
        method: 'updateDecisionSignalStatus',
        invoke: (a) => a.updateDecisionSignalStatus(input)
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await Promise.all([
          get().loadDecisionSignals({ limit: 80 }),
          get().loadDecisionSignalStats()
        ])
      }
      return res
    },

    evaluateDecisionSignalOutcomes: async (input) => {
      const res = await runApi({
        method: 'evaluateDecisionSignalOutcomes',
        invoke: (a) => a.evaluateDecisionSignalOutcomes(input)
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await Promise.all([
          get().loadDecisionSignals({ limit: 80 }),
          get().loadDecisionSignalStats()
        ])
      }
      return res
    },

    loadDecisionSignalStats: async (input) =>
      runApi({
        method: 'getDecisionSignalStats',
        invoke: (a) => a.getDecisionSignalStats(input),
        onSuccess: (decisionSignalStats) => set({ decisionSignalStats })
      }),

    loadWatchlistNextActions: async () =>
      runApi({
        method: 'getWatchlistNextActions',
        invoke: (a) => a.getWatchlistNextActions(),
        onSuccess: (watchlistNextActions) => set({ watchlistNextActions })
      }),

    openAgentWorkbenchForSymbol: (symbol) => {
      if (isSecurityBlocked(get().security)) return
      set({
        pendingAgentFocusSymbol: symbol,
        marketIntelInitialTab: 'decision',
        activeView: 'intel'
      })
    },

    consumeMarketIntelInitialTab: () => set({ marketIntelInitialTab: null })
  }
}
