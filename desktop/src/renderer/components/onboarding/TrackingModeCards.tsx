import { useTranslation } from 'react-i18next'
import { Check, Layers, ReceiptText, Wallet } from 'lucide-react'
import type { AccountTrackingMode, AccountType } from '@shared/types/domain'

export interface TrackingModeOptionDef {
  id: AccountTrackingMode
  titleKey: string
  subtitleKey: string
  effortKey: string
  metricsKey: string
  xirrNoteKey: string | null
  icon: typeof Wallet
}

export const TRACKING_MODE_OPTIONS: readonly TrackingModeOptionDef[] = [
  {
    id: 'balance_only',
    titleKey: 'trackingMode.balance_only.title',
    subtitleKey: 'trackingMode.balance_only.subtitle',
    effortKey: 'trackingMode.balance_only.effort',
    metricsKey: 'trackingMode.balance_only.metrics',
    xirrNoteKey: 'trackingMode.balance_only.xirrNote',
    icon: Wallet
  },
  {
    id: 'holdings_snapshot',
    titleKey: 'trackingMode.holdings_snapshot.title',
    subtitleKey: 'trackingMode.holdings_snapshot.subtitle',
    effortKey: 'trackingMode.holdings_snapshot.effort',
    metricsKey: 'trackingMode.holdings_snapshot.metrics',
    xirrNoteKey: 'trackingMode.holdings_snapshot.xirrNote',
    icon: Layers
  },
  {
    id: 'transactions_full',
    titleKey: 'trackingMode.transactions_full.title',
    subtitleKey: 'trackingMode.transactions_full.subtitle',
    effortKey: 'trackingMode.transactions_full.effort',
    metricsKey: 'trackingMode.transactions_full.metrics',
    xirrNoteKey: null,
    icon: ReceiptText
  }
] as const

export function recommendTrackingModeForAccountType(accountType: AccountType): AccountTrackingMode {
  switch (accountType) {
    case 'bank':
    case 'cash_wallet':
    case 'credit_card':
      return 'balance_only'
    case 'fund_platform':
      return 'holdings_snapshot'
    case 'broker':
    case 'crypto_exchange':
    case 'other':
    default:
      return 'transactions_full'
  }
}

export interface TrackingModeCardsProps {
  selectedMode: AccountTrackingMode
  onSelectMode: (mode: AccountTrackingMode) => void
  compact?: boolean
}

export function TrackingModeCards({
  selectedMode,
  onSelectMode,
  compact = false
}: TrackingModeCardsProps) {
  const { t } = useTranslation('v1')

  return (
    <div
      data-testid="tracking-mode-cards"
      role="radiogroup"
      aria-label={t('trackingMode.ariaLabel')}
      className="flex flex-col gap-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
          {t('trackingMode.heading')}
        </span>
        <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          {t('trackingMode.overrideHint')}
        </span>
      </div>

      <div className={compact ? 'grid grid-cols-3 gap-2' : 'grid grid-cols-1 gap-2 sm:grid-cols-3'}>
        {TRACKING_MODE_OPTIONS.map((opt) => {
          const Icon = opt.icon
          const selected = selectedMode === opt.id
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={selected}
              data-testid={`tracking-mode-card-${opt.id}`}
              data-selected={selected ? 'true' : 'false'}
              onClick={() => onSelectMode(opt.id)}
              className="flex flex-col items-start gap-1.5 rounded-[var(--radius-md)] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                borderColor: selected ? 'var(--accent-border)' : 'var(--border-hairline)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="flex w-full items-center justify-between gap-1.5">
                <span className="flex items-center gap-1.5">
                  <Icon
                    size={14}
                    strokeWidth={1.85}
                    style={{ color: selected ? 'var(--accent)' : 'var(--ink-muted)' }}
                  />
                  <span className="text-[12.5px] font-semibold">
                    {t(opt.titleKey)}
                  </span>
                </span>
                {selected ? (
                  <Check size={13} strokeWidth={2.2} style={{ color: 'var(--accent)' }} />
                ) : null}
              </div>

              <p className="text-[11px] leading-[1.45]" style={{ color: 'var(--ink-secondary)' }}>
                {t(opt.subtitleKey)}
              </p>

              {!compact ? (
                <div className="mt-0.5 flex flex-col gap-1 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  <span>{t(opt.effortKey)}</span>
                  <span>
                    {t('trackingMode.metricsPrefix')}
                    {t(opt.metricsKey)}
                  </span>
                </div>
              ) : null}
            </button>
          )
        })}
      </div>

      {(() => {
        const current = TRACKING_MODE_OPTIONS.find((o) => o.id === selectedMode)
        if (!current?.xirrNoteKey) return null
        return (
          <div
            data-testid="tracking-mode-xirr-notice"
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            {t(current.xirrNoteKey)}
          </div>
        )
      })()}
    </div>
  )
}
