import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  History,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Undo2
} from 'lucide-react'
import type { AgentAutonomyMode } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { buildUndoEntryDisplay } from './agentUiHelpers'

export function McpAutonomyParityCard() {
  const { t } = useTranslation('agent')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const agentTakeoverState = useAppStore((s) => s.agentTakeoverState)
  const agentUndoJournal = useAppStore((s) => s.agentUndoJournal)
  const undoing = useAppStore((s) => s.undoingAgentAction)
  const loadAgentTakeoverState = useAppStore((s) => s.loadAgentTakeoverState)
  const loadAgentUndoJournal = useAppStore((s) => s.loadAgentUndoJournal)
  const setAgentAutonomyMode = useAppStore((s) => s.setAgentAutonomyMode)
  const pauseAgentTakeover = useAppStore((s) => s.pauseAgentTakeover)
  const resumeAgentTakeover = useAppStore((s) => s.resumeAgentTakeover)
  const undoAgentAction = useAppStore((s) => s.undoAgentAction)
  const pushToast = useAppStore((s) => s.pushToast)

  const [savingMode, setSavingMode] = useState(false)
  const [togglingPause, setTogglingPause] = useState(false)
  const [undoingEntryId, setUndoingEntryId] = useState<string | null>(null)

  useEffect(() => {
    void loadAgentTakeoverState()
    void loadAgentUndoJournal({ limit: 15, includeUndone: true })
  }, [loadAgentTakeoverState, loadAgentUndoJournal])

  const autonomyMode: AgentAutonomyMode =
    agentTakeoverState?.autonomyMode ?? 'full_delegation_with_undo'
  const isPaused = Boolean(agentTakeoverState?.paused)
  const isRunning = Boolean(agentTakeoverState?.active)

  const recentUndoEntries = useMemo(
    () =>
      agentUndoJournal
        .slice(0, 5)
        .map((entry) => buildUndoEntryDisplay(entry, locale, privacyBlur)),
    [agentUndoJournal, locale, privacyBlur]
  )

  const handleSetMode = async (mode: AgentAutonomyMode) => {
    if (savingMode || mode === autonomyMode) return
    setSavingMode(true)
    try {
      const res = await setAgentAutonomyMode(mode)
      if (res?.ok) {
        pushToast({ tone: 'ok', title: t('workbench.autonomySavedToast') })
      }
    } finally {
      setSavingMode(false)
    }
  }

  const handleTogglePause = async () => {
    if (togglingPause) return
    setTogglingPause(true)
    try {
      if (isPaused) {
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

  const handleUndo = async (entryId: string) => {
    if (undoing) return
    setUndoingEntryId(entryId)
    try {
      const res = await undoAgentAction(entryId)
      if (!res) return
      if (res.ok) {
        pushToast({ tone: 'ok', title: t('monitor.undoSuccessToast') })
      } else if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('monitor.undoFailedToast'),
          description: privacyBlur ? undefined : res.message
        })
      }
    } finally {
      setUndoingEntryId(null)
    }
  }

  return (
    <div
      data-testid="mcp-autonomy-parity-panel"
      className="space-y-3 rounded-[6px] border p-3.5"
      style={{
        backgroundColor: 'var(--bg-subtle)',
        borderColor: 'var(--border-hairline)'
      }}
    >
      {/* 63 Tools + 4 Resources + SSE Live Monitor Capability Strip */}
      <div
        data-testid="mcp-v2-capabilities-strip"
        className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            <Activity size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <span>{t('settingsMcp.v2CapabilitiesTitle')}</span>
          </div>
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('settingsMcp.v2CapabilitiesHint')}
          </div>
        </div>
        <Badge tone="accent">{t('settingsMcp.v2CapabilitiesBadge')}</Badge>
      </div>

      {/* Autonomy Policy Selector + Pause/Resume Control */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <ShieldCheck size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('settingsMcp.autonomyTitle')}</span>
            </div>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('settingsMcp.autonomyDesc')}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={isPaused ? 'warn' : isRunning ? 'accent' : 'ok'}>
              {isPaused
                ? t('settingsMcp.statusPaused')
                : isRunning
                  ? t('settingsMcp.statusRunning')
                  : t('settingsMcp.statusActive')}
            </Badge>
            <button
              type="button"
              data-testid="mcp-takeover-pause-resume-btn"
              disabled={togglingPause}
              onClick={() => void handleTogglePause()}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              {isPaused ? (
                <Play size={11.5} strokeWidth={2} />
              ) : (
                <Pause size={11.5} strokeWidth={2} />
              )}
              <span>
                {isPaused ? t('settingsMcp.resumeBtn') : t('settingsMcp.pauseBtn')}
              </span>
            </button>
          </div>
        </div>

        <div
          role="radiogroup"
          aria-label={t('settingsMcp.autonomyTitle')}
          className="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          <button
            type="button"
            role="radio"
            aria-checked={autonomyMode === 'full_delegation_with_undo'}
            data-testid="mcp-autonomy-full-btn"
            disabled={savingMode}
            onClick={() => void handleSetMode('full_delegation_with_undo')}
            className="flex flex-col items-start gap-0.5 rounded-[6px] border p-2.5 text-left text-[12px] transition-colors"
            style={{
              backgroundColor:
                autonomyMode === 'full_delegation_with_undo'
                  ? 'var(--bg-surface)'
                  : 'transparent',
              borderColor:
                autonomyMode === 'full_delegation_with_undo'
                  ? 'var(--accent-border)'
                  : 'var(--border-hairline)'
            }}
          >
            <strong style={{ color: 'var(--ink-primary)' }}>
              {t('settingsMcp.modeFullDelegation')}
            </strong>
            <span className="text-[11px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
              {t('settingsMcp.modeFullDelegationHint')}
            </span>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={autonomyMode === 'confirm_each_batch'}
            data-testid="mcp-autonomy-confirm-btn"
            disabled={savingMode}
            onClick={() => void handleSetMode('confirm_each_batch')}
            className="flex flex-col items-start gap-0.5 rounded-[6px] border p-2.5 text-left text-[12px] transition-colors"
            style={{
              backgroundColor:
                autonomyMode === 'confirm_each_batch' ? 'var(--bg-surface)' : 'transparent',
              borderColor:
                autonomyMode === 'confirm_each_batch'
                  ? 'var(--accent-border)'
                  : 'var(--border-hairline)'
            }}
          >
            <strong style={{ color: 'var(--ink-primary)' }}>
              {t('settingsMcp.modeConfirmEach')}
            </strong>
            <span className="text-[11px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
              {t('settingsMcp.modeConfirmEachHint')}
            </span>
          </button>
        </div>
      </div>

      {/* Quick Access to Recent Undo Journal Entries */}
      <div
        data-testid="mcp-settings-undo-journal"
        className="space-y-1.5 border-t pt-2.5"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            <History size={12.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <span>{t('settingsMcp.undoTitle')}</span>
          </div>
          <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('settingsMcp.undoSubtitle')}
          </span>
        </div>

        {recentUndoEntries.length === 0 ? (
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('settingsMcp.undoEmpty')}
          </div>
        ) : (
          <div className="space-y-1.5">
            {recentUndoEntries.map((entry) => {
              const actorBadge =
                entry.actorKind === 'mcp'
                  ? t('takeoverHud.actorMcp')
                  : entry.actorKind === 'copilot'
                    ? t('takeoverHud.actorCopilot')
                    : t('takeoverHud.actorDefault')
              const restoring = undoing && undoingEntryId === entry.entryId

              return (
                <div
                  key={entry.entryId}
                  data-testid={`mcp-settings-undo-row-${entry.entryId}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)',
                    opacity: entry.undone ? 0.65 : 1
                  }}
                >
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                    <Badge tone={entry.actorKind === 'mcp' ? 'accent' : 'ok'}>
                      {actorBadge}
                    </Badge>
                    <span className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {entry.summaryText}
                    </span>
                    <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {entry.timestampText}
                    </span>
                  </div>
                  {entry.undone ? (
                    <Badge tone="neutral">{t('settingsMcp.undoneBadge')}</Badge>
                  ) : (
                    <button
                      type="button"
                      data-testid={`mcp-settings-undo-btn-${entry.entryId}`}
                      disabled={undoing}
                      onClick={() => void handleUndo(entry.entryId)}
                      className="fv-btn !h-6 shrink-0 !px-2 !text-[10.5px]"
                    >
                      {restoring ? (
                        <RefreshCw size={10.5} strokeWidth={2} className="fv-spin" />
                      ) : (
                        <Undo2 size={10.5} strokeWidth={2} />
                      )}
                      <span>{t('settingsMcp.undoBtn')}</span>
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
