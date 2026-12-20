import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Eye,
  Info,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Undo2,
  Wrench,
  X
} from 'lucide-react'
import type {
  AgentAutonomyMode,
  ApplySafeRepairResult,
  SafeRepairOperationInput
} from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import {
  buildAuditFindingDisplay,
  extractRepairableOperations,
  resolveAutoAuditTriggerKey,
  MASKED_PLACEHOLDER
} from './agentUiHelpers'

export interface AgentAuditWorkflowSectionProps {
  autonomyMode: AgentAutonomyMode
  isPaused: boolean
  autoRunOnMount?: boolean
}

function severityTone(severity: 'error' | 'warn' | 'info'): BadgeTone {
  if (severity === 'error') return 'danger'
  if (severity === 'warn') return 'warn'
  return 'neutral'
}

export function AgentAuditWorkflowSection({
  autonomyMode,
  isPaused,
  autoRunOnMount = false
}: AgentAuditWorkflowSectionProps) {
  const { t } = useTranslation('agent')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const report = useAppStore((s) => s.latestContradictionAudit)
  const auditing = useAppStore((s) => s.auditingLedgerContradictions)
  const applyingRepair = useAppStore((s) => s.applyingSafeRepair)
  const undoing = useAppStore((s) => s.undoingAgentAction)
  const runLedgerContradictionAudit = useAppStore((s) => s.runLedgerContradictionAudit)
  const applySafeLedgerRepair = useAppStore((s) => s.applySafeLedgerRepair)
  const undoAgentAction = useAppStore((s) => s.undoAgentAction)
  const handleAgentUiCommand = useAppStore((s) => s.handleAgentUiCommand)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const pushToast = useAppStore((s) => s.pushToast)

  const [dryRunPreview, setDryRunPreview] = useState<{
    operations: SafeRepairOperationInput[]
    result: ApplySafeRepairResult
  } | null>(null)
  const [lastRepairBanner, setLastRepairBanner] = useState<{
    appliedCount: number
    undoEntryId: string | null
  } | null>(null)

  const lastAutoAuditKeyRef = useRef<string | null>(null)
  const autoAuditTriggerKey = resolveAutoAuditTriggerKey({
    autoRunOnMount,
    report,
    privacyBlur
  })

  useEffect(() => {
    if (autoAuditTriggerKey === null) {
      lastAutoAuditKeyRef.current = null
      return
    }
    if (auditing || lastAutoAuditKeyRef.current === autoAuditTriggerKey) return
    lastAutoAuditKeyRef.current = autoAuditTriggerKey
    if (report && report.redacted !== privacyBlur) {
      setDryRunPreview(null)
    }
    void runLedgerContradictionAudit({ privacyRatioOnly: privacyBlur })
  }, [auditing, autoAuditTriggerKey, privacyBlur, report, runLedgerContradictionAudit])

  const repairableItems = useMemo(
    () => (report ? extractRepairableOperations(report.findings, report.redacted) : []),
    [report]
  )

  const findingDisplays = useMemo(
    () =>
      (report?.findings ?? []).map((f) => buildAuditFindingDisplay(f, locale, privacyBlur)),
    [locale, privacyBlur, report?.findings]
  )

  const handleRunAudit = async () => {
    lastAutoAuditKeyRef.current = autoAuditTriggerKey
    setDryRunPreview(null)
    const res = await runLedgerContradictionAudit({ privacyRatioOnly: privacyBlur })
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('audit.auditFailedToast'),
        description: privacyBlur ? undefined : res.message
      })
    }
  }

  const handleDryRun = async (operations: SafeRepairOperationInput[]) => {
    if (operations.length === 0 || applyingRepair || privacyBlur || report?.redacted) return
    const res = await applySafeLedgerRepair({ dryRun: true, operations })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('audit.repairFailedToast'),
          description: privacyBlur ? undefined : res.message
        })
      }
      return
    }
    setDryRunPreview({ operations, result: res.data })
  }

  const handleApplyRepair = async (operations: SafeRepairOperationInput[]) => {
    if (operations.length === 0 || applyingRepair || isPaused || privacyBlur || report?.redacted) return
    const res = await applySafeLedgerRepair({ dryRun: false, operations })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('audit.repairFailedToast'),
          description: privacyBlur ? undefined : res.message
        })
      }
      return
    }
    setDryRunPreview(null)
    if (res.data.appliedCount > 0) {
      setLastRepairBanner({
        appliedCount: res.data.appliedCount,
        undoEntryId: res.data.undoEntryId
      })
      pushToast({
        tone: 'ok',
        title: t('audit.repairSuccessToast', { count: res.data.appliedCount })
      })
      void runLedgerContradictionAudit({ privacyRatioOnly: privacyBlur })
    } else if (res.data.failedCount > 0) {
      pushToast({
        tone: 'warn',
        title: t('audit.repairFailedToast')
      })
    }
  }

  const handleUndoRepair = async () => {
    if (!lastRepairBanner?.undoEntryId || undoing) return
    const res = await undoAgentAction(lastRepairBanner.undoEntryId)
    if (!res) return
    if (res.ok) {
      setLastRepairBanner(null)
      pushToast({ tone: 'ok', title: t('takeoverHud.undoSuccessToast') })
      void runLedgerContradictionAudit({ privacyRatioOnly: privacyBlur })
    } else if (res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('takeoverHud.undoFailedToast'),
        description: privacyBlur ? undefined : res.message
      })
    }
  }

  const handleJumpToFinding = (finding: (typeof findingDisplays)[number]) => {
    if (finding.eventIds.length > 0) {
      handleAgentUiCommand({
        commandId: `local-highlight-${finding.id}`,
        action: 'highlight_events',
        eventIds: finding.eventIds,
        view: 'journal',
        issuedAt: new Date().toISOString()
      })
      return
    }
    if (finding.symbolText && !privacyBlur) {
      handleAgentUiCommand({
        commandId: `local-focus-${finding.id}`,
        action: 'focus_symbol',
        symbol: finding.symbolText,
        market: finding.market,
        issuedAt: new Date().toISOString()
      })
      return
    }
    setActiveView('holdings')
  }

  const healthTone: BadgeTone = !report
    ? 'neutral'
    : report.summary.errorCount > 0
      ? 'danger'
      : report.summary.warnCount > 0
        ? 'warn'
        : 'ok'

  return (
    <div data-testid="agent-audit-workflow" className="space-y-2.5">
      {/* Header Card */}
      <div
        className="space-y-2 rounded-[8px] border p-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <Wrench size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('audit.title')}</span>
            </div>
            <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              {t('audit.subtitle')}
            </p>
          </div>
          <button
            type="button"
            data-testid="agent-audit-run-btn"
            disabled={auditing}
            onClick={() => void handleRunAudit()}
            className="fv-btn fv-btn-primary !h-7 shrink-0 !px-2.5 !text-[11.5px]"
          >
            <RefreshCw size={11.5} strokeWidth={2} className={auditing ? 'fv-spin' : ''} />
            <span>
              {auditing
                ? t('audit.scanning')
                : report
                  ? t('audit.rescanBtn')
                  : t('audit.runBtn')}
            </span>
          </button>
        </div>

        {privacyBlur ? (
          <div
            data-testid="agent-audit-privacy-notice"
            className="space-y-1 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            <div className="flex items-center gap-1.5">
              <ShieldCheck size={12} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
              <span>{t('audit.privacyMaskedNotice')}</span>
            </div>
            <div
              data-testid="agent-audit-privacy-repair-paused"
              className="text-[10.5px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              {t('audit.privacyRepairPausedHint')}
            </div>
          </div>
        ) : null}

        {/* Summary Health Strip */}
        {report ? (
          <div
            data-testid="agent-audit-summary"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-2"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={healthTone}>
                <span>
                  {t('audit.healthScoreLabel')}{' '}
                  {privacyBlur ? '•••' : `${report.summary.healthScore}/100`}
                </span>
              </Badge>
              <Badge tone={report.summary.errorCount > 0 ? 'danger' : 'neutral'}>
                {t('audit.errorCount', {
                  count: privacyBlur ? '••' : report.summary.errorCount
                })}
              </Badge>
              <Badge tone={report.summary.warnCount > 0 ? 'warn' : 'neutral'}>
                {t('audit.warnCount', {
                  count: privacyBlur ? '••' : report.summary.warnCount
                })}
              </Badge>
              <span className="font-mono text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                {t('audit.eventsScanned', {
                  count: privacyBlur ? '••' : report.totalEventsScanned
                })}
              </span>
            </div>

            {repairableItems.length > 0 ? (
              autonomyMode === 'full_delegation_with_undo' ? (
                <button
                  type="button"
                  data-testid="agent-audit-repair-all-btn"
                  disabled={applyingRepair || isPaused || privacyBlur}
                  title={privacyBlur ? t('audit.privacyRepairPausedHint') : undefined}
                  onClick={() => void handleApplyRepair(repairableItems.map((i) => i.operation))}
                  className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11px]"
                >
                  {applyingRepair ? (
                    <RefreshCw size={11} strokeWidth={2} className="fv-spin" />
                  ) : (
                    <Wrench size={11} strokeWidth={2} />
                  )}
                  <span>
                    {applyingRepair
                      ? t('audit.repairing')
                      : t('audit.repairAllBtn', {
                          count: privacyBlur ? '••' : repairableItems.length
                        })}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="agent-audit-preview-all-btn"
                  disabled={applyingRepair || privacyBlur}
                  title={privacyBlur ? t('audit.privacyRepairPausedHint') : undefined}
                  onClick={() => void handleDryRun(repairableItems.map((i) => i.operation))}
                  className="fv-btn !h-6 !px-2.5 !text-[11px]"
                >
                  <Eye size={11} strokeWidth={2} />
                  <span>{t('audit.previewAllBtn')}</span>
                </button>
              )
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Post-Repair Instant 1-Click Undo Banner */}
      {lastRepairBanner ? (
        <div
          data-testid="agent-audit-repaired-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--status-ok-soft)',
            borderColor: 'var(--status-ok-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 font-semibold">
              <CheckCircle2 size={13} strokeWidth={2} style={{ color: 'var(--status-ok)' }} />
              <span>
                {t('audit.repairedBannerTitle', {
                  count: privacyBlur ? '••' : lastRepairBanner.appliedCount
                })}
              </span>
            </div>
            <div className="text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
              {t('audit.repairedBannerDesc')}
            </div>
          </div>
          {lastRepairBanner.undoEntryId ? (
            <button
              type="button"
              data-testid="agent-audit-undo-repair-btn"
              disabled={undoing}
              onClick={() => void handleUndoRepair()}
              className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11px]"
            >
              <Undo2 size={11} strokeWidth={2} />
              <span>{t('audit.repairedUndoBtn')}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Dry-Run Preview Diff Card (Confirm Each Batch Mode) */}
      {dryRunPreview ? (
        <div
          data-testid="agent-audit-dryrun-preview"
          className="space-y-2 rounded-[8px] border p-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--accent-border)'
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <Eye size={13} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('audit.previewCardTitle')}</span>
            </div>
            <button
              type="button"
              onClick={() => setDryRunPreview(null)}
              aria-label={t('audit.previewCancel')}
              className="fv-icon-btn !h-5 !w-5"
            >
              <X size={11} strokeWidth={2} />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="ok">
              {t('audit.previewReadyCount', {
                count: privacyBlur
                  ? '••'
                  : dryRunPreview.result.results.filter((r) => r.status === 'preview_ready').length
              })}
            </Badge>
            {dryRunPreview.result.failedCount > 0 ? (
              <Badge tone="danger">
                {t('audit.previewFailedCount', {
                  count: privacyBlur ? '••' : dryRunPreview.result.failedCount
                })}
              </Badge>
            ) : null}
          </div>

          <ul className="m-0 space-y-1 p-0">
            {dryRunPreview.result.results.map((item) => (
              <li
                key={`${item.index}-${item.action}`}
                className="flex items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <span className="min-w-0 truncate">
                  {privacyBlur
                    ? MASKED_PLACEHOLDER
                    : locale === 'zh-CN'
                      ? item.summaryZh
                      : item.summaryEn}
                </span>
                <Badge tone={item.status === 'preview_ready' ? 'ok' : 'danger'}>
                  {item.action}
                </Badge>
              </li>
            ))}
          </ul>

          <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setDryRunPreview(null)}
              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
            >
              {t('audit.previewCancel')}
            </button>
            <button
              type="button"
              data-testid="agent-audit-confirm-dryrun-btn"
              disabled={applyingRepair || isPaused || privacyBlur}
              title={privacyBlur ? t('audit.privacyRepairPausedHint') : undefined}
              onClick={() => void handleApplyRepair(dryRunPreview.operations)}
              className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11px]"
            >
              <ShieldCheck size={11} strokeWidth={2} />
              <span>
                {dryRunPreview.operations.length > 1
                  ? t('audit.confirmBatchRepairBtn', {
                      count: privacyBlur ? '••' : dryRunPreview.operations.length
                    })
                  : t('audit.confirmRepairBtn')}
              </span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Findings List or Empty State */}
      {!report ? (
        <div
          className="rounded-[8px] border px-3.5 py-5 text-center"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <ShieldCheck
            size={20}
            strokeWidth={1.75}
            className="mx-auto mb-1.5"
            style={{ color: 'var(--accent)' }}
          />
          <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('audit.emptyTitle')}
          </div>
          <p className="mx-auto mt-1 max-w-[320px] text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            {t('audit.emptyDesc')}
          </p>
        </div>
      ) : findingDisplays.length === 0 ? (
        <div
          data-testid="agent-audit-clean-state"
          className="rounded-[8px] border px-3.5 py-5 text-center"
          style={{
            backgroundColor: 'var(--status-ok-soft)',
            borderColor: 'var(--status-ok-border)'
          }}
        >
          <CheckCircle2
            size={20}
            strokeWidth={1.85}
            className="mx-auto mb-1.5"
            style={{ color: 'var(--status-ok)' }}
          />
          <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('audit.cleanTitle')}
          </div>
          <p className="mx-auto mt-1 max-w-[320px] text-[11px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
            {t('audit.cleanDesc')}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {findingDisplays.map((finding) => {
            const ruleLabel = t(`audit.rules.${finding.ruleCode}`, {
              defaultValue: finding.ruleCode
            })
            return (
              <article
                key={finding.id}
                data-testid={`agent-audit-finding-${finding.id}`}
                className="space-y-1.5 rounded-[8px] border p-2.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor:
                    finding.severity === 'error'
                      ? 'var(--status-danger-border)'
                      : finding.severity === 'warn'
                        ? 'var(--status-warn-border)'
                        : 'var(--border-hairline)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {finding.severity === 'error' ? (
                      <ShieldAlert size={13} strokeWidth={1.9} style={{ color: 'var(--status-danger)' }} />
                    ) : finding.severity === 'warn' ? (
                      <AlertTriangle size={13} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
                    ) : (
                      <Info size={13} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                    )}
                    <Badge tone={severityTone(finding.severity)}>
                      {finding.severity === 'error'
                        ? t('audit.severityError')
                        : finding.severity === 'warn'
                          ? t('audit.severityWarn')
                          : t('audit.severityInfo')}
                    </Badge>
                    <span className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {finding.titleText ?? ruleLabel}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {finding.symbolText ? (
                      <Badge tone="neutral" className="font-mono-num">
                        {finding.symbolText}
                      </Badge>
                    ) : null}
                    {finding.dateText ? (
                      <span className="font-mono text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                        {finding.dateText}
                      </span>
                    ) : null}
                  </div>
                </div>

                <p
                  className="m-0 text-[11.5px] leading-relaxed"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {finding.explanationText ?? t('audit.findingMaskedDesc')}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                  <Badge tone={finding.canAutoRepair ? 'accent' : 'neutral'}>
                    {finding.canAutoRepair
                      ? t('audit.autoFixableBadge')
                      : t('audit.manualReviewBadge')}
                  </Badge>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`agent-audit-jump-${finding.id}`}
                      onClick={() => handleJumpToFinding(finding)}
                      className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[10.5px]"
                    >
                      <span>
                        {finding.eventIds.length > 0
                          ? t('audit.jumpToLedger')
                          : t('audit.jumpToHolding')}
                      </span>
                      <ArrowUpRight size={10.5} strokeWidth={2} />
                    </button>

                    {finding.canAutoRepair && finding.repairOperation ? (
                      autonomyMode === 'confirm_each_batch' ? (
                        <button
                          type="button"
                          data-testid={`agent-audit-preview-single-${finding.id}`}
                          disabled={applyingRepair || privacyBlur}
                          title={privacyBlur ? t('audit.privacyRepairPausedHint') : undefined}
                          onClick={() => void handleDryRun([finding.repairOperation!])}
                          className="fv-btn !h-6 !px-2 !text-[10.5px]"
                        >
                          <Eye size={10.5} strokeWidth={2} />
                          <span>{t('audit.previewSingleBtn')}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          data-testid={`agent-audit-apply-single-${finding.id}`}
                          disabled={applyingRepair || isPaused || privacyBlur}
                          title={privacyBlur ? t('audit.privacyRepairPausedHint') : undefined}
                          onClick={() => void handleApplyRepair([finding.repairOperation!])}
                          className="fv-btn fv-btn-primary !h-6 !px-2 !text-[10.5px]"
                        >
                          <Wrench size={10.5} strokeWidth={2} />
                          <span>{t('audit.applySingleBtn')}</span>
                        </button>
                      )
                    ) : null}
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
