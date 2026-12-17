import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, Check, FileText, Inbox, RefreshCw, TrendingDown } from 'lucide-react'
import type {
  AlertHysteresisRuleRecord,
  DailyBriefRecord,
  DisclosureInboxItemRecord
} from '@shared/schemas/round5Contracts'
import type {
  CategorizedIndicesBundle,
  DailyBriefSchedulePreferencesDto
} from '@shared/schemas/round5PreloadTypes'
import type { CurrencyCode, Market } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'

export type ProAlertsTabId = 'drawdown' | 'inbox' | 'brief'

export interface ProAlertsAndBriefPanelsProps {
  initialTab?: ProAlertsTabId | 'quota'
  initialRules?: readonly AlertHysteresisRuleRecord[]
  initialInbox?: readonly DisclosureInboxItemRecord[]
  initialBriefs?: readonly DailyBriefRecord[]
  initialIndicesBundle?: CategorizedIndicesBundle | null
  privacyBlurOverride?: boolean
}

const CORE_SEVEN_DRAWDOWN_INDICES: ReadonlyArray<{
  symbol: string
  nameKey: string
  nameEn: string
  market: Market
}> = [
  { symbol: '^NDX', nameKey: 'r6.indices.ndx', nameEn: 'Nasdaq-100', market: 'US' },
  { symbol: '^GSPC', nameKey: 'r6.indices.sp500', nameEn: 'S&P 500', market: 'US' },
  { symbol: '^DJI', nameKey: 'r6.indices.dji', nameEn: 'Dow Jones', market: 'US' },
  { symbol: '000300.SS', nameKey: 'r6.indices.csi300', nameEn: 'CSI 300', market: 'CN_A' },
  { symbol: '^HSI', nameKey: 'r6.indices.hsi', nameEn: 'Hang Seng Index', market: 'HK' },
  { symbol: '^HSTECH', nameKey: 'r6.indices.hstech', nameEn: 'Hang Seng TECH', market: 'HK' },
  { symbol: '^N225', nameKey: 'r6.indices.n225', nameEn: 'Nikkei 225', market: 'JP' }
] as const

function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function ProAlertsAndBriefPanels({
  initialTab = 'drawdown',
  initialRules,
  initialInbox,
  initialBriefs,
  initialIndicesBundle = null,
  privacyBlurOverride
}: ProAlertsAndBriefPanelsProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const storePrivacyBlur = useAppStore((s) => s.security.privacyBlur)
  const settings = useAppStore((s) => s.settings)

  const privacyBlur = privacyBlurOverride ?? storePrivacyBlur
  const baseCurrency: CurrencyCode = settings?.baseCurrency ?? 'CNY'

  const [activeTab, setActiveTab] = useState<ProAlertsTabId>(
    initialTab === 'inbox' || initialTab === 'brief' ? initialTab : 'drawdown'
  )
  const [indicesBundle, setIndicesBundle] = useState<CategorizedIndicesBundle | null>(
    initialIndicesBundle
  )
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
  const [drawdownThresholdPct, setDrawdownThresholdPct] = useState('10')
  const [prefsSavedNotice, setPrefsSavedNotice] = useState(false)
  const [busy, setBusy] = useState(false)

  const loadAll = useCallback(async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5) return
    setBusy(true)
    try {
      const [indicesRes, rulesRes, inboxRes, briefsRes, uiRes] = await Promise.all([
        r5.fetchCategorizedIndices?.(),
        r5.listAlertRules?.(),
        r5.listDisclosureInbox?.({ unreadOnly }),
        r5.listDailyBriefs?.({ limit: 7 }),
        r5.getUiCustomization?.()
      ])
      if (indicesRes && indicesRes.ok && indicesRes.data) setIndicesBundle(indicesRes.data)
      if (rulesRes && rulesRes.ok && Array.isArray(rulesRes.data)) setRules(rulesRes.data)
      if (inboxRes && inboxRes.ok && Array.isArray(inboxRes.data)) setInbox(inboxRes.data)
      if (briefsRes && briefsRes.ok && Array.isArray(briefsRes.data)) setBriefs(briefsRes.data)
      if (uiRes && uiRes.ok && uiRes.data?.dailyBriefPrefs) {
        const prefs = uiRes.data.dailyBriefPrefs
        if (prefs.pushTimeHhMm) setBriefTime(prefs.pushTimeHhMm)
        if (Number.isFinite(prefs.drawdownThresholdBps)) {
          setDrawdownThresholdPct(String(Math.abs(prefs.drawdownThresholdBps) / 100))
        }
      }
    } finally {
      setBusy(false)
    }
  }, [unreadOnly])

  useEffect(() => {
    if (!initialRules && !initialInbox && !initialBriefs) {
      void loadAll()
    }
  }, [initialBriefs, initialInbox, initialRules, loadAll])

  const handleToggleIndexAlert = async (
    spec: (typeof CORE_SEVEN_DRAWDOWN_INDICES)[number],
    existingRule: AlertHysteresisRuleRecord | undefined,
    thresholdBps: number
  ) => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    const nextEnabled = !(existingRule?.enabled ?? false)
    if (r5?.upsertAlertRule) {
      const res = await r5.upsertAlertRule({
        id: existingRule?.id,
        symbol: spec.symbol,
        market: spec.market,
        ruleType: 'drawdown_from_peak_bps',
        triggerThreshold: -Math.abs(thresholdBps),
        hysteresisBand: 200,
        cooldownMinutes: 1440,
        enabled: nextEnabled
      })
      if (res && res.ok && res.data) {
        setRules((prev) => [res.data, ...prev.filter((r) => r.id !== res.data.id)])
      }
    }
  }

  const handleSaveBriefPrefs = async (nextTime: string, nextThresholdPct: string) => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.saveUiCustomization) return
    const parsedPct = Number.parseFloat(nextThresholdPct)
    const bps = Number.isFinite(parsedPct) ? -Math.round(Math.abs(parsedPct) * 100) : -1000
    const dailyBriefPrefs: DailyBriefSchedulePreferencesDto = {
      enabled: true,
      pushTimeHhMm: /^\d{2}:\d{2}$/.test(nextTime) ? nextTime : '08:30',
      drawdownThresholdBps: bps,
      quotaChangeNotify: false,
      privacySafeNotification: true
    }
    const res = await r5.saveUiCustomization({ dailyBriefPrefs })
    if (res && res.ok) {
      setPrefsSavedNotice(true)
      window.setTimeout(() => setPrefsSavedNotice(false), 1800)
    }
  }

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
      // Let backend compute real holdings, live 7-index snapshot, and today's earnings directly (zero empty-array override!)
      const res = await r5.generateDailyBrief({
        briefDate: new Date().toISOString().slice(0, 10),
        locale: isZh ? 'zh-CN' : 'en',
        baseCurrency,
        privacyMode: privacyBlur
      })
      if (res && res.ok && res.data?.record) {
        setBriefs((prev) => [
          res.data.record,
          ...prev.filter((b) => b.id !== res.data.record.id)
        ])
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

      {/* TAB 1: Index Drawdown Monitor (7 Core Live Indices, Zero Prerequisite Rules, Optional Default-OFF Reminders) */}
      {activeTab === 'drawdown' ? (
        <div data-testid="pro-alerts-drawdown-pane" className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              <TrendingDown size={13.5} style={{ color: 'var(--accent)' }} />
              <span>{t('r6.drawdownCard.subtitle')}</span>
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
            {CORE_SEVEN_DRAWDOWN_INDICES.map((spec) => {
              const snap = indicesBundle?.snapshotsBySymbol?.[spec.symbol]
              const matchedRule = rules.find(
                (r) =>
                  r.symbol.toUpperCase() === spec.symbol.toUpperCase() &&
                  r.ruleType === 'drawdown_from_peak_bps'
              )
              const alertEnabled = Boolean(matchedRule?.enabled)
              const thresholdBps = matchedRule ? Math.abs(matchedRule.triggerThreshold) : 1000
              const ddPct =
                snap?.drawdownFrom52wHighBps !== null && snap?.drawdownFrom52wHighBps !== undefined
                  ? snap.drawdownFrom52wHighBps / 100
                  : null

              return (
                <div
                  key={spec.symbol}
                  data-testid={`drawdown-rule-${spec.symbol}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-[12px]"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {isZh ? t(spec.nameKey) : spec.nameEn}
                      </span>
                      <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {spec.symbol}
                      </span>
                      {alertEnabled && matchedRule ? (
                        <Badge tone={matchedRule.armedState === 'triggered_waiting_reset' ? 'danger' : 'ok'}>
                          {matchedRule.armedState === 'triggered_waiting_reset'
                            ? t('r5b45.proAlerts.stateTriggered')
                            : t('r5b45.proAlerts.stateArmed')}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      <span>{t('r6.drawdownCard.currentLevel')}: {fmtNum(snap?.price)}</span>
                      <span>{t('r6.drawdownCard.high52w')}: {fmtNum(snap?.fiftyTwoWeekHigh)}</span>
                      <span
                        className="font-semibold"
                        style={{
                          color: ddPct !== null && ddPct <= -10 ? 'var(--pnl-down)' : 'var(--ink-secondary)'
                        }}
                      >
                        {ddPct !== null
                          ? t('r5b23.marketHome.drawdown52w', { pct: `${ddPct.toFixed(2)}%` })
                          : '—'}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                      <input
                        type="checkbox"
                        data-testid={`drawdown-alert-switch-${spec.symbol}`}
                        checked={alertEnabled}
                        onChange={() => void handleToggleIndexAlert(spec, matchedRule, thresholdBps)}
                        className="h-3.5 w-3.5 accent-[var(--accent)]"
                      />
                      <span>
                        {t('r6.drawdownCard.alertToggleLabel', {
                          pct: `${(thresholdBps / 100).toFixed(0)}%`
                        })}
                      </span>
                    </label>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {/* TAB 2: Public Disclosure Updates Inbox */}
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

      {/* TAB 3: Morning Daily Brief (Wired Directly to Backend + Persisted Schedule Prefs + Strict Privacy Canary Zero-Leak) */}
      {activeTab === 'brief' ? (
        <div data-testid="pro-alerts-brief-pane" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3 rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex flex-col gap-1 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                <span>{t('r5b45.proAlerts.briefPushTime')}</span>
                <input
                  type="time"
                  data-testid="daily-brief-time-input"
                  value={briefTime}
                  onChange={(e) => {
                    setBriefTime(e.target.value)
                    void handleSaveBriefPrefs(e.target.value, drawdownThresholdPct)
                  }}
                  className="fv-input !h-7 !w-[110px] !text-[12px]"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                <span>{t('r5b45.proAlerts.briefNdxThreshold')}</span>
                <input
                  type="number"
                  step="1"
                  min="1"
                  max="50"
                  data-testid="daily-brief-threshold-input"
                  value={drawdownThresholdPct}
                  onChange={(e) => {
                    setDrawdownThresholdPct(e.target.value)
                    void handleSaveBriefPrefs(briefTime, e.target.value)
                  }}
                  className="fv-input !h-7 !w-[90px] !text-[12px]"
                />
              </label>
              {prefsSavedNotice ? (
                <Badge tone="ok">{t('r6.brief.prefsSaved')}</Badge>
              ) : null}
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
                  <div className="mt-1.5 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {privacyBlur
                      ? t('r5b45.proAlerts.briefPrivacyNote')
                      : isZh
                        ? br.headlineZh
                        : br.headlineEn}
                  </div>
                  <div className="mt-2 flex flex-col gap-1.5">
                    {br.sections.map((sec) => (
                      <div key={sec.id} className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        <strong style={{ color: 'var(--ink-primary)' }}>
                          {isZh ? sec.titleZh : sec.titleEn}:
                        </strong>{' '}
                        {privacyBlur
                          ? '••••••'
                          : isZh
                            ? sec.summaryZh
                            : sec.summaryEn}
                      </div>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  )
}
