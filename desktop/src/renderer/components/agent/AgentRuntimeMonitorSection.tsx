import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  History,
  RefreshCw,
  ShieldAlert,
  Stethoscope,
  Undo2,
  Wifi
} from 'lucide-react'
import type { MarketDataSourcePreference, RuntimeHealthSeverity } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import {
  buildRuntimeHealthEventDisplay,
  buildUndoEntryDisplay
} from './agentUiHelpers'

function severityBadgeTone(severity: RuntimeHealthSeverity): BadgeTone {
  if (severity === 'critical' || severity === 'error') return 'danger'
  if (severity === 'warn') return 'warn'
  return 'neutral'
}

const QUOTE_SOURCE_CYCLE: readonly MarketDataSourcePreference[] = [
  'auto',
  'tencent',
  'eastmoney',
  'yahoo'
] as const

export function AgentRuntimeMonitorSection() {
  const { t } = useTranslation('agent')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const runtimeHealthEvents = useAppStore((s) => s.runtimeHealthEvents)
  const agentUndoJournal = useAppStore((s) => s.agentUndoJournal)
  const loadingEvents = useAppStore((s) => s.loadingRuntimeHealthEvents)
  const undoing = useAppStore((s) => s.undoingAgentAction)
  const runningDoctor = useAppStore((s) => s.runningSystemDoctor)
  const refreshingQuotes = useAppStore((s) => s.refreshingQuotes)
  const marketDataSourcePreference = useAppStore((s) => s.marketDataSourcePreference)
  const loadRuntimeHealthEvents = useAppStore((s) => s.loadRuntimeHealthEvents)
  const loadAgentUndoJournal = useAppStore((s) => s.loadAgentUndoJournal)
  const undoAgentAction = useAppStore((s) => s.undoAgentAction)
  const runSystemDoctor = useAppStore((s) => s.runSystemDoctor)
  const refreshQuotesNow = useAppStore((s) => s.refreshQuotesNow)
  const loadSyncMirrorStatus = useAppStore((s) => s.loadSyncMirrorStatus)
  const setMarketDataSourcePreferenceLocal = useAppStore((s) => s.setMarketDataSourcePreferenceLocal)
  const pushToast = useAppStore((s) => s.pushToast)

  const [severityFilter, setSeverityFilter] = useState<'all' | 'error' | 'warn'>('all')
  const [healingAction, setHealingAction] = useState<string | null>(null)
  const [undoingEntryId, setUndoingEntryId] = useState<string | null>(null)

  useEffect(() => {
    void loadRuntimeHealthEvents({ limit: 80 })
    void loadAgentUndoJournal({ limit: 15, includeUndone: true })
  }, [loadAgentUndoJournal, loadRuntimeHealthEvents])

  const counts = useMemo(() => {
    let critical = 0
    let error = 0
    let warn = 0
    for (const ev of runtimeHealthEvents) {
      if (ev.severity === 'critical') critical += 1
      else if (ev.severity === 'error') error += 1
      else if (ev.severity === 'warn') warn += 1
    }
    return { critical, error, warn, total: runtimeHealthEvents.length }
  }, [runtimeHealthEvents])

  const filteredEvents = useMemo(() => {
    return runtimeHealthEvents
      .filter((ev) => {
        if (severityFilter === 'error') {
          return ev.severity === 'error' || ev.severity === 'critical'
        }
        if (severityFilter === 'warn') return ev.severity === 'warn'
        return true
      })
      .slice(0, 30)
      .map((ev) => buildRuntimeHealthEventDisplay(ev, privacyBlur))
  }, [privacyBlur, runtimeHealthEvents, severityFilter])

  const undoEntries = useMemo(
    () =>
      agentUndoJournal
        .slice(0, 15)
        .map((entry) => buildUndoEntryDisplay(entry, locale, privacyBlur)),
    [agentUndoJournal, locale, privacyBlur]
  )

  const handleSwitchQuoteSource = async () => {
    if (healingAction) return
    setHealingAction('quote_source')
    try {
      const idx = QUOTE_SOURCE_CYCLE.indexOf(marketDataSourcePreference)
      const next = QUOTE_SOURCE_CYCLE[(idx + 1) % QUOTE_SOURCE_CYCLE.length]
      const r5 = (
        window as unknown as {
          gildstepRound5?: {
            setMarketDataSourcePreference?: (input: {
              preference: MarketDataSourcePreference
            }) => Promise<{ ok: boolean }>
          }
        }
      ).gildstepRound5
      if (r5?.setMarketDataSourcePreference) {
        await r5.setMarketDataSourcePreference({ preference: next })
      }
      setMarketDataSourcePreferenceLocal(next)
      pushToast({ tone: 'ok', title: t('monitor.healQuoteSwitchedToast') })
      void loadRuntimeHealthEvents({ limit: 80 })
    } finally {
      setHealingAction(null)
    }
  }

  const handleRunDoctor = async () => {
    if (runningDoctor) return
    await runSystemDoctor({ includeNetworkProbes: false })
    pushToast({ tone: 'ok', title: t('monitor.healDoctorDoneToast') })
    void loadRuntimeHealthEvents({ limit: 80 })
  }

  const handleRefreshQuotes = async () => {
    if (refreshingQuotes) return
    await refreshQuotesNow()
    pushToast({ tone: 'ok', title: t('monitor.healQuotesRefreshedToast') })
    void loadRuntimeHealthEvents({ limit: 80 })
  }

  const handleRetrySync = async () => {
    if (healingAction) return
    setHealingAction('sync')
    try {
      await loadSyncMirrorStatus()
      pushToast({ tone: 'info', title: t('monitor.healSyncCheckedToast') })
      void loadRuntimeHealthEvents({ limit: 80 })
    } finally {
      setHealingAction(null)
    }
  }

  const handleUndoEntry = async (entryId: string) => {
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
    <div data-testid="agent-runtime-monitor" className="space-y-3">
      {/* Live Runtime Health Monitor & Self-Heal */}
      <section
        className="space-y-2.5 rounded-[8px] border p-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <Activity size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('monitor.title')}</span>
            </div>
            <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              {t('monitor.subtitle')}
            </p>
          </div>
          <button
            type="button"
            data-testid="agent-monitor-refresh-btn"
            disabled={loadingEvents}
            onClick={() => void loadRuntimeHealthEvents({ limit: 80 })}
            className="fv-btn !h-6 !px-2 !text-[11px]"
          >
            <RefreshCw size={11} strokeWidth={1.9} className={loadingEvents ? 'fv-spin' : ''} />
            <span>{t('monitor.refreshBtn')}</span>
          </button>
        </div>

        {/* Summary & Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {counts.critical > 0 ? (
              <Badge tone="danger">{t('monitor.summaryCritical', { count: counts.critical })}</Badge>
            ) : null}
            <Badge tone={counts.error > 0 ? 'danger' : 'neutral'}>
              {t('monitor.summaryError', { count: counts.error })}
            </Badge>
            <Badge tone={counts.warn > 0 ? 'warn' : 'neutral'}>
              {t('monitor.summaryWarn', { count: counts.warn })}
            </Badge>
          </div>

          <div className="flex items-center gap-1">
            {(['all', 'error', 'warn'] as const).map((f) => {
              const active = severityFilter === f
              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => setSeverityFilter(f)}
                  className="rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                    borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)',
                    color: active ? 'var(--accent)' : 'var(--ink-secondary)'
                  }}
                >
                  {f === 'all'
                    ? t('monitor.filterAll')
                    : f === 'error'
                      ? t('monitor.filterError')
                      : t('monitor.filterWarn')}
                </button>
              )
            })}
          </div>
        </div>

        {/* 1-Click Self-Heal Actions */}
        <div
          data-testid="agent-monitor-self-heal"
          className="space-y-1.5 rounded-[6px] border p-2"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="text-[11px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
            {t('monitor.selfHealTitle')}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="agent-heal-switch-quote-btn"
              disabled={Boolean(healingAction)}
              onClick={() => void handleSwitchQuoteSource()}
              className="fv-btn !h-6 !px-2 !text-[10.5px]"
            >
              <Wifi size={10.5} strokeWidth={1.9} />
              <span>{t('monitor.healSwitchQuote')}</span>
            </button>
            <button
              type="button"
              data-testid="agent-heal-doctor-btn"
              disabled={runningDoctor}
              onClick={() => void handleRunDoctor()}
              className="fv-btn !h-6 !px-2 !text-[10.5px]"
            >
              <Stethoscope size={10.5} strokeWidth={1.9} />
              <span>{t('monitor.healRunDoctor')}</span>
            </button>
            <button
              type="button"
              data-testid="agent-heal-refresh-quotes-btn"
              disabled={refreshingQuotes}
              onClick={() => void handleRefreshQuotes()}
              className="fv-btn !h-6 !px-2 !text-[10.5px]"
            >
              <RefreshCw size={10.5} strokeWidth={1.9} className={refreshingQuotes ? 'fv-spin' : ''} />
              <span>{t('monitor.healRefreshQuotes')}</span>
            </button>
            <button
              type="button"
              data-testid="agent-heal-retry-sync-btn"
              disabled={Boolean(healingAction)}
              onClick={() => void handleRetrySync()}
              className="fv-btn !h-6 !px-2 !text-[10.5px]"
            >
              <RefreshCw size={10.5} strokeWidth={1.9} />
              <span>{t('monitor.healRetrySync')}</span>
            </button>
          </div>
        </div>

        {/* Live Telemetry Event Stream */}
        {filteredEvents.length === 0 ? (
          <div
            data-testid="agent-monitor-empty"
            className="flex items-center gap-2 rounded-[6px] border px-2.5 py-2 text-[11.5px]"
            style={{
              backgroundColor: 'var(--status-ok-soft)',
              borderColor: 'var(--status-ok-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <CheckCircle2 size={14} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
            <div>
              <div className="font-semibold">{t('monitor.emptyTitle')}</div>
              <div className="text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('monitor.emptyDesc')}
              </div>
            </div>
          </div>
        ) : (
          <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-0.5">
            {filteredEvents.map((ev) => (
              <div
                key={ev.id}
                data-testid={`agent-runtime-event-${ev.id}`}
                className="space-y-1 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    {ev.severity === 'error' || ev.severity === 'critical' ? (
                      <ShieldAlert size={11.5} strokeWidth={1.9} style={{ color: 'var(--status-danger)' }} />
                    ) : (
                      <AlertTriangle size={11.5} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
                    )}
                    <Badge tone={severityBadgeTone(ev.severity)}>{ev.kind}</Badge>
                    <code className="font-mono text-[10.5px]" style={{ color: 'var(--ink-primary)' }}>
                      {ev.code}
                    </code>
                    {ev.symbolText ? (
                      <Badge tone="neutral" className="font-mono-num">
                        {ev.symbolText}
                      </Badge>
                    ) : null}
                  </div>
                  <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    {ev.timestampText}
                  </span>
                </div>
                <div className="leading-snug" style={{ color: 'var(--ink-secondary)' }}>
                  {ev.messageText}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Undo Rollback Stack (MCP & Copilot Unified) */}
      <section
        data-testid="agent-undo-journal-panel"
        className="space-y-2.5 rounded-[8px] border p-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <History size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('monitor.undoTitle')}</span>
            </div>
            <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              {t('monitor.undoSubtitle')}
            </p>
          </div>
          <button
            type="button"
            data-testid="agent-undo-refresh-btn"
            onClick={() => void loadAgentUndoJournal({ limit: 15, includeUndone: true })}
            className="fv-btn !h-6 !px-2 !text-[11px]"
          >
            <RefreshCw size={11} strokeWidth={1.9} />
            <span>{t('monitor.undoRefreshBtn')}</span>
          </button>
        </div>

        {undoEntries.length === 0 ? (
          <div
            data-testid="agent-undo-empty"
            className="rounded-[6px] border px-3 py-4 text-center"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('monitor.undoEmptyTitle')}
            </div>
            <p className="m-0 mt-1 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('monitor.undoEmptyDesc')}
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {undoEntries.map((entry) => {
              const actorBadge =
                entry.actorKind === 'mcp'
                  ? t('takeoverHud.actorMcp')
                  : entry.actorKind === 'copilot'
                    ? t('takeoverHud.actorCopilot')
                    : t('takeoverHud.actorDefault')
              const isRestoringThis = undoing && undoingEntryId === entry.entryId

              return (
                <div
                  key={entry.entryId}
                  data-testid={`agent-undo-entry-${entry.entryId}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-2 text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    opacity: entry.undone ? 0.68 : 1
                  }}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={entry.actorKind === 'mcp' ? 'accent' : 'ok'}>
                        {actorBadge}
                      </Badge>
                      <code className="font-mono text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        {entry.toolName}
                      </code>
                      <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                        {entry.timestampText} · {entry.sizeText}
                      </span>
                    </div>
                    <div className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {entry.summaryText}
                    </div>
                  </div>

                  {entry.undone ? (
                    <Badge tone="neutral">{t('monitor.undoUndoneBadge')}</Badge>
                  ) : (
                    <button
                      type="button"
                      data-testid={`agent-undo-restore-btn-${entry.entryId}`}
                      disabled={undoing}
                      onClick={() => void handleUndoEntry(entry.entryId)}
                      className="fv-btn !h-6 shrink-0 !px-2 !text-[10.5px]"
                    >
                      {isRestoringThis ? (
                        <RefreshCw size={10.5} strokeWidth={2} className="fv-spin" />
                      ) : (
                        <Undo2 size={10.5} strokeWidth={2} />
                      )}
                      <span>{t('monitor.undoActionBtn')}</span>
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
