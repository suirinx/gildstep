import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, Check, FileText, Inbox, RefreshCw, ShieldAlert } from 'lucide-react'
import type {
  AlertHysteresisRuleRecord,
  DailyBriefRecord,
  DisclosureInboxItemRecord
} from '@shared/schemas/round5Contracts'
import type { CurrencyCode } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'

export type ProAlertsTabId = 'quota' | 'drawdown' | 'inbox' | 'brief'

export interface ProAlertsAndBriefPanelsProps {
  initialTab?: ProAlertsTabId
  initialRules?: readonly AlertHysteresisRuleRecord[]
  initialInbox?: readonly DisclosureInboxItemRecord[]
  initialBriefs?: readonly DailyBriefRecord[]
  privacyBlurOverride?: boolean
}

export function ProAlertsAndBriefPanels({
  initialTab = 'drawdown',
  initialRules,
  initialInbox,
  initialBriefs,
  privacyBlurOverride
}: ProAlertsAndBriefPanelsProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const storePrivacyBlur = useAppStore((s) => s.security.privacyBlur)
  const overview = useAppStore((s) => s.overview)
  const settings = useAppStore((s) => s.settings)

  const privacyBlur = privacyBlurOverride ?? storePrivacyBlur
  const baseCurrency: CurrencyCode = settings?.baseCurrency ?? 'CNY'

  const [activeTab, setActiveTab] = useState<ProAlertsTabId>(initialTab)
  const [rules, setRules] = useState<AlertHysteresisRuleRecord[]>(() =>
    initialRules ? [...initialRules] : []
  )
  const [inbox, setInbox] = useState<DisclosureInboxItemRecord[]>(() =>
    initialInbox ? [...initialInbox] : []
  )
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [briefs, setBriefs] = useState<DailyBriefRecord[]>(() =>
    initialBriefs ? [...initialBriefs] : []
  )
  const [briefTime, setBriefTime] = useState('08:30')
  const [ndxThresholdPct, setNdxThresholdPct] = useState('2.0')
  const [busy, setBusy] = useState(false)

  const loadAll = useCallback(async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5) return
    setBusy(true)
    try {
      const [rulesRes, inboxRes, briefsRes] = await Promise.all([
        r5.listAlertRules?.(),
        r5.listDisclosureInbox?.({ unreadOnly }),
        r5.listDailyBriefs?.({ limit: 7 })
      ])
      if (rulesRes && rulesRes.ok && Array.isArray(rulesRes.data)) setRules(rulesRes.data)
      if (inboxRes && inboxRes.ok && Array.isArray(inboxRes.data)) setInbox(inboxRes.data)
      if (briefsRes && briefsRes.ok && Array.isArray(briefsRes.data)) setBriefs(briefsRes.data)
    } finally {
      setBusy(false)
    }
  }, [unreadOnly])

  useEffect(() => {
    if (!initialRules && !initialInbox && !initialBriefs) {
      void loadAll()
    }
  }, [initialBriefs, initialInbox, initialRules, loadAll])

  const handleMarkInboxRead = async (id: string) => {
    setInbox((prev) => prev.map((it) => (it.id === id ? { ...it, isRead: true } : it)))
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (r5?.markDisclosureInboxRead) {
      await r5.markDisclosureInboxRead({ id, isRead: true })
    }
  }

  const handleCheckUpdates = async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.checkDisclosureUpdatesNow) return
    setBusy(true)
    try {
      await r5.checkDisclosureUpdatesNow()
      await loadAll()
    } finally {
      setBusy(false)
    }
  }

  const handleGenerateBrief = async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.generateDailyBrief) return
    setBusy(true)
    try {
      const res = await r5.generateDailyBrief({
        briefDate: new Date().toISOString().slice(0, 10),
        locale: isZh ? 'zh-CN' : 'en',
        baseCurrency,
        privacyMode: privacyBlur,
        confirmedTotalPnlBaseMinor: overview?.dailyChangeBaseMinor ?? null,
        confirmedPortfolioReturnBps:
          overview?.dailyChangeRatio != null ? Math.round(overview.dailyChangeRatio * 10000) : null,
        confirmedFundsCount: 0,
        totalTrackedFundsCount: 0,
        fundContributions: [],
        indices: [],
        todayRelatedEarnings: [],
        upcomingSipCount: 0,
        settledSipCount: 0
      })
      if (res && res.ok) {
        await loadAll()
      }
    } finally {
      setBusy(false)
    }
  }

  const filteredInbox = unreadOnly ? inbox.filter((i) => !i.isRead) : inbox

  return (
    <section data-testid="pro-alerts-brief-panel" className="fv-panel flex flex-col gap-3.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Bell size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b45.proAlerts.title')}
          </h2>
        </div>

        <div className="fv-segmented flex-wrap">
          {(
            [
              { id: 'quota', key: 'r5b45.proAlerts.tabQuotaAlerts' },
              { id: 'drawdown', key: 'r5b45.proAlerts.tabDrawdown' },
              { id: 'inbox', key: 'r5b45.proAlerts.tabInbox' },
              { id: 'brief', key: 'r5b45.proAlerts.tabDailyBrief' }
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`pro-alerts-tab-${tab.id}`}
              data-active={activeTab === tab.id ? 'true' : 'false'}
              onClick={() => setActiveTab(tab.id)}
              className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
            >
              {t(tab.key)}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: QDII Quota Alerts */}
      {activeTab === 'quota' ? (
        <div data-testid="pro-alerts-quota-pane" className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
          {t('r5b23.fundQuota.subtitle')}
        </div>
      ) : null}

      {/* TAB 2: 52W Drawdown Alerts w/ ARMED / TRIGGERED Hysteresis State */}
      {activeTab === 'drawdown' ? (
        <div data-testid="pro-alerts-drawdown-pane" className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              <ShieldAlert size={13.5} style={{ color: 'var(--accent)' }} />
              <span>^NDX · ^GSPC · 000300.SS</span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadAll()}
              className="fv-btn !h-7 !px-2.5 !text-[11px]"
            >
              <RefreshCw size={11.5} className={busy ? 'animate-spin' : ''} />
              <span>{t('r5b45.proAlerts.evalDrawdownBtn')}</span>
            </button>
          </div>

          <div className="divide-y rounded-[8px] border" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}>
            {rules.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                ^NDX / ^GSPC / 000300.SS — {t('r5b45.proAlerts.stateArmed')}
              </div>
            ) : (
              rules.map((r) => (
                <div
                  key={r.id}
                  data-testid={`drawdown-rule-${r.symbol}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]"
                >
                  <div>
                    <span className="font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {r.symbol}
                    </span>{' '}
                    <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      ({(r.triggerThreshold / 100).toFixed(1)}%)
                    </span>
                  </div>
                  <Badge tone={r.armedState === 'triggered_waiting_reset' ? 'danger' : 'ok'}>
                    {r.armedState === 'triggered_waiting_reset'
                      ? t('r5b45.proAlerts.stateTriggered')
                      : t('r5b45.proAlerts.stateArmed')}
                  </Badge>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* TAB 3: Public Disclosure Updates Inbox */}
      {activeTab === 'inbox' ? (
        <div data-testid="pro-alerts-inbox-pane" className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="fv-segmented">
              <button
                type="button"
                data-testid="inbox-filter-all"
                data-active={!unreadOnly ? 'true' : 'false'}
                onClick={() => setUnreadOnly(false)}
                className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
              >
                {t('r5b45.proAlerts.inboxAll')}
              </button>
              <button
                type="button"
                data-testid="inbox-filter-unread"
                data-active={unreadOnly ? 'true' : 'false'}
                onClick={() => setUnreadOnly(true)}
                className="fv-segmented-btn !h-6 !px-2.5 !text-[11px]"
              >
                {t('r5b45.proAlerts.inboxUnread')}
              </button>
            </div>
            <button
              type="button"
              data-testid="inbox-check-updates-btn"
              disabled={busy}
              onClick={() => void handleCheckUpdates()}
              className="fv-btn !h-7 !px-2.5 !text-[11px]"
            >
              <Inbox size={12} />
              <span>{t('r5b45.proAlerts.checkUpdatesBtn')}</span>
            </button>
          </div>

          {filteredInbox.length === 0 ? (
            <div className="rounded-[8px] border border-dashed px-4 py-6 text-center text-[12px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
              {t('r5b45.proAlerts.inboxEmpty')}
            </div>
          ) : (
            <div className="divide-y rounded-[8px] border" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}>
              {filteredInbox.map((item) => (
                <div key={item.id} data-testid={`inbox-item-${item.id}`} className="flex items-start justify-between gap-2 px-3 py-2.5 text-[12px]">
                  <div className="min-w-0">
                    <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {isZh ? item.titleZh : item.titleEn}
                    </div>
                    <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {item.filingDate} · {item.entityKind}
                    </div>
                  </div>
                  {!item.isRead ? (
                    <button
                      type="button"
                      onClick={() => void handleMarkInboxRead(item.id)}
                      className="fv-btn !h-6 !px-2 !text-[10.5px]"
                    >
                      <Check size={11} />
                      <span>{t('r5b45.proAlerts.markReadBtn')}</span>
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* TAB 4: Morning Daily Brief (Strict Privacy Canary Zero-Leak) */}
      {activeTab === 'brief' ? (
        <div data-testid="pro-alerts-brief-pane" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3 rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex flex-col gap-1 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                <span>{t('r5b45.proAlerts.briefPushTime')}</span>
                <input
                  type="time"
                  value={briefTime}
                  onChange={(e) => setBriefTime(e.target.value)}
                  className="fv-input !h-7 !w-[110px] !text-[12px]"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                <span>{t('r5b45.proAlerts.briefNdxThreshold')}</span>
                <input
                  type="number"
                  step="0.5"
                  value={ndxThresholdPct}
                  onChange={(e) => setNdxThresholdPct(e.target.value)}
                  className="fv-input !h-7 !w-[90px] !text-[12px]"
                />
              </label>
            </div>
            <button
              type="button"
              data-testid="daily-brief-generate-btn"
              disabled={busy}
              onClick={() => void handleGenerateBrief()}
              className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
            >
              <FileText size={12} />
              <span>{t('r5b45.proAlerts.generateBriefBtn')}</span>
            </button>
          </div>

          {privacyBlur ? (
            <div data-testid="daily-brief-privacy-note" className="rounded-[6px] border px-3 py-1.5 text-[11px]" style={{ backgroundColor: 'var(--accent-soft)', borderColor: 'var(--accent-border)', color: 'var(--accent)' }}>
              {t('r5b45.proAlerts.briefPrivacyNote')}
            </div>
          ) : null}

          {briefs.length === 0 ? (
            <div className="rounded-[8px] border border-dashed px-4 py-6 text-center text-[12px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
              {t('r5b45.proAlerts.briefEmpty')}
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {briefs.map((br) => (
                <article
                  key={br.id}
                  data-testid={`daily-brief-card-${br.briefDate}`}
                  className="rounded-[8px] border p-3.5"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[12px] font-semibold" style={{ color: 'var(--accent)' }}>
                      {br.briefDate}
                    </span>
                    <Badge tone="neutral">{br.credibility.dataQuality}</Badge>
                  </div>
                  <div className="mt-1 text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {privacyBlur
                      ? t('r5b45.proAlerts.briefPrivacyNote')
                      : isZh
                        ? br.headlineZh
                        : br.headlineEn}
                  </div>
                  {!privacyBlur && br.sections.length > 0 ? (
                    <div className="mt-2 flex flex-col gap-1 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      {br.sections.map((sec) => (
                        <div key={sec.id}>
                          <strong>{isZh ? sec.titleZh : sec.titleEn}:</strong>{' '}
                          <span>{isZh ? sec.summaryZh : sec.summaryEn}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  )
}
