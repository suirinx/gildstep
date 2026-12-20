import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CheckCircle2, Sparkles, Wand2 } from 'lucide-react'
import type { NlQuickEntryDraftV1 } from '@shared/types/v14Contracts'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedValue } from '../common/MaskedValue'

export interface NlQuickEntryModalProps {
  open?: boolean
  onClose?: () => void
}

/**
 * Enhanced Natural Language Quick Entry modal (`nl_quick_entry_draft_v1`):
 * Stage 1 parses via offline deterministic rules (with optional AI assist),
 * displays a mandatory structured Confirmation Preview, and ONLY writes to
 * SQLite via `confirmNlQuickEntryDraft` after explicit user confirmation.
 */
export function NlQuickEntryModal({ open: controlledOpen, onClose }: NlQuickEntryModalProps) {
  const { t } = useTranslation('v14')
  const activeModal = useAppStore((s) => s.activeModal)
  const closeStoreModal = useAppStore((s) => s.closeModal)
  const accounts = useAppStore((s) => s.accounts)
  const settings = useAppStore((s) => s.settings)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const pushToast = useAppStore((s) => s.pushToast)

  const open = controlledOpen ?? activeModal === 'nl_quick_entry'
  const handleClose = onClose ?? closeStoreModal

  const activeAccounts = accounts.filter((a) => !a.archived)
  const [rawText, setRawText] = useState('')
  const [useAiAssist, setUseAiAssist] = useState(false)
  const [parsing, setParsing] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [drafts, setDrafts] = useState<NlQuickEntryDraftV1[]>([])
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [targetAccountId, setTargetAccountId] = useState('')
  const [transferTargetAccountId, setTransferTargetAccountId] = useState('')
  const [linkCashAccount, setLinkCashAccount] = useState(true)
  const [warnings, setWarnings] = useState<string[]>([])
  const [errorText, setErrorText] = useState<string | null>(null)

  const localizeCode = (code: string): string => {
    switch (code) {
      case 'UNSUPPORTED_EVENT_TYPE':
        return t('ai.nlCodeMap.UNSUPPORTED_EVENT_TYPE')
      case 'INVALID_EVENT_DATE':
        return t('ai.nlCodeMap.INVALID_EVENT_DATE')
      case 'UNSUPPORTED_CURRENCY':
        return t('ai.nlCodeMap.UNSUPPORTED_CURRENCY')
      case 'NEGATIVE_QUANTITY':
        return t('ai.nlCodeMap.NEGATIVE_QUANTITY')
      case 'INVALID_QUANTITY':
        return t('ai.nlCodeMap.INVALID_QUANTITY')
      case 'MISSING_QUANTITY':
        return t('ai.nlCodeMap.MISSING_QUANTITY')
      case 'NEGATIVE_PRICE':
        return t('ai.nlCodeMap.NEGATIVE_PRICE')
      case 'INVALID_PRICE':
        return t('ai.nlCodeMap.INVALID_PRICE')
      case 'NEGATIVE_AMOUNT':
        return t('ai.nlCodeMap.NEGATIVE_AMOUNT')
      case 'INVALID_AMOUNT':
        return t('ai.nlCodeMap.INVALID_AMOUNT')
      case 'MISSING_AMOUNT':
        return t('ai.nlCodeMap.MISSING_AMOUNT')
      case 'NEGATIVE_FEE':
        return t('ai.nlCodeMap.NEGATIVE_FEE')
      case 'INVALID_FEE':
        return t('ai.nlCodeMap.INVALID_FEE')
      case 'NEGATIVE_TAX':
        return t('ai.nlCodeMap.NEGATIVE_TAX')
      case 'INVALID_TAX':
        return t('ai.nlCodeMap.INVALID_TAX')
      case 'MISSING_SYMBOL':
        return t('ai.nlCodeMap.MISSING_SYMBOL')
      case 'AI_DRAFT_INVALID_JSON':
        return t('ai.nlCodeMap.AI_DRAFT_INVALID_JSON')
      case 'AI_ASSIST_UNAVAILABLE_FALLBACK_TO_OFFLINE_RULES':
        return t('ai.nlCodeMap.AI_ASSIST_UNAVAILABLE_FALLBACK_TO_OFFLINE_RULES')
      default:
        return t('ai.nlCodeMap.UNKNOWN_CODE')
    }
  }

  const localizeConfidence = (level: 'high' | 'medium' | 'low'): string => {
    switch (level) {
      case 'high':
        return t('ai.nlConfidenceLevels.high')
      case 'low':
        return t('ai.nlConfidenceLevels.low')
      case 'medium':
      default:
        return t('ai.nlConfidenceLevels.medium')
    }
  }

  const localizeEventType = (evType: NlQuickEntryDraftV1['eventType']): string => {
    switch (evType) {
      case 'BUY':
        return t('ai.nlEventTypes.BUY')
      case 'SELL':
        return t('ai.nlEventTypes.SELL')
      case 'DIVIDEND':
        return t('ai.nlEventTypes.DIVIDEND')
      case 'INTEREST':
        return t('ai.nlEventTypes.INTEREST')
      case 'FEE':
        return t('ai.nlEventTypes.FEE')
      case 'DEPOSIT':
        return t('ai.nlEventTypes.DEPOSIT')
      case 'WITHDRAW':
        return t('ai.nlEventTypes.WITHDRAW')
      case 'TRANSFER_INTERNAL':
        return t('ai.nlEventTypes.TRANSFER_INTERNAL')
      default:
        return evType
    }
  }

  useEffect(() => {
    if (!open) return
    setErrorText(null)
    if (!targetAccountId && activeAccounts.length > 0) {
      setTargetAccountId(activeAccounts[0].id)
    }
    if (!transferTargetAccountId && activeAccounts.length > 1) {
      setTransferTargetAccountId(activeAccounts[1].id)
    }
  }, [activeAccounts, open, targetAccountId, transferTargetAccountId])

  const handleParse = async () => {
    const api = window.folioApi
    if (!api || typeof api.parseNlQuickEntry !== 'function' || !rawText.trim()) return
    setParsing(true)
    setErrorText(null)
    setDrafts([])
    setWarnings([])
    try {
      const res = await api.parseNlQuickEntry({
        rawText: rawText.trim(),
        defaultCurrency: settings?.baseCurrency ?? 'CNY',
        useAiAssist
      })
      if (!res.ok) {
        setErrorText(res.message)
        return
      }
      setWarnings(res.data.warnings)
      if (res.data.drafts.length === 0) {
        setErrorText(t('ai.nlNoDrafts'))
        return
      }
      setDrafts(res.data.drafts)
      setSelectedIdx(0)
      if (!targetAccountId && activeAccounts.length > 0) {
        setTargetAccountId(activeAccounts[0].id)
      }
    } finally {
      setParsing(false)
    }
  }

  const activeDraft = drafts[selectedIdx] ?? null
  const isTransferDraft = activeDraft?.eventType === 'TRANSFER_INTERNAL'
  const transferAccountsInvalid =
    isTransferDraft && (!transferTargetAccountId || transferTargetAccountId === targetAccountId)

  const handleConfirmCommit = async () => {
    const api = window.folioApi
    if (!api || typeof api.confirmNlQuickEntryDraft !== 'function' || !activeDraft || !targetAccountId) {
      return
    }
    if (activeDraft.validationErrors.length > 0) return
    if (transferAccountsInvalid) {
      setErrorText(t('ai.nlTransferSameAccountError'))
      return
    }
    setCommitting(true)
    setErrorText(null)
    try {
      const res = await api.confirmNlQuickEntryDraft({
        draft: activeDraft,
        accountId: targetAccountId,
        ...(isTransferDraft ? { targetAccountId: transferTargetAccountId } : {}),
        linkCashAccount,
        market: activeDraft.market ?? undefined
      })
      if (!res.ok) {
        setErrorText(res.message)
        return
      }
      pushToast({ tone: 'ok', title: t('ai.nlCommitSuccess') })
      setRawText('')
      setDrafts([])
      void loadWorkbenchData()
      handleClose()
    } finally {
      setCommitting(false)
    }
  }

  return (
    <Dialog open={open} onClose={handleClose} title={t('ai.nlTitle')} widthClass="max-w-[640px]">
      <div data-testid="v14-nl-quick-entry-modal" className="space-y-4">
        <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
          {t('ai.nlSubtitle')}
        </p>

        <div className="space-y-2">
          <label className="block text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
            {t('ai.nlInputLabel')}
          </label>
          <input
            type={privacyBlur ? 'password' : 'text'}
            data-testid="v14-nl-entry-input"
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={privacyBlur ? t('ai.nlInputPrivacyMasked') : t('ai.nlInputPlaceholder')}
            className="fv-input w-full !text-[12.5px]"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              <input
                type="checkbox"
                checked={useAiAssist}
                onChange={(e) => setUseAiAssist(e.target.checked)}
              />
              <span>{t('ai.nlUseAiAssist')}</span>
            </label>

            <button
              type="button"
              data-testid="v14-nl-parse-btn"
              disabled={parsing || !rawText.trim()}
              onClick={() => void handleParse()}
              className="fv-btn fv-btn-primary !h-8 !px-3 !text-[12px]"
            >
              <Wand2 size={13} strokeWidth={1.9} />
              <span>{parsing ? t('ai.nlParsing') : t('ai.nlParseBtn')}</span>
            </button>
          </div>
        </div>

        {errorText ? (
          <div
            className="flex items-start gap-2 rounded-[8px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
            <span>{errorText}</span>
          </div>
        ) : null}

        {warnings.length > 0 ? (
          <div
            className="rounded-[8px] border px-3 py-2 text-[11.5px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            {warnings.map((w) => localizeCode(w)).join(' · ')}
          </div>
        ) : null}

        {/* Structured Confirmation Preview */}
        {activeDraft ? (
          <div
            data-testid="v14-nl-confirm-preview"
            className="space-y-3 rounded-[10px] border p-3.5"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--accent-border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <Sparkles size={14} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                <span>{t('ai.nlPreviewTitle')}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Badge tone="accent">
                  {activeDraft.source === 'ai_assisted' ? t('ai.nlSourceAi') : t('ai.nlSourceRule')}
                </Badge>
                <Badge tone={activeDraft.confidence === 'high' ? 'ok' : 'warn'}>
                  {t('ai.nlConfidence', { level: localizeConfidence(activeDraft.confidence) })}
                </Badge>
              </div>
            </div>

            <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('ai.nlPreviewNotice')}
            </p>

            <div className="grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-3">
              <div className="rounded-[6px] border px-2.5 py-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.nlFieldType')}</div>
                <div className="font-mono font-semibold">{localizeEventType(activeDraft.eventType)}</div>
              </div>
              <div className="rounded-[6px] border px-2.5 py-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.nlFieldDate')}</div>
                <div className="font-mono">{activeDraft.eventDate || '--'}</div>
              </div>
              <div className="rounded-[6px] border px-2.5 py-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.nlFieldSymbol')}</div>
                <div className="font-mono font-semibold">{activeDraft.symbol ?? '--'}</div>
              </div>
              <div className="rounded-[6px] border px-2.5 py-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.nlFieldQty')}</div>
                <div className="font-mono">
                  <MaskedValue value={activeDraft.quantityStr ?? '--'} />
                </div>
              </div>
              <div className="rounded-[6px] border px-2.5 py-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.nlFieldPrice')}</div>
                <div className="font-mono">
                  <MaskedValue value={activeDraft.unitPriceStr ?? '--'} />
                </div>
              </div>
              <div className="rounded-[6px] border px-2.5 py-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.nlFieldGross')}</div>
                <div className="font-mono">
                  <MaskedValue value={activeDraft.grossAmountStr ? `${activeDraft.currency} ${activeDraft.grossAmountStr}` : '--'} />
                </div>
              </div>
              <div className="rounded-[6px] border px-2.5 py-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.nlFieldFee')}</div>
                <div className="font-mono">
                  <MaskedValue value={activeDraft.feeStr ?? '0'} />
                </div>
              </div>
              <div className="rounded-[6px] border px-2.5 py-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.nlFieldCurrency')}</div>
                <div className="font-mono">{activeDraft.currency}</div>
              </div>
              <div className="rounded-[6px] border px-2.5 py-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.nlFieldMarket')}</div>
                <div className="font-mono">{activeDraft.market ?? '--'}</div>
              </div>
            </div>

            {activeDraft.validationErrors.length > 0 ? (
              <div
                className="rounded-[6px] border px-2.5 py-2 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--status-danger-soft)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--status-danger)'
                }}
              >
                {activeDraft.validationErrors.map((err) => localizeCode(err)).join(' · ')}
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-[11.5px]">
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {isTransferDraft ? t('ai.nlSourceAccount') : t('ai.nlTargetAccount')}
                </span>
                <select
                  data-testid="v14-nl-account-select"
                  value={targetAccountId}
                  onChange={(e) => setTargetAccountId(e.target.value)}
                  className="fv-select !h-8 !text-[12px]"
                >
                  {activeAccounts.map((acc, idx) => (
                    <option key={acc.id} value={acc.id}>
                      {privacyBlur
                        ? t('ai.nlMaskedAccountOption', { index: idx + 1, currency: acc.defaultCurrency })
                        : `${acc.name} (${acc.defaultCurrency})`}
                    </option>
                  ))}
                </select>
              </label>

              {isTransferDraft ? (
                <label className="flex flex-col gap-1 text-[11.5px]">
                  <span style={{ color: 'var(--ink-secondary)' }}>{t('ai.nlTransferTargetAccount')}</span>
                  <select
                    data-testid="v14-nl-transfer-target-select"
                    value={transferTargetAccountId}
                    onChange={(e) => setTransferTargetAccountId(e.target.value)}
                    className="fv-select !h-8 !text-[12px]"
                  >
                    {activeAccounts.map((acc, idx) => (
                      <option key={acc.id} value={acc.id}>
                        {privacyBlur
                          ? t('ai.nlMaskedAccountOption', { index: idx + 1, currency: acc.defaultCurrency })
                          : `${acc.name} (${acc.defaultCurrency})`}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="flex cursor-pointer items-center gap-2 self-end pb-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  <input
                    type="checkbox"
                    checked={linkCashAccount}
                    onChange={(e) => setLinkCashAccount(e.target.checked)}
                  />
                  <span>{t('ai.nlLinkCash')}</span>
                </label>
              )}
            </div>

            {transferAccountsInvalid ? (
              <div
                className="rounded-[6px] border px-2.5 py-2 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--status-danger-soft)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--status-danger)'
                }}
              >
                {t('ai.nlTransferSameAccountError')}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDrafts([])}
                className="fv-btn !h-8 !px-3 !text-[12px]"
              >
                {t('ai.nlCancelBtn')}
              </button>
              <button
                type="button"
                data-testid="v14-nl-confirm-commit-btn"
                disabled={
                  committing ||
                  activeDraft.validationErrors.length > 0 ||
                  !targetAccountId ||
                  transferAccountsInvalid
                }
                onClick={() => void handleConfirmCommit()}
                className="fv-btn fv-btn-primary !h-8 !px-3.5 !text-[12px]"
              >
                <CheckCircle2 size={13} strokeWidth={1.9} />
                <span>{committing ? t('ai.nlCommitting') : t('ai.nlConfirmBtn')}</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
