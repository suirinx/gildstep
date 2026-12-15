import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import {
  FolderOpen,
  HardDriveDownload,
  RefreshCw,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react'
import type { BackupDrillSourceKind } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'

const GITHUB_RELEASE_URL_PREFIX = 'https://github.com/suirinx/gildstep/releases'

export function isAllowedGithubReleaseUrl(url: string | null | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.href.startsWith(GITHUB_RELEASE_URL_PREFIX)
  } catch {
    return false
  }
}

export interface V7SettingsSectionsProps {
  /** Optional initial drill source kind (primarily for tests) */
  initialDrillKind?: BackupDrillSourceKind
}

export function V7SettingsSections({
  initialDrillKind = 'auto_snapshot'
}: V7SettingsSectionsProps) {
  const { t, i18n } = useTranslation('settings')

  const lastBackupDrill = useAppStore((s) => s.lastBackupDrill)
  const runningBackupDrill = useAppStore((s) => s.runningBackupDrill)
  const loadLastBackupDrill = useAppStore((s) => s.loadLastBackupDrill)
  const runBackupSandboxDrill = useAppStore((s) => s.runBackupSandboxDrill)
  const pickEncryptedBackupFile = useAppStore((s) => s.pickEncryptedBackupFile)
  const pushToast = useAppStore((s) => s.pushToast)

  const [drillSourceKind, setDrillSourceKind] = useState<BackupDrillSourceKind>(initialDrillKind)
  const [selectedBackupToken, setSelectedBackupToken] = useState<string | null>(null)
  const [selectedBackupFileName, setSelectedBackupFileName] = useState<string | null>(null)
  const [pickingBackupFile, setPickingBackupFile] = useState(false)
  const [drillPassphrase, setDrillPassphrase] = useState('')
  const [drillValidationError, setDrillValidationError] = useState<string | null>(null)

  useEffect(() => setDrillValidationError(null), [i18n.language])

  useEffect(() => {
    void loadLastBackupDrill()
  }, [loadLastBackupDrill])

  const encryptedReady =
    drillSourceKind === 'auto_snapshot' ||
    (Boolean(selectedBackupToken) && drillPassphrase.length > 0)

  const handlePickEncryptedFile = async () => {
    setDrillValidationError(null)
    setPickingBackupFile(true)
    try {
      const res = await pickEncryptedBackupFile()
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'CANCELLED') {
          setDrillValidationError(res.message)
        }
        return
      }
      if (res.data.selected && res.data.selectionToken) {
        setSelectedBackupToken(res.data.selectionToken)
        setSelectedBackupFileName(res.data.fileName)
      }
    } finally {
      setPickingBackupFile(false)
    }
  }

  const handleRunSandboxDrill = async () => {
    setDrillValidationError(null)
    if (drillSourceKind === 'encrypted_hfbackup') {
      if (!selectedBackupToken) {
        setDrillValidationError(t('drill.required'))
        return
      }
      if (drillPassphrase.length === 0) {
        setDrillValidationError(t('drill.password'))
        return
      }
    }

    const res = await runBackupSandboxDrill(
      drillSourceKind === 'encrypted_hfbackup'
        ? {
            sourceKind: 'encrypted_hfbackup',
            selectionToken: selectedBackupToken ?? undefined,
            passphrase: drillPassphrase
          }
        : { sourceKind: 'auto_snapshot' }
    )
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'CANCELLED') {
        setDrillValidationError(res.message)
        pushToast({ tone: 'danger', title: t('drill.failed'), description: res.message })
      }
      return
    }
    setDrillPassphrase('')
    pushToast({
      tone: res.data.passed ? 'ok' : 'danger',
      title: res.data.passed
        ? t('drill.success', { tables: res.data.tableCount, entries: res.data.ledgerEventCount })
        : t('drill.issues'),
      description: res.data.errorMessage ?? t('drill.duration', { ms: res.data.durationMs })
    })
  }

  return (
    <section id="backup-drill-section" className="fv-panel overflow-hidden">
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex items-center gap-2">
          <HardDriveDownload size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('drill.title')}
          </h2>
        </div>
        {lastBackupDrill ? (
          <Badge tone={lastBackupDrill.passed ? 'ok' : 'danger'}>
            {lastBackupDrill.passed ? t('drill.passed') : t('drill.notPassed')}
          </Badge>
        ) : (
          <Badge tone="neutral">{t('drill.none')}</Badge>
        )}
      </div>

      <div className="space-y-3.5 p-4">
        <p className="m-0 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
          {t('drill.hint')}{' '}
          <strong>{t('drill.isolation')}</strong>
        </p>

        {/* Last Drill Telemetry */}
        {lastBackupDrill ? (
          <div
            className="grid grid-cols-2 gap-2.5 rounded-[6px] border p-3 text-[12px] sm:grid-cols-4"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('drill.time')}
              </div>
              <div className="mt-0.5 font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                {lastBackupDrill.executedAt.replace('T', ' ').slice(0, 16)}
              </div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('drill.integrity')}
              </div>
              <div className="mt-0.5 flex items-center gap-1 font-medium">
                {lastBackupDrill.passed ? (
                  <ShieldCheck size={13} style={{ color: 'var(--status-ok)' }} />
                ) : (
                  <ShieldAlert size={13} style={{ color: 'var(--status-danger)' }} />
                )}
                <span style={{ color: lastBackupDrill.passed ? 'var(--status-ok)' : 'var(--status-danger)' }}>
                  {lastBackupDrill.integrityCheckOk && lastBackupDrill.foreignKeyCheckOk
                    ? t('drill.both')
                    : t('drill.detected')}
                </span>
              </div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('drill.checked')}
              </div>
              <div className="mt-0.5 font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                {t('drill.stats', { tables: lastBackupDrill.tableCount, entries: lastBackupDrill.ledgerEventCount })}
              </div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('drill.schema')}
              </div>
              <div className="mt-0.5 font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                v{lastBackupDrill.schemaVersion ?? '--'} · {lastBackupDrill.durationMs}ms
              </div>
            </div>
          </div>
        ) : null}

        {drillValidationError ? (
          <div
            role="alert"
            className="rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            {drillValidationError}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDrillSourceKind('auto_snapshot')
                setDrillValidationError(null)
              }}
              className={drillSourceKind === 'auto_snapshot' ? 'fv-btn fv-btn-primary !h-7' : 'fv-btn !h-7'}
            >
              {t('drill.latest')}
            </button>
            <button
              type="button"
              onClick={() => {
                setDrillSourceKind('encrypted_hfbackup')
                setDrillValidationError(null)
              }}
              className={drillSourceKind === 'encrypted_hfbackup' ? 'fv-btn fv-btn-primary !h-7' : 'fv-btn !h-7'}
            >
              {t('drill.encrypted')}
            </button>
            {drillSourceKind === 'encrypted_hfbackup' ? (
              <>
                <button
                  type="button"
                  disabled={pickingBackupFile}
                  onClick={() => void handlePickEncryptedFile()}
                  className="fv-btn !h-7"
                >
                  <FolderOpen size={12.5} strokeWidth={1.8} />
                  <span>{pickingBackupFile ? t('drill.selecting') : t('drill.select')}</span>
                </button>
                {selectedBackupFileName ? (
                  <Badge tone="accent">{selectedBackupFileName}</Badge>
                ) : (
                  <Badge tone="warn">{t('drill.empty')}</Badge>
                )}
                <input
                  type="password"
                  autoComplete="off"
                  aria-label={t('drill.passphrase')}
                  value={drillPassphrase}
                  onChange={(e) => {
                    setDrillPassphrase(e.target.value)
                    setDrillValidationError(null)
                  }}
                  placeholder={t('drill.enter')}
                  className="fv-input !h-7 w-[220px] font-mono-num !text-[12px]"
                />
              </>
            ) : null}
          </div>

          <button
            type="button"
            data-testid="run-backup-drill-btn"
            disabled={runningBackupDrill || !encryptedReady}
            onClick={() => void handleRunSandboxDrill()}
            className="fv-btn fv-btn-primary"
          >
            <RefreshCw size={13} strokeWidth={1.85} className={runningBackupDrill ? 'fv-spin' : ''} />
            <span>{runningBackupDrill ? t('drill.running') : t('drill.run')}</span>
          </button>
        </div>
      </div>
    </section>
  )
}
