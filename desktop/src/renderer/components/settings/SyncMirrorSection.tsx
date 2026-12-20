import { useTranslation } from 'react-i18next'
import { useSystemText } from '@renderer/i18n'
import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  FolderOpen,
  Globe,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Upload
} from 'lucide-react'
import {
  computeSyncTargetIdentity,
  type SyncManifestRecord,
  type SyncMirrorMode,
  type SyncRemoteStatus
} from '@shared/types/domain'

function computeWebdavDraftTargetKey(
  rawUrl: string,
  rawUsername: string,
  allowLan: boolean,
  rawRemoteDir = ''
): string {
  const trimmedUrl = rawUrl.trim()
  const trimmedUser = rawUsername.trim()
  const trimmedDir = rawRemoteDir.trim().replace(/^\/+|\/+$/g, '')
  const fullUrl = trimmedDir
    ? `${trimmedUrl.replace(/\/+$/, '')}/${trimmedDir}`
    : trimmedUrl
  const lanFlag = allowLan ? 'lan' : 'https'
  try {
    const parsed = new URL(fullUrl)
    const protocol = parsed.protocol.toLowerCase()
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    const defaultPort = protocol === 'https:' ? '443' : protocol === 'http:' ? '80' : ''
    const port = parsed.port || defaultPort
    const basePath = parsed.pathname.replace(/\/+$/, '') || '/'
    return JSON.stringify([protocol, host, port, trimmedUser, basePath, lanFlag])
  } catch {
    return JSON.stringify(['raw', fullUrl, trimmedUser, lanFlag])
  }
}
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MobileSyncCompanionSection } from '../v192/MobileSyncCompanionSection'

export function SyncMirrorSection() {
  const { t, i18n } = useTranslation('settings')
  const systemText = useSystemText()
  const REMOTE_STATUS_META: Record<SyncRemoteStatus, { label: string; tone: BadgeTone }> = {
    unconfigured: { label: t('sync.unconfigured'), tone: 'neutral' },
    in_sync: { label: t('sync.current'), tone: 'ok' },
    local_ahead: { label: t('sync.local'), tone: 'accent' },
    remote_ahead: { label: t('sync.remote'), tone: 'warn' },
    conflict: { label: t('sync.conflict'), tone: 'danger' },
    unreachable: { label: t('sync.unreachable'), tone: 'danger' }
  }

  const activeProfile = useAppStore((s) => s.activeProfile)
  const syncMirrorStatus = useAppStore((s) => s.syncMirrorStatus)
  const loadingSyncStatus = useAppStore((s) => s.loadingSyncStatus)
  const syncingMirror = useAppStore((s) => s.syncingMirror)
  const loadSyncMirrorStatus = useAppStore((s) => s.loadSyncMirrorStatus)
  const updateSyncMirrorSettings = useAppStore((s) => s.updateSyncMirrorSettings)
  const pickSyncMirrorFolder = useAppStore((s) => s.pickSyncMirrorFolder)
  const testSyncMirrorConnection = useAppStore((s) => s.testSyncMirrorConnection)
  const pushSyncMirrorNow = useAppStore((s) => s.pushSyncMirrorNow)
  const pullSyncMirrorAndRestore = useAppStore((s) => s.pullSyncMirrorAndRestore)
  const pushToast = useAppStore((s) => s.pushToast)

  const [mode, setMode] = useState<SyncMirrorMode>('folder')
  const [folderPath, setFolderPath] = useState('')
  const [webdavUrl, setWebdavUrl] = useState('')
  const [webdavUsername, setWebdavUsername] = useState('')
  const [webdavPasswordDraft, setWebdavPasswordDraft] = useState('')
  const [webdavPasswordDraftTargetKey, setWebdavPasswordDraftTargetKey] = useState<string | null>(
    null
  )
  const [webdavRemoteDir, setWebdavRemoteDir] = useState('Gildstep-Sync')
  const [allowLocalHttpWebdav, setAllowLocalHttpWebdav] = useState(false)
  const [deviceName, setDeviceName] = useState('')
  const [maxSnapshots, setMaxSnapshots] = useState('15')
  const [passphraseDraft, setPassphraseDraft] = useState('')
  const [manualRunPassphrase, setManualRunPassphrase] = useState('')
  const [formDirty, setFormDirty] = useState(false)
  const [hydratedOnce, setHydratedOnce] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [conflictState, setConflictState] = useState<{
    targetIdentity: string
    manifest: SyncManifestRecord
  } | null>(null)
  const [confirmedOverwriteBinding, setConfirmedOverwriteBinding] = useState<{
    targetIdentity: string
    revision: number
    sha256: string
  } | null>(null)
  const [pendingRestoreTarget, setPendingRestoreTarget] = useState<{
    targetIdentity: string
    revision: number
    sha256: string
    deviceName: string
  } | null>(null)

  useEffect(() => {
    void loadSyncMirrorStatus()
  }, [loadSyncMirrorStatus, i18n.language])

  // P0-02-B-2: Do NOT clobber unsaved form edits on background `sync:getStatus` refreshes
  useEffect(() => {
    const s = syncMirrorStatus?.settings
    if (!s) return
    if (formDirty && hydratedOnce) return
    setMode(s.mode)
    setFolderPath(s.folderPath)
    setWebdavUrl(s.webdavUrl)
    setWebdavUsername(s.webdavUsername)
    setWebdavRemoteDir(s.webdavRemoteDir || 'Gildstep-Sync')
    setAllowLocalHttpWebdav(s.allowLocalHttpWebdav)
    setDeviceName(s.deviceName)
    setMaxSnapshots(String(s.maxSnapshots || 15))
    setHydratedOnce(true)
  }, [syncMirrorStatus?.settings, formDirty, hydratedOnce])

  const settings = syncMirrorStatus?.settings ?? null
  const remoteManifest = syncMirrorStatus?.remoteManifest ?? null
  const statusMeta = REMOTE_STATUS_META[syncMirrorStatus?.remoteStatus ?? 'unconfigured']
  const currentTargetIdentity = computeSyncTargetIdentity({
    mode,
    folderPath,
    webdavUrl,
    webdavUsername,
    webdavRemoteDir,
    allowLocalHttpWebdav
  })
  const savedTargetIdentity = settings
    ? (settings.targetIdentity ??
      computeSyncTargetIdentity({
        mode: settings.mode,
        folderPath: settings.folderPath,
        webdavUrl: settings.webdavUrl,
        webdavUsername: settings.webdavUsername,
        webdavRemoteDir: settings.webdavRemoteDir,
        allowLocalHttpWebdav: settings.allowLocalHttpWebdav
      }))
    : ''

  const currentWebdavDraftTargetKey = computeWebdavDraftTargetKey(
    webdavUrl,
    webdavUsername,
    allowLocalHttpWebdav,
    webdavRemoteDir
  )

  // P0-02-B-2: Auto-clear WebDAV password draft whenever mode/URL/username/protocol changes away from the bound target
  useEffect(() => {
    if (
      mode !== 'webdav' ||
      (webdavPasswordDraftTargetKey !== null &&
        webdavPasswordDraftTargetKey !== currentWebdavDraftTargetKey)
    ) {
      setWebdavPasswordDraft('')
      setWebdavPasswordDraftTargetKey(null)
    }
  }, [mode, currentWebdavDraftTargetKey, webdavPasswordDraftTargetKey])

  // P0-03-B: Immediately invalidate stale conflict/overwrite/restore confirmations whenever sync target changes
  useEffect(() => {
    setConflictState(null)
    setConfirmedOverwriteBinding(null)
    setPendingRestoreTarget(null)
  }, [currentTargetIdentity])

  const boundWebdavPasswordDraft =
    mode === 'webdav' &&
    webdavPasswordDraft.length > 0 &&
    webdavPasswordDraftTargetKey === currentWebdavDraftTargetKey
      ? webdavPasswordDraft
      : undefined

  const activeConflictRemote =
    conflictState &&
    conflictState.targetIdentity === currentTargetIdentity &&
    conflictState.targetIdentity === savedTargetIdentity
      ? conflictState.manifest
      : null
  const isForceOverwriteConfirmed =
    Boolean(activeConflictRemote) &&
    confirmedOverwriteBinding !== null &&
    confirmedOverwriteBinding.targetIdentity === currentTargetIdentity &&
    confirmedOverwriteBinding.targetIdentity === savedTargetIdentity &&
    confirmedOverwriteBinding.revision === activeConflictRemote!.revision &&
    confirmedOverwriteBinding.sha256 === activeConflictRemote!.sha256

  const webdavTargetDraftChanged =
    mode === 'webdav' &&
    Boolean(settings?.hasSavedWebdavPassword) &&
    (webdavUrl.trim() !== (settings?.webdavUrl ?? '').trim() ||
      webdavUsername.trim() !== (settings?.webdavUsername ?? '').trim() ||
      allowLocalHttpWebdav !== Boolean(settings?.allowLocalHttpWebdav))

  const hasUnsavedWebdavEdits =
    mode === 'webdav' && (formDirty || webdavPasswordDraft.length > 0)

  const handleResetUnsavedForm = () => {
    if (!settings) return
    setMode(settings.mode)
    setFolderPath(settings.folderPath)
    setWebdavUrl(settings.webdavUrl)
    setWebdavUsername(settings.webdavUsername)
    setWebdavRemoteDir(settings.webdavRemoteDir || 'Gildstep-Sync')
    setAllowLocalHttpWebdav(settings.allowLocalHttpWebdav)
    setDeviceName(settings.deviceName)
    setMaxSnapshots(String(settings.maxSnapshots || 15))
    setWebdavPasswordDraft('')
    setWebdavPasswordDraftTargetKey(null)
    setFormDirty(false)
  }

  const handlePickFolder = async () => {
    const res = await pickSyncMirrorFolder()
    if (!res || !res.ok) return
    if (!res.data.canceled && res.data.folderPath) {
      setFolderPath(res.data.folderPath)
      setFormDirty(true)
    }
  }

  const handleSave = async () => {
    const maxSnap = Math.max(3, Math.min(100, Number.parseInt(maxSnapshots, 10) || 15))
    setSaving(true)
    try {
      const res = await updateSyncMirrorSettings({
        enabled: true,
        mode,
        folderPath: folderPath.trim(),
        webdavUrl: webdavUrl.trim(),
        webdavUsername: webdavUsername.trim(),
        webdavRemoteDir: webdavRemoteDir.trim() || 'Gildstep-Sync',
        allowLocalHttpWebdav,
        deviceName: deviceName.trim() || undefined,
        maxSnapshots: maxSnap,
        ...(passphraseDraft.length > 0 ? { syncPassphrase: passphraseDraft } : {}),
        ...(boundWebdavPasswordDraft ? { webdavPassword: boundWebdavPasswordDraft } : {})
      })
      if (!res) return
      if (!res.ok) {
        pushToast({ tone: 'danger', title: t('sync.failed'), description: res.message })
        return
      }
      setPassphraseDraft('')
      setWebdavPasswordDraft('')
      setWebdavPasswordDraftTargetKey(null)
      setFormDirty(false)
      setConflictState(null)
      setConfirmedOverwriteBinding(null)
      setPendingRestoreTarget(null)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('gildstep:sync-config-changed'))
      }
      pushToast({ tone: 'ok', title: t('sync.saved') })
    } finally {
      setSaving(false)
    }
  }

  const handleClearSecrets = async () => {
    setSaving(true)
    try {
      const res = await updateSyncMirrorSettings({
        clearSyncPassphrase: true,
        clearWebdavPassword: true
      })
      if (res && res.ok) {
        setPassphraseDraft('')
        setWebdavPasswordDraft('')
        setWebdavPasswordDraftTargetKey(null)
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('gildstep:sync-config-changed'))
        }
        pushToast({ tone: 'ok', title: t('sync.cleared') })
      }
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async () => {
    setTesting(true)
    try {
      const res = await testSyncMirrorConnection({
        mode,
        folderPath: folderPath.trim(),
        webdavUrl: webdavUrl.trim(),
        webdavUsername: webdavUsername.trim(),
        webdavPassword: boundWebdavPasswordDraft,
        webdavRemoteDir: webdavRemoteDir.trim() || 'Gildstep-Sync',
        allowLocalHttpWebdav
      })
      if (!res) return
      if (!res.ok) {
        pushToast({ tone: 'danger', title: t('sync.testFailed'), description: res.message })
        return
      }
      if (!res.data || !res.data.ok) {
        pushToast({
          tone: 'danger',
          title: t('sync.testFailed'),
          description: res.data?.message
        })
        return
      }
      pushToast({ tone: 'ok', title: t('sync.tested'), description: res.data.message })
    } finally {
      setTesting(false)
    }
  }

  const handlePush = async (forceOverwriteOnConflict = false) => {
    if (forceOverwriteOnConflict && (!isForceOverwriteConfirmed || !confirmedOverwriteBinding)) {
      pushToast({
        tone: 'warn',
        title: t('sync.confirmFirst'),
        description: t('sync.bind')
      })
      return
    }
    const overwriteBinding = forceOverwriteOnConflict ? confirmedOverwriteBinding : null
    setConflictState(null)
    setConfirmedOverwriteBinding(null)
    const res = await pushSyncMirrorNow(
      forceOverwriteOnConflict && overwriteBinding
        ? {
            passphrase: manualRunPassphrase.length > 0 ? manualRunPassphrase : undefined,
            forceOverwriteOnConflict: true,
            expectedTargetIdentity: overwriteBinding.targetIdentity,
            expectedRevision: overwriteBinding.revision,
            expectedSha256: overwriteBinding.sha256
          }
        : {
            passphrase: manualRunPassphrase.length > 0 ? manualRunPassphrase : undefined,
            forceOverwriteOnConflict: false
          }
    )
    if (!res) return
    if (!res.ok) {
      pushToast({ tone: 'danger', title: t('sync.pushFailed'), description: res.message })
      return
    }
    if (res.data.status === 'conflict') {
      if (res.data.remoteManifest) {
        setConflictState({
          targetIdentity: res.data.targetIdentity ?? (savedTargetIdentity || currentTargetIdentity),
          manifest: res.data.remoteManifest
        })
      }
      pushToast({
        tone: 'warn',
        title: t('sync.blocked'),
        description: res.data.message
      })
      return
    }
    pushToast({ tone: 'ok', title: t('sync.pushed'), description: res.data.message })
  }

  const handleVerifyRemote = async () => {
    const res = await pullSyncMirrorAndRestore({
      passphrase: manualRunPassphrase.length > 0 ? manualRunPassphrase : undefined,
      verifyOnly: true
    })
    if (!res) return
    if (!res.ok) {
      pushToast({ tone: 'danger', title: t('sync.invalid'), description: res.message })
      return
    }
    if (res.data.status === 'no_remote_backup') {
      pushToast({
        tone: 'info',
        title: t('sync.empty'),
        description: res.data.message
      })
      return
    }
    pushToast({ tone: 'ok', title: t('sync.verified'), description: res.data.message })
  }

  const openRestoreConfirm = (manifest: SyncManifestRecord | null) => {
    if (!manifest) return
    setPendingRestoreTarget({
      targetIdentity: savedTargetIdentity || currentTargetIdentity,
      revision: manifest.revision,
      sha256: manifest.sha256,
      deviceName: manifest.deviceName
    })
  }

  const handleRestoreRemote = async () => {
    const target = pendingRestoreTarget
    setPendingRestoreTarget(null)
    if (!target || target.targetIdentity !== currentTargetIdentity) return
    const res = await pullSyncMirrorAndRestore({
      passphrase: manualRunPassphrase.length > 0 ? manualRunPassphrase : undefined,
      verifyOnly: false,
      expectedRevision: target.revision,
      expectedSha256: target.sha256
    })
    if (!res) return
    if (!res.ok) {
      pushToast({ tone: 'danger', title: t('sync.restoreFailed'), description: res.message })
      void loadSyncMirrorStatus()
      return
    }
    if (res.data.status === 'no_remote_backup') {
      pushToast({
        tone: 'info',
        title: t('sync.empty'),
        description: res.data.message
      })
      return
    }
    setConflictState(null)
    setConfirmedOverwriteBinding(null)
    pushToast({ tone: 'ok', title: t('sync.restored'), description: res.data.message })
  }

  return (
    <div className="flex flex-col gap-4">
    <section className="fv-panel p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Cloud size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[14px] font-semibold">
              {t('sync.title')}
            </h2>
            <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
          </div>
          <p className="mt-1 mb-0 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
            {t('sync.hint')}
          </p>
        </div>

        <button
          type="button"
          disabled={loadingSyncStatus}
          onClick={() => void loadSyncMirrorStatus()}
          className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
        >
          <RefreshCw size={12} strokeWidth={1.75} className={loadingSyncStatus ? 'animate-spin' : ''} />
          <span>{t('sync.refresh')}</span>
        </button>
      </div>

      {settings?.secretError ? (
        <div
          role="alert"
          className="mb-4 flex items-start gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
          style={{
            backgroundColor: 'var(--status-danger-soft)',
            borderColor: 'var(--status-danger-border)',
            color: 'var(--status-danger)'
          }}
        >
          <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
          <span>{systemText(settings.secretError)}</span>
        </div>
      ) : null}

      {activeProfile === 'demo' ? (
        <div
          className="mb-4 flex items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <AlertTriangle size={14} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
          <span>{t('sync.demo')}</span>
        </div>
      ) : null}

      {/* Mode Switcher */}
      <div className="mb-4 flex flex-wrap items-center">
        <div
          role="tablist"
          aria-label={t('sync.title')}
          data-testid="sync-channel-switcher"
          className="fv-segmented flex-wrap"
        >
          <button
            type="button"
            role="tab"
            data-testid="sync-mode-folder-btn"
            aria-selected={mode === 'folder'}
            data-active={mode === 'folder' ? 'true' : 'false'}
            onClick={() => {
              setMode('folder')
              setFormDirty(true)
            }}
            className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
          >
            <FolderOpen
              size={13.5}
              strokeWidth={mode === 'folder' ? 1.9 : 1.75}
              style={{ color: mode === 'folder' ? 'var(--accent)' : 'var(--ink-muted)' }}
            />
            <span>{t('sync.folder')}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="sync-mode-webdav-btn"
            aria-selected={mode === 'webdav'}
            data-active={mode === 'webdav' ? 'true' : 'false'}
            onClick={() => {
              setMode('webdav')
              setFormDirty(true)
            }}
            className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
          >
            <Globe
              size={13.5}
              strokeWidth={mode === 'webdav' ? 1.9 : 1.75}
              style={{ color: mode === 'webdav' ? 'var(--accent)' : 'var(--ink-muted)' }}
            />
            <span>{t('sync.webdav')}</span>
          </button>
        </div>
      </div>

      {/* Mode-specific Target Inputs */}
      {mode === 'folder' ? (
        <div className="mb-4 flex flex-col gap-2">
          <label className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
            {t('sync.path')}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={folderPath}
              onChange={(e) => {
                setFolderPath(e.target.value)
                setFormDirty(true)
              }}
              placeholder={t('sync.example')}
              className="fv-input min-w-[280px] flex-1 font-mono text-[12px]"
            />
            <button type="button" onClick={() => void handlePickFolder()} className="fv-btn">
              <FolderOpen size={14} strokeWidth={1.75} />
              <span>{t('sync.choose')}</span>
            </button>
          </div>
          <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('sync.folderHint')}
          </p>
        </div>
      ) : (
        <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1 text-[12px]">
            <span style={{ color: 'var(--ink-secondary)' }}>{t('sync.server')}</span>
            <input
              type="text"
              value={webdavUrl}
              onChange={(e) => {
                setWebdavUrl(e.target.value)
                setFormDirty(true)
              }}
              placeholder="https://dav.jianguoyun.com/dav"
              className="fv-input font-mono text-[12px]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px]">
            <span style={{ color: 'var(--ink-secondary)' }}>{t('sync.subfolder')}</span>
            <input
              type="text"
              value={webdavRemoteDir}
              onChange={(e) => {
                setWebdavRemoteDir(e.target.value)
                setFormDirty(true)
              }}
              placeholder="Gildstep-Sync"
              className="fv-input font-mono text-[12px]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px]">
            <span style={{ color: 'var(--ink-secondary)' }}>{t('sync.user')}</span>
            <input
              type="text"
              value={webdavUsername}
              onChange={(e) => {
                setWebdavUsername(e.target.value)
                setFormDirty(true)
              }}
              placeholder={t('sync.account')}
              className="fv-input text-[12px]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px]">
            <span className="flex items-center justify-between" style={{ color: 'var(--ink-secondary)' }}>
              <span>{t('sync.password')}</span>
              {settings?.webdavPasswordCredentialState === 'decryption_failed' ? (
                <Badge tone="danger">{t('decryptFailed')}</Badge>
              ) : settings?.webdavPasswordCredentialState === 'reauth_required' ? (
                <Badge tone="warn">{t('reauthorize')}</Badge>
              ) : webdavTargetDraftChanged ? (
                <Badge tone="warn">{t('sync.changed')}</Badge>
              ) : settings?.hasSavedWebdavPassword ? (
                <Badge tone="ok">{t('sync.secure')}</Badge>
              ) : null}
            </span>
            <input
              type="password"
              value={webdavPasswordDraft}
              onChange={(e) => {
                const nextVal = e.target.value
                setWebdavPasswordDraft(nextVal)
                setWebdavPasswordDraftTargetKey(nextVal.length > 0 ? currentWebdavDraftTargetKey : null)
              }}
              placeholder={
                webdavTargetDraftChanged
                  ? t('sync.newPassword')
                  : settings?.webdavPasswordCredentialState === 'decryption_failed'
                    ? t('sync.decryption')
                    : settings?.hasSavedWebdavPassword
                      ? t('sync.keepPassword')
                      : t('sync.enterPassword')
              }
              className="fv-input text-[12px]"
            />
          </label>
          <label className="col-span-1 flex items-center gap-2 text-[12px] md:col-span-2">
            <input
              type="checkbox"
              checked={allowLocalHttpWebdav}
              onChange={(e) => {
                setAllowLocalHttpWebdav(e.target.checked)
                setFormDirty(true)
              }}
            />
            <span style={{ color: 'var(--ink-secondary)' }}>
              {t('sync.lan')}
            </span>
          </label>
        </div>
      )}

      {/* Device Identity & Encryption Passphrase */}
      <div
        className="mb-4 grid grid-cols-1 gap-3 rounded-[var(--radius-md)] border p-3.5 md:grid-cols-3"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <label className="flex flex-col gap-1 text-[12px]">
          <span style={{ color: 'var(--ink-secondary)' }}>{t('sync.device')}</span>
          <input
            type="text"
            value={deviceName}
            onChange={(e) => {
              setDeviceName(e.target.value)
              setFormDirty(true)
            }}
            placeholder="Desktop-XXXX"
            className="fv-input text-[12px]"
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px]">
          <span style={{ color: 'var(--ink-secondary)' }}>
            {mode === 'folder'
              ? t('sync.keep')
              : t('sync.folderOnly')}
          </span>
          <input
            type="number"
            min="3"
            max="100"
            disabled={mode === 'webdav'}
            value={maxSnapshots}
            onChange={(e) => {
              setMaxSnapshots(e.target.value)
              setFormDirty(true)
            }}
            className="fv-input tabular-nums text-[12px]"
          />
          {mode === 'webdav' ? (
            <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('sync.cleanup')}
            </span>
          ) : null}
        </label>
        <label className="flex flex-col gap-1 text-[12px]">
          <span className="flex items-center justify-between" style={{ color: 'var(--ink-secondary)' }}>
            <span>{t('sync.passphrase')}</span>
            {settings?.passphraseCredentialState === 'decryption_failed' ? (
              <Badge tone="danger">{t('decryptFailed')}</Badge>
            ) : settings?.hasSavedPassphrase ? (
              <Badge tone="ok">{t('sync.dpapi')}</Badge>
            ) : null}
          </span>
          <input
            type="password"
            value={passphraseDraft}
            onChange={(e) => setPassphraseDraft(e.target.value)}
            placeholder={
              settings?.passphraseCredentialState === 'decryption_failed'
                ? t('sync.reenter')
                : settings?.hasSavedPassphrase
                  ? t('sync.keepSecret')
                  : t('sync.optional')
            }
            className="fv-input text-[12px]"
          />
        </label>
      </div>

      {/* Save / Test Action Row */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="fv-btn fv-btn-primary"
          >
            <CheckCircle2 size={14} strokeWidth={1.85} />
            <span>{saving ? t('saving') : t('sync.save')}</span>
          </button>
          <button
            type="button"
            data-testid="sync-test-connection-btn"
            disabled={testing || hasUnsavedWebdavEdits}
            title={hasUnsavedWebdavEdits ? t('sync.saveBeforeTest') : undefined}
            onClick={() => void handleTest()}
            className="fv-btn"
          >
            <ShieldCheck size={14} strokeWidth={1.75} />
            <span>{testing ? t('sync.testing') : t('sync.test')}</span>
          </button>
          {hasUnsavedWebdavEdits ? (
            <span
              data-testid="sync-test-save-first-hint"
              className="text-[11.5px]"
              style={{ color: 'var(--status-warn)' }}
            >
              {t('sync.saveBeforeTest')}
            </span>
          ) : null}
          {formDirty && settings ? (
            <button
              type="button"
              disabled={saving}
              onClick={handleResetUnsavedForm}
              className="fv-btn"
            >
              <span>{t('sync.undo')}</span>
            </button>
          ) : null}
          {settings?.hasSavedPassphrase || settings?.hasSavedWebdavPassword ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleClearSecrets()}
              className="fv-btn"
            >
              <KeyRound size={14} strokeWidth={1.75} />
              <span>{t('sync.clear')}</span>
            </button>
          ) : null}
        </div>
        {settings ? (
          <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('sync.identity', { device: settings.deviceId.slice(0, 14), revision: settings.lastSyncedRevision })}
          </span>
        ) : null}
      </div>

      {/* Live Remote Status + Push / Pull Bar */}
      <div
        className="rounded-[var(--radius-md)] border p-3.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <div className="mb-2.5 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
          {syncMirrorStatus?.statusMessage ? systemText(syncMirrorStatus.statusMessage) : t('sync.check')}
        </div>

        {remoteManifest ? (
          <div
            className="mb-3 grid grid-cols-1 gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[11.5px] sm:grid-cols-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div>
              <strong>{t('sync.latest', { revision: remoteManifest.revision, device: remoteManifest.deviceName })}</strong>
            </div>
            <div>{t('sync.updated', { date: remoteManifest.updatedAt.replace('T', ' ').slice(0, 19) })}</div>
            <div className="font-mono">
              SHA-256 {remoteManifest.sha256.slice(0, 12)}… · {(remoteManifest.sizeBytes / 1024).toFixed(1)} KiB
            </div>
          </div>
        ) : null}

        {activeConflictRemote ? (
          <div
            className="mb-3 flex flex-col gap-2 rounded-[var(--radius-sm)] border p-3 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)'
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--status-danger)' }}>
              <AlertTriangle size={14} strokeWidth={1.85} />
              <span>
                {t('sync.newer', { device: activeConflictRemote.deviceName, revision: activeConflictRemote.revision })}{' SHA-256 '}
                <code className="font-mono">{activeConflictRemote.sha256.slice(0, 12)}…</code>
              </span>
            </div>
            <label className="flex items-center gap-2 text-[11.5px]" style={{ color: 'var(--ink-primary)' }}>
              <input
                type="checkbox"
                checked={isForceOverwriteConfirmed}
                onChange={(e) =>
                  setConfirmedOverwriteBinding(
                    e.target.checked
                      ? {
                          targetIdentity: currentTargetIdentity,
                          revision: activeConflictRemote.revision,
                          sha256: activeConflictRemote.sha256
                        }
                      : null
                  )
                }
              />
              <span>
                {t('sync.overwrite', { revision: activeConflictRemote.revision, hash: activeConflictRemote.sha256.slice(0, 12) })}
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={syncingMirror}
                onClick={() => openRestoreConfirm(activeConflictRemote)}
                className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
              >
                <Download size={12} strokeWidth={1.85} />
                <span>{t('sync.recommended', { revision: activeConflictRemote.revision })}</span>
              </button>
              <button
                type="button"
                disabled={syncingMirror || !isForceOverwriteConfirmed}
                onClick={() => void handlePush(true)}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <Upload size={12} strokeWidth={1.75} />
                <span>
                  {(settings?.mode ?? mode) === 'folder'
                    ? t('sync.forceFolder')
                    : t('sync.forceWebdav')}
                </span>
              </button>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="password"
            value={manualRunPassphrase}
            onChange={(e) => setManualRunPassphrase(e.target.value)}
            placeholder={
              settings?.hasSavedPassphrase
                ? t('sync.override')
                : t('sync.oneTime')
            }
            className="fv-input min-w-[240px] flex-1 text-[12px]"
          />
          <button
            type="button"
            disabled={syncingMirror || activeProfile !== 'real'}
            onClick={() => void handlePush(false)}
            className="fv-btn fv-btn-primary"
          >
            <Upload size={14} strokeWidth={1.85} />
            <span>{syncingMirror ? t('processing') : t('sync.push')}</span>
          </button>
          <button
            type="button"
            disabled={syncingMirror}
            onClick={() => void handleVerifyRemote()}
            className="fv-btn"
          >
            <ShieldCheck size={14} strokeWidth={1.75} />
            <span>{t('sync.verify')}</span>
          </button>
          <button
            type="button"
            disabled={syncingMirror || activeProfile !== 'real' || !remoteManifest}
            onClick={() => openRestoreConfirm(remoteManifest)}
            className="fv-btn"
          >
            <Download size={14} strokeWidth={1.75} />
            <span>{t('sync.restore')}</span>
          </button>
        </div>

        {pendingRestoreTarget ? (
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)'
            }}
          >
            <span>
              <strong>{t('sync.question', { device: pendingRestoreTarget.deviceName, revision: pendingRestoreTarget.revision, hash: pendingRestoreTarget.sha256.slice(0, 12) })}</strong>
              {' '}{t('sync.before')}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPendingRestoreTarget(null)}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={syncingMirror}
                onClick={() => void handleRestoreRemote()}
                className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
              >
                {t('sync.confirmRestore')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </section>

    <MobileSyncCompanionSection manualPassphrase={manualRunPassphrase} />
    </div>
  )
}
