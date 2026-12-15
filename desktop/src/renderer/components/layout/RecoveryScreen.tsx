import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import {
  AlertOctagon,
  ArchiveRestore,
  FolderOpen,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldAlert,
  Upload
} from 'lucide-react'
import type { BackupFileEntry, DbHealthState } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { TitleBar } from './TitleBar'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function RecoveryScreen() {
  const { t, i18n } = useTranslation('shell')
  const STATE_COPY: Record<
    Exclude<DbHealthState, 'healthy'>,
    { title: string; summary: string; badge: string; tone: 'warn' | 'danger' }
  > = {
    file_locked: {
      title: t('recovery.busyTitle'),
      summary:
        t('recovery.busyHint'),
      badge: t('recovery.busy'),
      tone: 'warn'
    },
    corrupted_readonly: {
      title: t('recovery.corruptTitle'),
      summary:
        t('recovery.corruptHint'),
      badge: t('recovery.corrupt'),
      tone: 'danger'
    },
    schema_too_new: {
      title: t('recovery.newerTitle'),
      summary:
        t('recovery.newerHint'),
      badge: t('recovery.newer'),
      tone: 'warn'
    },
    engine_unavailable: {
      title: t('recovery.engineTitle'),
      summary:
        t('recovery.engineHint'),
      badge: t('recovery.engine'),
      tone: 'danger'
    }
  }

  const dbHealth = useAppStore((s) => s.dbHealth)
  const backups = useAppStore((s) => s.backups)
  const retryOpenDatabase = useAppStore((s) => s.retryOpenDatabase)
  const restoreFromBackup = useAppStore((s) => s.restoreFromBackup)
  const pushToast = useAppStore((s) => s.pushToast)

  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [passphrase, setPassphrase] = useState('')
  const [restoreError, setRestoreError] = useState<string | null>(null)

  if (!dbHealth || dbHealth.state === 'healthy') return null

  const copy = STATE_COPY[dbHealth.state]
  const restorableSnapshots = backups.filter(
    (b) => b.category === 'auto' || b.category === 'pre_migration'
  )

  const handleRetry = async () => {
    setBusyAction('retry')
    setRestoreError(null)
    await retryOpenDatabase()
    setBusyAction(null)
  }

  const handleRestoreSnapshot = async (entry: BackupFileEntry) => {
    setBusyAction(entry.fullPath)
    setRestoreError(null)
    const res = await restoreFromBackup(entry.fullPath)
    setBusyAction(null)
    if (!res.ok) {
      setRestoreError(res.message || t('recovery.snapshotFailed'))
    }
  }

  const handleRestoreExternal = async () => {
    setBusyAction('external')
    setRestoreError(null)
    // Preserve leading/trailing spaces verbatim to match BackupModal.tsx
    const res = await restoreFromBackup(undefined, passphrase || undefined)
    setBusyAction(null)
    if (!res.ok && res.error !== 'CANCELLED') {
      setRestoreError(res.message || t('recovery.backupFailed'))
    }
  }

  const openDir = async (target: 'backups' | 'logs' | 'corrupted') => {
    const res = await window.folioApi?.openPathInExplorer?.({ target })
    if (res && !res.ok) {
      pushToast({ tone: 'warn', title: t('recovery.folderFailed'), description: res.message })
    }
  }

  return (
    <div
      className="flex h-full w-full flex-col"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        backgroundImage: 'radial-gradient(760px circle at 50% 0%, var(--accent-soft), transparent 68%)',
        color: 'var(--ink-primary)'
      }}
    >
      <TitleBar minimal />

      <div className="flex-1 overflow-y-auto px-6 py-8">
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5">
          {/* Primary Diagnostic Panel */}
          <section
            className="overflow-hidden rounded-[12px] border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor:
                copy.tone === 'danger' ? 'var(--status-danger-border)' : 'var(--status-warn-border)',
              boxShadow: 'var(--shadow-modal)'
            }}
          >
            <div
              className="h-[2px] w-full"
              style={{
                backgroundColor: copy.tone === 'danger' ? 'var(--status-danger)' : 'var(--status-warn)'
              }}
            />

            <div className="p-5">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div
                    className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border"
                    style={{
                      backgroundColor:
                        copy.tone === 'danger' ? 'var(--status-danger-soft)' : 'var(--status-warn-soft)',
                      borderColor:
                        copy.tone === 'danger'
                          ? 'var(--status-danger-border)'
                          : 'var(--status-warn-border)',
                      color: copy.tone === 'danger' ? 'var(--status-danger)' : 'var(--status-warn)'
                    }}
                  >
                    {dbHealth.state === 'file_locked' ? (
                      <Lock size={19} strokeWidth={1.85} />
                    ) : dbHealth.state === 'corrupted_readonly' ? (
                      <AlertOctagon size={19} strokeWidth={1.85} />
                    ) : (
                      <ShieldAlert size={19} strokeWidth={1.85} />
                    )}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="m-0 text-[16px] font-semibold tracking-[-0.015em]">
                        {copy.title}
                      </h1>
                      <Badge tone={copy.tone}>{copy.badge}</Badge>
                    </div>
                    <p
                      className="mt-1.5 mb-0 text-[12.5px] leading-[1.6]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {copy.summary}
                    </p>
                  </div>
                </div>
              </div>

              {/* Diagnostic Key-Value Grid */}
              <div
                className="mt-4 grid grid-cols-1 gap-2 rounded-[8px] border p-3.5 text-[12px] sm:grid-cols-2"
                style={{
                  backgroundColor: 'var(--bg-drawer)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div>
                  <span style={{ color: 'var(--ink-muted)' }}>{t('recovery.path')} </span>
                  <span className="font-mono break-all" style={{ color: 'var(--ink-primary)' }}>
                    {dbHealth.dbPath}
                  </span>
                </div>
                <div>
                  <span style={{ color: 'var(--ink-muted)' }}>{t('recovery.gate')} </span>
                  <span className="font-mono" style={{ color: 'var(--ink-primary)' }}>
                    {dbHealth.writeGate}
                  </span>
                  {dbHealth.errorCode ? (
                    <span className="ml-2 font-mono" style={{ color: 'var(--status-danger)' }}>
                      ({dbHealth.errorCode})
                    </span>
                  ) : null}
                </div>
                {dbHealth.quarantineDir ? (
                  <div className="sm:col-span-2">
                    <span style={{ color: 'var(--ink-muted)' }}>{t('recovery.quarantine')} </span>
                    <span className="font-mono break-all" style={{ color: 'var(--ink-primary)' }}>
                      {dbHealth.quarantineDir}
                    </span>
                  </div>
                ) : null}
                {dbHealth.detectedSchemaVersion != null ? (
                  <div className="sm:col-span-2">
                    <span style={{ color: 'var(--ink-muted)' }}>{t('recovery.version')} </span>
                    <span className="tabular-nums">
                      {t('recovery.detected', { found: dbHealth.detectedSchemaVersion, supported: dbHealth.expectedSchemaVersion })}
                    </span>
                  </div>
                ) : null}
                {dbHealth.message ? (
                  <div className="sm:col-span-2">
                    <span style={{ color: 'var(--ink-muted)' }}>{t('recovery.details')} </span>
                    <span style={{ color: 'var(--ink-secondary)' }}>{dbHealth.message}</span>
                  </div>
                ) : null}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRetry()}
                  className={`fv-btn ${dbHealth.state === 'file_locked' ? 'fv-btn-primary' : ''}`}
                >
                  <RefreshCw
                    size={13.5}
                    strokeWidth={1.85}
                    className={busyAction === 'retry' ? 'fv-spin' : ''}
                  />
                  <span>{t('recovery.retry')}</span>
                </button>

                {dbHealth.quarantineDir ? (
                  <button
                    type="button"
                    onClick={() => void openDir('corrupted')}
                    className="fv-btn"
                  >
                    <FolderOpen size={13.5} strokeWidth={1.75} />
                    <span>{t('recovery.openQuarantine')}</span>
                  </button>
                ) : null}

                <button type="button" onClick={() => void openDir('backups')} className="fv-btn">
                  <HardDrive size={13.5} strokeWidth={1.75} />
                  <span>{t('recovery.openBackups')}</span>
                </button>

                <button type="button" onClick={() => void openDir('logs')} className="fv-btn fv-btn-ghost">
                  <span>{t('recovery.logs')}</span>
                </button>
              </div>
            </div>
          </section>

          {restoreError ? (
            <div
              className="rounded-[10px] border px-3.5 py-2.5 text-[12.5px]"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              {restoreError}
            </div>
          ) : null}

          {/* Verified Local Auto Snapshots */}
          <section className="fv-panel overflow-hidden">
            <div
              className="flex items-center justify-between border-b px-5 py-3.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div>
                <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em]">{t('recovery.snapshots')}</h2>
                <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('recovery.SnapshotsHint')}
                </p>
              </div>
              <Badge tone="neutral">{t('recovery.available', { total: restorableSnapshots.length })}</Badge>
            </div>

            {restorableSnapshots.length === 0 ? (
              <div className="px-5 py-8 text-center text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('recovery.empty')}
              </div>
            ) : (
              <div>
                {restorableSnapshots.map((entry) => (
                  <div
                    key={entry.fullPath}
                    className="fv-table-row flex items-center justify-between gap-3 px-5 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-[12.5px] font-medium">
                          {entry.fileName}
                        </span>
                        <Badge tone={entry.category === 'pre_migration' ? 'accent' : 'neutral'}>
                          {entry.category === 'pre_migration' ? t('recovery.rollback') : t('recovery.automatic')}
                        </Badge>
                      </div>
                      <div
                        className="mt-0.5 text-[11.5px] tabular-nums"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {new Date(entry.createdAt).toLocaleString(i18n.language)} · {formatBytes(entry.sizeBytes)}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleRestoreSnapshot(entry)}
                      className="fv-btn shrink-0"
                    >
                      <ArchiveRestore size={13.5} strokeWidth={1.75} />
                      <span>{busyAction === entry.fullPath ? t('recovery.restoring') : t('recovery.restore')}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* External .db or .gsbackup Restore */}
          <section className="fv-panel p-5">
            <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em]">{t('recovery.external')}</h2>
            <p className="mt-1 mb-3.5 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              {t('recovery.decrypt')}
            </p>
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <input
                type="password"
                autoComplete="off"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder={t('recovery.passphrase')}
                className="fv-input flex-1"
              />
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleRestoreExternal()}
                className="fv-btn fv-btn-primary shrink-0"
              >
                <Upload size={13.5} strokeWidth={1.85} />
                <span>{busyAction === 'external' ? t('recovery.verifying') : t('recovery.choose')}</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
