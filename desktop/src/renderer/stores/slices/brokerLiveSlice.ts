import type {
  BrokerOrderIntentInput,
  RequestLiveTradeApprovalInput
} from '@shared/types/domain'
import {
  isSecurityBlocked,
  type AppStoreActions,
  type StoreSliceContext
} from './sharedTypes'

export const BROKER_LIVE_SLICE_ACTION_KEYS = [
  'getBrokerLiveConfig',
  'updateIbkrGatewayConfig',
  'testIbkrGatewayConnection',
  'tickleIbkrGateway',
  'getBrokerLiveSnapshot',
  'getBrokerLiveQuotes',
  'getBrokerOptionChain',
  'previewBrokerOrderWhatIf',
  'requestLiveTradeApproval',
  'resolveLiveTradeApproval',
  'listPendingTradeApprovals',
  'listPendingIbkrReplies',
  'resolveIbkrOrderReply',
  'setPendingIbkrReplies',
  'getBrokerReadableScopes',
  'updateBrokerReadableScopes',
  'fetchBrokerReadableFeed',
  'listBrokerLiveAudit',
  'pushPendingTradeApproval',
  'clearBrokerOrderWhatIfPreview',
  'clearBrokerOptionChain'
] as const

export type BrokerLiveSliceActions = Pick<
  AppStoreActions,
  (typeof BROKER_LIVE_SLICE_ACTION_KEYS)[number]
>

function isWrappedApprovalInput(
  input: RequestLiveTradeApprovalInput | BrokerOrderIntentInput
): input is RequestLiveTradeApprovalInput {
  return 'intent' in input && typeof input.intent === 'object' && input.intent !== null
}

export function createBrokerLiveSlice(ctx: StoreSliceContext): BrokerLiveSliceActions {
  const { set, get, seqs, runApi } = ctx
  let previewGeneration = 0
  const invalidateConnection = () => {
    previewGeneration++
    seqs.bump('brokerLiveSnapshot')
    set({
      brokerLiveSnapshot: null, brokerOrderWhatIfPreview: null,
      loadingBrokerLiveSnapshot: false, pendingTradeApprovals: [], pendingIbkrReplies: [],
      brokerReadableFeedByProvider: {}, brokerLiveQuotes: {}, brokerOptionChain: null
    })
  }

  return {
    getBrokerLiveConfig: async () =>
      runApi({
        method: 'getBrokerLiveConfig',
        seqKey: 'brokerLiveConfig',
        busyFlag: 'loadingBrokerLiveConfig',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.getBrokerLiveConfig(),
        onSuccess: (brokerLiveConfig) => set({
          brokerLiveConfig,
          brokerLiveError: null,
          ...(brokerLiveConfig.readOnlyLock ? { pendingTradeApprovals: [], pendingIbkrReplies: [] } : {})
        })
      }),

    updateIbkrGatewayConfig: async (input) => {
      const res = await runApi({
        method: 'updateIbkrGatewayConfig',
        busyFlag: 'loadingBrokerLiveConfig',
        invoke: (a) => a.updateIbkrGatewayConfig(input),
        onSuccess: (brokerLiveConfig) => {
          seqs.bump('brokerLiveConfig')
          invalidateConnection()
          set({ brokerLiveConfig, brokerLiveError: null })
        }
      })
      if (res && !res.ok) {
        set({ brokerLiveError: res.message })
      }
      return res
    },

    testIbkrGatewayConnection: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'testIbkrGatewayConnection',
        busyFlag: 'loadingBrokerLiveConfig',
        invoke: (a) => a.testIbkrGatewayConnection(input)
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().getBrokerLiveConfig()
      } else if (res && !res.ok) {
        set({ brokerLiveError: res.message })
      }
      return res
    },

    tickleIbkrGateway: async () => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'tickleIbkrGateway',
        busyFlag: 'loadingBrokerLiveConfig',
        invoke: (a) => a.tickleIbkrGateway()
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().getBrokerLiveConfig()
      }
      return res
    },

    getBrokerLiveSnapshot: async (input) => {
      const res = await runApi({
        method: 'getBrokerLiveSnapshot',
        seqKey: 'brokerLiveSnapshot',
        busyFlag: 'loadingBrokerLiveSnapshot',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.getBrokerLiveSnapshot(input),
        onSuccess: (brokerLiveSnapshot) => set({ brokerLiveSnapshot, brokerLiveError: null })
      })
      if (res && !res.ok) {
        set({ brokerLiveError: res.message })
      }
      return res
    },

    getBrokerLiveQuotes: async (input) =>
      runApi({
        method: 'getBrokerLiveQuotes',
        busyFlag: 'loadingBrokerLiveQuotes',
        invoke: (a) => a.getBrokerLiveQuotes(input),
        onSuccess: (quotes) =>
          set((s) => {
            const next = { ...s.brokerLiveQuotes }
            for (const q of quotes) {
              const k = `${q.provider}:${q.symbol.toUpperCase()}`
              delete next[k]
              next[k] = q
            }
            const keys = Object.keys(next)
            if (keys.length > 120) {
              for (const oldKey of keys.slice(0, keys.length - 120)) {
                delete next[oldKey]
              }
            }
            return { brokerLiveQuotes: next, brokerLiveError: null }
          })
      }),

    getBrokerOptionChain: async (input) =>
      runApi({
        method: 'getBrokerOptionChain',
        seqKey: 'brokerOptionChain',
        busyFlag: 'loadingBrokerOptionChain',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.getBrokerOptionChain(input),
        onSuccess: (brokerOptionChain) => set({ brokerOptionChain, brokerLiveError: null })
      }),

    previewBrokerOrderWhatIf: async (input) => {
      const generation = ++previewGeneration
      const res = await runApi({
        method: 'previewBrokerOrderWhatIf',
        busyFlag: 'previewingBrokerOrder',
        invoke: (a) => a.previewBrokerOrderWhatIf(input),
        onSuccess: (brokerOrderWhatIfPreview) => {
          if (previewGeneration === generation) set({ brokerOrderWhatIfPreview, brokerLiveError: null })
        }
      })
      if (res && !res.ok) {
        set({ brokerLiveError: res.message })
      }
      return res
    },

    requestLiveTradeApproval: async (input, source) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const generation = ++previewGeneration
      const payload: RequestLiveTradeApprovalInput = isWrappedApprovalInput(input)
        ? {
            intent: input.intent,
            source: input.source ?? source ?? 'ui'
          }
        : {
            intent: input,
            source: source ?? 'ui'
          }

      const res = await runApi({
        method: 'requestLiveTradeApproval',
        busyFlag: 'submittingBrokerTradeApproval',
        invoke: (a) => a.requestLiveTradeApproval(payload),
        onSuccess: (receipt) => {
          if (generation === previewGeneration && receipt.intent.action !== 'CANCEL') {
            set({ brokerOrderWhatIfPreview: receipt.preview, brokerLiveError: null })
          }
        }
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().listPendingTradeApprovals()
      } else if (res && !res.ok) {
        set({ brokerLiveError: res.message })
      }
      return res
    },

    resolveLiveTradeApproval: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'resolveLiveTradeApproval',
        busyFlag: 'resolvingBrokerTradeApproval',
        invoke: (a) => a.resolveLiveTradeApproval(input),
        onSuccess: (receipt) =>
          set((s) => ({
            lastTradeExecutionReceipt: receipt,
            pendingTradeApprovals: s.pendingTradeApprovals.filter(
              (item) => item.approvalId !== receipt.approvalId
            ),
            brokerLiveError: null
          }))
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().listBrokerLiveAudit()
        if (res.data.status === 'unverified_reconcile_required') void get().getBrokerLiveConfig()
        if (
          res.data.status === 'unverified_reconcile_required' ||
          res.data.status === 'approved_executed' ||
          res.data.status === 'approved_cancel_requested' ||
          res.data.status === 'approved_demo_simulated'
        ) {
          void get().getBrokerLiveSnapshot()
        }
        if (res.data.status === 'confirmation_required' || res.data.replyId) {
          void get().listPendingIbkrReplies()
        }
      } else if (res && !res.ok) {
        set({ brokerLiveError: res.message })
        if (ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
          void get().listPendingTradeApprovals()
        }
      }
      return res
    },

    listPendingTradeApprovals: async () =>
      runApi({
        method: 'listPendingTradeApprovals',
        invoke: (a) => a.listPendingTradeApprovals(),
        onSuccess: (pendingTradeApprovals) => set({ pendingTradeApprovals })
      }),

    listPendingIbkrReplies: async () =>
      runApi({
        method: 'listPendingIbkrReplies',
        invoke: (a) => a.listPendingIbkrReplies(),
        onSuccess: (pendingIbkrReplies) => set({ pendingIbkrReplies })
      }),

    resolveIbkrOrderReply: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'resolveIbkrOrderReply',
        busyFlag: 'resolvingBrokerTradeApproval',
        invoke: (a) => a.resolveIbkrOrderReply(input),
        onSuccess: (receipt) =>
          set((s) => ({
            lastTradeExecutionReceipt: receipt,
            pendingIbkrReplies: s.pendingIbkrReplies.filter(
              (item) => !(item.approvalId === input.approvalId && item.replyId === input.replyId)
            ),
            brokerLiveError: null
          }))
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().listBrokerLiveAudit()
        void get().listPendingIbkrReplies()
        if (res.data.status === 'unverified_reconcile_required') void get().getBrokerLiveConfig()
        if (
          res.data.status === 'unverified_reconcile_required' ||
          res.data.status === 'approved_executed' ||
          res.data.status === 'approved_cancel_requested'
        ) {
          void get().getBrokerLiveSnapshot()
        }
      } else if (res && !res.ok) {
        set({ brokerLiveError: res.message })
      }
      return res
    },

    setPendingIbkrReplies: (replies) => {
      if (isSecurityBlocked(get().security)) {
        set({ pendingIbkrReplies: [] })
        return
      }
      set({ pendingIbkrReplies: replies })
    },

    getBrokerReadableScopes: async () =>
      runApi({
        method: 'getBrokerReadableScopes',
        invoke: (a) => a.getBrokerReadableScopes(),
        onSuccess: (brokerReadableScopes) => set({ brokerReadableScopes })
      }),

    updateBrokerReadableScopes: async (input) =>
      runApi({
        method: 'updateBrokerReadableScopes',
        invoke: (a) => a.updateBrokerReadableScopes(input),
        onSuccess: (brokerReadableScopes) => {
          invalidateConnection()
          set({ brokerReadableScopes })
        }
      }),

    fetchBrokerReadableFeed: async (input) =>
      runApi({
        method: 'fetchBrokerReadableFeed',
        invoke: (a) => a.fetchBrokerReadableFeed(input),
        onSuccess: (feed) =>
          set((s) => ({
            brokerReadableFeedByProvider: {
              ...s.brokerReadableFeedByProvider,
              [feed.provider]: feed
            }
          }))
      }),

    listBrokerLiveAudit: async (input) =>
      runApi({
        method: 'listBrokerLiveAudit',
        invoke: (a) => a.listBrokerLiveAudit(input),
        onSuccess: (brokerLiveAudit) => set({ brokerLiveAudit })
      }),

    pushPendingTradeApproval: (approval) => {
      if (isSecurityBlocked(get().security)) return
      set((s) => {
        const remaining = s.pendingTradeApprovals.filter(
          (item) => item.approvalId !== approval.approvalId
        )
        return {
          pendingTradeApprovals: [approval, ...remaining]
        }
      })
    },

    clearBrokerOrderWhatIfPreview: () => {
      previewGeneration++
      set({ brokerOrderWhatIfPreview: null })
    },

    clearBrokerOptionChain: () => {
      seqs.bump('brokerOptionChain')
      set({ brokerOptionChain: null })
    }
  }
}
