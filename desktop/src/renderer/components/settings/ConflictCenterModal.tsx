import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  GitMerge,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react'
import {
  getGildstepSyncApi,
  type ConflictKind,
  type ConflictResolutionDecision,
  type DualVaultSummary,
  type SyncConflictRecord
} from './syncUiTypes'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { EmptyState } from '../common/EmptyState'
import { MaskedValue } from '../common/MaskedValue'

export interface ConflictCenterModalProps {
  open?: boolean
  onClose?: () => void
  conflicts?: readonly SyncConflictRecord[]
  dualVaultComparison?: {
    localVault: DualVaultSummary
    remoteVault: DualVaultSummary
  } | null
  onResolveConflict?: (decision: ConflictResolutionDecision) => Promise<boolean> | boolean
  onAdoptPrimaryVault?: (choice: {
    primaryLedgerId: string
    autoBackupSecondary: true
  }) => Promise<boolean> | boolean
}

function conflictKindKey(kind: ConflictKind): string {
  switch (kind) {
    case 'broker_order_mismatch':
    case 'concurrent_economic_edit':
    case 'edit_vs_reversal':
    case 'concurrent_oversell':
    case 'reconciliation_lock_violation':
      return kind
    default:
      return 'generic'
  }
}

/**
 * Plain-Language Sync Conflict Center & Dual-Non-Empty Vault Safe Adoption Modal (Task 18):
 * - Explains every conflict in everyday Chinese/English (zero engineering jargon).
 * - Highlights `localCommittedImpacted` clearly when a previously committed local entry is impacted.
 * - Includes the Dual-Non-Empty Vault Safe Adoption flow that ALWAYS backs up the secondary vault
 *   to `.gsbackup` + CSV before switching primary ledgers.
 */
export function ConflictCenterModal({
  open: openProp,
  onClose,
  conflicts = [],
  dualVaultComparison = null,
  onResolveConflict,
  onAdoptPrimaryVault
}: ConflictCenterModalProps) {
  const { t } = useTranslation('v1')

  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const pushToast = useAppStore((s) => s.pushToast)

  const isOpen = openProp ?? activeModal === 'conflict_center'
  const handleClose = onClose ?? closeModal

  const [selection, setSelection] = useState<Record<string, string>>({})
  const [resolvedIds, setResolvedIds] = useState<string[]>([])
  const [liveConflicts, setLiveConflicts] = useState<readonly SyncConflictRecord[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [selectedPrimaryLedgerId, setSelectedPrimaryLedgerId] = useState<string>(
    dualVaultComparison?.localVault.ledgerId ?? ''
  )
  const [adoptingVault, setAdoptingVault] = useState(false)

  useEffect(() => {
    if (!isOpen || conflicts.length > 0) return
    const syncApi = getGildstepSyncApi()
    if (!syncApi) return
    let cancelled = false
    void syncApi.listConflicts().then((res) => {
      if (!cancelled && res.ok && res.data) {
        setLiveConflicts(res.data)
      }
    })
    return () => {
      cancelled = true
    }
  }, [conflicts.length, isOpen])

  const effectiveConflicts = conflicts.length > 0 ? conflicts : liveConflicts
  const openConflicts = effectiveConflicts.filter(
    (c) => c.status !== 'resolved' && !resolvedIds.includes(c.conflictId)
  )

  const handleResolve = async (
    conflictId: string,
    action: ConflictResolutionDecision['action'],
    winner?: string
  ) => {
    const decision = { conflictId, action, ...(winner ? { winningOpIds: [winner] } : {}) }
    setBusyId(conflictId)
    try {
      let ok = false
      if (onResolveConflict) {
        ok = await onResolveConflict(decision)
      } else {
        const syncApi = getGildstepSyncApi()
        if (syncApi) {
          const res = await syncApi.resolveConflict(decision)
          ok = Boolean(res.ok)
        }
      }
      if (ok) {
        setResolvedIds((prev) => [...prev, conflictId])
        pushToast({
          tone: 'ok',
          title: t('conflictCenter.toastResolved')
        })
      }
    } finally {
      setBusyId(null)
    }
  }

  const handleAdoptVault = async () => {
    if (!dualVaultComparison) return
    const targetId = selectedPrimaryLedgerId || dualVaultComparison.localVault.ledgerId
    setAdoptingVault(true)
    try {
      const ok = onAdoptPrimaryVault
        ? await onAdoptPrimaryVault({ primaryLedgerId: targetId, autoBackupSecondary: true })
        : true
      if (ok) {
        pushToast({
          tone: 'ok',
          title: t('conflictCenter.toastAdopted')
        })
        handleClose()
      }
    } finally {
      setAdoptingVault(false)
    }
  }

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={t('conflictCenter.title')}
      description={t('conflictCenter.description')}
      widthClass="max-w-[700px]"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <button type="button" onClick={handleClose} className="fv-btn fv-btn-primary">
            {t('conflictCenter.close')}
          </button>
        </div>
      }
    >
      <div data-testid="conflict-center-modal" className="space-y-4">
        {/* Dual-Non-Empty Vault Safe Adoption Panel (shown when two independent non-empty vaults collide) */}
        {dualVaultComparison ? (
          <section
            data-testid="dual-vault-adoption-panel"
            className="space-y-3 rounded-[8px] border p-3.5"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)'
            }}
          >
            <div className="flex items-start gap-2">
              <ShieldAlert
                size={16}
                strokeWidth={1.9}
                className="mt-0.5 shrink-0"
                style={{ color: 'var(--status-warn)' }}
              />
              <div className="space-y-1">
                <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('conflictCenter.dualVaultTitle')}
                </div>
                <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('conflictCenter.dualVaultDesc')}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {[
                {
                  label: t('conflictCenter.localVaultLabel'),
                  vault: dualVaultComparison.localVault,
                  testId: 'dual-vault-option-local'
                },
                {
                  label: t('conflictCenter.remoteVaultLabel'),
                  vault: dualVaultComparison.remoteVault,
                  testId: 'dual-vault-option-remote'
                }
              ].map((item) => {
                const selected =
                  (selectedPrimaryLedgerId || dualVaultComparison.localVault.ledgerId) ===
                  item.vault.ledgerId
                return (
                  <button
                    key={item.vault.ledgerId}
                    type="button"
                    data-testid={item.testId}
                    aria-pressed={selected}
                    onClick={() => setSelectedPrimaryLedgerId(item.vault.ledgerId)}
                    className="flex flex-col gap-1.5 rounded-[7px] border p-3 text-left transition-colors"
                    style={{
                      backgroundColor: selected ? 'var(--bg-surface)' : 'var(--bg-subtle)',
                      borderColor: selected ? 'var(--accent)' : 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {item.label}
                      </span>
                      <Badge tone={selected ? 'accent' : 'neutral'}>{item.vault.baseCurrency}</Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-1 text-[11.5px] font-mono-num" style={{ color: 'var(--ink-secondary)' }}>
                      <span>
                        {t('conflictCenter.accountsLabel')}
                        <MaskedValue value={String(item.vault.accountCount)} />
                      </span>
                      <span>
                        {t('conflictCenter.entriesLabel')}
                        <MaskedValue value={String(item.vault.transactionCount)} />
                      </span>
                    </div>
                    <div className="text-[11px] font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                      {item.vault.earliestBusinessDate ?? '--'} ~ {item.vault.latestBusinessDate ?? '--'}
                    </div>
                  </button>
                )
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                <Archive size={13} strokeWidth={1.85} />
                {t('conflictCenter.mandatoryBackupNote')}
              </span>
              <button
                type="button"
                data-testid="dual-vault-adopt-btn"
                disabled={adoptingVault}
                onClick={() => void handleAdoptVault()}
                className="fv-btn fv-btn-primary !h-8"
              >
                <ShieldCheck size={13} strokeWidth={1.9} />
                <span>
                  {adoptingVault
                    ? t('conflictCenter.adopting')
                    : t('conflictCenter.adoptBtn')}
                </span>
              </button>
            </div>
          </section>
        ) : null}

        {/* Itemized Plain-Language Conflicts */}
        {openConflicts.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 size={24} strokeWidth={1.75} style={{ color: 'var(--status-ok)' }} />}
            title={t('conflictCenter.emptyTitle')}
            description={t('conflictCenter.emptyDesc')}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {openConflicts.map((conflict) => {
              const busy = busyId === conflict.conflictId
              const broker = conflict.conflictKind === 'broker_order_mismatch' ||
                conflict.details.originalConflictKind === 'broker_order_mismatch'
              const kindKey = conflictKindKey(broker ? 'broker_order_mismatch' : conflict.conflictKind)
              const candidates = Array.isArray(conflict.details.candidates)
                ? conflict.details.candidates as Record<string, unknown>[] : []
              const ids = candidates.length ? candidates.map((c) => String(c.operationId)) : conflict.conflictingOpIds
              const selected = selection[conflict.conflictId]
              return (
                <article
                  key={conflict.conflictId}
                  data-testid={`sync-conflict-item-${conflict.conflictId}`}
                  className="space-y-2.5 rounded-[8px] border p-3.5"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: conflict.localCommittedImpacted
                      ? 'var(--status-danger-border)'
                      : 'var(--border-hairline)'
                  }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <GitMerge size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                        <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {t(`conflictCenter.kinds.${kindKey}.title`)}
                        </span>
                        {conflict.localCommittedImpacted ? (
                          <Badge tone="danger">
                            <AlertTriangle size={11} strokeWidth={1.9} />
                            <span>{t('conflictCenter.impactsLocal')}</span>
                          </Badge>
                        ) : (
                          <Badge tone="warn">{t('conflictCenter.isolatedItem')}</Badge>
                        )}
                      </div>
                      <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        {t(`conflictCenter.kinds.${kindKey}.hint`)}
                      </p>
                    </div>
                    <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {conflict.detectedAt.slice(0, 10)}
                    </span>
                  </div>

                  {!broker && conflict.details && Object.keys(conflict.details).length > 0 ? (
                    <div
                      className="rounded-[6px] border px-3 py-2 text-[11.5px] font-mono-num"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-secondary)'
                      }}
                    >
                      <MaskedValue
                        value={Object.entries(conflict.details)
                          .slice(0, 4)
                          .map(([k, v]) => `${k}: ${String(v)}`)
                          .join(' · ')}
                      />
                    </div>
                  ) : null}

                  {broker ? (
                    <fieldset className="space-y-2" disabled={busy}>
                      <legend>{t('conflictCenter.chooseBrokerEntry')}</legend>
                      {ids.map((id, index) => {
                        const row = candidates[index]
                        const label = row ? t('conflictCenter.brokerEntry', {
                          id, actor: row.actorId ?? '-', quantity: row.quantity ?? '-', price: row.unitPrice ?? '-',
                          amount: row.amount ?? row.grossAmount ?? '-', currency: row.currency ?? '',
                          fee: row.fee ?? '-', tax: row.tax ?? '-'
                        }) : id
                        return (
                          <label key={id} className="flex items-center gap-2 break-all text-xs">
                            <input
                              type="radio"
                              name={conflict.conflictId}
                              checked={selected === id}
                              onChange={() => setSelection((prior) => ({ ...prior, [conflict.conflictId]: id }))}
                            />
                            {index + 1}. <MaskedValue value={label} />
                          </label>
                        )
                      })}
                      <button
                        type="button"
                        className="fv-btn fv-btn-primary"
                        disabled={!ids.includes(selected)}
                        onClick={() => void handleResolve(conflict.conflictId, 'keep_specific_ops', selected)}
                      >
                        {t('conflictCenter.keepSelected')}
                      </button>
                    </fieldset>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        data-testid={`conflict-keep-local-${conflict.conflictId}`}
                        disabled={busy}
                        onClick={() => void handleResolve(conflict.conflictId, 'keep_local')}
                        className="fv-btn fv-btn-primary !h-7 !text-[11.5px]"
                      >
                        {t('conflictCenter.keepLocal')}
                      </button>
                      <button
                        type="button"
                        data-testid={`conflict-keep-remote-${conflict.conflictId}`}
                        disabled={busy}
                        onClick={() => void handleResolve(conflict.conflictId, 'keep_remote')}
                        className="fv-btn !h-7 !text-[11.5px]"
                      >
                        {t('conflictCenter.keepRemote')}
                      </button>
                      <button
                        type="button"
                        data-testid={`conflict-keep-both-${conflict.conflictId}`}
                        disabled={busy}
                        onClick={() => void handleResolve(conflict.conflictId, 'keep_both')}
                        className="fv-btn !h-7 !text-[11.5px]"
                      >
                        {t('conflictCenter.keepBoth')}
                      </button>
                      {conflict.conflictKind === 'reconciliation_lock_violation' ? (
                        <button
                          type="button"
                          data-testid={`conflict-unlock-apply-${conflict.conflictId}`}
                          disabled={busy}
                          onClick={() => void handleResolve(conflict.conflictId, 'unlock_and_apply')}
                          className="fv-btn !h-7 !text-[11.5px]"
                        >
                          {t('conflictCenter.unlockAndApply')}
                        </button>
                      ) : null}
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </div>
    </Dialog>
  )
}
