import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  Bot,
  ClipboardCopy,
  History,
  MessageSquare,
  Plus,
  Radio,
  Send,
  Terminal,
  Trash2
} from 'lucide-react'
import type {
  AgentStreamEventPhase,
  Market,
  ResearchSessionDetail,
  ResearchSessionRecord,
  SymbolFollowUpResult
} from '@shared/types/domain'
import { useTranslation } from 'react-i18next'
import { formatDate, type AppLocale } from '@shared/i18n/runtime'
import { useSystemText } from '../../i18n'
import type { AgentStreamState } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { followUpEntryKey } from './dossierHelpers'

export interface DossierResearchChatPanelProps {
  locale: AppLocale
  resolvedSymbol: string
  resolvedMarket: Market | null
  privacyBlur: boolean
  sectionRef?: RefObject<HTMLElement | null>
  sessions: ResearchSessionRecord[]
  activeSession: ResearchSessionDetail | null
  loadingResearchSessions: boolean
  onNewSession: () => void
  onDeleteActiveSession: () => void
  onOpenSession: (sessionId: string) => void
  followUpQuestion: string
  onFollowUpQuestionChange: (value: string) => void
  askingSymbolFollowUp: boolean
  onSubmitFollowUp: (copyOnly: boolean) => void
  followUpHistory: SymbolFollowUpResult[]
  copiedFollowUpKeys: Record<string, boolean>
  agentStreamState: AgentStreamState
}

export function DossierResearchChatPanel({
  locale,
  resolvedSymbol,
  resolvedMarket,
  privacyBlur,
  sectionRef,
  sessions,
  activeSession,
  loadingResearchSessions,
  onNewSession,
  onDeleteActiveSession,
  onOpenSession,
  followUpQuestion,
  onFollowUpQuestionChange,
  askingSymbolFollowUp,
  onSubmitFollowUp,
  followUpHistory,
  copiedFollowUpKeys,
  agentStreamState
}: DossierResearchChatPanelProps) {
  const { t } = useTranslation('entryDialogs')
  const systemText = useSystemText()

  const [showFollowUpJumpBottom, setShowFollowUpJumpBottom] = useState(false)
  const followUpThreadRef = useRef<HTMLDivElement | null>(null)
  const followUpPinnedBottomRef = useRef(true)

  const isFollowUpStreamActive =
    askingSymbolFollowUp ||
    (agentStreamState.kind === 'follow_up' &&
      agentStreamState.phase !== null &&
      agentStreamState.phase !== 'completed' &&
      (!agentStreamState.symbol ||
        !resolvedSymbol ||
        agentStreamState.symbol.trim().toUpperCase() === resolvedSymbol.trim().toUpperCase()))

  // Keep follow-up thread pinned to bottom during streaming or new messages unless user scrolled up
  useEffect(() => {
    const el = followUpThreadRef.current
    if (!el || !followUpPinnedBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [
    activeSession?.messages.length,
    followUpHistory.length,
    agentStreamState.liveText,
    askingSymbolFollowUp
  ])

  const streamPhaseLabel = (phase: AgentStreamEventPhase | null): string => {
    switch (phase) {
      case 'delta':
        return t('intel:agentStreamPhaseDelta')
      case 'tool_call':
        return t('intel:agentStreamPhaseToolCall')
      case 'degraded':
        return t('intel:agentStreamPhaseDegraded')
      case 'completed':
        return t('intel:agentStreamPhaseCompleted')
      case 'error':
        return t('intel:agentStreamPhaseError')
      case 'starting':
      default:
        return t('intel:agentStreamPhaseStarting')
    }
  }

  const handleFollowUpThreadScroll = () => {
    const el = followUpThreadRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24
    followUpPinnedBottomRef.current = atBottom
    setShowFollowUpJumpBottom(!atBottom)
  }

  const handleFollowUpJumpBottom = () => {
    const el = followUpThreadRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    followUpPinnedBottomRef.current = true
    setShowFollowUpJumpBottom(false)
  }

  const canSubmitFollowUp =
    Boolean(resolvedSymbol && resolvedMarket) &&
    followUpQuestion.trim().length >= 2 &&
    !askingSymbolFollowUp

  return (
    <section
      ref={sectionRef}
      data-testid="dossier-followup-panel"
      className="fv-panel"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <MessageSquare size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('dossier.followUpTitle')}
          </span>
        </div>
        {resolvedSymbol ? (
          <Badge tone="accent">
            <span className="font-mono tabular-nums">{resolvedSymbol}</span>
          </Badge>
        ) : null}
      </div>

      {/* Persistent Multi-Turn Research Sessions Bar */}
      <div
        data-testid="dossier-sessions-bar"
        className="mb-3 space-y-2 rounded-[6px] border px-3 py-2.5"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-subtle)'
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="flex items-center gap-1.5 text-[11.5px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            <History size={12.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span>{t('dossier.sessionsTitle')}</span>
            <Badge tone="neutral">{sessions.length}</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="dossier-new-session-btn"
              disabled={loadingResearchSessions}
              onClick={onNewSession}
              className="fv-btn !h-6 !px-2 !text-[11px]"
            >
              <Plus size={11.5} strokeWidth={2} />
              <span>{t('dossier.newSession')}</span>
            </button>
            {activeSession ? (
              <button
                type="button"
                data-testid="dossier-delete-session-btn"
                disabled={loadingResearchSessions}
                onClick={onDeleteActiveSession}
                className="fv-btn fv-btn-danger !h-6 !px-2 !text-[11px]"
              >
                <Trash2 size={11.5} strokeWidth={1.85} />
                <span>{t('dossier.deleteSession')}</span>
              </button>
            ) : null}
          </div>
        </div>

        {sessions.length > 0 ? (
          <div
            data-testid="dossier-sessions-list"
            className="flex flex-wrap items-center gap-1.5"
          >
            {sessions.map((sess) => {
              const isSelected = activeSession?.session.id === sess.id
              return (
                <button
                  key={sess.id}
                  type="button"
                  data-testid={`dossier-session-item-${sess.id}`}
                  aria-pressed={isSelected}
                  onClick={() => onOpenSession(sess.id)}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-[5px] border px-2 py-1 text-left text-[11px] transition-colors"
                  style={{
                    backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor: isSelected ? 'var(--accent-border)' : 'var(--border-hairline)',
                    color: isSelected ? 'var(--accent)' : 'var(--ink-primary)'
                  }}
                >
                  <span className="max-w-[200px] truncate font-medium">
                    <MaskedValue forceMask={privacyBlur} value={sess.title} />
                  </span>
                  <Badge tone={isSelected ? 'accent' : 'neutral'}>
                    {t('dossier.sessionTurns', { count: sess.messageCount })}
                  </Badge>
                </button>
              )
            })}
          </div>
        ) : null}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSubmitFollowUp(false)
        }}
        className="flex flex-col gap-2"
      >
        <input
          type={privacyBlur ? 'password' : 'text'}
          data-testid="dossier-followup-input"
          aria-label={t('dossier.followUpTitle')}
          value={followUpQuestion}
          onChange={(e) => onFollowUpQuestionChange(e.target.value)}
          placeholder={t('dossier.followUpPlaceholder', {
            symbol: resolvedSymbol || '--'
          })}
          maxLength={600}
          className="fv-input !h-8 w-full !text-[12px]"
        />

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            data-testid="dossier-followup-copy-btn"
            disabled={!canSubmitFollowUp}
            onClick={() => onSubmitFollowUp(true)}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <ClipboardCopy size={12} strokeWidth={1.85} />
            <span>{t('dossier.followUpCopy')}</span>
          </button>
          <button
            type="submit"
            data-testid="dossier-followup-ask-btn"
            disabled={!canSubmitFollowUp}
            className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
          >
            <Send size={12} strokeWidth={1.85} />
            <span>
              {askingSymbolFollowUp ? t('dossier.followUpAsking') : t('dossier.followUpAsk')}
            </span>
          </button>
        </div>
      </form>

      {/* Live Follow-Up Streaming Panel */}
      {isFollowUpStreamActive ? (
        <div
          data-testid="dossier-followup-live-stream"
          data-stream-phase={agentStreamState.phase ?? 'starting'}
          className="mt-3 space-y-2 rounded-[6px] border p-3"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor:
              agentStreamState.phase === 'error'
                ? 'var(--status-danger-border)'
                : 'var(--accent-border)'
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <Radio size={12.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <Badge tone={agentStreamState.phase === 'error' ? 'danger' : 'accent'}>
                {t('dossier.followUpStreamPhase', {
                  phase: streamPhaseLabel(agentStreamState.phase)
                })}
              </Badge>
              {agentStreamState.toolCalls.map((toolName, tIdx) => (
                <Badge key={`${toolName}-${tIdx}`} tone="neutral">
                  <Terminal size={10} strokeWidth={1.85} />
                  <span className="font-mono">{toolName}</span>
                </Badge>
              ))}
            </div>
            <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              {t('intel:agentStreamElapsed', {
                seconds: (agentStreamState.elapsedMs / 1000).toFixed(1)
              })}
            </span>
          </div>

          {agentStreamState.degradedReasons.length > 0 ? (
            <div
              className="flex flex-wrap items-center gap-1.5 text-[11px]"
              style={{ color: 'var(--status-warn)' }}
            >
              <AlertTriangle size={12} strokeWidth={1.85} />
              {agentStreamState.degradedReasons.map((reason, rIdx) => (
                <span key={rIdx} className="font-mono">
                  <MaskedValue forceMask={privacyBlur} value={systemText(reason)} />
                </span>
              ))}
            </div>
          ) : null}

          <div
            className="max-h-[160px] overflow-y-auto rounded-[5px] border px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
              color: agentStreamState.liveText ? 'var(--ink-primary)' : 'var(--ink-muted)'
            }}
          >
            {privacyBlur
              ? t('intel:agentStreamHidden')
              : agentStreamState.liveText || t('intel:agentStreamWaiting')}
          </div>
        </div>
      ) : null}

      <div data-testid="dossier-followup-history" className="relative mt-3">
        {showFollowUpJumpBottom ? (
          <div className="mb-1.5 flex justify-end">
            <button
              type="button"
              data-testid="dossier-followup-jump-bottom-btn"
              onClick={handleFollowUpJumpBottom}
              className="fv-btn fv-btn-primary !h-6 !px-2 !text-[11px]"
            >
              <ArrowDown size={11} strokeWidth={2} />
              <span>{t('dossier.followUpJumpBottom')}</span>
            </button>
          </div>
        ) : null}

        <div
          ref={followUpThreadRef}
          onScroll={handleFollowUpThreadScroll}
          className="max-h-[360px] overflow-y-auto"
        >
          {activeSession && activeSession.messages.length > 0 ? (
            <div
              data-testid="dossier-session-messages"
              className="divide-y rounded-[6px] border"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {activeSession.messages.map((msg) => (
                <div
                  key={msg.id}
                  data-session-message-id={msg.id}
                  data-session-message-role={msg.role}
                  className="flex flex-col gap-1.5 px-3.5 py-2.5 text-[12px]"
                  style={{
                    backgroundColor:
                      msg.role === 'assistant' ? 'var(--bg-subtle)' : 'var(--bg-surface)'
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {msg.role === 'user' ? (
                        <Badge tone="accent">
                          <MessageSquare size={10.5} strokeWidth={1.9} />
                          <span className="font-mono tabular-nums">
                            {activeSession.session.symbol}
                          </span>
                        </Badge>
                      ) : (
                        <Badge tone={msg.role === 'assistant' ? 'ok' : 'neutral'}>
                          <Bot size={10.5} strokeWidth={1.9} />
                          <span className="font-mono">{msg.provider ?? msg.role}</span>
                        </Badge>
                      )}
                    </div>
                    <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {formatDate(locale, msg.createdAt)}
                    </span>
                  </div>

                  <div
                    className="leading-relaxed"
                    style={{
                      color:
                        msg.role === 'user' ? 'var(--ink-primary)' : 'var(--ink-secondary)'
                    }}
                  >
                    <MaskedValue
                      forceMask={privacyBlur}
                      value={msg.content}
                      as="div"
                      className="whitespace-pre-wrap"
                    />
                  </div>

                  {msg.warnings.length > 0 ? (
                    <div
                      className="flex flex-col gap-1 text-[11px]"
                      style={{ color: 'var(--status-warn)' }}
                    >
                      {msg.warnings.map((warning, wIdx) => (
                        <div key={wIdx} className="flex items-start gap-1.5">
                          <AlertTriangle size={12} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                          <MaskedValue forceMask={privacyBlur} value={warning} />
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : followUpHistory.length === 0 ? (
            <div
              className="rounded-[6px] border px-3 py-2.5 text-[11.5px] leading-relaxed"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--ink-muted)'
              }}
            >
              {t('dossier.followUpEmpty')}
            </div>
          ) : (
            <div
              className="divide-y rounded-[6px] border"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {followUpHistory.map((item, idx) => (
                <div
                  key={`${item.answeredAt}:${idx}`}
                  data-followup-symbol={item.symbol}
                  className="flex flex-col gap-2 px-3.5 py-2.5 text-[12px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="accent">
                        <span className="font-mono tabular-nums">{item.symbol}</span>
                      </Badge>
                      {copiedFollowUpKeys[followUpEntryKey(item)] ? (
                        <span data-testid="followup-copied-badge">
                          <Badge tone="neutral">{t('dossier.followUpCopied')}</Badge>
                        </span>
                      ) : null}
                      {item.telemetry ? (
                        <Badge tone="neutral">
                          <span className="font-mono tabular-nums">
                            {t('dossier.followUpTelemetrySummary', {
                              provider: item.telemetry.provider,
                              seconds: (item.telemetry.durationMs / 1000).toFixed(1),
                              tools: item.telemetry.toolCallsCount
                            })}
                          </span>
                        </Badge>
                      ) : null}
                    </div>
                    <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {formatDate(locale, item.answeredAt)}
                    </span>
                  </div>

                  <div
                    className="font-medium leading-snug"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <MaskedValue forceMask={privacyBlur} value={item.question} />
                  </div>

                  {item.answerText !== null ? (
                    <div
                      className="rounded-[5px] border px-3 py-2 leading-relaxed"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-secondary)'
                      }}
                    >
                      <MaskedValue
                        forceMask={privacyBlur}
                        value={item.answerText}
                        as="div"
                        className="whitespace-pre-wrap"
                      />
                    </div>
                  ) : item.promptText ? (
                    <div
                      className="rounded-[5px] border px-3 py-2 font-mono text-[11.5px] leading-relaxed"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-secondary)'
                      }}
                    >
                      <MaskedValue
                        forceMask={privacyBlur}
                        value={item.promptText}
                        as="div"
                        className="whitespace-pre-wrap"
                      />
                    </div>
                  ) : null}

                  {item.warnings.length > 0 ? (
                    <div
                      className="flex flex-col gap-1 text-[11px]"
                      style={{ color: 'var(--status-warn)' }}
                    >
                      {item.warnings.map((warning, wIdx) => (
                        <div key={wIdx} className="flex items-start gap-1.5">
                          <AlertTriangle size={12} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                          <MaskedValue forceMask={privacyBlur} value={warning} />
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
