import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  HeartPulse,
  Play,
  ShieldAlert,
  ShieldCheck,
  Wrench
} from 'lucide-react'
import type { AgentAutonomyMode } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { AgentAuditWorkflowSection } from './AgentAuditWorkflowSection'
import { AgentBeginnerCoachSection } from './AgentBeginnerCoachSection'
import { AgentRuntimeMonitorSection } from './AgentRuntimeMonitorSection'

export type StewardWorkflowTabId = 'audit' | 'coach' | 'monitor'

export interface AgentBeginnerWorkbenchPanelProps {
  initialTab?: StewardWorkflowTabId
  autoRunActiveTab?: boolean
}

export function AgentBeginnerWorkbenchPanel({
  initialTab = 'audit',
  autoRunActiveTab = false
}: AgentBeginnerWorkbenchPanelProps) {
  const { t } = useTranslation('agent')
  const agentTakeoverState = useAppStore((s) => s.agentTakeoverState)
  const runtimeHealthEvents = useAppStore((s) => s.runtimeHealthEvents)
  const agentUndoJournal = useAppStore((s) => s.agentUndoJournal)
  const loadAgentTakeoverState = useAppStore((s) => s.loadAgentTakeoverState)
  const loadAgentUndoJournal = useAppStore((s) => s.loadAgentUndoJournal)
  const setAgentAutonomyMode = useAppStore((s) => s.setAgentAutonomyMode)
  const resumeAgentTakeover = useAppStore((s) => s.resumeAgentTakeover)
  const pushToast = useAppStore((s) => s.pushToast)

  const [activeTab, setActiveTab] = useState<StewardWorkflowTabId>(initialTab)
  const [savingAutonomy, setSavingAutonomy] = useState(false)
  const [resuming, setResuming] = useState(false)

  useEffect(() => {
    setActiveTab(initialTab)
  }, [initialTab])

  useEffect(() => {
    void loadAgentTakeoverState()
    void loadAgentUndoJournal({ limit: 15, includeUndone: true })
  }, [loadAgentTakeoverState, loadAgentUndoJournal])

  const autonomyMode: AgentAutonomyMode =
    agentTakeoverState?.autonomyMode ?? 'full_delegation_with_undo'
  const isPaused = Boolean(agentTakeoverState?.paused)

  const errorEventCount = runtimeHealthEvents.filter(
    (e) => e.severity === 'error' || e.severity === 'critical'
  ).length
  const reversibleUndoCount = agentUndoJournal.filter((e) => !e.undone).length

  const handleSelectAutonomy = async (mode: AgentAutonomyMode) => {
    if (savingAutonomy || mode === autonomyMode) return
    setSavingAutonomy(true)
    try {
      const res = await setAgentAutonomyMode(mode)
      if (res?.ok) {
        pushToast({ tone: 'ok', title: t('workbench.autonomySavedToast') })
      }
    } finally {
      setSavingAutonomy(false)
    }
  }

  const handleResume = async () => {
    if (resuming) return
    setResuming(true)
    try {
      const res = await resumeAgentTakeover()
      if (res?.ok) {
        pushToast({ tone: 'ok', title: t('takeoverHud.resumedToast') })
      }
    } finally {
      setResuming(false)
    }
  }

  return (
    <div
      data-testid="agent-beginner-workbench-panel"
      className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-2.5"
    >
      {/* Autonomy Mode Segmented Control */}
      <section
        data-testid="agent-autonomy-switch"
        className="shrink-0 space-y-2 rounded-[8px] border p-2.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            <ShieldCheck size={13} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <span>{t('workbench.autonomyTitle')}</span>
          </div>
          <Badge tone={autonomyMode === 'full_delegation_with_undo' ? 'ok' : 'accent'}>
            {autonomyMode === 'full_delegation_with_undo'
              ? t('workbench.autonomyFullShort')
              : t('workbench.autonomyConfirmShort')}
          </Badge>
        </div>

        <div
          role="radiogroup"
          aria-label={t('workbench.autonomyTitle')}
          className="grid grid-cols-2 gap-1.5"
        >
          <button
            type="button"
            role="radio"
            aria-checked={autonomyMode === 'full_delegation_with_undo'}
            data-testid="agent-autonomy-full-btn"
            disabled={savingAutonomy}
            onClick={() => void handleSelectAutonomy('full_delegation_with_undo')}
            className="rounded-[6px] border px-2 py-1.5 text-left text-[11px] font-medium transition-colors"
            style={{
              backgroundColor:
                autonomyMode === 'full_delegation_with_undo'
                  ? 'var(--accent-soft)'
                  : 'var(--bg-subtle)',
              borderColor:
                autonomyMode === 'full_delegation_with_undo'
                  ? 'var(--accent-border)'
                  : 'var(--border-hairline)',
              color:
                autonomyMode === 'full_delegation_with_undo'
                  ? 'var(--ink-primary)'
                  : 'var(--ink-secondary)'
            }}
          >
            {t('workbench.autonomyFullLabel')}
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={autonomyMode === 'confirm_each_batch'}
            data-testid="agent-autonomy-confirm-btn"
            disabled={savingAutonomy}
            onClick={() => void handleSelectAutonomy('confirm_each_batch')}
            className="rounded-[6px] border px-2 py-1.5 text-left text-[11px] font-medium transition-colors"
            style={{
              backgroundColor:
                autonomyMode === 'confirm_each_batch'
                  ? 'var(--accent-soft)'
                  : 'var(--bg-subtle)',
              borderColor:
                autonomyMode === 'confirm_each_batch'
                  ? 'var(--accent-border)'
                  : 'var(--border-hairline)',
              color:
                autonomyMode === 'confirm_each_batch'
                  ? 'var(--ink-primary)'
                  : 'var(--ink-secondary)'
            }}
          >
            {t('workbench.autonomyConfirmLabel')}
          </button>
        </div>

        <p className="m-0 text-[10.5px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
          {autonomyMode === 'full_delegation_with_undo'
            ? t('workbench.autonomyFullDesc')
            : t('workbench.autonomyConfirmDesc')}
        </p>

        {isPaused ? (
          <div
            data-testid="agent-workbench-paused-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <span className="flex items-center gap-1.5">
              <ShieldAlert size={12.5} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
              <span>{t('workbench.pausedBanner')}</span>
            </span>
            <button
              type="button"
              disabled={resuming}
              onClick={() => void handleResume()}
              className="fv-btn fv-btn-primary !h-6 !px-2 !text-[10.5px]"
            >
              <Play size={10.5} strokeWidth={2} />
              <span>{t('workbench.resumeNow')}</span>
            </button>
          </div>
        ) : null}
      </section>

      {/* 3-Workflow Sub-Navigation */}
      <div
        role="tablist"
        aria-label={t('workbench.tabSteward')}
        data-testid="agent-workbench-tabs"
        className="grid shrink-0 grid-cols-3 gap-1 rounded-[8px] border p-1"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'audit'}
          data-testid="agent-workbench-tab-audit"
          onClick={() => setActiveTab('audit')}
          className="flex items-center justify-center gap-1 rounded-[6px] px-2 py-1.5 text-[11px] font-medium transition-colors"
          style={{
            backgroundColor: activeTab === 'audit' ? 'var(--bg-surface)' : 'transparent',
            color: activeTab === 'audit' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            boxShadow: activeTab === 'audit' ? 'var(--shadow-xs)' : 'none'
          }}
        >
          <Wrench size={11.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
          <span className="truncate">{t('workbench.workflowAuditTab')}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'coach'}
          data-testid="agent-workbench-tab-coach"
          onClick={() => setActiveTab('coach')}
          className="flex items-center justify-center gap-1 rounded-[6px] px-2 py-1.5 text-[11px] font-medium transition-colors"
          style={{
            backgroundColor: activeTab === 'coach' ? 'var(--bg-surface)' : 'transparent',
            color: activeTab === 'coach' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            boxShadow: activeTab === 'coach' ? 'var(--shadow-xs)' : 'none'
          }}
        >
          <HeartPulse size={11.5} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
          <span className="truncate">{t('workbench.workflowCoachTab')}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'monitor'}
          data-testid="agent-workbench-tab-monitor"
          onClick={() => setActiveTab('monitor')}
          className="flex items-center justify-center gap-1 rounded-[6px] px-2 py-1.5 text-[11px] font-medium transition-colors"
          style={{
            backgroundColor: activeTab === 'monitor' ? 'var(--bg-surface)' : 'transparent',
            color: activeTab === 'monitor' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            boxShadow: activeTab === 'monitor' ? 'var(--shadow-xs)' : 'none'
          }}
        >
          <Activity size={11.5} strokeWidth={1.9} style={{ color: errorEventCount > 0 ? 'var(--status-danger)' : 'var(--accent)' }} />
          <span className="truncate">{t('workbench.workflowMonitorTab')}</span>
          {errorEventCount > 0 || reversibleUndoCount > 0 ? (
            <span
              className="rounded-full px-1.5 font-mono text-[10px] font-semibold tabular-nums"
              style={{
                backgroundColor:
                  errorEventCount > 0 ? 'var(--status-danger-soft)' : 'var(--accent-soft)',
                color: errorEventCount > 0 ? 'var(--status-danger)' : 'var(--accent)'
              }}
            >
              {errorEventCount > 0 ? errorEventCount : reversibleUndoCount}
            </span>
          ) : null}
        </button>
      </div>

      {/* Active Workflow Content */}
      {activeTab === 'audit' ? (
        <AgentAuditWorkflowSection
          autonomyMode={autonomyMode}
          isPaused={isPaused}
          autoRunOnMount={autoRunActiveTab && initialTab === 'audit'}
        />
      ) : activeTab === 'coach' ? (
        <AgentBeginnerCoachSection
          autoRunOnMount={autoRunActiveTab && initialTab === 'coach'}
          onJumpToAudit={() => setActiveTab('audit')}
        />
      ) : (
        <AgentRuntimeMonitorSection />
      )}
    </div>
  )
}
