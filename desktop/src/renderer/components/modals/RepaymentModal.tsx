import { useTranslation } from 'react-i18next'
import { useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '@renderer/i18n/ipcErrorText'
import { formatDate, formatMoney } from '@shared/i18n/formatters'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftRight, Info } from 'lucide-react'
import {
  CURRENCIES,
  type CurrencyCode,
  type ObligationInstanceRecord
} from '@shared/types/domain'
import { getTodayIsoInTimezone, resolveFxRateMicros } from '@shared/engine/obligations'
import {
  FX_SCALE,
  MoneyMathError,
  formatMoneyErrorLocalized,
  fromFxMicros,
  fromMinorUnits,
  toFxMicros,
  toMinorUnits,
  validateRepaymentConservation
} from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue } from '../common/MaskedValue'

export interface RepaymentModalPayload {
  targetKind?: 'obligation_instance'
  remainingMinor?: number
  obligationInstance?: ObligationInstanceRecord
  obligationName?: string
  onCompleted?: () => void
}

export interface RepaymentModalProps {
  open?: boolean
  onClose?: () => void
  initialPayload?: RepaymentModalPayload | null
  onCompleted?: () => void
}

function createIdempotencyKey(): string {
  return `repay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function RepaymentModal({
  open: controlledOpen,
  onClose: controlledClose,
  initialPayload,
  onCompleted
}: RepaymentModalProps) {
  const { t } = useTranslation('obligationDialogs')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const activeModal = useAppStore((s) => s.activeModal)
  const storePayload = useAppStore((s) => s.modalPayload) as RepaymentModalPayload | null
  const closeStoreModal = useAppStore((s) => s.closeModal)
  const accounts = useAppStore((s) => s.accounts)
  const cashBalances = useAppStore((s) => s.cashBalances)
  const obligationInstances = useAppStore((s) => s.obligationInstances)
  const recurringObligations = useAppStore((s) => s.recurringObligations)
  const fxRates = useAppStore((s) => s.fxRates)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadObligationsData = useAppStore((s) => s.loadObligationsData)
  const loadHoldingsData = useAppStore((s) => s.loadHoldingsData)
  const loadOverview = useAppStore((s) => s.loadOverview)
  const pushToast = useAppStore((s) => s.pushToast)

  const open = controlledOpen ?? activeModal === 'repayment'
  const payload = initialPayload ?? (activeModal === 'repayment' ? storePayload : null)
  const handleClose = controlledClose ?? closeStoreModal

  const cashAccounts = useMemo(() => {
    const liquid = accounts.filter((a) => !a.archived && a.isLiquidCash)
    return liquid.length > 0 ? liquid : accounts.filter((a) => !a.archived)
  }, [accounts])

  const [selectedInstanceId, setSelectedInstanceId] = useState('')
  const [cashAccountId, setCashAccountId] = useState('')
  const [billCurrency, setBillCurrency] = useState<CurrencyCode>('CNY')
  const [cashCurrency, setCashCurrency] = useState<CurrencyCode>('CNY')
  const [billOffsetText, setBillOffsetText] = useState('')
  const [cashDeductedText, setCashDeductedText] = useState('')
  const [fxRateText, setFxRateText] = useState('1.000000')
  const [paidDate, setPaidDate] = useState('')
  const [note, setNote] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => setError(null), [locale])

  const wasOpenRef = useRef(false)
  const fxSuggestedRef = useRef<string>('')

  const getInstanceRemainingMinor = useCallback(
    (inst: ObligationInstanceRecord | null): number => {
      if (!inst) return 0
      if (inst.remainingMinor !== undefined) return inst.remainingMinor
      if (payload?.remainingMinor !== undefined && payload.obligationInstance?.id === inst.id) {
        return payload.remainingMinor
      }
      return inst.expectedAmountMinor
    },
    [payload]
  )

  const openInstances = useMemo(
    () =>
      obligationInstances.filter(
        (i) => i.status !== 'paid' && i.status !== 'skipped' && (i.remainingMinor ?? i.expectedAmountMinor) > 0
      ),
    [obligationInstances]
  )

  const applySelectedInstance = useCallback(
    (inst: ObligationInstanceRecord | null, remMinor: number, resetIdempotency = false) => {
      setSelectedInstanceId(inst?.id ?? '')
      const cur: CurrencyCode = inst?.currency ?? 'CNY'
      setBillCurrency(cur)
      const acctId = inst?.linkedCashAccountIdSnapshot || cashAccounts[0]?.id || ''
      setCashAccountId(acctId)
      const acctCur: CurrencyCode = cashAccounts.find((a) => a.id === acctId)?.defaultCurrency ?? cur
      setCashCurrency(acctCur)
      const amtStr = remMinor > 0 ? fromMinorUnits(remMinor, cur) : ''
      setBillOffsetText(amtStr)
      setCashDeductedText(acctCur === cur ? amtStr : '')
      setFxRateText('1.000000')
      fxSuggestedRef.current = ''
      if (resetIdempotency) {
        setIdempotencyKey(createIdempotencyKey())
      }
    },
    [cashAccounts]
  )

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true

    setError(null)
    setSubmitting(false)
    setIdempotencyKey(createIdempotencyKey())
    const today = getTodayIsoInTimezone(new Date(), 'Asia/Shanghai')
    setPaidDate(today)
    setNote('')

    const inst = payload?.obligationInstance ?? openInstances[0] ?? obligationInstances[0] ?? null
    const rem = inst
      ? (payload?.obligationInstance && payload.remainingMinor !== undefined
          ? payload.remainingMinor
          : (inst.remainingMinor ?? inst.expectedAmountMinor))
      : 0
    applySelectedInstance(inst, rem, false)
  }, [open, payload, obligationInstances, openInstances, applySelectedInstance])

  const isCrossCurrency = billCurrency !== cashCurrency

  useEffect(() => {
    if (!open) return
    if (!isCrossCurrency) {
      if (fxSuggestedRef.current !== 'SAME') {
        setFxRateText('1.000000')
        fxSuggestedRef.current = 'SAME'
      }
      return
    }
    const pairKey = `${billCurrency}/${cashCurrency}`
    if (fxSuggestedRef.current === pairKey) return
    const fxMap: Record<string, number> = {}
    for (const r of fxRates) {
      fxMap[r.pair] = r.manualOverrideMicros ?? r.rateMicros
    }
    const rateMicros = resolveFxRateMicros(billCurrency, cashCurrency, fxMap)
    if (rateMicros !== null) {
      setFxRateText(fromFxMicros(rateMicros))
    } else {
      setFxRateText('')
    }
    fxSuggestedRef.current = pairKey
  }, [open, isCrossCurrency, billCurrency, cashCurrency, fxRates])

  const selectedInstance = useMemo(
    () => obligationInstances.find((i) => i.id === selectedInstanceId) ?? payload?.obligationInstance ?? null,
    [obligationInstances, selectedInstanceId, payload]
  )

  const selectedCashBalance = useMemo(
    () => cashBalances.find((b) => b.accountId === cashAccountId && b.currency === cashCurrency) ?? null,
    [cashBalances, cashAccountId, cashCurrency]
  )

  const referenceRemainingMinor: number | null = useMemo(
    () => (selectedInstance ? getInstanceRemainingMinor(selectedInstance) : null),
    [selectedInstance, getInstanceRemainingMinor]
  )

  const handleCashAccountChange = (nextAccountId: string) => {
    setCashAccountId(nextAccountId)
    const acct = cashAccounts.find((a) => a.id === nextAccountId)
    if (acct) {
      setCashCurrency(acct.defaultCurrency)
      if (acct.defaultCurrency === billCurrency) {
        setCashDeductedText(billOffsetText)
      }
    }
  }

  const handleBillOffsetChange = (nextVal: string) => {
    setBillOffsetText(nextVal)
    if (!isCrossCurrency) {
      setCashDeductedText(nextVal)
    }
  }

  const handleQuickFill = (kind: 'half' | 'full') => {
    if (referenceRemainingMinor === null || referenceRemainingMinor <= 0) return
    const targetMinor =
      kind === 'full' ? referenceRemainingMinor : Math.max(1, Math.floor(referenceRemainingMinor / 2))
    const formatted = fromMinorUnits(targetMinor, billCurrency)
    setBillOffsetText(formatted)
    if (!isCrossCurrency) {
      setCashDeductedText(formatted)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSubmitting(true)

    try {
      if (!cashAccountId) {
        setError(t('payment.selectAccount'))
        return
      }
      if (!selectedInstance) {
        setError(t('payment.selectBill'))
        return
      }
      if (referenceRemainingMinor === null || referenceRemainingMinor <= 0) {
        setError(t('payment.paidAlready'))
        return
      }

      let billOffsetMinor: number
      try {
        billOffsetMinor = toMinorUnits(billOffsetText, billCurrency)
      } catch (parseErr) {
        setError(
          parseErr instanceof MoneyMathError
            ? formatMoneyErrorLocalized(parseErr.code, t('payment.applied'), locale)
            : formatMoneyErrorLocalized('INVALID_DECIMAL', t('payment.applied'), locale)
        )
        return
      }
      if (billOffsetMinor > referenceRemainingMinor) {
        setError(t('payment.exceedsBalance'))
        return
      }

      let cashDeductedMinor: number
      if (isCrossCurrency) {
        try {
          cashDeductedMinor = toMinorUnits(cashDeductedText, cashCurrency)
        } catch (parseErr) {
          setError(
            parseErr instanceof MoneyMathError
              ? formatMoneyErrorLocalized(parseErr.code, t('payment.debited'), locale)
              : formatMoneyErrorLocalized('INVALID_DECIMAL', t('payment.debited'), locale)
          )
          return
        }
      } else {
        cashDeductedMinor = billOffsetMinor
      }

      let fxRateMicros: number
      if (isCrossCurrency) {
        try {
          fxRateMicros = toFxMicros(fxRateText)
        } catch (parseErr) {
          setError(
            parseErr instanceof MoneyMathError
              ? formatMoneyErrorLocalized(parseErr.code, t('payment.rate'), locale)
              : formatMoneyErrorLocalized('INVALID_DECIMAL', t('payment.rate'), locale)
          )
          return
        }
      } else {
        fxRateMicros = FX_SCALE
      }

      if (billOffsetMinor <= 0 || cashDeductedMinor <= 0) {
        setError(t('payment.positiveAmounts'))
        return
      }
      if (fxRateMicros <= 0) {
        setError(t('payment.positiveRate'))
        return
      }

      const conservation = validateRepaymentConservation({
        billCurrency,
        billOffsetMinor,
        cashCurrency,
        cashDeductedMinor,
        fxRateMicros
      })
      if (!conservation.ok) {
        setError(isCrossCurrency ? t('payment.mismatch') : t('payment.sameCurrency'))
        return
      }

      const res = await runEpochGuarded(
        (api) =>
          api.recordRepayment({
            targetKind: 'obligation_instance',
            cardId: null,
            statementId: null,
            obligationInstanceId: selectedInstance.id,
            cashAccountId,
            billCurrency,
            billOffsetMinor,
            cashCurrency,
            cashDeductedMinor,
            fxRateMicros,
            paidDate,
            idempotencyKey,
            note: note.trim() || null
          }),
        () => {
          pushToast({ tone: 'ok', title: t('payment.saved') })
        }
      )

      if (!res) return
      if (!res.ok) {
        if (res.error === 'OVERPAYMENT_ERROR') {
          setError(t('payment.exceedsBalance'))
        } else if (res.error === 'CONFLICT' && selectedInstance?.status === 'skipped') {
          setError(t('payment.skipped'))
        } else {
          setError(res.error === 'VALIDATION_ERROR' ? t('payment.invalidDetails') : ipcErrorText(res.error))
        }
        return
      }

      await Promise.all([loadObligationsData(), loadHoldingsData(), loadOverview()])
      payload?.onCompleted?.()
      onCompleted?.()
      handleClose()
    } catch (err) {
      setError(
        err instanceof MoneyMathError
          ? formatMoneyErrorLocalized(err.code, undefined, locale)
          : t('payment.invalid')
      )
    } finally {
      setSubmitting(false)
    }
  }

  const submitDisabled =
    submitting || referenceRemainingMinor === null || referenceRemainingMinor <= 0

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('payment.title')}
      description={t('payment.description')}
      widthClass="max-w-[560px]"
      footer={
        <>
          <button type="button" onClick={handleClose} className="fv-btn fv-btn-ghost">
            {t('cancel')}
          </button>
          <button
            type="submit"
            form="repayment-modal-form"
            disabled={submitDisabled}
            className="fv-btn fv-btn-primary"
          >
            {submitting ? t('payment.recording') : t('payment.confirm')}
          </button>
        </>
      }
    >
      {error ? (
        <div
          role="alert"
          className="mb-3 rounded-[6px] border px-3 py-2 text-[12px]"
          style={{
            backgroundColor: 'var(--status-danger-soft)',
            borderColor: 'var(--status-danger-border)',
            color: 'var(--status-danger)'
          }}
        >
          {error}
        </div>
      ) : null}

      <form id="repayment-modal-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor="rep-inst" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('payment.chooseBill')} *
            </label>
            <select
              id="rep-inst"
              required
              value={selectedInstanceId}
              onChange={(e) => {
                const nextId = e.target.value
                const inst = obligationInstances.find((i) => i.id === nextId) ?? null
                applySelectedInstance(inst, getInstanceRemainingMinor(inst), true)
              }}
              className="fv-select"
            >
              <option value="">{t('payment.billPlaceholder')}</option>
              {obligationInstances.map((inst) => {
                const ob = recurringObligations.find((o) => o.id === inst.obligationId)
                const rem = getInstanceRemainingMinor(inst)
                return (
                  <option key={inst.id} value={inst.id}>
                    {privacyBlur ? '••••••' : ledgerText(ob?.name ?? payload?.obligationName ?? inst.obligationId)} · {inst.cycleKey} ·{' '}
                    {t('payment.due', { date: formatDate(locale, inst.dueDate) })}
                    {rem <= 0 || inst.status === 'paid' ? ' ' + t('payment.paid') : ''}
                  </option>
                )
              })}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="rep-date" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('payment.date')} *
            </label>
            <input
              id="rep-date"
              type="date"
              required
              value={paidDate}
              onChange={(e) => setPaidDate(e.target.value)}
              className="fv-input font-mono-num"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="rep-cash-acct" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('payment.cashAccount')} *
            </label>
            <select
              id="rep-cash-acct"
              required
              value={cashAccountId}
              onChange={(e) => handleCashAccountChange(e.target.value)}
              className="fv-select"
            >
              {cashAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {privacyBlur ? '••••••' : `${ledgerText(a.name)} (${ledgerText(a.institution)} · ${a.defaultCurrency})`}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="rep-cash-cur" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('payment.currency')}
            </label>
            <select
              id="rep-cash-cur"
              value={cashCurrency}
              onChange={(e) => setCashCurrency(e.target.value as CurrencyCode)}
              className="fv-select"
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>

        {selectedCashBalance ? (
          <div
            className="flex flex-wrap items-center justify-between gap-1 rounded-[6px] border px-3 py-1.5 text-[12px]"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <span style={{ color: 'var(--ink-secondary)' }}>{t('payment.available')}</span>
            <span className="font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
              <MaskedValue value={formatMoney(locale, selectedCashBalance.availableMinor, selectedCashBalance.currency)} />
            </span>
          </div>
        ) : null}

        <div className="space-y-2">
          <div className="flex items-end gap-2">
            <MaskedNumberInput
              className="flex-1"
              label={t('payment.appliedLabel', { billCurrency })}
              required
              prefix={billCurrency}
              value={billOffsetText}
              onChange={handleBillOffsetChange}
            />
            {referenceRemainingMinor !== null && referenceRemainingMinor > 0 ? (
              <div className="flex gap-1 pb-0.5">
                <button
                  type="button"
                  onClick={() => handleQuickFill('half')}
                  className="fv-btn !h-8 !px-2 !text-[11.5px]"
                >
                  {t('payment.half')}
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickFill('full')}
                  className="fv-btn !h-8 !px-2 !text-[11.5px]"
                >
                  {t('payment.full')}
                </button>
              </div>
            ) : null}
          </div>

          <div
            className="text-[11.5px]"
            style={{
              color:
                referenceRemainingMinor === null
                  ? 'var(--ink-muted)'
                  : referenceRemainingMinor > 0
                    ? 'var(--ink-muted)'
                    : 'var(--status-ok)'
            }}
          >
            {referenceRemainingMinor === null ? (
              t('payment.chooseHint')
            ) : referenceRemainingMinor > 0 ? (
              <>
                {t('payment.verified')}{' '}
                <MaskedValue value={formatMoney(locale, referenceRemainingMinor, billCurrency)} />
              </>
            ) : (
              t('payment.settled')
            )}
          </div>
        </div>

        {isCrossCurrency ? (
          <div
            className="space-y-2.5 rounded-[6px] border p-3"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)'
            }}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--accent)' }}>
                <ArrowLeftRight size={13} strokeWidth={1.85} />
                {t('payment.crossCurrency', { billCurrency, cashCurrency })}
              </span>
              <Badge tone="accent">{t('payment.debitBadge')}</Badge>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <MaskedNumberInput
                label={t('payment.debitLabel', { cashCurrency })}
                required
                prefix={cashCurrency}
                value={cashDeductedText}
                onChange={setCashDeductedText}
              />
              <MaskedNumberInput
                label={t('payment.rateLabel', { billCurrency, cashCurrency })}
                required
                placeholder={t('payment.rateHint')}
                value={fxRateText}
                onChange={setFxRateText}
              />
            </div>
            <p className="m-0 flex items-start gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              <Info size={13} strokeWidth={1.75} className="mt-0.5 shrink-0" />
              {t('payment.actuals')}
            </p>
          </div>
        ) : null}

        <div className="flex flex-col gap-1">
          <label htmlFor="rep-note" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
            {t('payment.note')}
          </label>
          <input
            id="rep-note"
            readOnly={privacyBlur}
            value={privacyBlur ? '••••••' : note}
            onChange={(e) => {
              if (!privacyBlur) setNote(e.target.value)
            }}
            placeholder={t('payment.noteHint')}
            className="fv-input"
          />
        </div>
      </form>
    </Dialog>
  )
}
