// Pure zero-dependency daily bar split-jump discontinuity detector (P1-20).
// Extracted from `marketCalendar.ts` so `quant-backtest-worker.js` stays lightweight
// without pulling obligations/lookthrough/i18n bundles into worker threads.

export interface SplitLikeJumpFinding {
  barDate: string
  prevDate: string
  /** Signed single-day close change ratio `(close - prevClose) / prevClose` (e.g. -0.5 for 2:1 split). */
  jumpRatio: number
}

export interface DetectSplitJumpOptions {
  /**
   * Optional symmetric magnitude threshold override (e.g. `0.35` checks drops `<= -0.35` and jumps `>= +0.35`).
   * When omitted, uses asymmetric real-market defaults: `dropThresholdRatio = 0.38` (`>= 38%` drop)
   * and `riseThresholdRatio = 0.80` (`>= 80%` jump).
   */
  thresholdRatio?: number
  dropThresholdRatio?: number
  riseThresholdRatio?: number
}

export const DEFAULT_SPLIT_DROP_THRESHOLD_RATIO = 0.38
export const DEFAULT_SPLIT_RISE_THRESHOLD_RATIO = 0.8

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function roundRatio(value: number): number {
  if (!Number.isFinite(value)) return 0
  const rounded = Math.round(value * 10_000) / 10_000
  return Object.is(rounded, -0) ? 0 : rounded
}

/**
 * Scans chronological daily bars for suspicious single-day unadjusted split-like discontinuities
 * (P1-20), defaulting to `>= 38%` drop (`jumpRatio <= -0.38`) or `>= 80%` jump (`jumpRatio >= 0.80`).
 */
export function detectSplitLikeDailyJumps(
  bars: ReadonlyArray<{ barDate: string; close: number; open?: number }>,
  options?: DetectSplitJumpOptions
): SplitLikeJumpFinding[] {
  if (bars.length < 2) return []

  const hasCustomThreshold =
    options?.thresholdRatio !== undefined &&
    Number.isFinite(options.thresholdRatio) &&
    options.thresholdRatio > 0
  const dropThreshold =
    options?.dropThresholdRatio !== undefined &&
    Number.isFinite(options.dropThresholdRatio) &&
    options.dropThresholdRatio > 0
      ? options.dropThresholdRatio
      : hasCustomThreshold
        ? options!.thresholdRatio!
        : DEFAULT_SPLIT_DROP_THRESHOLD_RATIO
  const riseThreshold =
    options?.riseThresholdRatio !== undefined &&
    Number.isFinite(options.riseThresholdRatio) &&
    options.riseThresholdRatio > 0
      ? options.riseThresholdRatio
      : hasCustomThreshold
        ? options!.thresholdRatio!
        : DEFAULT_SPLIT_RISE_THRESHOLD_RATIO

  // Deduplicate by barDate and sort chronologically
  const byDate = new Map<string, { barDate: string; close: number; open?: number }>()
  for (const bar of bars) {
    if (!bar || typeof bar.barDate !== 'string' || !ISO_DATE_RE.test(bar.barDate.trim())) {
      continue
    }
    if (!Number.isFinite(bar.close) || bar.close <= 0) continue
    byDate.set(bar.barDate.trim(), {
      barDate: bar.barDate.trim(),
      close: bar.close,
      open: bar.open
    })
  }

  const sorted = Array.from(byDate.values()).sort((a, b) => a.barDate.localeCompare(b.barDate))
  const findings: SplitLikeJumpFinding[] = []

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]
    const curr = sorted[i]
    const rawRatio = (curr.close - prev.close) / prev.close
    if (rawRatio <= -dropThreshold || rawRatio >= riseThreshold) {
      findings.push({
        barDate: curr.barDate,
        prevDate: prev.barDate,
        jumpRatio: roundRatio(rawRatio)
      })
    }
  }

  return findings
}
