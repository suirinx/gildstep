import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, useLedgerText } from '@renderer/i18n'
import {
  AlertTriangle,
  CalendarCheck2,
  Lock,
  Plus,
  RefreshCw,
  Trash2
} from 'lucide-react'
import {
  RECONCILIATION_DIFF_CATEGORIES,
  type CurrencyCode,
  type ReconciliationDiffCategory,
  type ReconciliationDiffItem,
  type ReconciliationStatusResult
} from '@shared/types/domain'
import {
  RECONCILIATION_DIFF_CATEGORY_LABELS,
  getPreviousMonthEndDate
} from '@shared/engine/reconciliation'
import { currencyMinorFactor, toMinorUnits } from '@shared/engine/money'
import { formatDate } from '@shared/i18n/runtime'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue } from '../common/MaskedValue'

export interface ReconciliationFormSeed {
  expectedStr: string
  observedStr: string
  diffItems: ReconciliationDiffItem[]
  note: string
  hasExpectedForDate: boolean
  isEditingExistingLock: boolean
  expectedByAccountForDate: Record<string, number>
}

function minorToInputDecimal(minor: number, currency: CurrencyCode): string {
  const factor = currencyMinorFactor(currency)
  const decimals = Math.round(Math.log10(factor))
  return (minor / factor).toFixed(decimals)
}

/**
 * Pure date-aware form seed resolver:
 * - Always derives expected balance strictly from `status.expectedNetWorthBaseMinorForDate` (NEVER from today's overview or 0 fallback).
 * - Preserves an existing lock's saved observed balance/diffs/note when editing that date.
 * - For a NEW lock date, leaves `observedStr` empty so the user must enter their independent observation.
 */
export function resolveReconciliationFormSeed(
  status: ReconciliationStatusResult | null,
  targetDate: string,
  baseCurrency: CurrencyCode
): ReconciliationFormSeed {
  const existingLock =
    status?.allLocks.find((l) => l.lockedThroughDate === targetDate) ??
    (status?.latestLock?.lockedThroughDate === targetDate ? status.latestLock : null)

  const expectedForDate = status?.expectedNetWorthBaseMinorForDate ?? null
  const hasExpectedForDate = typeof expectedForDate === 'number' && Number.isFinite(expectedForDate)

  return {
    expectedStr: hasExpectedForDate
      ? minorToInputDecimal(expectedForDate, baseCurrency)
      : existingLock
        ? minorToInputDecimal(existingLock.expectedNetWorthBaseMinor, baseCurrency)
        : '',
    observedStr: existingLock
      ? minorToInputDecimal(existingLock.observedNetWorthBaseMinor, baseCurrency)
      : '',
    diffItems: existingLock ? [...existingLock.diffItems] : [],
    note: existingLock?.note ?? '',
    hasExpectedForDate: hasExpectedForDate || Boolean(existingLock),
    isEditingExistingLock: Boolean(existingLock),
    expectedByAccountForDate: status?.expectedByAccountForDate ?? {}
  }
}

export interface ReconciliationLockPanelProps {
  baseCurrency: CurrencyCode
}

export function ReconciliationLockPanel({ baseCurrency }: ReconciliationLockPanelProps) {
  const { t } = useTranslation('holdings')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const ledgerText = useLedgerText()
  const reconciliationStatus = useAppStore((s) => s.reconciliationStatus)
  const accounts = useAppStore((s) => s.accounts)
  const cashBalances = useAppStore((s) => s.cashBalances)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const loadReconciliationStatus = useAppStore((s) => s.loadReconciliationStatus)
  const setReconciliationLock = useAppStore((s) => s.setReconciliationLock)
  const deleteReconciliationLock = useAppStore((s) => s.deleteReconciliationLock)
  const pushToast = useAppStore((s) => s.pushToast)

  const [dialogOpen, setDialogOpen] = useState(false)
  const [lockedThroughDate, setLockedThroughDate] = useState<string>(
    () =>
      getPreviousMonthEndDate(new Date().toISOString().slice(0, 10)) ??
      new Date().toISOString().slice(0, 10)
  )
  const [loadingDateExpected, setLoadingDateExpected] = useState(false)
  const [hasExpectedForDate, setHasExpectedForDate] = useState(false)
  const [isEditingExistingLock, setIsEditingExistingLock] = useState(false)
  const [expectedByAccountForDate, setExpectedByAccountForDate] = useState<Record<string, number>>(
    {}
  )
  const [expectedStr, setExpectedStr] = useState('')
  const [observedStr, setObservedStr] = useState('')
  const [diffCategory, setDiffCategory] = useState<ReconciliationDiffCategory>('in_transit_fund')
  const [diffAmountStr, setDiffAmountStr] = useState('')
  const [diffNote, setDiffNote] = useState('')
  const [diffItems, setDiffItems] = useState<ReconciliationDiffItem[]>([])
  const [lockNote, setLockNote] = useState('')
  const [saving, setSaving] = useState(false)

  const dateFetchSeqRef = useRef(0)

  useEffect(() => {
    void loadReconciliationStatus()
  }, [groupScopeKey, loadReconciliationStatus, locale, viewScope])

  const latestLock = reconciliationStatus?.latestLock ?? null
  const retroWarnings = reconciliationStatus?.retroEditWarnings ?? []

  const accountNameById = useMemo(() => {
    const map = new Map<string, string>()
    accounts.forEach((acc, idx) => {
      map.set(acc.id, privacyBlur ? `•••••• #${idx + 1}` : ledgerText(acc.name))
    })
    return map
  }, [accounts, ledgerText, privacyBlur])

  const accountCheckpointDates = useMemo(() => {
    const map = new Map<string, string | null>()
    for (const cb of cashBalances) {
      const prev = map.get(cb.accountId)
      if (cb.latestCheckpointDate && (!prev || cb.latestCheckpointDate > prev)) {
        map.set(cb.accountId, cb.latestCheckpointDate)
      } else if (!map.has(cb.accountId)) {
        map.set(cb.accountId, cb.latestCheckpointDate)
      }
    }
    return map
  }, [cashBalances])

  const loadExpectedBalanceForDate = useCallback(
    async (targetDate: string) => {
      const seq = ++dateFetchSeqRef.current
      setLoadingDateExpected(true)
      try {
        const res = await loadReconciliationStatus({
          scope: viewScope,
          groupScopeKey,
          asOfDate: targetDate
        })
        if (dateFetchSeqRef.current !== seq) return
        const seed = resolveReconciliationFormSeed(
          res && res.ok ? res.data : null,
          targetDate,
          baseCurrency
        )
        setExpectedStr(seed.expectedStr)
        setObservedStr(seed.observedStr)
        setDiffItems(seed.diffItems)
        setLockNote(seed.note)
        setHasExpectedForDate(seed.hasExpectedForDate)
        setIsEditingExistingLock(seed.isEditingExistingLock)
        setExpectedByAccountForDate(seed.expectedByAccountForDate)
      } finally {
        if (dateFetchSeqRef.current === seq) {
          setLoadingDateExpected(false)
        }
      }
    },
    [baseCurrency, groupScopeKey, loadReconciliationStatus, viewScope]
  )

  const openLockModal = () => {
    const targetDate =
      reconciliationStatus?.recommendedNextLockDate ??
      latestLock?.lockedThroughDate ??
      getPreviousMonthEndDate(new Date().toISOString().slice(0, 10)) ??
      new Date().toISOString().slice(0, 10)
    setLockedThroughDate(targetDate)
    setExpectedStr('')
    setObservedStr('')
    setDiffItems([])
    setDiffAmountStr('')
    setDiffNote('')
    setLockNote('')
    setHasExpectedForDate(false)
    setIsEditingExistingLock(false)
    setExpectedByAccountForDate({})
    setDialogOpen(true)
    void loadExpectedBalanceForDate(targetDate)
  }

  const handleLockedDateChange = (nextDate: string) => {
    setLockedThroughDate(nextDate)
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      void loadExpectedBalanceForDate(nextDate)
    }
  }

  const handleAddDiffItem = () => {
    if (!diffAmountStr.trim()) {
      pushToast({ tone: 'warn', title: t('reconciliation.enterAmount') })
      return
    }
    try {
      const amountBaseMinor = toMinorUnits(diffAmountStr.trim(), baseCurrency)
      if (amountBaseMinor === 0) {
        pushToast({ tone: 'warn', title: t('reconciliation.nonZero') })
        return
      }
      setDiffItems((prev) => [
        ...prev,
        {
          category: diffCategory,
          label: t(`reconciliation.category.${diffCategory}`),
          amountBaseMinor,
          note: diffNote.trim() || null
        }
      ])
      setDiffAmountStr('')
      setDiffNote('')
    } catch {
      pushToast({ tone: 'warn', title: t('reconciliation.invalidAmount') })
    }
  }

  const handleSaveLock = async (e: FormEvent) => {
    e.preventDefault()
    if (saving || loadingDateExpected) return
    if (!expectedStr.trim()) {
      pushToast({ tone: 'warn', title: t('reconciliation.missingExpected') })
      return
    }
    if (!observedStr.trim()) {
      pushToast({ tone: 'warn', title: t('reconciliation.missingActual') })
      return
    }
    let expectedMinor = 0
    let observedMinor = 0
    try {
      expectedMinor = toMinorUnits(expectedStr.trim(), baseCurrency)
      observedMinor = toMinorUnits(observedStr.trim(), baseCurrency)
    } catch {
      pushToast({ tone: 'warn', title: t('reconciliation.invalidBalances') })
      return
    }

    setSaving(true)
    const res = await setReconciliationLock({
      scope: viewScope,
      groupScopeKey,
      lockedThroughDate,
      expectedNetWorthBaseMinor: expectedMinor,
      observedNetWorthBaseMinor: observedMinor,
      diffItems,
      note: lockNote.trim() || null
    })
    setSaving(false)
    if (res && res.ok) {
      setDialogOpen(false)
      pushToast({ tone: 'ok', title: t('reconciliation.saved', { date: formatDate(locale, res.data.lockedThroughDate) }) })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('reconciliation.saveError'), description: res.message })
    }
  }

  const handleDeleteLock = async (id: string) => {
    const res = await deleteReconciliationLock(id)
    if (res && res.ok) {
      pushToast({ tone: 'ok', title: t('reconciliation.deleted') })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('reconciliation.deleteError'), description: res.message })
    }
  }

  const formattedLockDate = lockedThroughDate ? formatDate(locale, lockedThroughDate) : '—'
  const accountExpectedEntries = Object.entries(expectedByAccountForDate)

  return (
    <section aria-label={t('reconciliation.label')} className="fv-panel overflow-hidden">
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Lock size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('reconciliation.title')}
          </h2>
          {latestLock ? (
            <Badge tone="ok">{t('reconciliation.reconciled', { date: formatDate(locale, latestLock.lockedThroughDate) })}</Badge>
          ) : (
            <Badge tone="neutral">{t('reconciliation.none')}</Badge>
          )}
          {latestLock && latestLock.unexplainedBaseMinor !== 0 ? (
            <Badge tone="warn">
              {t('reconciliation.unexplained')}{' '}
              <MaskedValue
                value={formatMoney(latestLock.unexplainedBaseMinor, baseCurrency, { showSign: true })}
              />
            </Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={openLockModal}
            className="fv-btn !h-7 !px-2.5 !text-[12px]"
          >
            <CalendarCheck2 size={12.5} strokeWidth={1.85} />
            <span>{latestLock ? t('reconciliation.edit') : t('reconciliation.set')}</span>
          </button>
          {latestLock ? (
            <button
              type="button"
              onClick={() => void handleDeleteLock(latestLock.id)}
              className="fv-icon-btn !h-7 !w-7"
              aria-label={t('reconciliation.remove')}
              title={t('reconciliation.remove')}
            >
              <Trash2 size={12.5} strokeWidth={1.75} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Retro-Edit Warning Banner */}
      {retroWarnings.length > 0 ? (
        <div
          role="alert"
          className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-2.5 text-[12px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <div className="flex items-start gap-2">
            <AlertTriangle
              size={14.5}
              strokeWidth={1.85}
              className="mt-0.5 shrink-0"
              style={{ color: 'var(--status-warn)' }}
            />
            <div>
              <div className="font-semibold" style={{ color: 'var(--status-warn)' }}>
                {t('reconciliation.retro', { total: retroWarnings.length })}
              </div>
              <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {retroWarnings
                  .slice(0, 3)
                  .map((w) => w.reason.replace(w.eventType, () => t(`event.${w.eventType}`)))
                  .join(' · ')}
              </div>
            </div>
          </div>
          <Badge tone="warn">{t('reconciliation.retroBadge')}</Badge>
        </div>
      ) : null}

      {/* Per-account lock & checkpoint badges + latest diff attribution */}
      <div className="space-y-2.5 px-4 py-3 text-[12px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {accounts
            .filter((a) => !a.archived)
            .slice(0, 8)
            .map((acc, idx) => {
              const cpDate = accountCheckpointDates.get(acc.id) ?? latestLock?.lockedThroughDate ?? null
              return (
                <span
                  key={acc.id}
                  className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 rounded-[5px] border px-2 py-1 text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-primary)'
                  }}
                >
                  <span className="font-medium">
                    {privacyBlur ? `•••••• #${idx + 1}` : ledgerText(acc.name)}
                  </span>
                  <span className="font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                    {cpDate ? t('reconciliation.reconciled', { date: formatDate(locale, cpDate) }) : t('reconciliation.open')}
                  </span>
                </span>
              )
            })}
        </div>

        {latestLock ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-num">
              <span>
                {t('reconciliation.expected')}{' '}
                <MaskedValue value={formatMoney(latestLock.expectedNetWorthBaseMinor, baseCurrency)} />
              </span>
              <span>
                {t('reconciliation.actual')}{' '}
                <MaskedValue value={formatMoney(latestLock.observedNetWorthBaseMinor, baseCurrency)} />
              </span>
              <span>
                {t('reconciliation.difference')}{' '}
                <MaskedValue
                  value={formatMoney(latestLock.diffBaseMinor, baseCurrency, { showSign: true })}
                  className="font-semibold"
                />
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {latestLock.diffItems.map((item, idx) => (
                <Badge key={`${item.category}-${idx}`} tone="neutral">
                  {t(`reconciliation.category.${item.category}`)}:{' '}
                  <MaskedValue
                    value={formatMoney(item.amountBaseMinor, baseCurrency, { showSign: true })}
                  />
                </Badge>
              ))}
              {latestLock.note ? (
                <span style={{ color: 'var(--ink-muted)' }}>
                  {t('reconciliation.note', { note: privacyBlur ? '••••••' : ledgerText(latestLock.note) })}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* Modal Form to Create/Update Reconciliation Lock */}
      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title={t('reconciliation.formTitle')}
        description={t('reconciliation.formHelp')}
        widthClass="max-w-[700px]"
        footer={
          <>
            <button type="button" onClick={() => setDialogOpen(false)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="reconciliation-lock-form"
              disabled={saving || loadingDateExpected || !expectedStr.trim() || !observedStr.trim()}
              className="fv-btn fv-btn-primary"
            >
              {saving ? t('saving') : isEditingExistingLock ? t('reconciliation.update') : t('reconciliation.confirm')}
            </button>
          </>
        }
      >
        <form
          id="reconciliation-lock-form"
          onSubmit={(e) => void handleSaveLock(e)}
          className="space-y-3.5"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="recon-lock-date" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('reconciliation.date')}
              </label>
              <input
                id="recon-lock-date"
                type="date"
                required
                value={lockedThroughDate}
                onChange={(e) => handleLockedDateChange(e.target.value)}
                className="fv-input font-mono-num"
              />
            </div>

            <MaskedNumberInput
              label={t('reconciliation.expectedInput', { currency: baseCurrency })}
              value={expectedStr}
              onChange={setExpectedStr}
              prefix={baseCurrency}
              placeholder={loadingDateExpected ? t('reconciliation.loading') : t('reconciliation.calculated')}
            />

            <MaskedNumberInput
              label={t('reconciliation.actualInput', { currency: baseCurrency })}
              value={observedStr}
              onChange={setObservedStr}
              prefix={baseCurrency}
              placeholder={isEditingExistingLock ? t('reconciliation.retained') : t('reconciliation.enterActual')}
            />
          </div>

          {loadingDateExpected ? (
            <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              <RefreshCw size={12} className="fv-spin" />
              <span>{t('reconciliation.calculating', { date: formattedLockDate })}</span>
            </div>
          ) : !hasExpectedForDate ? (
            <div
              role="status"
              className="rounded-[5px] border px-3 py-1.5 text-[11.5px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--status-warn)'
              }}
            >
              {t('reconciliation.incomplete', { date: formattedLockDate })}
            </div>
          ) : null}

          {accountExpectedEntries.length > 0 ? (
            <div
              className="rounded-[6px] border px-3 py-2 text-[11.5px]"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="mb-1 font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('reconciliation.accountExpected', { date: formattedLockDate })}
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono-num">
                {accountExpectedEntries.map(([accId, minor], idx) => (
                  <span key={accId} style={{ color: 'var(--ink-primary)' }}>
                    {privacyBlur ? `•••••• #${idx + 1}` : (accountNameById.get(accId) ?? accId)}:{' '}
                    <MaskedValue value={formatMoney(minor, baseCurrency)} />
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {/* Diff Attribution Category Builder */}
          <div
            className="space-y-2.5 rounded-[6px] border p-3"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('reconciliation.breakdown')}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <select
                aria-label={t('reconciliation.categoryLabel')}
                value={diffCategory}
                onChange={(e) => setDiffCategory(e.target.value as ReconciliationDiffCategory)}
                className="fv-select sm:col-span-4"
              >
                {RECONCILIATION_DIFF_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {t(`reconciliation.category.${cat}`)} ({RECONCILIATION_DIFF_CATEGORY_LABELS[cat]})
                  </option>
                ))}
              </select>
              <div className="sm:col-span-4">
                <MaskedNumberInput
                  aria-label={t('reconciliation.amount')}
                  value={diffAmountStr}
                  onChange={setDiffAmountStr}
                  prefix={baseCurrency}
                  placeholder={t('reconciliation.example')}
                />
              </div>
              <input
                aria-label={t('reconciliation.description')}
                type={privacyBlur ? 'password' : 'text'}
                value={diffNote}
                onChange={(e) => setDiffNote(e.target.value)}
                placeholder={t('reconciliation.shortNote')}
                className="fv-input sm:col-span-3"
              />
              <button
                type="button"
                onClick={handleAddDiffItem}
                className="fv-btn sm:col-span-1"
                aria-label={t('reconciliation.add')}
                title={t('reconciliation.add')}
              >
                <Plus size={13} />
              </button>
            </div>

            {diffItems.length > 0 ? (
              <div className="divide-y rounded-[5px] border" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}>
                {diffItems.map((item, idx) => (
                  <div
                    key={`${item.category}-${idx}`}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[12px]"
                  >
                    <div className="flex items-center gap-2">
                      <Badge tone="neutral">{t(`reconciliation.category.${item.category}`)}</Badge>
                      <MaskedValue
                        value={formatMoney(item.amountBaseMinor, baseCurrency, { showSign: true })}
                        className="font-mono-num font-medium"
                      />
                      {item.note ? (
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {privacyBlur ? '••••••' : ledgerText(item.note)}
                        </span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => setDiffItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="fv-icon-btn !h-5 !w-5"
                      aria-label={t('reconciliation.removeItem')}
                    >
                      <Trash2 size={11.5} />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="recon-lock-note" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('reconciliation.summary')}
            </label>
            <input
              id="recon-lock-note"
              type={privacyBlur ? 'password' : 'text'}
              value={lockNote}
              onChange={(e) => setLockNote(e.target.value)}
              placeholder={t('reconciliation.summaryExample')}
              className="fv-input"
            />
          </div>
        </form>
      </Dialog>
    </section>
  )
}
