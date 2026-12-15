import { useTranslation } from 'react-i18next'
import { useEffect, useId, type ReactNode } from 'react'
import { X } from 'lucide-react'

export interface DialogProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  widthClass?: string
  children: ReactNode
  footer?: ReactNode
  closeOnBackdrop?: boolean
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  widthClass = 'max-w-[540px]',
  children,
  footer,
  closeOnBackdrop = true
}: DialogProps) {
  const { t } = useTranslation('shell')
  const titleId = useId()

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{
        backgroundColor: 'rgba(6, 6, 8, 0.64)',
        backdropFilter: 'blur(4px)'
      }}
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`flex max-h-[86vh] w-full flex-col overflow-hidden rounded-[12px] border ${widthClass}`}
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-modal)'
        }}
      >
        <div
          className="flex items-start justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="min-w-0">
            <h2
              id={titleId}
              className="m-0 text-[15px] font-semibold tracking-[-0.015em]"
              style={{ color: 'var(--ink-primary)' }}
            >
              {title}
            </h2>
            {description ? (
              <p className="mt-0.5 mb-0 text-[12px] leading-[1.5]" style={{ color: 'var(--ink-muted)' }}>
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="fv-icon-btn !h-7 !w-7 shrink-0 !rounded-full"
            style={{ borderColor: 'var(--border-hairline)' }}
            aria-label={t('window.closeLabel')}
            title={t('window.esc')}
          >
            <X size={14} strokeWidth={1.85} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>

        {footer ? (
          <div
            className="flex items-center justify-end gap-2 border-t px-5 py-3.5"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-drawer)'
            }}
          >
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  )
}
