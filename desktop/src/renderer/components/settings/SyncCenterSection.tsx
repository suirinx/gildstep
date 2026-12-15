import { useEffect, useMemo, useState } from 'react'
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
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { SyncMirrorSection } from './SyncMirrorSection'
import { getGildstepSyncApi, type GildstepSyncStatusSnapshot } from './syncUiTypes'

export interface SyncCenterSectionProps {
  /** Optional initial expanded state for the collapsed "More sync options" drawer (LAN / WebDAV / Folder). */
  initialMoreOptionsOpen?: boolean
  /** Optional override conflict count for SSR/unit tests or SyncCoordinator bridge. */
  openConflictCountOverride?: number
  /** Optional override trusted device count for SSR/unit tests or SyncCoordinator bridge. */
  trustedDeviceCountOverride?: number
}

/**
 * Everyday Multi-Device Sync Center (v1.0.0 Task 18):
 * - Promotes the 2 primary zero-config / end-to-end encrypted sync transports:
 *   1. Tailscale Native Direct Sync (Serve HTTPS / Direct IP + 6-digit SAS QR pairing)
 *   2. Google Drive Native Sync (private appData space + opt-in visible backup + BYO OAuth)
 * - Collapses secondary options (LAN, HTTPS WebDAV, Local Folder) under "More sync options".
 * - Uses plain everyday bilingual copy without technical jargon.
 */
export function SyncCenterSection({
  initialMoreOptionsOpen = false,
  openConflictCountOverride,
  trustedDeviceCountOverride
}: SyncCenterSectionProps) {
  const { t } = useTranslation('v1')

  const openModal = useAppStore((s) => s.openModal)
  const syncMirrorStatus = useAppStore((s) => s.syncMirrorStatus)
  const lanSyncStatus = useAppStore((s) => s.lanSyncStatus)
  const security = useAppStore((s) => s.security)
  const pushToast = useAppStore((s) => s.pushToast)

  const [moreOptionsOpen, setMoreOptionsOpen] = useState(initialMoreOptionsOpen)
  const [driveVisibleBackupOptIn, setDriveVisibleBackupOptIn] = useState(false)
  const [tailscaleMode, setTailscaleMode] = useState<'serve_https' | 'direct_ip'>('serve_https')
  const [syncingQuick, setSyncingQuick] = useState<'tailscale' | 'google_drive' | null>(null)
  const [liveSyncStatus, setLiveSyncStatus] = useState<GildstepSyncStatusSnapshot | null>(null)

  useEffect(() => {
    const syncApi = getGildstepSyncApi()
    if (!syncApi) return
    let cancelled = false
    void syncApi.getStatus().then((res) => {
      if (!cancelled && res.ok && res.data) {
        setLiveSyncStatus(res.data)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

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

  const handleQuickSyncCheck = async (target: 'tailscale' | 'google_drive') => {
    setSyncingQuick(target)
    try {
      const syncApi = getGildstepSyncApi()
      if (syncApi) {
        const res = await syncApi.syncNow({ transportId: target })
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
      }
      pushToast({
        tone: 'info',
        title:
          target === 'tailscale'
            ? t('syncCenter.toastPairFirst')
            : t('syncCenter.toastConnectGdriveFirst')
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
