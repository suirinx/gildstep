import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Bot,
  History,
  OctagonX,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Undo2,
  X
} from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { buildTakeoverHudViewModel } from './agentUiHelpers'

export function AgentTakeoverHudBanner() {
  const { t } = useTranslation('agent')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const agentTakeoverState = useAppStore((s) => s.agentTakeoverState)
  const dismissedTakeoverUndoId = useAppStore((s) => s.dismissedTakeoverUndoId)
  const agentUndoJournal = useAppStore((s) => s.agentUndoJournal)
  const mcpSettings = useAppStore((s) => s.mcpSettings)
  const undoingAgentAction = useAppStore((s) => s.undoingAgentAction)
  const pauseAgentTakeover = useAppStore((s) => s.pauseAgentTakeover)
  const resumeAgentTakeover = useAppStore((s) => s.resumeAgentTakeover)
  const undoAgentAction = useAppStore((s) => s.undoAgentAction)
  const dismissTakeoverUndoBanner = useAppStore((s) => s.dismissTakeoverUndoBanner)
  const updateMcpSettings = useAppStore((s) => s.updateMcpSettings)
  const cancelLocalAgentRun = useAppStore((s) => s.cancelLocalAgentRun)
  const pushToast = useAppStore((s) => s.pushToast)

  const [togglingPause, setTogglingPause] = useState(false)
  const [stopping, setStopping] = useState(false)

  const vm = buildTakeoverHudViewModel(
    agentTakeoverState,
    locale,
    privacyBlur,
    dismissedTakeoverUndoId,
    agentUndoJournal
  )

  if (!vm) return null

  const actorLabel =
    vm.actorKind === 'mcp'
      ? t('takeoverHud.actorMcp')
      : vm.actorKind === 'copilot'
        ? t('takeoverHud.actorCopilot')
        : t('takeoverHud.actorDefault')

  const autonomyLabel =
    vm.autonomyMode === 'full_delegation_with_undo'
      ? t('takeoverHud.autonomyFull')
      : t('takeoverHud.autonomyConfirm')

  const handlePauseOrResume = async () => {
    if (togglingPause) return
    setTogglingPause(true)
    try {
      if (vm.mode === 'paused') {
        const res = await resumeAgentTakeover()
        if (res?.ok) {
          pushToast({ tone: 'ok', title: t('takeoverHud.resumedToast') })
        }
      } else {
        const res = await pauseAgentTakeover()
        if (res?.ok) {
          pushToast({ tone: 'warn', title: t('takeoverHud.pausedToast') })
        }
      }
    } finally {
      setTogglingPause(false)
    }
  }

  const handleEmergencyStop = async () => {
    if (stopping) return
    setStopping(true)
    try {
      await Promise.allSettled([
        pauseAgentTakeover(),
        cancelLocalAgentRun(),
        mcpSettings?.enabled && !mcpSettings.killSwitchActive
          ? updateMcpSettings({ killSwitchActive: true })
          : Promise.resolve()
      ])
      pushToast({ tone: 'danger', title: t('takeoverHud.stoppedToast') })
    } finally {
      setStopping(false)
    }
  }

  const handleUndo = async () => {
    if (undoingAgentAction || !vm.lastUndoEntryId) return
    const res = await undoAgentAction(vm.lastUndoEntryId)
    if (!res) return
    if (res.ok) {
      pushToast({ tone: 'ok', title: t('takeoverHud.undoSuccessToast') })
    } else if (res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('takeoverHud.undoFailedToast'),
        description: privacyBlur ? undefined : res.message
      })
    }
  }

  const surfaceStyle =
    vm.mode === 'paused'
      ? {
          backgroundColor: 'var(--status-warn-soft)',
          borderColor: 'var(--status-warn-border)',
          color: 'var(--ink-primary)'
        }
      : vm.mode === 'undo_ready'
        ? {
            backgroundColor: 'var(--status-ok-soft)',
            borderColor: 'var(--status-ok-border)',
            color: 'var(--ink-primary)'
          }
        : {
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--accent-border)',
            color: 'var(--ink-primary)'
          }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t('takeoverHud.ariaLabel')}
      data-testid="agent-takeover-hud-banner"
      data-hud-mode={vm.mode}
      className="flex min-h-[34px] shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b px-3.5 py-1.5 text-[12px]"
      style={surfaceStyle}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {vm.mode === 'active' ? (
          <>
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 animate-pulse rounded-full"
              style={{ backgroundColor: 'var(--accent)' }}
            />
            <Bot
              size={14}
              strokeWidth={1.9}
              className="shrink-0"
              style={{ color: 'var(--accent)' }}
            />
          </>
        ) : vm.mode === 'paused' ? (
          <ShieldAlert
            size={14}
            strokeWidth={1.9}
            className="shrink-0"
            style={{ color: 'var(--status-warn)' }}
          />
        ) : (
          <ShieldCheck
            size={14}
            strokeWidth={1.9}
            className="shrink-0"
            style={{ color: 'var(--status-ok)' }}
          />
        )}

        <Badge tone={vm.mode === 'paused' ? 'warn' : vm.mode === 'undo_ready' ? 'ok' : 'accent'}>
          {actorLabel}
        </Badge>

        <span
          data-testid="agent-hud-summary-text"
          className="min-w-0 truncate font-medium"
          style={{ color: 'var(--ink-primary)' }}
        >
          {vm.mode === 'active'
            ? vm.isPrivacyRedacted
              ? t('takeoverHud.taskMasked')
              : (vm.taskText ?? t('takeoverHud.runningDefault'))
            : vm.mode === 'paused'
              ? t('takeoverHud.pausedTitle')
              : vm.isPrivacyRedacted
                ? t('takeoverHud.undoSummaryMasked')
                : (vm.undoSummaryText ?? t('takeoverHud.postMutationDefault'))}
        </span>

        <Badge tone="neutral" className="shrink-0">
          {autonomyLabel}
        </Badge>

        {vm.isPrivacyRedacted ? (
          <Badge tone="neutral" className="shrink-0">
            {t('takeoverHud.privacyRedactedBadge')}
          </Badge>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {vm.mode === 'active' ? (
          <>
            <button
              type="button"
              data-testid="agent-hud-pause-btn"
              disabled={togglingPause}
              onClick={() => void handlePauseOrResume()}
              className="fv-btn !h-6 !px-2.5 !text-[11.5px]"
            >
              <Pause size={11.5} strokeWidth={2} />
              <span>{t('takeoverHud.pauseBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="agent-hud-stop-btn"
              disabled={stopping}
              onClick={() => void handleEmergencyStop()}
              className="fv-btn fv-btn-danger !h-6 !px-2.5 !text-[11.5px]"
            >
              <OctagonX size={11.5} strokeWidth={2} />
              <span>{t('takeoverHud.stopBtn')}</span>
            </button>
          </>
        ) : null}

        {vm.mode === 'paused' ? (
          <button
            type="button"
            data-testid="agent-hud-resume-btn"
            disabled={togglingPause}
            onClick={() => void handlePauseOrResume()}
            className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11.5px]"
          >
            <Play size={11.5} strokeWidth={2} />
            <span>{t('takeoverHud.resumeBtn')}</span>
          </button>
        ) : null}

        {vm.mode === 'undo_ready' && vm.lastUndoEntryId ? (
          <>
            <button
              type="button"
              data-testid="agent-hud-undo-btn"
              disabled={undoingAgentAction}
              onClick={() => void handleUndo()}
              className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11.5px]"
            >
              {undoingAgentAction ? (
                <RefreshCw size={11.5} strokeWidth={2} className="fv-spin" />
              ) : (
                <Undo2 size={11.5} strokeWidth={2} />
              )}
              <span>
                {undoingAgentAction ? t('takeoverHud.undoingBtn') : t('takeoverHud.undoBtn')}
              </span>
            </button>
            <button
              type="button"
              data-testid="agent-hud-dismiss-btn"
              aria-label={t('takeoverHud.dismissBtn')}
              title={t('takeoverHud.dismissBtn')}
              onClick={() => dismissTakeoverUndoBanner(vm.lastUndoEntryId)}
              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
            >
              <X size={12} strokeWidth={1.9} />
              <span>{t('takeoverHud.dismissBtn')}</span>
            </button>
          </>
        ) : null}

        {vm.mode === 'paused' && vm.lastUndoEntryId ? (
          <button
            type="button"
            data-testid="agent-hud-paused-undo-btn"
            disabled={undoingAgentAction}
            onClick={() => void handleUndo()}
            className="fv-btn !h-6 !px-2.5 !text-[11.5px]"
          >
            <History size={11.5} strokeWidth={2} />
            <span>{t('takeoverHud.undoBtn')}</span>
          </button>
        ) : null}
      </div>
    </div>
  )
}
