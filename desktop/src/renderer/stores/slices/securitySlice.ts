import { normalizeLocale } from '@shared/i18n/runtime'
import { ensureRendererLocaleLoaded } from '../../i18n/instance'
import { ALL_GROUP_SCOPE_KEY, type BootstrapState, type ColorConvention } from '@shared/types/domain'
import type { IpcResult } from '@shared/types/ipc'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import {
  acceptMonotonicSecurity,
  ACCENT_PRESET_IDS,
  applyAccentPresetToDocument,
  applyDensityModeToDocument,
  applyThemePaletteToDocument,
  applyUiZoomPct,
  createToastId,
  DEFAULT_LOCAL_UI_PREFERENCES,
  DEFAULT_OVERVIEW_MODULE_ORDER,
  DEFAULT_PINNED_MARKET_TOOLS,
  EMPTY_AGENT_STREAM_STATE,
  EMPTY_SENSITIVE_SLICE,
  isDbHealthChangedEnvelope,
  isSecurityBlocked,
  persistAccentPreset,
  persistAdvancedModules,
  persistDensityMode,
  persistExplicitThemeMode,
  persistLocalUiPreferences,
  persistSidebarCollapsed,
  persistThemePalette,
  persistUiExperienceMode,
  persistUiZoomPct,
  RESET_ASYNC_BUSY_FLAGS,
  THEME_PALETTE_DEFINITIONS,
  UI_ZOOM_PCT_OPTIONS,
  type AppStoreActions,
  type StoreSliceContext
} from './sharedTypes'

export const SECURITY_SLICE_ACTION_KEYS = [
  'runEpochGuarded',
  'bumpSnapshotRevision',
  'loadLocale',
  'setLocale',
  'bootstrap',
  'loadBackups',
  'loadLastBackupDrill',
  'runBackupSandboxDrill',
  'pickEncryptedBackupFile',
  'exportEmergencyKit',
  'verifyEmergencyKit',
  'loadSyncMirrorStatus',
  'updateSyncMirrorSettings',
  'pickSyncMirrorFolder',
  'testSyncMirrorConnection',
  'pushSyncMirrorNow',
  'pullSyncMirrorAndRestore',
  'publishMobileProjectionNow',
  'getMobilePairingPayload',
  'scanMobileDraftInbox',
  'commitMobileDraftInboxItems',
  'dismissMobileDraftInboxItem',
  'runSqliteMaintenance',
  'startLanSync',
  'stopLanSync',
  'loadLanSyncStatus',
  'handleLanDraftReceived',
  'clearLanDraftNotifications',
  'exportPortableDataBundle',
  'loadHealthCenter',
  'dismissHealthIssue',
  'restoreHealthIssue',
  'loadDataCapability',
  'runSystemDoctor',
  'openDataDoctor',
  'consumeSettingsInitialSection',
  'setActiveView',
  'setViewScope',
  'setGroupScopeKey',
  'setDisplayCurrency',
  'setThemeMode',
  'setResolvedTheme',
  'setAccentPreset',
  'setThemePalette',
  'setDensityMode',
  'updateUiPreferences',
  'resetUiPreferences',
  'setUiExperienceMode',
  'setUiZoomPct',
  'openSettingsSection',
  'setAiDrawerOpen',
  'toggleAiDrawer',
  'setAdvancedModule',
  'openMarketIntelTab',
  'setColorConvention',
  'toggleColorConvention',
  'toggleSidebar',
  'setSidebarCollapsed',
  'setIsWindowMaximized',
  'togglePrivacyBlur',
  'lockApp',
  'unlockWithPin',
  'resetCorruptedLock',
  'switchProfile',
  'resetDemoProfile',
  'loadDemoSandboxStatus',
  'enterDemoSandbox',
  'exitDemoSandbox',
  'resetDemoSandbox',
  'retryOpenDatabase',
  'restoreFromBackup',
  'openModal',
  'closeModal',
  'setExportPreviewMarkdown',
  'pushToast',
  'dismissToast',
  'handleLockStateChanged',
  'handleDbHealthChanged',
  'handlePrivacyBlurChanged'
] as const

export type SecuritySliceActions = Pick<AppStoreActions, (typeof SECURITY_SLICE_ACTION_KEYS)[number]>

export function createSecuritySlice(ctx: StoreSliceContext): SecuritySliceActions {
  const {
    set,
    get,
    apiProvider,
    seqs,
    t,
    applyLocale,
    syncClientContext,
    resetAllBusyFlagTrackers,
    beginBusyFlag,
    purgeSensitiveForLock,
    handleLockedIpcError,
    applyBootstrapGuarded,
    runEpochGuarded,
    runApi,
    cancelActiveAgentBatch
  } = ctx

  return {
    runEpochGuarded,

    bumpSnapshotRevision: () => set((s) => ({ snapshotRevision: s.snapshotRevision + 1 })),

    loadLocale: async () => {
      const api = apiProvider()
      if (typeof api?.getLocale !== 'function') return
      const seq = seqs.next('locale')
      try {
        const result = await api.getLocale()
        if (seq !== seqs.current('locale') || !result.ok) return
        await ensureRendererLocaleLoaded(result.data.resolvedLocale)
        if (seq !== seqs.current('locale')) return
        applyLocale(result.data)
      } catch {
        // Keep a usable lock/recovery screen even if a previous preload is still running.
      }
    },

    setLocale: async (preference) => {
      const api = apiProvider()
      if (typeof api?.setLocale !== 'function' || isSecurityBlocked(get().security)) return false
      const seq = seqs.next('locale')
      try {
        const result = await api.setLocale(preference)
        if (seq !== seqs.current('locale') || !result.ok) return false
        await ensureRendererLocaleLoaded(result.data.resolvedLocale)
        if (seq !== seqs.current('locale')) return false
        const changed = applyLocale(result.data)
        if (changed && get().bootstrapped && !isSecurityBlocked(get().security)) {
          // Refresh only localized projections. Do not reapply settings or change the active profile.
          if (typeof api.getBootstrapState === 'function') {
            await runEpochGuarded(
              (a) => a.getBootstrapState(),
              (boot) => {
                if (seq === seqs.current('locale')) set({ dataSources: boot.dataSources })
              }
            )
          }
          if (seq === seqs.current('locale') && get().dbHealth?.state === 'healthy') {
            await get().loadWorkbenchData()
          }
        }
        return seq === seqs.current('locale') && result.data.preference === preference
      } catch {
        return false
      }
    },

    bootstrap: async () => {
      const api = apiProvider()
      if (!api || typeof api.getBootstrapState !== 'function') {
        if (
          typeof window !== 'undefined' &&
          window.navigator?.language &&
          get().localeState.preference === 'system'
        ) {
          const systemLocale = normalizeLocale(window.navigator.language)
          await ensureRendererLocaleLoaded(systemLocale)
          applyLocale({ preference: 'system', resolvedLocale: systemLocale, systemLocale })
        }
        set({
          bootstrapped: true,
          bootstrapping: false,
          bootstrapError: 'PRELOAD_UNAVAILABLE'
        })
        return
      }
      const startEpoch = get().security.sessionEpoch
      const startPurge = ctx.getLocalPurgeSeq()
      set({ bootstrapping: true, bootstrapError: null })
      try {
        if (typeof api.getLocale === 'function') await get().loadLocale()
        let res: IpcResult<BootstrapState> | null = null
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            res = await api.getBootstrapState()
            break
          } catch {
            if (attempt === 0) {
              await new Promise((resolve) => setTimeout(resolve, 200))
              continue
            }
            set({
              bootstrapped: true,
              bootstrapping: false,
              bootstrapError: 'BOOTSTRAP_IPC_FAILED'
            })
            return
          }
        }
        if (!res) {
          set({
            bootstrapped: true,
            bootstrapping: false,
            bootstrapError: 'BOOTSTRAP_IPC_FAILED'
          })
          return
        }
        if (!res.ok) {
          if (res.error === 'LOCKED') {
            handleLockedIpcError(startEpoch)
            set({ bootstrapped: true, bootstrapping: false, bootstrapError: null })
            return
          }
          set({
            bootstrapped: true,
            bootstrapping: false,
            bootstrapError: res.error || 'BOOTSTRAP_IPC_FAILED'
          })
          return
        }
        const appliedUnlocked = applyBootstrapGuarded(res.data, startEpoch, startPurge)
        set({ bootstrapError: null })
        if (!appliedUnlocked) {
          set({ bootstrapped: true, bootstrapping: false })
          return
        }
        if (res.data.dbHealth.state === 'healthy') {
          await get().loadWorkbenchData()
          void get().loadDemoSandboxStatus()
        } else {
          await get().loadBackups()
        }
      } catch {
        set({
          bootstrapped: true,
          bootstrapping: false,
          bootstrapError: 'BOOTSTRAP_IPC_FAILED'
        })
      }
    },

    loadBackups: async () => {
      await runApi({
        method: 'listBackups',
        invoke: (a) => a.listBackups(),
        onSuccess: (backups) => set({ backups })
      })
    },

    loadLastBackupDrill: async () =>
      runApi({
        method: 'getLastBackupDrill',
        invoke: (a) => a.getLastBackupDrill(),
        onSuccess: (lastBackupDrill) => set({ lastBackupDrill })
      }),

    runBackupSandboxDrill: async (input) =>
      runApi({
        method: 'runBackupSandboxDrill',
        busyFlag: 'runningBackupDrill',
        invoke: (a) => a.runBackupSandboxDrill(input),
        onSuccess: (lastBackupDrill) => set({ lastBackupDrill })
      }),

    pickEncryptedBackupFile: async () =>
      runApi({
        method: 'pickEncryptedBackupFile',
        invoke: (a) => a.pickEncryptedBackupFile()
      }),

    exportEmergencyKit: async (input) =>
      runApi({
        method: 'exportEmergencyKit',
        invoke: (a) => a.exportEmergencyKit(input)
      }),

    verifyEmergencyKit: async (input) =>
      runApi({
        method: 'verifyEmergencyKit',
        invoke: (a) => a.verifyEmergencyKit(input)
      }),

    loadSyncMirrorStatus: async () => {
      const api = apiProvider()
      if (
        !api ||
        typeof api.getSyncMirrorStatus !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return null
      }
      const existing = ctx.getInFlightSyncStatusPromise()
      if (existing) {
        return existing
      }
      const mySeq = seqs.next('syncStatus')
      const endBusy = beginBusyFlag('loadingSyncStatus')
      const task = (async () => {
        try {
          return await runEpochGuarded(
            (a) => a.getSyncMirrorStatus(),
            (syncMirrorStatus) => set({ syncMirrorStatus })
          )
        } finally {
          if (seqs.current('syncStatus') === mySeq) {
            ctx.setInFlightSyncStatusPromise(null)
          }
          endBusy()
        }
      })()
      ctx.setInFlightSyncStatusPromise(task)
      return task
    },

    updateSyncMirrorSettings: async (input) => {
      const res = await runApi({
        method: 'updateSyncMirrorSettings',
        invoke: (a) => a.updateSyncMirrorSettings(input)
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().loadSyncMirrorStatus()
      }
      return res
    },

    pickSyncMirrorFolder: async () =>
      runApi({
        method: 'pickSyncMirrorFolder',
        invoke: (a) => a.pickSyncMirrorFolder()
      }),

    testSyncMirrorConnection: async (input) =>
      runApi({
        method: 'testSyncMirrorConnection',
        invoke: (a) => a.testSyncMirrorConnection(input)
      }),

    pushSyncMirrorNow: async (input) => {
      const api = apiProvider()
      if (
        !api ||
        typeof api.pushSyncMirrorNow !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return null
      }
      if (
        input?.forceOverwriteOnConflict === true &&
        (!input.expectedTargetIdentity?.trim() ||
          !Number.isInteger(input.expectedRevision) ||
          input.expectedRevision < 1 ||
          !/^[a-fA-F0-9]{64}$/.test(input.expectedSha256?.trim() ?? ''))
      ) {
        return {
          ok: false,
          error: 'VALIDATION_ERROR',
          message: t('shell:notice.overwrite')
        }
      }
      const startPurge = ctx.getLocalPurgeSeq()
      const endBusy = beginBusyFlag('syncingMirror')
      try {
        const res = await runEpochGuarded(
          (a) => a.pushSyncMirrorNow(input),
          () => {}
        )
        if (ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
          await get().loadSyncMirrorStatus()
        }
        return res
      } finally {
        endBusy()
      }
    },

    pullSyncMirrorAndRestore: async (input) => {
      cancelActiveAgentBatch(true)
      const api = apiProvider()
      if (
        !api ||
        typeof api.pullSyncMirrorAndRestore !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return null
      }
      const endBusy = beginBusyFlag('syncingMirror')
      try {
        const res = await api.pullSyncMirrorAndRestore(input)
        if (!res.ok) {
          if (res.error === 'LOCKED') {
            handleLockedIpcError(get().security.sessionEpoch)
          }
          return res
        }
        if (res.data.status === 'restored' && !isSecurityBlocked(get().security)) {
          await get().bootstrap()
        }
        if (!isSecurityBlocked(get().security)) {
          await get().loadSyncMirrorStatus()
        }
        return res
      } finally {
        endBusy()
      }
    },

    publishMobileProjectionNow: async (input) => {
      const res = await runApi({
        method: 'publishMobileProjectionNow',
        busyFlag: 'publishingMobileProjection',
        invoke: (a) => a.publishMobileProjectionNow(input),
        onSuccess: (lastMobileProjectionPublish) => set({ lastMobileProjectionPublish })
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().loadSyncMirrorStatus()
      }
      return res
    },

    getMobilePairingPayload: async () =>
      runApi({
        method: 'getMobilePairingPayload',
        busyFlag: 'loadingMobilePairing',
        invoke: (a) => a.getMobilePairingPayload(),
        onSuccess: (mobilePairingPayload) => set({ mobilePairingPayload })
      }),

    scanMobileDraftInbox: async (input) =>
      runApi({
        method: 'scanMobileDraftInbox',
        busyFlag: 'scanningMobileDrafts',
        invoke: (a) => a.scanMobileDraftInbox(input),
        onSuccess: (mobileDraftInbox) => set({ mobileDraftInbox })
      }),

    commitMobileDraftInboxItems: async (input) => {
      const res = await runApi({
        method: 'commitMobileDraftInboxItems',
        busyFlag: 'committingMobileDrafts',
        invoke: (a) => a.commitMobileDraftInboxItems(input),
        onSuccess: (commitRes) => {
          const ackSet = new Set(commitRes.acknowledgedDraftIds)
          const currentInbox = get().mobileDraftInbox
          if (currentInbox) {
            const remaining = currentInbox.items.filter((item) => !ackSet.has(item.draftId))
            set({
              mobileDraftInbox: {
                ...currentInbox,
                items: remaining,
                pendingCount: remaining.length
              }
            })
          }
        }
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        if (res.data.committedCount > 0) {
          await get().loadWorkbenchData()
        }
        await get().loadSyncMirrorStatus()
      }
      return res
    },

    dismissMobileDraftInboxItem: async (input) => {
      const res = await runApi({
        method: 'dismissMobileDraftInboxItem',
        invoke: (a) => a.dismissMobileDraftInboxItem(input),
        onSuccess: (dismissRes) => {
          const ackSet = new Set(dismissRes.acknowledgedDraftIds)
          const currentInbox = get().mobileDraftInbox
          if (currentInbox) {
            const remaining = currentInbox.items.filter((item) => !ackSet.has(item.draftId))
            set({
              mobileDraftInbox: {
                ...currentInbox,
                items: remaining,
                pendingCount: remaining.length
              }
            })
          }
        }
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().loadSyncMirrorStatus()
      }
      return res
    },

    runSqliteMaintenance: async () =>
      runApi({
        method: 'runSqliteMaintenance',
        busyFlag: 'runningSqliteMaintenance',
        invoke: (a) => a.runSqliteMaintenance(),
        onSuccess: (lastSqliteMaintenance) => set({ lastSqliteMaintenance })
      }),

    startLanSync: async (input) =>
      runApi({
        method: 'startLanSync',
        busyFlag: 'loadingLanSync',
        invoke: (a) => a.startLanSync(input),
        onSuccess: (lanSyncStatus) => set({ lanSyncStatus })
      }),

    stopLanSync: async () =>
      runApi({
        method: 'stopLanSync',
        busyFlag: 'loadingLanSync',
        invoke: (a) => a.stopLanSync(),
        onSuccess: (lanSyncStatus) => set({ lanSyncStatus })
      }),

    loadLanSyncStatus: async () =>
      runApi({
        method: 'getLanSyncStatus',
        busyFlag: 'loadingLanSync',
        invoke: (a) => a.getLanSyncStatus(),
        onSuccess: (lanSyncStatus) => set({ lanSyncStatus })
      }),

    handleLanDraftReceived: (event) => {
      if (isSecurityBlocked(get().security)) return
      set((s) => ({
        lanPendingDraftNotifications: [...s.lanPendingDraftNotifications.slice(-49), event],
        lanSyncStatus: s.lanSyncStatus
          ? {
              ...s.lanSyncStatus,
              draftsReceivedCount: Math.max(
                s.lanSyncStatus.draftsReceivedCount + 1,
                s.lanPendingDraftNotifications.length + 1
              )
            }
          : s.lanSyncStatus
      }))
    },

    clearLanDraftNotifications: () => set({ lanPendingDraftNotifications: [] }),

    exportPortableDataBundle: async (input) =>
      runApi({
        method: 'exportPortableDataBundle',
        busyFlag: 'exportingPortableZip',
        invoke: (a) => a.exportPortableDataBundle(input)
      }),

    loadHealthCenter: async () =>
      runApi({
        method: 'getHealthCenter',
        seqKey: 'healthCenter',
        busyFlag: 'loadingHealthCenter',
        returnNullOnStaleSeq: true,
        invoke: (a) => a.getHealthCenter(),
        onSuccess: (healthCenter) => set({ healthCenter })
      }),

    dismissHealthIssue: async (issueId) =>
      runApi({
        method: 'dismissHealthIssue',
        seqKey: 'healthCenter',
        busyFlag: 'loadingHealthCenter',
        invoke: (a) => a.dismissHealthIssue({ issueId }),
        onSuccess: (healthCenter) => set({ healthCenter })
      }),

    restoreHealthIssue: async (issueId) =>
      runApi({
        method: 'restoreHealthIssue',
        seqKey: 'healthCenter',
        busyFlag: 'loadingHealthCenter',
        invoke: (a) => a.restoreHealthIssue({ issueId }),
        onSuccess: (healthCenter) => set({ healthCenter })
      }),

    loadDataCapability: async () =>
      runApi({
        method: 'getDataCapabilityOverview',
        busyFlag: 'loadingDataCapability',
        invoke: (a) => a.getDataCapabilityOverview(),
        onSuccess: (dataCapability) => set({ dataCapability })
      }),

    runSystemDoctor: async (options) =>
      runApi({
        method: 'runSystemDoctor',
        seqKey: 'doctor',
        busyFlag: 'runningSystemDoctor',
        invoke: (a) =>
          a.runSystemDoctor({ includeNetworkProbes: options?.includeNetworkProbes ?? false }),
        onSuccess: (doctorReport) =>
          set({ doctorReport, dataCapability: doctorReport.capabilityOverview })
      }),

    openDataDoctor: () => {
      if (isSecurityBlocked(get().security)) return
      set({ settingsInitialSection: 'doctor', activeView: 'settings' })
    },

    consumeSettingsInitialSection: () => set({ settingsInitialSection: null }),

    setActiveView: (view) => set({ activeView: view }),

    setViewScope: (scope) => {
      set((state) => {
        let nextGroupKey = state.groupScopeKey
        if (scope === 'investment' && nextGroupKey !== ALL_GROUP_SCOPE_KEY) {
          const selected = state.groups.find((g) => g.id === nextGroupKey)
          if (!selected || selected.scope !== 'investment') {
            nextGroupKey = ALL_GROUP_SCOPE_KEY
          }
        }
        return { viewScope: scope, groupScopeKey: nextGroupKey }
      })
      void get().loadOverview()
      void get().loadHoldingsData()
    },

    setGroupScopeKey: (groupScopeKey) => {
      set({ groupScopeKey })
      void get().loadOverview()
      void get().loadHoldingsData()
    },

    setDisplayCurrency: async (currency) => {
      set({ displayCurrency: currency })
      const api = apiProvider()
      if (api && typeof api.updateSettings === 'function' && !isSecurityBlocked(get().security)) {
        await runEpochGuarded(
          (a) => a.updateSettings({ displayCurrency: currency }),
          (settings) => set({ settings, displayCurrency: settings.displayCurrency })
        )
      }
      void get().loadOverview()
    },

    setThemeMode: async (mode) => {
      persistExplicitThemeMode(mode)
      set({ themeMode: mode })
      const api = apiProvider()
      if (api && typeof api.updateSettings === 'function' && !isSecurityBlocked(get().security)) {
        await runEpochGuarded(
          (a) => a.updateSettings({ theme: mode }),
          (settings) => set({ settings, themeMode: settings.theme })
        )
      }
    },

    setResolvedTheme: (resolvedTheme) => set({ resolvedTheme }),

    setAccentPreset: (preset) => {
      const next = (ACCENT_PRESET_IDS as readonly string[]).includes(preset) ? preset : 'brass'
      persistAccentPreset(next)
      applyAccentPresetToDocument(next)
      set((s) => ({ accentPreset: next, preferencesRevision: s.preferencesRevision + 1 }))
    },

    setThemePalette: async (palette) => {
      const def =
        THEME_PALETTE_DEFINITIONS.find((item) => item.id === palette) ?? THEME_PALETTE_DEFINITIONS[0]
      persistThemePalette(def.id)
      applyThemePaletteToDocument(def.id)
      persistAccentPreset(def.accentPreset)
      applyAccentPresetToDocument(def.accentPreset)
      persistExplicitThemeMode(def.baseTheme)
      set((s) => ({
        themePalette: def.id,
        accentPreset: def.accentPreset,
        themeMode: def.baseTheme,
        resolvedTheme: def.baseTheme,
        preferencesRevision: s.preferencesRevision + 1
      }))
      const api = apiProvider()
      if (api && typeof api.updateSettings === 'function' && !isSecurityBlocked(get().security)) {
        await runEpochGuarded(
          (a) => a.updateSettings({ theme: def.baseTheme, themePalette: def.id }),
          (settings) => set({ settings })
        )
      }
    },

    setDensityMode: (mode) => {
      const next = mode === 'compact' ? 'compact' : 'comfortable'
      persistDensityMode(next)
      applyDensityModeToDocument(next)
      set((s) => ({ densityMode: next, preferencesRevision: s.preferencesRevision + 1 }))
      const api = apiProvider()
      if (api && typeof api.updateSettings === 'function' && !isSecurityBlocked(get().security)) {
        void runEpochGuarded(
          (a) => a.updateSettings({ densityMode: next }),
          (settings) => set({ settings })
        )
      }
    },

    updateUiPreferences: (patch) => {
      let nextPrefs = get().uiPreferences
      set((s) => {
        nextPrefs = { ...s.uiPreferences, ...patch }
        persistLocalUiPreferences(nextPrefs)
        return { uiPreferences: nextPrefs, preferencesRevision: s.preferencesRevision + 1 }
      })
      if (typeof window !== 'undefined' && window.gildstepRound5?.saveUiCustomization && !isSecurityBlocked(get().security)) {
        void window.gildstepRound5.saveUiCustomization({
          homeCardOrder: nextPrefs.overviewModuleOrder,
          hiddenHomeCards: nextPrefs.hiddenOverviewModules,
          defaultLandingRoute: nextPrefs.defaultLandingRoute,
          hideTrendCharts: nextPrefs.hideTrendCharts,
          pinnedMarketModules: nextPrefs.pinnedMarketTools,
          pinnedMarketTools: nextPrefs.pinnedMarketTools
        })
      }
      const api = apiProvider()
      if (api && typeof api.updateSettings === 'function' && !isSecurityBlocked(get().security)) {
        void runEpochGuarded(
          (a) =>
            a.updateSettings({
              allowOnlineSymbolSearch: nextPrefs.allowOnlineSymbolSearch,
              qdiiEstimateEnabled: nextPrefs.qdiiEstimateEnabled,
              quoteRefreshIntervalSec: nextPrefs.quoteRefreshIntervalSec,
              overviewModules: nextPrefs.overviewModuleOrder.filter(
                (id) => !nextPrefs.hiddenOverviewModules.includes(id)
              )
            }),
          (settings) => set({ settings })
        )
      }
    },

    resetUiPreferences: () => {
      const defaults = {
        ...DEFAULT_LOCAL_UI_PREFERENCES,
        overviewModuleOrder: [...DEFAULT_OVERVIEW_MODULE_ORDER],
        hiddenOverviewModules: [],
        pinnedMarketTools: [...DEFAULT_PINNED_MARKET_TOOLS]
      }
      persistLocalUiPreferences(defaults)
      set((s) => ({
        uiPreferences: defaults,
        preferencesRevision: s.preferencesRevision + 1
      }))
      if (typeof window !== 'undefined' && window.gildstepRound5?.saveUiCustomization && !isSecurityBlocked(get().security)) {
        void window.gildstepRound5.saveUiCustomization({
          homeCardOrder: defaults.overviewModuleOrder,
          hiddenHomeCards: defaults.hiddenOverviewModules,
          defaultLandingRoute: defaults.defaultLandingRoute,
          hideTrendCharts: defaults.hideTrendCharts,
          pinnedMarketModules: defaults.pinnedMarketTools,
          pinnedMarketTools: defaults.pinnedMarketTools
        })
      }
      const api = apiProvider()
      if (api && typeof api.updateSettings === 'function' && !isSecurityBlocked(get().security)) {
        void runEpochGuarded(
          (a) =>
            a.updateSettings({
              allowOnlineSymbolSearch: defaults.allowOnlineSymbolSearch,
              qdiiEstimateEnabled: defaults.qdiiEstimateEnabled,
              quoteRefreshIntervalSec: defaults.quoteRefreshIntervalSec,
              overviewModules: [...DEFAULT_OVERVIEW_MODULE_ORDER]
            }),
          (settings) => set({ settings })
        )
      }
    },

    setUiExperienceMode: (mode) => {
      const next = mode === 'pro' ? 'pro' : 'simple'
      persistUiExperienceMode(next)
      set({ uiExperienceMode: next })
    },

    setUiZoomPct: (pct) => {
      const next = (UI_ZOOM_PCT_OPTIONS as readonly number[]).includes(pct) ? pct : 100
      persistUiZoomPct(next)
      applyUiZoomPct(next)
      set({ uiZoomPct: next })
    },

    openSettingsSection: (section) => {
      if (isSecurityBlocked(get().security)) return
      set({ settingsInitialSection: section, activeView: 'settings' })
    },

    setAiDrawerOpen: (open) => {
      if (open && isSecurityBlocked(get().security)) return
      set({ aiDrawerOpen: open })
    },

    toggleAiDrawer: () => {
      if (isSecurityBlocked(get().security)) {
        set({ aiDrawerOpen: false })
        return
      }
      set((s) => ({ aiDrawerOpen: !s.aiDrawerOpen }))
    },

    setAdvancedModule: (key, enabled) => {
      set((s) => {
        const next = { ...s.advancedModules, [key]: Boolean(enabled) }
        persistAdvancedModules(next)
        return { advancedModules: next }
      })
    },

    openMarketIntelTab: (tab) => {
      if (isSecurityBlocked(get().security)) return
      set({ marketIntelInitialTab: tab, activeView: 'intel' })
    },

    setColorConvention: async (convention) => {
      set({ colorConvention: convention })
      const api = apiProvider()
      if (api && typeof api.updateSettings === 'function' && !isSecurityBlocked(get().security)) {
        await runEpochGuarded(
          (a) => a.updateSettings({ colorConvention: convention }),
          (settings) => set({ settings, colorConvention: settings.colorConvention })
        )
      }
    },

    toggleColorConvention: async () => {
      const next: ColorConvention =
        get().colorConvention === 'cn_red_up' ? 'intl_green_up' : 'cn_red_up'
      set({ colorConvention: next })
      const api = apiProvider()
      if (api && typeof api.updateSettings === 'function' && !isSecurityBlocked(get().security)) {
        await runEpochGuarded(
          (a) => a.updateSettings({ colorConvention: next }),
          (settings) => set({ settings, colorConvention: settings.colorConvention })
        )
      }
      get().pushToast({
        tone: 'info',
        title: next === 'cn_red_up' ? t('shell:notice.redUp') : t('shell:notice.greenUp')
      })
    },

    toggleSidebar: () =>
      set((s) => {
        const nextCollapsed = !s.sidebarCollapsed
        persistSidebarCollapsed(nextCollapsed)
        return { sidebarCollapsed: nextCollapsed }
      }),

    setSidebarCollapsed: (collapsed, options) => {
      if (options?.persist) {
        persistSidebarCollapsed(collapsed)
        const api = apiProvider()
        if (api && typeof api.updateSettings === 'function' && !isSecurityBlocked(get().security)) {
          void runEpochGuarded(
            (a) => a.updateSettings({ sidebarCollapsed: collapsed }),
            (settings) => set({ settings })
          )
        }
      }
      set({ sidebarCollapsed: collapsed })
    },
    setIsWindowMaximized: (isWindowMaximized) => set({ isWindowMaximized }),

    togglePrivacyBlur: async (next) => {
      if (isSecurityBlocked(get().security)) return
      const startEpoch = get().security.sessionEpoch
      const startPurge = ctx.getLocalPurgeSeq()
      const target = typeof next === 'boolean' ? next : !get().security.privacyBlur
      set((s) => ({ security: { ...s.security, privacyBlur: target } }))
      const api = apiProvider()
      if (api && typeof api.setPrivacyBlur === 'function') {
        try {
          const res = await api.setPrivacyBlur({ enabled: target })
          if (!res.ok) {
            if (res.error === 'LOCKED') {
              handleLockedIpcError(startEpoch)
            }
            return
          }
          const latest = get().security
          // Strictly ignore stale-epoch or post-purge responses; NEVER let setPrivacyBlur flip isLocked
          if (
            ctx.getLocalPurgeSeq() !== startPurge ||
            isSecurityBlocked(latest) ||
            res.data.sessionEpoch < latest.sessionEpoch
          ) {
            return
          }
          if (isSecurityBlocked(res.data)) {
            purgeSensitiveForLock(res.data)
            return
          }
          set((s) => ({
            security: {
              ...s.security,
              privacyBlur: res.data.privacyBlur,
              sessionEpoch: Math.max(s.security.sessionEpoch, res.data.sessionEpoch)
            }
          }))
        } catch {
          // Keep optimistic blur active
        }
      }
    },

    lockApp: async () => {
      const prev = get().security
      // Optimistically purge sensitive memory (including `settings`) WITHOUT inventing a fake epoch
      purgeSensitiveForLock({
        ...prev,
        isLocked: true,
        sessionEpoch: prev.sessionEpoch
      })
      const api = apiProvider()
      if (api && typeof api.lock === 'function') {
        try {
          const res = await api.lock()
          if (res.ok) {
            purgeSensitiveForLock(res.data)
          }
        } catch {
          // Already locked locally
        }
      }
    },

    unlockWithPin: async (pin) => {
      const api = apiProvider()
      if (!api || typeof api.verifyPin !== 'function') {
        return { ok: false, error: 'INTERNAL_ERROR', message: t('shell:notice.offline') }
      }
      const startEpoch = get().security.sessionEpoch
      const res = await api.verifyPin({ pin })
      if (res.ok) {
        const latest = get().security
        if (latest.sessionEpoch > startEpoch && res.data.sessionEpoch < latest.sessionEpoch) {
          return { ok: false, error: 'LOCKED', message: t('shell:notice.unlockAgain') }
        }
        set({
          security: {
            ...res.data,
            sessionEpoch: Math.max(latest.sessionEpoch, res.data.sessionEpoch)
          }
        })
        if (!isSecurityBlocked(res.data)) {
          await get().bootstrap()
        }
      } else {
        if (typeof api.getSecurityStatus === 'function') {
          const st = await api.getSecurityStatus()
          if (st.ok) {
            const accepted = acceptMonotonicSecurity(get().security, st.data)
            if (accepted) {
              if (isSecurityBlocked(accepted)) {
                purgeSensitiveForLock(accepted)
              } else {
                set({ security: accepted })
              }
            }
          }
        }
      }
      return res
    },

    resetCorruptedLock: async (confirmPhrase) => {
      const api = apiProvider()
      if (!api || typeof api.resetCorruptedLockConfig !== 'function') {
        return { ok: false, error: 'INTERNAL_ERROR', message: t('shell:notice.offline') }
      }
      const startEpoch = get().security.sessionEpoch
      const res = await api.resetCorruptedLockConfig({ confirmPhrase })
      if (res.ok) {
        const latest = get().security
        if (latest.sessionEpoch > startEpoch && res.data.sessionEpoch < latest.sessionEpoch) {
          return { ok: false, error: 'LOCKED', message: t('shell:notice.retryLock') }
        }
        set({
          security: {
            ...res.data,
            sessionEpoch: Math.max(latest.sessionEpoch, res.data.sessionEpoch)
          }
        })
        await get().bootstrap()
      }
      return res
    },

    switchProfile: async (profile) => {
      if (profile === 'demo') {
        get().pushToast({
          tone: 'info',
          title: t('v1:errors.demoDisabledToast')
        })
        return
      }
      cancelActiveAgentBatch(true)
      ctx.suppressActiveAgentStream()
      const api = apiProvider()
      if (!api || typeof api.switchProfile !== 'function' || isSecurityBlocked(get().security)) {
        return
      }
      const startEpoch = get().security.sessionEpoch
      const startLockPurge = ctx.getLockPurgeSeq()
      const startGen = get().ledgerGeneration
      const myTransitionSeq = ctx.nextLifecycleTransitionSeq()
      syncClientContext(get().activeProfile, startGen)

      const res = await api.switchProfile(profile)
      if (!res.ok) {
        if (res.error === 'LOCKED') {
          handleLockedIpcError(startEpoch)
          return
        }
        if (
          !isSecurityBlocked(get().security) &&
          ctx.getLockPurgeSeq() === startLockPurge &&
          ctx.getLifecycleTransitionSeq() === myTransitionSeq
        ) {
          get().pushToast({
            tone: 'danger',
            title: t('shell:notice.switchFailed'),
            description: ipcErrorText(res.error, get().localeState.resolvedLocale)
          })
        }
        return
      }
      const latest = get()
      if (
        isSecurityBlocked(latest.security) ||
        latest.security.sessionEpoch !== startEpoch ||
        ctx.getLockPurgeSeq() !== startLockPurge ||
        ctx.getLifecycleTransitionSeq() !== myTransitionSeq
      ) {
        return
      }
      const incomingGen = res.data.ledgerGeneration ?? res.data.dbHealth.ledgerGeneration
      if (typeof incomingGen === 'number' && incomingGen < latest.ledgerGeneration) {
        return
      }
      const nextGen =
        typeof incomingGen === 'number'
          ? incomingGen
          : latest.ledgerGeneration > startGen
            ? latest.ledgerGeneration
            : startGen + 1
      const alreadyPurgedByBroadcast = nextGen === latest.ledgerGeneration && nextGen > startGen
      if (!alreadyPurgedByBroadcast) {
        ctx.bumpLocalPurgeSeq()
        resetAllBusyFlagTrackers()
        set({
          ...EMPTY_SENSITIVE_SLICE,
          ...RESET_ASYNC_BUSY_FLAGS,
          agentStreamState: { ...EMPTY_AGENT_STREAM_STATE },
          groupScopeKey: ALL_GROUP_SCOPE_KEY,
          activeModal: null,
          modalPayload: null,
          aiDrawerOpen: false,
          ledgerGeneration: nextGen
        })
      } else {
        ctx.suppressActiveAgentStream()
      }
      const appliedUnlocked = applyBootstrapGuarded(
        { ...res.data, ledgerGeneration: nextGen },
        startEpoch
      )
      if (!appliedUnlocked) return
      if (res.data.dbHealth.state === 'healthy') {
        await get().loadWorkbenchData()
      }
      if (
        !isSecurityBlocked(get().security) &&
        ctx.getLifecycleTransitionSeq() === myTransitionSeq
      ) {
        get().pushToast({
          tone: 'ok',
          title: t('shell:notice.personal')
        })
      }
    },

    resetDemoProfile: async () => {
      get().pushToast({
        tone: 'info',
        title: t('v1:errors.demoRemoved')
      })
      return
    },

    loadDemoSandboxStatus: async () => {
      const api = apiProvider()
      if (!api || typeof api.getDemoSandboxStatus !== 'function' || isSecurityBlocked(get().security)) {
        return null
      }
      return runEpochGuarded(
        (a) => a.getDemoSandboxStatus(),
        (status) => set({ demoSandboxStatus: status })
      )
    },

    enterDemoSandbox: async () => {
      const api = apiProvider()
      if (!api || typeof api.enterDemoSandbox !== 'function' || isSecurityBlocked(get().security)) {
        return null
      }
      if (get().switchingDemoSandbox) return null
      const startEpoch = get().security.sessionEpoch
      const myTransitionSeq = ctx.nextLifecycleTransitionSeq()
      set({ switchingDemoSandbox: true })
      try {
        cancelActiveAgentBatch(true)
        const locale = get().localeState.resolvedLocale
        const res = await api.enterDemoSandbox({ locale })
        if (!res.ok) {
          if (res.error === 'LOCKED') {
            handleLockedIpcError(startEpoch)
            return res
          }
          get().pushToast({
            tone: 'danger',
            title: t('v14:demo.actionFailed'),
            description: ipcErrorText(res.error, locale)
          })
          return res
        }
        ctx.bumpLocalPurgeSeq()
        resetAllBusyFlagTrackers()
        const nextGen = res.data.ledgerGeneration
        set({
          ...EMPTY_SENSITIVE_SLICE,
          ...RESET_ASYNC_BUSY_FLAGS,
          agentStreamState: { ...EMPTY_AGENT_STREAM_STATE },
          groupScopeKey: ALL_GROUP_SCOPE_KEY,
          activeModal: null,
          modalPayload: null,
          aiDrawerOpen: false,
          activeProfile: res.data.status.profile,
          ledgerGeneration: nextGen,
          demoSandboxStatus: res.data.status
        })
        syncClientContext(res.data.status.profile, nextGen)
        if (typeof api.getBootstrapState === 'function') {
          const bootRes = await api.getBootstrapState()
          if (bootRes.ok && ctx.getLifecycleTransitionSeq() === myTransitionSeq) {
            const unlocked = applyBootstrapGuarded(
              { ...bootRes.data, ledgerGeneration: nextGen },
              startEpoch
            )
            if (unlocked && bootRes.data.dbHealth.state === 'healthy') {
              await get().loadWorkbenchData()
            }
          }
        }
        if (!isSecurityBlocked(get().security) && ctx.getLifecycleTransitionSeq() === myTransitionSeq) {
          get().pushToast({ tone: 'ok', title: t('v14:demo.enterSuccessToast') })
        }
        return res
      } finally {
        set({ switchingDemoSandbox: false })
      }
    },

    exitDemoSandbox: async () => {
      const api = apiProvider()
      if (!api || typeof api.exitDemoSandbox !== 'function' || isSecurityBlocked(get().security)) {
        return null
      }
      if (get().switchingDemoSandbox) return null
      const startEpoch = get().security.sessionEpoch
      const myTransitionSeq = ctx.nextLifecycleTransitionSeq()
      set({ switchingDemoSandbox: true })
      try {
        cancelActiveAgentBatch(true)
        const locale = get().localeState.resolvedLocale
        const res = await api.exitDemoSandbox()
        if (!res.ok) {
          if (res.error === 'LOCKED') {
            handleLockedIpcError(startEpoch)
            return res
          }
          get().pushToast({
            tone: 'danger',
            title: t('v14:demo.actionFailed'),
            description: ipcErrorText(res.error, locale)
          })
          return res
        }
        ctx.bumpLocalPurgeSeq()
        resetAllBusyFlagTrackers()
        const nextGen = res.data.ledgerGeneration
        set({
          ...EMPTY_SENSITIVE_SLICE,
          ...RESET_ASYNC_BUSY_FLAGS,
          agentStreamState: { ...EMPTY_AGENT_STREAM_STATE },
          groupScopeKey: ALL_GROUP_SCOPE_KEY,
          activeModal: null,
          modalPayload: null,
          aiDrawerOpen: false,
          activeProfile: res.data.status.profile,
          ledgerGeneration: nextGen,
          demoSandboxStatus: res.data.status
        })
        syncClientContext(res.data.status.profile, nextGen)
        if (typeof api.getBootstrapState === 'function') {
          const bootRes = await api.getBootstrapState()
          if (bootRes.ok && ctx.getLifecycleTransitionSeq() === myTransitionSeq) {
            const unlocked = applyBootstrapGuarded(
              { ...bootRes.data, ledgerGeneration: nextGen },
              startEpoch
            )
            if (unlocked && bootRes.data.dbHealth.state === 'healthy') {
              await get().loadWorkbenchData()
            }
          }
        }
        if (!isSecurityBlocked(get().security) && ctx.getLifecycleTransitionSeq() === myTransitionSeq) {
          get().pushToast({ tone: 'ok', title: t('v14:demo.exitSuccessToast') })
        }
        return res
      } finally {
        set({ switchingDemoSandbox: false })
      }
    },

    resetDemoSandbox: async () => {
      const api = apiProvider()
      if (!api || typeof api.resetDemoSandbox !== 'function' || isSecurityBlocked(get().security)) {
        return null
      }
      if (get().switchingDemoSandbox) return null
      const startEpoch = get().security.sessionEpoch
      const myTransitionSeq = ctx.nextLifecycleTransitionSeq()
      set({ switchingDemoSandbox: true })
      try {
        cancelActiveAgentBatch(true)
        const locale = get().localeState.resolvedLocale
        const res = await api.resetDemoSandbox({ locale })
        if (!res.ok) {
          if (res.error === 'LOCKED') {
            handleLockedIpcError(startEpoch)
            return res
          }
          get().pushToast({
            tone: 'danger',
            title: t('v14:demo.actionFailed'),
            description: ipcErrorText(res.error, locale)
          })
          return res
        }
        ctx.bumpLocalPurgeSeq()
        resetAllBusyFlagTrackers()
        const nextGen = res.data.ledgerGeneration
        set({
          ...EMPTY_SENSITIVE_SLICE,
          ...RESET_ASYNC_BUSY_FLAGS,
          agentStreamState: { ...EMPTY_AGENT_STREAM_STATE },
          groupScopeKey: ALL_GROUP_SCOPE_KEY,
          activeModal: null,
          modalPayload: null,
          aiDrawerOpen: false,
          activeProfile: res.data.status.profile,
          ledgerGeneration: nextGen,
          demoSandboxStatus: res.data.status
        })
        syncClientContext(res.data.status.profile, nextGen)
        if (typeof api.getBootstrapState === 'function') {
          const bootRes = await api.getBootstrapState()
          if (bootRes.ok && ctx.getLifecycleTransitionSeq() === myTransitionSeq) {
            const unlocked = applyBootstrapGuarded(
              { ...bootRes.data, ledgerGeneration: nextGen },
              startEpoch
            )
            if (unlocked && bootRes.data.dbHealth.state === 'healthy') {
              await get().loadWorkbenchData()
            }
          }
        }
        if (!isSecurityBlocked(get().security) && ctx.getLifecycleTransitionSeq() === myTransitionSeq) {
          get().pushToast({ tone: 'ok', title: t('v14:demo.resetSuccessToast') })
        }
        return res
      } finally {
        set({ switchingDemoSandbox: false })
      }
    },

    retryOpenDatabase: async () => {
      const api = apiProvider()
      if (
        !api ||
        typeof api.retryOpenDatabase !== 'function' ||
        isSecurityBlocked(get().security)
      ) {
        return
      }
      const startEpoch = get().security.sessionEpoch
      const startLockPurge = ctx.getLockPurgeSeq()
      const myTransitionSeq = ctx.nextLifecycleTransitionSeq()
      syncClientContext(get().activeProfile, get().ledgerGeneration)

      const res = await api.retryOpenDatabase()
      if (!res.ok) {
        if (res.error === 'LOCKED') {
          handleLockedIpcError(startEpoch)
          return
        }
        if (
          !isSecurityBlocked(get().security) &&
          ctx.getLockPurgeSeq() === startLockPurge &&
          ctx.getLifecycleTransitionSeq() === myTransitionSeq
        ) {
          get().pushToast({
            tone: 'danger',
            title: t('shell:notice.reopenFailed'),
            description: ipcErrorText(res.error, get().localeState.resolvedLocale)
          })
        }
        return
      }
      const latest = get()
      if (
        isSecurityBlocked(latest.security) ||
        latest.security.sessionEpoch !== startEpoch ||
        ctx.getLockPurgeSeq() !== startLockPurge ||
        ctx.getLifecycleTransitionSeq() !== myTransitionSeq
      ) {
        return
      }
      const appliedUnlocked = applyBootstrapGuarded(res.data, startEpoch)
      if (!appliedUnlocked) return
      if (res.data.dbHealth.state === 'healthy') {
        await get().loadWorkbenchData()
        if (
          !isSecurityBlocked(get().security) &&
          ctx.getLifecycleTransitionSeq() === myTransitionSeq
        ) {
          get().pushToast({ tone: 'ok', title: t('shell:notice.reopened') })
        }
      }
    },

    restoreFromBackup: async (filePath, passphrase) => {
      cancelActiveAgentBatch(true)
      ctx.suppressActiveAgentStream()
      const api = apiProvider()
      if (!api || typeof api.restoreFromBackupFile !== 'function') {
        return { ok: false, error: 'INTERNAL_ERROR', message: t('shell:notice.offline') }
      }
      if (isSecurityBlocked(get().security)) {
        return { ok: false, error: 'LOCKED', message: t('shell:notice.locked') }
      }
      const startEpoch = get().security.sessionEpoch
      const startLockPurge = ctx.getLockPurgeSeq()
      const startGen = get().ledgerGeneration
      const myTransitionSeq = ctx.nextLifecycleTransitionSeq()
      syncClientContext(get().activeProfile, startGen)

      const res = await api.restoreFromBackupFile({ filePath, passphrase })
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
        ctx.getLifecycleTransitionSeq() !== myTransitionSeq
      ) {
        return { ok: false, error: 'LOCKED', message: t('shell:notice.restoreLocked') }
      }
      const incomingGen = res.data.ledgerGeneration ?? res.data.dbHealth.ledgerGeneration
      if (typeof incomingGen === 'number' && incomingGen < latest.ledgerGeneration) {
        return { ok: false, error: 'STALE_GENERATION', message: t('shell:notice.changed') }
      }
      const nextGen =
        typeof incomingGen === 'number'
          ? incomingGen
          : latest.ledgerGeneration > startGen
            ? latest.ledgerGeneration
            : startGen + 1
      const alreadyPurgedByBroadcast = nextGen === latest.ledgerGeneration && nextGen > startGen
      if (!alreadyPurgedByBroadcast) {
        ctx.bumpLocalPurgeSeq()
        resetAllBusyFlagTrackers()
        set({
          ...EMPTY_SENSITIVE_SLICE,
          ...RESET_ASYNC_BUSY_FLAGS,
          agentStreamState: { ...EMPTY_AGENT_STREAM_STATE },
          activeModal: null,
          modalPayload: null,
          aiDrawerOpen: false,
          ledgerGeneration: nextGen
        })
      } else {
        ctx.suppressActiveAgentStream()
      }
      const appliedUnlocked = applyBootstrapGuarded(
        { ...res.data, ledgerGeneration: nextGen },
        startEpoch
      )
      if (!appliedUnlocked) {
        return { ok: false, error: 'LOCKED', message: t('shell:notice.locked') }
      }
      if (res.data.dbHealth.state === 'healthy') {
        await get().loadWorkbenchData()
      }
      if (
        !isSecurityBlocked(get().security) &&
        ctx.getLifecycleTransitionSeq() === myTransitionSeq
      ) {
        get().pushToast({ tone: 'ok', title: t('shell:notice.restored') })
      }
      return res
    },

    openModal: (modal, payload = null) => {
      if (isSecurityBlocked(get().security)) return
      set({ activeModal: modal, modalPayload: payload })
    },

    closeModal: () => set({ activeModal: null, modalPayload: null, transactionPrefill: null }),

    setExportPreviewMarkdown: (markdown) => {
      if (isSecurityBlocked(get().security)) return
      set({ exportPreviewMarkdown: markdown })
    },

    pushToast: (toast) => {
      const id = createToastId()
      const durationMs = toast.durationMs ?? (toast.onAction ? 5500 : undefined)
      set((s) => ({
        toasts: [
          ...s.toasts.slice(-4),
          { ...toast, ...(durationMs !== undefined ? { durationMs } : {}), id }
        ]
      }))
      return id
    },

    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((item) => item.id !== id) })),

    handleLockStateChanged: (status) => {
      const current = get().security
      if (status.sessionEpoch < current.sessionEpoch) {
        return
      }
      if (isSecurityBlocked(status)) {
        purgeSensitiveForLock(status)
        return
      }
      const accepted = acceptMonotonicSecurity(current, status)
      if (accepted) {
        set({ security: accepted })
      }
    },

    handleDbHealthChanged: (payload) => {
      const dbHealth = isDbHealthChangedEnvelope(payload) ? payload.dbHealth : payload
      const incomingGen = isDbHealthChangedEnvelope(payload)
        ? payload.ledgerGeneration
        : payload.ledgerGeneration
      const incomingProfile = isDbHealthChangedEnvelope(payload)
        ? payload.profile
        : dbHealth.profile

      const currentGen = get().ledgerGeneration
      if (typeof incomingGen === 'number' && incomingGen < currentGen) {
        return
      }

      const generationAdvanced = typeof incomingGen === 'number' && incomingGen > currentGen
      const profileChanged = incomingProfile !== get().activeProfile
      if (generationAdvanced || profileChanged) {
        cancelActiveAgentBatch(true)
        ctx.suppressActiveAgentStream()
      }
      const nextGen = generationAdvanced ? incomingGen : currentGen
      if (generationAdvanced || profileChanged) {
        ctx.bumpLocalPurgeSeq()
        resetAllBusyFlagTrackers()
        set({
          ...(generationAdvanced ? EMPTY_SENSITIVE_SLICE : {}),
          ...RESET_ASYNC_BUSY_FLAGS,
          agentStreamState: { ...EMPTY_AGENT_STREAM_STATE },
          dbHealth,
          activeProfile: incomingProfile,
          ledgerGeneration: nextGen,
          ...(generationAdvanced
            ? {
                activeModal: null,
                modalPayload: null,
                aiDrawerOpen: false,
                groupScopeKey: ALL_GROUP_SCOPE_KEY
              }
            : {})
        })
      } else {
        set({ dbHealth, activeProfile: incomingProfile })
      }
      syncClientContext(incomingProfile, nextGen)

      if (dbHealth.state !== 'healthy' && !isSecurityBlocked(get().security)) {
        void get().loadBackups()
      }
    },

    handlePrivacyBlurChanged: (enabled) => {
      set((s) => ({ security: { ...s.security, privacyBlur: enabled } }))
    }
  }
}
