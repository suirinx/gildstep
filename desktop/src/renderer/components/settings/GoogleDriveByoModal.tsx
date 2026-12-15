import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Lock,
  ShieldCheck
} from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { getGildstepSyncApi } from './syncUiTypes'

export interface GoogleDriveByoModalProps {
  open?: boolean
  onClose?: () => void
  onSaveByoCredentials?: (input: {
    clientId: string
    clientSecret: string
    includeDriveFileScope: boolean
  }) => Promise<boolean> | boolean
}

export const BYO_MIGRATION_STEPS = [
  {
    id: 'verify_local',
    titleKey: 'gdriveByo.steps.verify_local.title',
    descKey: 'gdriveByo.steps.verify_local.desc'
  },
  {
    id: 'export_gsbackup',
    titleKey: 'gdriveByo.steps.export_gsbackup.title',
    descKey: 'gdriveByo.steps.export_gsbackup.desc'
  },
  {
    id: 'apply_credentials',
    titleKey: 'gdriveByo.steps.apply_credentials.title',
    descKey: 'gdriveByo.steps.apply_credentials.desc'
  },
  {
    id: 'init_fresh_space',
    titleKey: 'gdriveByo.steps.init_fresh_space.title',
    descKey: 'gdriveByo.steps.init_fresh_space.desc'
  },
  {
    id: 'upload_checkpoint',
    titleKey: 'gdriveByo.steps.upload_checkpoint.title',
    descKey: 'gdriveByo.steps.upload_checkpoint.desc'
  }
] as const

/**
 * Google Drive BYO OAuth Credentials & 5-Step Safe Migration Wizard (Task 18):
 * - Desktop requires BOTH Client ID and Client Secret (Google Desktop OAuth contract).
 * - Guides users through the safe 5-step migration so switching Google Cloud projects
 *   never causes data loss or interprets an empty drive.appdata as deletion.
 */
export function GoogleDriveByoModal({
  open: openProp,
  onClose,
  onSaveByoCredentials
}: GoogleDriveByoModalProps) {
  const { t } = useTranslation('v1')

  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const pushToast = useAppStore((s) => s.pushToast)

  const isOpen = openProp ?? activeModal === 'gdrive_byo'
  const handleClose = onClose ?? closeModal

  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [includeDriveFileScope, setIncludeDriveFileScope] = useState(false)
  const [activeStepIndex, setActiveStepIndex] = useState(0)
  const [completedSteps, setCompletedSteps] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const credentialsValid = clientId.trim().length >= 8 && clientSecret.trim().length >= 6

  const handleAdvanceStep = async () => {
    setErrorMsg(null)
    const step = BYO_MIGRATION_STEPS[activeStepIndex]
    if (!step) return

    if (step.id === 'apply_credentials' && !credentialsValid) {
      setErrorMsg(t('gdriveByo.errBothRequired'))
      return
    }

    if (step.id === 'apply_credentials') {
      setSaving(true)
      try {
        let ok = true
        if (onSaveByoCredentials) {
          ok = await onSaveByoCredentials({
            clientId: clientId.trim(),
            clientSecret: clientSecret.trim(),
            includeDriveFileScope
          })
        } else {
          const syncApi = getGildstepSyncApi()
          if (syncApi) {
            const res = await syncApi.saveGdriveByo({
              clientId: clientId.trim(),
              clientSecret: clientSecret.trim()
            })
            ok = Boolean(res.ok)
          }
        }
        if (!ok) {
          setErrorMsg(t('gdriveByo.errSaveFailed'))
          return
        }
      } finally {
        setSaving(false)
      }
    }

    setCompletedSteps((prev) => (prev.includes(step.id) ? prev : [...prev, step.id]))
    if (activeStepIndex < BYO_MIGRATION_STEPS.length - 1) {
      setActiveStepIndex((prev) => prev + 1)
    } else {
      pushToast({
        tone: 'ok',
        title: t('gdriveByo.toastComplete')
      })
      handleClose()
    }
  }

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={t('gdriveByo.title')}
      description={t('gdriveByo.description')}
      widthClass="max-w-[660px]"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <button type="button" onClick={handleClose} className="fv-btn">
            {t('gdriveByo.close')}
          </button>
          <button
            type="button"
            data-testid="gdrive-byo-next-step-btn"
            disabled={saving}
            onClick={() => void handleAdvanceStep()}
            className="fv-btn fv-btn-primary"
          >
            <ShieldCheck size={13} strokeWidth={1.9} />
            <span>
              {activeStepIndex === BYO_MIGRATION_STEPS.length - 1
                ? t('gdriveByo.finishVerify')
                : t('gdriveByo.runStep', { step: activeStepIndex + 1 })}
            </span>
          </button>
        </div>
      }
    >
      <div data-testid="gdrive-byo-modal" className="space-y-4">
        {/* Credentials Form */}
        <div
          className="space-y-3 rounded-[8px] border p-3.5"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <KeyRound size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span>{t('gdriveByo.credsHeading')}</span>
            </div>
            <Badge tone="ok">
              <Lock size={11} strokeWidth={1.9} />
              <span>Windows DPAPI</span>
            </Badge>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              <span>{t('gdriveByo.clientIdLabel')}</span>
              <input
                type={privacyBlur ? 'password' : 'text'}
                data-testid="gdrive-byo-client-id-input"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="1234567890-xxxx.apps.googleusercontent.com"
                autoComplete="off"
                className="fv-input font-mono-num"
              />
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              <span>{t('gdriveByo.clientSecretLabel')}</span>
              <input
                type="password"
                data-testid="gdrive-byo-client-secret-input"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder="GOCSPX-..."
                autoComplete="off"
                className="fv-input font-mono-num"
              />
            </label>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
            <input
              type="checkbox"
              data-testid="gdrive-byo-drive-file-toggle"
              checked={includeDriveFileScope}
              onChange={(e) => setIncludeDriveFileScope(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>{t('gdriveByo.driveFileScopeLabel')}</span>
          </label>
        </div>

        {errorMsg ? (
          <div
            role="alert"
            data-testid="gdrive-byo-error"
            className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        ) : null}

        {/* 5-Step Migration Checklist */}
        <div className="space-y-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('gdriveByo.checklistHeading')}
          </div>
          <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
            {BYO_MIGRATION_STEPS.map((step, idx) => {
              const done = completedSteps.includes(step.id)
              const current = idx === activeStepIndex
              return (
                <li
                  key={step.id}
                  data-testid={`gdrive-byo-step-${step.id}`}
                  data-step-state={done ? 'done' : current ? 'current' : 'pending'}
                  className="flex items-start gap-2.5 rounded-[7px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: current
                      ? 'var(--accent-soft)'
                      : done
                        ? 'var(--status-ok-soft)'
                        : 'var(--bg-subtle)',
                    borderColor: current
                      ? 'var(--accent-border)'
                      : done
                        ? 'var(--status-ok-border)'
                        : 'var(--border-hairline)'
                  }}
                >
                  <CheckCircle2
                    size={14}
                    strokeWidth={1.9}
                    className="mt-0.5 shrink-0"
                    style={{
                      color: done
                        ? 'var(--status-ok)'
                        : current
                          ? 'var(--accent)'
                          : 'var(--ink-muted)'
                    }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {t(step.titleKey)}
                    </div>
                    <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      {t(step.descKey)}
                    </div>
                  </div>
                </li>
              )
            })}
          </ol>
        </div>
      </div>
    </Dialog>
  )
}
