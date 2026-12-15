import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Bell,
  Briefcase,
  Check,
  CheckCircle2,
  Edit3,
  RefreshCw,
  Repeat,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
  X
} from 'lucide-react'
import {
  CURRENCIES,
  type CurrencyCode,
  type ExecuteNlDraftActionsResult,
  type ParsedNlActionDraft
} from '@shared/types/domain'
import type { IpcResult } from '@shared/types/ipc'
import { useLedgerText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface NlActionDraftCardsProps {
  drafts: ParsedNlActionDraft[]
  warnings?: string[]
  unmatchedLines?: string[]
  compact?: boolean
  disabled?: boolean
  onDraftsChange?: (nextDrafts: ParsedNlActionDraft[]) => void
  onExecuteDrafts?: (
    selectedDrafts: ParsedNlActionDraft[]
  ) => Promise<IpcResult<ExecuteNlDraftActionsResult> | null>
  onCommitted?: (result: ExecuteNlDraftActionsResult) => void
  onClear?: () => void
}

function confidenceBadgeTone(confidence: ParsedNlActionDraft['confidence']): BadgeTone {
  if (confidence === 'high') return 'ok'
  if (confidence === 'medium') return 'warn'
  return 'neutral'
}

function actionKindBadgeTone(draft: ParsedNlActionDraft): BadgeTone {
  if (draft.kind === 'record_trade') {
    return draft.side === 'SELL' ? 'warn' : 'accent'
  }
  if (draft.kind === 'cash_deposit' || draft.kind === 'holding_opening') return 'ok'
  if (draft.kind === 'cash_withdrawal') return 'warn'
  if (draft.kind === 'create_alert') return 'danger'
  return 'accent'
}

function renderActionIcon(draft: ParsedNlActionDraft) {
  switch (draft.kind) {
    case 'record_trade':
      return draft.side === 'SELL' ? (
        <TrendingDown size={13.5} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
      ) : (
        <TrendingUp size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
      )
    case 'cash_deposit':
      return <ArrowDownToLine size={13.5} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
    case 'cash_withdrawal':
      return <ArrowUpFromLine size={13.5} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
    case 'holding_opening':
      return <Briefcase size={13.5} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
    case 'create_alert':
      return <Bell size={13.5} strokeWidth={1.9} style={{ color: 'var(--status-danger)' }} />
    case 'create_sip':
      return <Repeat size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
    case 'create_goal':
      return <Target size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
    default:
      return <ArrowLeftRight size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
  }
}

function formatNumberCompact(value: number | null | undefined, maxDecimals = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--'
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals
  })
}

function parseOptionalNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '')
  if (!cleaned) return null
  const num = Number(cleaned)
  return Number.isFinite(num) ? num : null
}

export function NlActionDraftCards({
  drafts,
  warnings = [],
  unmatchedLines = [],
  compact = false,
  disabled = false,
  onDraftsChange,
  onExecuteDrafts,
  onCommitted,
  onClear
}: NlActionDraftCardsProps) {
  const { t } = useTranslation('shell')
  const ledgerText = useLedgerText()

  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const accounts = useAppStore((s) => s.accounts)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const loadWealthGoals = useAppStore((s) => s.loadWealthGoals)
  const loadSipPlans = useAppStore((s) => s.loadSipPlans)
  const loadAlertsData = useAppStore((s) => s.loadAlertsData)
  const pushToast = useAppStore((s) => s.pushToast)

  const [localDrafts, setLocalDrafts] = useState<ParsedNlActionDraft[]>(drafts)
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [committing, setCommitting] = useState(false)
  const [commitError, setCommitError] = useState<string | null>(null)
  const [lastResult, setLastResult] = useState<ExecuteNlDraftActionsResult | null>(null)

  const draftSignature = useMemo(
    () => drafts.map((d) => `${d.id}:${d.kind}:${d.eventDate}`).join('|'),
    [drafts]
  )

  useEffect(() => {
    setLocalDrafts(drafts)
    setSelectedIds((prev) => {
      const next: Record<string, boolean> = {}
      for (const item of drafts) {
        next[item.id] = prev[item.id] ?? true
      }
      return next
    })
    setCommitError(null)
    setLastResult(null)
    setEditingId(null)
  }, [draftSignature, drafts])

  const updateDraftList = (nextList: ParsedNlActionDraft[]) => {
    setLocalDrafts(nextList)
    onDraftsChange?.(nextList)
  }

  const updateDraft = (id: string, patch: Partial<ParsedNlActionDraft>) => {
    const nextList = localDrafts.map((item) => {
      if (item.id !== id) return item
      const updated = { ...item, ...patch }
      if (
        (updated.kind === 'record_trade' || updated.kind === 'holding_opening') &&
        (patch.quantity !== undefined || patch.unitPrice !== undefined)
      ) {
        if (
          typeof updated.quantity === 'number' &&
          updated.quantity > 0 &&
          typeof updated.unitPrice === 'number' &&
          updated.unitPrice > 0
        ) {
          updated.amount = Number((updated.quantity * updated.unitPrice).toFixed(2))
        }
      }
      return updated
    })
    updateDraftList(nextList)
  }

  const removeDraft = (id: string) => {
    const nextList = localDrafts.filter((item) => item.id !== id)
    setSelectedIds((prev) => {
      const copy = { ...prev }
      delete copy[id]
      return copy
    })
    if (editingId === id) setEditingId(null)
    updateDraftList(nextList)
  }

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }))
  }

  const selectedDrafts = useMemo(
    () => localDrafts.filter((item) => selectedIds[item.id] ?? true),
    [localDrafts, selectedIds]
  )

  const formatKindLabel = (draft: ParsedNlActionDraft): string => {
    switch (draft.kind) {
      case 'record_trade':
        return draft.side === 'SELL'
          ? t('nlActions.kindSell', { defaultValue: 'Sell Trade' })
          : t('nlActions.kindBuy', { defaultValue: 'Buy Trade' })
      case 'cash_deposit':
        return t('nlActions.kindDeposit', { defaultValue: 'Cash Deposit' })
      case 'cash_withdrawal':
        return t('nlActions.kindWithdrawal', { defaultValue: 'Cash Withdrawal' })
      case 'holding_opening':
        return t('nlActions.kindOpening', { defaultValue: 'Opening Position' })
      case 'create_alert':
        return t('nlActions.kindAlert', { defaultValue: 'Price Alert' })
      case 'create_sip':
        return t('nlActions.kindSip', { defaultValue: 'SIP Plan' })
      case 'create_goal':
        return t('nlActions.kindGoal', { defaultValue: 'Wealth Goal' })
    }
  }

  const formatConfidenceLabel = (confidence: ParsedNlActionDraft['confidence']): string => {
    if (confidence === 'high') {
      return t('nlActions.confHigh', { defaultValue: 'High confidence' })
    }
    if (confidence === 'medium') {
      return t('nlActions.confMedium', { defaultValue: 'Review suggested' })
    }
    return t('nlActions.confLow', { defaultValue: 'Check fields' })
  }

  const formatSipFrequency = (freq: ParsedNlActionDraft['sipFrequency']): string => {
    if (freq === 'weekly') return t('nlActions.freqWeekly', { defaultValue: 'Weekly' })
    if (freq === 'biweekly') return t('nlActions.freqBiweekly', { defaultValue: 'Biweekly' })
    return t('nlActions.freqMonthly', { defaultValue: 'Monthly' })
  }

  const handleCommitAll = async () => {
    if (committing || disabled || selectedDrafts.length === 0) return
    setCommitError(null)
    setCommitting(true)
    try {
      let res: IpcResult<ExecuteNlDraftActionsResult> | null = null
      if (onExecuteDrafts) {
        res = await onExecuteDrafts(selectedDrafts)
      } else {
        res = await runEpochGuarded(
          (api) => {
            if (typeof api.executeApprovedDraftActions !== 'function') {
              return Promise.resolve({
                ok: false as const,
                error: 'INTERNAL_ERROR' as const,
                message: t('nlActions.executorUnavailable', {
                  defaultValue: 'Action commit service is unavailable right now.'
                })
              })
            }
            return api.executeApprovedDraftActions({ drafts: selectedDrafts })
          },
          () => {}
        )
      }
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          setCommitError(res.message)
        }
        return
      }

      setLastResult(res.data)
      const committedKinds = new Set(
        res.data.results.filter((r) => r.status === 'committed').map((r) => r.kind)
      )
      await loadWorkbenchData()
      if (committedKinds.has('create_goal')) void loadWealthGoals()
      if (committedKinds.has('create_sip')) void loadSipPlans()
      if (committedKinds.has('create_alert')) void loadAlertsData()

      pushToast({
        tone: res.data.failedCount > 0 ? 'warn' : 'ok',
        title:
          res.data.failedCount > 0
            ? t('nlActions.commitPartialToast', {
                committed: res.data.committedCount,
                failed: res.data.failedCount,
                defaultValue: 'Committed {{committed}} action(s), {{failed}} need attention'
              })
            : t('nlActions.commitSuccessToast', {
                committed: res.data.committedCount,
                defaultValue: 'Committed {{committed}} action(s) to ledger'
              }),
        description: res.data.backupPath
          ? t('nlActions.backupSnapshotCreated', {
              defaultValue: 'Verified SQLite safety snapshot created automatically before write.'
            })
          : undefined
      })

      onCommitted?.(res.data)
    } finally {
      setCommitting(false)
    }
  }

  if (localDrafts.length === 0 && warnings.length === 0 && unmatchedLines.length === 0) {
    return null
  }

  return (
    <div
      data-testid="ai-nl-action-cards"
      className="space-y-2.5 rounded-[10px] border p-3"
      style={{
        backgroundColor: 'var(--bg-subtle)',
        borderColor: 'var(--border-hairline)'
      }}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <ShieldCheck size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
          <span
            className="text-[12px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('nlActions.title', { defaultValue: 'Parsed Action Drafts' })}
          </span>
          <Badge tone="accent">
            {t('nlActions.selectedCount', {
              selected: selectedDrafts.length,
              total: localDrafts.length,
              defaultValue: '{{selected}}/{{total}} selected'
            })}
          </Badge>
        </div>

        {onClear ? (
          <button
            type="button"
            disabled={committing || disabled}
            onClick={onClear}
            className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
          >
            {t('nlActions.clear', { defaultValue: 'Clear' })}
          </button>
        ) : null}
      </div>

      {/* Global Parser Warnings / Unmatched Lines */}
      {warnings.length > 0 ? (
        <div
          className="flex items-start gap-2 rounded-[6px] border px-2.5 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--status-warn)'
          }}
        >
          <AlertTriangle size={13} strokeWidth={1.9} className="mt-0.5 shrink-0" />
          <div className="min-w-0 space-y-0.5">
            {warnings.map((w, idx) => (
              <div key={idx}>
                <MaskedValue value={w} />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {unmatchedLines.length > 0 ? (
        <div
          className="rounded-[6px] border px-2.5 py-2 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-muted)'
          }}
        >
          <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
            {t('nlActions.unmatchedHeading', {
              count: unmatchedLines.length,
              defaultValue: 'Unrecognized lines ({{count}}):'
            })}
          </span>{' '}
          {privacyBlur ? (
            <span>••••••</span>
          ) : (
            <span>{unmatchedLines.join(' · ')}</span>
          )}
        </div>
      ) : null}

      {/* Draft Action Cards */}
      <div className="space-y-2">
        {localDrafts.map((draft) => {
          const isSelected = selectedIds[draft.id] ?? true
          const isEditing = editingId === draft.id
          const matchedAccount = draft.accountId
            ? accounts.find((a) => a.id === draft.accountId) ?? null
            : null
          const accountDisplay = matchedAccount
            ? ledgerText(matchedAccount.name)
            : draft.accountName || t('nlActions.defaultAccount', { defaultValue: 'Primary Account' })
          const targetDisplay =
            draft.kind === 'create_goal'
              ? draft.goalName || t('nlActions.untitledGoal', { defaultValue: 'Wealth Goal' })
              : [draft.symbol, draft.assetName].filter(Boolean).join(' · ') || '--'
          const itemResult = lastResult?.results.find((r) => r.draftId === draft.id) ?? null

          const showQty = draft.kind === 'record_trade' || draft.kind === 'holding_opening'
          const showPrice = draft.kind === 'record_trade' || draft.kind === 'holding_opening'
          const showAlertThreshold = draft.kind === 'create_alert'
          const showAmount =
            draft.kind === 'cash_deposit' ||
            draft.kind === 'cash_withdrawal' ||
            draft.kind === 'create_sip' ||
            draft.kind === 'create_goal' ||
            (showQty && draft.amount !== null && draft.amount !== undefined)

          return (
            <div
              key={draft.id}
              data-testid={`nl-action-card-${draft.id}`}
              data-action-kind={draft.kind}
              className="space-y-2 rounded-[8px] border p-2.5 transition-colors"
              style={{
                backgroundColor: isSelected ? 'var(--bg-surface)' : 'transparent',
                borderColor:
                  itemResult?.status === 'committed'
                    ? 'var(--status-ok-border)'
                    : itemResult?.status === 'failed'
                      ? 'var(--status-danger-border)'
                      : isSelected
                        ? 'var(--border-strong)'
                        : 'var(--border-hairline)',
                opacity: isSelected ? 1 : 0.62
              }}
            >
              {/* Card Top Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <input
                    type="checkbox"
                    data-testid={`nl-action-check-${draft.id}`}
                    aria-label={t('nlActions.toggleSelectAria', {
                      kind: formatKindLabel(draft),
                      defaultValue: 'Select {{kind}} draft'
                    })}
                    checked={isSelected}
                    disabled={committing || disabled}
                    onChange={() => toggleSelected(draft.id)}
                  />
                  {renderActionIcon(draft)}
                  <Badge tone={actionKindBadgeTone(draft)}>{formatKindLabel(draft)}</Badge>
                  <Badge tone={confidenceBadgeTone(draft.confidence)}>
                    {formatConfidenceLabel(draft.confidence)}
                  </Badge>
                  {draft.suggestCreateAccount ? (
                    <Badge tone="neutral">
                      {t('nlActions.autoAccountBadge', { defaultValue: 'Auto-create Account' })}
                    </Badge>
                  ) : null}
                  {draft.suggestCreateAsset ? (
                    <Badge tone="neutral">
                      {t('nlActions.autoAssetBadge', { defaultValue: 'Auto-create Asset' })}
                    </Badge>
                  ) : null}
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid={`nl-action-edit-btn-${draft.id}`}
                    disabled={committing || disabled}
                    onClick={() => setEditingId(isEditing ? null : draft.id)}
                    className="fv-btn fv-btn-ghost !h-6 !px-1.5 !text-[11px]"
                    title={
                      isEditing
                        ? t('nlActions.doneEdit', { defaultValue: 'Done' })
                        : t('nlActions.edit', { defaultValue: 'Edit' })
                    }
                  >
                    {isEditing ? <Check size={12} strokeWidth={2} /> : <Edit3 size={12} strokeWidth={1.85} />}
                    <span>
                      {isEditing
                        ? t('nlActions.doneEdit', { defaultValue: 'Done' })
                        : t('nlActions.edit', { defaultValue: 'Edit' })}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid={`nl-action-remove-btn-${draft.id}`}
                    disabled={committing || disabled}
                    onClick={() => removeDraft(draft.id)}
                    aria-label={t('nlActions.remove', { defaultValue: 'Remove draft' })}
                    className="fv-icon-btn !h-6 !w-6"
                  >
                    <X size={12} strokeWidth={1.9} />
                  </button>
                </div>
              </div>

              {/* Matte Structured Summary Grid */}
              <div
                className={`grid gap-2 text-[11.5px] ${
                  compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'
                }`}
              >
                {draft.kind !== 'create_goal' ? (
                  <div className="min-w-0">
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('nlActions.fieldAccount', { defaultValue: 'Account' })}
                    </div>
                    <div
                      className="truncate font-medium"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <MaskedValue value={accountDisplay} />
                    </div>
                  </div>
                ) : null}

                {draft.kind !== 'cash_deposit' && draft.kind !== 'cash_withdrawal' ? (
                  <div className="min-w-0">
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {draft.kind === 'create_goal'
                        ? t('nlActions.fieldGoal', { defaultValue: 'Goal' })
                        : t('nlActions.fieldSymbol', { defaultValue: 'Instrument' })}
                    </div>
                    <div
                      className="truncate font-mono-num font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <MaskedValue value={targetDisplay} />
                    </div>
                  </div>
                ) : null}

                {showQty ? (
                  <div className="min-w-0">
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('nlActions.fieldQuantity', { defaultValue: 'Quantity' })}
                    </div>
                    <div className="font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                      <MaskedValue value={formatNumberCompact(draft.quantity)} />
                    </div>
                  </div>
                ) : null}

                {showPrice ? (
                  <div className="min-w-0">
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('nlActions.fieldPrice', { defaultValue: 'Unit Price' })}
                    </div>
                    <div className="font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                      <MaskedValue
                        value={
                          draft.unitPrice !== null && draft.unitPrice !== undefined
                            ? `${draft.currency} ${formatNumberCompact(draft.unitPrice)}`
                            : '--'
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {showAlertThreshold ? (
                  <div className="min-w-0">
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('nlActions.fieldTrigger', { defaultValue: 'Alert Trigger' })}
                    </div>
                    <div className="font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                      <MaskedValue
                        value={`${
                          draft.alertDirection === 'above'
                            ? t('nlActions.above', { defaultValue: 'Above' })
                            : t('nlActions.below', { defaultValue: 'Below' })
                        } ${draft.currency} ${formatNumberCompact(draft.alertThresholdPrice)}`}
                      />
                    </div>
                  </div>
                ) : null}

                {showAmount ? (
                  <div className="min-w-0">
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {draft.kind === 'create_goal'
                        ? t('nlActions.fieldTargetAmount', { defaultValue: 'Target Amount' })
                        : draft.kind === 'create_sip'
                          ? t('nlActions.fieldSipAmount', { defaultValue: 'Per-Run Amount' })
                          : t('nlActions.fieldAmount', { defaultValue: 'Amount' })}
                    </div>
                    <div className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      <MaskedValue
                        value={
                          draft.amount !== null && draft.amount !== undefined
                            ? `${draft.currency} ${formatNumberCompact(draft.amount, 2)}`
                            : '--'
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {draft.kind === 'create_sip' ? (
                  <div className="min-w-0">
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('nlActions.fieldCadence', { defaultValue: 'Cadence' })}
                    </div>
                    <div className="font-medium tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                      {formatSipFrequency(draft.sipFrequency)}
                      {draft.sipDayOfPeriod ? ` · #${draft.sipDayOfPeriod}` : ''}
                    </div>
                  </div>
                ) : null}

                <div className="min-w-0">
                  <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {draft.kind === 'create_goal'
                      ? t('nlActions.fieldTargetDate', { defaultValue: 'Target Date' })
                      : t('nlActions.fieldDate', { defaultValue: 'Date / Currency' })}
                  </div>
                  <div className="font-mono-num" style={{ color: 'var(--ink-secondary)' }}>
                    {draft.kind === 'create_goal'
                      ? draft.goalTargetDate || draft.eventDate
                      : `${draft.eventDate} · ${draft.currency}`}
                  </div>
                </div>
              </div>

              {/* Inline Editable Fields */}
              {isEditing ? (
                <div
                  data-testid={`nl-action-editor-${draft.id}`}
                  className="grid grid-cols-1 gap-2 border-t pt-2.5 sm:grid-cols-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {draft.kind !== 'create_goal' ? (
                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[10.5px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t('nlActions.fieldAccount', { defaultValue: 'Account' })}
                      </label>
                      <select
                        value={draft.accountId ?? '__auto__'}
                        onChange={(e) => {
                          const val = e.target.value
                          if (val === '__auto__') {
                            updateDraft(draft.id, {
                              accountId: null,
                              suggestCreateAccount: true
                            })
                          } else {
                            const acc = accounts.find((a) => a.id === val)
                            updateDraft(draft.id, {
                              accountId: val,
                              accountName: acc?.name ?? draft.accountName,
                              suggestCreateAccount: false
                            })
                          }
                        }}
                        className="fv-select !h-7 !text-[11.5px]"
                      >
                        <option value="__auto__">
                          {draft.accountName
                            ? `${privacyBlur ? '••••••' : draft.accountName} (${t('nlActions.autoCreateOption', { defaultValue: 'Auto-create' })})`
                            : t('nlActions.autoCreateAccountOption', {
                                defaultValue: 'Auto-create Primary Account'
                              })}
                        </option>
                        {accounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {privacyBlur ? '••••••' : ledgerText(acc.name)} ({acc.defaultCurrency})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}

                  {draft.kind === 'record_trade' ? (
                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[10.5px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t('nlActions.fieldSide', { defaultValue: 'Side' })}
                      </label>
                      <select
                        value={draft.side ?? 'BUY'}
                        onChange={(e) =>
                          updateDraft(draft.id, { side: e.target.value as 'BUY' | 'SELL' })
                        }
                        className="fv-select !h-7 !text-[11.5px]"
                      >
                        <option value="BUY">{t('nlActions.kindBuy', { defaultValue: 'Buy Trade' })}</option>
                        <option value="SELL">{t('nlActions.kindSell', { defaultValue: 'Sell Trade' })}</option>
                      </select>
                    </div>
                  ) : null}

                  {draft.kind === 'create_goal' ? (
                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[10.5px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t('nlActions.fieldGoal', { defaultValue: 'Goal' })}
                      </label>
                      <input
                        type={privacyBlur ? 'password' : 'text'}
                        value={draft.goalName ?? ''}
                        onChange={(e) => updateDraft(draft.id, { goalName: e.target.value })}
                        className="fv-input !h-7 !text-[11.5px]"
                      />
                    </div>
                  ) : draft.kind !== 'cash_deposit' && draft.kind !== 'cash_withdrawal' ? (
                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[10.5px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t('nlActions.fieldSymbol', { defaultValue: 'Instrument' })}
                      </label>
                      <input
                        type={privacyBlur ? 'password' : 'text'}
                        value={draft.symbol ?? ''}
                        onChange={(e) =>
                          updateDraft(draft.id, { symbol: e.target.value.toUpperCase() })
                        }
                        className="fv-input !h-7 font-mono-num !text-[11.5px]"
                      />
                    </div>
                  ) : null}

                  {showQty ? (
                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[10.5px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t('nlActions.fieldQuantity', { defaultValue: 'Quantity' })}
                      </label>
                      <input
                        type={privacyBlur ? 'password' : 'text'}
                        inputMode="decimal"
                        value={draft.quantity ?? ''}
                        onChange={(e) =>
                          updateDraft(draft.id, { quantity: parseOptionalNumber(e.target.value) })
                        }
                        className="fv-input !h-7 font-mono-num !text-[11.5px]"
                      />
                    </div>
                  ) : null}

                  {showPrice ? (
                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[10.5px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t('nlActions.fieldPrice', { defaultValue: 'Unit Price' })}
                      </label>
                      <input
                        type={privacyBlur ? 'password' : 'text'}
                        inputMode="decimal"
                        value={draft.unitPrice ?? ''}
                        onChange={(e) =>
                          updateDraft(draft.id, { unitPrice: parseOptionalNumber(e.target.value) })
                        }
                        className="fv-input !h-7 font-mono-num !text-[11.5px]"
                      />
                    </div>
                  ) : null}

                  {showAlertThreshold ? (
                    <>
                      <div className="flex flex-col gap-1">
                        <label
                          className="text-[10.5px] font-medium"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {t('nlActions.fieldDirection', { defaultValue: 'Direction' })}
                        </label>
                        <select
                          value={draft.alertDirection ?? 'below'}
                          onChange={(e) =>
                            updateDraft(draft.id, {
                              alertDirection: e.target.value as 'above' | 'below'
                            })
                          }
                          className="fv-select !h-7 !text-[11.5px]"
                        >
                          <option value="below">
                            {t('nlActions.below', { defaultValue: 'Below' })}
                          </option>
                          <option value="above">
                            {t('nlActions.above', { defaultValue: 'Above' })}
                          </option>
                        </select>
                      </div>
                      <div className="flex flex-col gap-1">
                        <label
                          className="text-[10.5px] font-medium"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {t('nlActions.fieldThresholdPrice', { defaultValue: 'Threshold Price' })}
                        </label>
                        <input
                          type={privacyBlur ? 'password' : 'text'}
                          inputMode="decimal"
                          value={draft.alertThresholdPrice ?? ''}
                          onChange={(e) =>
                            updateDraft(draft.id, {
                              alertThresholdPrice: parseOptionalNumber(e.target.value)
                            })
                          }
                          className="fv-input !h-7 font-mono-num !text-[11.5px]"
                        />
                      </div>
                    </>
                  ) : null}

                  {showAmount ? (
                    <div className="flex flex-col gap-1">
                      <label
                        className="text-[10.5px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {t('nlActions.fieldAmount', { defaultValue: 'Amount' })}
                      </label>
                      <input
                        type={privacyBlur ? 'password' : 'text'}
                        inputMode="decimal"
                        value={draft.amount ?? ''}
                        onChange={(e) =>
                          updateDraft(draft.id, { amount: parseOptionalNumber(e.target.value) })
                        }
                        className="fv-input !h-7 font-mono-num !text-[11.5px]"
                      />
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-1">
                    <label
                      className="text-[10.5px] font-medium"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {t('nlActions.fieldCurrency', { defaultValue: 'Currency' })}
                    </label>
                    <select
                      value={draft.currency}
                      onChange={(e) =>
                        updateDraft(draft.id, { currency: e.target.value as CurrencyCode })
                      }
                      className="fv-select !h-7 !text-[11.5px]"
                    >
                      {CURRENCIES.map((cur) => (
                        <option key={cur} value={cur}>
                          {cur}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label
                      className="text-[10.5px] font-medium"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {draft.kind === 'create_goal'
                        ? t('nlActions.fieldTargetDate', { defaultValue: 'Target Date' })
                        : t('nlActions.fieldDateOnly', { defaultValue: 'Date' })}
                    </label>
                    <input
                      type="date"
                      value={
                        draft.kind === 'create_goal'
                          ? (draft.goalTargetDate ?? draft.eventDate)
                          : draft.eventDate
                      }
                      onChange={(e) =>
                        updateDraft(
                          draft.id,
                          draft.kind === 'create_goal'
                            ? { goalTargetDate: e.target.value }
                            : { eventDate: e.target.value }
                        )
                      }
                      className="fv-input !h-7 font-mono-num !text-[11.5px]"
                    />
                  </div>
                </div>
              ) : null}

              {/* Per-Draft Warnings */}
              {draft.warnings.length > 0 ? (
                <div
                  className="flex items-start gap-1.5 text-[11px]"
                  style={{ color: 'var(--status-warn)' }}
                >
                  <AlertTriangle size={12} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                  <span>
                    <MaskedValue value={draft.warnings.join(' · ')} />
                  </span>
                </div>
              ) : null}

              {/* Per-Draft Commit Result */}
              {itemResult ? (
                <div
                  className="flex items-center gap-1.5 rounded-[5px] border px-2 py-1 text-[11px]"
                  style={{
                    backgroundColor:
                      itemResult.status === 'committed'
                        ? 'var(--status-ok-soft)'
                        : 'var(--status-danger-soft)',
                    borderColor:
                      itemResult.status === 'committed'
                        ? 'var(--status-ok-border)'
                        : 'var(--status-danger-border)',
                    color:
                      itemResult.status === 'committed'
                        ? 'var(--status-ok)'
                        : 'var(--status-danger)'
                  }}
                >
                  {itemResult.status === 'committed' ? (
                    <CheckCircle2 size={12} strokeWidth={2} className="shrink-0" />
                  ) : (
                    <AlertTriangle size={12} strokeWidth={2} className="shrink-0" />
                  )}
                  <span className="min-w-0 truncate">
                    <MaskedValue value={itemResult.error || itemResult.summary} />
                  </span>
                </div>
              ) : null}
            </div>
          )
        })}
      </div>

      {/* Commit Error */}
      {commitError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[6px] border px-2.5 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--status-danger-soft)',
            borderColor: 'var(--status-danger-border)',
            color: 'var(--status-danger)'
          }}
        >
          <AlertTriangle size={13} strokeWidth={1.9} className="mt-0.5 shrink-0" />
          <span>{commitError}</span>
        </div>
      ) : null}

      {/* Footer Commit CTA */}
      {localDrafts.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('nlActions.snapshotNotice', {
              defaultValue: 'Auto safety snapshot created before committing'
            })}
          </span>
          <button
            type="button"
            data-testid="nl-action-confirm-all-btn"
            disabled={committing || disabled || selectedDrafts.length === 0}
            onClick={() => void handleCommitAll()}
            className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
          >
            {committing ? (
              <RefreshCw size={12} strokeWidth={2} className="fv-spin" />
            ) : (
              <CheckCircle2 size={12.5} strokeWidth={2} />
            )}
            <span>
              {committing
                ? t('nlActions.committing', { defaultValue: 'Committing…' })
                : t('nlActions.confirmAllBtn', {
                    count: selectedDrafts.length,
                    defaultValue: 'Commit All to Ledger ({{count}})'
                  })}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  )
}
