import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  HeartPulse,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp
} from 'lucide-react'
import { formatMoney } from '../../i18n'
import { useAppStore, type NavViewId } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import {
  buildBeginnerBriefDisplay,
  MASKED_PLACEHOLDER,
  resolveAutoCoachTriggerKey
} from './agentUiHelpers'

export interface AgentBeginnerCoachSectionProps {
  autoRunOnMount?: boolean
  onJumpToAudit?: () => void
}

function gradeTone(grade: 'excellent' | 'good' | 'attention' | 'action_needed'): BadgeTone {
  if (grade === 'excellent' || grade === 'good') return 'ok'
  if (grade === 'attention') return 'warn'
  return 'danger'
}

function riskTone(severity: 'high' | 'medium' | 'low'): BadgeTone {
  if (severity === 'high') return 'danger'
  if (severity === 'medium') return 'warn'
  return 'neutral'
}

export function AgentBeginnerCoachSection({
  autoRunOnMount = false,
  onJumpToAudit
}: AgentBeginnerCoachSectionProps) {
  const { t } = useTranslation('agent')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const brief = useAppStore((s) => s.latestBeginnerBrief)
  const loading = useAppStore((s) => s.loadingBeginnerBrief)
  const agentConfig = useAppStore((s) => s.agentConfig)
  const detectedAgentProviders = useAppStore((s) => s.detectedAgentProviders)
  const runningLocalAgent = useAppStore((s) => s.runningLocalAgent)
  const loadBeginnerPortfolioBrief = useAppStore((s) => s.loadBeginnerPortfolioBrief)
  const runLocalAgentAnalysis = useAppStore((s) => s.runLocalAgentAnalysis)
  const refreshQuotesNow = useAppStore((s) => s.refreshQuotesNow)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const openModal = useAppStore((s) => s.openModal)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const pushToast = useAppStore((s) => s.pushToast)

  const [aiPolishSummary, setAiPolishSummary] = useState<string | null>(null)
  const [aiPolishNotice, setAiPolishNotice] = useState<string | null>(null)

  const lastAutoCoachKeyRef = useRef<string | null>(null)
  const autoCoachTriggerKey = resolveAutoCoachTriggerKey({
    autoRunOnMount,
    brief,
    privacyBlur
  })

  useEffect(() => {
    if (autoCoachTriggerKey === null) {
      lastAutoCoachKeyRef.current = null
      return
    }
    if (loading || lastAutoCoachKeyRef.current === autoCoachTriggerKey) return
    lastAutoCoachKeyRef.current = autoCoachTriggerKey
    void loadBeginnerPortfolioBrief({ privacyRatioOnly: privacyBlur })
  }, [autoCoachTriggerKey, loadBeginnerPortfolioBrief, loading, privacyBlur])

  const display = useMemo(
    () => (brief ? buildBeginnerBriefDisplay(brief, locale, privacyBlur) : null),
    [brief, locale, privacyBlur]
  )

  const hasReadyLocalProvider = useMemo(() => {
    if (agentConfig?.preferredProvider === 'ollama' && agentConfig.ollamaModel) return true
    return detectedAgentProviders.some(
      (p) => p.available && p.provider !== 'manual_paste'
    )
  }, [agentConfig, detectedAgentProviders])

  const handleRunCheckup = async () => {
    lastAutoCoachKeyRef.current = autoCoachTriggerKey
    setAiPolishNotice(null)
    await loadBeginnerPortfolioBrief({ privacyRatioOnly: privacyBlur })
  }

  const handleOptionalLocalAiSummary = async () => {
    if (runningLocalAgent) return
    if (!hasReadyLocalProvider) {
      setAiPolishNotice(t('coach.aiPolishUnavailable'))
      return
    }
    setAiPolishNotice(null)
    const provider = agentConfig?.preferredProvider ?? 'ollama'
    const res = await runLocalAgentAnalysis({
      targetMode: 'portfolio',
      provider: provider === 'manual_paste' ? 'ollama' : provider,
      strategyLens: agentConfig?.defaultStrategyLens ?? 'rebalance_value',
      includeAmounts: false,
      privacyRatioOnly: true
    })
    if (res && res.ok) {
      setAiPolishSummary(res.data.report.summary)
    } else {
      setAiPolishNotice(t('coach.aiPolishUnavailable'))
    }
  }

  const handleExecuteRecommendedAction = (action: {
    actionCode: string
    suggestedView?: string
    suggestedTool?: string
  }) => {
    const code = action.actionCode.toLowerCase()
    if (code.includes('quote') || code.includes('refresh')) {
      void refreshQuotesNow()
      pushToast({ tone: 'info', title: t('monitor.healQuotesRefreshedToast') })
      return
    }
    if (code.includes('contradiction') || code.includes('audit') || code.includes('ledger')) {
      if (onJumpToAudit) {
        onJumpToAudit()
        return
      }
    }
    if (code.includes('bill') || code.includes('card') || code.includes('obligation')) {
      setActiveView('obligations')
      return
    }
    if (code.includes('rebalance') || code.includes('concentration') || code.includes('overlap')) {
      setActiveView('rebalance')
      return
    }
    if (code.includes('price') || code.includes('fx')) {
      setActiveView('holdings')
      return
    }
    if (action.suggestedView) {
      const validViews: ReadonlySet<string> = new Set<NavViewId>([
        'overview',
        'holdings',
        'journal',
        'returns',
        'plan',
        'market',
        'tools',
        'rebalance',
        'obligations',
        'alerts',
        'intel',
        'short_term',
        'settings'
      ])
      if (validViews.has(action.suggestedView)) {
        setActiveView(action.suggestedView as NavViewId)
        return
      }
    }
    openModal('health_center')
  }

  return (
    <div data-testid="agent-beginner-coach" className="space-y-2.5">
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
              <HeartPulse size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('coach.title')}</span>
            </div>
            <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              {t('coach.subtitle')}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="agent-coach-run-btn"
              disabled={loading}
              onClick={() => void handleRunCheckup()}
              className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
            >
              <RefreshCw size={11.5} strokeWidth={2} className={loading ? 'fv-spin' : ''} />
              <span>
                {loading
                  ? t('coach.loading')
                  : brief
                    ? t('coach.refreshBtn')
                    : t('coach.runBtn')}
              </span>
            </button>
          </div>
        </div>

        {/* Optional Local LLM synthesis row (gracefully optional) */}
        {brief ? (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('coach.aiPolishHint')}
            </span>
            <button
              type="button"
              data-testid="agent-coach-ai-polish-btn"
              disabled={runningLocalAgent}
              onClick={() => void handleOptionalLocalAiSummary()}
              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[10.5px]"
            >
              <Sparkles size={11} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{runningLocalAgent ? t('coach.aiPolishing') : t('coach.aiPolishBtn')}</span>
            </button>
          </div>
        ) : null}

        {aiPolishNotice ? (
          <div
            className="rounded-[6px] border px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            {aiPolishNotice}
          </div>
        ) : null}

        {privacyBlur ? (
          <div
            data-testid="agent-coach-privacy-notice"
            className="flex items-center gap-1.5 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            <ShieldCheck size={12} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
            <span>{t('coach.privacyMaskedNotice')}</span>
          </div>
        ) : null}
      </div>

      {!display ? (
        <div
          className="rounded-[8px] border px-3.5 py-5 text-center"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <HeartPulse
            size={20}
            strokeWidth={1.75}
            className="mx-auto mb-1.5"
            style={{ color: 'var(--accent)' }}
          />
          <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('coach.emptyTitle')}
          </div>
          <p className="mx-auto mt-1 max-w-[320px] text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            {t('coach.emptyDesc')}
          </p>
        </div>
      ) : (
        <>
          {/* Health Score & Headline */}
          <section
            data-testid="agent-coach-score-card"
            className="space-y-2 rounded-[8px] border p-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={gradeTone(display.healthGrade)}>
                  {t(`coach.grade.${display.healthGrade}`)}
                </Badge>
                <span className="font-mono text-[12px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                  {t('coach.healthScore', { score: display.healthScoreText })}
                </span>
              </div>
              <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                {t('coach.holdingsCount', { count: display.holdingCountText })}
              </span>
            </div>

            <div className="text-[12px] font-medium leading-snug" style={{ color: 'var(--ink-primary)' }}>
              {display.headlineText ?? MASKED_PLACEHOLDER}
            </div>

            {display.summaryBullets.length > 0 ? (
              <ul
                className="m-0 list-disc space-y-1 pl-4 text-[11.5px] leading-relaxed"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {display.summaryBullets.map((bullet, idx) => (
                  <li key={idx}>{bullet}</li>
                ))}
              </ul>
            ) : null}

            {aiPolishSummary ? (
              <div
                className="mt-2 space-y-1 rounded-[6px] border p-2.5 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <div className="flex items-center gap-1 font-semibold" style={{ color: 'var(--accent)' }}>
                  <Sparkles size={11.5} strokeWidth={1.9} />
                  <span>{t('coach.aiPolishTitle')}</span>
                </div>
                <p className="m-0 leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  {privacyBlur ? MASKED_PLACEHOLDER : aiPolishSummary}
                </p>
              </div>
            ) : null}
          </section>

          {/* Top Risks */}
          <section
            data-testid="agent-coach-risks"
            className="space-y-2 rounded-[8px] border p-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <ShieldAlert size={13} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
              <span>{t('coach.sectionRisks')}</span>
            </div>
            {display.topRisks.length === 0 ? (
              <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--status-ok)' }}>
                <CheckCircle2 size={13} strokeWidth={1.9} />
                <span>{t('coach.noRisks')}</span>
              </div>
            ) : (
              <div className="space-y-1.5">
                {display.topRisks.map((risk, idx) => (
                  <div
                    key={`${risk.code}-${idx}`}
                    className="space-y-1 rounded-[6px] border p-2"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <Badge tone={riskTone(risk.severity)}>
                          {t(`coach.riskCodes.${risk.code}`, { defaultValue: risk.code })}
                        </Badge>
                        {risk.titleText ? (
                          <span className="text-[11.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                            {risk.titleText}
                          </span>
                        ) : null}
                      </div>
                      {risk.metricPctText ? (
                        <span className="font-mono text-[11px] font-semibold tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                          {risk.metricPctText}
                        </span>
                      ) : null}
                    </div>
                    <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                      {risk.detailText ?? MASKED_PLACEHOLDER}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Live Movers & Quote Freshness Warnings */}
          {display.topMovers.length > 0 || display.quoteWarnings.length > 0 ? (
            <section
              data-testid="agent-coach-movers"
              className="space-y-2 rounded-[8px] border p-3"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  <TrendingUp size={13} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                  <span>{t('coach.sectionMovers')}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void refreshQuotesNow()}
                  className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[10.5px]"
                >
                  <RefreshCw size={10.5} strokeWidth={1.9} />
                  <span>{t('coach.actionRefreshQuotes')}</span>
                </button>
              </div>

              {display.quoteWarnings.length > 0 ? (
                <div className="space-y-1">
                  {display.quoteWarnings.slice(0, 5).map((warn, idx) => (
                    <div
                      key={`${warn.rawSymbol}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-1.5 rounded-[6px] border px-2 py-1.5 text-[11px]"
                      style={{
                        backgroundColor: 'var(--status-warn-soft)',
                        borderColor: 'var(--status-warn-border)',
                        color: 'var(--ink-primary)'
                      }}
                    >
                      <div className="flex items-center gap-1.5">
                        <AlertTriangle size={12} strokeWidth={1.9} style={{ color: 'var(--status-warn)' }} />
                        <span className="font-mono font-semibold">{warn.symbolText}</span>
                        <span style={{ color: 'var(--ink-secondary)' }}>
                          {warn.messageText ?? t(`coach.quoteReasons.${warn.reason}`)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveView('holdings')}
                        className="text-[10.5px] font-medium hover:underline"
                        style={{ color: 'var(--accent)' }}
                      >
                        {t('coach.actionFixPrices')}
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}

              {display.topMovers.length > 0 ? (
                <div className="grid grid-cols-1 gap-1.5">
                  {display.topMovers.slice(0, 5).map((mover) => (
                    <button
                      key={`${mover.market}:${mover.rawSymbol}`}
                      type="button"
                      onClick={() => {
                        if (!privacyBlur) {
                          void openInstrumentDossier({
                            symbol: mover.rawSymbol,
                            market: mover.market
                          })
                        }
                      }}
                      className="flex items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-left text-[11.5px] transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        {mover.direction === 'down' ? (
                          <TrendingDown size={12} strokeWidth={1.9} style={{ color: 'var(--pnl-down)' }} />
                        ) : (
                          <TrendingUp size={12} strokeWidth={1.9} style={{ color: 'var(--pnl-up)' }} />
                        )}
                        <span className="font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {mover.symbolText}
                        </span>
                        {mover.nameText ? (
                          <span className="truncate text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {mover.nameText}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                        <span style={{ color: 'var(--ink-muted)' }}>{mover.weightPctText}</span>
                        {mover.dailyChangePctText ? (
                          <span
                            className="font-semibold"
                            style={{
                              color:
                                mover.direction === 'down'
                                  ? 'var(--pnl-down)'
                                  : mover.direction === 'up'
                                    ? 'var(--pnl-up)'
                                    : 'var(--ink-secondary)'
                            }}
                          >
                            {mover.dailyChangePctText}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 7-Day Held Top-50 Earnings Alerts */}
          <section
            data-testid="agent-coach-earnings"
            className="space-y-1.5 rounded-[8px] border p-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <CalendarClock size={13} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('coach.sectionEarnings')}</span>
            </div>
            {display.upcomingEarnings.length === 0 ? (
              <p className="m-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('coach.noEarnings')}
              </p>
            ) : (
              <div className="space-y-1.5">
                {display.upcomingEarnings.map((item, idx) => (
                  <div
                    key={`${item.rawSymbol}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-1.5 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {item.symbolText}
                      </span>
                      <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                        {item.earningsDateText}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge tone="accent">{item.weightPctText}</Badge>
                      {item.daysUntil !== null ? (
                        <Badge tone={item.daysUntil <= 2 ? 'warn' : 'neutral'}>
                          {item.daysUntil === 0
                            ? t('coach.earningsToday')
                            : t('coach.earningsInDays', { days: item.daysUntil })}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Upcoming / Overdue Credit Card Bills */}
          <section
            data-testid="agent-coach-bills"
            className="space-y-1.5 rounded-[8px] border p-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <CreditCard size={13} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                <span>{t('coach.sectionBills')}</span>
              </div>
              <button
                type="button"
                onClick={() => setActiveView('obligations')}
                className="text-[10.5px] font-medium hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                {t('coach.actionOpenObligations')}
              </button>
            </div>
            {display.creditCardBills.length === 0 ? (
              <p className="m-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('coach.noBills')}
              </p>
            ) : (
              <div className="space-y-1.5">
                {display.creditCardBills.map((bill) => (
                  <div
                    key={bill.statementId}
                    className="flex flex-wrap items-center justify-between gap-1.5 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
                    style={{
                      backgroundColor: bill.isOverdue
                        ? 'var(--status-danger-soft)'
                        : 'var(--bg-subtle)',
                      borderColor: bill.isOverdue
                        ? 'var(--status-danger-border)'
                        : 'var(--border-hairline)'
                    }}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {bill.cardLabelText}
                      </div>
                      <div className="font-mono text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                        {bill.dueDateText}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {bill.remainingMinor !== null ? (
                        <MaskedValue
                          value={formatMoney(bill.remainingMinor, bill.currency, {
                            showSymbol: true
                          })}
                          className="font-mono text-[11px] font-semibold"
                        />
                      ) : (
                        <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {MASKED_PLACEHOLDER}
                        </span>
                      )}
                      {bill.daysUntilDue !== null ? (
                        <Badge tone={bill.isOverdue ? 'danger' : 'warn'}>
                          {bill.isOverdue
                            ? t('coach.billOverdue', { days: Math.abs(bill.daysUntilDue) })
                            : t('coach.billDueSoon', { days: bill.daysUntilDue })}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Actionable 1-Click Next Steps */}
          <section
            data-testid="agent-coach-next-actions"
            className="space-y-2 rounded-[8px] border p-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('coach.sectionActions')}
            </div>

            {display.recommendedActions.length > 0 ? (
              <div className="space-y-1.5">
                {display.recommendedActions.map((act, idx) => (
                  <div
                    key={`${act.actionCode}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-[6px] border px-2.5 py-2"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {act.titleText ?? t('coach.actionOpenHealth')}
                      </div>
                      {act.detailText ? (
                        <div className="mt-0.5 text-[10.5px] leading-snug" style={{ color: 'var(--ink-muted)' }}>
                          {act.detailText}
                        </div>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      data-testid={`agent-coach-action-${act.actionCode}`}
                      onClick={() => handleExecuteRecommendedAction(act)}
                      className="fv-btn !h-6 shrink-0 !px-2 !text-[10.5px]"
                    >
                      <span>{t('coach.goActionBtn')}</span>
                      <ArrowUpRight size={10.5} strokeWidth={2} />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            {/* Quick Navigation Pills */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => void refreshQuotesNow()}
                className="fv-btn !h-6 !px-2 !text-[10.5px]"
              >
                <RefreshCw size={10.5} strokeWidth={1.9} />
                <span>{t('coach.actionRefreshQuotes')}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveView('holdings')}
                className="fv-btn !h-6 !px-2 !text-[10.5px]"
              >
                <span>{t('coach.actionFixPrices')}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveView('rebalance')}
                className="fv-btn !h-6 !px-2 !text-[10.5px]"
              >
                <span>{t('coach.actionOpenRebalance')}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveView('obligations')}
                className="fv-btn !h-6 !px-2 !text-[10.5px]"
              >
                <span>{t('coach.actionOpenObligations')}</span>
              </button>
              {onJumpToAudit ? (
                <button
                  type="button"
                  onClick={onJumpToAudit}
                  className="fv-btn !h-6 !px-2 !text-[10.5px]"
                >
                  <span>{t('coach.actionRunAudit')}</span>
                </button>
              ) : null}
            </div>
          </section>

          <p className="m-0 px-1 text-[10.5px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            {display.disclaimerText}
          </p>
        </>
      )}
    </div>
  )
}
