import { useTranslation } from 'react-i18next'
import { useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '@renderer/i18n/ipcErrorText'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CURRENCIES,
  RECURRING_OBLIGATION_KINDS,
  REPAY_MODES,
  type CurrencyCode,
  type RecurringObligationKind,
  type RecurringObligationRecord,
  type RepayMode
} from '@shared/types/domain'
import { MoneyMathError, formatMoneyErrorLocalized, fromMinorUnits, toMinorUnits } from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedNumberInput } from '../common/MaskedNumberInput'

export interface RecurringObligationModalPayload {
  obligation?: RecurringObligationRecord
  onSaved?: () => void
}

export interface RecurringObligationModalProps {
  open?: boolean
  onClose?: () => void
  initialPayload?: RecurringObligationModalPayload | null
  onSaved?: () => void
}

function parseRemindDaysText(raw: string): number[] {
  const nums = raw
    .split(/[\s,，]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 30)
  return nums.length > 0 ? Array.from(new Set(nums)).sort((a, b) => b - a) : [3, 1, 0]
}

function formatRemindDaysJson(json: string): string {
  try {
    const arr = JSON.parse(json) as unknown
    if (Array.isArray(arr)) {
      return arr.filter((n): n is number => typeof n === 'number').join(', ')
    }
  } catch {
    // Fallback
  }
  return '3, 1, 0'
}

export function RecurringObligationModal({
  open: controlledOpen,
  onClose: controlledClose,
  initialPayload,
  onSaved
}: RecurringObligationModalProps) {
  const { t } = useTranslation('obligationDialogs')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const activeModal = useAppStore((s) => s.activeModal)
  const storePayload = useAppStore((s) => s.modalPayload) as RecurringObligationModalPayload | null
  const closeStoreModal = useAppStore((s) => s.closeModal)
  const accounts = useAppStore((s) => s.accounts)
  const assets = useAppStore((s) => s.assets)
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
      label: t('recurring.mandatory.label'),
      hint: t('recurring.mandatory.hint'),
      badge: t('recurring.mandatory.badge')
    },
    dca: {
      label: t('recurring.dca.label'),
      hint: t('recurring.dca.hint'),
      badge: t('recurring.dca.badge')
    },
    fixed_maturity: {
      label: t('recurring.maturity.label'),
      hint: t('recurring.maturity.hint'),
      badge: t('recurring.maturity.badge')
    }
  }

  const open = controlledOpen ?? activeModal === 'recurring_obligation'
  const payload = initialPayload ?? (activeModal === 'recurring_obligation' ? storePayload : null)
  const handleClose = controlledClose ?? closeStoreModal

  const cashAccounts = useMemo(
    () => accounts.filter((a) => !a.archived && a.isLiquidCash),
    [accounts]
  )
  const selectableCashAccounts = cashAccounts.length > 0 ? cashAccounts : accounts.filter((a) => !a.archived)

  const initialOb = payload?.obligation
  const [obName, setObName] = useState(() => initialOb?.name ?? '')
  const [obKind, setObKind] = useState<RecurringObligationKind>(() => initialOb?.kind ?? 'other_mandatory')
  const [obTargetAssetId, setObTargetAssetId] = useState(() => initialOb?.targetAssetId ?? '')
  const [obCashAccountId, setObCashAccountId] = useState(
    () => initialOb?.linkedCashAccountId ?? selectableCashAccounts[0]?.id ?? ''
  )
  const [obAmountText, setObAmountText] = useState(() =>
    initialOb ? fromMinorUnits(initialOb.amountMinor, initialOb.currency) : ''
  )
  const [obCurrency, setObCurrency] = useState<CurrencyCode>(
    () => initialOb?.currency ?? selectableCashAccounts[0]?.defaultCurrency ?? 'CNY'
  )
  const [obDayOfMonth, setObDayOfMonth] = useState(() => String(initialOb?.dayOfMonth ?? 15))
  const [obRepayMode, setObRepayMode] = useState<RepayMode>(() => initialOb?.repayMode ?? 'manual')
  const [obRemindDays, setObRemindDays] = useState(() =>
    initialOb ? formatRemindDaysJson(initialOb.remindDaysJson) : '3, 1, 0'
  )
  const [obRemindTime, setObRemindTime] = useState(() => initialOb?.remindTimeHhmm ?? '09:00')
  const [obActive, setObActive] = useState(() => initialOb?.active ?? true)

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => setError(null), [locale])

  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    setError(null)
    setSubmitting(false)

    if (payload?.obligation) {
      const ob = payload.obligation
      setObName(ob.name)
      setObKind(ob.kind)
      setObTargetAssetId(ob.targetAssetId ?? '')
      setObCashAccountId(ob.linkedCashAccountId)
      setObAmountText(fromMinorUnits(ob.amountMinor, ob.currency))
      setObCurrency(ob.currency)
      setObDayOfMonth(String(ob.dayOfMonth))
      setObRepayMode(ob.repayMode)
      setObRemindDays(formatRemindDaysJson(ob.remindDaysJson))
      setObRemindTime(ob.remindTimeHhmm)
      setObActive(ob.active)
    } else {
      setObName('')
      setObKind('other_mandatory')
      setObTargetAssetId('')
      setObCashAccountId(selectableCashAccounts[0]?.id ?? '')
      setObAmountText('')
      setObCurrency(selectableCashAccounts[0]?.defaultCurrency ?? 'CNY')
      setObDayOfMonth('15')
      setObRepayMode('manual')
      setObRemindDays('3, 1, 0')
      setObRemindTime('09:00')
      setObActive(true)
    }
  }, [open, payload, selectableCashAccounts])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSubmitting(true)

    try {
      const cashAcct = obCashAccountId || selectableCashAccounts[0]?.id
      if (!cashAcct) {
        setError(t('recurring.missingAccount'))
        return
      }
      const amtMinor = toMinorUnits(obAmountText, obCurrency)
      if (amtMinor <= 0) {
        setError(t('recurring.invalidAmount'))
        return
      }
      const res = await runEpochGuarded(
        (api) =>
          api.upsertRecurringObligation({
            id: payload?.obligation?.id,
            name: obName.trim(),
            kind: obKind,
            targetAssetId: obKind === 'other_mandatory' ? null : obTargetAssetId || null,
            linkedCashAccountId: cashAcct,
            amountMinor: amtMinor,
            currency: obCurrency,
            dayOfMonth: Number(obDayOfMonth),
            repayMode: obRepayMode,
            remindDays: parseRemindDaysText(obRemindDays),
            remindTimeHhmm: obRemindTime,
            active: obActive
          }),
        () => {
          pushToast({
            tone: 'ok',
            title: payload?.obligation ? t('recurring.ruleUpdated') : t('recurring.ruleAdded')
          })
        }
      )
      if (!res) return
      if (!res.ok) {
        setError(
          res.error === 'VALIDATION_ERROR'
            ? t('recurring.invalidRule')
            : ipcErrorText(res.error, locale)
        )
        return
      }
      await Promise.all([loadObligationsData(), loadOverview()])
      payload?.onSaved?.()
      onSaved?.()
      handleClose()
    } catch (err) {
      setError(
        err instanceof MoneyMathError
          ? formatMoneyErrorLocalized(err.code, undefined, locale)
          : t('recurring.invalidNumber')
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('recurring.title')}
      description={t('recurring.description')}
      widthClass="max-w-[600px]"
      footer={
        <>
          <button type="button" onClick={handleClose} className="fv-btn fv-btn-ghost">
            {t('cancel')}
          </button>
          <button
            type="submit"
            form="recurring-obligation-modal-form"
            disabled={submitting}
            className="fv-btn fv-btn-primary"
          >
            {submitting ? t('saving') : t('recurring.save')}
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

      <form
        id="recurring-obligation-modal-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-3.5"
      >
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
              {t('recurring.ruleName')} *
            </label>
            <input
              id="ob-name"
              required
              readOnly={privacyBlur}
              value={
                privacyBlur
                  ? '••••••'
                  : obName === payload?.obligation?.name
                    ? ledgerText(obName)
                    : obName
              }
              onChange={(e) => {
                if (!privacyBlur) setObName(e.target.value)
              }}
              placeholder={
                obKind === 'dca'
                  ? t('recurring.dcaHint')
                  : obKind === 'fixed_maturity'
                    ? t('recurring.maturityHint')
                    : t('recurring.mandatoryHint')
              }
              className="fv-input"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="ob-cash" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('recurring.linkedCash')} *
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
                  {privacyBlur ? '••••••' : ledgerText(a.name)} ({a.defaultCurrency})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <MaskedNumberInput
            label={t('recurring.amount')}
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
              {t('recurring.day')}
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
              {t('recurring.asset')}
            </label>
            <select
              id="ob-asset"
              value={obTargetAssetId}
              onChange={(e) => setObTargetAssetId(e.target.value)}
              className="fv-select"
            >
              <option value="">{t('recurring.none')}</option>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {privacyBlur ? '••••••' : `${a.symbol} · ${ledgerText(a.name)}`}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div className="grid grid-cols-3 gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="ob-mode" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('recurring.execution')}
            </label>
            <select
              id="ob-mode"
              value={obRepayMode}
              onChange={(e) => setObRepayMode(e.target.value as RepayMode)}
              className="fv-select"
            >
              {REPAY_MODES.map((m) => (
                <option key={m} value={m}>
                  {m === 'auto_debit' ? t('recurring.autoConfirm') : t('recurring.manualConfirm')}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="ob-rem-days" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('recurring.remindDays')}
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
              {t('recurring.remindTime')}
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

        <label className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
          <input
            type="checkbox"
            checked={obActive}
            onChange={(e) => setObActive(e.target.checked)}
          />
          <span>{t('recurring.enableRule')}</span>
        </label>
      </form>
    </Dialog>
  )
}
