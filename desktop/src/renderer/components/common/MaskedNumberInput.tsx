import { useTranslation } from 'react-i18next'
import { useEffect, useId, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { formatMoneyErrorLocalized } from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'

export interface MaskedNumberInputProps {
  value: string
  onChange: (nextValue: string) => void
  label?: string
  placeholder?: string
  prefix?: string
  suffix?: string
  error?: string | null
  disabled?: boolean
  required?: boolean
  id?: string
  name?: string
  autoFocus?: boolean
  allowNegative?: boolean
  className?: string
  dataTestId?: string
}

/**
 * Privacy-aware numeric input:
 * When global privacyBlur is active, masks entered monetary digits by default (`type="password"`)
 * until the user explicitly toggles per-field reveal. Enabling privacyBlur resets reveal automatically.
 */
export function MaskedNumberInput({
  value,
  onChange,
  label,
  placeholder = '0.00',
  prefix,
  suffix,
  error,
  disabled = false,
  required = false,
  id,
  name,
  autoFocus = false,
  allowNegative = false,
  className = '',
  dataTestId
}: MaskedNumberInputProps) {
  const { t } = useTranslation('shell')
  const generatedId = useId()
  const inputId = id ?? generatedId
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const [fieldRevealed, setFieldRevealed] = useState(false)

  useEffect(() => {
    if (privacyBlur) {
      setFieldRevealed(false)
    }
  }, [privacyBlur])

  const shouldMask = privacyBlur && !fieldRevealed
  // Hardening: Defense-in-depth — NEVER render an error string containing raw masked digits
  const trimmedVal = value.trim()
  const leaksDigitsUnderBlur =
    Boolean(error && privacyBlur) &&
    ((trimmedVal.length >= 2 && error!.includes(trimmedVal)) || /\d{3,}/.test(error!))
  const safeError = leaksDigitsUnderBlur
    ? formatMoneyErrorLocalized('INVALID_DECIMAL', label)
    : error

  const handleTextChange = (raw: string) => {
    const cleaned = allowNegative
      ? raw.replace(/[^\d.,-]/g, '')
      : raw.replace(/[^\d.,]/g, '')
    onChange(cleaned)
  }

  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      {label ? (
        <label
          htmlFor={inputId}
          className="text-[12px] font-medium"
          style={{ color: 'var(--ink-secondary)' }}
        >
          {label}
          {required ? (
            <span className="ml-0.5" style={{ color: 'var(--status-danger)' }}>
              *
            </span>
          ) : null}
        </label>
      ) : null}

      <div
        data-invalid={error ? 'true' : undefined}
        className="fv-input-shell flex h-8 items-center rounded-[6px] border px-2 transition-[border-color,box-shadow]"
      >
        {prefix ? (
          <span
            className="mr-1.5 select-none text-[12px] font-medium tabular-nums"
            style={{ color: 'var(--ink-muted)' }}
          >
            {prefix}
          </span>
        ) : null}

        <input
          id={inputId}
          name={name}
          data-testid={dataTestId}
          data-masked-value={shouldMask && value.trim().length > 0 ? 'hidden' : undefined}
          type={shouldMask ? 'password' : 'text'}
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          disabled={disabled}
          readOnly={shouldMask}
          required={required}
          value={shouldMask ? '' : value}
          placeholder={shouldMask ? '••••••' : placeholder}
          onChange={(e) => {
            if (!shouldMask) handleTextChange(e.target.value)
          }}
          className="h-full w-full min-w-0 border-0 bg-transparent text-[13px] tabular-nums outline-none"
          style={{ color: 'var(--ink-primary)' }}
          aria-invalid={Boolean(error)}
        />

        {suffix ? (
          <span
            className="ml-1.5 select-none text-[11.5px] whitespace-nowrap"
            style={{ color: 'var(--ink-muted)' }}
          >
            {suffix}
          </span>
        ) : null}

        {privacyBlur ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setFieldRevealed((v) => !v)}
            className="fv-icon-btn ml-1 !h-6 !w-6 shrink-0"
            aria-label={fieldRevealed ? t('privacy.conceal') : t('privacy.reveal')}
            title={fieldRevealed ? t('privacy.hide') : t('privacy.show')}
          >
            {fieldRevealed ? <EyeOff size={13} strokeWidth={1.75} /> : <Eye size={13} strokeWidth={1.75} />}
          </button>
        ) : null}
      </div>

      {safeError ? (
        <span className="text-[11.5px]" style={{ color: 'var(--status-danger)' }}>
          {safeError}
        </span>
      ) : null}
    </div>
  )
}
