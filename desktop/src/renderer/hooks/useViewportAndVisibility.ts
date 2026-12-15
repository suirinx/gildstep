import { useEffect, useRef, useState } from 'react'

/**
 * Windows Performance Optimization Hook (Task 18):
 * Defers heavy chart / calendar SVG rendering until the container enters the viewport.
 * Returns `true` immediately during SSR / headless unit tests where `IntersectionObserver` is absent.
 */
export function useInViewport<T extends HTMLElement = HTMLDivElement>(
  rootMargin = '120px'
): { ref: React.RefObject<T | null>; inViewport: boolean } {
  const ref = useRef<T | null>(null)
  const [inViewport, setInViewport] = useState<boolean>(
    () => typeof window === 'undefined' || typeof IntersectionObserver === 'undefined'
  )

  useEffect(() => {
    if (inViewport) return
    const node = ref.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setInViewport(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInViewport(true)
          observer.disconnect()
        }
      },
      { rootMargin }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [inViewport, rootMargin])

  return { ref, inViewport }
}

/**
 * Windows Performance Optimization Hook (Task 18):
 * Tracks `document.visibilityState` so hidden windows/views pause background polling & chart re-renders.
 */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  )

  useEffect(() => {
    if (typeof document === 'undefined') return
    const handleVisibility = () => {
      setVisible(document.visibilityState !== 'hidden')
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  return visible
}
