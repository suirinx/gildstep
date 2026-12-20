import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  KeyRound,
  Laptop,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wifi
} from 'lucide-react'
import { formatDate } from '@shared/i18n/runtime'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { SyncMirrorSection } from './SyncMirrorSection'
import { CloudSyncAndOverwritePanel } from '../v14/CloudSyncAndOverwritePanel'
import {
  getGildstepSyncApi,
  type GildstepSyncStatusSnapshot,
  type SyncDestinationProgress,
  type SyncDestinationTransportId
} from './syncUiTypes'

export interface SyncCenterSectionProps {
  /** Optional initial expanded state for the collapsed "More sync options" drawer (LAN / WebDAV / Folder). */
  initialMoreOptionsOpen?: boolean
  /** Optional override conflict count for SSR/unit tests or SyncCoordinator bridge. */
  openConflictCountOverride?: number
  /** Optional override trusted device count for SSR/unit tests or SyncCoordinator bridge. */
  trustedDeviceCountOverride?: number
  /** Optional override per-destination sync progress list for SSR/unit tests. */
  destinationsOverride?: SyncDestinationProgress[]
}

/**
 * Everyday Multi-Device Sync Center (v1.0.0 Task 18):
 * - Promotes the 2 primary zero-config / end-to-end encrypted sync transports:
 *   1. Tailscale Native Direct Sync (Serve HTTPS / Direct IP + 6-digit SAS QR pairing)
 *   2. Google Drive Native Sync (private appData space + opt-in visible backup + BYO OAuth)
 * - Collapses secondary options (LAN, HTTPS WebDAV, Local Folder) under "More sync options".
 * - Uses plain everyday bilingual copy without technical jargon.
 */
export interface SafeSyncErrorToast {
  tone: 'info' | 'danger'
  title: string
}

/**
 * Maps a sync IPC error into a strictly safe, localized toast message.
 * NEVER interpolates raw IPC exception strings (URLs, file paths, usernames, privacy canary digits),
 * and NEVER misclassifies HTTP 503 ("Service Unavailable") as an unconfigured channel.
 */
export function resolveSafeSyncErrorToast(
  res: { error?: unknown; message?: unknown } | null | undefined,
  target: SyncDestinationTransportId,
  t: (key: string, options?: Record<string, unknown>) => string
): SafeSyncErrorToast {
  const errCode = typeof res?.error === 'string' ? res.error.trim() : ''
  const errMsg = typeof res?.message === 'string' ? res.message.trim() : ''

  if (errCode === 'NOT_FOUND' || errMsg === 'SYNC_ERR:NOT_FOUND') {
    return {
      tone: 'info',
      title:
        target === 'tailscale'
          ? t('syncCenter.toastPairFirst')
          : target === 'google_drive'
            ? t('syncCenter.toastConnectGdriveFirst')
            : t('lab11.syncProgress.toastConfigureFirst')
    }
  }

  const httpMatch = /^SYNC_ERR:HTTP_ERROR:(\d{3})$/.exec(errMsg)
  if (httpMatch) {
    return {
      tone: 'danger',
      title: t('lab11.syncProgress.toastSyncHttpError', { status: httpMatch[1] })
    }
  }
  if (errMsg === 'SYNC_ERR:AUTH_ERROR') {
    return {
      tone: 'danger',
      title: t('lab11.syncProgress.toastSyncAuthError')
    }
  }
  if (errMsg === 'SYNC_ERR:SCOPE_MISMATCH' || errCode === 'CONFLICT') {
    return {
      tone: 'danger',
      title: t('lab11.syncProgress.toastSyncScopeMismatch')
    }
  }
  if (errMsg === 'SYNC_ERR:NETWORK_ERROR') {
    return {
      tone: 'danger',
      title: t('lab11.syncProgress.toastSyncNetworkError')
    }
  }

  return {
    tone: 'danger',
    title: t('lab11.syncProgress.toastSyncFailed')
  }
}

export function SyncCenterSection({
  initialMoreOptionsOpen = false,
  openConflictCountOverride,
  trustedDeviceCountOverride,
  destinationsOverride
}: SyncCenterSectionProps) {
  const { t } = useTranslation('v1')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)

  const openModal = useAppStore((s) => s.openModal)
  const syncMirrorStatus = useAppStore((s) => s.syncMirrorStatus)
  const lanSyncStatus = useAppStore((s) => s.lanSyncStatus)
  const security = useAppStore((s) => s.security)
  const pushToast = useAppStore((s) => s.pushToast)

  const [moreOptionsOpen, setMoreOptionsOpen] = useState(initialMoreOptionsOpen)
  const [driveVisibleBackupOptIn, setDriveVisibleBackupOptIn] = useState(false)
  const [tailscaleMode, setTailscaleMode] = useState<'serve_https' | 'direct_ip'>('serve_https')
  const [syncingQuick, setSyncingQuick] = useState<SyncDestinationTransportId | null>(null)
  const [refreshingLiveStatus, setRefreshingLiveStatus] = useState(false)
  const [liveSyncStatus, setLiveSyncStatus] = useState<GildstepSyncStatusSnapshot | null>(null)
  const refreshInFlightRef = useRef(false)

  const refreshLiveStatus = useMemo(
    () => async () => {
      if (refreshInFlightRef.current) return
      const syncApi = getGildstepSyncApi()
      if (!syncApi) return
      refreshInFlightRef.current = true
      setRefreshingLiveStatus(true)
      try {
        const res = await syncApi.getStatus()
        if (res.ok && res.data) {
          setLiveSyncStatus(res.data)
        }
      } catch {
        // Fallback cleanly to legacy mirror/LAN status in headless tests
      } finally {
        refreshInFlightRef.current = false
        setRefreshingLiveStatus(false)
      }
    },
    []
  )

  useEffect(() => {
    void refreshLiveStatus()
    if (typeof window === 'undefined') return
    const onSyncChanged = () => {
      void refreshLiveStatus()
    }
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void refreshLiveStatus()
      }
    }
    const pollTimer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      void refreshLiveStatus()
    }, 5000)
    window.addEventListener('gildstep:sync-config-changed', onSyncChanged)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    return () => {
      window.clearInterval(pollTimer)
      window.removeEventListener('gildstep:sync-config-changed', onSyncChanged)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }, [
    refreshLiveStatus,
    syncMirrorStatus?.settings?.targetIdentity,
    syncMirrorStatus?.settings?.webdavPasswordCredentialState,
    syncMirrorStatus?.settings?.hasSavedWebdavPassword,
    lanSyncStatus?.running
  ])

  const openConflictCount = useMemo(() => {
    if (typeof openConflictCountOverride === 'number') return openConflictCountOverride
    if (liveSyncStatus) return liveSyncStatus.openConflicts
    return syncMirrorStatus?.remoteStatus === 'conflict' ? 1 : 0
  }, [liveSyncStatus, openConflictCountOverride, syncMirrorStatus?.remoteStatus])

  const trustedDeviceCount = useMemo(() => {
    if (typeof trustedDeviceCountOverride === 'number') return trustedDeviceCountOverride
    if (liveSyncStatus) {
      return Math.max(1, liveSyncStatus.trustedDevices.filter((d) => d.status === 'active').length)
    }
    return lanSyncStatus?.running ? 2 : 1
  }, [lanSyncStatus?.running, liveSyncStatus, trustedDeviceCountOverride])

  const destinations = useMemo<SyncDestinationProgress[]>(() => {
    if (Array.isArray(destinationsOverride)) return destinationsOverride
    // Respect an explicit empty destinations: [] array from liveSyncStatus; only fall back when undefined
    if (liveSyncStatus && Array.isArray(liveSyncStatus.destinations)) {
      return liveSyncStatus.destinations
    }
    const fallback: SyncDestinationProgress[] = []
    if (syncMirrorStatus?.settings?.enabled) {
      const mode = syncMirrorStatus.settings.mode
      const hasLastSync = Boolean(syncMirrorStatus.settings.lastSyncedAt)
      fallback.push({
        id: mode === 'webdav' ? 'webdav' : 'folder_saf',
        transportId: mode === 'webdav' ? 'webdav' : 'folder_saf',
        label: mode === 'webdav' ? 'WebDAV' : t('lab11.syncProgress.folderLabel'),
        lastSyncedAt: syncMirrorStatus.settings.lastSyncedAt ?? null,
        pendingUploadCount: syncMirrorStatus.hasLocalUnpublishedChanges ? 1 : 0,
        status: !hasLastSync
          ? 'not_synced'
          : syncMirrorStatus.hasLocalUnpublishedChanges
            ? 'pending'
            : 'synced',
        canRetry: true
      })
    }
    if (lanSyncStatus?.running) {
      fallback.push({
        id: 'lan',
        transportId: 'lan',
        label: 'LAN',
        lastSyncedAt: null,
        pendingUploadCount: null,
        status: 'listening',
        canRetry: false
      })
    }
    return fallback
  }, [
    destinationsOverride,
    lanSyncStatus?.running,
    liveSyncStatus,
    syncMirrorStatus,
    t
  ])

  const destinationStatusTone = (status: SyncDestinationProgress['status']): BadgeTone => {
    switch (status) {
      case 'synced':
        return 'ok'
      case 'pending':
        return 'accent'
      case 'error':
        return 'danger'
      case 'reauth_required':
        return 'warn'
      case 'not_synced':
      case 'listening':
      case 'idle':
      default:
        return 'neutral'
    }
  }

  const destinationStatusLabel = (status: SyncDestinationProgress['status']): string => {
    switch (status) {
      case 'synced':
        return t('lab11.syncProgress.statusSynced')
      case 'not_synced':
        return t('lab11.syncProgress.statusNotSynced')
      case 'pending':
        return t('lab11.syncProgress.statusPending')
      case 'listening':
        return t('lab11.syncProgress.statusListening')
      case 'reauth_required':
        return t('lab11.syncProgress.statusReauthRequired')
      case 'error':
        return t('lab11.syncProgress.statusError')
      case 'idle':
      default:
        return t('lab11.syncProgress.statusIdle')
    }
  }

  const handleQuickSyncCheck = async (
    target: SyncDestinationTransportId,
    expectedDeliveryScope?: string | null
  ) => {
    setSyncingQuick(target)
    try {
      const syncApi = getGildstepSyncApi()
      if (syncApi) {
        const res = await syncApi.syncNow({
          transportId: target,
          ...(expectedDeliveryScope ? { expectedDeliveryScope } : {})
        })
        const latest = await syncApi.getStatus()
        if (latest.ok && latest.data) setLiveSyncStatus(latest.data)
        if (res.ok && res.data && res.data.length > 0) {
          const summary = res.data[0]
          pushToast({
            tone: summary.quarantinedConflicts > 0 ? 'warn' : 'ok',
            title: t('syncCenter.toastSynced', {
              uploaded: summary.uploadedOps,
              applied: summary.appliedOps
            })
          })
          return
        }
        if (!res.ok) {
          pushToast(
            resolveSafeSyncErrorToast(res, target, (key, opts) =>
              String(opts ? t(key, opts as never) : t(key))
            )
          )
          return
        }
      }
      pushToast({
        tone: 'info',
        title:
          target === 'tailscale'
            ? t('syncCenter.toastPairFirst')
            : target === 'google_drive'
              ? t('syncCenter.toastConnectGdriveFirst')
              : t('lab11.syncProgress.toastConfigureFirst')
      })
    } finally {
      setSyncingQuick(null)
    }
  }

  return (
    <section
      id="sync-center-section"
      data-testid="sync-center-section"
      className="flex flex-col gap-4"
    >
      {/* v1.4.0 Locked Snapshot Overwrite Policy, Broker API Isolation, Cloud Drives & S3 Sync */}
      <CloudSyncAndOverwritePanel />

      {/* Header & Conflict / Device Summary */}
      <div className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Cloud size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('syncCenter.title')}
            </h2>
            <Badge tone="ok">
              <ShieldCheck size={11} strokeWidth={1.9} />
              <span>{t('syncCenter.e2eeBadge')}</span>
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="sync-open-conflicts-btn"
              onClick={() => openModal('conflict_center')}
              className="fv-btn !h-7 !text-[12px]"
              style={
                openConflictCount > 0
                  ? {
                      backgroundColor: 'var(--status-warn-soft)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--status-warn)'
                    }
                  : undefined
              }
            >
              {openConflictCount > 0 ? (
                <AlertTriangle size={12.5} strokeWidth={1.9} />
              ) : (
                <CheckCircle2 size={12.5} strokeWidth={1.85} />
              )}
              <span>
                {openConflictCount > 0
                  ? t('syncCenter.conflictCountBtn', { count: openConflictCount })
                  : t('syncCenter.conflictCenterBtn')}
              </span>
            </button>

            <button
              type="button"
              data-testid="sync-open-devices-btn"
              onClick={() => openModal('tailscale_pairing')}
              className="fv-btn !h-7 !text-[12px]"
            >
              <Smartphone size={12.5} strokeWidth={1.8} />
              <span>{t('syncCenter.trustedDevicesBtn', { count: trustedDeviceCount })}</span>
            </button>
          </div>
        </div>

        <div className="space-y-4 p-4">
          <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
            {t('syncCenter.intro')}
          </p>

          {/* Two Primary Sync Cards: Tailscale Native & Google Drive Native */}
          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {/* Primary 1: Tailscale Native Direct Sync */}
            <article
              data-testid="sync-card-tailscale"
              className="flex flex-col justify-between gap-3 rounded-[10px] border p-4"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--accent-border)'
              }}
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wifi size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <h3
                      className="m-0 text-[13.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {t('syncCenter.tailscaleTitle')}
                    </h3>
                  </div>
                  <Badge tone="accent">{t('syncCenter.tailscaleBadge')}</Badge>
                </div>

                <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  {t('syncCenter.tailscaleDesc')}
                </p>

                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    data-testid="sync-tailscale-mode-serve"
                    aria-pressed={tailscaleMode === 'serve_https'}
                    onClick={() => setTailscaleMode('serve_https')}
                    className={
                      tailscaleMode === 'serve_https'
                        ? 'fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]'
                        : 'fv-btn !h-7 !px-2.5 !text-[11.5px]'
                    }
                  >
                    {t('syncCenter.modeServe')}
                  </button>
                  <button
                    type="button"
                    data-testid="sync-tailscale-mode-direct"
                    aria-pressed={tailscaleMode === 'direct_ip'}
                    onClick={() => setTailscaleMode('direct_ip')}
                    className={
                      tailscaleMode === 'direct_ip'
                        ? 'fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]'
                        : 'fv-btn !h-7 !px-2.5 !text-[11.5px]'
                    }
                  >
                    {t('syncCenter.modeDirect')}
                  </button>
                </div>

                {tailscaleMode === 'serve_https' ? (
                  <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                    {t('syncCenter.modeServeHint')}
                  </p>
                ) : (
                  <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                    {t('syncCenter.modeDirectHint')}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <span className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  <Laptop size={12.5} strokeWidth={1.8} />
                  <MaskedValue
                    value={t('syncCenter.thisPc', {
                      deviceName:
                        syncMirrorStatus?.settings?.deviceName || t('syncCenter.defaultDeviceName')
                    })}
                  />
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="sync-tailscale-pair-btn"
                    onClick={() => openModal('tailscale_pairing')}
                    className="fv-btn fv-btn-primary !h-7 !text-[12px]"
                  >
                    <QrCode size={12.5} strokeWidth={1.85} />
                    <span>{t('syncCenter.pairManageBtn')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="sync-tailscale-sync-now-btn"
                    disabled={syncingQuick === 'tailscale'}
                    onClick={() => void handleQuickSyncCheck('tailscale')}
                    className="fv-btn !h-7 !text-[12px]"
                  >
                    <RefreshCw
                      size={12}
                      strokeWidth={1.85}
                      className={syncingQuick === 'tailscale' ? 'fv-spin' : ''}
                    />
                    <span>{t('syncCenter.syncNowBtn')}</span>
                  </button>
                </div>
              </div>
            </article>

            {/* Primary 2: Google Drive Native Sync */}
            <article
              data-testid="sync-card-google-drive"
              className="flex flex-col justify-between gap-3 rounded-[10px] border p-4"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Cloud size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <h3
                      className="m-0 text-[13.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {t('syncCenter.gdriveTitle')}
                    </h3>
                  </div>
                  <Badge tone="ok">{t('syncCenter.gdriveBadge')}</Badge>
                </div>

                <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  {t('syncCenter.gdriveDesc')}
                </p>

                <label className="flex cursor-pointer items-start gap-2 rounded-[6px] border px-2.5 py-2 text-[11.5px]" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}>
                  <input
                    type="checkbox"
                    data-testid="sync-gdrive-visible-backup-optin"
                    checked={driveVisibleBackupOptIn}
                    onChange={(e) => setDriveVisibleBackupOptIn(e.target.checked)}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    {t('syncCenter.gdriveVisibleOptIn')}
                  </span>
                </label>

                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {security.privacyBlur
                    ? t('syncCenter.privacyMaskHint')
                    : t('syncCenter.gdriveByoHint')}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <button
                  type="button"
                  data-testid="sync-gdrive-byo-btn"
                  onClick={() => openModal('gdrive_byo')}
                  className="fv-btn !h-7 !text-[12px]"
                >
                  <KeyRound size={12.5} strokeWidth={1.85} />
                  <span>{t('syncCenter.byoWizardBtn')}</span>
                </button>

                <button
                  type="button"
                  data-testid="sync-gdrive-connect-btn"
                  disabled={syncingQuick === 'google_drive'}
                  onClick={() => void handleQuickSyncCheck('google_drive')}
                  className="fv-btn fv-btn-primary !h-7 !text-[12px]"
                >
                  <RefreshCw
                    size={12}
                    strokeWidth={1.85}
                    className={syncingQuick === 'google_drive' ? 'fv-spin' : ''}
                  />
                  <span>{t('syncCenter.connectSyncBtn')}</span>
                </button>
              </div>
            </article>
          </div>

          {/* Per-Destination Sync Progress List */}
          <div
            data-testid="sync-destinations-progress-list"
            className="space-y-2 rounded-[8px] border p-3.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('lab11.syncProgress.sectionTitle')}
              </span>
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('lab11.syncProgress.sectionSubtitle')}
              </span>
            </div>

            {destinations.length === 0 ? (
              <div
                data-testid="sync-destinations-empty"
                className="rounded-[6px] border border-dashed px-3 py-2.5 text-[11.5px]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
              >
                {t('lab11.syncProgress.emptyHint')}
              </div>
            ) : (
              <div className="space-y-1.5">
                {destinations.map((dest) => (
                  <div
                    key={dest.id}
                    data-testid={`sync-destination-row-${dest.id}`}
                    className="flex flex-wrap items-center justify-between gap-2.5 rounded-[6px] border px-3 py-2 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          <MaskedValue value={dest.label} />
                        </span>
                        <Badge tone={destinationStatusTone(dest.status)}>
                          {destinationStatusLabel(dest.status)}
                        </Badge>
                      </div>
                      <div
                        className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono-num text-[11px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <span>
                          {t('lab11.syncProgress.lastSyncedLabel')}:{' '}
                          {dest.lastSyncedAt
                            ? formatDate(locale, dest.lastSyncedAt, {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit'
                              })
                            : t('lab11.syncProgress.neverSynced')}
                        </span>
                        {dest.status !== 'listening' ? (
                          <span>
                            {dest.pendingUploadCount !== null
                              ? t('lab11.syncProgress.pendingUploadsLabel', {
                                  count: dest.pendingUploadCount
                                })
                              : t('lab11.syncProgress.pendingUnknownLabel')}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {dest.canRetry !== false ? (
                      <button
                        type="button"
                        data-testid={`sync-destination-retry-${dest.id}`}
                        disabled={refreshingLiveStatus || syncingQuick === dest.transportId}
                        onClick={() =>
                          void handleQuickSyncCheck(dest.transportId, dest.deliveryScope ?? undefined)
                        }
                        className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                      >
                        <RefreshCw
                          size={11.5}
                          strokeWidth={1.85}
                          className={syncingQuick === dest.transportId ? 'fv-spin' : ''}
                        />
                        <span>{t('lab11.syncProgress.retryBtn')}</span>
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Secondary Sync Options: LAN / HTTPS WebDAV / Local Folder */}
      <div className="fv-panel overflow-hidden">
        <button
          type="button"
          data-testid="sync-more-options-toggle"
          aria-expanded={moreOptionsOpen}
          onClick={() => setMoreOptionsOpen((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
          style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--ink-primary)' }}
        >
          <div className="flex items-center gap-2">
            {moreOptionsOpen ? (
              <ChevronDown size={15} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            ) : (
              <ChevronRight size={15} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
            )}
            <span className="text-[13px] font-semibold">
              {t('syncCenter.moreOptionsTitle')}
            </span>
          </div>
          <Badge tone="neutral">
            {moreOptionsOpen
              ? t('syncCenter.collapseLabel')
              : t('syncCenter.collapsedLabel')}
          </Badge>
        </button>

        {moreOptionsOpen ? (
          <div
            data-testid="sync-more-options-body"
            className="border-t p-4"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <SyncMirrorSection />
          </div>
        ) : null}
      </div>
    </section>
  )
}
