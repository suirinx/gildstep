import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  GitMerge,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react'
import type {
  ConflictKind,
  ConflictResolutionDecision,
  DualVaultSummary,
  SyncConflictRecord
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

function conflictKindPlainLabel(kind: ConflictKind, isZh: boolean): { title: string; hint: string } {
  switch (kind) {
    case 'broker_order_mismatch':
      return isZh
        ? {
            title: '同一笔券商成交记录在两台设备上不一致',
            hint: '两台设备导入或修改了同一笔订单的数量或价格，请确认哪一份为准。'
          }
        : {
            title: 'Same brokerage order differs across devices',
            hint: 'Quantity or price for the same order differs between devices. Choose which copy to keep.'
          }
    case 'concurrent_economic_edit':
      return isZh
        ? {
            title: '两台设备同时修改了同一条交易金额或数量',
            hint: '系统已隔离这条记录，您的其他账户与持仓不受影响。'
          }
        : {
            title: 'Same transaction edited on two devices',
            hint: 'Only this item is paused for review; your other accounts and holdings remain unaffected.'
          }
    case 'edit_vs_reversal':
      return isZh
        ? {
            title: '一台设备修改了记录，另一台设备撤销了它',
            hint: '请决定是保留修改后的记录，还是按撤销处理。'
          }
        : {
            title: 'Edited on one device, reversed on another',
            hint: 'Choose whether to keep the edited entry or apply the reversal.'
          }
    case 'concurrent_oversell':
      return isZh
        ? {
            title: '两台设备合计卖出数量超过了可用持仓',
            hint: '两笔并发卖出可能导致超卖，请核对实际成交记录。'
          }
        : {
            title: 'Combined sells exceed available shares',
            hint: 'Concurrent sells from two devices would oversell this position. Verify actual fills.'
          }
    case 'reconciliation_lock_violation':
      return isZh
        ? {
            title: '远端变更落在了已对账锁定日期之前',
            hint: '如需纳入这笔历史补充记录，可选择“解锁对账期并应用”或保持当前对账结果。'
          }
        : {
            title: 'Incoming change falls before a reconciled date',
            hint: 'Keep your reconciled snapshot or unlock the period to apply the late entry.'
          }
    default:
      return isZh
        ? {
            title: '检测到一项需要人工确认的同步冲突',
            hint: '仅影响当前相关资产或账户，其他账本数据已照常同步。'
          }
        : {
            title: 'Sync item needs your review',
            hint: 'Isolated to this specific account or holding; all other records stay synced.'
          }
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
  const { i18n } = useTranslation('settings')
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN').toLowerCase().startsWith('zh')

  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const pushToast = useAppStore((s) => s.pushToast)

  const isOpen = openProp ?? activeModal === 'conflict_center'
  const handleClose = onClose ?? closeModal

  const [resolvedIds, setResolvedIds] = useState<string[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [selectedPrimaryLedgerId, setSelectedPrimaryLedgerId] = useState<string>(
    dualVaultComparison?.localVault.ledgerId ?? ''
  )
  const [adoptingVault, setAdoptingVault] = useState(false)

  const openConflicts = conflicts.filter(
    (c) => c.status !== 'resolved' && !resolvedIds.includes(c.conflictId)
  )

  const handleResolve = async (
    conflictId: string,
    action: ConflictResolutionDecision['action']
  ) => {
    setBusyId(conflictId)
    try {
      const ok = onResolveConflict
        ? await onResolveConflict({ conflictId, action })
        : true
      if (ok) {
        setResolvedIds((prev) => [...prev, conflictId])
        pushToast({
          tone: 'ok',
          title: isZh ? '冲突已解决，账本已恢复同步' : 'Conflict resolved; sync resumed'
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
          title: isZh
            ? '已自动备份另一份账本（.gsbackup + CSV）并切换主账本'
            : 'Secondary ledger backed up (.gsbackup + CSV) and primary ledger adopted'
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
      title={isZh ? '同步冲突核对中心' : 'Sync Conflict Review'}
      description={
        isZh
          ? '冲突按单笔持仓或单账户严格隔离，其他记录照常同步；您只需一键选择保留哪一版。'
          : 'Conflicts are isolated to the affected account or holding. Pick which version to keep in one click.'
      }
      widthClass="max-w-[700px]"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <button type="button" onClick={handleClose} className="fv-btn fv-btn-primary">
            {isZh ? '关闭' : 'Close'}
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
                  {isZh
                    ? '检测到两份互不关联的非空账本 — 请选择主账本'
                    : 'Two separate non-empty ledgers detected — choose primary ledger'}
                </div>
                <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh
                    ? '为防误混或误删，系统不会静默覆盖。无论您选择哪一份，另一份都会先自动导出加密 .gsbackup 与可读 CSV 备份。'
                    : 'Gildstep never silently merges or wipes separate ledgers. Whichever you choose, the other is automatically backed up to .gsbackup and CSV first.'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {[
                {
                  label: isZh ? '本机当前账本' : 'This Device Ledger',
                  vault: dualVaultComparison.localVault,
                  testId: 'dual-vault-option-local'
                },
                {
                  label: isZh ? '远端 / 同步空间账本' : 'Remote Sync Ledger',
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
                        {isZh ? '账户数：' : 'Accounts: '}
                        <MaskedValue value={String(item.vault.accountCount)} />
                      </span>
                      <span>
                        {isZh ? '交易笔数：' : 'Entries: '}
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
                {isZh
                  ? '切换前强制自动导出 .gsbackup + CSV 备份'
                  : 'Mandatory .gsbackup + CSV backup runs automatically before switch'}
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
                    ? isZh
                      ? '正在备份并采用…'
                      : 'Backing up & adopting…'
                    : isZh
                      ? '自动备份另一份并采用所选账本'
                      : 'Backup Other & Adopt Selected'}
                </span>
              </button>
            </div>
          </section>
        ) : null}

        {/* Itemized Plain-Language Conflicts */}
        {openConflicts.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 size={24} strokeWidth={1.75} style={{ color: 'var(--status-ok)' }} />}
            title={isZh ? '当前没有待处理的同步冲突' : 'No open sync conflicts'}
            description={
              isZh
                ? '所有已同步的账户和持仓记录均保持一致。'
                : 'All synced accounts and holdings are currently in agreement.'
            }
          />
        ) : (
          <div className="flex flex-col gap-3">
            {openConflicts.map((conflict) => {
              const copy = conflictKindPlainLabel(conflict.conflictKind, isZh)
              const busy = busyId === conflict.conflictId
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
                          {copy.title}
                        </span>
                        {conflict.localCommittedImpacted ? (
                          <Badge tone="danger">
                            <AlertTriangle size={11} strokeWidth={1.9} />
                            <span>
                              {isZh ? '涉及本机已保存记录' : 'Impacts Local Saved Record'}
                            </span>
                          </Badge>
                        ) : (
                          <Badge tone="warn">{isZh ? '仅隔离本项' : 'Isolated Item'}</Badge>
                        )}
                      </div>
                      <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        {copy.hint}
                      </p>
                    </div>
                    <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {conflict.detectedAt.slice(0, 10)}
                    </span>
                  </div>

                  {conflict.details && Object.keys(conflict.details).length > 0 ? (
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

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      data-testid={`conflict-keep-local-${conflict.conflictId}`}
                      disabled={busy}
                      onClick={() => void handleResolve(conflict.conflictId, 'keep_local')}
                      className="fv-btn fv-btn-primary !h-7 !text-[11.5px]"
                    >
                      {isZh ? '保留本机版本' : 'Keep This Device'}
                    </button>
                    <button
                      type="button"
                      data-testid={`conflict-keep-remote-${conflict.conflictId}`}
                      disabled={busy}
                      onClick={() => void handleResolve(conflict.conflictId, 'keep_remote')}
                      className="fv-btn !h-7 !text-[11.5px]"
                    >
                      {isZh ? '采用对端版本' : 'Use Other Device'}
                    </button>
                    <button
                      type="button"
                      data-testid={`conflict-keep-both-${conflict.conflictId}`}
                      disabled={busy}
                      onClick={() => void handleResolve(conflict.conflictId, 'keep_both')}
                      className="fv-btn !h-7 !text-[11.5px]"
                    >
                      {isZh ? '两条都保留' : 'Keep Both'}
                    </button>
                    {conflict.conflictKind === 'reconciliation_lock_violation' ? (
                      <button
                        type="button"
                        data-testid={`conflict-unlock-apply-${conflict.conflictId}`}
                        disabled={busy}
                        onClick={() => void handleResolve(conflict.conflictId, 'unlock_and_apply')}
                        className="fv-btn !h-7 !text-[11.5px]"
                      >
                        {isZh ? '解锁对账期并应用' : 'Unlock Period & Apply'}
                      </button>
                    ) : null}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    </Dialog>
  )
}
