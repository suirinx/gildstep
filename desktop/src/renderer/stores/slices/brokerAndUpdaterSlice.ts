import {
  DEFAULT_FIRSTRADE_WATCHER_STATUS,
  DEFAULT_SCHWAB_LISTENER_STATUS,
  isSecurityBlocked,
  type AppStoreActions,
  type StoreSliceContext
} from './sharedTypes'

export const BROKER_AND_UPDATER_SLICE_ACTION_KEYS = [
  'openBrokerSyncSection',
  'consumeBrokerSyncInitialProvider',
  'loadBrokerSyncStatus',
  'updateBrokerSyncConfig',
  'pickBrokerDropFolder',
  'fetchBrokerSyncPreview',
  'commitBrokerSyncPreview',
  'clearBrokerSyncPreview',
  'buildSchwabAuthUrl',
  'loadBrokerWatcherStatus',
  'startSchwabListener',
  'stopSchwabListener',
  'setFirstradeWatcher',
  'handleBrokerDropFolderEvent',
  'handleSchwabCallbackEvent',
  'dismissDropFolderEvent',
  'clearSchwabCallbackEvent',
  'loadReconciliationStatus',
  'setReconciliationLock',
  'deleteReconciliationLock',
  'loadAppUpdateState',
  'setAppUpdateSettings',
  'downloadAppUpdate',
  'installAppUpdate',
  'dismissUpdateBanner',
  'checkGithubUpdate',
  'openGithubReleaseUrl',
  'loadMcpStatus',
  'updateMcpSettings',
  'rotateMcpToken',
  'loadMcpPendingApprovals',
  'resolveMcpApproval',
  'loadMcpActionAudit',
  'pushMcpApprovalRequest'
] as const

export type BrokerAndUpdaterSliceActions = Pick<
  AppStoreActions,
  (typeof BROKER_AND_UPDATER_SLICE_ACTION_KEYS)[number]
>

export function createBrokerAndUpdaterSlice(
  ctx: StoreSliceContext
): BrokerAndUpdaterSliceActions {
  const { set, get, apiProvider, seqs, runEpochGuarded, runApi } = ctx

  return {
    openBrokerSyncSection: (provider) => {
      if (isSecurityBlocked(get().security)) return
      set({
        settingsInitialSection: 'broker_sync',
        ...(provider ? { brokerSyncInitialProvider: provider } : {}),
        activeView: 'settings'
      })
    },

    consumeBrokerSyncInitialProvider: () => set({ brokerSyncInitialProvider: null }),

    loadBrokerSyncStatus: async () =>
      runApi({
        method: 'getBrokerSyncStatus',
        seqKey: 'brokerSyncStatus',
        busyFlag: 'loadingBrokerSync',
        invoke: (a) => a.getBrokerSyncStatus(),
        onSuccess: (brokerSyncStatus) => set({ brokerSyncStatus })
      }),

    updateBrokerSyncConfig: async (input) =>
      runApi({
        method: 'updateBrokerSyncConfig',
        busyFlag: 'loadingBrokerSync',
        invoke: (a) => a.updateBrokerSyncConfig(input),
        onSuccess: (brokerSyncStatus) => {
          seqs.bump('brokerSyncStatus')
          set({ brokerSyncStatus })
        }
      }),

    pickBrokerDropFolder: async () =>
      runApi({
        method: 'pickBrokerDropFolder',
        invoke: (a) => a.pickBrokerDropFolder()
      }),

    fetchBrokerSyncPreview: async (input) =>
      runApi({
        method: 'fetchBrokerSyncPreview',
        seqKey: 'brokerSyncPreview',
        busyFlag: 'loadingBrokerSync',
        invoke: (a) => a.fetchBrokerSyncPreview(input),
        onSuccess: (brokerSyncPreview) => set({ brokerSyncPreview })
      }),

    commitBrokerSyncPreview: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'commitBrokerSyncPreview',
        busyFlag: 'committingBrokerSync',
        invoke: (a) => a.commitBrokerSyncPreview(input),
        onSuccess: () => {
          seqs.bump('brokerSyncPreview')
          set((s) => ({
            brokerSyncPreview: null,
            snapshotRevision: s.snapshotRevision + 1
          }))
        }
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        await Promise.all([get().loadBrokerSyncStatus(), get().loadWorkbenchData()])
      }
      return res
    },

    clearBrokerSyncPreview: () => {
      seqs.bump('brokerSyncPreview')
      set({ brokerSyncPreview: null })
    },

    buildSchwabAuthUrl: async (input) =>
      runApi({
        method: 'buildSchwabAuthUrl',
        invoke: (a) => a.buildSchwabAuthUrl(input)
      }),

    loadBrokerWatcherStatus: async () =>
      runApi({
        method: 'getBrokerWatcherStatus',
        seqKey: 'brokerWatcherStatus',
        invoke: (a) => a.getBrokerWatcherStatus(),
        onSuccess: (brokerWatcherStatus) => set({ brokerWatcherStatus })
      }),

    startSchwabListener: async (input) =>
      runApi({
        method: 'startSchwabListener',
        invoke: (a) => a.startSchwabListener(input),
        onSuccess: (started) => {
          seqs.bump('brokerWatcherStatus')
          set((s) => ({
            brokerWatcherStatus: {
              schwabListener: {
                active: started.listening || started.listenerMode === 'manual_https_paste_fallback',
                listening: started.listening,
                listenerMode: started.listenerMode,
                bindHost: started.bindHost,
                port: started.port,
                callbackUrl: started.callbackUrl,
                manualPasteFallbackAvailable: started.manualPasteFallbackAvailable,
                notice: started.notice,
                startedAt: started.startedAt,
                expiresAt: started.expiresAt
              },
              firstradeWatcher:
                s.brokerWatcherStatus?.firstradeWatcher ?? DEFAULT_FIRSTRADE_WATCHER_STATUS
            }
          }))
        }
      }),

    stopSchwabListener: async () =>
      runApi({
        method: 'stopSchwabListener',
        invoke: (a) => a.stopSchwabListener(),
        onSuccess: (schwabListener) => {
          seqs.bump('brokerWatcherStatus')
          set((s) => ({
            brokerWatcherStatus: {
              schwabListener,
              firstradeWatcher:
                s.brokerWatcherStatus?.firstradeWatcher ?? DEFAULT_FIRSTRADE_WATCHER_STATUS
            }
          }))
        }
      }),

    setFirstradeWatcher: async (input) =>
      runApi({
        method: 'setFirstradeWatcher',
        invoke: (a) => a.setFirstradeWatcher(input),
        onSuccess: (firstradeWatcher) => {
          seqs.bump('brokerWatcherStatus')
          set((s) => ({
            brokerWatcherStatus: {
              schwabListener:
                s.brokerWatcherStatus?.schwabListener ?? DEFAULT_SCHWAB_LISTENER_STATUS,
              firstradeWatcher
            }
          }))
        }
      }),

    handleBrokerDropFolderEvent: (ev) => {
      if (isSecurityBlocked(get().security)) return
      set((s) => ({
        latestDropFolderEvent: ev,
        brokerWatcherStatus: s.brokerWatcherStatus
          ? {
              ...s.brokerWatcherStatus,
              firstradeWatcher: {
                ...s.brokerWatcherStatus.firstradeWatcher,
                lastEventAt: ev.detectedAt,
                lastDetectedFileName: ev.fileName,
                eventsEmittedCount: s.brokerWatcherStatus.firstradeWatcher.eventsEmittedCount + 1
              }
            }
          : s.brokerWatcherStatus
      }))
    },

    handleSchwabCallbackEvent: (ev) => {
      if (isSecurityBlocked(get().security)) return
      set((s) => ({
        latestSchwabCallback: ev,
        brokerWatcherStatus: s.brokerWatcherStatus
          ? {
              ...s.brokerWatcherStatus,
              schwabListener: {
                ...s.brokerWatcherStatus.schwabListener,
                active: false,
                listening: false
              }
            }
          : s.brokerWatcherStatus
      }))
    },

    dismissDropFolderEvent: () => set({ latestDropFolderEvent: null }),

    clearSchwabCallbackEvent: () => set({ latestSchwabCallback: null }),

    loadReconciliationStatus: async (input) => {
      const { viewScope, groupScopeKey } = get()
      return runApi({
        method: 'getReconciliationStatus',
        busyFlag: 'loadingReconciliation',
        invoke: (a) =>
          a.getReconciliationStatus({
            scope: input?.scope ?? viewScope,
            groupScopeKey: input?.groupScopeKey ?? groupScopeKey,
            asOfDate: input?.asOfDate
          }),
        onSuccess: (reconciliationStatus) => set({ reconciliationStatus })
      })
    },

    setReconciliationLock: async (input) => {
      const res = await runApi({
        method: 'setReconciliationLock',
        invoke: (a) => a.setReconciliationLock(input)
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().loadReconciliationStatus({
          scope: input.scope,
          groupScopeKey: input.groupScopeKey
        })
        await get().loadWaterfallAndHealth()
      }
      return res
    },

    deleteReconciliationLock: async (id) => {
      const res = await runApi({
        method: 'deleteReconciliationLock',
        invoke: (a) => a.deleteReconciliationLock({ id })
      })
      if (res && res.ok && !isSecurityBlocked(get().security)) {
        await get().loadReconciliationStatus()
      }
      return res
    },

    loadAppUpdateState: async () =>
      runApi({
        method: 'getAppUpdateState',
        invoke: (a) => a.getAppUpdateState(),
        onSuccess: (appUpdateState) =>
          set((s) => ({
            appUpdateState,
            githubUpdateCheck: appUpdateState.lastCheck ?? s.githubUpdateCheck
          }))
      }),

    setAppUpdateSettings: async (input) =>
      runApi({
        method: 'setAppUpdateSettings',
        invoke: (a) => a.setAppUpdateSettings(input),
        onSuccess: (appUpdateState) =>
          set((s) => ({
            appUpdateState,
            githubUpdateCheck: appUpdateState.lastCheck ?? s.githubUpdateCheck
          }))
      }),

    downloadAppUpdate: async (input) => {
      const api = apiProvider()
      if (!api || typeof api.downloadAppUpdate !== 'function' || isSecurityBlocked(get().security)) {
        return null
      }
      const seq = seqs.next('updateDownload')
      set({ downloadingUpdate: true })
      let polling = false
      const progress = setInterval(async () => {
        if (polling || seq !== seqs.current('updateDownload') || isSecurityBlocked(get().security) ||
            typeof api.getAppUpdateState !== 'function') return
        polling = true
        try {
          await runEpochGuarded((a) => a.getAppUpdateState(), (appUpdateState) => {
            if (get().downloadingUpdate && seq === seqs.current('updateDownload')) set({ appUpdateState })
          })
        } finally {
          polling = false
        }
      }, 750)
      try {
        return await runEpochGuarded(
          (a) => a.downloadAppUpdate(input),
          (appUpdateState) =>
            set((s) => ({
              appUpdateState,
              githubUpdateCheck: appUpdateState.lastCheck ?? s.githubUpdateCheck
            }))
        )
      } finally {
        clearInterval(progress)
        if (seq === seqs.current('updateDownload') || isSecurityBlocked(get().security)) {
          set({ downloadingUpdate: false })
        }
      }
    },

    installAppUpdate: async (input) => {
      const api = apiProvider()
      if (!api || typeof api.installAppUpdate !== 'function' || isSecurityBlocked(get().security)) {
        return null
      }
      const seq = seqs.next('updateInstall')
      set({ installingUpdate: true })
      try {
        const result = await runEpochGuarded(
          (a) => a.installAppUpdate(input),
          () => {}
        )
        if (result?.ok && !result.data.launched && !isSecurityBlocked(get().security) &&
            typeof api.getAppUpdateState === 'function') await get().loadAppUpdateState()
        return result
      } finally {
        if (seq === seqs.current('updateInstall') || isSecurityBlocked(get().security)) {
          set({ installingUpdate: false })
        }
      }
    },

    dismissUpdateBanner: (version) =>
      set((s) => ({
        updateBannerDismissedVersion:
          version !== undefined
            ? version
            : (s.appUpdateState?.download.targetVersion ??
              s.appUpdateState?.lastCheck?.latestVersion ??
              s.githubUpdateCheck?.latestVersion ??
              null)
      })),

    checkGithubUpdate: async (input) =>
      runApi({
        method: 'checkGithubUpdate',
        busyFlag: 'checkingGithubUpdate',
        invoke: (a) => a.checkGithubUpdate(input),
        onSuccess: (githubUpdateCheck) =>
          set((s) => ({
            githubUpdateCheck,
            appUpdateState: s.appUpdateState
              ? { ...s.appUpdateState, lastCheck: githubUpdateCheck }
              : s.appUpdateState
          }))
      }),

    openGithubReleaseUrl: async (input) =>
      runApi({
        method: 'openGithubReleaseUrl',
        invoke: (a) => a.openGithubReleaseUrl(input)
      }),

    loadMcpStatus: async () =>
      runApi({
        method: 'getMcpStatus',
        invoke: (a) => a.getMcpStatus(),
        onSuccess: ({ settings: mcpSettings, status: mcpStatus }) => set({ mcpSettings, mcpStatus })
      }),

    updateMcpSettings: async (input) =>
      runApi({
        method: 'updateMcpSettings',
        invoke: (a) => a.updateMcpSettings(input),
        onSuccess: ({ settings: mcpSettings, status: mcpStatus }) => set({ mcpSettings, mcpStatus })
      }),

    rotateMcpToken: async () =>
      runApi({
        method: 'rotateMcpToken',
        invoke: (a) => a.rotateMcpToken(),
        onSuccess: ({ settings: mcpSettings, permissionEpoch }) =>
          set((s) => ({
            mcpSettings,
            mcpStatus: s.mcpStatus ? { ...s.mcpStatus, permissionEpoch } : s.mcpStatus
          }))
      }),

    loadMcpPendingApprovals: async () =>
      runApi({
        method: 'listMcpPendingApprovals',
        invoke: (a) => a.listMcpPendingApprovals(),
        onSuccess: (mcpPendingApprovals) => set({ mcpPendingApprovals })
      }),

    resolveMcpApproval: async (input) => {
      const startPurge = ctx.getLocalPurgeSeq()
      const res = await runApi({
        method: 'resolveMcpApproval',
        invoke: (a) => a.resolveMcpApproval(input),
        onSuccess: (resolved) =>
          set((s) => ({
            mcpPendingApprovals: s.mcpPendingApprovals.filter(
              (item) => item.approvalId !== resolved.approvalId && item.status === 'pending'
            )
          }))
      })
      if (res?.ok && ctx.getLocalPurgeSeq() === startPurge && !isSecurityBlocked(get().security)) {
        void get().loadMcpActionAudit()
      }
      return res
    },

    loadMcpActionAudit: async (input) =>
      runApi({
        method: 'listMcpActionAudit',
        invoke: (a) => a.listMcpActionAudit(input),
        onSuccess: (mcpActionAudit) => set({ mcpActionAudit })
      }),

    pushMcpApprovalRequest: (approval) => {
      if (isSecurityBlocked(get().security)) return
      set((s) => {
        const remaining = s.mcpPendingApprovals.filter(
          (item) => item.approvalId !== approval.approvalId
        )
        if (approval.status !== 'pending') {
          return { mcpPendingApprovals: remaining }
        }
        return { mcpPendingApprovals: [approval, ...remaining] }
      })
    }
  }
}
