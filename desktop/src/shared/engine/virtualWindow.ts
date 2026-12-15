// Pure, zero-dependency fixed-row-height windowing calculation for long tables.
// Shared across renderer hooks and Node unit tests (zero DOM / Electron / React deps).

export interface VirtualWindowInput {
  itemCount: number
  rowHeight: number
  scrollTop: number
  viewportHeight: number
  overscan?: number
  threshold?: number
}

export interface VirtualWindowResult {
  startIndex: number
  endIndex: number
  topSpacerPx: number
  bottomSpacerPx: number
  totalHeightPx: number
  isVirtualized: boolean
}

export const DEFAULT_VIRTUAL_OVERSCAN = 10
export const DEFAULT_VIRTUAL_THRESHOLD = 60

/**
 * Pure deterministic fixed-row-height windowing calculation.
 *
 * Passthrough contract:
 * - When `itemCount <= threshold`, returns the full unwindowed `[0, itemCount]` range
 *   with `topSpacerPx = 0`, `bottomSpacerPx = 0`, `isVirtualized = false`.
 * - When `viewportHeight <= 0` (Node SSR, jsdom, or unmeasured test container), returns
 *   the full unwindowed `[0, itemCount]` range so SSR/unit/E2E tests stay 100% deterministic.
 * - When `itemCount > threshold` and `viewportHeight > 0`, returns the visible slice plus
 *   `overscan` rows on each side with exact pixel spacers preserving total scroll height.
 */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindowResult {
  const safeCount = Number.isFinite(input.itemCount)
    ? Math.max(0, Math.floor(input.itemCount))
    : 0
  const safeRowHeight =
    Number.isFinite(input.rowHeight) && input.rowHeight > 0 ? input.rowHeight : 1
  const safeOverscan =
    input.overscan !== undefined && Number.isFinite(input.overscan)
      ? Math.max(0, Math.floor(input.overscan))
      : DEFAULT_VIRTUAL_OVERSCAN
  const safeThreshold =
    input.threshold !== undefined && Number.isFinite(input.threshold)
      ? Math.max(0, Math.floor(input.threshold))
      : DEFAULT_VIRTUAL_THRESHOLD
  const safeViewportHeight = Number.isFinite(input.viewportHeight)
    ? Math.max(0, input.viewportHeight)
    : 0
  const safeScrollTop = Number.isFinite(input.scrollTop) ? Math.max(0, input.scrollTop) : 0
  const totalHeightPx = safeCount * safeRowHeight

  if (safeCount === 0 || safeCount <= safeThreshold || safeViewportHeight <= 0) {
    return {
      startIndex: 0,
      endIndex: safeCount,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx,
      isVirtualized: false
    }
  }

  const maxScrollTop = Math.max(0, totalHeightPx - safeViewportHeight)
  const clampedScrollTop = Math.min(safeScrollTop, maxScrollTop)

  const firstVisible = Math.floor(clampedScrollTop / safeRowHeight)
  const lastVisibleExclusive = Math.ceil((clampedScrollTop + safeViewportHeight) / safeRowHeight)

  const startIndex = Math.max(0, firstVisible - safeOverscan)
  const endIndex = Math.min(safeCount, lastVisibleExclusive + safeOverscan)
  const topSpacerPx = startIndex * safeRowHeight
  const bottomSpacerPx = Math.max(0, (safeCount - endIndex) * safeRowHeight)

  return {
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
    isVirtualized: true
  }
}
