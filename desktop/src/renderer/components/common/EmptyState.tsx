import type { ReactNode } from 'react'

export interface EmptyStateProps {
  icon: ReactNode
  title: string
  description: string
  action?: ReactNode
  secondaryAction?: ReactNode
  compact?: boolean
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  secondaryAction,
  compact = false
}: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center rounded-[10px] border text-center ${
        compact ? 'px-5 py-7' : 'px-8 py-12'
      }`}
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-hairline)',
        boxShadow: 'var(--shadow-card)'
      }}
    >
      <div
        className="mb-3.5 flex h-11 w-11 items-center justify-center rounded-full border"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--ink-secondary)',
          boxShadow: 'inset 0 0.5px 0 var(--surface-rim)'
        }}
      >
        {icon}
      </div>
      <h3
        className="m-0 text-[14px] font-semibold tracking-[-0.015em]"
        style={{ color: 'var(--ink-primary)' }}
      >
        {title}
      </h3>
      <p
        className="mt-1.5 mb-0 max-w-[420px] text-[12.5px] leading-[1.6]"
        style={{ color: 'var(--ink-muted)' }}
      >
        {description}
      </p>
      {action || secondaryAction ? (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {action}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  )
}
