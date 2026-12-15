import { useTranslation } from 'react-i18next'
import { useAppStore } from '../../stores/useAppStore'

export const DEFAULT_MASKED_PLACEHOLDER = '••••••'

/**
 * Pure helper for non-DOM contexts such as Recharts axis tick formatters and tooltip formatters.
 * Guarantees monetary strings are replaced cleanly whenever privacyBlur is enabled.
 */
export function maskAmountText(
  value: string,
  privacyBlur: boolean,
  maskedText: string = DEFAULT_MASKED_PLACEHOLDER
): string {
  return privacyBlur ? maskedText : value
}

export interface MaskedValueProps {
  value: string
  maskedText?: string
  /** Optional override when caller manages privacy explicitly */
  forceMask?: boolean
  className?: string
  /** Tooltip shown ONLY when unmasked (never leaks amounts while masked) */
  unmaskedTitle?: string
  as?: 'span' | 'div' | 'strong'
}

export function MaskedValue({
  value,
  maskedText = DEFAULT_MASKED_PLACEHOLDER,
  forceMask,
  className = '',
  unmaskedTitle,
  as: Tag = 'span'
}: MaskedValueProps) {
  const { t } = useTranslation('shell')
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const isMasked = forceMask ?? privacyBlur

  if (isMasked) {
    return (
      <Tag
        className={`tabular-nums select-none tracking-[0.06em] ${className}`}
        aria-label={t('privacy.hidden')}
      >
        {maskedText}
      </Tag>
    )
  }

  return (
    <Tag className={`tabular-nums ${className}`} title={unmaskedTitle}>
      {value}
    </Tag>
  )
}
