import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ShieldCheck, Trash2 } from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'
import { Dialog } from '../common/Dialog'

export interface ClearAllLedgerModalProps {
  open: boolean
  onClose: () => void
  onCleared?: () => void
  eventCountHint?: number
}

export function isClearLedgerKeywordValid(raw: string, localizedKeyword?: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (trimmed.toUpperCase() === 'CLEAR') return true
  if (localizedKeyword && trimmed.toUpperCase() === localizedKeyword.trim().toUpperCase()) {
    return true
  }
  return false
}

export function ClearAllLedgerModal({
  open,
  onClose,
  onCleared,
  eventCountHint
}: ClearAllLedgerModalProps) {
  const { t } = useTranslation('v1')
  const accounts = useAppStore((s) => s.accounts)
  const assets = useAppStore((s) => s.assets)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const pushToast = useAppStore((s) => s.pushToast)

  const [step, setStep] = useState<1 | 2>(1)
  const [keepAccounts, setKeepAccounts] = useState(true)
  const [confirmInput, setConfirmInput] = useState('')
  const [reason, setReason] = useState('')
  const [clearing, setClearing] = useState(false)

  const handleClose = () => {
    if (clearing) return
    setStep(1)
    setConfirmInput('')
    setReason('')
    onClose()
  }

  const localizedKeyword = t('r7.ledger.clearKeyword')
  const keywordValid = isClearLedgerKeywordValid(confirmInput, localizedKeyword)

  const handleConfirmClear = async () => {
    if (!keywordValid || clearing) return
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api || typeof api.clearAllLedgerHistory !== 'function') return

    setClearing(true)
    try {
      const res = await api.clearAllLedgerHistory({
        keepAccounts,
        reason: reason.trim() || undefined
      })
      if (res && res.ok) {
        pushToast({
          tone: 'ok',
          title: t('r7.ledger.clearSuccessTitle', {
            events: res.data.deletedLedgerEvents,
            assets: res.data.deletedAssets
          }),
          description: res.data.backupPath
            ? t('r7.ledger.clearBackupSaved', { path: res.data.backupPath })
            : undefined
        })
        setStep(1)
        setConfirmInput('')
        setReason('')
        onClose()
        await loadWorkbenchData()
        onCleared?.()
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('r7.ledger.clearFailed'),
          description: res.message
        })
      }
    } finally {
      setClearing(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('r7.ledger.clearDialogTitle')}
      description={t('r7.ledger.clearDialogDesc')}
      widthClass="max-w-[500px]"
      footer={
        <>
          <button
            type="button"
            disabled={clearing}
            onClick={() => {
              if (step === 2) {
                setStep(1)
              } else {
                handleClose()
              }
            }}
            className="fv-btn"
          >
            {step === 2 ? t('r7.confirm.backBtn') : t('r7.confirm.cancelBtn')}
          </button>

          {step === 1 ? (
            <button
              type="button"
              data-testid="clear-ledger-step1-next"
              onClick={() => setStep(2)}
              className="fv-btn fv-btn-primary"
              style={{
                backgroundColor: 'var(--status-danger)',
                borderColor: 'var(--status-danger)',
                color: '#ffffff'
              }}
            >
              {t('r7.confirm.continueStep2')}
            </button>
          ) : (
            <button
              type="button"
              data-testid="clear-ledger-confirm-btn"
              disabled={!keywordValid || clearing}
              onClick={() => void handleConfirmClear()}
              className="fv-btn fv-btn-primary"
              style={{
                backgroundColor: 'var(--status-danger)',
                borderColor: 'var(--status-danger)',
                color: '#ffffff'
              }}
            >
              <Trash2 size={13} strokeWidth={1.9} />
              <span>
                {clearing ? t('r7.ledger.clearingBtn') : t('r7.ledger.clearConfirmBtn')}
              </span>
            </button>
          )}
        </>
      }
    >
      <div data-testid="clear-all-ledger-modal" className="flex flex-col gap-3">
        <div
          className="flex items-start gap-2 rounded-[8px] border px-3 py-2.5 text-[12px]"
          style={{
            backgroundColor: 'var(--status-ok-soft)',
            borderColor: 'var(--status-ok-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <ShieldCheck
            size={15}
            strokeWidth={1.9}
            className="mt-0.5 shrink-0"
            style={{ color: 'var(--status-ok)' }}
          />
          <span>{t('r7.ledger.clearBackupNote')}</span>
        </div>

        {step === 1 ? (
          <>
            <div
              className="grid grid-cols-3 gap-2 rounded-[8px] border p-2.5 text-center text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div>
                <div style={{ color: 'var(--ink-muted)' }}>{t('r7.ledger.statEvents')}</div>
                <div className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums">
                  {eventCountHint ?? '--'}
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--ink-muted)' }}>{t('r7.ledger.statAssets')}</div>
                <div className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums">
                  {assets.length}
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--ink-muted)' }}>{t('r7.ledger.statAccounts')}</div>
                <div className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums">
                  {accounts.length}
                </div>
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-2 rounded-[8px] border p-3 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <input
                type="checkbox"
                data-testid="clear-ledger-keep-accounts"
                checked={keepAccounts}
                onChange={(e) => setKeepAccounts(e.target.checked)}
                className="mt-0.5"
              />
              <div className="flex flex-col gap-0.5">
                <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('r7.ledger.keepAccountsLabel')}
                </span>
                <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('r7.ledger.keepAccountsHint')}
                </span>
              </div>
            </label>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="clear-ledger-reason"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('r7.ledger.clearReasonLabel')}
              </label>
              <input
                id="clear-ledger-reason"
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t('r7.ledger.clearReasonPlaceholder')}
                className="fv-input"
              />
            </div>
          </>
        ) : (
          <div
            data-testid="clear-ledger-step2"
            className="flex flex-col gap-2.5 rounded-[8px] border p-3 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--status-danger)' }}>
              <AlertTriangle size={14} strokeWidth={2} />
              <span>{t('r7.ledger.clearStep2WarningTitle')}</span>
            </div>
            <p className="m-0 text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              {keepAccounts
                ? t('r7.ledger.clearStep2WarningKeepAccounts')
                : t('r7.ledger.clearStep2WarningWipeAccounts')}
            </p>
            <div className="flex flex-col gap-1">
              <label
                htmlFor="clear-ledger-confirm-input"
                className="text-[11.5px] font-medium"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('r7.ledger.clearTypeKeywordPrompt')}
              </label>
              <input
                id="clear-ledger-confirm-input"
                data-testid="clear-ledger-confirm-input"
                type="text"
                value={confirmInput}
                onChange={(e) => setConfirmInput(e.target.value)}
                placeholder="CLEAR"
                className="fv-input font-mono"
              />
            </div>
          </div>
        )}
      </div>
    </Dialog>
  )
}
