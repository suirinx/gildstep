import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '../i18n/ipcErrorText'
import { formatDate, formatMoney, formatPercent, formatPrice } from '@shared/i18n/runtime'
import {
  BarChart3,
  BookOpen,
  Edit3,
  ListOrdered,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  TrendingDown,
  TrendingUp
} from 'lucide-react'
import type { LedgerEventWithEntries, TradeJournalRecord } from '@shared/types/domain'
import {
  MoneyMathError,
  formatMoneyErrorLocalized,
  fromScaledPrice,
  toScaledPrice
} from '@shared/engine/money'
import type { ViewSlotProps } from '../App'
import { Badge } from '../components/common/Badge'
import { Dialog } from '../components/common/Dialog'
import { EmptyState } from '../components/common/EmptyState'
import { MaskedNumberInput } from '../components/common/MaskedNumberInput'
import { MaskedValue } from '../components/common/MaskedValue'
import { TradingBehaviorPanel } from '../components/journal/TradingBehaviorPanel'
import { ClearAllLedgerModal } from '../components/modals/ClearAllLedgerModal'
import { ActivitiesExplorerPanel } from '../components/v19/ActivitiesExplorerPanel'
import { useAppStore } from '../stores/useAppStore'

export type JournalSubView = 'activities' | 'journals' | 'behavior'

export function JournalView({
  viewScope,
  groupScopeKey,
  initialSubView = 'activities'
}: ViewSlotProps & { initialSubView?: JournalSubView }) {
  const { t } = useTranslation('journal')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const strategyPresets = [
    t('strategy.core'), t('strategy.grid'), t('strategy.dca'),
    t('strategy.earnings'), t('strategy.value'), t('strategy.takeProfit')
  ]
  const emotionPresets = [
    t('emotion.calm'), t('emotion.cautious'), t('emotion.panic'),
    t('emotion.fomo'), t('emotion.stopLoss')
  ]
  const journals = useAppStore((s) => s.journals)
  const assets = useAppStore((s) => s.assets)
  const quotes = useAppStore((s) => s.quotes)
  const positions = useAppStore((s) => s.positions)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const loadJournalsData = useAppStore((s) => s.loadJournalsData)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const pushToast = useAppStore((s) => s.pushToast)

  const [subView, setSubView] = useState<JournalSubView>(initialSubView)
  const [events, setEvents] = useState<LedgerEventWithEntries[]>([])
  const [loading, setLoading] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [strategyFilter, setStrategyFilter] = useState('')
  const [emotionFilter, setEmotionFilter] = useState('')

  // Reflection editor modal state
  const [editorOpen, setEditorOpen] = useState(false)
  const [clearModalOpen, setClearModalOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [editEventId, setEditEventId] = useState('')
  const [thesis, setThesis] = useState('')
  const [strategyTag, setStrategyTag] = useState('')
  const [emotionTag, setEmotionTag] = useState('')
  const [targetPriceText, setTargetPriceText] = useState('')
  const [stopLossText, setStopLossText] = useState('')
  const [reviewNotes, setReviewNotes] = useState('')

  const refreshData = useCallback(async () => {
    setLoading(true)
    try {
      await Promise.all([
        loadJournalsData(),
        runEpochGuarded(
          (api) => api.listEvents({ limit: 200 }),
          (list) => setEvents(list)
        )
      ])
    } finally {
      setLoading(false)
    }
  }, [loadJournalsData, runEpochGuarded])

  useEffect(() => setFormError(null), [locale])

  useEffect(() => {
    void refreshData()
  }, [refreshData, viewScope, groupScopeKey])

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets])
  const quoteMap = useMemo(() => new Map(quotes.map((q) => [q.assetId, q])), [quotes])
  const positionMap = useMemo(() => new Map(positions.map((p) => [p.assetId, p])), [positions])
  const eventMap = useMemo(() => new Map(events.map((e) => [e.event.id, e])), [events])

  const strategyTags = useMemo(() => {
    const set = new Set<string>()
    for (const j of journals) {
      if (j.strategyTag) set.add(j.strategyTag)
    }
    return Array.from(set).sort()
  }, [journals])

  const emotionTags = useMemo(() => {
    const set = new Set<string>()
    for (const j of journals) {
      if (j.emotionTag) set.add(j.emotionTag)
    }
    return Array.from(set).sort()
  }, [journals])

  const tradeEvents = useMemo(
    () =>
      events.filter((e) =>
        ['BUY', 'SELL', 'DRIP', 'FUND_SUBSCRIBE_PENDING', 'FUND_SUBSCRIBE_CONFIRM'].includes(
          e.event.eventType
        )
      ),
    [events]
  )

  const filteredJournals = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    return journals.filter((j) => {
      if (strategyFilter && j.strategyTag !== strategyFilter) return false
      if (emotionFilter && j.emotionTag !== emotionFilter) return false
      if (!q) return true
      // Invariant: Read linked asset/account/event metadata directly from joined eventSummary first
      const ev = eventMap.get(j.eventId)
      const posEntry = ev?.positionEntries[0]
      const asset = posEntry ? assetMap.get(posEntry.assetId) : undefined
      const haystack = [
        j.thesis,
        j.reviewNotes ?? '',
        j.strategyTag ?? '',
        j.emotionTag ?? '',
        j.eventSummary?.assetSymbol ?? asset?.symbol ?? '',
        j.eventSummary?.assetName ?? asset?.name ?? '',
        j.eventSummary?.accountName ?? ''
      ]
        .map(ledgerText)
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [journals, strategyFilter, emotionFilter, searchText, eventMap, assetMap, ledgerText])

  const openEditorForJournal = (j?: TradeJournalRecord) => {
    setFormError(null)
    if (j) {
      setEditEventId(j.eventId)
      setThesis(j.thesis)
      setStrategyTag(j.strategyTag ?? '')
      setEmotionTag(j.emotionTag ?? '')
      setTargetPriceText(j.targetPriceScaled ? fromScaledPrice(j.targetPriceScaled) : '')
      setStopLossText(j.stopLossPriceScaled ? fromScaledPrice(j.stopLossPriceScaled) : '')
      setReviewNotes(j.reviewNotes ?? '')
    } else {
      const existingEventIds = new Set(journals.map((item) => item.eventId))
      const firstUnjournaled = tradeEvents.find((e) => !existingEventIds.has(e.event.id)) ?? tradeEvents[0]
      setEditEventId(firstUnjournaled?.event.id ?? '')
      setThesis('')
      setStrategyTag('')
      setEmotionTag('')
      setTargetPriceText('')
      setStopLossText('')
      setReviewNotes('')
    }
    setEditorOpen(true)
  }

  const handleSaveJournal = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    if (!editEventId) {
      setFormError(t('validation.event'))
      return
    }
    if (!thesis.trim()) {
      setFormError(t('validation.thesis'))
      return
    }

    setSaving(true)
    try {
      const targetPriceScaled = targetPriceText.trim() ? toScaledPrice(targetPriceText) : null
      const stopLossPriceScaled = stopLossText.trim() ? toScaledPrice(stopLossText) : null

      const res = await runEpochGuarded(
        (api) =>
          api.upsertJournal({
            eventId: editEventId,
            thesis: thesis.trim(),
            strategyTag: strategyTag.trim() || null,
            emotionTag: emotionTag.trim() || null,
            targetPriceScaled,
            stopLossPriceScaled,
            reviewNotes: reviewNotes.trim() || null
          }),
        () => {
          pushToast({ tone: 'ok', title: t('saved') })
        }
      )
      if (!res) return
      if (!res.ok) {
        setFormError(ipcErrorText(res.error, locale))
        return
      }
      await loadJournalsData()
      setEditorOpen(false)
    } catch (err) {
      // Hardening: NEVER display raw err.message beside masked inputs
      setFormError(
        err instanceof MoneyMathError
          ? formatMoneyErrorLocalized(err.code, t('entry.targetStop'), locale)
          : t('validation.price')
      )
    } finally {
      setSaving(false)
    }
  }

  const editingEvent = editEventId ? eventMap.get(editEventId) : undefined
  const editingPosEntry = editingEvent?.positionEntries[0]
  const editingCurrency = editingPosEntry?.currency ??
    journals.find((j) => j.eventId === editEventId)?.eventSummary?.currency ?? 'CNY'

  return (
    <div className="fv-page-container flex flex-col gap-5 px-4 py-5 lg:px-6 2xl:px-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="m-0 text-[20px] font-semibold tracking-[-0.02em]" style={{ color: 'var(--ink-primary)' }}>
            {t('title')}
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('description')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="journal-clear-all-btn"
            onClick={() => setClearModalOpen(true)}
            className="fv-btn"
            style={{ color: 'var(--status-danger)' }}
          >
            <Trash2 size={13} strokeWidth={1.85} />
            <span>{t('v1:r7.ledger.clearAllBtn')}</span>
          </button>
          <button type="button" disabled={loading} onClick={() => void refreshData()} className="fv-btn">
            <RefreshCw size={13} strokeWidth={1.75} className={loading ? 'fv-spin' : ''} />
            <span>{t('refresh')}</span>
          </button>
          <button
            type="button"
            disabled={tradeEvents.length === 0}
            onClick={() => openEditorForJournal()}
            className="fv-btn fv-btn-primary"
          >
            <Plus size={14} strokeWidth={2} />
            <span>{t('newEntry')}</span>
          </button>
        </div>
      </div>

      {/* Sub-view Toggle: Ledger Activities (100k Virtualized) | Trade Journals | Behavior Review */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label={t('title')}
          className="fv-segmented"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subView === 'activities'}
            data-active={subView === 'activities' ? 'true' : 'false'}
            data-journal-tab="activities"
            onClick={() => setSubView('activities')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
          >
            <ListOrdered size={13.5} strokeWidth={1.8} />
            <span>{t('v1:journal.ledgerTab')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={subView === 'journals'}
            data-active={subView === 'journals' ? 'true' : 'false'}
            data-journal-tab="journals"
            onClick={() => setSubView('journals')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
          >
            <BookOpen size={13.5} strokeWidth={1.8} />
            <span>{t('behavior.tabJournals')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={subView === 'behavior'}
            data-active={subView === 'behavior' ? 'true' : 'false'}
            data-journal-tab="behavior"
            onClick={() => setSubView('behavior')}
            className="fv-segmented-btn !h-7 !px-3 !text-[12.5px]"
          >
            <BarChart3 size={13.5} strokeWidth={1.8} />
            <span>{t('behavior.tabBehavior')}</span>
          </button>
        </div>
      </div>

      {subView === 'activities' ? (
        <ActivitiesExplorerPanel />
      ) : subView === 'behavior' ? (
        <TradingBehaviorPanel viewScope={viewScope} groupScopeKey={groupScopeKey} />
      ) : (
        <>
          {/* Filter Bar */}
          <div className="fv-panel flex flex-wrap items-center gap-2.5 p-3.5">
        <div className="relative min-w-[220px] flex-1">
          <Search
            size={13.5}
            strokeWidth={1.75}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
            style={{ color: 'var(--ink-muted)' }}
          />
          <input
            type="search"
            aria-label={t('filter.search')}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder={t('filter.hint')}
            className="fv-input w-full !pl-8"
          />
        </div>

        <select
          aria-label={t('filter.strategy')}
          value={strategyFilter ? strategyTags.indexOf(strategyFilter) : ''}
          onChange={(e) => setStrategyFilter(strategyTags[e.target.selectedIndex - 1] ?? '')}
          className="fv-select min-w-[140px]"
        >
          <option value="">{t('filter.allStrategies')}</option>
          {strategyTags.map((tag, index) => (
            <option key={tag} value={index}>
              {ledgerText(tag)}
            </option>
          ))}
        </select>

        <select
          aria-label={t('filter.emotion')}
          value={emotionFilter ? emotionTags.indexOf(emotionFilter) : ''}
          onChange={(e) => setEmotionFilter(emotionTags[e.target.selectedIndex - 1] ?? '')}
          className="fv-select min-w-[140px]"
        >
          <option value="">{t('filter.allEmotions')}</option>
          {emotionTags.map((tag, index) => (
            <option key={tag} value={index}>
              {ledgerText(tag)}
            </option>
          ))}
        </select>

        {searchText || strategyFilter || emotionFilter ? (
          <button
            type="button"
            onClick={() => {
              setSearchText('')
              setStrategyFilter('')
              setEmotionFilter('')
            }}
            className="fv-btn fv-btn-ghost"
          >
            {t('filter.clear')}
          </button>
        ) : null}
      </div>

      {/* Journals Timeline */}
      {filteredJournals.length === 0 ? (
        <EmptyState
          icon={<BookOpen size={19} strokeWidth={1.75} />}
          title={journals.length === 0 ? t('empty.title') : t('empty.noMatch')}
          description={
            journals.length === 0
              ? t('empty.hint')
              : t('empty.noMatchHint')
          }
          action={
            journals.length === 0 && tradeEvents.length > 0 ? (
              <button type="button" onClick={() => openEditorForJournal()} className="fv-btn fv-btn-primary">
                <Plus size={13} strokeWidth={2} />
                <span>{t('empty.create')}</span>
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          {filteredJournals.map((j) => {
            // Invariant: Prefer SQL-joined eventSummary so journals past the latest 200 events never lose metadata
            const summary = j.eventSummary ?? null
            const ev = eventMap.get(j.eventId)
            const posEntry = ev?.positionEntries[0]
            const linkedAssetId = summary?.assetId ?? posEntry?.assetId ?? null
            const asset = linkedAssetId ? assetMap.get(linkedAssetId) : undefined
            const quote = linkedAssetId ? quoteMap.get(linkedAssetId) : undefined
            const livePos = linkedAssetId ? positionMap.get(linkedAssetId) : undefined

            const eventType = summary?.eventType ?? ev?.event.eventType ?? 'TRADE'
            const eventDate = summary?.eventDate ?? ev?.event.eventDate ?? null
            const displaySymbol = summary?.assetSymbol ?? asset?.symbol ?? null
            const displayAssetName = summary?.assetName ?? asset?.name ?? null
            const entryCurrency = summary?.currency ?? posEntry?.currency ?? asset?.currency ?? 'CNY'
            const entryPriceScaled = summary?.unitPriceScaled ?? posEntry?.unitPriceScaled ?? 0
            const grossAmountMinor = summary?.grossAmountMinor ?? posEntry?.grossAmountMinor ?? null

            const currentPriceScaled =
              quote?.manualOverridePriceScaled ??
              quote?.officialPriceScaled ??
              livePos?.marketPriceScaled ??
              null

            const deltaRatio =
              entryPriceScaled > 0 && currentPriceScaled !== null
                ? (currentPriceScaled - entryPriceScaled) / entryPriceScaled
                : null
            const isSell = eventType === 'SELL'
            const outcomePositive =
              deltaRatio !== null ? (isSell ? deltaRatio < 0 : deltaRatio >= 0) : null

            return (
              <article key={j.id} className="fv-panel p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={isSell ? 'warn' : 'accent'}>
                      {eventType === 'TRADE' ? t('trade') : t(`holdings:event.${eventType}`)}
                    </Badge>
                    <span className="font-mono-num text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {displaySymbol
                        ? `${displaySymbol}${displayAssetName ? ` · ${ledgerText(displayAssetName)}` : ''}`
                        : j.eventId}
                    </span>
                    {eventDate ? (
                      <span className="font-mono-num text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                        {formatDate(locale, eventDate)}
                      </span>
                    ) : null}
                    {summary?.accountName ? (
                      <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        · <MaskedValue value={ledgerText(summary.accountName)} />
                      </span>
                    ) : null}
                    {j.strategyTag ? (
                      <Badge tone="neutral">
                        <Tag size={10.5} strokeWidth={1.75} />
                        {ledgerText(j.strategyTag)}
                      </Badge>
                    ) : null}
                    {j.emotionTag ? (
                      <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                        style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}
                      >
                        {ledgerText(j.emotionTag)}
                      </span>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    onClick={() => openEditorForJournal(j)}
                    className="fv-btn !h-7 !px-2.5 !text-[12px]"
                  >
                    <Edit3 size={12.5} strokeWidth={1.75} />
                    <span>{t('entry.edit')}</span>
                  </button>
                </div>

                {/* Live Entry vs Current Price Strip */}
                <div
                  className="mt-3.5 grid grid-cols-2 gap-3 rounded-[8px] border px-4 py-3 text-[12px] sm:grid-cols-5"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('entry.price')}
                    </div>
                    <div className="mt-0.5 font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {entryPriceScaled > 0 ? (
                        <MaskedValue
                          value={formatPrice(locale, entryPriceScaled, entryCurrency, 2)}
                        />
                      ) : (
                        '-'
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('entry.latest')}
                    </div>
                    <div className="mt-0.5 font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {currentPriceScaled !== null ? (
                        <MaskedValue
                          value={formatPrice(locale, currentPriceScaled, entryCurrency, 2)}
                        />
                      ) : (
                        t('entry.noQuote')
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('entry.change')}
                    </div>
                    <div
                      className={`mt-0.5 inline-flex items-center gap-1 font-mono-num font-semibold ${
                        outcomePositive === null
                          ? ''
                          : deltaRatio! >= 0
                            ? 'fv-pnl-up'
                            : 'fv-pnl-down'
                      }`}
                    >
                      {deltaRatio !== null ? (
                        <>
                          {deltaRatio >= 0 ? (
                            <TrendingUp size={12.5} strokeWidth={1.85} />
                          ) : (
                            <TrendingDown size={12.5} strokeWidth={1.85} />
                          )}
                          <span>
                            {deltaRatio >= 0 ? '+' : ''}
                            {formatPercent(locale, deltaRatio)}
                          </span>
                        </>
                      ) : (
                        <span style={{ color: 'var(--ink-muted)' }}>-</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('entry.targetStop')}
                    </div>
                    <div className="mt-0.5 font-mono-num" style={{ color: 'var(--ink-secondary)' }}>
                      {j.targetPriceScaled ? (
                        <MaskedValue
                          value={formatPrice(locale, j.targetPriceScaled, entryCurrency, 2)}
                        />
                      ) : (
                        '-'
                      )}{' '}
                      /{' '}
                      {j.stopLossPriceScaled ? (
                        <MaskedValue
                          value={formatPrice(locale, j.stopLossPriceScaled, entryCurrency, 2)}
                        />
                      ) : (
                        '-'
                      )}
                    </div>
                  </div>
                  <div className="sm:text-right">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('entry.amount')}
                    </div>
                    <div className="mt-0.5 font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {grossAmountMinor !== null ? (
                        <MaskedValue value={formatMoney(locale, grossAmountMinor, entryCurrency)} />
                      ) : (
                        '-'
                      )}
                    </div>
                  </div>
                </div>

                {/* Thesis & Reflection */}
                <div className="mt-3.5 space-y-2.5 text-[13px] leading-[1.65]">
                  <div>
                    <span className="font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                      {t('entry.thesis')}{' '}
                    </span>
                    <span style={{ color: 'var(--ink-primary)' }}>
                      <MaskedValue value={ledgerText(j.thesis)} />
                    </span>
                  </div>
                  {j.reviewNotes ? (
                    <div
                      className="rounded-[8px] border px-3.5 py-2.5"
                      style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                    >
                      <span className="font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                        {t('entry.review')}{' '}
                      </span>
                      <span style={{ color: 'var(--ink-primary)' }}>
                        <MaskedValue value={ledgerText(j.reviewNotes)} />
                      </span>
                      {j.reviewedAt ? (
                        <span className="ml-2 font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          ({formatDate(locale, j.reviewedAt.slice(0, 10))})
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </article>
            )
          })}
        </div>
      )}
        </>
      )}

      {/* Reflection Editor Dialog */}
      <Dialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={t('editor.title')}
        description={t('editor.description')}
        widthClass="max-w-[580px]"
        footer={
          <>
            <button type="button" onClick={() => setEditorOpen(false)} className="fv-btn fv-btn-ghost">
              {t('editor.cancel')}
            </button>
            <button
              type="submit"
              form="journal-editor-form"
              disabled={saving}
              className="fv-btn fv-btn-primary"
            >
              {saving ? t('editor.saving') : t('editor.save')}
            </button>
          </>
        }
      >
        {formError ? (
          <div
            role="alert"
            className="mb-3 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            {formError}
          </div>
        ) : null}

        <form id="journal-editor-form" onSubmit={(e) => void handleSaveJournal(e)} className="space-y-3.5">
          <div className="flex flex-col gap-1">
            <label htmlFor="jn-event" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('editor.trade')}
            </label>
            <select
              id="jn-event"
              required
              value={editEventId}
              onChange={(e) => setEditEventId(e.target.value)}
              className="fv-select"
            >
              <option value="">{t('editor.selectTrade')}</option>
              {tradeEvents.map((ev) => {
                const pe = ev.positionEntries[0]
                const asset = pe ? assetMap.get(pe.assetId) : undefined
                return (
                  <option key={ev.event.id} value={ev.event.id}>
                    {formatDate(locale, ev.event.eventDate)} · {t(`holdings:event.${ev.event.eventType}`)} · {asset ? `${asset.symbol} ${ledgerText(asset.name)}` : ev.event.id}
                  </option>
                )
              })}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="jn-thesis" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('editor.rationale')}
            </label>
            {privacyBlur ? (
              <div
                data-privacy-masked="true"
                className="rounded-[6px] border px-3 py-2.5 font-mono-num text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-muted)'
                }}
                aria-label={t('shell:privacy.hidden')}
              >
                ••••••
              </div>
            ) : (
              <textarea
                id="jn-thesis"
                required
                rows={3}
                value={ledgerText(thesis)}
                onChange={(e) => setThesis(e.target.value)}
                placeholder={t('editor.rationaleHint')}
                className="fv-input !h-auto py-2"
              />
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="jn-strategy" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('editor.strategy')}
              </label>
              <input
                id="jn-strategy"
                list="strategy-presets-list"
                value={ledgerText(strategyTag)}
                onChange={(e) => setStrategyTag(e.target.value)}
                placeholder={t('editor.strategyHint')}
                className="fv-input"
              />
              <datalist id="strategy-presets-list">
                {strategyPresets.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="jn-emotion" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('editor.emotion')}
              </label>
              <input
                id="jn-emotion"
                list="emotion-presets-list"
                value={ledgerText(emotionTag)}
                onChange={(e) => setEmotionTag(e.target.value)}
                placeholder={t('editor.emotionHint')}
                className="fv-input"
              />
              <datalist id="emotion-presets-list">
                {emotionPresets.map((em) => (
                  <option key={em} value={em} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <MaskedNumberInput
              label={t('editor.target')}
              prefix={editingCurrency}
              value={targetPriceText}
              onChange={setTargetPriceText}
            />
            <MaskedNumberInput
              label={t('editor.stop')}
              prefix={editingCurrency}
              value={stopLossText}
              onChange={setStopLossText}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="jn-review" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('editor.review')}
            </label>
            {privacyBlur ? (
              <div
                data-privacy-masked="true"
                className="rounded-[6px] border px-3 py-2.5 font-mono-num text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-muted)'
                }}
                aria-label={t('shell:privacy.hidden')}
              >
                ••••••
              </div>
            ) : (
              <textarea
                id="jn-review"
                rows={3}
                value={ledgerText(reviewNotes)}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder={t('editor.reviewHint')}
                className="fv-input !h-auto py-2"
              />
            )}
          </div>
        </form>
      </Dialog>

      <ClearAllLedgerModal
        open={clearModalOpen}
        onClose={() => setClearModalOpen(false)}
        onCleared={() => void refreshData()}
        eventCountHint={events.length}
      />
    </div>
  )
}
