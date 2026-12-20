import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ArrowRight, Calendar, ShieldCheck, Split } from 'lucide-react'
import type { ComputedPosition } from '@shared/types/domain'
import type { IpcErrorCode } from '@shared/types/ipc'
import { coreResources } from '@shared/i18n/core'
import {
  fromScaledPrice,
  fromScaledQty,
  mulDivHalfEven,
  parseDecimalToScaledBigInt,
  toSafeNumber
} from '@shared/engine/money'
import { getMarketLabels } from '@shared/engine/riskExposure'
import { formatMoney, useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '@renderer/i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedValue } from '../common/MaskedValue'

export interface StockSplitModalProps {
  open: boolean
  position: ComputedPosition | null
  onClose: () => void
  onSuccess?: () => void
}

interface SplitPreset {
  num: number
  den: number
  label: string
}

const SPLIT_PRESETS: readonly SplitPreset[] = [
  { num: 2, den: 1, label: '2:1' },
  { num: 3, den: 1, label: '3:1' },
  { num: 4, den: 1, label: '4:1' },
  { num: 10, den: 1, label: '10:1' },
  { num: 1, den: 2, label: '1:2' },
  { num: 1, den: 5, label: '1:5' }
] as const

function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatUnitPriceReadable(scaledPrice: number): string {
  const raw = fromScaledPrice(scaledPrice, 2)
  const [intPart, fracPart] = raw.split('.')
  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (!fracPart) return groupedInt
  const trimmedFrac = fracPart.length > 4 ? fracPart.slice(0, 4).replace(/0+$/, '') : fracPart
  const finalFrac = trimmedFrac.length < 2 ? trimmedFrac.padEnd(2, '0') : trimmedFrac
  return `${groupedInt}.${finalFrac}`
}

export function StockSplitModal({ open, position, onClose, onSuccess }: StockSplitModalProps) {
  const { t } = useTranslation('holdings')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const pushToast = useAppStore((s) => s.pushToast)
  const applyStockSplit = useAppStore((s) => s.applyStockSplit)
  const ledgerText = useLedgerText()
  const marketLabels = useMemo(() => getMarketLabels(locale), [locale])

  const [splitDate, setSplitDate] = useState(todayIso())
  const [numeratorStr, setNumeratorStr] = useState('2')
  const [denominatorStr, setDenominatorStr] = useState('1')
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const prevOpenAssetRef = useRef<string | null>(null)

  useEffect(() => {
    const currentKey = open && position ? position.assetId : null
    if (currentKey && currentKey !== prevOpenAssetRef.current) {
      setSplitDate(todayIso())
      setNumeratorStr('2')
      setDenominatorStr('1')
      setNote('')
      setFormError(null)
      setSubmitting(false)
    }
    prevOpenAssetRef.current = currentKey
  }, [open, position])

  useEffect(() => {
    setFormError(null)
  }, [locale])

  const parsedRatio = useMemo(() => {
    try {
      const numVal = Number(numeratorStr.trim())
      const denVal = Number(denominatorStr.trim())
      if (
        !Number.isFinite(numVal) ||
        !Number.isFinite(denVal) ||
        numVal <= 0 ||
        denVal <= 0
      ) {
        return { valid: false as const, reason: 'invalid' as const }
      }
      const numScaled = parseDecimalToScaledBigInt(numeratorStr.trim(), 6)
      const denScaled = parseDecimalToScaledBigInt(denominatorStr.trim(), 6)
      if (numScaled <= 0n || denScaled <= 0n) {
        return { valid: false as const, reason: 'invalid' as const }
      }
      if (numScaled === denScaled) {
        return { valid: false as const, reason: 'same' as const }
      }
      return {
        valid: true as const,
        numVal,
        denVal,
        numScaled,
        denScaled,
        isForward: numScaled > denScaled
      }
    } catch {
      return { valid: false as const, reason: 'invalid' as const }
    }
  }, [denominatorStr, numeratorStr])

  const preview = useMemo(() => {
    if (!position || !parsedRatio.valid) return null
    try {
      const nextQtyBig = mulDivHalfEven(
        BigInt(position.quantityScaled),
        parsedRatio.numScaled,
        parsedRatio.denScaled
      )
      const nextAvgCostBig = mulDivHalfEven(
        BigInt(position.avgCostUnitPriceScaled),
        parsedRatio.denScaled,
        parsedRatio.numScaled
      )
      return {
        newQuantityScaled: toSafeNumber(nextQtyBig, 'split new quantity'),
        newAvgCostScaled: toSafeNumber(nextAvgCostBig, 'split new avg cost')
      }
    } catch {
      return null
    }
  }, [parsedRatio, position])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!position || submitting) return
    setFormError(null)

    if (!/^\d{4}-\d{2}-\d{2}$/.test(splitDate.trim())) {
      setFormError(t('split.invalidDate', { defaultValue: 'Select a valid effective date.' }))
      return
    }
    if (!parsedRatio.valid) {
      setFormError(
        parsedRatio.reason === 'same'
          ? t('split.sameRatio', {
              defaultValue: 'Split ratio numerator and denominator cannot be equal (1:1 has no effect).'
            })
          : t('split.invalidRatio', {
              defaultValue: 'Numerator and denominator must be valid positive numbers.'
            })
      )
      return
    }
    if (typeof applyStockSplit !== 'function') {
      setFormError(t('split.failedToast', { defaultValue: 'Could not apply stock split' }))
      return
    }

    setSubmitting(true)
    try {
      const res = await applyStockSplit({
        assetId: position.assetId,
        eventDate: splitDate.trim(),
        ratioNumerator: parsedRatio.numVal,
        ratioDenominator: parsedRatio.denVal,
        note: note.trim() ? note.trim() : undefined
      })

      if (res && res.ok) {
        pushToast({
          tone: 'ok',
          title: t('split.successToast', {
            symbol: position.asset.symbol,
            num: numeratorStr.trim(),
            den: denominatorStr.trim(),
            defaultValue: `Applied ${numeratorStr.trim()}:${denominatorStr.trim()} split for ${position.asset.symbol}`
          })
        })
        onSuccess?.()
        onClose()
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        const ipcCatalog = coreResources[locale].errors.ipc
        const desc =
          res.error && Object.hasOwn(ipcCatalog, res.error)
            ? ipcErrorText(res.error as IpcErrorCode, locale)
            : !privacyBlur && (res.message || res.error)
              ? (res.message || res.error)
              : ipcErrorText('INTERNAL_ERROR', locale)
        setFormError(desc ?? t('split.failedToast', { defaultValue: 'Could not apply stock split' }))
        pushToast({
          tone: 'danger',
          title: t('split.failedToast', { defaultValue: 'Could not apply stock split' }),
          description: desc
        })
      }
    } finally {
      setSubmitting(false)
    }
  }

  const isOpen = open && Boolean(position)
  const assetName = position ? ledgerText(position.asset.name) : ''

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      title={
        position
          ? t('split.title', {
              symbol: position.asset.symbol,
              defaultValue: `Stock Split / Reverse Split · ${position.asset.symbol}`
            })
          : t('split.titleGeneric', { defaultValue: 'Stock Split / Reverse Split' })
      }
      description={t('split.description', {
        defaultValue:
          'Adjusts position quantity and average cost proportionally while keeping total cost basis strictly unchanged (zero cash flow, no TWR/XIRR distortion).'
      })}
      widthClass="max-w-[540px]"
      footer={
        <>
          <button type="button" onClick={onClose} className="fv-btn">
            {t('cancel')}
          </button>
          <button
            type="submit"
            form="stock-split-form"
            data-testid="stock-split-confirm-btn"
            disabled={submitting || !parsedRatio.valid || !preview}
            className="fv-btn fv-btn-primary"
          >
            <Split size={13.5} strokeWidth={1.9} />
            <span>
              {submitting
                ? t('split.submitting', { defaultValue: 'Applying…' })
                : t('split.confirmBtn', { defaultValue: 'Confirm Split' })}
            </span>
          </button>
        </>
      }
    >
      {position ? (
        <form
          id="stock-split-form"
          data-testid="stock-split-modal"
          onSubmit={(e) => void handleSubmit(e)}
          className="flex flex-col gap-4"
        >
          {/* Target Holding Summary */}
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3.5 py-2.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="min-w-0">
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('split.currentHolding', { defaultValue: 'Target Holding' })}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <span
                  className="truncate text-[13.5px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <MaskedValue value={assetName} />
                </span>
                <span
                  className="font-mono-num text-[11.5px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {position.asset.symbol}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="neutral">{marketLabels[position.asset.market]}</Badge>
              <Badge tone="neutral">{position.asset.currency}</Badge>
              {parsedRatio.valid ? (
                <Badge tone={parsedRatio.isForward ? 'accent' : 'warn'}>
                  {parsedRatio.isForward
                    ? t('split.forwardBadge', { defaultValue: 'Forward Split' })
                    : t('split.reverseBadge', { defaultValue: 'Reverse Split' })}
                </Badge>
              ) : null}
            </div>
          </div>

          {/* Effective Date */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="stock-split-date"
              className="flex items-center gap-1.5 text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <Calendar size={12.5} strokeWidth={1.8} style={{ color: 'var(--ink-muted)' }} />
              <span>{t('split.dateLabel', { defaultValue: 'Effective Split Date' })}</span>
            </label>
            <input
              id="stock-split-date"
              data-testid="stock-split-date-input"
              type="date"
              value={splitDate}
              onChange={(e) => setSplitDate(e.target.value)}
              className="fv-input font-mono-num"
              required
            />
          </div>

          {/* Quick Preset Pills */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('split.presetsLabel', { defaultValue: 'Quick Presets' })}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {SPLIT_PRESETS.map((preset) => {
                const active =
                  numeratorStr.trim() === String(preset.num) &&
                  denominatorStr.trim() === String(preset.den)
                return (
                  <button
                    key={preset.label}
                    type="button"
                    data-testid={`stock-split-preset-${preset.num}-${preset.den}`}
                    aria-pressed={active}
                    onClick={() => {
                      setNumeratorStr(String(preset.num))
                      setDenominatorStr(String(preset.den))
                      setFormError(null)
                    }}
                    className="rounded-full border px-3 py-1 font-mono-num text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                      borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)',
                      color: active ? 'var(--accent)' : 'var(--ink-secondary)'
                    }}
                  >
                    {preset.label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Custom Ratio Inputs */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="stock-split-numerator"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('split.numeratorLabel', { defaultValue: 'New Shares (Numerator)' })}
              </label>
              <input
                id="stock-split-numerator"
                data-testid="stock-split-numerator-input"
                type="number"
                min="0.0001"
                step="any"
                value={numeratorStr}
                onChange={(e) => {
                  setNumeratorStr(e.target.value)
                  setFormError(null)
                }}
                className="fv-input font-mono-num"
                required
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="stock-split-denominator"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('split.denominatorLabel', { defaultValue: 'Old Shares (Denominator)' })}
              </label>
              <input
                id="stock-split-denominator"
                data-testid="stock-split-denominator-input"
                type="number"
                min="0.0001"
                step="any"
                value={denominatorStr}
                onChange={(e) => {
                  setDenominatorStr(e.target.value)
                  setFormError(null)
                }}
                className="fv-input font-mono-num"
                required
              />
            </div>
          </div>

          {parsedRatio.valid ? (
            <div className="text-[11.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              {t('split.ratioReadout', {
                den: denominatorStr.trim(),
                num: numeratorStr.trim(),
                defaultValue: `Every ${denominatorStr.trim()} share(s) become ${numeratorStr.trim()} share(s)`
              })}
            </div>
          ) : (
            <div
              className="flex items-center gap-1.5 text-[11.5px]"
              style={{ color: 'var(--status-warn)' }}
            >
              <AlertTriangle size={13} strokeWidth={1.85} className="shrink-0" />
              <span>
                {parsedRatio.reason === 'same'
                  ? t('split.sameRatio', {
                      defaultValue:
                        'Split ratio numerator and denominator cannot be equal (1:1 has no effect).'
                    })
                  : t('split.invalidRatio', {
                      defaultValue: 'Numerator and denominator must be valid positive numbers.'
                    })}
              </span>
            </div>
          )}

          {/* Real-Time Before -> After Preview Card */}
          <div
            data-testid="stock-split-preview"
            className="flex flex-col gap-2.5 rounded-[10px] border p-3.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div
              className="text-[12px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('split.previewTitle', { defaultValue: 'Live Preview (Before -> After)' })}
            </div>

            <div className="divide-y text-[12px]" style={{ borderColor: 'var(--border-hairline)' }}>
              {/* Quantity Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0">
                <span style={{ color: 'var(--ink-muted)' }}>
                  {t('split.qtyLabel', { defaultValue: 'Quantity' })}
                </span>
                <div className="flex items-center gap-2 font-mono-num">
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    <MaskedValue value={fromScaledQty(position.quantityScaled, true)} />
                  </span>
                  <ArrowRight size={12.5} strokeWidth={1.85} style={{ color: 'var(--ink-muted)' }} />
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {preview ? (
                      <MaskedValue value={fromScaledQty(preview.newQuantityScaled, true)} />
                    ) : (
                      '--'
                    )}
                  </span>
                </div>
              </div>

              {/* Average Cost Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span style={{ color: 'var(--ink-muted)' }}>
                  {t('split.avgCostLabel', { defaultValue: 'Avg. Cost' })}
                </span>
                <div className="flex items-center gap-2 font-mono-num">
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    <MaskedValue
                      value={`${position.asset.currency} ${formatUnitPriceReadable(position.avgCostUnitPriceScaled)}`}
                    />
                  </span>
                  <ArrowRight size={12.5} strokeWidth={1.85} style={{ color: 'var(--ink-muted)' }} />
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {preview ? (
                      <MaskedValue
                        value={`${position.asset.currency} ${formatUnitPriceReadable(preview.newAvgCostScaled)}`}
                      />
                    ) : (
                      '--'
                    )}
                  </span>
                </div>
              </div>

              {/* Total Cost Basis Row (Strictly Unchanged) */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <span style={{ color: 'var(--ink-muted)' }}>
                  {t('split.totalCostLabel', { defaultValue: 'Total Cost Basis' })}
                </span>
                <div className="flex items-center gap-2 font-mono-num">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    <MaskedValue
                      value={formatMoney(position.costBasisMinor, position.asset.currency)}
                    />
                  </span>
                  <Badge tone="ok">
                    {t('split.unchangedBadge', { defaultValue: 'Unchanged' })}
                  </Badge>
                </div>
              </div>
            </div>

            <div
              className="flex items-start gap-1.5 border-t pt-2 text-[11px]"
              style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
            >
              <ShieldCheck
                size={13}
                strokeWidth={1.85}
                className="mt-0.5 shrink-0"
                style={{ color: 'var(--status-ok)' }}
              />
              <span>
                {t('split.accountingNote', {
                  defaultValue:
                    'Recorded atomically as an immutable corporate action with full reversal support.'
                })}
              </span>
            </div>
          </div>

          {/* Optional Note */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="stock-split-note"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('split.noteLabel', { defaultValue: 'Note (Optional)' })}
            </label>
            <input
              id="stock-split-note"
              data-testid="stock-split-note-input"
              type={privacyBlur ? 'password' : 'text'}
              disabled={privacyBlur}
              value={privacyBlur && note ? '••••••' : note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('split.notePlaceholder', {
                defaultValue: 'e.g. 10-for-1 forward split'
              })}
              className="fv-input"
            />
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
        </form>
      ) : null}
    </Dialog>
  )
}
