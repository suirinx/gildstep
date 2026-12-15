import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Globe, Palette, ShieldCheck, TrendingDown, TrendingUp } from 'lucide-react'
import type { AppLocale } from '@shared/i18n'
import type { ColorConvention, ProfileId } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { TrackingModeComparisonCards } from '../v195/TrackingModeComparisonCards'

export const ONBOARDING_SEEN_STORAGE_KEY = 'gildstep:onboarding-seen:v1'

export interface WelcomeOnboardingModalProps {
  /** Optional deterministic override for unit/SSR tests */
  forceOpen?: boolean
}

export function shouldShowWelcomeOnboarding(params: {
  activeProfile: ProfileId
  unlocked: boolean
  bootstrapped: boolean
  forceOpen?: boolean
}): boolean {
  if (params.forceOpen) return true
  if (!params.unlocked || !params.bootstrapped) return false
  if (params.activeProfile !== 'demo') return false
  if (typeof window === 'undefined') return false
  if (typeof navigator !== 'undefined' && navigator.webdriver) return false
  try {
    return window.localStorage.getItem(ONBOARDING_SEEN_STORAGE_KEY) !== '1'
  } catch {
    return false
  }
}

function markOnboardingSeen(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(ONBOARDING_SEEN_STORAGE_KEY, '1')
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

function OnboardingMonogram() {
  return (
    <svg
      width="42"
      height="42"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="1.25"
        y="1.25"
        width="29.5"
        height="29.5"
        rx="8"
        fill="var(--accent-soft)"
        stroke="var(--accent-border)"
        strokeWidth="1"
      />
      <g fill="var(--ink-primary)">
        <rect x="5.25" y="8.25" width="3.2" height="15.5" rx="0.6" />
        <rect x="12.75" y="8.25" width="3.2" height="15.5" rx="0.6" />
        <rect x="7.5" y="14.4" width="6.2" height="3.2" rx="0.6" />
      </g>
      <g fill="var(--accent)">
        <rect x="18.75" y="8.25" width="3.2" height="15.5" rx="0.6" />
        <rect x="20.2" y="8.25" width="7.2" height="3.2" rx="0.6" />
        <rect x="20.2" y="14.4" width="5.8" height="3.2" rx="0.6" />
      </g>
    </svg>
  )
}

export function WelcomeOnboardingModal({ forceOpen = false }: WelcomeOnboardingModalProps) {
  const { t } = useTranslation('shell')
  const titleId = useId()

  const activeProfile = useAppStore((s) => s.activeProfile)
  const bootstrapped = useAppStore((s) => s.bootstrapped)
  const security = useAppStore((s) => s.security)
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const colorConvention = useAppStore((s) => s.colorConvention)
  const setLocale = useAppStore((s) => s.setLocale)
  const setColorConvention = useAppStore((s) => s.setColorConvention)
  const switchProfile = useAppStore((s) => s.switchProfile)

  const [dismissed, setDismissed] = useState(false)
  const [switchingProfile, setSwitchingProfile] = useState(false)

  const unlocked =
    !security.isLocked && security.lockConfigState !== 'lock_config_corrupted'

  const open =
    !dismissed &&
    shouldShowWelcomeOnboarding({
      activeProfile,
      unlocked,
      bootstrapped,
      forceOpen
    })

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        markOnboardingSeen()
        setDismissed(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  if (!open) return null

  const handleSelectLocale = (nextLocale: AppLocale) => {
    if (locale === nextLocale) return
    void setLocale(nextLocale)
  }

  const handleSelectColorConvention = (target: ColorConvention) => {
    if (colorConvention === target) return
    void setColorConvention(target)
  }

  const handleStartPersonal = async () => {
    if (switchingProfile) return
    setSwitchingProfile(true)
    markOnboardingSeen()
    setDismissed(true)
    try {
      await switchProfile('real')
    } finally {
      setSwitchingProfile(false)
    }
  }

  const handleExploreDemo = () => {
    markOnboardingSeen()
    setDismissed(true)
  }

  return (
    <div
      className="fixed inset-0 z-[55] flex items-center justify-center p-4"
      style={{
        backgroundColor: 'rgba(6, 6, 8, 0.62)',
        backdropFilter: 'blur(4px)'
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="welcome-onboarding-modal"
        className="max-h-[90vh] w-full max-w-[560px] overflow-y-auto rounded-[var(--radius-lg)] border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-modal)'
        }}
      >
        <div className="flex flex-col gap-5 p-6">
          {/* Brand Monogram + Welcome Header */}
          <div className="flex flex-col items-start gap-3">
            <div className="flex w-full items-center justify-between gap-2">
              <OnboardingMonogram />
              <span
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                <ShieldCheck size={12} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                <span>
                  {t('welcomeOnboarding.badgeLocal', { defaultValue: '100% Local-First' })}
                </span>
              </span>
            </div>

            <div className="space-y-1">
              <h2
                id={titleId}
                className="m-0 text-[18px] font-semibold tracking-[-0.02em]"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('welcomeOnboarding.title', {
                  defaultValue: 'Welcome to Gildstep · Local Private Wealth Workbench'
                })}
              </h2>
              <p
                className="m-0 text-[12.5px] leading-relaxed"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('welcomeOnboarding.subtitle', {
                  defaultValue:
                    '100% local SQLite ledger with zero cloud uploads. Choose your language and gain/loss colors to start in seconds.'
                })}
              </p>
            </div>
          </div>

          {/* Quick Preferences: Language + Gain/Loss Colors */}
          <div
            className="flex flex-col gap-3.5 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            {/* Selector 1: Language */}
            <div className="flex flex-col gap-1.5">
              <div
                className="flex items-center gap-1.5 text-[11.5px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <Globe size={12.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>{t('welcomeOnboarding.languageLabel', { defaultValue: 'Language' })}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    {
                      id: 'zh-CN' as const,
                      testId: 'welcome-lang-zh',
                      label: t('welcomeOnboarding.langZh', {
                        defaultValue: 'Chinese (Simplified)'
                      })
                    },
                    {
                      id: 'en' as const,
                      testId: 'welcome-lang-en',
                      label: t('welcomeOnboarding.langEn', { defaultValue: 'English' })
                    }
                  ] as const
                ).map((item) => {
                  const active = locale === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={item.testId}
                      aria-pressed={active}
                      onClick={() => handleSelectLocale(item.id)}
                      className="flex h-9 items-center justify-center rounded-[var(--radius-sm)] border px-3 text-[12.5px] font-medium transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                        borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                        color: active ? 'var(--accent)' : 'var(--ink-primary)'
                      }}
                    >
                      {item.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Selector 2: Gain/Loss Color Convention */}
            <div className="flex flex-col gap-1.5">
              <div
                className="flex items-center gap-1.5 text-[11.5px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <Palette size={12.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span>
                  {t('welcomeOnboarding.colorLabel', { defaultValue: 'Gain / Loss Colors' })}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="welcome-color-cn"
                  aria-pressed={colorConvention === 'cn_red_up'}
                  onClick={() => handleSelectColorConvention('cn_red_up')}
                  className="flex h-9 items-center justify-center gap-2 rounded-[var(--radius-sm)] border px-2.5 text-[12px] font-medium transition-colors"
                  style={{
                    backgroundColor:
                      colorConvention === 'cn_red_up' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor:
                      colorConvention === 'cn_red_up' ? 'var(--accent)' : 'var(--border-hairline)',
                    color:
                      colorConvention === 'cn_red_up' ? 'var(--accent)' : 'var(--ink-primary)'
                  }}
                >
                  <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                    <TrendingUp size={12.5} strokeWidth={2} style={{ color: 'var(--status-danger)' }} />
                    <TrendingDown size={12.5} strokeWidth={2} style={{ color: 'var(--status-ok)' }} />
                  </span>
                  <span className="truncate">
                    {t('welcomeOnboarding.colorCn', {
                      defaultValue: 'Red Up / Green Down (CN)'
                    })}
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="welcome-color-intl"
                  aria-pressed={colorConvention === 'intl_green_up'}
                  onClick={() => handleSelectColorConvention('intl_green_up')}
                  className="flex h-9 items-center justify-center gap-2 rounded-[var(--radius-sm)] border px-2.5 text-[12px] font-medium transition-colors"
                  style={{
                    backgroundColor:
                      colorConvention === 'intl_green_up'
                        ? 'var(--accent-soft)'
                        : 'var(--bg-surface)',
                    borderColor:
                      colorConvention === 'intl_green_up'
                        ? 'var(--accent)'
                        : 'var(--border-hairline)',
                    color:
                      colorConvention === 'intl_green_up' ? 'var(--accent)' : 'var(--ink-primary)'
                  }}
                >
                  <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                    <TrendingUp size={12.5} strokeWidth={2} style={{ color: 'var(--status-ok)' }} />
                    <TrendingDown size={12.5} strokeWidth={2} style={{ color: 'var(--status-danger)' }} />
                  </span>
                  <span className="truncate">
                    {t('welcomeOnboarding.colorIntl', {
                      defaultValue: 'Green Up / Red Down (US/Intl)'
                    })}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Dual Tracking Mode Comparison Cards (Simple Holdings Snapshot vs Full Transactions) */}
          <TrackingModeComparisonCards compact />

          {/* Primary + Secondary Action Buttons */}
          <div className="flex flex-col gap-2 pt-0.5">
            <button
              type="button"
              data-testid="welcome-start-personal-btn"
              disabled={switchingProfile}
              onClick={() => void handleStartPersonal()}
              className="fv-btn fv-btn-primary !h-10 w-full !text-[13px] font-semibold"
            >
              <span>
                {t('welcomeOnboarding.startPersonal', {
                  defaultValue: 'Start My Personal Ledger'
                })}
              </span>
              <ArrowRight size={14} strokeWidth={2.1} />
            </button>

            <button
              type="button"
              data-testid="welcome-explore-demo-btn"
              onClick={handleExploreDemo}
              className="fv-btn fv-btn-ghost !h-8 w-full !text-[12px]"
            >
              {t('welcomeOnboarding.exploreDemo', {
                defaultValue: 'Explore Demo Ledger First'
              })}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
