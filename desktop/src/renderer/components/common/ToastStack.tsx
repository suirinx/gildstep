import { useTranslation } from 'react-i18next'
import { useEffect } from 'react'
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { useAppStore, type ToastTone } from '../../stores/useAppStore'

const TONE_META: Record<
  ToastTone,
  { color: string; softBg: string; border: string; Icon: typeof Info }
> = {
  ok: {
    color: 'var(--status-ok)',
    softBg: 'var(--status-ok-soft)',
    border: 'var(--status-ok-border)',
    Icon: CheckCircle2
  },
  info: {
    color: 'var(--accent)',
    softBg: 'var(--accent-soft)',
    border: 'var(--border-strong)',
    Icon: Info
  },
  warn: {
    color: 'var(--status-warn)',
    softBg: 'var(--status-warn-soft)',
    border: 'var(--status-warn-border)',
    Icon: AlertTriangle
  },
  danger: {
    color: 'var(--status-danger)',
    softBg: 'var(--status-danger-soft)',
    border: 'var(--status-danger-border)',
    Icon: XCircle
  }
}

export function ToastStack() {
  const { t } = useTranslation('shell')
  const toasts = useAppStore((s) => s.toasts)
  const dismissToast = useAppStore((s) => s.dismissToast)

  useEffect(() => {
    if (toasts.length === 0) return
    const timers = toasts.map((item) =>
      window.setTimeout(
        () => {
          dismissToast(item.id)
        },
        item.durationMs ?? (item.onAction ? 5500 : item.tone === 'danger' ? 6000 : 3800)
      )
    )
    return () => {
      timers.forEach((id) => window.clearTimeout(id))
    }
  }, [toasts, dismissToast])

  if (toasts.length === 0) return null

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-8 z-[60] flex w-[348px] max-w-[calc(100vw-32px)] flex-col gap-2"
    >
      {toasts.map((toast) => {
        const meta = TONE_META[toast.tone]
        const Icon = meta.Icon
        return (
          <div
            key={toast.id}
            role="status"
            className="pointer-events-auto flex items-start gap-2.5 rounded-[10px] border px-3.5 py-2.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: meta.border,
              boxShadow: 'var(--shadow-popover)'
            }}
          >
            <div
              className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
              style={{
                backgroundColor: meta.softBg,
                color: meta.color
              }}
            >
              <Icon size={13.5} strokeWidth={1.85} />
            </div>
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="text-[12.5px] font-medium leading-[1.35]" style={{ color: 'var(--ink-primary)' }}>
                {toast.title}
              </div>
              {toast.description ? (
                <div className="mt-0.5 text-[11.5px] leading-[1.45]" style={{ color: 'var(--ink-muted)' }}>
                  {toast.description}
                </div>
              ) : null}
              {toast.actionLabel && toast.onAction ? (
                <div className="mt-2 flex items-center">
                  <button
                    type="button"
                    data-testid="toast-action-btn"
                    onClick={() => {
                      const action = toast.onAction
                      dismissToast(toast.id)
                      void Promise.resolve(action?.()).catch(() => undefined)
                    }}
                    className="inline-flex h-6 items-center gap-1 rounded-full border px-2.5 text-[11px] font-semibold transition-opacity hover:opacity-85"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--accent-border)',
                      color: 'var(--accent)'
                    }}
                  >
                    {toast.actionLabel}
                  </button>
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              className="fv-icon-btn !h-6 !w-6 shrink-0 !rounded-full"
              aria-label={t('dismiss')}
            >
              <X size={13} strokeWidth={1.75} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
