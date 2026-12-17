import { useTranslation } from 'react-i18next'
import { useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '@renderer/i18n/ipcErrorText'
import type { IpcErrorCode } from '@shared/types/ipc'
import { formatDate, formatMoney } from '@shared/i18n/formatters'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarClock, CreditCard, FileText, Repeat } from 'lucide-react'
import {
  CURRENCIES,
  DUE_DAY_TYPES,
  DUE_MONTH_OFFSETS,
  RECURRING_OBLIGATION_KINDS,
  REPAY_MODES,
  type CardStatementRecord,
  type CreditCardRecord,
  type CurrencyCode,
  type DueDayType,
  type DueMonthOffset,
  type RecurringObligationKind,
  type RecurringObligationRecord,
  type RepayMode
} from '@shared/types/domain'
import {
  computeStatementDates,
  computeStatementTotalMinor,
  getTodayIsoInTimezone
} from '@shared/engine/obligations'
import {
  MoneyMathError,
  formatMoneyErrorLocalized,
  fromMinorUnits,
  toMinorUnits
} from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue } from '../common/MaskedValue'

export type CreditCardModalTab = 'card' | 'statement' | 'recurring'

export interface CreditCardModalPayload {
  tab?: CreditCardModalTab
  card?: CreditCardRecord
  statement?: CardStatementRecord
  obligation?: RecurringObligationRecord
  defaultCardId?: string
  defaultAccountId?: string
}

export interface CreditCardModalProps {
  open?: boolean
  onClose?: () => void
  initialPayload?: CreditCardModalPayload | null
  onSaved?: () => void
}

function parseRemindDays(raw: string): number[] {
  const nums = raw
    .split(/[,，\s]+/)
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 30)
  return Array.from(new Set(nums)).sort((a, b) => b - a)
}

function parseRemindDaysJson(json: string): string {
  try {
    const parsed = JSON.parse(json) as unknown
    if (Array.isArray(parsed)) {
      return parsed.filter((n): n is number => typeof n === 'number').join(', ')
    }
  } catch {
    // Fallback below
  }
  return '3, 1, 0'
}

export function CreditCardModal({
  open: controlledOpen,
  onClose: controlledClose,
  initialPayload,
  onSaved
}: CreditCardModalProps) {
  const { t } = useTranslation('cardDialogs')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const activeModal = useAppStore((s) => s.activeModal)
  const storePayload = useAppStore((s) => s.modalPayload) as CreditCardModalPayload | null
  const closeStoreModal = useAppStore((s) => s.closeModal)
  const accounts = useAppStore((s) => s.accounts)
  const assets = useAppStore((s) => s.assets)
  const cards = useAppStore((s) => s.cards)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadObligationsData = useAppStore((s) => s.loadObligationsData)
  const loadOverview = useAppStore((s) => s.loadOverview)
  const pushToast = useAppStore((s) => s.pushToast)

  const recurringKindMeta: Record<
    RecurringObligationKind,
    { label: string; hint: string; badge: string }
  > = {
    other_mandatory: {
      label: t('card.mandatory.label'),
      hint: t('card.mandatory.hint'),
      badge: t('card.mandatory.badge')
    },
    dca: {
      label: t('card.dca.label'),
      hint: t('card.dca.hint'),
      badge: t('card.dca.badge')
    },
    fixed_maturity: {
      label: t('card.maturity.label'),
      hint: t('card.maturity.hint'),
      badge: t('card.maturity.badge')
    }
  }

  const open = controlledOpen ?? activeModal === 'credit_card'
  const payload = initialPayload ?? (activeModal === 'credit_card' ? storePayload : null)
  const handleClose = controlledClose ?? closeStoreModal

  const liquidCashAccounts = useMemo(
    () => accounts.filter((a) => !a.archived && a.isLiquidCash),
    [accounts]
  )
  const creditAccounts = useMemo(
    () => accounts.filter((a) => !a.archived && a.accountType === 'credit_card'),
    [accounts]
  )
  const selectableCardAccounts = creditAccounts.length > 0 ? creditAccounts : accounts.filter((a) => !a.archived)
  const selectableCashAccounts = liquidCashAccounts.length > 0 ? liquidCashAccounts : accounts.filter((a) => !a.archived)

  const [tab, setTab] = useState<CreditCardModalTab>('card')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => setFormError(null), [locale])

  // Card profile state
  const [cardId, setCardId] = useState<string | undefined>(() => payload?.card?.id)
  const [cardAccountId, setCardAccountId] = useState(
    () => payload?.card?.accountId ?? payload?.defaultAccountId ?? ''
  )
  const [cardName, setCardName] = useState(() => payload?.card?.cardName ?? '')
  const [issuer, setIssuer] = useState(() => payload?.card?.issuer ?? '')
  const [last4, setLast4] = useState(() => payload?.card?.last4 ?? '')
  const [creditLimitText, setCreditLimitText] = useState(() =>
    payload?.card ? fromMinorUnits(payload.card.creditLimitMinor, payload.card.currency) : '50000'
  )
  const [cardCurrency, setCardCurrency] = useState<CurrencyCode>(
    () => payload?.card?.currency ?? 'CNY'
  )
  const [statementDay, setStatementDay] = useState(() =>
    payload?.card ? String(payload.card.statementDay) : '25'
  )
  const [dueDayType, setDueDayType] = useState<DueDayType>(
    () => payload?.card?.dueDayType ?? 'fixed_day'
  )
  const [dueDayValue, setDueDayValue] = useState(() =>
    payload?.card ? String(payload.card.dueDayValue) : '13'
  )
  const [dueMonthOffset, setDueMonthOffset] = useState<DueMonthOffset>(
    () => payload?.card?.dueMonthOffset ?? 'next_month'
  )
  const [defaultCashAccountId, setDefaultCashAccountId] = useState(
    () => payload?.card?.defaultCashAccountId ?? ''
  )
  const [cardRepayMode, setCardRepayMode] = useState<RepayMode>(
    () => payload?.card?.repayMode ?? 'manual'
  )
  const [cardRemindDays, setCardRemindDays] = useState(() =>
    payload?.card ? parseRemindDaysJson(payload.card.remindDaysJson) : '3, 1, 0'
  )
  const [cardRemindTime, setCardRemindTime] = useState(
    () => payload?.card?.remindTimeHhmm ?? '09:00'
  )
  const [cardNotes, setCardNotes] = useState(() => payload?.card?.notes ?? '')
  const [cardActive, setCardActive] = useState(() => payload?.card?.active ?? true)

  // Statement state
  const [stmtId, setStmtId] = useState<string | undefined>(undefined)
  const [stmtCardId, setStmtCardId] = useState('')
  const [cycleKey, setCycleKey] = useState('')
  const [statementDate, setStatementDate] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [stmtCashAccountId, setStmtCashAccountId] = useState('')
  const [priorBalanceText, setPriorBalanceText] = useState('0')
  const [newChargesText, setNewChargesText] = useState('')
  const [adjustmentsText, setAdjustmentsText] = useState('0')
  const [unbilledText, setUnbilledText] = useState('0')

  // Recurring obligation state (strictly dca | fixed_maturity | other_mandatory)
  const [obId, setObId] = useState<string | undefined>(undefined)
  const [obName, setObName] = useState('')
  const [obKind, setObKind] = useState<RecurringObligationKind>('other_mandatory')
  const [obTargetAssetId, setObTargetAssetId] = useState('')
  const [obCashAccountId, setObCashAccountId] = useState('')
  const [obAmountText, setObAmountText] = useState('')
  const [obCurrency, setObCurrency] = useState<CurrencyCode>('CNY')
  const [obDayOfMonth, setObDayOfMonth] = useState('15')
  const [obRepayMode, setObRepayMode] = useState<RepayMode>('manual')
  const [obRemindDays, setObRemindDays] = useState('3, 1, 0')
  const [obRemindTime, setObRemindTime] = useState('09:00')
  const [obActive, setObActive] = useState(true)

  // Invariant: Hydrate form ONLY on closed -> open transition (never wipe typing on background quote refresh)
  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    setFormError(null)
    setSubmitting(false)

    const todayIso = getTodayIsoInTimezone(new Date(), 'Asia/Shanghai')
    const defaultCycle = todayIso.slice(0, 7)
    const fallbackCashId = selectableCashAccounts[0]?.id ?? ''
    const fallbackCardAcctId = selectableCardAccounts[0]?.id ?? ''
    const fallbackCard = cards[0]

    const targetTab: CreditCardModalTab =
      payload?.tab ??
      (payload?.statement ? 'statement' : payload?.obligation ? 'recurring' : 'card')
    setTab(targetTab)

    // Hydrate card form
    if (payload?.card) {
      const c = payload.card
      setCardId(c.id)
      setCardAccountId(c.accountId)
      setCardName(c.cardName)
      setIssuer(c.issuer)
      setLast4(c.last4)
      setCreditLimitText(fromMinorUnits(c.creditLimitMinor, c.currency))
      setCardCurrency(c.currency)
      setStatementDay(String(c.statementDay))
      setDueDayType(c.dueDayType)
      setDueDayValue(String(c.dueDayValue))
      setDueMonthOffset(c.dueMonthOffset)
      setDefaultCashAccountId(c.defaultCashAccountId)
      setCardRepayMode(c.repayMode)
      setCardRemindDays(parseRemindDaysJson(c.remindDaysJson))
      setCardRemindTime(c.remindTimeHhmm)
      setCardNotes(c.notes ?? '')
      setCardActive(c.active)
    } else {
      setCardId(undefined)
      setCardAccountId(payload?.defaultAccountId || fallbackCardAcctId)
      setCardName('')
      setIssuer('')
      setLast4('')
      setCreditLimitText('50000')
      setCardCurrency('CNY')
      setStatementDay('25')
      setDueDayType('fixed_day')
      setDueDayValue('13')
      setDueMonthOffset('next_month')
      setDefaultCashAccountId(fallbackCashId)
      setCardRepayMode('manual')
      setCardRemindDays('3, 1, 0')
      setCardRemindTime('09:00')
      setCardNotes('')
      setCardActive(true)
    }

    // Hydrate statement form
    if (payload?.statement) {
      const s = payload.statement
      setStmtId(s.id)
      setStmtCardId(s.cardId)
      setCycleKey(s.cycleKey)
      setStatementDate(s.statementDate)
      setDueDate(s.dueDate)
      setStmtCashAccountId(s.linkedCashAccountIdSnapshot)
      setPriorBalanceText(fromMinorUnits(s.priorBalanceCarriedMinor, s.currency))
      setNewChargesText(fromMinorUnits(s.newChargesMinor, s.currency))
      setAdjustmentsText(fromMinorUnits(s.adjustmentsMinor, s.currency))
      setUnbilledText(fromMinorUnits(s.unbilledAmountMinor, s.currency))
    } else {
      const chosenCard =
        cards.find((c) => c.id === payload?.defaultCardId) ?? fallbackCard ?? null
      setStmtId(undefined)
      setStmtCardId(chosenCard?.id ?? '')
      setCycleKey(defaultCycle)
      setStmtCashAccountId(chosenCard?.defaultCashAccountId ?? fallbackCashId)
      setPriorBalanceText('0')
      setNewChargesText('')
      setAdjustmentsText('0')
      setUnbilledText('0')
      if (chosenCard) {
        const [yStr, mStr] = defaultCycle.split('-')
        try {
          const calc = computeStatementDates(chosenCard, Number(yStr), Number(mStr))
          setStatementDate(calc.statementDate)
          setDueDate(calc.dueDate)
        } catch {
          setStatementDate(todayIso)
          setDueDate(todayIso)
        }
      } else {
        setStatementDate(todayIso)
        setDueDate(todayIso)
      }
    }

    // Hydrate recurring obligation form
    if (payload?.obligation) {
      const o = payload.obligation
      setObId(o.id)
      setObName(o.name)
      setObKind(o.kind)
      setObTargetAssetId(o.targetAssetId ?? '')
      setObCashAccountId(o.linkedCashAccountId)
      setObAmountText(fromMinorUnits(o.amountMinor, o.currency))
      setObCurrency(o.currency)
      setObDayOfMonth(String(o.dayOfMonth))
      setObRepayMode(o.repayMode)
      setObRemindDays(parseRemindDaysJson(o.remindDaysJson))
      setObRemindTime(o.remindTimeHhmm)
      setObActive(o.active)
    } else {
      setObId(undefined)
      setObName('')
      setObKind('other_mandatory')
      setObTargetAssetId('')
      setObCashAccountId(fallbackCashId)
      setObAmountText('')
      setObCurrency('CNY')
      setObDayOfMonth('15')
      setObRepayMode('manual')
      setObRemindDays('3, 1, 0')
      setObRemindTime('09:00')
      setObActive(true)
    }
  }, [open, payload, cards, selectableCardAccounts, selectableCashAccounts])

  const selectedStmtCard = useMemo(
    () => cards.find((c) => c.id === stmtCardId) ?? null,
    [cards, stmtCardId]
  )

  const handleStmtCardOrCycleChange = (nextCardId: string, nextCycle: string) => {
    setStmtCardId(nextCardId)
    setCycleKey(nextCycle)
    const card = cards.find((c) => c.id === nextCardId)
    if (!card) return
    if (!stmtId) {
      setStmtCashAccountId(card.defaultCashAccountId)
    }
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(nextCycle)
    if (match) {
      try {
        const dates = computeStatementDates(card, Number(match[1]), Number(match[2]))
        setStatementDate(dates.statementDate)
        setDueDate(dates.dueDate)
      } catch {
        // Keep manual dates
      }
    }
  }

  const cardCyclePreview = useMemo(() => {
    const sDay = Number.parseInt(statementDay, 10)
    const dVal = Number.parseInt(dueDayValue, 10)
    if (!Number.isInteger(sDay) || sDay < 1 || sDay > 31 || !Number.isInteger(dVal) || dVal < 1) {
      return null
    }
    const today = getTodayIsoInTimezone(new Date(), 'Asia/Shanghai')
    const [y, m] = today.split('-').map(Number)
    try {
      return computeStatementDates(
        {
          statementDay: sDay,
          dueDayType,
          dueDayValue: dVal,
          dueMonthOffset,
          calendarTz: 'Asia/Shanghai'
        },
        y,
        m
      )
    } catch {
      return null
    }
  }, [statementDay, dueDayType, dueDayValue, dueMonthOffset])

  const statementPreviewTotal = useMemo(() => {
    const cur = selectedStmtCard?.currency ?? 'CNY'
    try {
      const prior = priorBalanceText.trim() ? toMinorUnits(priorBalanceText, cur) : 0
      const charges = newChargesText.trim() ? toMinorUnits(newChargesText, cur) : 0
      const adj = adjustmentsText.trim() ? toMinorUnits(adjustmentsText, cur) : 0
      return {
        currency: cur,
        totalMinor: computeStatementTotalMinor(prior, charges, adj),
        ownPrincipalMinor: Math.max(0, charges + adj)
      }
    } catch {
      return null
    }
  }, [selectedStmtCard, priorBalanceText, newChargesText, adjustmentsText])

  // Repository diagnostics may contain raw balances. Use the error code even when blur is off.
  const saveFailure = (code: IpcErrorCode): string => {
    if (code === 'OVERPAYMENT_ERROR') return t('card.belowPaid')
    if (code === 'CONFLICT' && tab === 'statement') return t('card.statementConflict')
    if (code === 'VALIDATION_ERROR') {
      if (tab === 'card') return t('card.invalidCard')
      if (tab === 'statement') return t('card.invalidStatement')
      return t('card.invalidRule')
    }
    return ipcErrorText(code)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    setSubmitting(true)

    try {
      if (tab === 'card') {
        if (!cardAccountId || !defaultCashAccountId) {
          setFormError(t('card.selectAccounts'))
          return
        }
        if (!/^\d{4}$/.test(last4.trim())) {
          setFormError(t('card.invalidLastFour'))
          return
        }
        const limitMinor = toMinorUnits(creditLimitText, cardCurrency)
        if (limitMinor <= 0) {
          setFormError(t('card.invalidLimit'))
          return
        }
        const sDay = Number.parseInt(statementDay, 10)
        const dVal = Number.parseInt(dueDayValue, 10)
        const res = await runEpochGuarded(
          (api) =>
            api.upsertCard({
              id: cardId,
              accountId: cardAccountId,
              cardName: cardName.trim(),
              issuer: issuer.trim(),
              last4: last4.trim(),
              creditLimitMinor: limitMinor,
              currency: cardCurrency,
              calendarTz: 'Asia/Shanghai',
              statementDay: sDay,
              dueDayType,
              dueDayValue: dVal,
              dueMonthOffset,
              defaultCashAccountId,
              repayMode: cardRepayMode,
              remindDays: parseRemindDays(cardRemindDays),
              remindTimeHhmm: cardRemindTime,
              notes: cardNotes.trim() || null,
              active: cardActive
            }),
          () => {
            pushToast({ tone: 'ok', title: cardId ? t('card.updated') : t('card.created') })
          }
        )
        if (!res) return
        if (!res.ok) {
          setFormError(saveFailure(res.error))
          return
        }
      } else if (tab === 'statement') {
        if (!selectedStmtCard) {
          setFormError(t('card.missingCard'))
          return
        }
        if (!stmtCashAccountId) {
          setFormError(t('card.missingStatementAccount'))
          return
        }
        const cur = selectedStmtCard.currency
        const priorMinor = priorBalanceText.trim() ? toMinorUnits(priorBalanceText, cur) : 0
        const chargesMinor = toMinorUnits(newChargesText || '0', cur)
        const adjMinor = adjustmentsText.trim() ? toMinorUnits(adjustmentsText, cur) : 0
        const unbilledMinor = unbilledText.trim() ? toMinorUnits(unbilledText, cur) : 0

        const res = await runEpochGuarded(
          (api) =>
            api.upsertStatement({
              id: stmtId,
              cardId: selectedStmtCard.id,
              cycleKey: cycleKey.trim(),
              statementDate: statementDate.trim(),
              dueDate: dueDate.trim(),
              currency: cur,
              linkedCashAccountIdSnapshot: stmtCashAccountId,
              priorBalanceCarriedMinor: priorMinor,
              newChargesMinor: chargesMinor,
              adjustmentsMinor: adjMinor,
              unbilledAmountMinor: unbilledMinor
            }),
          () => {
            pushToast({ tone: 'ok', title: stmtId ? t('card.statementUpdated') : t('card.statementAdded') })
          }
        )
        if (!res) return
        if (!res.ok) {
          setFormError(saveFailure(res.error))
          return
        }
      } else {
        if (!obCashAccountId) {
          setFormError(t('card.missingAccount'))
          return
        }
        const amountMinor = toMinorUnits(obAmountText, obCurrency)
        if (amountMinor <= 0) {
          setFormError(t('card.invalidAmount'))
          return
        }
        const dom = Number.parseInt(obDayOfMonth, 10)
        const res = await runEpochGuarded(
          (api) =>
            api.upsertRecurringObligation({
              id: obId,
              name: obName.trim(),
              kind: obKind,
              targetAssetId: obKind === 'other_mandatory' ? null : obTargetAssetId || null,
              linkedCashAccountId: obCashAccountId,
              amountMinor,
              currency: obCurrency,
              dayOfMonth: dom,
              repayMode: obRepayMode,
              remindDays: parseRemindDays(obRemindDays),
              remindTimeHhmm: obRemindTime,
              active: obActive
            }),
          () => {
            pushToast({ tone: 'ok', title: obId ? t('card.ruleUpdated') : t('card.ruleAdded') })
          }
        )
        if (!res) return
        if (!res.ok) {
          setFormError(saveFailure(res.error))
          return
        }
      }

      await Promise.all([loadObligationsData(), loadOverview()])
      onSaved?.()
      handleClose()
    } catch (err) {
      // Hardening: NEVER display raw err.message beside masked inputs
      setFormError(
        err instanceof MoneyMathError
          ? formatMoneyErrorLocalized(err.code, undefined, locale)
          : t('card.invalidNumber')
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('card.title')}
      description={t('card.description')}
      widthClass="max-w-[640px]"
      footer={
        <>
          <button type="button" onClick={handleClose} className="fv-btn fv-btn-ghost">
            {t('cancel')}
          </button>
          <button
            type="submit"
            form="credit-card-modal-form"
            disabled={submitting}
            className="fv-btn fv-btn-primary"
          >
            {submitting ? t('saving') : t('card.save')}
          </button>
        </>
      }
    >
      {/* Mode Tabs */}
      <div
        role="tablist"
        aria-label={t('card.tabs')}
        className="mb-4 grid grid-cols-3 gap-1 rounded-[6px] border p-1"
        style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
      >
        {(
          [
            { id: 'card', label: t('card.details'), icon: CreditCard },
            { id: 'statement', label: t('card.statement'), icon: FileText },
            { id: 'recurring', label: t('card.rules'), icon: Repeat }
          ] as const
        ).map((item) => {
          const Icon = item.icon
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setTab(item.id)
                setFormError(null)
              }}
              className="flex h-7 items-center justify-center gap-1.5 rounded-[4px] text-[12px] font-medium transition-colors"
              style={{
                backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                boxShadow: active ? 'var(--shadow-sm)' : 'none'
              }}
            >
              <Icon size={13} strokeWidth={1.75} />
              <span>{item.label}</span>
            </button>
          )
        })}
      </div>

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

      <form id="credit-card-modal-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
        {tab === 'card' ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-name" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.name')} *
                </label>
                <input
                  id="cc-name"
                  required
                  disabled={privacyBlur}
                  value={
                    privacyBlur && cardName
                      ? '••••••'
                      : cardName === payload?.card?.cardName
                        ? ledgerText(cardName)
                        : cardName
                  }
                  onChange={(e) => setCardName(e.target.value)}
                  placeholder={t('card.nameHint')}
                  className="fv-input"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-issuer" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.issuer')} *
                </label>
                <input
                  id="cc-issuer"
                  required
                  disabled={privacyBlur}
                  value={
                    privacyBlur && issuer
                      ? '••••••'
                      : issuer === payload?.card?.issuer
                        ? ledgerText(issuer)
                        : issuer
                  }
                  onChange={(e) => setIssuer(e.target.value)}
                  placeholder={t('card.issuerHint')}
                  className="fv-input"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-last4" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.lastFour')} *
                </label>
                <input
                  id="cc-last4"
                  required
                  maxLength={4}
                  disabled={privacyBlur}
                  value={privacyBlur && last4 ? '••••' : last4}
                  onChange={(e) => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="8888"
                  className="fv-input font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-currency" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.currency')}
                </label>
                <select
                  id="cc-currency"
                  value={cardCurrency}
                  onChange={(e) => setCardCurrency(e.target.value as CurrencyCode)}
                  className="fv-select"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <MaskedNumberInput
                label={t('card.limit')}
                required
                prefix={cardCurrency}
                value={creditLimitText}
                onChange={setCreditLimitText}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-account" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.linkedAccount')} *
                </label>
                <select
                  id="cc-account"
                  required
                  value={cardAccountId}
                  onChange={(e) => setCardAccountId(e.target.value)}
                  className="fv-select"
                >
                  {selectableCardAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {privacyBlur
                        ? `•••••• (${a.defaultCurrency})`
                        : `${ledgerText(a.name)} (${ledgerText(a.institution)})`}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-cash-account" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.defaultAccount')} *
                </label>
                <select
                  id="cc-cash-account"
                  required
                  value={defaultCashAccountId}
                  onChange={(e) => setDefaultCashAccountId(e.target.value)}
                  className="fv-select"
                >
                  {selectableCashAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {privacyBlur ? `•••••• (${a.defaultCurrency})` : `${ledgerText(a.name)} (${a.defaultCurrency})`}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-2.5">
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-stmt-day" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.statementDay')}
                </label>
                <input
                  id="cc-stmt-day"
                  type="number"
                  min={1}
                  max={31}
                  required
                  value={statementDay}
                  onChange={(e) => setStatementDay(e.target.value)}
                  className="fv-input tabular-nums"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-due-type" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.dueRule')}
                </label>
                <select
                  id="cc-due-type"
                  value={dueDayType}
                  onChange={(e) => setDueDayType(e.target.value as DueDayType)}
                  className="fv-select"
                >
                  {DUE_DAY_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type === 'fixed_day' ? t('card.fixed') : t('card.relative')}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-due-val" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {dueDayType === 'fixed_day' ? t('card.fixedDay') : t('card.days')}
                </label>
                <input
                  id="cc-due-val"
                  type="number"
                  min={1}
                  max={dueDayType === 'fixed_day' ? 31 : 60}
                  required
                  value={dueDayValue}
                  onChange={(e) => setDueDayValue(e.target.value)}
                  className="fv-input tabular-nums"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-offset" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.month')}
                </label>
                <select
                  id="cc-offset"
                  disabled={dueDayType !== 'fixed_day'}
                  value={dueMonthOffset}
                  onChange={(e) => setDueMonthOffset(e.target.value as DueMonthOffset)}
                  className="fv-select"
                >
                  {DUE_MONTH_OFFSETS.map((o) => (
                    <option key={o} value={o}>
                      {o === 'next_month' ? t('card.next') : o === 'same_month' ? t('card.same') : t('card.auto')}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {cardCyclePreview ? (
              <div
                className="flex flex-wrap items-center justify-between gap-1 rounded-[6px] border px-3 py-2 text-[12px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
                  <CalendarClock size={13} strokeWidth={1.75} />
                  {t('card.preview')}
                </span>
                <span className="font-mono-num" style={{ color: 'var(--ink-primary)' }}>
                  {t('card.calendar', {
                    cycle: cardCyclePreview.cycleKey,
                    statement: formatDate(locale, cardCyclePreview.statementDate),
                    due: formatDate(locale, cardCyclePreview.dueDate)
                  })}
                </span>
              </div>
            ) : null}

            <div className="grid grid-cols-3 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-repay-mode" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.paymentMethod')}
                </label>
                <select
                  id="cc-repay-mode"
                  value={cardRepayMode}
                  onChange={(e) => setCardRepayMode(e.target.value as RepayMode)}
                  className="fv-select"
                >
                  {REPAY_MODES.map((m) => (
                    <option key={m} value={m}>
                      {m === 'auto_debit' ? t('card.debit') : t('card.manual')}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-remind-days" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.remindDays')}
                </label>
                <input
                  id="cc-remind-days"
                  value={cardRemindDays}
                  onChange={(e) => setCardRemindDays(e.target.value)}
                  placeholder="3, 1, 0"
                  className="fv-input font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="cc-remind-time" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.remindTime')}
                </label>
                <input
                  id="cc-remind-time"
                  type="time"
                  value={cardRemindTime}
                  onChange={(e) => setCardRemindTime(e.target.value)}
                  className="fv-input font-mono-num"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="cc-notes"
                  className="text-[12px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('v1:r72.creditCard.notesLabel')}
                </label>
                <span className="font-mono-num text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {cardNotes.length}/500
                </span>
              </div>
              <textarea
                id="cc-notes"
                data-testid="cc-notes-input"
                rows={2}
                maxLength={500}
                disabled={privacyBlur}
                value={privacyBlur && cardNotes ? '••••••' : cardNotes}
                onChange={(e) => setCardNotes(e.target.value)}
                placeholder={t('v1:r72.creditCard.notesPlaceholder')}
                className="fv-input !h-auto resize-y py-1.5 text-[12px]"
              />
            </div>

            <label className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              <input
                type="checkbox"
                checked={cardActive}
                onChange={(e) => setCardActive(e.target.checked)}
              />
              <span>{t('card.enable')}</span>
            </label>
          </>
        ) : null}

        {tab === 'statement' ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="st-card" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.creditCard')} *
                </label>
                <select
                  id="st-card"
                  required
                  value={stmtCardId}
                  onChange={(e) => handleStmtCardOrCycleChange(e.target.value, cycleKey)}
                  className="fv-select"
                >
                  <option value="">{t('card.chooseCard')}</option>
                  {cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {ledgerText(c.cardName)} (•••• {c.last4} · {c.currency})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="st-cycle" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.cycle')} *
                </label>
                <input
                  id="st-cycle"
                  required
                  pattern="\d{4}-(0[1-9]|1[0-2])"
                  value={cycleKey}
                  onChange={(e) => handleStmtCardOrCycleChange(stmtCardId, e.target.value)}
                  placeholder="2026-12"
                  className="fv-input font-mono-num"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="st-date" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.statementDate')} *
                </label>
                <input
                  id="st-date"
                  type="date"
                  required
                  value={statementDate}
                  onChange={(e) => setStatementDate(e.target.value)}
                  className="fv-input font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="st-due" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.dueDate')} *
                </label>
                <input
                  id="st-due"
                  type="date"
                  required
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="fv-input font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="st-cash" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.snapshotAccount')} *
                </label>
                <select
                  id="st-cash"
                  required
                  value={stmtCashAccountId}
                  onChange={(e) => setStmtCashAccountId(e.target.value)}
                  className="fv-select"
                >
                  {selectableCashAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {ledgerText(a.name)} ({a.defaultCurrency})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MaskedNumberInput
                label={t('card.carried')}
                prefix={selectedStmtCard?.currency ?? 'CNY'}
                value={priorBalanceText}
                onChange={setPriorBalanceText}
              />
              <MaskedNumberInput
                label={t('card.charges')}
                required
                prefix={selectedStmtCard?.currency ?? 'CNY'}
                value={newChargesText}
                onChange={setNewChargesText}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MaskedNumberInput
                label={t('card.adjustments')}
                allowNegative
                prefix={selectedStmtCard?.currency ?? 'CNY'}
                value={adjustmentsText}
                onChange={setAdjustmentsText}
              />
              <MaskedNumberInput
                label={t('card.unbilled')}
                prefix={selectedStmtCard?.currency ?? 'CNY'}
                value={unbilledText}
                onChange={setUnbilledText}
              />
            </div>

            {statementPreviewTotal ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.total')}
                  <strong className="ml-1" style={{ color: 'var(--ink-primary)' }}>
                    <MaskedValue
                      value={formatMoney(locale, statementPreviewTotal.totalMinor, statementPreviewTotal.currency)}
                    />
                  </strong>
                </span>
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.principal')}
                  <strong className="ml-1" style={{ color: 'var(--accent)' }}>
                    <MaskedValue
                      value={formatMoney(locale, statementPreviewTotal.ownPrincipalMinor, statementPreviewTotal.currency)}
                    />
                  </strong>
                </span>
              </div>
            ) : null}
          </>
        ) : null}

        {tab === 'recurring' ? (
          <>
            <div className="grid grid-cols-3 gap-2">
              {RECURRING_OBLIGATION_KINDS.map((kind) => {
                const meta = recurringKindMeta[kind]
                const selected = obKind === kind
                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => setObKind(kind)}
                    className="flex flex-col items-start gap-1 rounded-[6px] border p-2.5 text-left transition-colors"
                    style={{
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                      borderColor: selected ? 'var(--accent-border)' : 'var(--border-hairline)'
                    }}
                  >
                    <div className="flex w-full flex-wrap items-center justify-between gap-1">
                      <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {meta.label}
                      </span>
                      <Badge tone={kind === 'other_mandatory' ? 'warn' : 'neutral'}>{meta.badge}</Badge>
                    </div>
                    <span className="text-[11px] leading-[1.4]" style={{ color: 'var(--ink-muted)' }}>
                      {meta.hint}
                    </span>
                  </button>
                )
              })}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="ob-name" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.ruleName')} *
                </label>
                <input
                  id="ob-name"
                  required
                  value={obName === payload?.obligation?.name ? ledgerText(obName) : obName}
                  onChange={(e) => setObName(e.target.value)}
                  placeholder={obKind === 'dca' ? t('card.dcaHint') : obKind === 'fixed_maturity' ? t('card.maturityHint') : t('card.mandatoryHint')}
                  className="fv-input"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="ob-cash" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.linkedCash')} *
                </label>
                <select
                  id="ob-cash"
                  required
                  value={obCashAccountId}
                  onChange={(e) => setObCashAccountId(e.target.value)}
                  className="fv-select"
                >
                  {selectableCashAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {ledgerText(a.name)} ({a.defaultCurrency})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <MaskedNumberInput
                label={t('card.amount')}
                required
                prefix={obCurrency}
                value={obAmountText}
                onChange={setObAmountText}
              />
              <div className="flex flex-col gap-1">
                <label htmlFor="ob-cur" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('currency')}
                </label>
                <select
                  id="ob-cur"
                  value={obCurrency}
                  onChange={(e) => setObCurrency(e.target.value as CurrencyCode)}
                  className="fv-select"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="ob-dom" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.day')}
                </label>
                <input
                  id="ob-dom"
                  type="number"
                  min={1}
                  max={31}
                  required
                  value={obDayOfMonth}
                  onChange={(e) => setObDayOfMonth(e.target.value)}
                  className="fv-input tabular-nums"
                />
              </div>
            </div>

            {obKind !== 'other_mandatory' ? (
              <div className="flex flex-col gap-1">
                <label htmlFor="ob-asset" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.asset')}
                </label>
                <select
                  id="ob-asset"
                  value={obTargetAssetId}
                  onChange={(e) => setObTargetAssetId(e.target.value)}
                  className="fv-select"
                >
                  <option value="">{t('card.none')}</option>
                  {assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.symbol} · {ledgerText(a.name)}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="grid grid-cols-3 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="ob-mode" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.execution')}
                </label>
                <select
                  id="ob-mode"
                  value={obRepayMode}
                  onChange={(e) => setObRepayMode(e.target.value as RepayMode)}
                  className="fv-select"
                >
                  {REPAY_MODES.map((m) => (
                    <option key={m} value={m}>
                      {m === 'auto_debit' ? t('card.autoConfirm') : t('card.manualConfirm')}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="ob-rem-days" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.remindDays')}
                </label>
                <input
                  id="ob-rem-days"
                  value={obRemindDays}
                  onChange={(e) => setObRemindDays(e.target.value)}
                  className="fv-input font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="ob-rem-time" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('card.remindTime')}
                </label>
                <input
                  id="ob-rem-time"
                  type="time"
                  value={obRemindTime}
                  onChange={(e) => setObRemindTime(e.target.value)}
                  className="fv-input font-mono-num"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="cc-notes"
                  className="text-[12px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('v1:r72.creditCard.notesLabel')}
                </label>
                <span className="font-mono-num text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {cardNotes.length}/500
                </span>
              </div>
              <textarea
                id="cc-notes"
                data-testid="cc-notes-input"
                rows={2}
                maxLength={500}
                disabled={privacyBlur}
                value={privacyBlur && cardNotes ? '••••••' : cardNotes}
                onChange={(e) => setCardNotes(e.target.value)}
                placeholder={t('v1:r72.creditCard.notesPlaceholder')}
                className="fv-input !h-auto resize-y py-1.5 text-[12px]"
              />
            </div>

            <label className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              <input
                type="checkbox"
                checked={obActive}
                onChange={(e) => setObActive(e.target.checked)}
              />
              <span>{t('card.enableRule')}</span>
            </label>
          </>
        ) : null}
      </form>
    </Dialog>
  )
}
