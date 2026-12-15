import { useTranslation } from 'react-i18next'
import { AlertTriangle, ArrowRight, CheckCircle2 } from 'lucide-react'
import { fromScaledQty } from '@shared/engine/money'
import type { CurrencyCode } from '@shared/types/domain'
import { formatMoney } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Dialog } from '../common/Dialog'
import type { OpeningSnapshotOverlapResult } from './overlapCalibration'

export interface OverlapCalibrationModalProps {
  open: boolean
  symbol: string
  currency: CurrencyCode
  overlap: OpeningSnapshotOverlapResult | null
  onConfirmCalibrated: () => void
  onCancel: () => void
}

function formatQtyDisplay(qtyScaled: number, privacyBlur: boolean): string {
  if (privacyBlur) return '••••••'
  return fromScaledQty(qtyScaled).replace(/\.?0+$/, '') || '0'
}

function formatMinorDisplay(minor: number | null, currency: CurrencyCode, privacyBlur: boolean): string {
  if (minor === null) return '--'
  if (privacyBlur) return '••••••'
  return formatMoney(minor, currency)
}

export function OverlapCalibrationModal({
  open,
  symbol,
  currency,
  overlap,
  onConfirmCalibrated,
  onCancel
}: OverlapCalibrationModalProps) {
  const { t } = useTranslation('v1')
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)

  if (!open || !overlap || !overlap.hasOverlap) return null

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={t('overlap.title')}
      description={t('overlap.description', {
        backfillDate: overlap.backfillBusinessDate,
        symbol,
        openingDate: overlap.openingAsOfDate
      })}
      widthClass="max-w-[540px]"
      footer={
        <>
          <button
            type="button"
            data-testid="overlap-cancel-btn"
            onClick={onCancel}
            className="fv-btn"
          >
            {t('overlap.cancelBtn')}
          </button>
          <button
            type="button"
            data-testid="overlap-confirm-btn"
            onClick={onConfirmCalibrated}
            className="fv-btn fv-btn-primary"
          >
            <CheckCircle2 size={14} strokeWidth={1.9} />
            <span>{t('overlap.confirmBtn')}</span>
          </button>
        </>
      }
    >
      <div data-testid="overlap-calibration-modal" className="flex flex-col gap-3.5 text-[12.5px]">
        <div
          className="flex items-start gap-2.5 rounded-[var(--radius-md)] border px-3 py-2.5"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <AlertTriangle
            size={15}
            strokeWidth={1.9}
            className="mt-0.5 shrink-0"
            style={{ color: 'var(--status-warn)' }}
          />
          <div className="space-y-1">
            <div className="font-semibold">{t('overlap.warningTitle')}</div>
            <p className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              {t('overlap.warningDesc')}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div
            className="rounded-[var(--radius-md)] border p-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('overlap.naiveLabel')}
            </div>
            <div
              data-testid="overlap-naive-qty"
              className="mt-1 font-mono text-[15px] font-semibold line-through tabular-nums"
              style={{ color: 'var(--status-danger)' }}
            >
              {formatQtyDisplay(overlap.naiveDoubleCountedQtyScaled, privacyBlur)}
            </div>
          </div>

          <div
            className="rounded-[var(--radius-md)] border p-3"
            style={{
              backgroundColor: 'var(--status-ok-soft)',
              borderColor: 'var(--status-ok-border)'
            }}
          >
            <div className="text-[11px]" style={{ color: 'var(--status-ok)' }}>
              {t('overlap.finalLabel')}
            </div>
            <div
              data-testid="overlap-final-qty"
              className="mt-1 font-mono text-[15px] font-semibold tabular-nums"
              style={{ color: 'var(--ink-primary)' }}
            >
              {formatQtyDisplay(overlap.finalCombinedQtyScaled, privacyBlur)}
            </div>
          </div>
        </div>

        <div
          className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border px-3 py-2.5 text-[12px]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span style={{ color: 'var(--ink-secondary)' }}>
              {t('overlap.adjustedQtyLabel')}
            </span>
            <span className="flex items-center gap-1.5 font-mono font-semibold tabular-nums">
              <ArrowRight size={12} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
              <span data-testid="overlap-calibrated-opening-qty">
                {formatQtyDisplay(overlap.calibratedOpeningQtyScaled, privacyBlur)}
              </span>
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span style={{ color: 'var(--ink-secondary)' }}>
              {t('overlap.adjustedCostLabel')}
            </span>
            <span
              data-testid="overlap-calibrated-opening-cost"
              className="font-mono font-semibold tabular-nums"
            >
              {formatMinorDisplay(overlap.calibratedOpeningCostMinor, currency, privacyBlur)}
            </span>
          </div>
        </div>

        {overlap.exceedsOpeningQuantity ? (
          <div
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11.5px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            {t('overlap.exceedsWarning')}
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
