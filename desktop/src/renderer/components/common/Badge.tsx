import type { ReactNode } from 'react'

export type BadgeTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger' | 'pnl-up' | 'pnl-down'

export interface BadgeProps {
  tone?: BadgeTone
  children: ReactNode
  className?: string
  title?: string
}

const TONE_STYLES: Record<BadgeTone, { bg: string; border: string; text: string }> = {
  neutral: {
    bg: 'var(--bg-subtle)',
    border: 'var(--border-hairline)',
    text: 'var(--ink-secondary)'
  },
  accent: {
    bg: 'var(--accent-soft)',
    border: 'var(--accent-border)',
    text: 'var(--accent)'
  },
  ok: {
    bg: 'var(--status-ok-soft)',
    border: 'var(--status-ok-border)',
    text: 'var(--status-ok)'
  },
  warn: {
    bg: 'var(--status-warn-soft)',
    border: 'var(--status-warn-border)',
    text: 'var(--status-warn)'
  },
  danger: {
    bg: 'var(--status-danger-soft)',
    border: 'var(--status-danger-border)',
    text: 'var(--status-danger)'
  },
  'pnl-up': {
    bg: 'var(--pnl-up-soft)',
    border: 'transparent',
    text: 'var(--pnl-up)'
  },
  'pnl-down': {
    bg: 'var(--pnl-down-soft)',
    border: 'transparent',
    text: 'var(--pnl-down)'
  }
}

export function Badge({ tone = 'neutral', children, className = '', title }: BadgeProps) {
  const palette = TONE_STYLES[tone]
  return (
    <span
      title={title}
      className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-[2px] text-[11px] font-medium leading-[1.3] tracking-[0.005em] tabular-nums whitespace-normal [overflow-wrap:anywhere] ${className}`}
      style={{
        backgroundColor: palette.bg,
        borderColor: palette.border,
        color: palette.text
      }}
    >
      {children}
    </span>
  )
}
