import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  Link2,
  RefreshCw,
  ShieldCheck
} from 'lucide-react'
import type { UnmatchedTransferPair } from '@shared/types/domain'
import { formatDate } from '@shared/i18n/runtime'
import { formatMoney, useLedgerText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { EmptyState } from '../common/EmptyState'
import { MaskedValue } from '../common/MaskedValue'

export interface TransferReviewModalProps {
  open?: boolean
  onClose?: () => void
  onLinked?: () => void
}

function confidenceTone(score: number): BadgeTone {
  if (score >= 85) return 'ok'
  if (score >= 70) return 'accent'
  return 'warn'
}

export function TransferReviewModal({
  open: openProp,
  onClose,
  onLinked
}: TransferReviewModalProps) {
  const { t } = useTranslation('holdings')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const unmatchedTransfers = useAppStore((s) => s.unmatchedTransfers)
  const scanningTransfers = useAppStore((s) => s.scanningTransfers)
  const linkingTransfers = useAppStore((s) => s.linkingTransfers)
  const scanUnmatchedTransfers = useAppStore((s) => s.scanUnmatchedTransfers)
  const linkTransferPairs = useAppStore((s) => s.linkTransferPairs)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const pushToast = useAppStore((s) => s.pushToast)

  const isOpen = openProp ?? activeModal === 'transfer_review'
  const handleClose = onClose ?? closeModal

  const [selectedPairIds, setSelectedPairIds] = useState<Set<string>>(() => new Set())
  const [linkError, setLinkError] = useState<string | null>(null)
  const wasOpenRef = useRef(false)

  const pairs: UnmatchedTransferPair[] = unmatchedTransfers?.pairs ?? []

  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = isOpen
    if (!isOpen || wasOpen) return
    setLinkError(null)
    void scanUnmatchedTransfers()
  }, [isOpen, scanUnmatchedTransfers])

  const pairSignature = useMemo(() => pairs.map((p) => p.pairId).join('|'), [pairs])

  useEffect(() => {
    setSelectedPairIds(new Set(pairs.map((p) => p.pairId)))
  }, [pairSignature])

  const selectedPairs = useMemo(
    () => pairs.filter((pair) => selectedPairIds.has(pair.pairId)),
    [pairs, selectedPairIds]
  )

  const allSelected = pairs.length > 0 && selectedPairs.length === pairs.length

  const toggleAll = () => {
    if (allSelected) {
      setSelectedPairIds(new Set())
    } else {
      setSelectedPairIds(new Set(pairs.map((p) => p.pairId)))
    }
  }

  const togglePair = (pairId: string) => {
    setSelectedPairIds((prev) => {
      const next = new Set(prev)
      if (next.has(pairId)) next.delete(pairId)
      else next.add(pairId)
      return next
    })
  }

  const handleRescan = async () => {
    setLinkError(null)
    await scanUnmatchedTransfers()
  }

  const handleLinkSelected = async () => {
    if (linkingTransfers || selectedPairs.length === 0) return
    setLinkError(null)
    const res = await linkTransferPairs({
      pairs: selectedPairs.map((p) => ({
        outflowEventId: p.outflowLeg.eventId,
        inflowEventId: p.inflowLeg.eventId
      }))
    })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        setLinkError(ipcErrorText(res.error, locale))
      }
      return
    }

    await loadWorkbenchData()
    onLinked?.()
    pushToast({
      tone: 'ok',
      durationMs: 5500,
      title: t('transferReview.linkedToastTitle', {
        count: res.data.linkedCount,
        defaultValue: 'Linked {{count}} cross-account transfer pair(s)'
      }),
      description: t('transferReview.linkedToastDesc', {
        defaultValue:
          'Net external cashflows and TWR/XIRR curves cleaned up cleanly with a pre-write safety backup.'
      })
    })
    if (selectedPairs.length >= pairs.length) {
      handleClose()
    }
  }

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={t('transferReview.title', { defaultValue: 'Cross-Account Transfer Review' })}
      description={t('transferReview.description', {
        defaultValue:
          'Detect opposite-sign same-currency withdrawals and deposits across accounts and link them into atomic internal transfers.'
      })}
      widthClass="max-w-[680px]"
      footer={
        <>
          <button type="button" onClick={handleClose} className="fv-btn">
            {t('cancel')}
          </button>
          <button
            type="button"
            data-testid="transfer-review-link-btn"
            disabled={linkingTransfers || scanningTransfers || selectedPairs.length === 0}
            onClick={() => void handleLinkSelected()}
            className="fv-btn fv-btn-primary"
          >
            {linkingTransfers ? (
              <RefreshCw size={13} strokeWidth={1.85} className="fv-spin" />
            ) : (
              <Link2 size={13} strokeWidth={1.85} />
            )}
            <span>
              {linkingTransfers
                ? t('transferReview.linkingBtn', { defaultValue: 'Linking…' })
                : t('transferReview.linkSelectedBtn', {
                    count: selectedPairs.length,
                    defaultValue: 'Link Selected Transfers ({{count}})'
                  })}
            </span>
          </button>
        </>
      }
    >
      <div data-testid="transfer-review-modal" className="flex flex-col gap-3.5">
        {/* Top Audit Note & Rescan Toolbar */}
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-[12px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-secondary)'
          }}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <ShieldCheck
              size={14}
              strokeWidth={1.85}
              className="mt-0.5 shrink-0"
              style={{ color: 'var(--accent)' }}
            />
            <span>
              {t('transferReview.auditExplain', {
                defaultValue:
                  'Linking reverses the duplicate withdrawal/deposit legs and records a clean internal transfer so net external cashflows remain accurate.'
              })}
            </span>
          </div>
          <button
            type="button"
            data-testid="transfer-review-rescan-btn"
            disabled={scanningTransfers || linkingTransfers}
            onClick={() => void handleRescan()}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <RefreshCw
              size={12}
              strokeWidth={1.85}
              className={scanningTransfers ? 'fv-spin' : ''}
            />
            <span>
              {scanningTransfers
                ? t('transferReview.scanningBtn', { defaultValue: 'Scanning…' })
                : t('transferReview.rescanBtn', { defaultValue: 'Rescan' })}
            </span>
          </button>
        </div>

        {linkError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
            <span>{linkError}</span>
          </div>
        ) : null}

        {pairs.length === 0 ? (
          <div className="py-4">
            <EmptyState
              compact
              icon={<CheckCircle2 size={20} strokeWidth={1.75} style={{ color: 'var(--status-ok)' }} />}
              title={t('transferReview.emptyTitle', {
                defaultValue: 'No unmatched cross-account transfers found'
              })}
              description={t('transferReview.emptyDesc', {
                defaultValue:
                  'All recent cross-account cash movements already look cleanly paired or classified.'
              })}
            />
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
              <label
                className="inline-flex cursor-pointer items-center gap-2 font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  className="accent-[var(--accent)]"
                />
                <span>
                  {t('transferReview.selectAll', {
                    selected: selectedPairs.length,
                    total: pairs.length,
                    defaultValue: 'Select all ({{selected}}/{{total}})'
                  })}
                </span>
              </label>
              <span className="font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                {t('transferReview.candidatesScanned', {
                  count: unmatchedTransfers?.totalCandidateEvents ?? pairs.length * 2,
                  defaultValue: '{{count}} candidate leg(s) checked'
                })}
              </span>
            </div>

            <div className="space-y-2">
              {pairs.map((pair, idx) => {
                const checked = selectedPairIds.has(pair.pairId)
                const outAcc = ledgerText(pair.outflowLeg.accountName ?? pair.outflowLeg.accountId)
                const inAcc = ledgerText(pair.inflowLeg.accountName ?? pair.inflowLeg.accountId)
                const formattedAmount = formatMoney(pair.amountMinor, pair.currency)
                return (
                  <label
                    key={pair.pairId}
                    data-testid={
                      privacyBlur
                        ? `transfer-pair-row-masked-${idx}`
                        : `transfer-pair-row-${pair.pairId}`
                    }
                    className="flex cursor-pointer items-start gap-3 rounded-[var(--radius-md)] border p-3 transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: checked ? 'var(--bg-surface)' : 'var(--bg-subtle)',
                      borderColor: checked ? 'var(--accent-border)' : 'var(--border-hairline)'
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={linkingTransfers}
                      onChange={() => togglePair(pair.pairId)}
                      className="mt-1 accent-[var(--accent)]"
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12.5px] font-semibold">
                          <span className="truncate" style={{ color: 'var(--ink-primary)' }}>
                            <MaskedValue value={outAcc} />
                          </span>
                          <ArrowRight
                            size={13}
                            strokeWidth={2}
                            className="shrink-0"
                            style={{ color: 'var(--accent)' }}
                          />
                          <span className="truncate" style={{ color: 'var(--ink-primary)' }}>
                            <MaskedValue value={inAcc} />
                          </span>
                        </div>
                        <span
                          className="font-mono-num text-[13px] font-semibold whitespace-nowrap"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          <MaskedValue value={formattedAmount} />
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                        <div className="flex flex-wrap items-center gap-1.5 tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                          <span>{formatDate(locale, pair.outflowLeg.eventDate)}</span>
                          <ArrowRightLeft size={11} strokeWidth={1.85} />
                          <span>{formatDate(locale, pair.inflowLeg.eventDate)}</span>
                          <Badge tone="neutral">
                            {t('transferReview.dayGapBadge', {
                              days: pair.dayGap,
                              defaultValue: '{{days}}d gap'
                            })}
                          </Badge>
                        </div>

                        <Badge tone={confidenceTone(pair.confidenceScore)}>
                          {t('transferReview.confidenceBadge', {
                            score: pair.confidenceScore,
                            defaultValue: '{{score}}% match'
                          })}
                        </Badge>
                      </div>

                      {pair.outflowLeg.note || pair.inflowLeg.note ? (
                        <div
                          className="truncate text-[11px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <MaskedValue
                            value={[pair.outflowLeg.note, pair.inflowLeg.note]
                              .filter(Boolean)
                              .join(' · ')}
                          />
                        </div>
                      ) : null}
                    </div>
                  </label>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  )
}
