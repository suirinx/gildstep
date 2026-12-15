import { useEffect, useMemo, useState, type RefObject } from 'react'
import {
  DEFAULT_VIRTUAL_OVERSCAN,
  DEFAULT_VIRTUAL_THRESHOLD,
  computeVirtualWindow,
  type VirtualWindowInput,
  type VirtualWindowResult
} from '@shared/engine/virtualWindow'

export {
  DEFAULT_VIRTUAL_OVERSCAN,
  DEFAULT_VIRTUAL_THRESHOLD,
  computeVirtualWindow,
  type VirtualWindowInput,
  type VirtualWindowResult
}

export interface VirtualScrollContainerLike {
  readonly scrollTop: number
  readonly clientHeight: number
  addEventListener: (
    type: 'scroll',
    listener: () => void,
    options?: { passive?: boolean }
  ) => void
  removeEventListener: (type: 'scroll', listener: () => void) => void
}

export interface UseVirtualRowsOptions<
  T extends VirtualScrollContainerLike = VirtualScrollContainerLike
> {
  itemCount: number
  rowHeight: number
  overscan?: number
  threshold?: number
  containerRef: RefObject<T | null>
  /** Optional guard (e.g. active tab visibility) so listeners re-bind when container mounts. */
  enabled?: boolean
}

interface GlobalBrowserLike {
  window?: {
    addEventListener?: (type: 'resize', listener: () => void) => void
    removeEventListener?: (type: 'resize', listener: () => void) => void
    requestAnimationFrame?: (cb: () => void) => number
    cancelAnimationFrame?: (id: number) => void
  }
  ResizeObserver?: new (callback: () => void) => {
    observe: (target: unknown) => void
    disconnect: () => void
  }
}

/**
 * Zero-dependency fixed-row-height virtual scrolling hook for long ledger & holdings tables.
 *
 * Activates automatically only when `itemCount > threshold` inside a live scrollable container
 * (`typeof window !== 'undefined'` and `container.clientHeight > 0`). In SSR or when the table
 * is small (`itemCount <= threshold`), returns the full unwindowed range with zero spacers.
 */
export function useVirtualRows<
  T extends VirtualScrollContainerLike = VirtualScrollContainerLike
>(options: UseVirtualRowsOptions<T>): VirtualWindowResult {
  const {
    itemCount,
    rowHeight,
    overscan = DEFAULT_VIRTUAL_OVERSCAN,
    threshold = DEFAULT_VIRTUAL_THRESHOLD,
    containerRef,
    enabled = true
  } = options

  const [metrics, setMetrics] = useState<{ scrollTop: number; viewportHeight: number }>({
    scrollTop: 0,
    viewportHeight: 0
  })

  const shouldObserve = enabled && itemCount > threshold

  useEffect(() => {
    const g = globalThis as unknown as GlobalBrowserLike
    const win = g.window
    if (!shouldObserve || !win) {
      setMetrics((prev) =>
        prev.scrollTop === 0 && prev.viewportHeight === 0
          ? prev
          : { scrollTop: 0, viewportHeight: 0 }
      )
      return
    }

    const container = containerRef.current
    if (!container) return

    let rafId: number | null = null

    const commitMetrics = (): void => {
      const nextScrollTop = Math.max(0, container.scrollTop || 0)
      const nextViewportHeight = Math.max(0, container.clientHeight || 0)
      setMetrics((prev) => {
        if (prev.scrollTop === nextScrollTop && prev.viewportHeight === nextViewportHeight) {
          return prev
        }
        const prevWin = computeVirtualWindow({
          itemCount,
          rowHeight,
          scrollTop: prev.scrollTop,
          viewportHeight: prev.viewportHeight,
          overscan,
          threshold
        })
        const nextWin = computeVirtualWindow({
          itemCount,
          rowHeight,
          scrollTop: nextScrollTop,
          viewportHeight: nextViewportHeight,
          overscan,
          threshold
        })
        if (
          prev.viewportHeight === nextViewportHeight &&
          prevWin.startIndex === nextWin.startIndex &&
          prevWin.endIndex === nextWin.endIndex &&
          prevWin.isVirtualized === nextWin.isVirtualized
        ) {
          return prev
        }
        return { scrollTop: nextScrollTop, viewportHeight: nextViewportHeight }
      })
    }

    const scheduleCommit = (): void => {
      if (rafId !== null) return
      if (typeof win.requestAnimationFrame === 'function') {
        rafId = win.requestAnimationFrame(() => {
          rafId = null
          commitMetrics()
        })
      } else {
        commitMetrics()
      }
    }

    commitMetrics()
    container.addEventListener('scroll', scheduleCommit, { passive: true })

    let resizeObserver: { observe: (target: unknown) => void; disconnect: () => void } | null =
      null
    if (typeof g.ResizeObserver === 'function') {
      resizeObserver = new g.ResizeObserver(scheduleCommit)
      resizeObserver.observe(container)
    } else if (typeof win.addEventListener === 'function') {
      win.addEventListener('resize', scheduleCommit)
    }

    return () => {
      container.removeEventListener('scroll', scheduleCommit)
      if (resizeObserver) {
        resizeObserver.disconnect()
      } else if (typeof win.removeEventListener === 'function') {
        win.removeEventListener('resize', scheduleCommit)
      }
      if (rafId !== null && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId)
      }
    }
  }, [containerRef, itemCount, overscan, rowHeight, shouldObserve, threshold])

  return useMemo(() => {
    const g = globalThis as unknown as GlobalBrowserLike
    const hasWindow = Boolean(g.window)
    return computeVirtualWindow({
      itemCount,
      rowHeight,
      scrollTop: hasWindow && shouldObserve ? metrics.scrollTop : 0,
      viewportHeight: hasWindow && shouldObserve ? metrics.viewportHeight : 0,
      overscan,
      threshold
    })
  }, [
    itemCount,
    metrics.scrollTop,
    metrics.viewportHeight,
    overscan,
    rowHeight,
    shouldObserve,
    threshold
  ])
}
