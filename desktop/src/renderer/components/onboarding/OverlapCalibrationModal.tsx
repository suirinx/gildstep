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
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const isZh = locale === 'zh-CN'

  if (!open || !overlap || !overlap.hasOverlap) return null

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={isZh ? '检测到历史补录与期初持仓重叠' : 'Historical Backfill Overlaps Opening Snapshot'}
      description={
        isZh
          ? `你正在补录 ${overlap.backfillBusinessDate} 的记录，该日期早于或等于 ${symbol} 的期初持仓基准日 (${overlap.openingAsOfDate})。为避免重复累加份额，请确认以下校准预览。`
          : `This ${overlap.backfillBusinessDate} entry is on or before ${symbol}'s opening holdings date (${overlap.openingAsOfDate}). Confirm calibration below to avoid double-counting shares.`
      }
      widthClass="max-w-[540px]"
      footer={
        <>
          <button
            type="button"
            data-testid="overlap-cancel-btn"
            onClick={onCancel}
            className="fv-btn"
          >
            {isZh ? '取消并返回检查日期' : 'Cancel & Review Date'}
          </button>
          <button
            type="button"
            data-testid="overlap-confirm-btn"
            onClick={onConfirmCalibrated}
            className="fv-btn fv-btn-primary"
          >
            <CheckCircle2 size={14} strokeWidth={1.9} />
            <span>
              {isZh ? '按差额自动校准期初持仓并保存' : 'Apply Delta Calibration & Save'}
            </span>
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
            <div className="font-semibold">
              {isZh ? '严禁直接简单累加' : 'Preventing Duplicate Share Count'}
            </div>
            <p className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              {isZh
                ? '若直接累加，总持仓会被错误放大；校准后将自动扣减期初基准份额，确保基准日后的实际持仓完全准确。'
                : 'Adding directly would inflate holdings. Calibrating adjusts the opening baseline so your actual position stays exact.'}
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
              {isZh ? '若直接叠加（错误重复）' : 'Without Calibration (Double-Counted)'}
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
              {isZh ? '校准后最终持仓（推荐）' : 'Calibrated Final Quantity (Recommended)'}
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
              {isZh ? '校准后期初基准数量' : 'Adjusted Opening Baseline Qty'}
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
              {isZh ? '校准后期初基准成本' : 'Adjusted Opening Cost Basis'}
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
            {isZh
              ? '提示：补录数量超过原期初快照数量，期初基准将被归零以保持净持仓一致。'
              : 'Note: Backfill quantity exceeds the opening snapshot; opening baseline will be reduced to zero.'}
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
