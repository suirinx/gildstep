import { Trans, useTranslation } from 'react-i18next'
import { tRenderer, useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '@renderer/i18n/ipcErrorText'
import type { IpcErrorCode } from '@shared/types/ipc'
import type { AppLocale } from '@shared/i18n/runtime'
import { formatDate, formatMoney, formatNumber } from '@shared/i18n/formatters'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CalendarCheck2,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  Landmark,
  Layers,
  RefreshCw,
  RotateCcw,
  ShieldCheck
} from 'lucide-react'
import type {
  CurrencyCode,
  QuickCheckinCalibrationUpdate,
  QuickCheckinCardUpdate,
  QuickCheckinCashUpdate,
  QuickCheckinCommitInput,
  QuickCheckinDraft
} from '@shared/types/domain'
import { computeQuickCheckinPreview } from '@shared/engine/checkin'
import {
  MoneyMathError,
  currencyMinorDecimals,
  formatMoneyErrorLocalized,
  toMinorUnits
} from '@shared/engine/money'
import { getTodayIsoInTimezone } from '@shared/engine/obligations'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue } from '../common/MaskedValue'

export interface QuickCheckinModalProps {
  open?: boolean
  onClose?: () => void
  onCommitted?: () => void
}

interface CashRowDraft {
  unchanged: boolean
  observedTotalStr: string
  frozenStr: string
}

interface CalibrationRowDraft {
  unchanged: boolean
  observedBalanceStr: string
  principalDeltaStr: string
  maturedInterestStr: string
  linkedCashAccountId: string
}

interface CardRowDraft {
  unchanged: boolean
  unbilledStr: string
  unbilledIncludesPrepayment: boolean
}

function minorToInputString(minor: number, currency: CurrencyCode): string {
  const decimals = currencyMinorDecimals(currency)
  if (decimals === 0) return String(minor)
  const neg = minor < 0
  const abs = Math.abs(minor)
  const factor = 10 ** decimals
  const whole = Math.floor(abs / factor)
  const frac = String(abs % factor).padStart(decimals, '0')
  return `${neg ? '-' : ''}${whole}.${frac}`
}

function parseOptionalMinor(
  locale: AppLocale,
  raw: string,
  currency: CurrencyCode,
  fieldLabel: string,
  options?: { allowNegative?: boolean; emptyAsZero?: boolean }
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    if (options?.emptyAsZero) return { ok: true, value: 0 }
    return { ok: false, error: tRenderer(locale, 'checkin:required', { fieldLabel }) }
  }
  try {
    const val = toMinorUnits(trimmed, currency)
    if (!options?.allowNegative && val < 0) {
      return { ok: false, error: formatMoneyErrorLocalized('NEGATIVE_NOT_ALLOWED', fieldLabel, locale) }
    }
    return { ok: true, value: val }
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof MoneyMathError
          ? formatMoneyErrorLocalized(err.code, fieldLabel, locale)
          : formatMoneyErrorLocalized('INVALID_DECIMAL', fieldLabel, locale)
    }
  }
}

function generateIdempotencyKey(asOfDate: string): string {
  const uuid =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return `checkin-${asOfDate}-${uuid}`
}

function formatSignedMoney(locale: AppLocale, minor: number, currency: CurrencyCode): string {
  return (minor > 0 ? '+' : '') + formatMoney(locale, minor, currency)
}

function formatMultiCurrencyDelta(
  locale: AppLocale,
  baseCurrency: CurrencyCode,
  entries: Array<{ currency: CurrencyCode; deltaMinor: number }>
): string {
  const sumByCurrency = new Map<CurrencyCode, number>()
  for (const e of entries) {
    if (e.deltaMinor === 0) continue
    sumByCurrency.set(e.currency, (sumByCurrency.get(e.currency) ?? 0) + e.deltaMinor)
  }
  const nonZero = Array.from(sumByCurrency.entries()).filter(([, v]) => v !== 0)
  if (nonZero.length === 0) {
    const currencies = new Set(entries.map((entry) => entry.currency))
    return formatMoney(locale, 0, currencies.size === 1 ? entries[0].currency : baseCurrency)
  }
  return nonZero
    .map(([cur, minor]) => formatSignedMoney(locale, minor, cur))
    .join(' · ')
}

export function QuickCheckinModal({
  open: controlledOpen,
  onClose: controlledClose,
  onCommitted
}: QuickCheckinModalProps) {
  const { t } = useTranslation('checkin')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const activeModal = useAppStore((s) => s.activeModal)
  const closeStoreModal = useAppStore((s) => s.closeModal)
  const baseCurrency = useAppStore((s) => s.settings?.baseCurrency ?? 'CNY')
  const accounts = useAppStore((s) => s.accounts)
  const getQuickCheckinDraft = useAppStore((s) => s.getQuickCheckinDraft)
  const commitQuickCheckinBatch = useAppStore((s) => s.commitQuickCheckinBatch)

  const open = controlledOpen ?? activeModal === 'quick_checkin'
  const handleClose = controlledClose ?? closeStoreModal

  const lastChecked = (date?: string | null) =>
    date ? t('last', { date: formatDate(locale, date) }) : t('never')

  const [asOfDate, setAsOfDate] = useState(() =>
    getTodayIsoInTimezone(new Date(), 'Asia/Shanghai')
  )
  const [takeSnapshotAfter, setTakeSnapshotAfter] = useState(true)
  const [batchNote, setBatchNote] = useState('')
  const [draft, setDraft] = useState<QuickCheckinDraft | null>(null)
  const [loadingDraft, setLoadingDraft] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  // Keep a language-independent failure state and preserve unsaved edits when the locale changes.
  const [submitError, setSubmitError] = useState<IpcErrorCode | null>(null)
  const staleConflict = submitError === 'STALE_GENERATION' || submitError === 'CONFLICT'

  const [cashDrafts, setCashDrafts] = useState<Record<string, CashRowDraft>>({})
  const [calibDrafts, setCalibDrafts] = useState<Record<string, CalibrationRowDraft>>({})
  const [cardDrafts, setCardDrafts] = useState<Record<string, CardRowDraft>>({})

  const idempotencyKeyRef = useRef<string>('')
  const draftReqSeqRef = useRef(0)
  const formContainerRef = useRef<HTMLDivElement>(null)

  const activeCashAccounts = useMemo(
    () => accounts.filter((a) => !a.archived && a.accountType !== 'credit_card'),
    [accounts]
  )

  const hydrateDraftForms = useCallback((loaded: QuickCheckinDraft) => {
    const nextCash: Record<string, CashRowDraft> = {}
    for (const item of loaded.cashItems) {
      const key = `${item.accountId}:${item.currency}`
      nextCash[key] = {
        unchanged: true,
        observedTotalStr: minorToInputString(item.currentComputedTotalMinor, item.currency),
        frozenStr: minorToInputString(item.lastFrozenMinor, item.currency)
      }
    }

    const nextCalib: Record<string, CalibrationRowDraft> = {}
    for (const item of loaded.calibrationItems) {
      nextCalib[item.assetId] = {
        unchanged: true,
        observedBalanceStr: minorToInputString(item.expectedPriorBalanceMinor, item.currency),
        principalDeltaStr: '',
        maturedInterestStr: '',
        linkedCashAccountId: ''
      }
    }

    const nextCard: Record<string, CardRowDraft> = {}
    for (const item of loaded.cardItems) {
      const key = `${item.cardId}:${item.cycleKey}`
      nextCard[key] = {
        unchanged: true,
        unbilledStr: minorToInputString(item.currentUnbilledMinor, item.currency),
        unbilledIncludesPrepayment: item.unbilledIncludesPrepayment
      }
    }

    setCashDrafts(nextCash)
    setCalibDrafts(nextCalib)
    setCardDrafts(nextCard)
    idempotencyKeyRef.current = generateIdempotencyKey(loaded.asOfDate)
  }, [])

  const loadDraft = useCallback(
    async (targetDate: string) => {
      const seq = ++draftReqSeqRef.current
      setLoadingDraft(true)
      setSubmitError(null)
      try {
        const res = await getQuickCheckinDraft(targetDate)
        if (draftReqSeqRef.current !== seq) return
        if (!res) return
        if (!res.ok) {
          setSubmitError(res.error)
          return
        }
        setDraft(res.data)
        hydrateDraftForms(res.data)
      } finally {
        if (draftReqSeqRef.current === seq) {
          setLoadingDraft(false)
        }
      }
    },
    [getQuickCheckinDraft, hydrateDraftForms]
  )

  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      draftReqSeqRef.current += 1
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    const today = getTodayIsoInTimezone(new Date(), 'Asia/Shanghai')
    setAsOfDate(today)
    setTakeSnapshotAfter(true)
    setBatchNote('')
    setDraft(null)
    setSubmitError(null)
    void loadDraft(today)
  }, [open, loadDraft])

  const handleDateChange = (nextDate: string) => {
    setAsOfDate(nextDate)
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      void loadDraft(nextDate)
    }
  }

  // Smooth Tab/Enter keyboard cadence across editable inputs inside the wizard
  const handleContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter') return
    const target = e.target as HTMLElement | null
    if (!target || target.tagName !== 'INPUT') return
    const input = target as HTMLInputElement
    if (input.type === 'checkbox' || input.type === 'date') return
    e.preventDefault()
    const container = formContainerRef.current
    if (!container) return
    const focusables = Array.from(
      container.querySelectorAll<HTMLElement>(
        'input:not([disabled]):not([type="checkbox"]), select:not([disabled])'
      )
    )
    const idx = focusables.indexOf(input)
    if (idx >= 0 && idx + 1 < focusables.length) {
      focusables[idx + 1].focus()
      if (focusables[idx + 1] instanceof HTMLInputElement) {
        ;(focusables[idx + 1] as HTMLInputElement).select()
      }
    }
  }

  // Parse all drafts & run pure computeQuickCheckinPreview in real time
  const liveComputation = useMemo(() => {
    const fieldErrors: Record<string, string> = {}
    if (!draft) {
      return {
        fieldErrors,
        hasParseErrors: false,
        commitInput: null as QuickCheckinCommitInput | null,
        preview: null as ReturnType<typeof computeQuickCheckinPreview> | null
      }
    }

    const cashUpdates: QuickCheckinCashUpdate[] = draft.cashItems.map((item) => {
      const key = `${item.accountId}:${item.currency}`
      const row = cashDrafts[key]
      if (!row || row.unchanged) {
        return {
          accountId: item.accountId,
          currency: item.currency,
          unchanged: true,
          observedTotalMinor: item.currentComputedTotalMinor,
          frozenBalanceMinor: item.lastFrozenMinor,
          expectedPriorTotalMinor: item.expectedPriorTotalMinor,
          expectedPriorFrozenMinor: item.expectedPriorFrozenMinor
        }
      }
      const totalRes = parseOptionalMinor(locale, row.observedTotalStr, item.currency, t('cash.total'), {
        allowNegative: true
      })
      const frozenRes = parseOptionalMinor(locale, row.frozenStr, item.currency, t('cash.frozen'), {
        allowNegative: false,
        emptyAsZero: true
      })
      if (!totalRes.ok) fieldErrors[`cash:${key}:total`] = totalRes.error
      if (!frozenRes.ok) fieldErrors[`cash:${key}:frozen`] = frozenRes.error

      return {
        accountId: item.accountId,
        currency: item.currency,
        unchanged: false,
        observedTotalMinor: totalRes.ok ? totalRes.value : item.currentComputedTotalMinor,
        frozenBalanceMinor: frozenRes.ok ? frozenRes.value : item.lastFrozenMinor,
        expectedPriorTotalMinor: item.expectedPriorTotalMinor,
        expectedPriorFrozenMinor: item.expectedPriorFrozenMinor
      }
    })

    const calibrationUpdates: QuickCheckinCalibrationUpdate[] = draft.calibrationItems.map(
      (item) => {
        const row = calibDrafts[item.assetId]
        if (!row || row.unchanged) {
          return {
            assetId: item.assetId,
            unchanged: true,
            observedBalanceMinor: item.expectedPriorBalanceMinor,
            expectedPriorBalanceMinor: item.expectedPriorBalanceMinor
          }
        }
        const balRes = parseOptionalMinor(locale, row.observedBalanceStr, item.currency, t('assets.balance'), {
          allowNegative: item.assetClass === 'liability'
        })
        const principalRes = parseOptionalMinor(
          locale,
          row.principalDeltaStr,
          item.currency,
          t('assets.principalChange'),
          { allowNegative: true, emptyAsZero: true }
        )
        const interestRes = parseOptionalMinor(
          locale,
          row.maturedInterestStr,
          item.currency,
          t('assets.interest'),
          { allowNegative: false, emptyAsZero: true }
        )
        if (!balRes.ok) fieldErrors[`calib:${item.assetId}:balance`] = balRes.error
        if (!principalRes.ok) fieldErrors[`calib:${item.assetId}:principal`] = principalRes.error
        if (!interestRes.ok) fieldErrors[`calib:${item.assetId}:interest`] = interestRes.error

        return {
          assetId: item.assetId,
          unchanged: false,
          observedBalanceMinor: balRes.ok ? balRes.value : item.expectedPriorBalanceMinor,
          principalDeltaMinor: principalRes.ok ? principalRes.value : 0,
          maturedInterestMinor: interestRes.ok ? interestRes.value : 0,
          linkedCashAccountId: row.linkedCashAccountId || null,
          expectedPriorBalanceMinor: item.expectedPriorBalanceMinor
        }
      }
    )

    const cardUpdates: QuickCheckinCardUpdate[] = draft.cardItems.map((item) => {
      const key = `${item.cardId}:${item.cycleKey}`
      const row = cardDrafts[key]
      if (!row || row.unchanged) {
        return {
          cardId: item.cardId,
          cycleKey: item.cycleKey,
          unchanged: true,
          unbilledAmountMinor: item.currentUnbilledMinor,
          unbilledIncludesPrepayment: item.unbilledIncludesPrepayment,
          expectedPriorUnbilledMinor: item.currentUnbilledMinor
        }
      }
      const unbilledRes = parseOptionalMinor(locale, row.unbilledStr, item.currency, t('cards.unbilled'), {
        allowNegative: false,
        emptyAsZero: true
      })
      if (!unbilledRes.ok) fieldErrors[`card:${key}:unbilled`] = unbilledRes.error

      return {
        cardId: item.cardId,
        cycleKey: item.cycleKey,
        unchanged: false,
        unbilledAmountMinor: unbilledRes.ok ? unbilledRes.value : item.currentUnbilledMinor,
        unbilledIncludesPrepayment: row.unbilledIncludesPrepayment,
        expectedPriorUnbilledMinor: item.currentUnbilledMinor
      }
    })

    const commitInput: QuickCheckinCommitInput = {
      asOfDate,
      expectedGeneration: draft.baseGeneration,
      idempotencyKey: idempotencyKeyRef.current || generateIdempotencyKey(asOfDate),
      cashUpdates,
      calibrationUpdates,
      cardUpdates,
      takeSnapshotAfter,
      note: batchNote.trim() || undefined
    }

    const preview = computeQuickCheckinPreview(draft, commitInput)
    return {
      fieldErrors,
      hasParseErrors: Object.keys(fieldErrors).length > 0,
      commitInput,
      preview
    }
  }, [asOfDate, batchNote, calibDrafts, cardDrafts, cashDrafts, draft, takeSnapshotAfter, locale, t])

  const cashPreviewMap = useMemo(() => {
    const map = new Map<string, NonNullable<typeof liveComputation.preview>['cashPreviews'][number]>()
    for (const item of liveComputation.preview?.cashPreviews ?? []) {
      map.set(`${item.accountId}:${item.currency}`, item)
    }
    return map
  }, [liveComputation.preview])

  const calibPreviewMap = useMemo(() => {
    const map = new Map<
      string,
      NonNullable<typeof liveComputation.preview>['calibrationPreviews'][number]
    >()
    for (const item of liveComputation.preview?.calibrationPreviews ?? []) {
      map.set(item.assetId, item)
    }
    return map
  }, [liveComputation.preview])

  const cardPreviewMap = useMemo(() => {
    const map = new Map<string, NonNullable<typeof liveComputation.preview>['cardPreviews'][number]>()
    for (const item of liveComputation.preview?.cardPreviews ?? []) {
      map.set(`${item.cardId}:${item.cycleKey}`, item)
    }
    return map
  }, [liveComputation.preview])

  const cashDeltaSummary = useMemo(
    () =>
      formatMultiCurrencyDelta(
        locale,
        baseCurrency,
        (liveComputation.preview?.cashPreviews ?? []).map((c) => ({
          currency: c.currency,
          deltaMinor: c.rawCashDeltaMinor
        }))
      ),
    [baseCurrency, liveComputation.preview, locale]
  )

  const calibDeltaSummary = useMemo(
    () =>
      formatMultiCurrencyDelta(
        locale,
        baseCurrency,
        (liveComputation.preview?.calibrationPreviews ?? []).map((c) => ({
          currency: c.currency,
          deltaMinor: c.balanceDeltaMinor
        }))
      ),
    [baseCurrency, liveComputation.preview, locale]
  )

  const cardDeltaSummary = useMemo(
    () =>
      formatMultiCurrencyDelta(
        locale,
        baseCurrency,
        (liveComputation.preview?.cardPreviews ?? []).map((c) => ({
          currency: c.currency,
          deltaMinor: c.unbilledDeltaMinor
        }))
      ),
    [baseCurrency, liveComputation.preview, locale]
  )

  const setAllCashUnchanged = (unchanged: boolean) => {
    if (!draft) return
    setCashDrafts((prev) => {
      const next = { ...prev }
      for (const item of draft.cashItems) {
        const key = `${item.accountId}:${item.currency}`
        next[key] = unchanged
          ? {
              unchanged: true,
              observedTotalStr: minorToInputString(item.currentComputedTotalMinor, item.currency),
              frozenStr: minorToInputString(item.lastFrozenMinor, item.currency)
            }
          : { ...(prev[key] ?? { observedTotalStr: '0', frozenStr: '0' }), unchanged: false }
      }
      return next
    })
  }

  const setAllCalibUnchanged = (unchanged: boolean) => {
    if (!draft) return
    setCalibDrafts((prev) => {
      const next = { ...prev }
      for (const item of draft.calibrationItems) {
        next[item.assetId] = unchanged
          ? {
              unchanged: true,
              observedBalanceStr: minorToInputString(item.expectedPriorBalanceMinor, item.currency),
              principalDeltaStr: '',
              maturedInterestStr: '',
              linkedCashAccountId: ''
            }
          : {
              ...(prev[item.assetId] ?? {
                observedBalanceStr: '0',
                principalDeltaStr: '',
                maturedInterestStr: '',
                linkedCashAccountId: ''
              }),
              unchanged: false
            }
      }
      return next
    })
  }

  const setAllCardUnchanged = (unchanged: boolean) => {
    if (!draft) return
    setCardDrafts((prev) => {
      const next = { ...prev }
      for (const item of draft.cardItems) {
        const key = `${item.cardId}:${item.cycleKey}`
        next[key] = unchanged
          ? {
              unchanged: true,
              unbilledStr: minorToInputString(item.currentUnbilledMinor, item.currency),
              unbilledIncludesPrepayment: item.unbilledIncludesPrepayment
            }
          : {
              ...(prev[key] ?? {
                unbilledStr: '0',
                unbilledIncludesPrepayment: item.unbilledIncludesPrepayment
              }),
              unchanged: false
            }
      }
      return next
    })
  }

  const handleCommit = async () => {
    if (!liveComputation.commitInput || !liveComputation.preview) return
    if (liveComputation.hasParseErrors || !liveComputation.preview.ok) return
    if (liveComputation.preview.changedCounts.total === 0) return
    if (submitting) return

    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await commitQuickCheckinBatch(liveComputation.commitInput)
      if (!res) return
      if (!res.ok) {
        setSubmitError(res.error)
        return
      }
      idempotencyKeyRef.current = generateIdempotencyKey(asOfDate)
      onCommitted?.()
      handleClose()
    } finally {
      setSubmitting(false)
    }
  }

  const preview = liveComputation.preview
  const changedCount = preview?.changedCounts.total ?? 0
  const errorCount =
    Object.keys(liveComputation.fieldErrors).length + (preview?.errors.length ?? 0)
  const canCommit =
    Boolean(draft) &&
    Boolean(preview?.ok) &&
    !liveComputation.hasParseErrors &&
    changedCount > 0 &&
    !loadingDraft &&
    !submitting

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('title')}
      description={t('description')}
      widthClass="max-w-[920px]"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[12px]">
            {errorCount > 0 ? (
              <Badge tone="danger">{t('errorCount', { errorCount: formatNumber(locale, errorCount) })}</Badge>
            ) : changedCount === 0 ? (
              <Badge tone="neutral">{t('unchanged')}</Badge>
            ) : (
              <Badge tone="ok">{t('changed', { changedCount: formatNumber(locale, changedCount) })}</Badge>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={handleClose} className="fv-btn fv-btn-ghost">
              {t('cancel')}
            </button>
            <button
              type="button"
              disabled={!canCommit}
              onClick={() => void handleCommit()}
              className="fv-btn fv-btn-primary"
            >
              <ShieldCheck size={14} strokeWidth={1.9} />
              <span>{submitting ? t('saving') : t('save', { changedCount: formatNumber(locale, changedCount) })}</span>
            </button>
          </div>
        </div>
      }
    >
      <div
        ref={formContainerRef}
        onKeyDown={handleContainerKeyDown}
        className="space-y-4"
      >
        {/* Top Controls Bar */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border px-3.5 py-2.5"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              <CalendarCheck2 size={14} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
              <span>{t('date')}</span>
              <input
                type="date"
                aria-label={t('date')}
                value={asOfDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="fv-input !h-7 w-[142px] font-mono-num !text-[12px]"
              />
            </label>

            <label className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--ink-primary)' }}>
              <input
                type="checkbox"
                checked={takeSnapshotAfter}
                onChange={(e) => setTakeSnapshotAfter(e.target.checked)}
              />
              <span>{t('snapshot')}</span>
            </label>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              aria-label={t('note')}
              value={batchNote}
              onChange={(e) => setBatchNote(e.target.value)}
              placeholder={t('noteHint')}
              className="fv-input !h-7 w-[220px] !text-[12px]"
            />
            <button
              type="button"
              disabled={loadingDraft}
              onClick={() => void loadDraft(asOfDate)}
              className="fv-btn !h-7 !px-2.5 !text-[12px]"
              title={t('refreshHint')}
            >
              <RefreshCw size={12.5} strokeWidth={1.75} className={loadingDraft ? 'fv-spin' : ''} />
              <span>{t('refresh')}</span>
            </button>
          </div>
        </div>

        {/* Summary KPI Strip (1px hairline divided, 100% MaskedValue) */}
        <section className="fv-panel grid grid-cols-2 divide-y sm:grid-cols-5 sm:divide-x sm:divide-y-0">
          <div className="px-3 py-2.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('summary.changed')}
            </div>
            <div className="mt-1 text-[16px] font-semibold tabular-nums" style={{ color: 'var(--ink-primary)' }}>
              {t('summary.items', { value: formatNumber(locale, changedCount) })}
            </div>
            <div className="mt-0.5 text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              {t('summary.breakdown', {
                cash: formatNumber(locale, preview?.changedCounts.cash ?? 0),
                assets: formatNumber(locale, preview?.changedCounts.calibration ?? 0),
                cards: formatNumber(locale, preview?.changedCounts.card ?? 0)
              })}
            </div>
          </div>

          <div className="px-3 py-2.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('summary.cash')}
            </div>
            <div className="mt-1 truncate text-[15px] font-semibold font-mono-num" style={{ color: 'var(--ink-primary)' }}>
              <MaskedValue value={cashDeltaSummary} unmaskedTitle={cashDeltaSummary} />
            </div>
            <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('summary.ledger')}
            </div>
          </div>

          <div className="px-3 py-2.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('summary.assets')}
            </div>
            <div className="mt-1 truncate text-[15px] font-semibold font-mono-num" style={{ color: 'var(--ink-primary)' }}>
              <MaskedValue value={calibDeltaSummary} unmaskedTitle={calibDeltaSummary} />
            </div>
            <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('summary.products')}
            </div>
          </div>

          <div className="px-3 py-2.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('summary.cards')}
            </div>
            <div className="mt-1 truncate text-[15px] font-semibold font-mono-num" style={{ color: 'var(--ink-primary)' }}>
              <MaskedValue value={cardDeltaSummary} unmaskedTitle={cardDeltaSummary} />
            </div>
            <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('summary.estimated')}
            </div>
          </div>

          <div className="px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              <span>{t('summary.gaps')}</span>
              {(preview?.unexplainedGapAccounts.length ?? 0) > 0 ? (
                <Badge tone="warn">{t('summary.accounts', { value: formatNumber(locale, preview!.unexplainedGapAccounts.length) })}</Badge>
              ) : (
                <Badge tone="ok">{t('summary.matched')}</Badge>
              )}
            </div>
            <div className="mt-1 text-[13px] font-semibold font-mono-num" style={{ color: 'var(--ink-primary)' }}>
              {(preview?.unexplainedGapAccounts.length ?? 0) > 0 ? (
                <MaskedValue
                  value={formatMultiCurrencyDelta(
                    locale,
                    baseCurrency,
                    preview!.unexplainedGapAccounts.map((g) => ({
                      currency: g.currency,
                      deltaMinor: g.gapMinor
                    }))
                  )}
                />
              ) : (
                <span style={{ color: 'var(--status-ok)' }}>{t('summary.noGaps')}</span>
              )}
            </div>
            <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('summary.net')}
            </div>
          </div>
        </section>

        {/* Submit Error / Stale Concurrency Banner */}
        {submitError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <div className="flex items-center gap-2">
              <AlertTriangle size={14} strokeWidth={1.85} />
              <span>
                {staleConflict
                  ? t('failure.stale')
                  : submitError === 'VALIDATION_ERROR'
                    ? t('failure.invalid')
                    : ipcErrorText(submitError, locale)}
              </span>
            </div>
            {staleConflict ? (
              <button
                type="button"
                onClick={() => void loadDraft(asOfDate)}
                className="fv-btn fv-btn-danger !h-6 !px-2 !text-[11px]"
              >
                <RotateCcw size={11.5} strokeWidth={1.85} />
                <span>{t('reload')}</span>
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Validation Errors Banner */}
        {preview && preview.errors.length > 0 ? (
          <div
            role="alert"
            className="space-y-1 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle size={13.5} strokeWidth={1.85} />
              <span>{t('errors')}</span>
            </div>
            <ul className="m-0 list-disc pl-5 text-[11.5px]">
              {preview.errors.map((err, idx) => (
                <li key={`${err.code}-${err.targetKey}-${idx}`}>{err.message}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* Advisory Warnings Banner */}
        {preview && preview.warnings.length > 0 ? (
          <div
            role="status"
            className="space-y-1 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--status-warn)'
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle size={13.5} strokeWidth={1.85} />
              <span>{t('warnings')}</span>
            </div>
            <ul className="m-0 list-disc pl-5 text-[11.5px]">
              {preview.warnings.map((w, idx) => (
                <li key={`${w.code}-${w.targetKey}-${idx}`}>{w.message}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {loadingDraft && !draft ? (
          <div
            className="flex items-center justify-center gap-2 rounded-[6px] border py-10 text-[12.5px]"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
          >
            <RefreshCw size={14} strokeWidth={1.75} className="fv-spin" />
            <span>{t('loading')}</span>
          </div>
        ) : null}

        {draft ? (
          <div className="space-y-4">
            {/* Section 1: Cash Accounts (Total & Frozen) */}
            <section className="fv-panel overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
              >
                <div className="flex items-center gap-2">
                  <Landmark size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                  <h3 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('cash.title')}
                  </h3>
                  <Badge tone="neutral">{t('summary.accounts', { value: formatNumber(locale, draft.cashItems.length) })}</Badge>
                </div>
                {draft.cashItems.length > 0 ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAllCashUnchanged(true)}
                      className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                    >
                      {t('keepAll')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllCashUnchanged(false)}
                      className="fv-btn !h-6 !px-2 !text-[11px]"
                    >
                      {t('editAll')}
                    </button>
                  </div>
                ) : null}
              </div>

              {draft.cashItems.length === 0 ? (
                <div className="px-4 py-5 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('cash.empty')}
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                  {draft.cashItems.map((item) => {
                    const key = `${item.accountId}:${item.currency}`
                    const row = cashDrafts[key]
                    const p = cashPreviewMap.get(key)
                    const totalErr = liveComputation.fieldErrors[`cash:${key}:total`]
                    const frozenErr = liveComputation.fieldErrors[`cash:${key}:frozen`]
                    const unchanged = row?.unchanged ?? true

                    return (
                      <div
                        key={key}
                        className="grid grid-cols-1 items-start gap-3 px-3.5 py-3 md:grid-cols-12"
                        style={{ opacity: unchanged ? 0.8 : 1 }}
                      >
                        <div className="md:col-span-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                              {ledgerText(item.accountName)}
                            </span>
                            <Badge tone="neutral">{item.currency}</Badge>
                            {item.institution ? (
                              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                {ledgerText(item.institution)}
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                            <span>
                              {lastChecked(item.lastObservedDate)}
                            </span>
                            <span>·</span>
                            <span>
                              {t('cash.ledger')}{' '}
                              <MaskedValue
                                value={formatMoney(locale, item.currentComputedTotalMinor, item.currency)}
                              />
                            </span>
                          </div>
                          {p && !unchanged ? (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                              <span style={{ color: 'var(--ink-secondary)' }}>
                                {t('cash.available')}{' '}
                                <MaskedValue
                                  value={formatMoney(locale, p.newAvailableMinor, item.currency)}
                                  className="font-medium"
                                />
                              </span>
                              {p.linkedCalibrationCashFlowMinor !== 0 ? (
                                <Badge tone="accent">
                                  {t('cash.linked')}{' '}
                                  <MaskedValue
                                    value={formatSignedMoney(locale, p.linkedCalibrationCashFlowMinor, item.currency)}
                                  />
                                </Badge>
                              ) : null}
                              {p.unexplainedGapMinor !== 0 ? (
                                <Badge tone="warn">
                                  {t('cash.gap')}{' '}
                                  <MaskedValue
                                    value={formatSignedMoney(locale, p.unexplainedGapMinor, item.currency)}
                                  />
                                </Badge>
                              ) : (
                                <Badge tone="ok">{t('cash.match')}</Badge>
                              )}
                            </div>
                          ) : null}
                        </div>

                        <div className="md:col-span-3">
                          <MaskedNumberInput
                            label={t('cash.total')}
                            prefix={item.currency}
                            allowNegative
                            disabled={unchanged}
                            value={row?.observedTotalStr ?? ''}
                            error={totalErr}
                            onChange={(val) =>
                              setCashDrafts((prev) => ({
                                ...prev,
                                [key]: { ...(prev[key] ?? { unchanged: false, observedTotalStr: '', frozenStr: '0' }), unchanged: false, observedTotalStr: val }
                              }))
                            }
                          />
                        </div>

                        <div className="md:col-span-3">
                          <MaskedNumberInput
                            label={t('cash.frozenLabel')}
                            prefix={item.currency}
                            disabled={unchanged}
                            value={row?.frozenStr ?? ''}
                            error={frozenErr}
                            onChange={(val) =>
                              setCashDrafts((prev) => ({
                                ...prev,
                                [key]: { ...(prev[key] ?? { unchanged: false, observedTotalStr: '0', frozenStr: '' }), unchanged: false, frozenStr: val }
                              }))
                            }
                          />
                        </div>

                        <div className="flex items-center justify-end md:col-span-2 md:pt-5">
                          <button
                            type="button"
                            onClick={() =>
                              setCashDrafts((prev) => ({
                                ...prev,
                                [key]: unchanged
                                  ? {
                                      ...(prev[key] ?? {
                                        observedTotalStr: minorToInputString(
                                          item.currentComputedTotalMinor,
                                          item.currency
                                        ),
                                        frozenStr: minorToInputString(
                                          item.lastFrozenMinor,
                                          item.currency
                                        )
                                      }),
                                      unchanged: false
                                    }
                                  : {
                                      unchanged: true,
                                      observedTotalStr: minorToInputString(
                                        item.currentComputedTotalMinor,
                                        item.currency
                                      ),
                                      frozenStr: minorToInputString(
                                        item.lastFrozenMinor,
                                        item.currency
                                      )
                                    }
                              }))
                            }
                            className={unchanged ? 'fv-btn !h-7 !px-2.5 !text-[11.5px]' : 'fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]'}
                          >
                            {unchanged ? t('edit') : t('restore')}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {/* Section 2: Fixed Income, Term Deposits & Non-Standard Calibration Assets */}
            <section className="fv-panel overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
              >
                <div className="flex items-center gap-2">
                  <Layers size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                  <h3 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('assets.title')}
                  </h3>
                  <Badge tone="neutral">{t('summary.items', { value: formatNumber(locale, draft.calibrationItems.length) })}</Badge>
                </div>
                {draft.calibrationItems.length > 0 ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAllCalibUnchanged(true)}
                      className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                    >
                      {t('keepAll')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllCalibUnchanged(false)}
                      className="fv-btn !h-6 !px-2 !text-[11px]"
                    >
                      {t('editAll')}
                    </button>
                  </div>
                ) : null}
              </div>

              {draft.calibrationItems.length === 0 ? (
                <div className="px-4 py-5 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('assets.empty')}
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                  {draft.calibrationItems.map((item) => {
                    const row = calibDrafts[item.assetId]
                    const p = calibPreviewMap.get(item.assetId)
                    const balErr = liveComputation.fieldErrors[`calib:${item.assetId}:balance`]
                    const priErr = liveComputation.fieldErrors[`calib:${item.assetId}:principal`]
                    const intErr = liveComputation.fieldErrors[`calib:${item.assetId}:interest`]
                    const unchanged = row?.unchanged ?? true
                    const matchingCashAccounts = activeCashAccounts.filter(
                      (a) => a.defaultCurrency === item.currency || a.id === item.accountId
                    )

                    return (
                      <div
                        key={item.assetId}
                        className="space-y-2.5 px-3.5 py-3"
                        style={{ opacity: unchanged ? 0.8 : 1 }}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                                {ledgerText(item.assetName)}
                              </span>
                              <span className="font-mono-num text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                                {item.symbol}
                              </span>
                              <Badge tone="neutral">{item.currency}</Badge>
                              {item.isDepositOrFixed ? <Badge tone="accent">{t('assets.fixed')}</Badge> : null}
                              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                {ledgerText(item.accountName)}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                              <span>{lastChecked(item.lastObservedDate)}</span>
                              <span>·</span>
                              <span>
                                {t('assets.previous')}{' '}
                                <MaskedValue
                                  value={formatMoney(locale, item.expectedPriorBalanceMinor, item.currency)}
                                />
                              </span>
                              <span>·</span>
                              <span>
                                {t('assets.principal')}{' '}
                                <MaskedValue
                                  value={formatMoney(
                                    locale,
                                    item.lastPrincipalCostMinor ?? item.expectedPriorBalanceMinor,
                                    item.currency
                                  )}
                                />
                              </span>
                              {p && !unchanged ? (
                                <>
                                  <span>·</span>
                                  <span style={{ color: 'var(--ink-secondary)' }}>
                                    {t('assets.returns')}{' '}
                                    <MaskedValue
                                      value={formatSignedMoney(locale, p.totalPeriodReturnMinor, item.currency)}
                                      className="font-medium"
                                    />
                                  </span>
                                </>
                              ) : null}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setCalibDrafts((prev) => ({
                                ...prev,
                                [item.assetId]: unchanged
                                  ? {
                                      ...(prev[item.assetId] ?? {
                                        observedBalanceStr: minorToInputString(
                                          item.expectedPriorBalanceMinor,
                                          item.currency
                                        ),
                                        principalDeltaStr: '',
                                        maturedInterestStr: '',
                                        linkedCashAccountId: ''
                                      }),
                                      unchanged: false
                                    }
                                  : {
                                      unchanged: true,
                                      observedBalanceStr: minorToInputString(
                                        item.expectedPriorBalanceMinor,
                                        item.currency
                                      ),
                                      principalDeltaStr: '',
                                      maturedInterestStr: '',
                                      linkedCashAccountId: ''
                                    }
                              }))
                            }
                            className={unchanged ? 'fv-btn !h-7 !px-2.5 !text-[11.5px]' : 'fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]'}
                          >
                            {unchanged ? t('edit') : t('restore')}
                          </button>
                        </div>

                        <div
                          className={`grid grid-cols-1 gap-2.5 ${
                            item.isDepositOrFixed ? 'md:grid-cols-4' : 'md:grid-cols-3'
                          }`}
                        >
                          <MaskedNumberInput
                            label={t('assets.balance')}
                            prefix={item.currency}
                            allowNegative={item.assetClass === 'liability'}
                            disabled={unchanged}
                            value={row?.observedBalanceStr ?? ''}
                            error={balErr}
                            onChange={(val) =>
                              setCalibDrafts((prev) => ({
                                ...prev,
                                [item.assetId]: {
                                  ...(prev[item.assetId] ?? {
                                    unchanged: false,
                                    observedBalanceStr: '',
                                    principalDeltaStr: '',
                                    maturedInterestStr: '',
                                    linkedCashAccountId: ''
                                  }),
                                  unchanged: false,
                                  observedBalanceStr: val
                                }
                              }))
                            }
                          />

                          <MaskedNumberInput
                            label={t('assets.principalHint')}
                            prefix={item.currency}
                            placeholder="0.00"
                            allowNegative
                            disabled={unchanged}
                            value={row?.principalDeltaStr ?? ''}
                            error={priErr}
                            onChange={(val) =>
                              setCalibDrafts((prev) => ({
                                ...prev,
                                [item.assetId]: {
                                  ...(prev[item.assetId] ?? {
                                    unchanged: false,
                                    observedBalanceStr: minorToInputString(
                                      item.expectedPriorBalanceMinor,
                                      item.currency
                                    ),
                                    principalDeltaStr: '',
                                    maturedInterestStr: '',
                                    linkedCashAccountId: ''
                                  }),
                                  unchanged: false,
                                  principalDeltaStr: val
                                }
                              }))
                            }
                          />

                          {item.isDepositOrFixed ? (
                            <MaskedNumberInput
                              label={t('assets.interestLabel')}
                              prefix={item.currency}
                              placeholder="0.00"
                              disabled={unchanged}
                              value={row?.maturedInterestStr ?? ''}
                              error={intErr}
                              onChange={(val) =>
                                setCalibDrafts((prev) => ({
                                  ...prev,
                                  [item.assetId]: {
                                    ...(prev[item.assetId] ?? {
                                      unchanged: false,
                                      observedBalanceStr: minorToInputString(
                                        item.expectedPriorBalanceMinor,
                                        item.currency
                                      ),
                                      principalDeltaStr: '',
                                      maturedInterestStr: '',
                                      linkedCashAccountId: ''
                                    }),
                                    unchanged: false,
                                    maturedInterestStr: val
                                  }
                                }))
                              }
                            />
                          ) : null}

                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor={`calib-cash-${item.assetId}`}
                              className="text-[12px] font-medium"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              {t('assets.linked')}
                            </label>
                            <select
                              id={`calib-cash-${item.assetId}`}
                              disabled={unchanged}
                              value={row?.linkedCashAccountId ?? ''}
                              onChange={(e) =>
                                setCalibDrafts((prev) => ({
                                  ...prev,
                                  [item.assetId]: {
                                    ...(prev[item.assetId] ?? {
                                      unchanged: false,
                                      observedBalanceStr: minorToInputString(
                                        item.expectedPriorBalanceMinor,
                                        item.currency
                                      ),
                                      principalDeltaStr: '',
                                      maturedInterestStr: '',
                                      linkedCashAccountId: ''
                                    }),
                                    unchanged: false,
                                    linkedCashAccountId: e.target.value
                                  }
                                }))
                              }
                              className="fv-select"
                            >
                              <option value="">{t('assets.noCash')}</option>
                              {(matchingCashAccounts.length > 0
                                ? matchingCashAccounts
                                : activeCashAccounts
                              ).map((acc) => (
                                <option key={acc.id} value={acc.id}>
                                  {ledgerText(acc.name)} ({acc.defaultCurrency})
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {/* Section 3: Credit Card Current Unbilled Observations */}
            <section className="fv-panel overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
              >
                <div className="flex items-center gap-2">
                  <CreditCard size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                  <h3 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('cards.title')}
                  </h3>
                  <Badge tone="neutral">{t('summary.cardCount', { value: formatNumber(locale, draft.cardItems.length) })}</Badge>
                </div>
                {draft.cardItems.length > 0 ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAllCardUnchanged(true)}
                      className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                    >
                      {t('keepAll')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllCardUnchanged(false)}
                      className="fv-btn !h-6 !px-2 !text-[11px]"
                    >
                      {t('editAll')}
                    </button>
                  </div>
                ) : null}
              </div>

              <div
                className="flex items-start gap-2 border-b px-3.5 py-2 text-[11.5px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <ClipboardCheck size={13.5} strokeWidth={1.8} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
                <span>
                  <Trans ns="checkin" i18nKey="cards.guide" components={{ strong: <strong /> }} />
                </span>
              </div>

              {draft.cardItems.length === 0 ? (
                <div className="px-4 py-5 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('cards.empty')}
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                  {draft.cardItems.map((item) => {
                    const key = `${item.cardId}:${item.cycleKey}`
                    const row = cardDrafts[key]
                    const p = cardPreviewMap.get(key)
                    const unbilledErr = liveComputation.fieldErrors[`card:${key}:unbilled`]
                    const unchanged = row?.unchanged ?? true

                    return (
                      <div
                        key={key}
                        className="grid grid-cols-1 items-start gap-3 px-3.5 py-3 md:grid-cols-12"
                        style={{ opacity: unchanged ? 0.8 : 1 }}
                      >
                        <div className="md:col-span-5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                              {ledgerText(item.cardName)}
                            </span>
                            <span className="font-mono-num text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                              •••• {item.last4}
                            </span>
                            <Badge tone="neutral">{item.cycleKey}</Badge>
                            {item.hasFormalStatement ? (
                              <Badge tone="accent">
                                {t('cards.statement')}{' '}
                                <MaskedValue
                                  value={formatMoney(locale, item.statementTotalMinor, item.currency)}
                                />
                              </Badge>
                            ) : (
                              <Badge tone="neutral">{t('cards.notIssued')}</Badge>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                            <span>{lastChecked(item.unbilledObservedAt?.slice(0, 10))}</span>
                            <span>·</span>
                            <span>
                              {t('cards.carried')}{' '}
                              <MaskedValue
                                value={formatMoney(locale, item.priorBalanceCarriedMinor, item.currency)}
                              />
                            </span>
                            {p ? (
                              <>
                                <span>·</span>
                                <span style={{ color: 'var(--ink-secondary)' }}>
                                  {t('cards.exposure')}{' '}
                                  <MaskedValue
                                    value={formatMoney(locale, p.combinedCycleExposureMinor, item.currency)}
                                    className="font-medium"
                                  />
                                </span>
                              </>
                            ) : null}
                          </div>
                        </div>

                        <div className="md:col-span-3">
                          <MaskedNumberInput
                            label={t('cards.observed')}
                            prefix={item.currency}
                            disabled={unchanged}
                            value={row?.unbilledStr ?? ''}
                            error={unbilledErr}
                            onChange={(val) =>
                              setCardDrafts((prev) => ({
                                ...prev,
                                [key]: {
                                  ...(prev[key] ?? {
                                    unchanged: false,
                                    unbilledStr: '',
                                    unbilledIncludesPrepayment: item.unbilledIncludesPrepayment
                                  }),
                                  unchanged: false,
                                  unbilledStr: val
                                }
                              }))
                            }
                          />
                        </div>

                        <div className="flex items-center md:col-span-2 md:pt-6">
                          <label className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                            <input
                              type="checkbox"
                              disabled={unchanged}
                              checked={row?.unbilledIncludesPrepayment ?? item.unbilledIncludesPrepayment}
                              onChange={(e) =>
                                setCardDrafts((prev) => ({
                                  ...prev,
                                  [key]: {
                                    ...(prev[key] ?? {
                                      unchanged: false,
                                      unbilledStr: minorToInputString(
                                        item.currentUnbilledMinor,
                                        item.currency
                                      ),
                                      unbilledIncludesPrepayment: false
                                    }),
                                    unchanged: false,
                                    unbilledIncludesPrepayment: e.target.checked
                                  }
                                }))
                              }
                            />
                            <span>{t('cards.prepaid')}</span>
                          </label>
                        </div>

                        <div className="flex items-center justify-end md:col-span-2 md:pt-5">
                          <button
                            type="button"
                            onClick={() =>
                              setCardDrafts((prev) => ({
                                ...prev,
                                [key]: unchanged
                                  ? {
                                      ...(prev[key] ?? {
                                        unbilledStr: minorToInputString(
                                          item.currentUnbilledMinor,
                                          item.currency
                                        ),
                                        unbilledIncludesPrepayment: item.unbilledIncludesPrepayment
                                      }),
                                      unchanged: false
                                    }
                                  : {
                                      unchanged: true,
                                      unbilledStr: minorToInputString(
                                        item.currentUnbilledMinor,
                                        item.currency
                                      ),
                                      unbilledIncludesPrepayment: item.unbilledIncludesPrepayment
                                    }
                              }))
                            }
                            className={unchanged ? 'fv-btn !h-7 !px-2.5 !text-[11.5px]' : 'fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]'}
                          >
                            {unchanged ? t('edit') : t('restore')}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {/* Footer helper */}
            <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              <CheckCircle2 size={12.5} strokeWidth={1.75} style={{ color: 'var(--status-ok)' }} />
              <span>
                <Trans ns="checkin" i18nKey="shortcuts" components={{ keycap: <span className="fv-kbd" /> }} />
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
