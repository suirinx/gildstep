import { useEffect, useMemo, useState, type FormEvent } from 'react'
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

export function detectSystemValuationTimezone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (resolved && resolved.trim().length > 0) return resolved
  } catch {
    // Fallback cleanly when Intl timezone unavailable
  }
  return 'Asia/Shanghai'
}

export function loadPersistedValuationTimezone(): string {
  try {
    const saved = window.localStorage.getItem(VALUATION_TIMEZONE_STORAGE_KEY)
    if (saved && saved.trim().length > 0) return saved
  } catch {
    // Ignore storage unavailability
  }
  return detectSystemValuationTimezone()
}

export function persistValuationTimezone(tz: string): void {
  try {
    window.localStorage.setItem(VALUATION_TIMEZONE_STORAGE_KEY, tz)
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
  const colorConvention = useAppStore((s) => s.colorConvention)
  const setThemeMode = useAppStore((s) => s.setThemeMode)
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
    loadPersistedValuationTimezone()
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
              theme: selectedTheme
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
          title: isZh ? '请先输入账户名称' : 'Please enter an account name'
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
              title: isZh ? '创建账户失败' : 'Failed to create account',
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
          ? isZh
            ? '欢迎使用 星阶 · Gildstep'
            : 'Welcome to Gildstep'
          : step === 2
            ? isZh
              ? '基础偏好设置（可 1 秒跳过）'
              : 'Essential Preferences (Skip Anytime)'
            : isZh
              ? '添加你的第一项资产'
              : 'Add Your First Asset'
      }
      description={
        step === 1
          ? isZh
            ? '零示范数据、零注册墙、100% 本地离线优先的个人资产账本。'
            : 'Zero demo clutter, zero sign-up wall, 100% offline-first personal portfolio ledger.'
          : step === 2
            ? isZh
              ? '已按你的设备自动预填推荐项，后续随时可在设置页修改。'
              : 'Smart defaults are pre-filled for your device and can be changed anytime in Settings.'
            : isZh
              ? '按你的实际场景选择起点；无需先单独建户，可直接在此一步完成。'
              : 'Pick how you want to begin. Create your first account inline right here with zero extra steps.'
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
                      ? isZh
                        ? '起点'
                        : 'Start'
                      : idx === 2
                        ? isZh
                          ? '偏好'
                          : 'Preferences'
                        : isZh
                          ? '首项资产'
                          : 'First Asset'}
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
            <span>{isZh ? 'English' : 'Chinese (ZH)'}</span>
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
                  {isZh ? '新建我的账本' : 'Create My Ledger'}
                </div>
                <p className="text-[12px] leading-[1.5]" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh
                    ? '从一张干净的个人空白账本开始，无需联网、无需注册账号、无需配置 AI。'
                    : 'Start from a clean empty ledger. No account sign-up, no internet, and no AI setup required.'}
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
                  {isZh ? '打开 / 恢复已有账本' : 'Open / Restore Existing Ledger'}
                </div>
                <p className="text-[12px] leading-[1.5]" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh
                    ? '从加密 .gsbackup 备份恢复、扫码配对手机端，或连接云端/局域网账本。'
                    : 'Restore a .gsbackup archive, pair your phone via QR code, or connect a synced vault.'}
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
                  <span>{isZh ? '导入 .gsbackup' : 'Import .gsbackup'}</span>
                </button>
                <button
                  type="button"
                  data-testid="onboarding-restore-qr-btn"
                  onClick={() => handleOpenRestorePath('pairing')}
                  className="fv-btn justify-start !h-9 text-[12px]"
                >
                  <QrCode size={14} strokeWidth={1.8} />
                  <span>{isZh ? '扫码配对设备' : 'Pair Device (QR)'}</span>
                </button>
                <button
                  type="button"
                  data-testid="onboarding-restore-cloud-btn"
                  onClick={() => handleOpenRestorePath('cloud')}
                  className="fv-btn justify-start !h-9 text-[12px]"
                >
                  <Cloud size={14} strokeWidth={1.8} />
                  <span>{isZh ? '连接云端账本' : 'Connect Sync Vault'}</span>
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
              <span>
                {isZh
                  ? '本地存储承诺：全部账本默认仅保存在你的电脑本地，绝不要求云账号，冷启动零非预期联网。'
                  : 'Local-first promise: your ledger stays on your device with zero cloud sign-up and zero unsolicited startup network calls.'}
              </span>
            </div>
          </div>
        ) : null}

        {/* STEP 2: 5 Smart-Default Essentials */}
        {step === 2 ? (
          <div data-testid="onboarding-step-2" className="flex flex-col gap-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="onb-lang" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh ? '界面语言' : 'Language'}
                </label>
                <select
                  id="onb-lang"
                  value={locale}
                  onChange={(e) => void setLocale(e.target.value as 'zh-CN' | 'en')}
                  className="fv-select"
                >
                  <option value="zh-CN">{isZh ? '简体中文' : 'Simplified Chinese (zh-CN)'}</option>
                  <option value="en">English</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="onb-ccy" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh ? '本位币（统计汇总币种）' : 'Base Currency'}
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
                  {isZh ? '涨跌配色习惯' : 'Gain / Loss Color'}
                </label>
                <select
                  id="onb-color"
                  data-testid="onboarding-color-convention"
                  value={selectedColor}
                  onChange={(e) => setSelectedColor(e.target.value as ColorConvention)}
                  className="fv-select"
                >
                  <option value="cn_red_up">{isZh ? '红涨绿跌（A 股习惯）' : 'Red Up / Green Down (CN)'}</option>
                  <option value="intl_green_up">{isZh ? '绿涨红跌（国际习惯）' : 'Green Up / Red Down (Global)'}</option>
                  <option value="kr_red_blue">{isZh ? '红涨蓝跌（日韩习惯）' : 'Red Up / Blue Down (JP/KR)'}</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="onb-theme" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh ? '深浅主题' : 'Appearance Theme'}
                </label>
                <select
                  id="onb-theme"
                  data-testid="onboarding-theme"
                  value={selectedTheme}
                  onChange={(e) => setSelectedTheme(e.target.value as ThemeMode)}
                  className="fv-select"
                >
                  <option value="dark">{isZh ? '深邃炭金（K2 深色）' : 'Charcoal Champagne (Dark)'}</option>
                  <option value="light">{isZh ? '暖象牙白（浅色）' : 'Warm Ivory (Light)'}</option>
                  <option value="system">{isZh ? '跟随系统' : 'Follow System'}</option>
                </select>
              </div>

              <div className="flex flex-col gap-1 sm:col-span-2">
                <label htmlFor="onb-tz" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh ? '估值时区（按本机自动推荐）' : 'Valuation Timezone (Auto-Recommended)'}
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

            <div className="flex items-center justify-between gap-2 pt-1">
              <button type="button" onClick={() => setStep(1)} className="fv-btn">
                <ArrowLeft size={13} strokeWidth={1.85} />
                <span>{isZh ? '上一步' : 'Back'}</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="onboarding-step2-skip-btn"
                  onClick={() => void handleApplyStep2(true)}
                  className="fv-btn fv-btn-ghost"
                >
                  {isZh ? '1 秒跳过' : 'Skip (Use Defaults)'}
                </button>
                <button
                  type="button"
                  data-testid="onboarding-step2-next-btn"
                  disabled={savingPrefs}
                  onClick={() => void handleApplyStep2(false)}
                  className="fv-btn fv-btn-primary"
                >
                  <span>{isZh ? '保存并继续' : 'Continue'}</span>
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
                  labelZh: '添加当前持仓',
                  labelEn: 'Add Current Holding',
                  descZh: '直接填入现有份额与成本',
                  descEn: 'Enter existing shares & cost'
                },
                {
                  id: 'transaction' as const,
                  icon: ReceiptText,
                  labelZh: '记录一笔交易',
                  labelEn: 'Record a Trade',
                  descZh: '记录买入、卖出或转入',
                  descEn: 'Log a buy, sell, or deposit'
                },
                {
                  id: 'import' as const,
                  icon: FileSpreadsheet,
                  labelZh: '导入已有记录',
                  labelEn: 'Import CSV / Records',
                  descZh: '支持主流券商对账单',
                  descEn: 'Import broker CSV presets'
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
                      {isZh ? task.labelZh : task.labelEn}
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                      {isZh ? task.descZh : task.descEn}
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
                  <span>
                    {isZh ? '快速建立第一个账户（仅需 3 项，无需卡号）' : 'Quick First Account (3 fields, no card number)'}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="onb-acc-name" className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {isZh ? '账户名称 *' : 'Account Name *'}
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
                          : isZh
                            ? '如：华泰证券 / 招行储蓄卡'
                            : 'e.g. Main Brokerage'
                      }
                      className="fv-input"
                      required
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="onb-acc-type" className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {isZh ? '账户类型 *' : 'Account Type *'}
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
                          {tp === 'broker'
                            ? isZh
                              ? '证券账户'
                              : 'Brokerage'
                            : tp === 'bank'
                              ? isZh
                                ? '银行账户'
                                : 'Bank'
                              : tp === 'fund_platform'
                                ? isZh
                                  ? '基金平台'
                                  : 'Fund Platform'
                                : tp === 'crypto_exchange'
                                  ? isZh
                                    ? '加密交易账户'
                                    : 'Crypto Exchange'
                                  : tp === 'cash_wallet'
                                    ? isZh
                                      ? '现金钱包'
                                      : 'Cash Wallet'
                                    : tp === 'credit_card'
                                      ? isZh
                                        ? '信用卡'
                                        : 'Credit Card'
                                      : isZh
                                        ? '其他账户'
                                        : 'Other'}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="onb-acc-ccy" className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {isZh ? '默认币种 *' : 'Currency *'}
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
                <span>{isZh ? '上一步' : 'Back'}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="onboarding-skip-later-btn"
                  onClick={completeAndClose}
                  className="fv-btn fv-btn-ghost"
                >
                  {isZh ? '稍后再添加' : 'Skip for Now'}
                </button>
                <button
                  type="submit"
                  data-testid="onboarding-complete-btn"
                  disabled={savingAccount || (needsInlineAccount && !inlineAccountValid)}
                  className="fv-btn fv-btn-primary"
                >
                  <span>
                    {savingAccount
                      ? isZh
                        ? '正在保存…'
                        : 'Saving…'
                      : isZh
                        ? '开始记录'
                        : 'Get Started'}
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
