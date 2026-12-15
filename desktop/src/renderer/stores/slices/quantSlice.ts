import { ipcErrorText } from '../../i18n/ipcErrorText'
import { isSecurityBlocked, type AppStoreActions, type StoreSliceContext } from './sharedTypes'

export const QUANT_SLICE_ACTION_KEYS = [
  'runQuantScreener',
  'runEtfRotation',
  'runQuantBacktest',
  'runCustomStrategyBacktest',
  'loadInstrumentStrategies',
  'loadStrategyCalibration',
  'runScreeningFunnel',
  'prewarmFunnelUniverse',
  'loadCustomStrategies',
  'importCustomStrategies',
  'deleteCustomStrategy',
  'exportCustomStrategies',
  'simulateTaxonomyRebalance'
] as const

export type QuantSliceActions = Pick<AppStoreActions, (typeof QUANT_SLICE_ACTION_KEYS)[number]>

export function createQuantSlice(ctx: StoreSliceContext): QuantSliceActions {
  const { set, get, apiProvider, seqs, runEpochGuarded, runApi } = ctx

  return {
    runQuantScreener: async (input) =>
      runApi({
        method: 'screenQuantUniverse',
        busyFlag: 'runningQuantScreener',
        invoke: (a) => a.screenQuantUniverse(input),
        onSuccess: (quantScreener) => set({ quantScreener })
      }),

    runEtfRotation: async (input) =>
      runApi({
        method: 'computeEtfRotation',
        busyFlag: 'runningEtfRotation',
        invoke: (a) => a.computeEtfRotation(input),
        onSuccess: (etfRotation) => set({ etfRotation })
      }),

    runQuantBacktest: async (input) =>
      runApi({
        method: 'runQuantBacktest',
        busyFlag: 'runningQuantBacktest',
        invoke: (a) => a.runQuantBacktest(input),
        onSuccess: (quantBacktest) => set({ quantBacktest })
      }),

    runCustomStrategyBacktest: async (input) => {
      const api = apiProvider()
      if (
        !api ||
        typeof api.runCustomStrategyBacktest !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return null
      }
      const startPurge = ctx.getLocalPurgeSeq()
      const startLocale = get().localeState.resolvedLocale
      const reqSeq = seqs.next('customStrategyBacktest')
      const endBusy = ctx.beginBusyFlag('runningCustomStrategyBacktest')
      set({ customStrategyBacktestError: null })
      try {
        const res = await runEpochGuarded(
          (a) => a.runCustomStrategyBacktest(input),
          (customStrategyBacktest) => {
            if (
              seqs.current('customStrategyBacktest') !== reqSeq ||
              ctx.getLocalPurgeSeq() !== startPurge ||
              get().localeState.resolvedLocale !== startLocale
            ) {
              return
            }
            set({ customStrategyBacktest, customStrategyBacktestError: null })
          }
        )
        if (
          seqs.current('customStrategyBacktest') !== reqSeq ||
          ctx.getLocalPurgeSeq() !== startPurge
        ) {
          return null
        }
        if (res && !res.ok && res.error !== 'LOCKED' && !isSecurityBlocked(get().security)) {
          set({
            customStrategyBacktestError:
              res.message || ipcErrorText(res.error, get().localeState.resolvedLocale)
          })
        }
        return res
      } finally {
        endBusy()
      }
    },

    loadInstrumentStrategies: async (input) =>
      runApi({
        method: 'evaluateInstrumentStrategies',
        seqKey: 'strategies',
        busyFlag: 'loadingStrategies',
        invoke: (a) => a.evaluateInstrumentStrategies(input),
        onSuccess: (instrumentStrategies) => set({ instrumentStrategies })
      }),

    loadStrategyCalibration: async () =>
      runApi({
        method: 'getStrategyCalibrationAndReassess',
        seqKey: 'strategyCalibration',
        busyFlag: 'loadingStrategies',
        invoke: (a) => a.getStrategyCalibrationAndReassess(),
        onSuccess: (strategyCalibration) => set({ strategyCalibration })
      }),

    runScreeningFunnel: async (input) =>
      runApi({
        method: 'runScreeningFunnel',
        seqKey: 'screeningFunnel',
        busyFlag: 'loadingScreeningFunnel',
        invoke: (a) => a.runScreeningFunnel(input),
        onSuccess: (screeningFunnelResult) => set({ screeningFunnelResult })
      }),

    prewarmFunnelUniverse: async (input) => {
      const api = apiProvider()
      if (
        !api ||
        typeof api.prewarmFunnelUniverse !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return null
      }
      const startPurge = ctx.getLocalPurgeSeq()
      set((s) => ({
        funnelPrewarmState: {
          ...s.funnelPrewarmState,
          loading: true,
          error: null
        }
      }))
      try {
        const res = await runEpochGuarded(
          (a) => a.prewarmFunnelUniverse(input),
          (lastResult) => {
            set({
              funnelPrewarmState: {
                loading: false,
                lastResult,
                error: null
              }
            })
          }
        )
        if (ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
          if (!res) {
            set((s) => ({
              funnelPrewarmState: {
                ...s.funnelPrewarmState,
                loading: false
              }
            }))
          } else if (!res.ok) {
            set((s) => ({
              funnelPrewarmState: {
                ...s.funnelPrewarmState,
                loading: false,
                error: res.message || ipcErrorText(res.error, get().localeState.resolvedLocale)
              }
            }))
          }
        }
        return res
      } finally {
        if (ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
          set((s) =>
            s.funnelPrewarmState.loading
              ? { funnelPrewarmState: { ...s.funnelPrewarmState, loading: false } }
              : {}
          )
        }
      }
    },

    loadCustomStrategies: async () =>
      runApi({
        method: 'listCustomStrategies',
        seqKey: 'customStrategies',
        invoke: (a) => a.listCustomStrategies(),
        onSuccess: (customStrategies) => set({ customStrategies })
      }),

    importCustomStrategies: async (rawText, replaceExisting) =>
      runApi({
        method: 'importCustomStrategies',
        invoke: (a) => a.importCustomStrategies({ rawText, replaceExisting }),
        onSuccess: (imported) => {
          seqs.bump('customStrategies')
          const builtinCount = Math.max(
            0,
            imported.mergedStrategies.filter((item) => item.source === 'builtin').length
          )
          set({
            customStrategies: {
              builtinCount,
              customCount: imported.totalCustomCount,
              customStrategies: imported.customStrategies,
              mergedStrategies: imported.mergedStrategies
            }
          })
        }
      }),

    deleteCustomStrategy: async (strategyId) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'deleteCustomStrategy',
        invoke: (a) => a.deleteCustomStrategy({ strategyId })
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await get().loadCustomStrategies()
      }
      return res
    },

    exportCustomStrategies: async (format = 'json', strategyIds) =>
      runApi({
        method: 'exportCustomStrategies',
        invoke: (a) => a.exportCustomStrategies({ format, strategyIds })
      }),

    simulateTaxonomyRebalance: async (input) =>
      runApi({
        method: 'simulateTaxonomyRebalance',
        invoke: (a) => a.simulateTaxonomyRebalance(input)
      })
  }
}
