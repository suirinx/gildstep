import { useTranslation } from 'react-i18next'
import { Layers, ReceiptText } from 'lucide-react'
import { Badge } from '../common/Badge'

export type TrackingModeGuideChoice = 'HOLDINGS_SNAPSHOT' | 'TRANSACTIONS'

export interface TrackingModeComparisonCardsProps {
  /** Optional currently highlighted mode (e.g. inside Account / Asset setup) */
  selectedMode?: TrackingModeGuideChoice | null
  /** Optional click handler to make the two matte cards selectable */
  onSelectMode?: (mode: TrackingModeGuideChoice) => void
  /** Compact spacing for modal contexts */
  compact?: boolean
}

export function TrackingModeComparisonCards({
  selectedMode = null,
  onSelectMode,
  compact = false
}: TrackingModeComparisonCardsProps) {
  const { t } = useTranslation('shell')

  const cards: ReadonlyArray<{
    mode: TrackingModeGuideChoice
    testId: string
    icon: typeof Layers
    title: string
    badge: string
    description: string
  }> = [
    {
      mode: 'HOLDINGS_SNAPSHOT',
      testId: 'tracking-mode-card-snapshot',
      icon: Layers,
      title: t('trackingModes.snapshotTitle', {
        defaultValue: 'Simple Holdings Snapshot'
      }),
      badge: t('trackingModes.snapshotBadge', {
        defaultValue: 'Low Maintenance'
      }),
      description: t('trackingModes.snapshotDesc', {
        defaultValue:
          'Low maintenance — update shares or balance once a month; great for bank funds & long-term accounts.'
      })
    },
    {
      mode: 'TRANSACTIONS',
      testId: 'tracking-mode-card-transactions',
      icon: ReceiptText,
      title: t('trackingModes.transactionsTitle', {
        defaultValue: 'Full Transactions'
      }),
      badge: t('trackingModes.transactionsBadge', {
        defaultValue: 'Full Attribution'
      }),
      description: t('trackingModes.transactionsDesc', {
        defaultValue:
          'Full return attribution, XIRR & tax/fee breakdown; ideal with CSV or broker sync.'
      })
    }
  ]

  return (
    <div
      data-testid="tracking-mode-comparison-cards"
      className={compact ? 'space-y-2' : 'space-y-2.5'}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-[11.5px] font-medium"
          style={{ color: 'var(--ink-secondary)' }}
        >
          {t('trackingModes.heading', {
            defaultValue: 'Two Flexible Tracking Modes'
          })}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {cards.map((card) => {
          const Icon = card.icon
          const isSelected = selectedMode === card.mode
          const baseClasses = `flex flex-col gap-1.5 rounded-[var(--radius-md)] border text-left transition-colors ${
            compact ? 'p-3' : 'p-3.5'
          } ${onSelectMode ? 'cursor-pointer hover:bg-[var(--bg-hover)]' : ''}`
          const cardStyle = {
            backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-subtle)',
            borderColor: isSelected ? 'var(--accent-border)' : 'var(--border-hairline)'
          }

          const content = (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Icon
                    size={13.5}
                    strokeWidth={1.85}
                    aria-hidden="true"
                    className="shrink-0"
                    style={{ color: 'var(--accent)' }}
                  />
                  <span
                    className="truncate text-[12.5px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {card.title}
                  </span>
                </div>
                <Badge tone={isSelected ? 'accent' : 'neutral'}>{card.badge}</Badge>
              </div>
              <p
                className="m-0 text-[11.5px] leading-[1.48]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {card.description}
              </p>
            </>
          )

          if (onSelectMode) {
            return (
              <button
                key={card.mode}
                type="button"
                data-testid={card.testId}
                data-tracking-mode={card.mode}
                aria-pressed={isSelected}
                onClick={() => onSelectMode(card.mode)}
                className={baseClasses}
                style={cardStyle}
              >
                {content}
              </button>
            )
          }

          return (
            <div
              key={card.mode}
              data-testid={card.testId}
              data-tracking-mode={card.mode}
              className={baseClasses}
              style={cardStyle}
            >
              {content}
            </div>
          )
        })}
      </div>

      <p
        className="m-0 text-[11px] leading-relaxed"
        style={{ color: 'var(--ink-muted)' }}
      >
        {t('trackingModes.mixNote', {
          defaultValue:
            'You can mix both modes freely across different accounts in the same ledger.'
        })}
      </p>
    </div>
  )
}
