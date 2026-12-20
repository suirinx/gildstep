import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Cloud,
  Database,
  FolderOpen,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Wifi
} from 'lucide-react'
import type {
  DesktopS3ConfigIpcRecord,
  DetectedCloudFolderIpcItem,
  SyncOverwriteDirectionIpc,
  SyncOverwritePolicySummaryIpc,
  SyncOverwritePreviewIpcResult
} from '@shared/types/v14Contracts'
import { useAppStore } from '../../stores/useAppStore'
import { getGildstepSyncApi } from '../settings/syncUiTypes'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedValue } from '../common/MaskedValue'

interface S3PresetDef {
  id: 'r2' | 'oss' | 'cos' | 'aws' | 'minio'
  labelKey:
    | 'syncOverwrite.s3PresetR2'
    | 'syncOverwrite.s3PresetOss'
    | 'syncOverwrite.s3PresetCos'
    | 'syncOverwrite.s3PresetAws'
    | 'syncOverwrite.s3PresetMinio'
  endpointTemplate: string
  region: string
  addressingStyle: 'path' | 'virtual_host'
}

const S3_PRESETS: readonly S3PresetDef[] = [
  {
    id: 'r2',
    labelKey: 'syncOverwrite.s3PresetR2',
    endpointTemplate: 'https://<account-id>.r2.cloudflarestorage.com',
    region: 'auto',
    addressingStyle: 'path'
  },
  {
    id: 'oss',
    labelKey: 'syncOverwrite.s3PresetOss',
    endpointTemplate: 'https://oss-cn-hangzhou.aliyuncs.com',
    region: 'cn-hangzhou',
    addressingStyle: 'virtual_host'
  },
  {
    id: 'cos',
    labelKey: 'syncOverwrite.s3PresetCos',
    endpointTemplate: 'https://cos.ap-shanghai.myqcloud.com',
    region: 'ap-shanghai',
    addressingStyle: 'virtual_host'
  },
  {
    id: 'aws',
    labelKey: 'syncOverwrite.s3PresetAws',
    endpointTemplate: 'https://s3.us-east-1.amazonaws.com',
    region: 'us-east-1',
    addressingStyle: 'virtual_host'
  },
  {
    id: 'minio',
    labelKey: 'syncOverwrite.s3PresetMinio',
    endpointTemplate: 'https://s3.example.com',
    region: 'us-east-1',
    addressingStyle: 'path'
  }
] as const

export function CloudSyncAndOverwritePanel() {
  const { t } = useTranslation('v14')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const pickSyncMirrorFolder = useAppStore((s) => s.pickSyncMirrorFolder)
  const pushToast = useAppStore((s) => s.pushToast)

  // Locked Overwrite Policy & Broker API partition state
  const [policy, setPolicy] = useState<SyncOverwritePolicySummaryIpc | null>(null)
  const [cloudFolders, setCloudFolders] = useState<DetectedCloudFolderIpcItem[]>([])
  const [scanningFolders, setScanningFolders] = useState(false)
  const [selectedFolderPath, setSelectedFolderPath] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const [previewingDir, setPreviewingDir] = useState<SyncOverwriteDirectionIpc | null>(null)
  const [pendingPreview, setPendingPreview] = useState<SyncOverwritePreviewIpcResult | null>(null)
  const [confirmChecked, setConfirmChecked] = useState(false)
  const [executingOverwrite, setExecutingOverwrite] = useState(false)

  // S3-Compatible Encrypted Sync state
  const [s3Enabled, setS3Enabled] = useState(false)
  const [s3Endpoint, setS3Endpoint] = useState('')
  const [s3Region, setS3Region] = useState('auto')
  const [s3Bucket, setS3Bucket] = useState('')
  const [s3Prefix, setS3Prefix] = useState('gildstep/')
  const [s3Addressing, setS3Addressing] = useState<'path' | 'virtual_host'>('path')
  const [s3AccessKeyId, setS3AccessKeyId] = useState('')
  const [s3SecretDraft, setS3SecretDraft] = useState('')
  const [s3HasSecret, setS3HasSecret] = useState(false)
  const [savingS3, setSavingS3] = useState(false)
  const [testingS3, setTestingS3] = useState(false)
  const [clearingS3, setClearingS3] = useState(false)
  const [syncingS3, setSyncingS3] = useState(false)

  const notifySyncCenterRefresh = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('gildstep:sync-config-changed'))
    }
  }

  const hydrateS3 = (cfg: DesktopS3ConfigIpcRecord) => {
    setS3Enabled(cfg.enabled)
    setS3Endpoint(cfg.endpointUrl)
    setS3Region(cfg.region || 'auto')
    setS3Bucket(cfg.bucket)
    setS3Prefix(cfg.prefix || 'gildstep/')
    setS3Addressing(cfg.addressingStyle)
    setS3AccessKeyId(cfg.accessKeyId)
    setS3HasSecret(cfg.hasSecretAccessKey)
  }

  const loadAll = useCallback(async () => {
    const api = window.folioApi
    if (!api) return
    setScanningFolders(true)
    try {
      const [policyRes, foldersRes, s3Res] = await Promise.all([
        typeof api.getSyncOverwritePolicy === 'function' ? api.getSyncOverwritePolicy() : null,
        typeof api.detectCloudSyncFolders === 'function' ? api.detectCloudSyncFolders() : null,
        typeof api.getS3SyncConfig === 'function' ? api.getS3SyncConfig() : null
      ])
      if (policyRes?.ok) setPolicy(policyRes.data)
      if (foldersRes?.ok) {
        setCloudFolders(foldersRes.data)
        if (foldersRes.data.length > 0) {
          setSelectedFolderPath((prev) => prev || foldersRes.data[0].suggestedSyncPath)
        }
      }
      if (s3Res?.ok) hydrateS3(s3Res.data)
    } catch {
      // Safe fallback in headless tests
    } finally {
      setScanningFolders(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const handleBrowseFolder = async () => {
    const res = await pickSyncMirrorFolder()
    if (res && res.ok && !res.data.canceled && res.data.folderPath) {
      setSelectedFolderPath(res.data.folderPath)
    }
  }

  // Mandatory 2-step flow: ALWAYS call previewOverwriteSync first and open confirmation modal
  const handleRequestOverwritePreview = async (direction: SyncOverwriteDirectionIpc) => {
    const api = window.folioApi
    if (!api || typeof api.previewOverwriteSync !== 'function') return
    if (!selectedFolderPath.trim() || !passphrase.trim()) {
      pushToast({ tone: 'warn', title: t('syncOverwrite.passphraseRequired') })
      return
    }
    setPreviewingDir(direction)
    try {
      const res = await api.previewOverwriteSync({
        direction,
        targetFolderPath: selectedFolderPath.trim(),
        passphrase,
        locale
      })
      if (!res.ok) {
        pushToast({ tone: 'danger', title: res.message })
        return
      }
      setConfirmChecked(false)
      setPendingPreview(res.data)
    } finally {
      setPreviewingDir(null)
    }
  }

  const handleConfirmExecuteOverwrite = async () => {
    const api = window.folioApi
    if (!api || typeof api.executeOverwriteSync !== 'function' || !pendingPreview || !confirmChecked) {
      return
    }
    setExecutingOverwrite(true)
    try {
      const res = await api.executeOverwriteSync({
        direction: pendingPreview.direction,
        targetFilePath: pendingPreview.targetFilePath,
        passphrase,
        confirmedOverwrite: true,
        previewToken: pendingPreview.previewToken,
        locale
      })
      if (!res.ok) {
        pushToast({ tone: 'danger', title: res.message })
        return
      }
      const d = res.data
      pushToast({
        tone: 'ok',
        title:
          d.direction === 'push_overwrite_remote'
            ? t('syncOverwrite.pushSuccessToast', {
                accounts: d.writtenAccountCount,
                txs: d.writtenTransactionCount
              })
            : t('syncOverwrite.pullSuccessToast', {
                accounts: d.writtenAccountCount
              })
      })
      setPendingPreview(null)
      setConfirmChecked(false)
      void loadAll()
      if (d.direction === 'pull_overwrite_local') {
        void loadWorkbenchData()
      }
    } finally {
      setExecutingOverwrite(false)
    }
  }

  const handleSaveS3 = async () => {
    const api = window.folioApi
    if (!api || typeof api.saveS3SyncConfig !== 'function' || savingS3) return
    setSavingS3(true)
    try {
      const res = await api.saveS3SyncConfig({
        enabled: s3Enabled,
        endpointUrl: s3Endpoint.trim(),
        region: s3Region.trim() || 'auto',
        bucket: s3Bucket.trim(),
        prefix: s3Prefix.trim(),
        addressingStyle: s3Addressing,
        accessKeyId: s3AccessKeyId.trim(),
        ...(s3SecretDraft.trim() ? { secretAccessKey: s3SecretDraft.trim() } : {})
      })
      if (res.ok) {
        setS3SecretDraft('')
        hydrateS3(res.data)
        pushToast({ tone: 'ok', title: t('syncOverwrite.s3SavedToast') })
        notifySyncCenterRefresh()
      } else {
        pushToast({ tone: 'danger', title: res.message })
      }
    } finally {
      setSavingS3(false)
    }
  }

  const handleTestS3 = async () => {
    const api = window.folioApi
    if (!api || typeof api.testS3SyncConnection !== 'function' || testingS3) return
    setTestingS3(true)
    try {
      const res = await api.testS3SyncConnection()
      if (res.ok && res.data.ok) {
        pushToast({ tone: 'ok', title: t('syncOverwrite.s3TestPass') })
      } else {
        pushToast({
          tone: 'danger',
          title: t('syncOverwrite.s3TestFail'),
          description: res.ok ? (res.data.message ?? undefined) : res.message
        })
      }
    } finally {
      setTestingS3(false)
    }
  }

  const handleSyncS3Now = async () => {
    const syncApi = getGildstepSyncApi()
    if (!syncApi || syncingS3 || isDemoMode) return
    if (!s3Enabled || !s3Endpoint.trim() || !s3Bucket.trim()) {
      pushToast({ tone: 'warn', title: t('syncOverwrite.s3SyncNotConfiguredToast') })
      return
    }
    setSyncingS3(true)
    try {
      const res = await syncApi.syncNow({ transportId: 's3_compatible' })
      notifySyncCenterRefresh()
      if (res.ok && res.data && res.data.length > 0) {
        const first = res.data[0]
        pushToast({
          tone: 'ok',
          title: t('syncOverwrite.s3SyncSuccessToast', {
            uploaded: first.uploadedOps,
            applied: first.appliedOps
          })
        })
        if (first.appliedOps > 0) {
          void loadWorkbenchData()
        }
      } else {
        pushToast({ tone: 'danger', title: t('syncOverwrite.s3SyncFailedToast') })
      }
    } catch {
      pushToast({ tone: 'danger', title: t('syncOverwrite.s3SyncFailedToast') })
    } finally {
      setSyncingS3(false)
    }
  }

  const handleClearS3 = async () => {
    const api = window.folioApi
    if (!api || typeof api.clearS3SyncConfig !== 'function' || clearingS3) return
    setClearingS3(true)
    try {
      const res = await api.clearS3SyncConfig()
      if (res.ok) {
        setS3SecretDraft('')
        hydrateS3(res.data)
        pushToast({ tone: 'ok', title: t('syncOverwrite.s3ClearedToast') })
        notifySyncCenterRefresh()
      } else {
        pushToast({ tone: 'danger', title: res.message || t('syncOverwrite.s3ClearFailedToast') })
      }
    } finally {
      setClearingS3(false)
    }
  }

  const isDemoMode = Boolean(policy?.isDemoMode)

  return (
    <div data-testid="v14-cloud-sync-overwrite-panel" className="flex flex-col gap-4">
      {/* 1. Locked Snapshot Overwrite Policy Banner & Broker API Partition List */}
      <section
        data-testid="sync-overwrite-policy-banner"
        className="fv-panel overflow-hidden"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Lock size={15} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('syncOverwrite.policyTitle')}
            </h3>
            <Badge tone="accent">{t('syncOverwrite.policyBadge')}</Badge>
          </div>
          {policy ? (
            <div className="flex flex-wrap items-center gap-2 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              <span>{t('syncOverwrite.manualAccountsCount', { count: policy.manualAccountCount })}</span>
              <span>·</span>
              <span>{t('syncOverwrite.brokerAccountsCount', { count: policy.brokerApiAccountCount })}</span>
            </div>
          ) : null}
        </div>

        <div className="space-y-3 p-4">
          <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
            {t('syncOverwrite.policyDesc')}
          </p>

          {isDemoMode ? (
            <div
              data-testid="sync-demo-blocked-banner"
              className="flex items-start gap-2 rounded-[8px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <ShieldAlert size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" style={{ color: 'var(--status-warn)' }} />
              <span>{t('syncOverwrite.demoBlockedBanner')}</span>
            </div>
          ) : null}

          {/* Broker API Separate Listing */}
          <div
            data-testid="sync-broker-api-isolated-list"
            className="space-y-2 rounded-[8px] border p-3"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <ShieldCheck size={14} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
                <span>{t('syncOverwrite.brokerPartitionTitle')}</span>
              </div>
              <Badge tone="ok">{t('syncOverwrite.brokerPartitionBadge')}</Badge>
            </div>
            <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('syncOverwrite.brokerPartitionDesc')}
            </p>

            {policy && policy.brokerApiAccounts.length > 0 ? (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {policy.brokerApiAccounts.map((acc) => (
                  <div
                    key={acc.id}
                    className="flex items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11.5px]"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                  >
                    <span className="truncate font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      <MaskedValue value={acc.name} />
                    </span>
                    <Badge tone="ok">{acc.brokerProviderHint ?? acc.institution}</Badge>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('syncOverwrite.brokerEmptyHint')}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 2. Cloud Drive One-Click Folder Sync (Google Drive / OneDrive / iCloud Drive / Dropbox) */}
      <section
        data-testid="v14-cloud-drive-sync-card"
        className="fv-panel overflow-hidden"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Cloud size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('syncOverwrite.cloudDriveTitle')}
              </h3>
              <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('syncOverwrite.cloudDriveSubtitle')}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="v14-scan-cloud-folders-btn"
            disabled={scanningFolders}
            onClick={() => void loadAll()}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <RefreshCw size={12} strokeWidth={1.85} className={scanningFolders ? 'fv-spin' : ''} />
            <span>
              {scanningFolders ? t('syncOverwrite.scanningFolders') : t('syncOverwrite.refreshFoldersBtn')}
            </span>
          </button>
        </div>

        <div className="space-y-3 p-4">
          {cloudFolders.length > 0 ? (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {cloudFolders.map((folder) => {
                const selected = selectedFolderPath === folder.suggestedSyncPath
                return (
                  <div
                    key={`${folder.provider}-${folder.rootPath}`}
                    data-testid={`v14-cloud-folder-${folder.provider}`}
                    className="flex flex-col justify-between gap-2 rounded-[8px] border p-3"
                    style={{
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: selected ? 'var(--accent)' : 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        <HardDrive size={13.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                        <span>{folder.label}</span>
                      </div>
                      <Badge tone={folder.snapshotFileExists ? 'ok' : 'neutral'}>
                        {folder.snapshotFileExists
                          ? t('syncOverwrite.snapshotExistsBadge')
                          : t('syncOverwrite.snapshotNewBadge')}
                      </Badge>
                    </div>
                    <div className="truncate font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      <MaskedValue value={folder.suggestedSyncPath} />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setSelectedFolderPath(folder.suggestedSyncPath)}
                        className={selected ? 'fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11px]' : 'fv-btn !h-6 !px-2.5 !text-[11px]'}
                      >
                        {selected ? t('syncOverwrite.selectedFolderBadge') : t('syncOverwrite.useFolderBtn')}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div
              className="rounded-[8px] border border-dashed px-3 py-2.5 text-[11.5px]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
            >
              {t('syncOverwrite.noFoldersFound')}
            </div>
          )}

          {/* Target Folder & Passphrase + Push/Pull Overwrite Triggers */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('syncOverwrite.selectedPathLabel')}</span>
              <div className="flex items-center gap-2">
                <input
                  type={privacyBlur ? 'password' : 'text'}
                  autoComplete="off"
                  data-testid="v14-overwrite-folder-input"
                  value={selectedFolderPath}
                  onChange={(e) => setSelectedFolderPath(e.target.value)}
                  placeholder={privacyBlur ? t('syncOverwrite.folderPathPrivacyMasked') : undefined}
                  className="fv-input !h-8 flex-1 !text-[12px]"
                />
                <button
                  type="button"
                  disabled={isDemoMode}
                  onClick={() => void handleBrowseFolder()}
                  className="fv-btn !h-8 !px-2.5 !text-[11.5px]"
                >
                  <FolderOpen size={12.5} strokeWidth={1.85} />
                  <span>{t('syncOverwrite.pickCustomFolderBtn')}</span>
                </button>
              </div>
            </div>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('syncOverwrite.passphraseLabel')}</span>
              <input
                type="password"
                autoComplete="off"
                data-testid="v14-overwrite-passphrase-input"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder={t('syncOverwrite.passphrasePlaceholder')}
                className="fv-input !h-8 !text-[12px]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="sync-overwrite-push-btn"
              disabled={isDemoMode || previewingDir !== null}
              onClick={() => void handleRequestOverwritePreview('push_overwrite_remote')}
              className="fv-btn fv-btn-primary !h-8 !px-3 !text-[12px]"
            >
              <ArrowUpFromLine size={13} strokeWidth={1.9} />
              <span>
                {previewingDir === 'push_overwrite_remote'
                  ? t('syncOverwrite.previewingBtn')
                  : t('syncOverwrite.pushOverwriteBtn')}
              </span>
            </button>
            <button
              type="button"
              data-testid="sync-overwrite-pull-btn"
              disabled={isDemoMode || previewingDir !== null}
              onClick={() => void handleRequestOverwritePreview('pull_overwrite_local')}
              className="fv-btn !h-8 !px-3 !text-[12px]"
            >
              <ArrowDownToLine size={13} strokeWidth={1.9} />
              <span>
                {previewingDir === 'pull_overwrite_local'
                  ? t('syncOverwrite.previewingBtn')
                  : t('syncOverwrite.pullOverwriteBtn')}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* 3. S3-Compatible Encrypted Object Sync Config */}
      <section
        data-testid="v14-s3-sync-config-card"
        className="fv-panel overflow-hidden"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Database size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('syncOverwrite.s3Title')}
              </h3>
              <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('syncOverwrite.s3Subtitle')}
              </p>
            </div>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
            <input
              type="checkbox"
              data-testid="v14-s3-enabled-toggle"
              disabled={isDemoMode}
              checked={s3Enabled}
              onChange={(e) => setS3Enabled(e.target.checked)}
            />
            <span>{t('syncOverwrite.s3EnabledLabel')}</span>
          </label>
        </div>

        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('syncOverwrite.s3PresetLabel')}:
            </span>
            {S3_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                data-testid={`v14-s3-preset-${p.id}`}
                disabled={isDemoMode}
                onClick={() => {
                  setS3Endpoint(p.endpointTemplate)
                  setS3Region(p.region)
                  setS3Addressing(p.addressingStyle)
                }}
                className="fv-btn !h-6 !px-2 !text-[11px]"
              >
                {t(p.labelKey)}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('syncOverwrite.s3EndpointLabel')}</span>
              <input
                type="url"
                data-testid="v14-s3-endpoint-input"
                value={s3Endpoint}
                onChange={(e) => setS3Endpoint(e.target.value)}
                placeholder="https://<account-id>.r2.cloudflarestorage.com"
                className="fv-input !h-8 !text-[12px]"
              />
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('syncOverwrite.s3BucketLabel')}</span>
              <input
                type="text"
                data-testid="v14-s3-bucket-input"
                value={s3Bucket}
                onChange={(e) => setS3Bucket(e.target.value)}
                placeholder="my-gildstep-vault"
                className="fv-input !h-8 !text-[12px]"
              />
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('syncOverwrite.s3RegionLabel')}</span>
              <input
                type="text"
                value={s3Region}
                onChange={(e) => setS3Region(e.target.value)}
                placeholder="auto"
                className="fv-input !h-8 !text-[12px]"
              />
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('syncOverwrite.s3PrefixLabel')}</span>
              <input
                type="text"
                value={s3Prefix}
                onChange={(e) => setS3Prefix(e.target.value)}
                placeholder="gildstep/"
                className="fv-input !h-8 !text-[12px]"
              />
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('syncOverwrite.s3AddressingLabel')}</span>
              <select
                value={s3Addressing}
                onChange={(e) => setS3Addressing(e.target.value as 'path' | 'virtual_host')}
                className="fv-select !h-8 !text-[12px]"
              >
                <option value="path">{t('syncOverwrite.s3PathStyle')}</option>
                <option value="virtual_host">{t('syncOverwrite.s3VirtualHostStyle')}</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('syncOverwrite.s3AccessKeyLabel')}</span>
              <input
                type={privacyBlur ? 'password' : 'text'}
                autoComplete="off"
                value={s3AccessKeyId}
                onChange={(e) => setS3AccessKeyId(e.target.value)}
                className="fv-input !h-8 !text-[12px]"
              />
            </label>
          </div>

          <label className="flex flex-col gap-1 text-[11.5px]">
            <span style={{ color: 'var(--ink-secondary)' }}>{t('syncOverwrite.s3SecretKeyLabel')}</span>
            <input
              type="password"
              autoComplete="off"
              data-testid="v14-s3-secret-input"
              value={s3SecretDraft}
              onChange={(e) => setS3SecretDraft(e.target.value)}
              placeholder={
                s3HasSecret
                  ? t('syncOverwrite.s3SecretPlaceholderSaved')
                  : t('syncOverwrite.s3SecretPlaceholderNew')
              }
              className="fv-input !h-8 !text-[12px]"
            />
          </label>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="v14-s3-clear-btn"
              disabled={isDemoMode || clearingS3}
              onClick={() => void handleClearS3()}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <Trash2 size={12} strokeWidth={1.85} />
              <span>{t('syncOverwrite.s3ClearBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="v14-s3-test-btn"
              disabled={isDemoMode || testingS3 || !s3Endpoint.trim() || !s3Bucket.trim()}
              onClick={() => void handleTestS3()}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <Wifi size={12} strokeWidth={1.85} />
              <span>{t('syncOverwrite.s3TestBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="v14-s3-sync-now-btn"
              disabled={isDemoMode || syncingS3 || !s3Enabled || !s3Endpoint.trim() || !s3Bucket.trim()}
              onClick={() => void handleSyncS3Now()}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <RefreshCw size={12} strokeWidth={1.85} className={syncingS3 ? 'fv-spin' : ''} />
              <span>{syncingS3 ? t('syncOverwrite.s3SyncingBtn') : t('syncOverwrite.s3SyncNowBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="v14-s3-save-btn"
              disabled={isDemoMode || savingS3}
              onClick={() => void handleSaveS3()}
              className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
            >
              <CheckCircle2 size={12} strokeWidth={1.9} />
              <span>{t('syncOverwrite.s3SaveBtn')}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Mandatory Overwrite Confirmation Modal */}
      <Dialog
        open={pendingPreview !== null}
        onClose={() => {
          if (!executingOverwrite) setPendingPreview(null)
        }}
        title={t('syncOverwrite.confirmModalTitle')}
        widthClass="max-w-[640px]"
      >
        {pendingPreview ? (
          <div data-testid="sync-overwrite-confirm-modal" className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="warn">
                {pendingPreview.direction === 'push_overwrite_remote'
                  ? t('syncOverwrite.confirmPushBadge')
                  : t('syncOverwrite.confirmPullBadge')}
              </Badge>
              <Badge tone="ok">
                {t('syncOverwrite.confirmBrokerSafeNote', {
                  count: pendingPreview.protectedBrokerApiAccountCount
                })}
              </Badge>
            </div>

            {/* Warning callout */}
            <div
              className="space-y-1 rounded-[8px] border p-3 text-[12px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle size={14} strokeWidth={2} style={{ color: 'var(--status-warn)' }} />
                <span>{pendingPreview.warningTitle}</span>
              </div>
              <p className="m-0 leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                {pendingPreview.warningMessage}
              </p>
            </div>

            {/* Local vs Remote Comparison */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div
                className="space-y-1 rounded-[8px] border p-3 text-[12px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('syncOverwrite.confirmLocalHeading')}
                </div>
                <div style={{ color: 'var(--ink-secondary)' }}>
                  {t('syncOverwrite.confirmAccounts', { count: pendingPreview.localManualAccountCount })}
                </div>
                <div style={{ color: 'var(--ink-secondary)' }}>
                  {t('syncOverwrite.confirmAssets', { count: pendingPreview.localManualAssetCount })}
                </div>
                <div style={{ color: 'var(--ink-secondary)' }}>
                  {t('syncOverwrite.confirmTransactions', { count: pendingPreview.localManualTransactionCount })}
                </div>
                <div className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('syncOverwrite.confirmTimestamp', { time: pendingPreview.localTimestamp.slice(0, 19).replace('T', ' ') })}
                </div>
              </div>

              <div
                className="space-y-1 rounded-[8px] border p-3 text-[12px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('syncOverwrite.confirmRemoteHeading')}
                </div>
                {!pendingPreview.remoteFileExists ? (
                  <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('syncOverwrite.confirmRemoteMissing')}
                  </p>
                ) : !pendingPreview.remoteReadableWithPassphrase ? (
                  <p className="m-0 text-[11.5px]" style={{ color: 'var(--status-danger)' }}>
                    {t('syncOverwrite.confirmRemoteUnreadable')}
                  </p>
                ) : (
                  <>
                    <div style={{ color: 'var(--ink-secondary)' }}>
                      {t('syncOverwrite.confirmAccounts', { count: pendingPreview.remoteAccountCount ?? 0 })}
                    </div>
                    <div style={{ color: 'var(--ink-secondary)' }}>
                      {t('syncOverwrite.confirmAssets', { count: pendingPreview.remoteAssetCount ?? 0 })}
                    </div>
                    <div style={{ color: 'var(--ink-secondary)' }}>
                      {t('syncOverwrite.confirmTransactions', { count: pendingPreview.remoteTransactionCount ?? 0 })}
                    </div>
                    {pendingPreview.remoteExportedAt ? (
                      <div className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('syncOverwrite.confirmTimestamp', {
                          time: pendingPreview.remoteExportedAt.slice(0, 19).replace('T', ' ')
                        })}
                      </div>
                    ) : null}
                    {pendingPreview.remoteSourceDevice ? (
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {t('syncOverwrite.confirmSourceDevice', {
                          device: privacyBlur ? '••••••' : pendingPreview.remoteSourceDevice
                        })}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-2 rounded-[8px] border p-3 text-[12px]" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
              <input
                type="checkbox"
                data-testid="sync-overwrite-confirm-checkbox"
                checked={confirmChecked}
                onChange={(e) => setConfirmChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span style={{ color: 'var(--ink-primary)' }}>
                {t('syncOverwrite.confirmCheckboxLabel')}
              </span>
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={executingOverwrite}
                onClick={() => setPendingPreview(null)}
                className="fv-btn !h-8 !px-3 !text-[12px]"
              >
                {t('syncOverwrite.confirmCancelBtn')}
              </button>
              <button
                type="button"
                data-testid="sync-overwrite-confirm-execute-btn"
                disabled={
                  executingOverwrite ||
                  !confirmChecked ||
                  (pendingPreview.direction === 'pull_overwrite_local' &&
                    (!pendingPreview.remoteFileExists || !pendingPreview.remoteReadableWithPassphrase))
                }
                onClick={() => void handleConfirmExecuteOverwrite()}
                className="fv-btn fv-btn-primary !h-8 !px-3.5 !text-[12px]"
              >
                {executingOverwrite
                  ? t('syncOverwrite.confirmExecuting')
                  : t('syncOverwrite.confirmExecuteBtn')}
              </button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  )
}
