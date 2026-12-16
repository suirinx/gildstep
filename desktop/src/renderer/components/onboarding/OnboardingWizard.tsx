import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Cloud,
  FileSpreadsheet,
  FolderInput,
  Globe,
  Layers,
  QrCode,
  ReceiptText,
  ShieldCheck,
  Sparkles,
  Wallet
} from 'lucide-react'
import {
  ACCOUNT_TYPES,
  CURRENCIES,
  type AccountTrackingMode,
  type AccountType,
  type ColorConvention,
  type CurrencyCode,
  type ThemeMode
} from '@shared/types/domain'
import {
  THEME_PALETTE_DEFINITIONS,
  type ThemePaletteId
} from '../../stores/slices/sharedTypes'
import { useAppStore } from '../../stores/useAppStore'
import { Dialog } from '../common/Dialog'
import {
  TrackingModeCards,
  recommendTrackingModeForAccountType
} from './TrackingModeCards'

export const ONBOARDING_COMPLETED_STORAGE_KEY = 'gildstep_onboarding_completed_v1' as const
export const VALUATION_TIMEZONE_STORAGE_KEY = 'gildstep_valuation_timezone_v1' as const

export const COMMON_VALUATION_TIMEZONES: readonly string[] = [
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Asia/Singapore',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'UTC'
] as const

export function detectSystemValuationTimezone(locale?: string): string {
  // For zh-CN users, default consistently to Asia/Shanghai unless explicitly customized
  if (locale === 'zh-CN') return 'Asia/Shanghai'
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (resolved && resolved.trim().length > 0) return resolved
  } catch {
    // Fallback cleanly when Intl timezone unavailable
  }
  return 'Asia/Shanghai'
}

export function loadPersistedValuationTimezone(locale?: string): string {
  try {
    const saved =
      window.localStorage.getItem(VALUATION_TIMEZONE_STORAGE_KEY) ||
      window.localStorage.getItem('gildstep.valuationTimezone')
    if (saved && saved.trim().length > 0) return saved
  } catch {
    // Ignore storage unavailability
  }
  return detectSystemValuationTimezone(locale)
}

export function persistValuationTimezone(tz: string): void {
  try {
    window.localStorage.setItem(VALUATION_TIMEZONE_STORAGE_KEY, tz)
    window.localStorage.setItem('gildstep.valuationTimezone', tz)
  } catch {
    // Ignore storage unavailability
  }
}

export function isOnboardingCompleted(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_COMPLETED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function markOnboardingCompleted(): void {
  try {
    window.localStorage.setItem(ONBOARDING_COMPLETED_STORAGE_KEY, '1')
  } catch {
    // Ignore storage unavailability
  }
}

export function shouldShowOnboardingWizard(params: {
  bootstrapped: boolean
  dbHealthy: boolean
  isLocked: boolean
  accountCount: number
  assetCount: number
  dismissed: boolean
  forceOpen?: boolean
}): boolean {
  if (params.forceOpen) return true
  if (!params.bootstrapped || !params.dbHealthy || params.isLocked) return false
  if (params.dismissed) return false
  return params.accountCount === 0 && params.assetCount === 0
}

export interface OnboardingWizardProps {
  forceOpen?: boolean
  initialStep?: 1 | 2 | 3
  onFinished?: () => void
}

type FirstAssetTaskId = 'holding' | 'transaction' | 'import'

export function OnboardingWizard({
  forceOpen = false,
  initialStep = 1,
  onFinished
}: OnboardingWizardProps) {
  const { t } = useTranslation('v1')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const setLocale = useAppStore((s) => s.setLocale)
  const bootstrapped = useAppStore((s) => s.bootstrapped)
  const dbHealth = useAppStore((s) => s.dbHealth)
  const security = useAppStore((s) => s.security)
  const settings = useAppStore((s) => s.settings)
  const accounts = useAppStore((s) => s.accounts)
  const assets = useAppStore((s) => s.assets)
  const groups = useAppStore((s) => s.groups)
  const themeMode = useAppStore((s) => s.themeMode)
  const themePalette = useAppStore((s) => s.themePalette)
  const colorConvention = useAppStore((s) => s.colorConvention)
  const setThemeMode = useAppStore((s) => s.setThemeMode)
  const setThemePalette = useAppStore((s) => s.setThemePalette)
  const setColorConvention = useAppStore((s) => s.setColorConvention)
  const openModal = useAppStore((s) => s.openModal)
  const openSettingsSection = useAppStore((s) => s.openSettingsSection)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const pushToast = useAppStore((s) => s.pushToast)

  const isZh = locale === 'zh-CN'
  const [dismissed, setDismissed] = useState<boolean>(() => isOnboardingCompleted())
  const [step, setStep] = useState<1 | 2 | 3>(initialStep)
  const [showRestoreChoices, setShowRestoreChoices] = useState(false)

  // Step 2: 5 smart-default essentials (Language, Base Currency, Price Colors, Theme, Valuation Timezone)
  const [baseCurrency, setBaseCurrency] = useState<CurrencyCode>(settings?.baseCurrency ?? 'CNY')
  const [selectedColor, setSelectedColor] = useState<ColorConvention>(colorConvention)
  const [selectedTheme, setSelectedTheme] = useState<ThemeMode>(themeMode)
  const [valuationTimezone, setValuationTimezone] = useState<string>(() =>
    loadPersistedValuationTimezone(locale)
  )
  const [savingPrefs, setSavingPrefs] = useState(false)

  // Step 3: Task-oriented first asset + inline minimal 3-field account form (zero blocking wall!)
  const [selectedTask, setSelectedTask] = useState<FirstAssetTaskId>('holding')
  const [inlineAccName, setInlineAccName] = useState('')
  const [inlineAccType, setInlineAccType] = useState<AccountType>('broker')
  const [inlineAccCurrency, setInlineAccCurrency] = useState<CurrencyCode>(baseCurrency)
  const [inlineTrackingMode, setInlineTrackingMode] = useState<AccountTrackingMode>('transactions_full')
  const [savingAccount, setSavingAccount] = useState(false)

  useEffect(() => {
    setInlineAccCurrency(baseCurrency)
  }, [baseCurrency])

  const timezoneOptions = useMemo(() => {
    const list = new Set<string>(COMMON_VALUATION_TIMEZONES)
    if (valuationTimezone) list.add(valuationTimezone)
    return Array.from(list)
  }, [valuationTimezone])

  const dbHealthy = !dbHealth || dbHealth.state === 'healthy'
  const isOpen = shouldShowOnboardingWizard({
    bootstrapped,
    dbHealthy,
    isLocked: security.isLocked,
    accountCount: accounts.length,
    assetCount: assets.length,
    dismissed,
    forceOpen
  })

  if (!isOpen) return null

  const completeAndClose = () => {
    markOnboardingCompleted()
    setDismissed(true)
    onFinished?.()
  }

  const handleApplyStep2 = async (skipToStep3: boolean) => {
    if (savingPrefs) return
    setSavingPrefs(true)
    try {
      persistValuationTimezone(valuationTimezone)
      if (!skipToStep3) {
        await setThemeMode(selectedTheme)
        await setColorConvention(selectedColor)
        const mappedDisplayCurrency: 'CNY' | 'USD' | 'HKD' =
          baseCurrency === 'USD' || baseCurrency === 'HKD' ? baseCurrency : 'CNY'
        await runEpochGuarded(
          (api) =>
            api.updateSettings({
              displayCurrency: mappedDisplayCurrency,
              colorConvention: selectedColor,
              theme: selectedTheme,
              valuationTimezone
            }),
          () => {}
        )
      }
      setStep(3)
    } finally {
      setSavingPrefs(false)
    }
  }

  const handleOpenRestorePath = (target: 'backup' | 'pairing' | 'cloud') => {
    completeAndClose()
    if (target === 'backup') {
      openModal('backup')
      return
    }
    openSettingsSection('sync')
  }

  const inlineAccountValid = inlineAccName.trim().length > 0
  const needsInlineAccount = accounts.length === 0

  const handleProceedStep3 = async (e: FormEvent) => {
    e.preventDefault()
    if (savingAccount) return

    if (needsInlineAccount) {
      if (!inlineAccountValid) {
        pushToast({
          tone: 'warn',
          title: t('onboarding.needAccountName')
        })
        return
      }
      const targetGroupId = groups[0]?.id ?? ''
      if (targetGroupId) {
        setSavingAccount(true)
        try {
          const res = await runEpochGuarded(
            (api) =>
              api.upsertAccount({
                name: inlineAccName.trim(),
                institution: inlineAccName.trim(),
                accountType: inlineAccType,
                defaultCurrency: inlineAccCurrency,
                defaultTrackingMode: inlineTrackingMode,
                isLiquidCash: inlineAccType === 'bank' || inlineAccType === 'cash_wallet',
                includeInInvestment:
                  inlineAccType !== 'credit_card' && inlineAccType !== 'cash_wallet',
                groupId: targetGroupId
              }),
            () => {}
          )
          if (res && !res.ok && res.error !== 'LOCKED') {
            pushToast({
              tone: 'danger',
              title: t('onboarding.createAccountFailed'),
              description: res.message
            })
            return
          }
          await loadWorkbenchData()
        } finally {
          setSavingAccount(false)
        }
      }
    }

    completeAndClose()
    if (selectedTask === 'import') {
      openModal('csv_import')
    } else if (selectedTask === 'holding') {
      openModal('quick_transaction', { eventType: 'OPENING_POSITION' })
    } else {
      openModal('quick_transaction', { eventType: 'BUY' })
    }
  }

  return (
    <Dialog
      open={isOpen}
      onClose={completeAndClose}
      title={
        step === 1
          ? t('onboarding.step1Title')
          : step === 2
            ? t('onboarding.step2Title')
            : t('onboarding.step3Title')
      }
      description={
        step === 1
          ? t('onboarding.step1Desc')
          : step === 2
            ? t('onboarding.step2Desc')
            : t('onboarding.step3Desc')
      }
      widthClass="max-w-[640px]"
    >
      <div data-testid="onboarding-wizard" data-step={step} className="flex flex-col gap-4">
        {/* Step Progress Indicator */}
        <div className="flex items-center justify-between gap-2 text-[11.5px]">
          <div className="flex items-center gap-2">
            {([1, 2, 3] as const).map((idx) => {
              const active = step === idx
              const done = step > idx
              return (
                <span
                  key={idx}
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium"
                  style={{
                    backgroundColor: active
                      ? 'var(--accent-soft)'
                      : done
                        ? 'var(--status-ok-soft)'
                        : 'var(--bg-subtle)',
                    borderColor: active
                      ? 'var(--accent-border)'
                      : done
                        ? 'var(--status-ok-border)'
                        : 'var(--border-hairline)',
                    color: active
                      ? 'var(--accent)'
                      : done
                        ? 'var(--status-ok)'
                        : 'var(--ink-muted)'
                  }}
                >
                  {done ? <Check size={11} strokeWidth={2.2} /> : null}
                  <span>
                    {idx === 1
                      ? t('onboarding.pill1')
                      : idx === 2
                        ? t('onboarding.pill2')
                        : t('onboarding.pill3')}
                  </span>
                </span>
              )
            })}
          </div>

          <button
            type="button"
            data-testid="onboarding-locale-toggle"
            onClick={() => void setLocale(isZh ? 'en' : 'zh-CN')}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            <Globe size={12} strokeWidth={1.8} />
            <span>{t('onboarding.toggleLocale')}</span>
          </button>
        </div>

        {/* STEP 1: Create or Open/Restore Ledger */}
        {step === 1 ? (
          <div data-testid="onboarding-step-1" className="flex flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                data-testid="onboarding-create-ledger-btn"
                onClick={() => setStep(2)}
                className="flex flex-col items-start gap-2 rounded-[var(--radius-md)] border p-4 text-left transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <Sparkles size={18} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <div className="text-[14px] font-semibold">
                  {t('onboarding.createLedgerTitle')}
                </div>
                <p className="text-[12px] leading-[1.5]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('onboarding.createLedgerDesc')}
                </p>
              </button>

              <button
                type="button"
                data-testid="onboarding-restore-ledger-btn"
                onClick={() => setShowRestoreChoices((v) => !v)}
                className="flex flex-col items-start gap-2 rounded-[var(--radius-md)] border p-4 text-left transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)'
                }}
              >
                <FolderInput size={18} strokeWidth={1.85} style={{ color: 'var(--ink-secondary)' }} />
                <div className="text-[14px] font-semibold">
                  {t('onboarding.restoreLedgerTitle')}
                </div>
                <p className="text-[12px] leading-[1.5]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('onboarding.restoreLedgerDesc')}
                </p>
              </button>
            </div>

            {showRestoreChoices ? (
              <div
                data-testid="onboarding-restore-options"
                className="grid grid-cols-1 gap-2 rounded-[var(--radius-md)] border p-3 sm:grid-cols-3"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <button
                  type="button"
                  data-testid="onboarding-restore-gsbackup-btn"
                  onClick={() => handleOpenRestorePath('backup')}
                  className="fv-btn justify-start !h-9 text-[12px]"
                >
                  <FolderInput size={14} strokeWidth={1.8} />
                  <span>{t('onboarding.restoreGsbackup')}</span>
                </button>
                <button
                  type="button"
                  data-testid="onboarding-restore-qr-btn"
                  onClick={() => handleOpenRestorePath('pairing')}
                  className="fv-btn justify-start !h-9 text-[12px]"
                >
                  <QrCode size={14} strokeWidth={1.8} />
                  <span>{t('onboarding.restoreQr')}</span>
                </button>
                <button
                  type="button"
                  data-testid="onboarding-restore-cloud-btn"
                  onClick={() => handleOpenRestorePath('cloud')}
                  className="fv-btn justify-start !h-9 text-[12px]"
                >
                  <Cloud size={14} strokeWidth={1.8} />
                  <span>{t('onboarding.restoreCloud')}</span>
                </button>
              </div>
            ) : null}

            <div
              className="flex items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[11.5px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-secondary)'
              }}
            >
              <ShieldCheck size={14} strokeWidth={1.85} style={{ color: 'var(--status-ok)' }} />
              <span>{t('onboarding.localPromise')}</span>
            </div>
          </div>
        ) : null}

        {/* STEP 2: 5 Smart-Default Essentials */}
        {step === 2 ? (
          <div data-testid="onboarding-step-2" className="flex flex-col gap-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="onb-lang" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('onboarding.labelLang')}
                </label>
                <select
                  id="onb-lang"
                  value={locale}
                  onChange={(e) => void setLocale(e.target.value as 'zh-CN' | 'en')}
                  className="fv-select"
                >
                  <option value="zh-CN">{t('onboarding.langZh')}</option>
                  <option value="en">English</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="onb-ccy" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('onboarding.labelBaseCurrency')}
                </label>
                <select
                  id="onb-ccy"
                  data-testid="onboarding-base-currency"
                  value={baseCurrency}
                  onChange={(e) => setBaseCurrency(e.target.value as CurrencyCode)}
                  className="fv-select"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="onb-color" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('onboarding.labelColor')}
                </label>
                <select
                  id="onb-color"
                  data-testid="onboarding-color-convention"
                  value={selectedColor}
                  onChange={(e) => setSelectedColor(e.target.value as ColorConvention)}
                  className="fv-select"
                >
                  <option value="cn_red_up">{t('onboarding.colorCnRedUp')}</option>
                  <option value="intl_green_up">{t('onboarding.colorIntlGreenUp')}</option>
                  <option value="kr_red_blue">{t('onboarding.colorKrRedBlue')}</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="onb-theme" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('onboarding.labelTheme')}
                </label>
                <select
                  id="onb-theme"
                  data-testid="onboarding-theme"
                  value={selectedTheme}
                  onChange={(e) => setSelectedTheme(e.target.value as ThemeMode)}
                  className="fv-select"
                >
                  <option value="dark">{t('onboarding.themeDark')}</option>
                  <option value="light">{t('onboarding.themeLight')}</option>
                  <option value="system">{t('onboarding.themeSystem')}</option>
                </select>
              </div>

              <div className="flex flex-col gap-1 sm:col-span-2">
                <label htmlFor="onb-tz" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('onboarding.labelTimezone')}
                </label>
                <select
                  id="onb-tz"
                  data-testid="onboarding-valuation-timezone"
                  value={valuationTimezone}
                  onChange={(e) => setValuationTimezone(e.target.value)}
                  className="fv-select"
                >
                  {timezoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Live Visual Theme & Gain/Loss Preview Cards (strictly zero-demo, pure UI preview) */}
            <div
              data-testid="onboarding-live-theme-preview"
              data-color-convention={selectedColor}
              className="flex flex-col gap-2 rounded-[var(--radius-md)] border p-3"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div>
                <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('r5b23.onboardingR5.livePreviewHeading')}
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('r5b23.onboardingR5.livePreviewHint')}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {THEME_PALETTE_DEFINITIONS.map((pal) => {
                  const active = themePalette === pal.id
                  const gainHex =
                    selectedColor === 'intl_green_up' ? '#259D6E' : '#D94B4B'
                  const lossHex =
                    selectedColor === 'intl_green_up'
                      ? '#D94B4B'
                      : selectedColor === 'kr_red_blue'
                        ? '#2D73D2'
                        : '#259D6E'
                  const cardInk = pal.baseTheme === 'light' ? '#1E2427' : '#F2EFE8'
                  return (
                    <button
                      key={pal.id}
                      type="button"
                      data-testid={`onboarding-theme-preview-card-${pal.id}`}
                      data-active={active ? 'true' : 'false'}
                      data-gain-color={gainHex}
                      data-loss-color={lossHex}
                      onClick={() => {
                        setSelectedTheme(pal.baseTheme)
                        void setThemePalette(pal.id as ThemePaletteId)
                      }}
                      className="flex flex-col gap-1.5 rounded-[8px] border p-2 text-left transition-all"
                      style={{
                        backgroundColor: pal.swatches[0],
                        borderColor: active ? pal.swatches[1] : 'var(--border-hairline)',
                        boxShadow: active ? `0 0 0 1px ${pal.swatches[1]}` : undefined,
                        color: cardInk
                      }}
                    >
                      <div className="flex items-center gap-1">
                        {pal.swatches.map((hex, i) => (
                          <span
                            key={i}
                            className="h-2.5 w-2.5 rounded-full border"
                            style={{
                              backgroundColor: hex,
                              borderColor: 'rgba(128,128,128,0.35)'
                            }}
                          />
                        ))}
                      </div>
                      <div className="truncate text-[11px] font-semibold">
                        {t(`appearance.palettes.${pal.id}.name`)}
                      </div>
                      <div className="flex items-center justify-between gap-1 font-mono text-[10px] font-semibold tabular-nums">
                        <span style={{ color: gainHex }} title={t('r5b23.onboardingR5.sampleGainLabel')}>
                          +1.84%
                        </span>
                        <span style={{ color: lossHex }} title={t('r5b23.onboardingR5.sampleLossLabel')}>
                          -0.62%
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
              <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r5b23.onboardingR5.zeroDemoNote')}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button type="button" onClick={() => setStep(1)} className="fv-btn">
                <ArrowLeft size={13} strokeWidth={1.85} />
                <span>{t('onboarding.back')}</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="onboarding-step2-skip-btn"
                  onClick={() => void handleApplyStep2(true)}
                  className="fv-btn fv-btn-ghost"
                >
                  {t('onboarding.step2Skip')}
                </button>
                <button
                  type="button"
                  data-testid="onboarding-step2-next-btn"
                  disabled={savingPrefs}
                  onClick={() => void handleApplyStep2(false)}
                  className="fv-btn fv-btn-primary"
                >
                  <span>{t('onboarding.step2Next')}</span>
                  <ArrowRight size={13} strokeWidth={1.85} />
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {/* STEP 3: Task-Oriented First Asset + Inline Minimal Account Form */}
        {step === 3 ? (
          <form
            data-testid="onboarding-step-3"
            onSubmit={handleProceedStep3}
            className="flex flex-col gap-3.5"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {[
                {
                  id: 'holding' as const,
                  icon: Layers,
                  labelKey: 'onboarding.taskHoldingTitle',
                  descKey: 'onboarding.taskHoldingDesc'
                },
                {
                  id: 'transaction' as const,
                  icon: ReceiptText,
                  labelKey: 'onboarding.taskTradeTitle',
                  descKey: 'onboarding.taskTradeDesc'
                },
                {
                  id: 'import' as const,
                  icon: FileSpreadsheet,
                  labelKey: 'onboarding.taskImportTitle',
                  descKey: 'onboarding.taskImportDesc'
                }
              ].map((task) => {
                const Icon = task.icon
                const active = selectedTask === task.id
                return (
                  <button
                    key={task.id}
                    type="button"
                    data-testid={`onboarding-task-${task.id}`}
                    onClick={() => setSelectedTask(task.id)}
                    className="flex flex-col items-start gap-1 rounded-[var(--radius-md)] border p-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)',
                      color: 'var(--ink-primary)'
                    }}
                  >
                    <Icon
                      size={15}
                      strokeWidth={1.85}
                      style={{ color: active ? 'var(--accent)' : 'var(--ink-muted)' }}
                    />
                    <span className="text-[12.5px] font-semibold">
                      {t(task.labelKey)}
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                      {t(task.descKey)}
                    </span>
                  </button>
                )
              })}
            </div>

            {needsInlineAccount ? (
              <div
                data-testid="onboarding-inline-account-form"
                className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-3.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                  <Wallet size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <span>{t('onboarding.inlineAccHeading')}</span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="onb-acc-name" className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {t('onboarding.inlineAccName')}
                    </label>
                    <input
                      id="onb-acc-name"
                      data-testid="onboarding-inline-account-name"
                      type={security.privacyBlur ? 'password' : 'text'}
                      value={inlineAccName}
                      onChange={(e) => setInlineAccName(e.target.value)}
                      placeholder={
                        security.privacyBlur
                          ? '••••••'
                          : t('onboarding.inlineAccPlaceholder')
                      }
                      className="fv-input"
                      required
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="onb-acc-type" className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {t('onboarding.inlineAccType')}
                    </label>
                    <select
                      id="onb-acc-type"
                      data-testid="onboarding-inline-account-type"
                      value={inlineAccType}
                      onChange={(e) => {
                        const next = e.target.value as AccountType
                        setInlineAccType(next)
                        setInlineTrackingMode(recommendTrackingModeForAccountType(next))
                      }}
                      className="fv-select"
                    >
                      {ACCOUNT_TYPES.map((tp) => (
                        <option key={tp} value={tp}>
                          {t(`onboarding.accType.${tp}`)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="onb-acc-ccy" className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {t('onboarding.inlineAccCurrency')}
                    </label>
                    <select
                      id="onb-acc-ccy"
                      data-testid="onboarding-inline-account-currency"
                      value={inlineAccCurrency}
                      onChange={(e) => setInlineAccCurrency(e.target.value as CurrencyCode)}
                      className="fv-select"
                    >
                      {CURRENCIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <TrackingModeCards
                  compact
                  selectedMode={inlineTrackingMode}
                  onSelectMode={setInlineTrackingMode}
                />
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2 pt-1">
              <button type="button" onClick={() => setStep(2)} className="fv-btn">
                <ArrowLeft size={13} strokeWidth={1.85} />
                <span>{t('onboarding.back')}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="onboarding-skip-later-btn"
                  onClick={completeAndClose}
                  className="fv-btn fv-btn-ghost"
                >
                  {t('onboarding.skipForNow')}
                </button>
                <button
                  type="submit"
                  data-testid="onboarding-complete-btn"
                  disabled={savingAccount || (needsInlineAccount && !inlineAccountValid)}
                  className="fv-btn fv-btn-primary"
                >
                  <span>
                    {savingAccount
                      ? t('onboarding.saving')
                      : t('onboarding.getStarted')}
                  </span>
                  <ArrowRight size={13} strokeWidth={1.85} />
                </button>
              </div>
            </div>
          </form>
        ) : null}
      </div>
    </Dialog>
  )
}
