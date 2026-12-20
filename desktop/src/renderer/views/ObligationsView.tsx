import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '../i18n/ipcErrorText'
import { formatDate, formatMoney } from '@shared/i18n/runtime'
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  CalendarCheck2,
  CheckCircle2,
  CreditCard,
  Edit3,
  History,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  StickyNote,
  Wallet,
  X
} from 'lucide-react'
import type {
  CardStatementRecord,
  CurrencyCode,
  ObligationInstanceRecord,
  RecurringObligationKind,
  RepaymentPaymentRecord,
  StatementRemainingInfo
} from '@shared/types/domain'
import {
  computeAutoDebitCheckStatus,
  filterActiveDeduplicatedPayments,
  getTodayIsoInTimezone,
  resolveFxRateMicros
} from '@shared/engine/obligations'
import { convertMinorCurrency, fromFxMicros } from '@shared/engine/money'
import type { ViewSlotProps } from '../App'
import { Badge, type BadgeTone } from '../components/common/Badge'
import { EmptyState } from '../components/common/EmptyState'
import { MaskedValue } from '../components/common/MaskedValue'
import { IncomeCalendarPanel } from '../components/income/IncomeCalendarPanel'
import {
  CC_DUE_DISMISSED_EVENT,
  buildCardDueDismissKey,
  computeCardDueReminderItems,
  filterVisibleDueReminderItems,
  loadDismissedCardDueKeys,
  persistDismissedCardDueKeys
} from '../components/modals/creditCardUiHelpers'
import { GoalsAndLimitsPanel } from '../components/v19/GoalsAndLimitsPanel'
import { useAppStore } from '../stores/useAppStore'

type ObligationsTopTab = 'bills' | 'income' | 'goals'
type CardSectionTab = 'statements' | 'cards' | 'payments'
type RecurringSectionTab = 'instances' | 'templates'

const RECURRING_KIND_TONE: Record<RecurringObligationKind, BadgeTone> = {
  other_mandatory: 'warn',
  dca: 'accent',
  fixed_maturity: 'ok'
}

const STATEMENT_STATUS_TONE: Record<CardStatementRecord['status'], BadgeTone> = {
  open: 'neutral',
  billed: 'accent',
  partial: 'warn',
  paid: 'ok',
  overdue: 'danger'
}

const INSTANCE_STATUS_TONE: Record<ObligationInstanceRecord['status'], BadgeTone> = {
  upcoming: 'neutral',
  due: 'warn',
  partial: 'warn',
  paid: 'ok',
  overdue: 'danger',
  skipped: 'neutral'
}

const ROW_ACCENT_BTN_STYLE = {
  backgroundColor: 'var(--accent-soft)',
  borderColor: 'var(--accent-border)',
  color: 'var(--accent)'
} as const

export function ObligationsView({
  displayCurrency,
  initialCardTab = 'statements'
}: ViewSlotProps & { initialCardTab?: CardSectionTab }) {
  const { t } = useTranslation('obligations')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const accounts = useAppStore((s) => s.accounts)
  const cards = useAppStore((s) => s.cards)
  const statements = useAppStore((s) => s.statements)
  const recurringObligations = useAppStore((s) => s.recurringObligations)
  const obligationInstances = useAppStore((s) => s.obligationInstances)
  const cashMetrics = useAppStore((s) => s.cashMetrics)
  const fxRates = useAppStore((s) => s.fxRates)
  const settings = useAppStore((s) => s.settings)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const openModal = useAppStore((s) => s.openModal)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadObligationsData = useAppStore((s) => s.loadObligationsData)
  const loadHoldingsData = useAppStore((s) => s.loadHoldingsData)
  const loadOverview = useAppStore((s) => s.loadOverview)
  const pushToast = useAppStore((s) => s.pushToast)
  const pendingViewTab = useAppStore((s) => s.pendingViewTab)
  const consumePendingViewTab = useAppStore((s) => s.consumePendingViewTab)

  const [topTab, setTopTab] = useState<ObligationsTopTab>(() => {
    if (pendingViewTab?.view === 'obligations') {
      if (pendingViewTab.tab === 'goals') return 'goals'
      if (pendingViewTab.tab === 'income') return 'income'
      if (pendingViewTab.tab === 'bills' || pendingViewTab.tab === 'overview') return 'bills'
    }
    return 'bills'
  })

  useEffect(() => {
    if (pendingViewTab?.view !== 'obligations') return
    if (pendingViewTab.tab === 'goals') setTopTab('goals')
    else if (pendingViewTab.tab === 'income') setTopTab('income')
    else if (pendingViewTab.tab === 'bills' || pendingViewTab.tab === 'overview') setTopTab('bills')
    consumePendingViewTab()
  }, [consumePendingViewTab, pendingViewTab])
  const [cardTab, setCardTab] = useState<CardSectionTab>(initialCardTab)
  const [recurringTab, setRecurringTab] = useState<RecurringSectionTab>('instances')
  const [statementsRemaining, setStatementsRemaining] = useState<StatementRemainingInfo[]>([])
  const [payments, setPayments] = useState<RepaymentPaymentRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const baseCurrency = settings?.baseCurrency ?? 'CNY'
  const todayIso = useMemo(() => getTodayIsoInTimezone(new Date(), 'Asia/Shanghai'), [])

  // Invariant: Fetch authoritative statement remaining allocations directly from Main/SQLite (NEVER pass [] allocations!)
  const fetchAuthoritativeDetails = useCallback(async () => {
    await Promise.all([
      runEpochGuarded(
        (api) => api.listStatementsWithRemaining({ asOfDate: todayIso }),
        (rows) => setStatementsRemaining(rows)
      ),
      runEpochGuarded(
        (api) => api.listRepaymentPayments(),
        (list) => setPayments(list)
      )
    ])
  }, [runEpochGuarded, todayIso])

  const refreshAll = useCallback(async () => {
    setLoading(true)
    try {
      await Promise.all([loadObligationsData(), fetchAuthoritativeDetails()])
    } finally {
      setLoading(false)
    }
  }, [loadObligationsData, fetchAuthoritativeDetails])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
  const cardMap = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])
  const rawStatementMap = useMemo(() => new Map(statements.map((s) => [s.id, s])), [statements])
  const obligationMap = useMemo(
    () => new Map(recurringObligations.map((o) => [o.id, o])),
    [recurringObligations]
  )
  const shortfallByAcctCurrency = useMemo(() => {
    const map = new Map<string, number>()
    for (const sf of cashMetrics?.accountShortfalls ?? []) {
      map.set(`${sf.accountId}:${sf.currency}`, sf.shortfallMinor)
    }
    return map
  }, [cashMetrics])

  // Fallback paid map ONLY if backend hasn't populated inst.remainingMinor yet
  const paidByInstanceIdFallback = useMemo(() => {
    const map = new Map<string, number>()
    for (const p of filterActiveDeduplicatedPayments(payments)) {
      if (p.targetKind === 'obligation_instance' && p.obligationInstanceId) {
        map.set(p.obligationInstanceId, (map.get(p.obligationInstanceId) ?? 0) + p.billOffsetMinor)
      }
    }
    return map
  }, [payments])

  const fxMap = useMemo(() => {
    const map: Record<string, number> = {}
    for (const fx of fxRates) {
      map[fx.pair] = fx.manualOverrideMicros ?? fx.rateMicros
    }
    return map
  }, [fxRates])

  // Invariant: Never display fake 1:1 parity when spot FX to displayCurrency is missing
  const displayFxRate = useMemo(
    () => resolveFxRateMicros(baseCurrency, displayCurrency, fxMap),
    [baseCurrency, displayCurrency, fxMap]
  )
  const displayFxMissing = baseCurrency !== displayCurrency && displayFxRate === null
  const effectiveKpiCurrency: CurrencyCode = displayFxMissing ? baseCurrency : displayCurrency

  const formatBaseInKpiCurrency = useCallback(
    (baseMinor: number): string => {
      if (displayFxMissing || baseCurrency === effectiveKpiCurrency) {
        return formatMoney(locale, baseMinor, baseCurrency)
      }
      const converted = convertMinorCurrency(baseMinor, baseCurrency, effectiveKpiCurrency, displayFxRate!)
      return formatMoney(locale, converted, effectiveKpiCurrency)
    },
    [baseCurrency, displayFxMissing, displayFxRate, effectiveKpiCurrency, locale]
  )

  const cardDebtAggregation = useMemo(() => {
    let totalInKpiMinor = 0
    const missingDebtFx: CurrencyCode[] = []
    for (const st of statementsRemaining) {
      if (st.remainingMinor <= 0) continue
      if (st.currency === effectiveKpiCurrency) {
        totalInKpiMinor += st.remainingMinor
      } else {
        const rate = resolveFxRateMicros(st.currency, effectiveKpiCurrency, fxMap)
        if (rate === null) {
          if (!missingDebtFx.includes(st.currency)) missingDebtFx.push(st.currency)
        } else {
          totalInKpiMinor += convertMinorCurrency(st.remainingMinor, st.currency, effectiveKpiCurrency, rate)
        }
      }
    }
    return { totalInKpiMinor, missingDebtFx }
  }, [statementsRemaining, effectiveKpiCurrency, fxMap])

  const handleReversePayment = async (paymentId: string) => {
    setBusyId(paymentId)
    try {
      const res = await runEpochGuarded(
        (api) => api.reverseRepayment({ paymentId, note: t('payment.reversalNote') }),
        () => {
          pushToast({ tone: 'ok', title: t('payment.reversedToast') })
        }
      )
      if (res && !res.ok) {
        pushToast({ tone: 'danger', title: t('payment.reversalFailed'), description: ipcErrorText(res.error, locale) })
        return
      }
      await Promise.all([refreshAll(), loadHoldingsData(), loadOverview()])
    } finally {
      setBusyId(null)
    }
  }

  const handleUpdateInstanceStatus = async (
    instanceId: string,
    status: ObligationInstanceRecord['status'],
    successTitle: string
  ) => {
    setBusyId(instanceId)
    try {
      const res = await runEpochGuarded(
        (api) => api.updateObligationInstance({ instanceId, status }),
        () => {
          pushToast({ tone: 'ok', title: successTitle })
        }
      )
      if (res && !res.ok) {
        pushToast({ tone: 'danger', title: t('recurring.updateError'), description: ipcErrorText(res.error, locale) })
        return
      }
      await refreshAll()
    } finally {
      setBusyId(null)
    }
  }

  const shortfalls = cashMetrics?.accountShortfalls ?? []
  const missingCashFx = cashMetrics?.missingFxCurrencies ?? []

  const cardReminderItems = useMemo(
    () =>
      computeCardDueReminderItems({
        cards,
        statements,
        statementsRemaining,
        todayIso
      }),
    [cards, statements, statementsRemaining, todayIso]
  )

  const cardReminderById = useMemo(
    () => new Map(cardReminderItems.map((item) => [item.card.id, item])),
    [cardReminderItems]
  )

  const creditCardFeatureEnabled = settings?.creditCardFeatureEnabled ?? true
  const creditCardRemindersEnabled =
    creditCardFeatureEnabled && (settings?.creditCardRemindersEnabled ?? true)

  const [dismissedCardDueKeys, setDismissedCardDueKeys] = useState<Set<string>>(() =>
    loadDismissedCardDueKeys()
  )
  useEffect(() => {
    const syncDismissed = () => setDismissedCardDueKeys(loadDismissedCardDueKeys())
    if (typeof window === 'undefined') return
    window.addEventListener(CC_DUE_DISMISSED_EVENT, syncDismissed)
    return () => window.removeEventListener(CC_DUE_DISMISSED_EVENT, syncDismissed)
  }, [])

  const dueSoonCards = useMemo(() => {
    if (!creditCardRemindersEnabled) return []
    const eligible = cardReminderItems.filter(
      (item) => item.hasOverdueStatement || item.isDueWithinWindow
    )
    return filterVisibleDueReminderItems(eligible, dismissedCardDueKeys)
  }, [cardReminderItems, creditCardRemindersEnabled, dismissedCardDueKeys])

  const handleDismissObligationsCardBanner = () => {
    const keys = dueSoonCards.map((item) =>
      buildCardDueDismissKey(item.card.id, item.cycle.dueDate)
    )
    setDismissedCardDueKeys(persistDismissedCardDueKeys(keys))
  }

  const formatDueCountdownBadge = (item: (typeof cardReminderItems)[number]): {
    tone: BadgeTone
    label: string
  } => {
    if (item.hasOverdueStatement) {
      return { tone: 'danger', label: t('v1:r72.creditCard.dueOverdueBadge') }
    }
    if (item.isCyclePaid) {
      return { tone: 'ok', label: t('v1:r72.creditCard.duePaidBadge') }
    }
    if (item.cycle.daysUntilDue === 0) {
      return { tone: 'danger', label: t('v1:r72.creditCard.dueTodayBadge') }
    }
    if (item.cycle.daysUntilDue <= item.maxRemindDay) {
      return {
        tone: 'warn',
        label: t('v1:r72.creditCard.dueInDaysBadge', { days: item.cycle.daysUntilDue })
      }
    }
    return {
      tone: 'neutral',
      label: t('v1:r72.creditCard.dueInDaysBadge', { days: item.cycle.daysUntilDue })
    }
  }

  return (
    <div className="fv-page-container flex flex-col gap-5 px-4 py-5 lg:px-6 2xl:px-8">
      {/* Top-Level Segmented View Switcher (Obligations vs Income Calendar & YoC) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="m-0 text-[20px] font-semibold tracking-[-0.02em]" style={{ color: 'var(--ink-primary)' }}>
              {topTab === 'bills'
                ? t('bills')
                : topTab === 'income'
                  ? t('income')
                  : t('goals', { defaultValue: 'Goals, Limits & SIP' })}
            </h1>
            <div
              role="tablist"
              aria-label={t('tabs')}
              className="fv-segmented"
            >
              <button
                type="button"
                role="tab"
                data-testid="obligations-bills-tab"
                aria-selected={topTab === 'bills'}
                data-active={topTab === 'bills' ? 'true' : 'false'}
                onClick={() => setTopTab('bills')}
                className="fv-segmented-btn"
              >
                {t('bills')}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="obligations-income-tab"
                aria-selected={topTab === 'income'}
                data-active={topTab === 'income' ? 'true' : 'false'}
                onClick={() => setTopTab('income')}
                className="fv-segmented-btn"
              >
                {t('income')}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="obligations-goals-tab"
                aria-selected={topTab === 'goals'}
                data-active={topTab === 'goals' ? 'true' : 'false'}
                onClick={() => setTopTab('goals')}
                className="fv-segmented-btn"
              >
                {t('goals', { defaultValue: 'Goals, Limits & SIP' })}
              </button>
            </div>
            {topTab === 'bills' && displayFxMissing ? (
              <Badge tone="warn">{t('missingRate', { base: baseCurrency, display: displayCurrency })}</Badge>
            ) : null}
            {topTab === 'bills' && missingCashFx.length > 0 ? (
              <Badge tone="warn">{t('missingFx', { currencies: missingCashFx.join(', ') })}</Badge>
            ) : null}
          </div>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {topTab === 'bills'
              ? t('billsHint', { currency: effectiveKpiCurrency })
              : topTab === 'income'
                ? t('incomeHint')
                : t('goalsHint', {
                    defaultValue:
                      'Plan wealth & FIRE milestones, track annual tax-advantaged contribution limits, and execute recurring SIP/DCA plans.'
                  })}
          </p>
        </div>

        {topTab === 'bills' ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void refreshAll()}
              className="fv-btn"
              title={t('refreshHint')}
            >
              <RefreshCw size={13} strokeWidth={1.75} className={loading ? 'fv-spin' : ''} />
              <span>{t('refresh')}</span>
            </button>
            <button
              type="button"
              onClick={() => openModal('repayment', { onCompleted: () => void fetchAuthoritativeDetails() })}
              className="fv-btn"
            >
              <Wallet size={13} strokeWidth={1.75} />
              <span>{t('repay')}</span>
            </button>
            {creditCardFeatureEnabled ? (
              <button
                type="button"
                data-testid="obligations-add-card-btn"
                onClick={() => openModal('credit_card', { tab: 'card' })}
                className="fv-btn fv-btn-primary"
              >
                <Plus size={14} strokeWidth={2} />
                <span>{t('add')}</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {topTab === 'income' ? (
        <IncomeCalendarPanel />
      ) : topTab === 'goals' ? (
        <GoalsAndLimitsPanel />
      ) : (
        <>

      {/* Round 7.2: Prominent In-App Credit Card Due-Date Reminder Banner (privacy-safe) */}
      {dueSoonCards.length > 0 ? (
        <section
          role="status"
          data-testid="obligations-cc-due-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3"
          style={{
            backgroundColor: dueSoonCards.some((c) => c.hasOverdueStatement || c.cycle.daysUntilDue === 0)
              ? 'var(--status-danger-soft)'
              : 'var(--status-warn-soft)',
            borderColor: dueSoonCards.some((c) => c.hasOverdueStatement || c.cycle.daysUntilDue === 0)
              ? 'var(--status-danger-border)'
              : 'var(--status-warn-border)'
          }}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <Bell
              size={15}
              strokeWidth={1.9}
              className="mt-0.5 shrink-0"
              style={{
                color: dueSoonCards.some((c) => c.hasOverdueStatement || c.cycle.daysUntilDue === 0)
                  ? 'var(--status-danger)'
                  : 'var(--status-warn)'
              }}
            />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('v1:r72.creditCard.dueBannerTitle', { count: dueSoonCards.length })}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px]">
                {dueSoonCards.map((item) => {
                  const countdown = formatDueCountdownBadge(item)
                  return (
                    <span
                      key={item.card.id}
                      data-testid={`obligations-due-pill-${item.card.id}`}
                      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-primary)'
                      }}
                    >
                      <span className="font-medium">
                        <MaskedValue value={ledgerText(item.card.cardName)} />
                      </span>
                      <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {formatDate(locale, item.cycle.dueDate)}
                      </span>
                      <Badge tone={countdown.tone}>{countdown.label}</Badge>
                    </span>
                  )
                })}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="obligations-due-banner-repay-btn"
              onClick={() =>
                openModal('quick_transaction', {
                  entryMode: 'credit_card',
                  accountId: dueSoonCards[0]?.card.accountId
                })
              }
              className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
            >
              <Wallet size={12} strokeWidth={1.9} />
              <span>{t('v1:r72.creditCard.dueBannerRepayBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="obligations-due-banner-cards-btn"
              onClick={() => setCardTab('cards')}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <CreditCard size={12} strokeWidth={1.9} />
              <span>{t('v1:r72.creditCard.dueBannerViewCardsBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="obligations-cc-due-dismiss-btn"
              onClick={handleDismissObligationsCardBanner}
              aria-label={t('v1:r72.creditCard.dismissBannerAria')}
              title={t('v1:r72.creditCard.dismissBannerTooltip')}
              className="fv-icon-btn !h-7 !w-7 shrink-0"
            >
              <X size={13} strokeWidth={2} />
            </button>
          </div>
        </section>
      ) : null}

      {/* Unified Hairline-Divided KPI Strip (Matches OverviewView architectural density) */}
      <section
        aria-label={t('summary.title')}
        className="fv-panel grid grid-cols-1 divide-y sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="px-5 py-4">
          <div className="text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('summary.cash')}
          </div>
          <div className="mt-1.5 font-mono-num text-[22px] font-semibold tracking-[-0.02em]" style={{ color: 'var(--ink-primary)' }}>
            {cashMetrics == null ? (
              <span style={{ color: 'var(--ink-muted)' }}>{t('summary.pending')}</span>
            ) : cashMetrics.obligationFxComplete === false ||
              (cashMetrics.missingObligationFxCurrencies?.length ?? 0) > 0 ||
              (cashMetrics.staleObligationFxCurrencies?.length ?? 0) > 0 ? (
              <span className="text-[15px]" style={{ color: 'var(--status-warn)' }}>
                {t('summary.fxPending')}
              </span>
            ) : (
              <MaskedValue
                value={formatBaseInKpiCurrency(
                  cashMetrics.personalRealInvestableBaseMinor ??
                    cashMetrics.familyRealInvestableBaseMinor
                )}
              />
            )}
          </div>
          <div className="mt-1.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('summary.window', { days: settings?.obligationReserveWindowDays ?? 30 })}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('summary.reserve')}
          </div>
          <div className="mt-1.5 font-mono-num text-[22px] font-semibold tracking-[-0.02em]" style={{ color: 'var(--ink-primary)' }}>
            {cashMetrics != null &&
            (cashMetrics.obligationFxComplete === false ||
              (cashMetrics.missingObligationFxCurrencies?.length ?? 0) > 0 ||
              (cashMetrics.staleObligationFxCurrencies?.length ?? 0) > 0) ? (
              <span className="text-[15px]" style={{ color: 'var(--status-warn)' }}>
                {t('summary.fxPending')}
              </span>
            ) : (
              <MaskedValue
                value={formatBaseInKpiCurrency(
                  cashMetrics?.mandatoryReservedBaseMinorNullable ??
                    cashMetrics?.totalMandatoryReservedBaseMinor ??
                    0
                )}
              />
            )}
          </div>
          <div className="mt-1.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('summary.reserveHint')}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="flex items-center justify-between gap-1 text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            <span>{t('summary.balance')}</span>
            {cardDebtAggregation.missingDebtFx.length > 0 ? (
              <Badge tone="warn">{t('summary.missingFx', { currencies: cardDebtAggregation.missingDebtFx.join('/') })}</Badge>
            ) : null}
          </div>
          <div className="mt-1.5 font-mono-num text-[22px] font-semibold tracking-[-0.02em]" style={{ color: 'var(--ink-primary)' }}>
            <MaskedValue value={formatMoney(locale, cardDebtAggregation.totalInKpiMinor, effectiveKpiCurrency)} />
          </div>
          <div className="mt-1.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('summary.balanceHint')}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('summary.shortfall')}
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span
              className="font-mono-num text-[22px] font-semibold tracking-[-0.02em]"
              style={{ color: shortfalls.length > 0 ? 'var(--status-danger)' : 'var(--status-ok)' }}
            >
              {shortfalls.length > 0 ? t('summary.accounts', { total: shortfalls.length }) : t('summary.covered')}
            </span>
          </div>
          <div className="mt-1.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('summary.shortfallHint')}
          </div>
        </div>
      </section>

      {/* Per-Account Cumulative Shortfall Alert Ribbon */}
      {shortfalls.length > 0 ? (
        <section
          aria-label={t('shortfall.title')}
          className="rounded-[8px] border p-4"
          style={{
            backgroundColor: 'var(--status-danger-soft)',
            borderColor: 'var(--status-danger-border)'
          }}
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle size={15} strokeWidth={1.9} style={{ color: 'var(--status-danger)' }} />
              <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--status-danger)' }}>
                {t('shortfall.hint')}
              </h2>
            </div>
            <Badge tone="danger">{t('shortfall.alerts', { total: shortfalls.length })}</Badge>
          </div>

          <div className="space-y-2">
            {shortfalls.map((sf) => {
              const acct = accountMap.get(sf.accountId)
              return (
                <div
                  key={`${sf.accountId}:${sf.currency}`}
                  className="rounded-[6px] border p-3"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--status-danger-border)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        <MaskedValue
                          value={acct ? `${ledgerText(acct.name)} (${ledgerText(acct.institution)})` : sf.accountId}
                        />
                      </span>
                      <Badge tone="neutral">{sf.currency}</Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-[12px] font-mono-num">
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        {t('shortfall.available')}{' '}<MaskedValue value={formatMoney(locale, sf.availableCashMinor, sf.currency)} />
                      </span>
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {t('shortfall.frozen')}{' '}<MaskedValue value={formatMoney(locale, sf.frozenCashMinor, sf.currency)} />
                      </span>
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        {t('shortfall.total')}{' '}<MaskedValue value={formatMoney(locale, sf.totalDueMinor, sf.currency)} />
                      </span>
                      <span className="font-semibold" style={{ color: 'var(--status-danger)' }}>
                        {t('shortfall.gap')}{' '}<MaskedValue value={formatMoney(locale, sf.shortfallMinor, sf.currency)} />
                      </span>
                    </div>
                  </div>

                  <div className="mt-2 flex flex-wrap gap-2">
                    {sf.items.map((item) => (
                      <span
                        key={`${item.targetKind}:${item.targetId}`}
                        className="inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 text-[11.5px]"
                        style={{
                          backgroundColor: item.isOverdue ? 'var(--status-danger-soft)' : 'var(--bg-subtle)',
                          borderColor: item.isOverdue ? 'var(--status-danger-border)' : 'var(--border-hairline)',
                          color: 'var(--ink-primary)'
                        }}
                      >
                        <span>{ledgerText(item.label)}</span>
                        <span className="font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                          {formatDate(locale, item.dueDate)}
                        </span>
                        <MaskedValue value={formatMoney(locale, item.remainingMinor, sf.currency)} />
                        {item.isOverdue ? <Badge tone="danger">{t('shortfall.overdue')}</Badge> : null}
                      </span>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      {/* Section A: 3-Layer Credit Cards (hidden cleanly when creditCardFeatureEnabled === false; data preserved) */}
      {creditCardFeatureEnabled ? (
      <section data-testid="obligations-credit-cards-section" className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
        >
          <div className="flex items-center gap-2">
            <CreditCard size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('cards.title')}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label={t('cards.tabs')}
              className="fv-segmented"
            >
              {(
                [
                  { id: 'statements', label: t('cards.statements', { total: statementsRemaining.length || statements.length }) },
                  { id: 'cards', label: t('cards.profiles', { total: cards.length }) },
                  { id: 'payments', label: t('cards.payments', { total: payments.length }) }
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={cardTab === tab.id}
                  data-active={cardTab === tab.id ? 'true' : 'false'}
                  onClick={() => setCardTab(tab.id)}
                  className="fv-segmented-btn"
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => openModal('credit_card', { tab: 'statement' })}
              className="fv-btn !h-7 !text-[12px]"
            >
              <Plus size={12} strokeWidth={2} />
              <span>{t('statement.add')}</span>
            </button>
          </div>
        </div>

        {cardTab === 'statements' ? (
          statementsRemaining.length === 0 ? (
            <div className="p-5">
              <EmptyState
                compact
                icon={<CreditCard size={18} strokeWidth={1.75} />}
                title={t('statement.empty')}
                description={t('statement.hint')}
                action={
                  <button
                    type="button"
                    onClick={() => openModal('credit_card', { tab: cards.length > 0 ? 'statement' : 'card' })}
                    className="fv-btn fv-btn-primary"
                  >
                    <Plus size={13} strokeWidth={2} />
                    <span>{cards.length > 0 ? t('statement.create') : t('cards.first')}</span>
                  </button>
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12.5px]">
                <thead>
                  <tr
                    className="border-b text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-muted)'
                    }}
                  >
                    <th className="px-4 py-2.5 text-left font-medium">{t('statement.cycle')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{t('statement.due')}</th>
                    <th className="px-3 py-2.5 text-right font-medium" title={t('statement.reference')}>
                      {t('statement.carry')}
                    </th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('statement.charges')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('statement.total')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('statement.allocated')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('statement.remaining')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{t('status')}</th>
                    <th className="px-4 py-2.5 text-right font-medium">{t('actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {statementsRemaining.map((st) => {
                    const card = cardMap.get(st.cardId)
                    const cashAcct = accountMap.get(st.linkedCashAccountId)
                    const rawStmt = rawStatementMap.get(st.statementId)
                    const acctShortfall = shortfallByAcctCurrency.get(`${st.linkedCashAccountId}:${st.currency}`) ?? 0
                    const autoStatus =
                      card?.repayMode === 'auto_debit' && st.remainingMinor > 0
                        ? computeAutoDebitCheckStatus(st.dueDate, todayIso, acctShortfall)
                        : null

                    return (
                      <tr
                        key={st.statementId}
                        className="fv-table-row"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--ink-primary)' }}>
                            <span>
                              <MaskedValue value={card ? ledgerText(card.cardName) : st.cardId} />
                            </span>
                            {card ? (
                              <span className="font-mono-num text-[11.5px] tracking-normal" style={{ color: 'var(--ink-muted)' }}>
                                <MaskedValue value={`•••• ${card.last4}`} maskedText="••••" />
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('cycle', { cycle: st.cycleKey })} · {st.currency}
                            {st.status === 'open' && rawStmt && rawStmt.unbilledAmountMinor > 0 ? (
                              <span className="ml-1.5">
                                ({t('statementStatus.open')} <MaskedValue value={formatMoney(locale, rawStmt.unbilledAmountMinor, st.currency)} />)
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-mono-num whitespace-nowrap" style={{ color: st.isOverdue ? 'var(--status-danger)' : 'var(--ink-primary)' }}>
                            {formatDate(locale, st.dueDate)}
                          </div>
                          <div className="mt-0.5 text-[11px] whitespace-nowrap" style={{ color: 'var(--ink-muted)' }}>
                            <MaskedValue value={ledgerText(cashAcct?.name ?? st.linkedCashAccountId)} />
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono-num whitespace-nowrap" style={{ color: 'var(--ink-muted)' }}>
                          <MaskedValue value={formatMoney(locale, st.priorBalanceCarriedMinor, st.currency)} />
                        </td>
                        <td className="px-3 py-3 text-right font-mono-num whitespace-nowrap" style={{ color: 'var(--ink-primary)' }}>
                          <MaskedValue value={formatMoney(locale, st.newChargesMinor + st.adjustmentsMinor, st.currency)} />
                        </td>
                        <td className="px-3 py-3 text-right font-mono-num whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                          <MaskedValue value={formatMoney(locale, st.statementTotalMinor, st.currency)} />
                        </td>
                        <td
                          className="px-3 py-3 text-right font-mono-num whitespace-nowrap"
                          style={{ color: st.allocatedPaidMinor > 0 ? 'var(--status-ok)' : 'var(--ink-muted)' }}
                        >
                          <MaskedValue value={formatMoney(locale, st.allocatedPaidMinor, st.currency)} />
                        </td>
                        <td
                          className="px-3 py-3 text-right font-mono-num font-semibold whitespace-nowrap"
                          style={{ color: st.remainingMinor > 0 ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
                        >
                          <MaskedValue value={formatMoney(locale, st.remainingMinor, st.currency)} />
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={STATEMENT_STATUS_TONE[st.status]}>{t(`statementStatus.${st.status}`)}</Badge>
                            {autoStatus === 'pending_verification' ? (
                              <Badge tone="warn">{t('debit.pending')}</Badge>
                            ) : autoStatus === 'projected_shortfall' ? (
                              <Badge tone="danger">{t('debit.shortfall')}</Badge>
                            ) : autoStatus === 'projected_covered' ? (
                              <span className="text-[11px]" style={{ color: 'var(--status-ok)' }}>
                                {t('debit.covered')}
                              </span>
                            ) : autoStatus === 'overdue_unverified' ? (
                              <Badge tone="danger">{t('debit.unverified')}</Badge>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {st.remainingMinor > 0 ? (
                              <button
                                type="button"
                                onClick={() =>
                                  openModal('repayment', {
                                    targetKind: 'card_statement',
                                    cardId: st.cardId,
                                    statement: rawStmt,
                                    statementRemaining: st,
                                    remainingMinor: st.remainingMinor,
                                    onCompleted: () => void fetchAuthoritativeDetails()
                                  })
                                }
                                className="fv-btn !h-6 !px-2 !text-[11.5px]"
                                style={ROW_ACCENT_BTN_STYLE}
                              >
                                {autoStatus === 'pending_verification' ? t('debit.verify') : t('debit.pay')}
                              </button>
                            ) : null}
                            {rawStmt ? (
                              <button
                                type="button"
                                onClick={() => openModal('credit_card', { tab: 'statement', statement: rawStmt })}
                                className="fv-icon-btn !h-6 !w-6"
                                aria-label={t('statement.editLabel')}
                                title={t('statement.edit')}
                              >
                                <Edit3 size={12.5} strokeWidth={1.75} />
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : null}

        {cardTab === 'cards' ? (
          cards.length === 0 ? (
            <div className="p-5">
              <EmptyState
                compact
                icon={<CreditCard size={18} strokeWidth={1.75} />}
                title={t('cards.empty')}
                description={t('cards.hint')}
                action={
                  <button
                    type="button"
                    onClick={() => openModal('credit_card', { tab: 'card' })}
                    className="fv-btn fv-btn-primary"
                  >
                    <Plus size={13} strokeWidth={2} />
                    <span>{t('cards.add')}</span>
                  </button>
                }
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 p-5 md:grid-cols-2">
              {cards.map((card) => {
                const defaultCash = accountMap.get(card.defaultCashAccountId)
                const cardShortfall = shortfallByAcctCurrency.get(`${card.defaultCashAccountId}:${card.currency}`) ?? 0
                const metrics = cardReminderById.get(card.id)
                const countdown = metrics ? formatDueCountdownBadge(metrics) : null
                const usedMinor = metrics?.usedMinor ?? 0
                const availableMinor = metrics?.availableMinor ?? card.creditLimitMinor
                const utilizationPct = metrics?.utilizationPct ?? 0
                return (
                  <div
                    key={card.id}
                    data-testid={`obligation-card-item-${card.id}`}
                    className="flex flex-col justify-between gap-3 rounded-[10px] border p-4"
                    style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            <MaskedValue value={ledgerText(card.cardName)} />
                          </span>
                          <span className="font-mono-num text-[11.5px] tracking-normal" style={{ color: 'var(--ink-muted)' }}>
                            <MaskedValue value={`•••• ${card.last4}`} maskedText="••••" />
                          </span>
                          {countdown ? (
                            <span data-testid={`obligation-card-countdown-${card.id}`}>
                              <Badge tone={countdown.tone}>{countdown.label}</Badge>
                            </span>
                          ) : null}
                          <Badge tone={card.repayMode === 'auto_debit' ? (cardShortfall > 0 ? 'danger' : 'ok') : 'neutral'}>
                            {card.repayMode === 'auto_debit'
                              ? cardShortfall > 0
                                ? t('debit.shortfall')
                                : t('debit.covered')
                              : t('debit.manual')}
                          </Badge>
                        </div>
                        <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                          <MaskedValue value={ledgerText(card.issuer)} /> · {t('cards.statementDay', { day: card.statementDay })} ·{' '}
                          {card.dueDayType === 'fixed_day'
                            ? t('cards.dueDay', { day: card.dueDayValue })
                            : t('cards.after', { days: card.dueDayValue })}
                          {metrics ? (
                            <span className="ml-1.5 font-mono-num">
                              · {t('v1:r72.creditCard.nextDueLabel', { date: formatDate(locale, metrics.cycle.dueDate) })}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`obligation-card-edit-btn-${card.id}`}
                        onClick={() => openModal('credit_card', { tab: 'card', card })}
                        className="fv-icon-btn shrink-0"
                        aria-label={privacyBlur ? t('cards.edit') : t('cards.editLabel', { name: ledgerText(card.cardName) })}
                        title={t('cards.edit')}
                      >
                        <Edit3 size={13.5} strokeWidth={1.75} />
                      </button>
                    </div>

                    {/* Credit Limit / Used / Available & Utilization Progress Bar */}
                    <div
                      data-testid={`obligation-card-utilization-${card.id}`}
                      className="flex flex-col gap-1.5 rounded-[8px] border px-3 py-2.5 text-[11.5px]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
                        <span style={{ color: 'var(--ink-secondary)' }}>
                          {t('v1:r72.creditCard.usedLabel')}{' '}
                          <strong className="font-mono-num" style={{ color: 'var(--ink-primary)' }}>
                            <MaskedValue value={formatMoney(locale, usedMinor, card.currency)} />
                          </strong>
                        </span>
                        <span style={{ color: 'var(--ink-secondary)' }}>
                          {t('v1:r72.creditCard.availableLabel')}{' '}
                          <strong className="font-mono-num" style={{ color: 'var(--status-ok)' }}>
                            <MaskedValue value={formatMoney(locale, availableMinor, card.currency)} />
                          </strong>
                        </span>
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {t('cards.limit')}{' '}
                          <strong className="font-mono-num" style={{ color: 'var(--ink-primary)' }}>
                            <MaskedValue value={formatMoney(locale, card.creditLimitMinor, card.currency)} />
                          </strong>
                        </span>
                      </div>
                      <div
                        className="h-1.5 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: 'var(--bg-subtle)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: privacyBlur ? '0%' : `${utilizationPct}%`,
                            backgroundColor:
                              utilizationPct >= 80
                                ? 'var(--status-danger)'
                                : utilizationPct >= 50
                                  ? 'var(--status-warn)'
                                  : 'var(--accent)'
                          }}
                        />
                      </div>
                    </div>

                    {/* User Manual Notes */}
                    {card.notes && card.notes.trim().length > 0 ? (
                      <div
                        data-testid={`obligation-card-notes-${card.id}`}
                        className="flex items-start gap-1.5 rounded-[6px] border px-2.5 py-2 text-[11.5px]"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <StickyNote size={12.5} strokeWidth={1.8} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
                        <span className="min-w-0 break-words leading-snug">
                          <MaskedValue value={card.notes.trim()} />
                        </span>
                      </div>
                    ) : null}

                    <div
                      className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-[12px]"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        <MaskedValue
                          value={t('cards.paymentAccount', { account: ledgerText(defaultCash?.name ?? card.defaultCashAccountId) })}
                        />
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`obligation-card-record-btn-${card.id}`}
                          onClick={() =>
                            openModal('quick_transaction', {
                              entryMode: 'credit_card',
                              accountId: card.accountId
                            })
                          }
                          className="fv-btn !h-6 !px-2 !text-[11px]"
                          style={ROW_ACCENT_BTN_STYLE}
                        >
                          {t('v1:r72.creditCard.recordActivityBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() => openModal('credit_card', { tab: 'statement', defaultCardId: card.id })}
                          className="fv-btn !h-6 !px-2 !text-[11px]"
                        >
                          {t('statement.add')}
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )
        ) : null}

        {cardTab === 'payments' ? (
          payments.length === 0 ? (
            <div className="p-5">
              <EmptyState
                compact
                icon={<History size={18} strokeWidth={1.75} />}
                title={t('payment.empty')}
                description={t('payment.hint')}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12.5px]">
                <thead>
                  <tr
                    className="border-b text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-muted)'
                    }}
                  >
                    <th className="px-4 py-2.5 text-left font-medium">{t('payment.date')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{t('payment.type')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('payment.offset')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('payment.debit')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{t('status')}</th>
                    <th className="px-4 py-2.5 text-right font-medium">{t('actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => {
                    const isCrossFx = p.billCurrency !== p.cashCurrency
                    return (
                      <tr key={p.id} className="fv-table-row">
                        <td className="px-4 py-3 font-mono-num">
                          <div style={{ color: 'var(--ink-primary)' }}>{formatDate(locale, p.paidAt.slice(0, 10))}</div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('cycle', { cycle: p.cycleKey })}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <Badge tone="neutral">
                            {p.targetKind === 'card_statement' ? t('payment.card') : t('payment.bill')}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                          <MaskedValue value={formatMoney(locale, p.billOffsetMinor, p.billCurrency)} />
                        </td>
                        <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                          <div>
                            <MaskedValue value={formatMoney(locale, p.cashDeductedMinor, p.cashCurrency)} />
                          </div>
                          {isCrossFx ? (
                            <div className="text-[10.5px]" style={{ color: 'var(--accent)' }}>
                              {t('payment.rate', { rate: fromFxMicros(p.fxRateMicros) })}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2">
                          <Badge tone={p.status === 'active' ? 'ok' : 'neutral'}>
                            {p.status === 'active' ? t('payment.posted') : t('payment.reversed')}
                          </Badge>
                        </td>
                        <td className="px-3.5 py-2 text-right whitespace-nowrap">
                          {p.status === 'active' ? (
                            <button
                              type="button"
                              disabled={busyId === p.id}
                              onClick={() => void handleReversePayment(p.id)}
                              className="fv-btn fv-btn-danger !h-6 !px-2 !text-[11.5px]"
                            >
                              <RotateCcw size={11.5} strokeWidth={1.85} />
                              <span>{busyId === p.id ? t('payment.reversing') : t('payment.reverse')}</span>
                            </button>
                          ) : (
                            <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                              {t('payment.restored')}
                            </span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : null}
      </section>
      ) : null}

      {/* Section B: Recurring Obligations (dca, fixed_maturity, other_mandatory ONLY) */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
        >
          <div className="flex items-center gap-2">
            <Repeat size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('recurring.title')}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label={t('recurring.tabs')}
              className="fv-segmented"
            >
              <button
                type="button"
                role="tab"
                aria-selected={recurringTab === 'instances'}
                data-active={recurringTab === 'instances' ? 'true' : 'false'}
                onClick={() => setRecurringTab('instances')}
                className="fv-segmented-btn"
              >
                {t('recurring.instances', { total: obligationInstances.length })}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={recurringTab === 'templates'}
                data-active={recurringTab === 'templates' ? 'true' : 'false'}
                onClick={() => setRecurringTab('templates')}
                className="fv-segmented-btn"
              >
                {t('recurring.rules', { total: recurringObligations.length })}
              </button>
            </div>

            <button
              type="button"
              onClick={() => openModal('credit_card', { tab: 'recurring' })}
              className="fv-btn !h-7 !text-[12px]"
            >
              <Plus size={12} strokeWidth={2} />
              <span>{t('recurring.add')}</span>
            </button>
          </div>
        </div>

        {recurringTab === 'instances' ? (
          obligationInstances.length === 0 ? (
            <div className="p-5">
              <EmptyState
                compact
                icon={<CalendarCheck2 size={18} strokeWidth={1.75} />}
                title={t('recurring.empty')}
                description={t('recurring.hint')}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12.5px]">
                <thead>
                  <tr
                    className="border-b text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-muted)'
                    }}
                  >
                    <th className="px-4 py-2.5 text-left font-medium">{t('recurring.name')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{t('recurring.kind')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{t('recurring.date')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{t('recurring.account')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('recurring.amount')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{t('status')}</th>
                    <th className="px-4 py-2.5 text-right font-medium">{t('actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {obligationInstances.map((inst) => {
                    const ob = obligationMap.get(inst.obligationId)
                    const kind = ob?.kind ?? 'other_mandatory'
                    const cashAcct = accountMap.get(inst.linkedCashAccountIdSnapshot)
                    const paidMinor = inst.paidMinor ?? paidByInstanceIdFallback.get(inst.id) ?? 0
                    const remainingMinor =
                      inst.remainingMinor ?? Math.max(0, inst.expectedAmountMinor - paidMinor)
                    const isOpen = inst.status !== 'paid' && inst.status !== 'skipped' && remainingMinor > 0

                    return (
                      <tr key={inst.id} className="fv-table-row">
                        <td className="px-4 py-3 font-medium" style={{ color: 'var(--ink-primary)' }}>
                          <MaskedValue value={ledgerText(ob?.name ?? inst.obligationId)} />
                        </td>
                        <td className="px-3 py-3">
                          <Badge tone={RECURRING_KIND_TONE[kind]}>{t(`kind.${kind}`)}</Badge>
                        </td>
                        <td className="px-3 py-3 font-mono-num">
                          <div style={{ color: 'var(--ink-primary)' }}>{formatDate(locale, inst.dueDate)}</div>
                          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('cycle', { cycle: inst.cycleKey })}
                          </div>
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                          <MaskedValue value={ledgerText(cashAcct?.name ?? inst.linkedCashAccountIdSnapshot)} />
                        </td>
                        <td className="px-3 py-3 text-right font-mono-num font-medium whitespace-nowrap" style={{ color: 'var(--ink-primary)' }}>
                          <div>
                            <MaskedValue value={formatMoney(locale, inst.expectedAmountMinor, inst.currency)} />
                          </div>
                          {paidMinor > 0 && remainingMinor > 0 ? (
                            <div className="text-[11px]" style={{ color: 'var(--status-warn)' }}>
                              {t('recurring.due')}{' '}<MaskedValue value={formatMoney(locale, remainingMinor, inst.currency)} />
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge tone={INSTANCE_STATUS_TONE[inst.status]}>{t(`instanceStatus.${inst.status}`)}</Badge>
                        </td>
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                          {isOpen ? (
                            <div className="inline-flex items-center gap-1.5">
                              {ob?.kind === 'dca' ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openModal('quick_transaction', {
                                      eventType: 'BUY',
                                      assetId: ob.targetAssetId,
                                      accountId: inst.linkedCashAccountIdSnapshot,
                                      grossAmountMinor: remainingMinor,
                                      currency: inst.currency
                                    })
                                  }
                                  className="fv-btn !h-6 !px-2 !text-[11.5px]"
                                  style={ROW_ACCENT_BTN_STYLE}
                                >
                                  <ArrowUpRight size={12} strokeWidth={1.85} />
                                  <span>{t('recurring.invest')}</span>
                                </button>
                              ) : ob?.kind === 'fixed_maturity' ? (
                                <button
                                  type="button"
                                  disabled={busyId === inst.id}
                                  onClick={() =>
                                    void handleUpdateInstanceStatus(inst.id, 'paid', t('recurring.completed'))
                                  }
                                  className="fv-btn !h-6 !px-2 !text-[11.5px]"
                                >
                                  <CheckCircle2 size={12} strokeWidth={1.8} />
                                  <span>{t('recurring.complete')}</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openModal('repayment', {
                                      targetKind: 'obligation_instance',
                                      obligationInstance: inst,
                                      obligationName: ob?.name,
                                      remainingMinor,
                                      onCompleted: () => void fetchAuthoritativeDetails()
                                    })
                                  }
                                  className="fv-btn !h-6 !px-2 !text-[11.5px]"
                                  style={ROW_ACCENT_BTN_STYLE}
                                >
                                  <CheckCircle2 size={12} strokeWidth={1.85} />
                                  <span>{t('recurring.paid')}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busyId === inst.id}
                                onClick={() => void handleUpdateInstanceStatus(inst.id, 'skipped', t('recurring.skipped'))}
                                className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
                              >
                                {t('recurring.skip')}
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                              -
                            </span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : recurringObligations.length === 0 ? (
          <div className="p-5">
            <EmptyState
              compact
              icon={<Repeat size={18} strokeWidth={1.75} />}
              title={t('rules.empty')}
              description={t('rules.hint')}
              action={
                <button
                  type="button"
                  onClick={() => openModal('credit_card', { tab: 'recurring' })}
                  className="fv-btn fv-btn-primary"
                >
                  <Plus size={13} strokeWidth={2} />
                  <span>{t('rules.add')}</span>
                </button>
              }
            />
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {recurringObligations.map((ob) => {
              const kind = ob.kind
              const cashAcct = accountMap.get(ob.linkedCashAccountId)
              return (
                <div
                  key={ob.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        <MaskedValue value={ledgerText(ob.name)} />
                      </span>
                      <Badge tone={RECURRING_KIND_TONE[kind]}>{t(`kind.${kind}`)}</Badge>
                      {!ob.active ? <Badge tone="neutral">{t('rules.inactive')}</Badge> : null}
                    </div>
                    <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      <MaskedValue
                        value={t('rules.schedule', {
                          day: ob.dayOfMonth,
                          account: ledgerText(cashAcct?.name ?? ob.linkedCashAccountId),
                          time: ob.remindTimeHhmm
                        })}
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="font-mono-num text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      <MaskedValue value={formatMoney(locale, ob.amountMinor, ob.currency)} />
                    </span>
                    <button
                      type="button"
                      onClick={() => openModal('credit_card', { tab: 'recurring', obligation: ob })}
                      className="fv-icon-btn"
                      aria-label={privacyBlur ? t('rules.edit') : t('rules.editLabel', { name: ledgerText(ob.name) })}
                      title={t('rules.edit')}
                    >
                      <Edit3 size={13.5} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
        </>
      )}
    </div>
  )
}
