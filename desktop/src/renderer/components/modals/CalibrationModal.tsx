import { useTranslation } from 'react-i18next'
import { useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '@renderer/i18n/ipcErrorText'
import { formatDate, formatMoney } from '@shared/i18n/formatters'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, Landmark, SlidersHorizontal } from 'lucide-react'
import {
  CALIBRATION_ENTRY_KINDS,
  CURRENCIES,
  type CalibrationEntryKind,
  type CurrencyCode,
  type FxRateRecord
} from '@shared/types/domain'
import {
  FX_SCALE,
  FX_SCALE_BIGINT,
  MoneyMathError,
  formatMoneyErrorLocalized,
  fromFxMicros,
  mulDivHalfEven,
  toFxMicros,
  toMinorUnits
} from '@shared/engine/money'
import { Dialog } from '../common/Dialog'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue } from '../common/MaskedValue'
import { useAppStore } from '../../stores/useAppStore'

type CalibrationTab = 'cash_checkpoint' | 'asset_calibration'

function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function lookupLiveFxText(
  fromCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRates: FxRateRecord[]
): string {
  if (fromCurrency === baseCurrency) return '1.000000'
  const direct = fxRates.find((r) => r.pair === `${fromCurrency}/${baseCurrency}`)
  if (direct) {
    const micros = direct.manualOverrideMicros ?? direct.rateMicros
    if (micros > 0) return fromFxMicros(micros)
  }
  const inverse = fxRates.find((r) => r.pair === `${baseCurrency}/${fromCurrency}`)
  if (inverse) {
    const invMicros = inverse.manualOverrideMicros ?? inverse.rateMicros
    if (invMicros > 0) {
      const inverted = Number(mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(invMicros)))
      if (inverted > 0) return fromFxMicros(inverted)
    }
  }
  return ''
}

export interface CalibrationModalProps {
  open?: boolean
  onClose?: () => void
}

export function CalibrationModal({ open: openProp, onClose }: CalibrationModalProps) {
  const { t } = useTranslation('obligationDialogs')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const activeModal = useAppStore((s) => s.activeModal)
  const modalPayload = useAppStore((s) => s.modalPayload)
  const closeModal = useAppStore((s) => s.closeModal)
  const accounts = useAppStore((s) => s.accounts)
  const assets = useAppStore((s) => s.assets)
  const fxRates = useAppStore((s) => s.fxRates)
  const settings = useAppStore((s) => s.settings)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const pushToast = useAppStore((s) => s.pushToast)

  const kindLabels: Record<CalibrationEntryKind, string> = {
    CONTRIBUTION: t('calibration.kind.CONTRIBUTION'),
    REDEMPTION: t('calibration.kind.REDEMPTION'),
    VALUATION: t('calibration.kind.VALUATION'),
    CALIBRATION: t('calibration.kind.CALIBRATION')
  }

  const isOpen = openProp ?? activeModal === 'calibration'
  const handleClose = onClose ?? closeModal
  const baseCurrency = settings?.baseCurrency ?? 'CNY'

  const liquidAccounts = useMemo(() => accounts.filter((a) => a.isLiquidCash), [accounts])
  const calibrationAssets = useMemo(() => {
    const cal = assets.filter((a) => a.trackingMode === 'calibration')
    return cal.length > 0 ? cal : assets
  }, [assets])

  const [tab, setTab] = useState<CalibrationTab>('cash_checkpoint')
  const [observedDate, setObservedDate] = useState(todayIso())
  const [note, setNote] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => setFormError(null), [locale])
  const [submitting, setSubmitting] = useState(false)

  // Tab 1: Cash Checkpoint fields
  const [cashAccountId, setCashAccountId] = useState('')
  const [cashCurrency, setCashCurrency] = useState<CurrencyCode>('CNY')
  const [observedTotalStr, setObservedTotalStr] = useState('')
  const [frozenStr, setFrozenStr] = useState('0')

  // Tab 2: Asset Calibration fields
  const [calAssetId, setCalAssetId] = useState('')
  const [entryKind, setEntryKind] = useState<CalibrationEntryKind>('VALUATION')
  const [observedBalanceStr, setObservedBalanceStr] = useState('')
  const [principalCostStr, setPrincipalCostStr] = useState('')
  const [flowAmountStr, setFlowAmountStr] = useState('')
  const [linkedCashAccountId, setLinkedCashAccountId] = useState<string>('')
  const [calFxStr, setCalFxStr] = useState('')
  const [calFxManuallyEdited, setCalFxManuallyEdited] = useState(false)
  const wasOpenRef = useRef(false)

  // Invariant: Initialize draft fields ONLY on closed -> open transition (never reset on background refreshes!)
  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = isOpen
    if (!isOpen || wasOpen) return

    setFormError(null)
    setObservedDate(todayIso())
    setNote('')

    const preAssetId = typeof modalPayload?.assetId === 'string' ? modalPayload.assetId : ''
    const preAccId = typeof modalPayload?.accountId === 'string' ? modalPayload.accountId : ''
    const resolvedCalAssetId = preAssetId || calibrationAssets[0]?.id || ''
    if (preAssetId) {
      setTab('asset_calibration')
    } else {
      setTab('cash_checkpoint')
    }
    setCalAssetId(resolvedCalAssetId)

    const defaultCashAcc =
      accounts.find((a) => a.id === preAccId) ?? liquidAccounts[0] ?? accounts[0] ?? null
    setCashAccountId(defaultCashAcc?.id ?? '')
    setCashCurrency(defaultCashAcc?.defaultCurrency ?? baseCurrency)
    setObservedTotalStr('')
    setFrozenStr('0')

    const initialCalAsset = assets.find((a) => a.id === resolvedCalAssetId)
    const initialCalCurrency = initialCalAsset?.currency ?? baseCurrency
    setEntryKind('VALUATION')
    setObservedBalanceStr('')
    setPrincipalCostStr('')
    setFlowAmountStr('')
    setLinkedCashAccountId('')
    setCalFxStr(lookupLiveFxText(initialCalCurrency, baseCurrency, fxRates))
    setCalFxManuallyEdited(false)
  }, [accounts, assets, baseCurrency, calibrationAssets, fxRates, isOpen, liquidAccounts, modalPayload])

  const selectedCalAsset = useMemo(
    () => assets.find((a) => a.id === calAssetId) ?? null,
    [assets, calAssetId]
  )
  const calCurrency: CurrencyCode = selectedCalAsset?.currency ?? baseCurrency
  const isHistoricalDate = Boolean(observedDate && observedDate < todayIso())

  const handleObservedDateChange = (nextDate: string) => {
    setObservedDate(nextDate)
    if (!calFxManuallyEdited) {
      if (nextDate && nextDate < todayIso()) {
        setCalFxStr('')
      } else {
        setCalFxStr(lookupLiveFxText(calCurrency, baseCurrency, fxRates))
      }
    }
  }

  const previewAvailableMinor = useMemo(() => {
    if (!observedTotalStr.trim()) return null
    try {
      const total = toMinorUnits(observedTotalStr, cashCurrency)
      const frozen = frozenStr.trim() ? toMinorUnits(frozenStr, cashCurrency) : 0
      return total - frozen
    } catch {
      return null
    }
  }, [cashCurrency, frozenStr, observedTotalStr])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting) return
    setFormError(null)

    const maxAllowedDate = todayIso()
    if (!observedDate || observedDate > maxAllowedDate) {
      setFormError(t('calibration.maxDate', { date: formatDate(locale, maxAllowedDate) }))
      return
    }

    if (tab === 'cash_checkpoint') {
      if (!cashAccountId) {
        setFormError(t('calibration.selectCash'))
        return
      }
      let totalMinor: number
      let frozenMinor: number
      let activeCashField = t('calibration.statementTotal')
      try {
        totalMinor = toMinorUnits(observedTotalStr, cashCurrency)
        activeCashField = t('calibration.frozen')
        frozenMinor = frozenStr.trim() ? toMinorUnits(frozenStr, cashCurrency) : 0
      } catch (err) {
        setFormError(
          err instanceof MoneyMathError
            ? formatMoneyErrorLocalized(err.code, activeCashField, locale)
            : t('calibration.invalidField', { field: activeCashField })
        )
        return
      }
      if (frozenMinor < 0) {
        setFormError(t('calibration.negativeFrozen'))
        return
      }
      if (totalMinor >= 0 && frozenMinor > totalMinor) {
        setFormError(t('calibration.exceedsTotal'))
        return
      }

      setSubmitting(true)
      const res = await runEpochGuarded(
        (api) =>
          api.recordCashCheckpoint({
            accountId: cashAccountId,
            currency: cashCurrency,
            observedDate,
            observedTotalBalanceMinor: totalMinor,
            frozenBalanceMinor: frozenMinor,
            note: note.trim() || null
          }),
        () => {
          pushToast({ tone: 'ok', title: t('calibration.cashSaved') })
        }
      )
      setSubmitting(false)

      if (res && res.ok) {
        handleClose()
        await loadWorkbenchData()
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        if (res.error === 'STALE_GENERATION') {
          setFormError(t('calibration.stale'))
        } else if (res.error === 'VALIDATION_ERROR') {
          setFormError(t('calibration.invalidCash'))
        } else {
          setFormError(res.error === 'INTERNAL_ERROR' ? t('calibration.cashFailed') : ipcErrorText(res.error))
        }
      }
      return
    }

    // Tab 2: Asset calibration (Track B: fixed deposits, bank wealth, real estate)
    if (!calAssetId) {
      setFormError(t('calibration.selectAsset'))
      return
    }

    let observedBalanceMinor: number
    let principalCostMinor: number
    let flowAmountMinor: number | undefined
    let txFxRateMicros: number | undefined = calCurrency === baseCurrency ? FX_SCALE : undefined
    let activeCalField = t('calibration.latestValue')
    try {
      observedBalanceMinor = toMinorUnits(observedBalanceStr, calCurrency)
      activeCalField = t('calibration.investedPrincipal')
      principalCostMinor = principalCostStr.trim()
        ? toMinorUnits(principalCostStr, calCurrency)
        : Math.max(0, observedBalanceMinor)
      if ((entryKind === 'CONTRIBUTION' || entryKind === 'REDEMPTION') && flowAmountStr.trim()) {
        activeCalField = entryKind === 'CONTRIBUTION' ? t('calibration.depositAmount') : t('calibration.redeemAmount')
        flowAmountMinor = toMinorUnits(flowAmountStr, calCurrency)
      }
      if (calCurrency !== baseCurrency) {
        if (isHistoricalDate) {
          // Historical dates: only send explicit manual FX override when user typed one; otherwise let backend resolve fx_history!
          if (calFxManuallyEdited && calFxStr.trim()) {
            activeCalField = t('calibration.fx')
            const parsedFx = toFxMicros(calFxStr)
            if (parsedFx <= 0) {
              setFormError(t('calibration.invalidFx', { calCurrency, baseCurrency }))
              return
            }
            txFxRateMicros = parsedFx
          } else {
            txFxRateMicros = undefined
          }
        } else {
          if (!calFxStr.trim()) {
            setFormError(t('calibration.missingFx', { calCurrency, baseCurrency }))
            return
          }
          activeCalField = t('calibration.fx')
          const parsedFx = toFxMicros(calFxStr)
          if (parsedFx <= 0) {
            setFormError(t('calibration.invalidFx', { calCurrency, baseCurrency }))
            return
          }
          txFxRateMicros = parsedFx
        }
      }
    } catch (err) {
      setFormError(
        err instanceof MoneyMathError
          ? formatMoneyErrorLocalized(err.code, activeCalField, locale)
          : t('calibration.invalidField', { field: activeCalField })
      )
      return
    }

    setSubmitting(true)
    const res = await runEpochGuarded(
      (api) =>
        api.recordCalibration({
          assetId: calAssetId,
          entryKind,
          observedDate,
          observedBalanceMinor,
          principalCostMinor,
          flowAmountMinor,
          linkedCashAccountId: linkedCashAccountId || null,
          txFxRateMicros,
          note: note.trim() || null
        }),
      () => {
        pushToast({ tone: 'ok', title: t('calibration.assetSaved') })
      }
    )
    setSubmitting(false)

    if (res && res.ok) {
      handleClose()
      await loadWorkbenchData()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      if (res.error === 'MISSING_HISTORICAL_FX') {
        setFormError(t('calibration.noHistoricalRate', { calCurrency, baseCurrency }))
      } else if (res.error === 'STALE_GENERATION') {
        setFormError(t('calibration.stale'))
      } else if (res.error === 'VALIDATION_ERROR') {
        setFormError(t('calibration.invalidAsset'))
      } else {
        setFormError(res.error === 'INTERNAL_ERROR' ? t('calibration.assetFailed') : ipcErrorText(res.error))
      }
    }
  }

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={t('calibration.title')}
      description={t('calibration.description')}
      widthClass="max-w-[540px]"
      footer={
        <>
          <button type="button" onClick={handleClose} className="fv-btn">
            {t('cancel')}
          </button>
          <button
            type="submit"
            form="calibration-form"
            disabled={submitting}
            className="fv-btn fv-btn-primary"
          >
            {submitting ? t('saving') : t('calibration.save')}
          </button>
        </>
      }
    >
      <form id="calibration-form" onSubmit={handleSubmit} className="flex flex-col gap-3.5">
        {/* Tabs */}
        <div
          role="tablist"
          className="grid grid-cols-2 gap-1 rounded-[6px] border p-1"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'cash_checkpoint'}
            onClick={() => {
              setTab('cash_checkpoint')
              setFormError(null)
            }}
            className="flex items-center justify-center gap-1.5 rounded-[4px] py-1.5 text-[12.5px] font-medium transition-colors"
            style={{
              backgroundColor: tab === 'cash_checkpoint' ? 'var(--bg-surface)' : 'transparent',
              color: tab === 'cash_checkpoint' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              boxShadow: tab === 'cash_checkpoint' ? 'var(--shadow-sm)' : 'none'
            }}
          >
            <Landmark size={13.5} strokeWidth={1.75} />
            <span>{t('calibration.cashTab')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'asset_calibration'}
            onClick={() => {
              setTab('asset_calibration')
              setFormError(null)
            }}
            className="flex items-center justify-center gap-1.5 rounded-[4px] py-1.5 text-[12.5px] font-medium transition-colors"
            style={{
              backgroundColor: tab === 'asset_calibration' ? 'var(--bg-surface)' : 'transparent',
              color: tab === 'asset_calibration' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              boxShadow: tab === 'asset_calibration' ? 'var(--shadow-sm)' : 'none'
            }}
          >
            <SlidersHorizontal size={13.5} strokeWidth={1.75} />
            <span>{t('calibration.assetTab')}</span>
          </button>
        </div>

        {formError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
            <span>{formError}</span>
          </div>
        ) : null}

        {tab === 'cash_checkpoint' ? (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1 sm:col-span-2">
                <label htmlFor="cp-account" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('calibration.cashAccount')} *
                </label>
                <select
                  id="cp-account"
                  value={cashAccountId}
                  onChange={(e) => {
                    const id = e.target.value
                    setCashAccountId(id)
                    const found = accounts.find((a) => a.id === id)
                    if (found) setCashCurrency(found.defaultCurrency)
                  }}
                  className="fv-select"
                  required
                >
                  {(liquidAccounts.length > 0 ? liquidAccounts : accounts).map((a) => (
                    <option key={a.id} value={a.id}>
                      {ledgerText(a.name)} ({ledgerText(a.institution)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="cp-curr" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('currency')} *
                </label>
                <select
                  id="cp-curr"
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <MaskedNumberInput
                label={t('calibration.totalLabel', { cashCurrency })}
                value={observedTotalStr}
                onChange={setObservedTotalStr}
                prefix={cashCurrency}
                allowNegative
                required
              />
              <MaskedNumberInput
                label={t('calibration.frozenLabel', { cashCurrency })}
                value={frozenStr}
                onChange={setFrozenStr}
                prefix={cashCurrency}
              />
            </div>

            {previewAvailableMinor !== null ? (
              <div
                className="flex items-center justify-between rounded-[6px] border px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {t('calibration.available')}
                </span>
                <MaskedValue
                  value={formatMoney(locale, previewAvailableMinor, cashCurrency)}
                  className="font-semibold"
                />
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="cal-asset" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('calibration.asset')} *
                </label>
                <select
                  id="cal-asset"
                  value={calAssetId}
                  onChange={(e) => {
                    const nextId = e.target.value
                    setCalAssetId(nextId)
                    const ast = assets.find((a) => a.id === nextId)
                    if (ast) {
                      setCalFxManuallyEdited(false)
                      setCalFxStr(
                        observedDate < todayIso()
                          ? ''
                          : lookupLiveFxText(ast.currency, baseCurrency, fxRates)
                      )
                    }
                  }}
                  className="fv-select"
                  required
                >
                  {calibrationAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {ledgerText(a.name)} ({a.currency})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="cal-kind" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('calibration.kindLabel')} *
                </label>
                <select
                  id="cal-kind"
                  value={entryKind}
                  onChange={(e) => setEntryKind(e.target.value as CalibrationEntryKind)}
                  className="fv-select"
                >
                  {CALIBRATION_ENTRY_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {kindLabels[k]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <MaskedNumberInput
                label={t('calibration.observedLabel', { calCurrency })}
                value={observedBalanceStr}
                onChange={setObservedBalanceStr}
                prefix={calCurrency}
                required
              />
              <MaskedNumberInput
                label={t('calibration.principalLabel', { calCurrency })}
                value={principalCostStr}
                onChange={setPrincipalCostStr}
                prefix={calCurrency}
                placeholder={t('calibration.principalHint')}
              />
            </div>

            {entryKind === 'CONTRIBUTION' || entryKind === 'REDEMPTION' ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <MaskedNumberInput
                  label={
                    entryKind === 'CONTRIBUTION'
                      ? t('calibration.contributionLabel', { calCurrency })
                      : t('calibration.redemptionLabel', { calCurrency })
                  }
                  value={flowAmountStr}
                  onChange={setFlowAmountStr}
                  prefix={calCurrency}
                />
                <div className="flex flex-col gap-1">
                  <label htmlFor="cal-linked-cash" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('calibration.linkedAccount')}
                  </label>
                  <select
                    id="cal-linked-cash"
                    value={linkedCashAccountId}
                    onChange={(e) => setLinkedCashAccountId(e.target.value)}
                    className="fv-select"
                  >
                    <option value="">{t('calibration.external')}</option>
                    {(liquidAccounts.length > 0 ? liquidAccounts : accounts).map((a) => (
                      <option key={a.id} value={a.id}>
                        {ledgerText(a.name)} ({a.defaultCurrency})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : null}

            {calCurrency !== baseCurrency ? (
              <div className="flex flex-col gap-1">
                <label htmlFor="cal-fx" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('calibration.fx')} ({calCurrency}/{baseCurrency}) {isHistoricalDate ? t('calibration.historical') : '*'}
                </label>
                <input
                  id="cal-fx"
                  type="text"
                  inputMode="decimal"
                  value={calFxStr}
                  onChange={(e) => {
                    const cleaned = e.target.value.replace(/[^\d.]/g, '')
                    setCalFxStr(cleaned)
                    setCalFxManuallyEdited(cleaned.trim().length > 0)
                  }}
                  placeholder={
                    isHistoricalDate
                      ? t('calibration.historicalHint')
                      : t('calibration.rateHint')
                  }
                  className="fv-input tabular-nums"
                  required={!isHistoricalDate}
                />
              </div>
            ) : null}
          </>
        )}

        {/* Shared Observed Date & Note */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="cal-date" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('calibration.date')} *
            </label>
            <input
              id="cal-date"
              type="date"
              value={observedDate}
              max={todayIso()}
              onChange={(e) => handleObservedDateChange(e.target.value)}
              className="fv-input tabular-nums"
              required
            />
          </div>
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor="cal-note" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('calibration.note')}
            </label>
            <input
              id="cal-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('calibration.noteHint')}
              className="fv-input"
            />
          </div>
        </div>
      </form>
    </Dialog>
  )
}
