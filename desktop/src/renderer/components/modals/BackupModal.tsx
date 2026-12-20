import { useEffect, useState } from 'react'
import {
  Archive,
  FolderOpen,
  HardDriveDownload,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatDate, formatNumber, type AppLocale } from '@shared/i18n/runtime'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'

export interface BackupModalProps {
  open?: boolean
  onClose?: () => void
}

type BackupModalTab = 'snapshots' | 'encrypted_export' | 'restore_external'

function formatSizeKb(locale: AppLocale, bytes: number): string {
  if (bytes < 1024) return `${formatNumber(locale, bytes)} B`
  if (bytes < 1024 * 1024) return `${formatNumber(locale, bytes / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`
  return `${formatNumber(locale, bytes / (1024 * 1024), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MB`
}

export function BackupModal({ open: controlledOpen, onClose: controlledClose }: BackupModalProps) {
  const { t } = useTranslation('entryDialogs')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const activeModal = useAppStore((s) => s.activeModal)
  const closeStoreModal = useAppStore((s) => s.closeModal)
  const backups = useAppStore((s) => s.backups)
  const loadBackups = useAppStore((s) => s.loadBackups)
  const restoreFromBackup = useAppStore((s) => s.restoreFromBackup)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const pushToast = useAppStore((s) => s.pushToast)

  const open = controlledOpen ?? activeModal === 'backup'
  const handleClose = controlledClose ?? closeStoreModal

  const [tab, setTab] = useState<BackupModalTab>('snapshots')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmRestorePath, setConfirmRestorePath] = useState<string | null>(null)

  useEffect(() => setError(null), [locale])

  // Encrypted export state
  const [exportPassphrase, setExportPassphrase] = useState('')
  const [exportPassphraseConfirm, setExportPassphraseConfirm] = useState('')

  // External restore state
  const [externalFilePath, setExternalFilePath] = useState('')
  const [restorePassphrase, setRestorePassphrase] = useState('')

  useEffect(() => {
    if (!open) return
    setError(null)
    setConfirmRestorePath(null)
    setExportPassphrase('')
    setExportPassphraseConfirm('')
    setExternalFilePath('')
    setRestorePassphrase('')
    void loadBackups()
  }, [open, loadBackups])

  const handleCreateSnapshot = async () => {
    setError(null)
    setBusy(true)
    try {
      const res = await runEpochGuarded(
        (api) => api.createAutoSnapshot(),
        (entry) => {
          pushToast({
            tone: 'ok',
            title: t('backup.snapshotCreated'),
            description: entry.fileName
          })
        }
      )
      if (res && !res.ok) {
        setError(ipcErrorText(res.error, locale))
      } else {
        await loadBackups()
      }
    } finally {
      setBusy(false)
    }
  }

  const handleRestoreSnapshot = async (fullPath: string) => {
    setError(null)
    setBusy(true)
    try {
      const res = await restoreFromBackup(fullPath)
      if (!res.ok) {
        setError(ipcErrorText(res.error, locale))
        return
      }
      setConfirmRestorePath(null)
      handleClose()
    } finally {
      setBusy(false)
    }
  }

  const handleExportEncrypted = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (exportPassphrase.length < 6) {
      setError(t('backup.shortPassphrase'))
      return
    }
    if (exportPassphrase !== exportPassphraseConfirm) {
      setError(t('backup.mismatch'))
      return
    }

    setBusy(true)
    try {
      const res = await runEpochGuarded(
        (api) => api.exportEncryptedBackup({ passphrase: exportPassphrase }),
        (data) => {
          pushToast({
            tone: 'ok',
            title: t('backup.exported'),
            description: `${data.filePath} (${formatSizeKb(locale, data.sizeBytes)})`
          })
          setExportPassphrase('')
          setExportPassphraseConfirm('')
        }
      )
      if (res && !res.ok && res.error !== 'CANCELLED') {
        setError(ipcErrorText(res.error, locale))
      }
    } finally {
      setBusy(false)
    }
  }

  const handleExternalRestore = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const res = await restoreFromBackup(
        externalFilePath.trim() || undefined,
        restorePassphrase || undefined
      )
      if (!res.ok) {
        if (res.error !== 'CANCELLED') {
          setError(ipcErrorText(res.error, locale))
        }
        return
      }
      setRestorePassphrase('')
      handleClose()
    } finally {
      setBusy(false)
    }
  }

  const handleOpenBackupsDir = async () => {
    const res = await runEpochGuarded(
      (api) => api.openPathInExplorer({ target: 'backups' }),
      () => {}
    )
    if (res && !res.ok) {
      pushToast({ tone: 'danger', title: t('backup.folderError'), description: ipcErrorText(res.error, locale) })
    }
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('backup.title')}
      description={t('backup.description')}
      widthClass="max-w-[660px]"
      footer={
        <div className="flex w-full items-center justify-between">
          <button
            type="button"
            onClick={() => void handleOpenBackupsDir()}
            className="fv-btn fv-btn-ghost"
          >
            <FolderOpen size={13} strokeWidth={1.75} />
            <span>{t('backup.openFolder')}</span>
          </button>
          <button type="button" onClick={handleClose} className="fv-btn">
            {t('backup.done')}
          </button>
        </div>
      }
    >
      <div
        role="tablist"
        aria-label={t('backup.tabs')}
        className="mb-4 grid grid-cols-3 gap-1 rounded-[6px] border p-1"
        style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
      >
        {(
          [
            { id: 'snapshots', label: t('backup.snapshots'), icon: Archive },
            { id: 'encrypted_export', label: t('backup.encrypted'), icon: Lock },
            { id: 'restore_external', label: t('backup.external'), icon: RotateCcw }
          ] as const
        ).map((item) => {
          const Icon = item.icon
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setTab(item.id)
                setError(null)
              }}
              className="flex h-7 items-center justify-center gap-1.5 rounded-[4px] text-[12px] font-medium transition-colors"
              style={{
                backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                boxShadow: active ? 'var(--shadow-sm)' : 'none'
              }}
            >
              <Icon size={13} strokeWidth={1.75} />
              <span>{item.label}</span>
            </button>
          )
        })}
      </div>

      {error ? (
        <div
          role="alert"
          className="mb-3 rounded-[6px] border px-3 py-2 text-[12px]"
          style={{
            backgroundColor: 'var(--status-danger-soft)',
            borderColor: 'var(--status-danger-border)',
            color: 'var(--status-danger)'
          }}
        >
          {error}
        </div>
      ) : null}

      {tab === 'snapshots' ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              {t('backup.retention')}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCreateSnapshot()}
              className="fv-btn fv-btn-primary shrink-0"
            >
              <HardDriveDownload size={13} strokeWidth={1.85} />
              <span>{busy ? t('backup.creating') : t('backup.create')}</span>
            </button>
          </div>

          <div
            className="max-h-[290px] overflow-auto rounded-[6px] border"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
          >
            {backups.length === 0 ? (
              <div className="p-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('backup.empty')}
              </div>
            ) : (
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}>
                    <th className="px-3 py-2 text-left font-medium">{t('backup.file')}</th>
                    <th className="px-3 py-2 text-left font-medium">{t('backup.type')}</th>
                    <th className="px-3 py-2 text-right font-medium">{t('backup.size')}</th>
                    <th className="px-3 py-2 text-right font-medium">{t('backup.action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.map((b) => (
                    <tr
                      key={b.fullPath}
                      className="border-t transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="px-3 py-2">
                        <div className="font-mono-num text-[12px]" style={{ color: 'var(--ink-primary)' }}>
                          {b.fileName}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {formatDate(locale, b.createdAt, { dateStyle: 'medium', timeStyle: 'medium' })}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <Badge tone={b.category === 'pre_migration' ? 'accent' : 'neutral'}>
                          {b.category === 'auto'
                            ? t('backup.auto')
                            : b.category === 'pre_migration'
                              ? t('backup.rollback')
                              : b.category === 'encrypted'
                                ? t('backup.archive')
                                : t('backup.quarantined')}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num" style={{ color: 'var(--ink-secondary)' }}>
                        {formatSizeKb(locale, b.sizeBytes)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {confirmRestorePath === b.fullPath ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRestoreSnapshot(b.fullPath)}
                              className="fv-btn fv-btn-danger !h-6 !px-2 !text-[11px]"
                            >
                              {t('backup.confirm')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRestorePath(null)}
                              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                            >
                              {t('backup.cancel')}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || b.category === 'corrupted'}
                            onClick={() => setConfirmRestorePath(b.fullPath)}
                            className="fv-btn !h-6 !px-2 !text-[11.5px]"
                          >
                            {t('backup.restore')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : null}

      {tab === 'encrypted_export' ? (
        <form onSubmit={(e) => void handleExportEncrypted(e)} className="space-y-3.5">
          <div
            className="flex items-start gap-2 rounded-[6px] border p-3 text-[12px]"
            style={{
              backgroundColor: 'var(--status-ok-soft)',
              borderColor: 'var(--status-ok-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <ShieldCheck size={15} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--status-ok)' }} />
            <span>
              {t('backup.encryption')}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="bk-pass" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('backup.passphrase')}
              </label>
              <input
                id="bk-pass"
                type="password"
                required
                minLength={6}
                value={exportPassphrase}
                onChange={(e) => setExportPassphrase(e.target.value)}
                className="fv-input"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="bk-pass-confirm" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('backup.repeatPassphrase')}
              </label>
              <input
                id="bk-pass-confirm"
                type="password"
                required
                minLength={6}
                value={exportPassphraseConfirm}
                onChange={(e) => setExportPassphraseConfirm(e.target.value)}
                className="fv-input"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button type="submit" disabled={busy} className="fv-btn fv-btn-primary">
              <Lock size={13} strokeWidth={1.85} />
              <span>{busy ? t('backup.exporting') : t('backup.export')}</span>
            </button>
          </div>
        </form>
      ) : null}

      {tab === 'restore_external' ? (
        <form onSubmit={(e) => void handleExternalRestore(e)} className="space-y-3.5">
          <div
            className="flex items-start gap-2 rounded-[6px] border p-3 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <ShieldAlert size={15} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--status-warn)' }} />
            <span>
              {t('backup.restoreNotice')}
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="bk-ext-path" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('backup.path')}
            </label>
            <input
              id="bk-ext-path"
              value={externalFilePath}
              onChange={(e) => setExternalFilePath(e.target.value)}
              placeholder={t('backup.pathPlaceholder')}
              className="fv-input font-mono-num"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="bk-ext-pass" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('backup.restorePassphrase')}
            </label>
            <input
              id="bk-ext-pass"
              type="password"
              value={restorePassphrase}
              onChange={(e) => setRestorePassphrase(e.target.value)}
              placeholder={t('backup.restorePlaceholder')}
              className="fv-input"
            />
          </div>

          <div className="flex justify-end">
            <button type="submit" disabled={busy} className="fv-btn fv-btn-primary">
              <RotateCcw size={13} strokeWidth={1.85} />
              <span>{busy ? t('backup.restoring') : t('backup.restoreFile')}</span>
            </button>
          </div>
        </form>
      ) : null}
    </Dialog>
  )
}
