import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ChevronDown,
  ChevronUp,
  Edit3,
  ExternalLink,
  Landmark,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Target,
  Trash2,
  TrendingUp
} from 'lucide-react'
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import {
  CONTRIBUTION_LIMIT_CATEGORIES,
  CURRENCIES,
  SIP_FREQUENCIES,
  WEALTH_GOAL_CATEGORIES,
  type ContributionLimitCategory,
  type ContributionLimitRecord,
  type CurrencyCode,
  type SipFrequency,
  type SipPlanRecord,
  type WealthGoalCategory,
  type WealthGoalProgress,
  type WealthGoalStatus
} from '@shared/types/domain'
import {
  currencyMinorFactor,
  MoneyMathError,
  formatMoneyErrorLocalized,
  toMinorUnits
} from '@shared/engine/money'
import { computeNextSipDate } from '@shared/engine/wealthPlanner'
import { formatDate, formatMoney, type AppLocale } from '@shared/i18n/runtime'
import { useLedgerText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { EmptyState } from '../common/EmptyState'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue, maskAmountText } from '../common/MaskedValue'

const GOAL_STATUS_TONE: Record<WealthGoalStatus, BadgeTone> = {
  on_track: 'ok',
  at_risk: 'warn',
  off_track: 'danger'
}

function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function defaultFutureTargetDate(yearsAhead = 5): string {
  const now = new Date()
  return `${now.getFullYear() + yearsAhead}-12-31`
}

function minorToInputString(minor: number, currency: CurrencyCode): string {
  const factor = currencyMinorFactor(currency)
  const major = minor / factor
  return Number.isInteger(major) ? String(major) : major.toFixed(2)
}

interface GoalChartDatum {
  date: string
  yearLabel: string
  conservative: number
  base: number
  optimistic: number
  conservativeMinor: number
  baseMinor: number
  optimisticMinor: number
}

interface GoalProjectionTooltipProps {
  active?: boolean
  payload?: Array<{ payload: GoalChartDatum }>
  currency: CurrencyCode
  locale: AppLocale
  privacyBlur: boolean
  labels: {
    conservative: string
    base: string
    optimistic: string
  }
}

function GoalProjectionTooltip({
  active,
  payload,
  currency,
  locale,
  privacyBlur,
  labels
}: GoalProjectionTooltipProps) {
  if (!active || !payload || payload.length === 0) return null
  const row = payload[0].payload
  return (
    <div
      className="rounded-[6px] border px-3 py-2 text-[11.5px]"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-strong)',
        boxShadow: 'var(--shadow-popover)',
        color: 'var(--ink-primary)'
      }}
    >
      <div className="mb-1 font-mono-num font-semibold">{formatDate(locale, row.date)}</div>
      <div className="flex flex-col gap-1 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--status-ok)' }}
            />
            {labels.optimistic}
          </span>
          <span className="font-mono-num font-medium">
            {maskAmountText(formatMoney(locale, row.optimisticMinor, currency), privacyBlur)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--chart-primary)' }}
            />
            {labels.base}
          </span>
          <span className="font-mono-num font-semibold">
            {maskAmountText(formatMoney(locale, row.baseMinor, currency), privacyBlur)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--ink-muted)' }}
            />
            {labels.conservative}
          </span>
          <span className="font-mono-num font-medium">
            {maskAmountText(formatMoney(locale, row.conservativeMinor, currency), privacyBlur)}
          </span>
        </div>
      </div>
    </div>
  )
}

export function GoalsAndLimitsPanel() {
  const { t } = useTranslation('obligations')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const accounts = useAppStore((s) => s.accounts)
  const assets = useAppStore((s) => s.assets)
  const groups = useAppStore((s) => s.groups)
  const settings = useAppStore((s) => s.settings)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)

  const wealthGoals = useAppStore((s) => s.wealthGoals)
  const contributionLimits = useAppStore((s) => s.contributionLimits)
  const sipPlans = useAppStore((s) => s.sipPlans)
  const loadingWealthPlanner = useAppStore((s) => s.loadingWealthPlanner)

  const loadWealthGoals = useAppStore((s) => s.loadWealthGoals)
  const upsertWealthGoal = useAppStore((s) => s.upsertWealthGoal)
  const deleteWealthGoal = useAppStore((s) => s.deleteWealthGoal)
  const loadContributionLimits = useAppStore((s) => s.loadContributionLimits)
  const upsertContributionLimit = useAppStore((s) => s.upsertContributionLimit)
  const deleteContributionLimit = useAppStore((s) => s.deleteContributionLimit)
  const loadSipPlans = useAppStore((s) => s.loadSipPlans)
  const upsertSipPlan = useAppStore((s) => s.upsertSipPlan)
  const deleteSipPlan = useAppStore((s) => s.deleteSipPlan)
  const executeSipPlanNow = useAppStore((s) => s.executeSipPlanNow)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const openAssetReviewDrawer = useAppStore((s) => s.openAssetReviewDrawer)
  const pushToast = useAppStore((s) => s.pushToast)

  const baseCurrency = settings?.baseCurrency ?? 'CNY'
  const currentYear = new Date().getFullYear()

  // Expanded goal trajectory cards
  const [expandedGoalIds, setExpandedGoalIds] = useState<Set<string>>(() => new Set())
  const [executingSipId, setExecutingSipId] = useState<string | null>(null)
  const [togglingSipId, setTogglingSipId] = useState<string | null>(null)

  // Goal Dialog state
  const [showGoalDialog, setShowGoalDialog] = useState(false)
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null)
  const [goalName, setGoalName] = useState('')
  const [goalCategory, setGoalCategory] = useState<WealthGoalCategory>('fire')
  const [goalCurrency, setGoalCurrency] = useState<CurrencyCode>(baseCurrency)
  const [goalTargetStr, setGoalTargetStr] = useState('')
  const [goalTargetDate, setGoalTargetDate] = useState(defaultFutureTargetDate(5))
  const [goalMonthlyStr, setGoalMonthlyStr] = useState('')
  const [goalReturnPctStr, setGoalReturnPctStr] = useState('6.0')
  const [goalScopeMode, setGoalScopeMode] = useState<'all' | 'group' | 'accounts'>('all')
  const [goalGroupId, setGoalGroupId] = useState('')
  const [goalAccountIds, setGoalAccountIds] = useState<string[]>([])
  const [goalNotes, setGoalNotes] = useState('')
  const [savingGoal, setSavingGoal] = useState(false)

  // Limit Dialog state
  const [showLimitDialog, setShowLimitDialog] = useState(false)
  const [editingLimitId, setEditingLimitId] = useState<string | null>(null)
  const [limitName, setLimitName] = useState('')
  const [limitYear, setLimitYear] = useState(String(currentYear))
  const [limitCategory, setLimitCategory] = useState<ContributionLimitCategory>('cn_pension')
  const [limitCurrency, setLimitCurrency] = useState<CurrencyCode>('CNY')
  const [limitAnnualStr, setLimitAnnualStr] = useState('12000')
  const [limitContributedStr, setLimitContributedStr] = useState('0')
  const [limitAccountId, setLimitAccountId] = useState('')
  const [limitNotes, setLimitNotes] = useState('')
  const [savingLimit, setSavingLimit] = useState(false)

  // SIP Dialog state
  const [showSipDialog, setShowSipDialog] = useState(false)
  const [editingSipId, setEditingSipId] = useState<string | null>(null)
  const [sipAssetId, setSipAssetId] = useState('')
  const [sipAccountId, setSipAccountId] = useState('')
  const [sipAmountStr, setSipAmountStr] = useState('')
  const [sipCurrency, setSipCurrency] = useState<CurrencyCode>(baseCurrency)
  const [sipFrequency, setSipFrequency] = useState<SipFrequency>('monthly')
  const [sipDayOfPeriod, setSipDayOfPeriod] = useState('10')
  const [sipNextRunDate, setSipNextRunDate] = useState(() =>
    computeNextSipDate('monthly', 10, todayIso())
  )
  const [sipActive, setSipActive] = useState(true)
  const [sipNote, setSipNote] = useState('')
  const [savingSip, setSavingSip] = useState(false)

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: 'goal' | 'limit' | 'sip'
    id: string
    label: string
  } | null>(null)
  const [deleting, setDeleting] = useState(false)

  const refreshAll = useCallback(async () => {
    await Promise.all([loadWealthGoals(), loadContributionLimits(), loadSipPlans()])
  }, [loadContributionLimits, loadSipPlans, loadWealthGoals])

  useEffect(() => {
    void refreshAll()
  }, [ledgerGeneration, refreshAll, snapshotRevision])

  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups])

  const goalCategoryLabel = (cat: WealthGoalCategory): string => {
    switch (cat) {
      case 'emergency':
        return t('wealthGoals.cat.emergency', { defaultValue: 'Emergency Fund' })
      case 'home':
        return t('wealthGoals.cat.home', { defaultValue: 'Home & Property' })
      case 'education':
        return t('wealthGoals.cat.education', { defaultValue: 'Education' })
      case 'fire':
        return t('wealthGoals.cat.fire', { defaultValue: 'FIRE / Retirement' })
      case 'custom':
        return t('wealthGoals.cat.custom', { defaultValue: 'Custom Goal' })
    }
  }

  const goalStatusLabel = (status: WealthGoalStatus): string => {
    switch (status) {
      case 'on_track':
        return t('wealthGoals.status.on_track', { defaultValue: 'On Track' })
      case 'at_risk':
        return t('wealthGoals.status.at_risk', { defaultValue: 'At Risk' })
      case 'off_track':
        return t('wealthGoals.status.off_track', { defaultValue: 'Off Track' })
    }
  }

  const limitCategoryLabel = (cat: ContributionLimitCategory): string => {
    switch (cat) {
      case 'cn_pension':
        return t('contributionLimits.cat.cn_pension', { defaultValue: 'CN Personal Pension' })
      case 'us_ira':
        return t('contributionLimits.cat.us_ira', { defaultValue: 'US IRA' })
      case 'us_401k':
        return t('contributionLimits.cat.us_401k', { defaultValue: 'US 401(k)' })
      case 'hk_mpf':
        return t('contributionLimits.cat.hk_mpf', { defaultValue: 'HK MPF' })
      case 'custom':
        return t('contributionLimits.cat.custom', { defaultValue: 'Custom Limit' })
    }
  }

  const sipFrequencyLabel = (freq: SipFrequency): string => {
    switch (freq) {
      case 'weekly':
        return t('sipPlans.freq.weekly', { defaultValue: 'Weekly' })
      case 'biweekly':
        return t('sipPlans.freq.biweekly', { defaultValue: 'Biweekly' })
      case 'monthly':
        return t('sipPlans.freq.monthly', { defaultValue: 'Monthly' })
    }
  }

  const weekdayLabel = (day: number): string => {
    const labels = [
      t('sipPlans.weekday.1', { defaultValue: 'Mon' }),
      t('sipPlans.weekday.2', { defaultValue: 'Tue' }),
      t('sipPlans.weekday.3', { defaultValue: 'Wed' }),
      t('sipPlans.weekday.4', { defaultValue: 'Thu' }),
      t('sipPlans.weekday.5', { defaultValue: 'Fri' }),
      t('sipPlans.weekday.6', { defaultValue: 'Sat' }),
      t('sipPlans.weekday.7', { defaultValue: 'Sun' })
    ]
    return labels[Math.max(0, Math.min(6, day - 1))]
  }

  // Goal handlers
  const openAddGoalDialog = () => {
    setEditingGoalId(null)
    setGoalName('')
    setGoalCategory('fire')
    setGoalCurrency(baseCurrency)
    setGoalTargetStr('')
    setGoalTargetDate(defaultFutureTargetDate(5))
    setGoalMonthlyStr('')
    setGoalReturnPctStr('6.0')
    setGoalScopeMode('all')
    setGoalGroupId(groups[0]?.id ?? '')
    setGoalAccountIds([])
    setGoalNotes('')
    setShowGoalDialog(true)
  }

  const openEditGoalDialog = (item: WealthGoalProgress) => {
    const g = item.goal
    setEditingGoalId(g.id)
    setGoalName(g.name)
    setGoalCategory(g.category)
    setGoalCurrency(g.currency)
    setGoalTargetStr(minorToInputString(g.targetAmountMinor, g.currency))
    setGoalTargetDate(g.targetDate)
    setGoalMonthlyStr(
      g.monthlyContributionMinor > 0
        ? minorToInputString(g.monthlyContributionMinor, g.currency)
        : ''
    )
    setGoalReturnPctStr((g.expectedAnnualReturnBps / 100).toFixed(1))
    if (g.linkedAccountIds.length > 0) {
      setGoalScopeMode('accounts')
      setGoalAccountIds(g.linkedAccountIds)
      setGoalGroupId('')
    } else if (g.linkedGroupId) {
      setGoalScopeMode('group')
      setGoalGroupId(g.linkedGroupId)
      setGoalAccountIds([])
    } else {
      setGoalScopeMode('all')
      setGoalGroupId('')
      setGoalAccountIds([])
    }
    setGoalNotes(g.notes ?? '')
    setShowGoalDialog(true)
  }

  const handleSaveGoal = async (e: FormEvent) => {
    e.preventDefault()
    if (savingGoal) return
    if (!goalName.trim()) {
      pushToast({
        tone: 'warn',
        title: t('wealthGoals.nameRequired', { defaultValue: 'Enter a goal name.' })
      })
      return
    }
    let targetAmountMinor = 0
    let monthlyContributionMinor = 0
    try {
      targetAmountMinor = toMinorUnits(goalTargetStr, goalCurrency)
      if (targetAmountMinor <= 0) throw new Error('target')
      if (goalMonthlyStr.trim()) {
        monthlyContributionMinor = toMinorUnits(goalMonthlyStr, goalCurrency)
        if (monthlyContributionMinor < 0) throw new Error('monthly')
      }
    } catch (err) {
      pushToast({
        tone: 'warn',
        title:
          err instanceof MoneyMathError
            ? formatMoneyErrorLocalized(err.code, undefined, locale)
            : t('wealthGoals.invalidAmount', { defaultValue: 'Enter a valid target amount above zero.' })
      })
      return
    }

    const parsedReturnPct = Number.parseFloat(goalReturnPctStr)
    const expectedAnnualReturnBps = Number.isFinite(parsedReturnPct)
      ? Math.max(-2000, Math.min(5000, Math.round(parsedReturnPct * 100)))
      : 600

    setSavingGoal(true)
    try {
      const res = await upsertWealthGoal({
        id: editingGoalId ?? undefined,
        name: goalName.trim(),
        category: goalCategory,
        targetAmountMinor,
        currency: goalCurrency,
        targetDate: goalTargetDate,
        monthlyContributionMinor,
        expectedAnnualReturnBps,
        linkedAccountIds: goalScopeMode === 'accounts' ? goalAccountIds : [],
        linkedGroupId: goalScopeMode === 'group' && goalGroupId ? goalGroupId : null,
        notes: goalNotes.trim() || null
      })
      if (res && res.ok) {
        setShowGoalDialog(false)
        pushToast({
          tone: 'ok',
          title: t('wealthGoals.savedToast', { defaultValue: 'Wealth goal saved.' })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('wealthGoals.saveFailed', { defaultValue: 'Could not save wealth goal' }),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setSavingGoal(false)
    }
  }

  // Contribution Limit handlers
  const applyLimitPreset = (cat: ContributionLimitCategory) => {
    setLimitCategory(cat)
    if (cat === 'cn_pension') {
      setLimitName(t('contributionLimits.presetCnPension', { defaultValue: 'CN Personal Pension' }))
      setLimitCurrency('CNY')
      setLimitAnnualStr('12000')
    } else if (cat === 'us_ira') {
      setLimitName(t('contributionLimits.presetUsIra', { defaultValue: 'US IRA' }))
      setLimitCurrency('USD')
      setLimitAnnualStr('7000')
    } else if (cat === 'us_401k') {
      setLimitName(t('contributionLimits.presetUs401k', { defaultValue: 'US 401(k)' }))
      setLimitCurrency('USD')
      setLimitAnnualStr('23500')
    } else if (cat === 'hk_mpf') {
      setLimitName(t('contributionLimits.presetHkMpf', { defaultValue: 'HK MPF Voluntary' }))
      setLimitCurrency('HKD')
      setLimitAnnualStr('60000')
    }
  }

  const openAddLimitDialog = () => {
    setEditingLimitId(null)
    setLimitYear(String(currentYear))
    setLimitContributedStr('0')
    setLimitAccountId('')
    setLimitNotes('')
    applyLimitPreset('cn_pension')
    setShowLimitDialog(true)
  }

  const openEditLimitDialog = (lim: ContributionLimitRecord) => {
    setEditingLimitId(lim.id)
    setLimitName(lim.name)
    setLimitYear(String(lim.taxYear))
    setLimitCategory(lim.category)
    setLimitCurrency(lim.currency)
    setLimitAnnualStr(minorToInputString(lim.annualLimitMinor, lim.currency))
    setLimitContributedStr(minorToInputString(lim.contributedMinor, lim.currency))
    setLimitAccountId(lim.linkedAccountId ?? '')
    setLimitNotes(lim.notes ?? '')
    setShowLimitDialog(true)
  }

  const handleSaveLimit = async (e: FormEvent) => {
    e.preventDefault()
    if (savingLimit) return
    if (!limitName.trim()) {
      pushToast({
        tone: 'warn',
        title: t('contributionLimits.nameRequired', { defaultValue: 'Enter a limit name.' })
      })
      return
    }
    let annualLimitMinor = 0
    let contributedMinor = 0
    try {
      annualLimitMinor = toMinorUnits(limitAnnualStr, limitCurrency)
      if (annualLimitMinor <= 0) throw new Error('annual')
      contributedMinor = limitContributedStr.trim()
        ? toMinorUnits(limitContributedStr, limitCurrency)
        : 0
      if (contributedMinor < 0) throw new Error('contributed')
    } catch {
      pushToast({
        tone: 'warn',
        title: t('contributionLimits.invalidAmount', {
          defaultValue: 'Enter valid annual limit and contributed amounts.'
        })
      })
      return
    }
    const taxYear = Number.parseInt(limitYear, 10) || currentYear

    setSavingLimit(true)
    try {
      const res = await upsertContributionLimit({
        id: editingLimitId ?? undefined,
        name: limitName.trim(),
        taxYear,
        category: limitCategory,
        annualLimitMinor,
        contributedMinor,
        currency: limitCurrency,
        linkedAccountId: limitAccountId || null,
        notes: limitNotes.trim() || null
      })
      if (res && res.ok) {
        setShowLimitDialog(false)
        pushToast({
          tone: 'ok',
          title: t('contributionLimits.savedToast', { defaultValue: 'Contribution limit saved.' })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('contributionLimits.saveFailed', {
            defaultValue: 'Could not save contribution limit'
          }),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setSavingLimit(false)
    }
  }

  // SIP Plan handlers
  const openAddSipDialog = () => {
    const firstAsset = assets[0] ?? null
    setEditingSipId(null)
    setSipAssetId(firstAsset?.id ?? '')
    setSipAccountId(firstAsset?.accountId ?? accounts[0]?.id ?? '')
    setSipAmountStr('')
    setSipCurrency(firstAsset?.currency ?? baseCurrency)
    setSipFrequency('monthly')
    setSipDayOfPeriod('10')
    setSipNextRunDate(computeNextSipDate('monthly', 10, todayIso()))
    setSipActive(true)
    setSipNote('')
    setShowSipDialog(true)
  }

  const openEditSipDialog = (plan: SipPlanRecord) => {
    setEditingSipId(plan.id)
    setSipAssetId(plan.assetId)
    setSipAccountId(plan.accountId)
    setSipAmountStr(minorToInputString(plan.amountMinor, plan.currency))
    setSipCurrency(plan.currency)
    setSipFrequency(plan.frequency)
    setSipDayOfPeriod(String(plan.dayOfPeriod))
    setSipNextRunDate(plan.nextRunDate)
    setSipActive(plan.active)
    setSipNote(plan.note ?? '')
    setShowSipDialog(true)
  }

  const handleSaveSip = async (e: FormEvent) => {
    e.preventDefault()
    if (savingSip) return
    if (!sipAssetId || !sipAccountId) {
      pushToast({
        tone: 'warn',
        title: t('sipPlans.assetAccountRequired', {
          defaultValue: 'Select both an asset and a funding account.'
        })
      })
      return
    }
    let amountMinor = 0
    try {
      amountMinor = toMinorUnits(sipAmountStr, sipCurrency)
      if (amountMinor <= 0) throw new Error('amount')
    } catch {
      pushToast({
        tone: 'warn',
        title: t('sipPlans.invalidAmount', {
          defaultValue: 'Enter a valid recurring investment amount above zero.'
        })
      })
      return
    }
    const maxDay = sipFrequency === 'monthly' ? 31 : 7
    const dayNum = Math.max(1, Math.min(maxDay, Number.parseInt(sipDayOfPeriod, 10) || 1))

    setSavingSip(true)
    try {
      const res = await upsertSipPlan({
        id: editingSipId ?? undefined,
        assetId: sipAssetId,
        accountId: sipAccountId,
        amountMinor,
        currency: sipCurrency,
        frequency: sipFrequency,
        dayOfPeriod: dayNum,
        nextRunDate: sipNextRunDate.trim() || undefined,
        active: sipActive,
        note: sipNote.trim() || null
      })
      if (res && res.ok) {
        setShowSipDialog(false)
        pushToast({
          tone: 'ok',
          title: t('sipPlans.savedToast', { defaultValue: 'Recurring SIP plan saved.' })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('sipPlans.saveFailed', { defaultValue: 'Could not save SIP plan' }),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setSavingSip(false)
    }
  }

  const handleExecuteSipNow = async (plan: SipPlanRecord) => {
    if (executingSipId) return
    setExecutingSipId(plan.id)
    try {
      const res = await executeSipPlanNow({ planId: plan.id })
      if (res && res.ok) {
        pushToast({
          tone: 'ok',
          title: t('sipPlans.executedToast', {
            symbol: plan.assetSymbol,
            nextDate: formatDate(locale, res.data.newNextRunDate),
            defaultValue: 'Recorded SIP purchase for {{symbol}} · Next run {{nextDate}}'
          })
        })
        await loadWorkbenchData()
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('sipPlans.executeFailed', { defaultValue: 'Could not execute SIP plan' }),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setExecutingSipId(null)
    }
  }

  const handleToggleSipActive = async (plan: SipPlanRecord) => {
    if (togglingSipId) return
    setTogglingSipId(plan.id)
    try {
      const res = await upsertSipPlan({
        id: plan.id,
        assetId: plan.assetId,
        accountId: plan.accountId,
        amountMinor: plan.amountMinor,
        currency: plan.currency,
        frequency: plan.frequency,
        dayOfPeriod: plan.dayOfPeriod,
        nextRunDate: plan.nextRunDate,
        active: !plan.active,
        note: plan.note
      })
      if (res && res.ok) {
        pushToast({
          tone: 'ok',
          title: !plan.active
            ? t('sipPlans.resumedToast', { defaultValue: 'SIP plan resumed.' })
            : t('sipPlans.pausedToast', { defaultValue: 'SIP plan paused.' })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('sipPlans.saveFailed', { defaultValue: 'Could not save SIP plan' }),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setTogglingSipId(null)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    try {
      const res =
        deleteTarget.kind === 'goal'
          ? await deleteWealthGoal(deleteTarget.id)
          : deleteTarget.kind === 'limit'
            ? await deleteContributionLimit(deleteTarget.id)
            : await deleteSipPlan(deleteTarget.id)
      if (res && res.ok) {
        setDeleteTarget(null)
        pushToast({
          tone: 'ok',
          title: t('wealthGoals.deletedToast', { defaultValue: 'Removed successfully.' })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('wealthGoals.deleteFailed', { defaultValue: 'Could not remove item' }),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setDeleting(false)
    }
  }

  const toggleGoalChart = (id: string) => {
    setExpandedGoalIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const activeSipCount = useMemo(() => sipPlans.filter((p) => p.active).length, [sipPlans])

  return (
    <div data-testid="goals-limits-panel" className="flex flex-col gap-5">
      {/* SECTION 1: Wealth Goals & FIRE Projections */}
      <section data-testid="wealth-goals-section" className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Target size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('wealthGoals.title', { defaultValue: 'Wealth Goals & FIRE Projections' })}
              </h2>
              <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('wealthGoals.subtitle', {
                  defaultValue:
                    'Track progress against real account balances with 3-scenario compound trajectories.'
                })}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loadingWealthPlanner}
              onClick={() => void refreshAll()}
              className="fv-btn !h-7 !px-2.5 !text-[12px]"
            >
              <RefreshCw
                size={12.5}
                strokeWidth={1.75}
                className={loadingWealthPlanner ? 'fv-spin' : ''}
              />
              <span>{t('refresh')}</span>
            </button>
            <button
              type="button"
              data-testid="goal-add-btn"
              onClick={openAddGoalDialog}
              className="fv-btn fv-btn-primary !h-7 !px-3 !text-[12px]"
            >
              <Plus size={13} strokeWidth={2} />
              <span>{t('wealthGoals.addBtn', { defaultValue: 'Add Goal' })}</span>
            </button>
          </div>
        </div>

        {wealthGoals.length === 0 ? (
          <div className="p-5">
            <EmptyState
              compact
              icon={<Target size={18} strokeWidth={1.75} />}
              title={t('wealthGoals.emptyTitle', { defaultValue: 'No wealth goals yet' })}
              description={t('wealthGoals.emptyHint', {
                defaultValue:
                  'Create an emergency fund, home down payment, education, or FIRE target to track funding pace.'
              })}
              action={
                <button
                  type="button"
                  onClick={openAddGoalDialog}
                  className="fv-btn fv-btn-primary"
                >
                  <Plus size={13} strokeWidth={2} />
                  <span>{t('wealthGoals.addFirst', { defaultValue: 'Create First Goal' })}</span>
                </button>
              }
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 p-5 lg:grid-cols-2">
            {wealthGoals.map((item) => {
              const g = item.goal
              const clampedPct = Math.max(0, Math.min(100, item.progressPct))
              const isExpanded = expandedGoalIds.has(g.id)
              const factor = currencyMinorFactor(g.currency)
              const chartData: GoalChartDatum[] = isExpanded
                ? item.trajectory.map((pt) => ({
                    date: pt.date,
                    yearLabel: pt.yearLabel,
                    conservative: Number((pt.conservativeMinor / factor).toFixed(2)),
                    base: Number((pt.baseMinor / factor).toFixed(2)),
                    optimistic: Number((pt.optimisticMinor / factor).toFixed(2)),
                    conservativeMinor: pt.conservativeMinor,
                    baseMinor: pt.baseMinor,
                    optimisticMinor: pt.optimisticMinor
                  }))
                : []
              const targetMajor = Number((g.targetAmountMinor / factor).toFixed(2))
              const scopeLabel =
                g.linkedAccountIds.length > 0
                  ? t('wealthGoals.scopeAccounts', {
                      count: g.linkedAccountIds.length,
                      defaultValue: '{{count}} linked account(s)'
                    })
                  : g.linkedGroupId
                    ? ledgerText(groupMap.get(g.linkedGroupId)?.name ?? g.linkedGroupId)
                    : t('wealthGoals.scopeAll', { defaultValue: 'Total investment portfolio' })

              return (
                <article
                  key={g.id}
                  data-testid={`goal-card-${g.id}`}
                  className="flex flex-col gap-3 rounded-[10px] border p-4"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3
                          className="m-0 truncate text-[14px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          <MaskedValue value={ledgerText(g.name)} />
                        </h3>
                        <Badge tone="neutral">{goalCategoryLabel(g.category)}</Badge>
                        <Badge tone={GOAL_STATUS_TONE[item.status]}>
                          {goalStatusLabel(item.status)}
                        </Badge>
                      </div>
                      <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        <span>{t('wealthGoals.targetDate', { date: formatDate(locale, g.targetDate), defaultValue: 'Target {{date}}' })}</span>
                        {' · '}
                        <span>
                          {t('wealthGoals.monthsLeft', {
                            months: item.monthsRemaining,
                            defaultValue: '{{months}} mo left'
                          })}
                        </span>
                        {' · '}
                        <span>{scopeLabel}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-testid={`goal-edit-btn-${g.id}`}
                        onClick={() => openEditGoalDialog(item)}
                        className="fv-icon-btn !h-7 !w-7"
                        aria-label={t('wealthGoals.editAria', { defaultValue: 'Edit goal' })}
                        title={t('wealthGoals.editAria', { defaultValue: 'Edit goal' })}
                      >
                        <Edit3 size={13} strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        data-testid={`goal-delete-btn-${g.id}`}
                        onClick={() =>
                          setDeleteTarget({ kind: 'goal', id: g.id, label: ledgerText(g.name) })
                        }
                        className="fv-icon-btn !h-7 !w-7"
                        aria-label={t('wealthGoals.deleteAria', { defaultValue: 'Delete goal' })}
                        title={t('wealthGoals.deleteAria', { defaultValue: 'Delete goal' })}
                      >
                        <Trash2 size={13} strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>

                  {/* Funded vs Target + Progress Bar */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
                      <div className="flex items-baseline gap-1.5">
                        <span
                          className="font-mono-num text-[18px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          <MaskedValue
                            value={formatMoney(locale, item.currentFundedMinor, g.currency)}
                          />
                        </span>
                        <span className="font-mono-num text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                          /{' '}
                          <MaskedValue
                            value={formatMoney(locale, g.targetAmountMinor, g.currency)}
                          />
                        </span>
                      </div>
                      <span
                        className="font-mono-num text-[13px] font-semibold"
                        style={{
                          color:
                            item.progressPct >= 100
                              ? 'var(--status-ok)'
                              : 'var(--ink-primary)'
                        }}
                      >
                        {item.progressPct.toFixed(1)}%
                      </span>
                    </div>

                    <div
                      role="progressbar"
                      aria-valuenow={Math.round(clampedPct)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-2 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--border-hairline)' }}
                    >
                      <div
                        className="h-full rounded-full transition-[width] duration-200"
                        style={{
                          width: `${clampedPct}%`,
                          backgroundColor:
                            item.progressPct >= 100
                              ? 'var(--status-ok)'
                              : 'var(--chart-primary)'
                        }}
                      />
                    </div>
                  </div>

                  {/* Monthly Pace Strip */}
                  <div
                    className="grid grid-cols-2 gap-2 rounded-[8px] border px-3 py-2 text-[11.5px] tabular-nums"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <div>
                      <div style={{ color: 'var(--ink-muted)' }}>
                        {t('wealthGoals.monthlyPlanned', { defaultValue: 'Planned monthly' })}
                      </div>
                      <div className="mt-0.5 font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        <MaskedValue
                          value={formatMoney(locale, g.monthlyContributionMinor, g.currency)}
                        />
                      </div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--ink-muted)' }}>
                        {t('wealthGoals.monthlyNeeded', { defaultValue: 'Needed monthly (base)' })}
                      </div>
                      <div
                        className="mt-0.5 font-mono-num font-semibold"
                        style={{
                          color:
                            item.monthlyGapMinor > 0
                              ? 'var(--status-warn)'
                              : 'var(--status-ok)'
                        }}
                      >
                        <MaskedValue
                          value={formatMoney(locale, item.requiredMonthlyContributionMinor, g.currency)}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Expandable 3-Scenario Trajectory Toggle */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {t('wealthGoals.baseProjectedEnd', {
                        rate: (item.baseReturnBps / 100).toFixed(1),
                        defaultValue: 'Base ({{rate}}%/yr) end:'
                      })}{' '}
                      <strong className="font-mono-num" style={{ color: 'var(--ink-secondary)' }}>
                        <MaskedValue
                          value={formatMoney(locale, item.projectedEndBaseMinor, g.currency)}
                        />
                      </strong>
                    </span>

                    <button
                      type="button"
                      data-testid={`goal-projection-toggle-${g.id}`}
                      aria-expanded={isExpanded}
                      onClick={() => toggleGoalChart(g.id)}
                      className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
                      style={{ color: 'var(--accent)' }}
                    >
                      <TrendingUp size={12} strokeWidth={1.85} />
                      <span>
                        {isExpanded
                          ? t('wealthGoals.hideProjection', { defaultValue: 'Hide curve' })
                          : t('wealthGoals.showProjection', {
                              defaultValue: '3-scenario curve'
                            })}
                      </span>
                      {isExpanded ? (
                        <ChevronUp size={12} strokeWidth={2} />
                      ) : (
                        <ChevronDown size={12} strokeWidth={2} />
                      )}
                    </button>
                  </div>

                  {/* Expandable Recharts 3-Scenario Projection Curve */}
                  {isExpanded ? (
                    <div
                      data-testid={`goal-projection-chart-${g.id}`}
                      className="flex flex-col gap-2.5 rounded-[8px] border p-3"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      <div className="grid grid-cols-3 gap-2 text-[11px] tabular-nums">
                        <div>
                          <div style={{ color: 'var(--ink-muted)' }}>
                            {t('wealthGoals.scenarioConservative', { defaultValue: 'Conservative' })}{' '}
                            ({(item.conservativeReturnBps / 100).toFixed(1)}%)
                          </div>
                          <div className="font-mono-num font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                            <MaskedValue
                              value={formatMoney(locale, item.projectedEndConservativeMinor, g.currency)}
                            />
                          </div>
                        </div>
                        <div>
                          <div style={{ color: 'var(--ink-muted)' }}>
                            {t('wealthGoals.scenarioBase', { defaultValue: 'Base' })}{' '}
                            ({(item.baseReturnBps / 100).toFixed(1)}%)
                          </div>
                          <div className="font-mono-num font-semibold" style={{ color: 'var(--chart-primary)' }}>
                            <MaskedValue
                              value={formatMoney(locale, item.projectedEndBaseMinor, g.currency)}
                            />
                          </div>
                        </div>
                        <div>
                          <div style={{ color: 'var(--ink-muted)' }}>
                            {t('wealthGoals.scenarioOptimistic', { defaultValue: 'Optimistic' })}{' '}
                            ({(item.optimisticReturnBps / 100).toFixed(1)}%)
                          </div>
                          <div className="font-mono-num font-semibold" style={{ color: 'var(--status-ok)' }}>
                            <MaskedValue
                              value={formatMoney(locale, item.projectedEndOptimisticMinor, g.currency)}
                            />
                          </div>
                        </div>
                      </div>

                      {chartData.length >= 2 ? (
                        <div className="h-[190px] w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart
                              data={chartData}
                              margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
                            >
                              <CartesianGrid
                                strokeDasharray="3 3"
                                vertical={false}
                                stroke="var(--border-hairline)"
                              />
                              <XAxis
                                dataKey="yearLabel"
                                tick={{ fontSize: 10.5, fill: 'var(--ink-muted)' }}
                                tickLine={false}
                                axisLine={{ stroke: 'var(--border-hairline)' }}
                                minTickGap={16}
                              />
                              <YAxis
                                tick={{ fontSize: 10.5, fill: 'var(--ink-muted)' }}
                                tickLine={false}
                                axisLine={false}
                                width={88}
                                tickFormatter={(val: number) =>
                                  maskAmountText(
                                    formatMoney(locale, Math.round(val * factor), g.currency),
                                    privacyBlur
                                  )
                                }
                              />
                              <Tooltip
                                content={
                                  <GoalProjectionTooltip
                                    currency={g.currency}
                                    locale={locale}
                                    privacyBlur={privacyBlur}
                                    labels={{
                                      conservative: t('wealthGoals.scenarioConservative', {
                                        defaultValue: 'Conservative'
                                      }),
                                      base: t('wealthGoals.scenarioBase', {
                                        defaultValue: 'Base'
                                      }),
                                      optimistic: t('wealthGoals.scenarioOptimistic', {
                                        defaultValue: 'Optimistic'
                                      })
                                    }}
                                  />
                                }
                              />
                              <Legend
                                wrapperStyle={{ fontSize: '11px', color: 'var(--ink-secondary)' }}
                              />
                              <ReferenceLine
                                y={targetMajor}
                                stroke="var(--status-warn)"
                                strokeDasharray="4 4"
                              />
                              <Line
                                type="monotone"
                                dataKey="optimistic"
                                name={t('wealthGoals.scenarioOptimistic', {
                                  defaultValue: 'Optimistic'
                                })}
                                stroke="var(--status-ok)"
                                strokeWidth={1.6}
                                dot={false}
                              />
                              <Line
                                type="monotone"
                                dataKey="base"
                                name={t('wealthGoals.scenarioBase', { defaultValue: 'Base' })}
                                stroke="var(--chart-primary)"
                                strokeWidth={2.2}
                                dot={false}
                              />
                              <Line
                                type="monotone"
                                dataKey="conservative"
                                name={t('wealthGoals.scenarioConservative', {
                                  defaultValue: 'Conservative'
                                })}
                                stroke="var(--ink-muted)"
                                strokeWidth={1.5}
                                strokeDasharray="4 3"
                                dot={false}
                              />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* SECTION 2: Annual Tax / Contribution Limits */}
      <section data-testid="contribution-limits-section" className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Landmark size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('contributionLimits.title', {
                  defaultValue: 'Annual Tax & Contribution Limits'
                })}
              </h2>
              <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('contributionLimits.subtitle', {
                  defaultValue:
                    'Monitor remaining annual allowance for tax-advantaged accounts (CN Pension, US IRA/401k, HK MPF).'
                })}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="limit-add-btn"
            onClick={openAddLimitDialog}
            className="fv-btn !h-7 !px-3 !text-[12px]"
          >
            <Plus size={13} strokeWidth={2} />
            <span>{t('contributionLimits.addBtn', { defaultValue: 'Add Limit' })}</span>
          </button>
        </div>

        {contributionLimits.length === 0 ? (
          <div className="p-5">
            <EmptyState
              compact
              icon={<Landmark size={18} strokeWidth={1.75} />}
              title={t('contributionLimits.emptyTitle', {
                defaultValue: 'No annual contribution limits tracked'
              })}
              description={t('contributionLimits.emptyHint', {
                defaultValue:
                  'Track annual quotas such as China Personal Pension, US IRA, US 401(k), or HK MPF.'
              })}
              action={
                <button type="button" onClick={openAddLimitDialog} className="fv-btn">
                  <Plus size={13} strokeWidth={2} />
                  <span>{t('contributionLimits.addBtn', { defaultValue: 'Add Limit' })}</span>
                </button>
              }
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 p-5 md:grid-cols-2 xl:grid-cols-3">
            {contributionLimits.map((lim) => {
              const clampedPct = Math.max(0, Math.min(100, lim.progressPct))
              const linkedAcc = lim.linkedAccountId ? accountMap.get(lim.linkedAccountId) : null
              const isFull = lim.remainingMinor <= 0

              return (
                <article
                  key={lim.id}
                  data-testid={`limit-card-${lim.id}`}
                  className="flex flex-col justify-between gap-2.5 rounded-[10px] border p-3.5"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="truncate text-[13px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          <MaskedValue value={ledgerText(lim.name)} />
                        </span>
                        <Badge tone="neutral">{lim.taxYear}</Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <Badge tone={isFull ? 'ok' : 'accent'}>
                          {limitCategoryLabel(lim.category)}
                        </Badge>
                        {linkedAcc ? (
                          <span style={{ color: 'var(--ink-muted)' }}>
                            <MaskedValue value={ledgerText(linkedAcc.name)} />
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => openEditLimitDialog(lim)}
                        className="fv-icon-btn !h-6 !w-6"
                        aria-label={t('contributionLimits.editAria', {
                          defaultValue: 'Edit contribution limit'
                        })}
                        title={t('contributionLimits.editAria', {
                          defaultValue: 'Edit contribution limit'
                        })}
                      >
                        <Edit3 size={12.5} strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteTarget({
                            kind: 'limit',
                            id: lim.id,
                            label: ledgerText(lim.name)
                          })
                        }
                        className="fv-icon-btn !h-6 !w-6"
                        aria-label={t('contributionLimits.deleteAria', {
                          defaultValue: 'Delete contribution limit'
                        })}
                        title={t('contributionLimits.deleteAria', {
                          defaultValue: 'Delete contribution limit'
                        })}
                      >
                        <Trash2 size={12.5} strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5 tabular-nums">
                    <div className="flex items-baseline justify-between gap-2 text-[12px]">
                      <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        <MaskedValue
                          value={formatMoney(locale, lim.contributedMinor, lim.currency)}
                        />
                        <span className="font-normal" style={{ color: 'var(--ink-muted)' }}>
                          {' / '}
                          <MaskedValue
                            value={formatMoney(locale, lim.annualLimitMinor, lim.currency)}
                          />
                        </span>
                      </span>
                      <span
                        className="font-mono-num text-[11.5px] font-semibold"
                        style={{ color: isFull ? 'var(--status-ok)' : 'var(--ink-secondary)' }}
                      >
                        {lim.progressPct.toFixed(0)}%
                      </span>
                    </div>

                    <div
                      role="progressbar"
                      aria-valuenow={Math.round(clampedPct)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--border-hairline)' }}
                    >
                      <div
                        className="h-full rounded-full transition-[width] duration-200"
                        style={{
                          width: `${clampedPct}%`,
                          backgroundColor: isFull ? 'var(--status-ok)' : 'var(--chart-primary)'
                        }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[11px]">
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {t('contributionLimits.remainingLabel', { defaultValue: 'Remaining room' })}
                      </span>
                      <span
                        className="font-mono-num font-medium"
                        style={{ color: isFull ? 'var(--status-ok)' : 'var(--ink-primary)' }}
                      >
                        <MaskedValue
                          value={formatMoney(locale, lim.remainingMinor, lim.currency)}
                        />
                      </span>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* SECTION 3: Recurring SIP / DCA Plans */}
      <section data-testid="sip-plans-section" className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <Repeat size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <div className="flex items-center gap-2">
                <h2
                  className="m-0 text-[14px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('sipPlans.title', { defaultValue: 'Recurring SIP / DCA Plans' })}
                </h2>
                <Badge tone="neutral">
                  {t('sipPlans.activeCount', {
                    count: activeSipCount,
                    defaultValue: '{{count}} active'
                  })}
                </Badge>
              </div>
              <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('sipPlans.subtitle', {
                  defaultValue:
                    'Execute scheduled dollar-cost averaging purchases into your double-entry ledger in one click.'
                })}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="sip-add-btn"
            onClick={openAddSipDialog}
            className="fv-btn fv-btn-primary !h-7 !px-3 !text-[12px]"
          >
            <Plus size={13} strokeWidth={2} />
            <span>{t('sipPlans.addBtn', { defaultValue: 'New SIP Plan' })}</span>
          </button>
        </div>

        {sipPlans.length === 0 ? (
          <div className="p-5">
            <EmptyState
              compact
              icon={<Repeat size={18} strokeWidth={1.75} />}
              title={t('sipPlans.emptyTitle', { defaultValue: 'No SIP / DCA plans yet' })}
              description={t('sipPlans.emptyHint', {
                defaultValue:
                  'Set up weekly, biweekly, or monthly recurring buys and post executions straight to your ledger.'
              })}
              action={
                <button type="button" onClick={openAddSipDialog} className="fv-btn fv-btn-primary">
                  <Plus size={13} strokeWidth={2} />
                  <span>{t('sipPlans.addBtn', { defaultValue: 'New SIP Plan' })}</span>
                </button>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-[12.5px] tabular-nums">
              <thead>
                <tr
                  className="border-b text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="px-4 py-2.5 text-left font-medium">
                    {t('sipPlans.colAsset', { defaultValue: 'Asset / Account' })}
                  </th>
                  <th className="px-3 py-2.5 text-left font-medium">
                    {t('sipPlans.colSchedule', { defaultValue: 'Schedule' })}
                  </th>
                  <th className="px-3 py-2.5 text-right font-medium">
                    {t('sipPlans.colAmount', { defaultValue: 'Amount' })}
                  </th>
                  <th className="px-3 py-2.5 text-left font-medium">
                    {t('sipPlans.colNextRun', { defaultValue: 'Next Run' })}
                  </th>
                  <th className="px-3 py-2.5 text-left font-medium">{t('status')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {sipPlans.map((plan) => {
                  const isExecuting = executingSipId === plan.id
                  const isToggling = togglingSipId === plan.id
                  const scheduleDetail =
                    plan.frequency === 'monthly'
                      ? t('sipPlans.dayOfMonth', {
                          day: plan.dayOfPeriod,
                          defaultValue: 'Day {{day}}'
                        })
                      : weekdayLabel(plan.dayOfPeriod)

                  return (
                    <tr
                      key={plan.id}
                      data-testid={`sip-plan-row-${plan.id}`}
                      className="fv-table-row"
                      style={{ opacity: plan.active ? 1 : 0.7 }}
                    >
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void openAssetReviewDrawer(plan.assetId)}
                          className="inline-flex items-center gap-1.5 text-left font-medium hover:underline"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          <span className="font-mono-num" style={{ color: 'var(--accent)' }}>
                            {plan.assetSymbol}
                          </span>
                          <span>{ledgerText(plan.assetName)}</span>
                          <ExternalLink size={11} strokeWidth={1.8} />
                        </button>
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          <MaskedValue value={ledgerText(plan.accountName)} />
                          {plan.note ? (
                            <>
                              {' · '}
                              <MaskedValue value={ledgerText(plan.note)} />
                            </>
                          ) : null}
                        </div>
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <Badge tone="neutral">{sipFrequencyLabel(plan.frequency)}</Badge>
                          <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                            {scheduleDetail}
                          </span>
                        </div>
                      </td>

                      <td
                        className="px-3 py-3 text-right font-mono-num font-semibold whitespace-nowrap"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        <MaskedValue value={formatMoney(locale, plan.amountMinor, plan.currency)} />
                      </td>

                      <td className="px-3 py-3 font-mono-num whitespace-nowrap">
                        <div style={{ color: 'var(--ink-primary)' }}>
                          {formatDate(locale, plan.nextRunDate)}
                        </div>
                        {plan.lastExecutedAt ? (
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('sipPlans.lastRun', {
                              date: formatDate(locale, plan.lastExecutedAt.slice(0, 10)),
                              defaultValue: 'Last {{date}}'
                            })}
                          </div>
                        ) : null}
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={isToggling}
                          onClick={() => void handleToggleSipActive(plan)}
                          className="inline-flex items-center gap-1 rounded-full transition-opacity hover:opacity-85"
                          title={
                            plan.active
                              ? t('sipPlans.pauseHint', { defaultValue: 'Click to pause' })
                              : t('sipPlans.resumeHint', { defaultValue: 'Click to resume' })
                          }
                        >
                          <Badge tone={plan.active ? 'ok' : 'neutral'}>
                            {plan.active ? (
                              <Play size={9.5} strokeWidth={2.2} />
                            ) : (
                              <Pause size={9.5} strokeWidth={2.2} />
                            )}
                            <span>
                              {plan.active
                                ? t('sipPlans.statusActive', { defaultValue: 'Active' })
                                : t('sipPlans.statusPaused', { defaultValue: 'Paused' })}
                            </span>
                          </Badge>
                        </button>
                      </td>

                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            data-testid={`sip-execute-btn-${plan.id}`}
                            disabled={isExecuting}
                            onClick={() => void handleExecuteSipNow(plan)}
                            className="fv-btn !h-6 !px-2.5 !text-[11.5px]"
                            style={{
                              backgroundColor: 'var(--accent-soft)',
                              borderColor: 'var(--accent-border)',
                              color: 'var(--accent)'
                            }}
                          >
                            <Play size={11} strokeWidth={2.1} />
                            <span>
                              {isExecuting
                                ? t('sipPlans.executing', { defaultValue: 'Posting…' })
                                : t('sipPlans.executeNow', { defaultValue: 'Execute Now' })}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditSipDialog(plan)}
                            className="fv-icon-btn !h-6 !w-6"
                            aria-label={t('sipPlans.editAria', { defaultValue: 'Edit SIP plan' })}
                            title={t('sipPlans.editAria', { defaultValue: 'Edit SIP plan' })}
                          >
                            <Edit3 size={12.5} strokeWidth={1.75} />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDeleteTarget({
                                kind: 'sip',
                                id: plan.id,
                                label: `${plan.assetSymbol} · ${ledgerText(plan.assetName)}`
                              })
                            }
                            className="fv-icon-btn !h-6 !w-6"
                            aria-label={t('sipPlans.deleteAria', {
                              defaultValue: 'Delete SIP plan'
                            })}
                            title={t('sipPlans.deleteAria', {
                              defaultValue: 'Delete SIP plan'
                            })}
                          >
                            <Trash2 size={12.5} strokeWidth={1.75} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Dialog 1: Add / Edit Wealth Goal */}
      <Dialog
        open={showGoalDialog}
        onClose={() => {
          if (!savingGoal) setShowGoalDialog(false)
        }}
        title={
          editingGoalId
            ? t('wealthGoals.editTitle', { defaultValue: 'Edit Wealth Goal' })
            : t('wealthGoals.addTitle', { defaultValue: 'New Wealth Goal' })
        }
        description={t('wealthGoals.dialogDesc', {
          defaultValue:
            'Link a target amount, horizon, and monthly contribution to track conservative, base, and optimistic scenarios.'
        })}
        widthClass="max-w-[540px]"
        footer={
          <>
            <button
              type="button"
              disabled={savingGoal}
              onClick={() => setShowGoalDialog(false)}
              className="fv-btn"
            >
              {t('income:cancel')}
            </button>
            <button
              type="submit"
              form="wealth-goal-form"
              data-testid="goal-dialog-save-btn"
              disabled={savingGoal}
              className="fv-btn fv-btn-primary"
            >
              {savingGoal
                ? t('holdings:saving')
                : t('wealthGoals.saveBtn', { defaultValue: 'Save Goal' })}
            </button>
          </>
        }
      >
        <form
          id="wealth-goal-form"
          onSubmit={(e) => void handleSaveGoal(e)}
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="goal-name-input"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('wealthGoals.nameLabel', { defaultValue: 'Goal name *' })}
              </label>
              <input
                id="goal-name-input"
                type="text"
                value={goalName}
                onChange={(e) => setGoalName(e.target.value)}
                placeholder={t('wealthGoals.namePlaceholder', {
                  defaultValue: 'e.g. Financial Independence 2035'
                })}
                className="fv-input"
                required
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="goal-category-select"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('wealthGoals.categoryLabel', { defaultValue: 'Category' })}
              </label>
              <select
                id="goal-category-select"
                value={goalCategory}
                onChange={(e) => setGoalCategory(e.target.value as WealthGoalCategory)}
                className="fv-select"
              >
                {WEALTH_GOAL_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {goalCategoryLabel(cat)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <MaskedNumberInput
              label={t('wealthGoals.targetAmountLabel', { defaultValue: 'Target amount' })}
              value={goalTargetStr}
              onChange={setGoalTargetStr}
              prefix={goalCurrency}
              required
            />

            <div className="flex flex-col gap-1">
              <label
                htmlFor="goal-currency-select"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('income:currency')}
              </label>
              <select
                id="goal-currency-select"
                value={goalCurrency}
                onChange={(e) => setGoalCurrency(e.target.value as CurrencyCode)}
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
              <label
                htmlFor="goal-target-date"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('wealthGoals.targetDateLabel', { defaultValue: 'Target date *' })}
              </label>
              <input
                id="goal-target-date"
                type="date"
                value={goalTargetDate}
                onChange={(e) => setGoalTargetDate(e.target.value)}
                className="fv-input tabular-nums"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <MaskedNumberInput
              label={t('wealthGoals.monthlyContribLabel', {
                defaultValue: 'Planned monthly contribution'
              })}
              value={goalMonthlyStr}
              onChange={setGoalMonthlyStr}
              prefix={goalCurrency}
              placeholder="0"
            />
            <div className="flex flex-col gap-1">
              <label
                htmlFor="goal-return-pct"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('wealthGoals.expectedReturnLabel', {
                  defaultValue: 'Expected annual return (%)'
                })}
              </label>
              <input
                id="goal-return-pct"
                type="number"
                step="0.5"
                min="-20"
                max="50"
                value={goalReturnPctStr}
                onChange={(e) => setGoalReturnPctStr(e.target.value)}
                className="fv-input tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('wealthGoals.fundingScopeLabel', { defaultValue: 'Funding source scope' })}
            </span>
            <div className="fv-segmented w-fit">
              {(['all', 'group', 'accounts'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  data-active={goalScopeMode === m ? 'true' : 'false'}
                  onClick={() => setGoalScopeMode(m)}
                  className="fv-segmented-btn"
                >
                  {m === 'all'
                    ? t('wealthGoals.scopeModeAll', { defaultValue: 'All investments' })
                    : m === 'group'
                      ? t('wealthGoals.scopeModeGroup', { defaultValue: 'Portfolio group' })
                      : t('wealthGoals.scopeModeAccounts', { defaultValue: 'Specific accounts' })}
                </button>
              ))}
            </div>

            {goalScopeMode === 'group' ? (
              <select
                value={goalGroupId}
                onChange={(e) => setGoalGroupId(e.target.value)}
                className="fv-select mt-1"
              >
                {groups.map((grp) => (
                  <option key={grp.id} value={grp.id}>
                    {ledgerText(grp.name)}
                  </option>
                ))}
              </select>
            ) : null}

            {goalScopeMode === 'accounts' ? (
              <div
                className="mt-1 flex max-h-[120px] flex-wrap gap-1.5 overflow-y-auto rounded-[6px] border p-2"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)'
                }}
              >
                {accounts.map((acc, idx) => {
                  const checked = goalAccountIds.includes(acc.id)
                  return (
                    <label
                      key={acc.id}
                      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px]"
                      style={{
                        backgroundColor: checked ? 'var(--accent-soft)' : 'var(--bg-surface)',
                        borderColor: checked ? 'var(--accent-border)' : 'var(--border-hairline)',
                        color: checked ? 'var(--accent)' : 'var(--ink-secondary)'
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setGoalAccountIds((prev) =>
                            e.target.checked
                              ? [...prev, acc.id]
                              : prev.filter((id) => id !== acc.id)
                          )
                        }
                      />
                      <span>{privacyBlur ? `•••••• #${idx + 1}` : ledgerText(acc.name)}</span>
                    </label>
                  )
                })}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="goal-notes-input"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('income:note')}
            </label>
            <input
              id="goal-notes-input"
              type="text"
              value={goalNotes}
              onChange={(e) => setGoalNotes(e.target.value)}
              className="fv-input"
            />
          </div>
        </form>
      </Dialog>

      {/* Dialog 2: Add / Edit Contribution Limit */}
      <Dialog
        open={showLimitDialog}
        onClose={() => {
          if (!savingLimit) setShowLimitDialog(false)
        }}
        title={
          editingLimitId
            ? t('contributionLimits.editTitle', { defaultValue: 'Edit Contribution Limit' })
            : t('contributionLimits.addTitle', { defaultValue: 'Add Annual Contribution Limit' })
        }
        description={t('contributionLimits.dialogDesc', {
          defaultValue: 'Track tax-advantaged annual contribution quotas and remaining room.'
        })}
        widthClass="max-w-[500px]"
        footer={
          <>
            <button
              type="button"
              disabled={savingLimit}
              onClick={() => setShowLimitDialog(false)}
              className="fv-btn"
            >
              {t('income:cancel')}
            </button>
            <button
              type="submit"
              form="contribution-limit-form"
              data-testid="limit-dialog-save-btn"
              disabled={savingLimit}
              className="fv-btn fv-btn-primary"
            >
              {savingLimit
                ? t('holdings:saving')
                : t('contributionLimits.saveBtn', { defaultValue: 'Save Limit' })}
            </button>
          </>
        }
      >
        <form
          id="contribution-limit-form"
          onSubmit={(e) => void handleSaveLimit(e)}
          className="flex flex-col gap-3"
        >
          {!editingLimitId ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {(['cn_pension', 'us_ira', 'us_401k', 'hk_mpf'] as const).map((presetCat) => (
                <button
                  key={presetCat}
                  type="button"
                  onClick={() => applyLimitPreset(presetCat)}
                  className="rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors"
                  style={{
                    backgroundColor:
                      limitCategory === presetCat ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    borderColor:
                      limitCategory === presetCat ? 'var(--accent-border)' : 'var(--border-hairline)',
                    color:
                      limitCategory === presetCat ? 'var(--accent)' : 'var(--ink-secondary)'
                  }}
                >
                  {limitCategoryLabel(presetCat)}
                </button>
              ))}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1 sm:col-span-2">
              <label
                htmlFor="limit-name-input"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('contributionLimits.nameLabel', { defaultValue: 'Limit name *' })}
              </label>
              <input
                id="limit-name-input"
                type="text"
                value={limitName}
                onChange={(e) => setLimitName(e.target.value)}
                className="fv-input"
                required
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="limit-year-input"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('contributionLimits.taxYearLabel', { defaultValue: 'Tax year' })}
              </label>
              <input
                id="limit-year-input"
                type="number"
                min="2000"
                max="2100"
                value={limitYear}
                onChange={(e) => setLimitYear(e.target.value)}
                className="fv-input tabular-nums"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="limit-category-select"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('wealthGoals.categoryLabel', { defaultValue: 'Category' })}
              </label>
              <select
                id="limit-category-select"
                value={limitCategory}
                onChange={(e) => setLimitCategory(e.target.value as ContributionLimitCategory)}
                className="fv-select"
              >
                {CONTRIBUTION_LIMIT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {limitCategoryLabel(cat)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="limit-currency-select"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('income:currency')}
              </label>
              <select
                id="limit-currency-select"
                value={limitCurrency}
                onChange={(e) => setLimitCurrency(e.target.value as CurrencyCode)}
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <MaskedNumberInput
              label={t('contributionLimits.annualQuotaLabel', { defaultValue: 'Annual limit' })}
              value={limitAnnualStr}
              onChange={setLimitAnnualStr}
              prefix={limitCurrency}
              required
            />
            <MaskedNumberInput
              label={t('contributionLimits.contributedLabel', {
                defaultValue: 'Contributed so far'
              })}
              value={limitContributedStr}
              onChange={setLimitContributedStr}
              prefix={limitCurrency}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="limit-account-select"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('contributionLimits.linkedAccountLabel', {
                defaultValue: 'Linked account (optional)'
              })}
            </label>
            <select
              id="limit-account-select"
              value={limitAccountId}
              onChange={(e) => setLimitAccountId(e.target.value)}
              className="fv-select"
            >
              <option value="">{t('contributionLimits.noAccount', { defaultValue: 'None' })}</option>
              {accounts.map((acc, idx) => (
                <option key={acc.id} value={acc.id}>
                  {privacyBlur ? `•••••• #${idx + 1}` : ledgerText(acc.name)}
                </option>
              ))}
            </select>
          </div>
        </form>
      </Dialog>

      {/* Dialog 3: Add / Edit SIP Plan */}
      <Dialog
        open={showSipDialog}
        onClose={() => {
          if (!savingSip) setShowSipDialog(false)
        }}
        title={
          editingSipId
            ? t('sipPlans.editTitle', { defaultValue: 'Edit Recurring SIP Plan' })
            : t('sipPlans.addTitle', { defaultValue: 'New Recurring SIP Plan' })
        }
        description={t('sipPlans.dialogDesc', {
          defaultValue:
            'Configure a recurring purchase plan. Clicking Execute Now records a double-entry purchase and advances the next run date.'
        })}
        widthClass="max-w-[520px]"
        footer={
          <>
            <button
              type="button"
              disabled={savingSip}
              onClick={() => setShowSipDialog(false)}
              className="fv-btn"
            >
              {t('income:cancel')}
            </button>
            <button
              type="submit"
              form="sip-plan-form"
              data-testid="sip-dialog-save-btn"
              disabled={savingSip}
              className="fv-btn fv-btn-primary"
            >
              {savingSip
                ? t('holdings:saving')
                : t('sipPlans.saveBtn', { defaultValue: 'Save Plan' })}
            </button>
          </>
        }
      >
        <form
          id="sip-plan-form"
          onSubmit={(e) => void handleSaveSip(e)}
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="sip-asset-select"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('income:announcement.asset')}
              </label>
              <select
                id="sip-asset-select"
                value={sipAssetId}
                onChange={(e) => {
                  const id = e.target.value
                  setSipAssetId(id)
                  const ast = assets.find((a) => a.id === id)
                  if (ast) {
                    setSipCurrency(ast.currency)
                    if (!sipAccountId) setSipAccountId(ast.accountId)
                  }
                }}
                className="fv-select"
                required
              >
                <option value="">{t('income:announcement.select')}</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.symbol} · {ledgerText(a.name)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="sip-account-select"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('sipPlans.accountLabel', { defaultValue: 'Funding account *' })}
              </label>
              <select
                id="sip-account-select"
                value={sipAccountId}
                onChange={(e) => setSipAccountId(e.target.value)}
                className="fv-select"
                required
              >
                <option value="">{t('sipPlans.selectAccount', { defaultValue: 'Select account' })}</option>
                {accounts.map((acc, idx) => (
                  <option key={acc.id} value={acc.id}>
                    {privacyBlur ? `•••••• #${idx + 1}` : ledgerText(acc.name)} ({acc.defaultCurrency})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <MaskedNumberInput
              label={t('sipPlans.amountLabel', { defaultValue: 'Amount per run' })}
              value={sipAmountStr}
              onChange={setSipAmountStr}
              prefix={sipCurrency}
              required
            />

            <div className="flex flex-col gap-1">
              <label
                htmlFor="sip-currency-select"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('income:currency')}
              </label>
              <select
                id="sip-currency-select"
                value={sipCurrency}
                onChange={(e) => setSipCurrency(e.target.value as CurrencyCode)}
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="sip-frequency-select"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('sipPlans.frequencyLabel', { defaultValue: 'Frequency' })}
              </label>
              <select
                id="sip-frequency-select"
                value={sipFrequency}
                onChange={(e) => {
                  const nextFreq = e.target.value as SipFrequency
                  setSipFrequency(nextFreq)
                  const nextDay = nextFreq === 'monthly' ? 10 : 1
                  setSipDayOfPeriod(String(nextDay))
                  setSipNextRunDate(computeNextSipDate(nextFreq, nextDay, todayIso()))
                }}
                className="fv-select"
              >
                {SIP_FREQUENCIES.map((freq) => (
                  <option key={freq} value={freq}>
                    {sipFrequencyLabel(freq)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="sip-day-input"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {sipFrequency === 'monthly'
                  ? t('sipPlans.dayOfMonthLabel', { defaultValue: 'Day of month (1–31)' })
                  : t('sipPlans.weekdayLabel', { defaultValue: 'Weekday' })}
              </label>
              {sipFrequency === 'monthly' ? (
                <input
                  id="sip-day-input"
                  type="number"
                  min="1"
                  max="31"
                  value={sipDayOfPeriod}
                  onChange={(e) => {
                    setSipDayOfPeriod(e.target.value)
                    const d = Number.parseInt(e.target.value, 10)
                    if (Number.isInteger(d) && d >= 1 && d <= 31) {
                      setSipNextRunDate(computeNextSipDate('monthly', d, todayIso()))
                    }
                  }}
                  className="fv-input tabular-nums"
                />
              ) : (
                <select
                  id="sip-day-input"
                  value={sipDayOfPeriod}
                  onChange={(e) => {
                    setSipDayOfPeriod(e.target.value)
                    const d = Number.parseInt(e.target.value, 10) || 1
                    setSipNextRunDate(computeNextSipDate(sipFrequency, d, todayIso()))
                  }}
                  className="fv-select"
                >
                  {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                    <option key={d} value={String(d)}>
                      {weekdayLabel(d)}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="sip-next-date"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('sipPlans.nextRunLabel', { defaultValue: 'Next run date' })}
              </label>
              <input
                id="sip-next-date"
                type="date"
                value={sipNextRunDate}
                onChange={(e) => setSipNextRunDate(e.target.value)}
                className="fv-input tabular-nums"
                required
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="sip-note-input"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('income:note')}
            </label>
            <input
              id="sip-note-input"
              type="text"
              value={sipNote}
              onChange={(e) => setSipNote(e.target.value)}
              className="fv-input"
            />
          </div>

          <label
            className="flex items-center gap-2 text-[12px]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            <input
              type="checkbox"
              checked={sipActive}
              onChange={(e) => setSipActive(e.target.checked)}
            />
            <span>{t('sipPlans.activeToggleLabel', { defaultValue: 'Plan active' })}</span>
          </label>
        </form>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={deleteTarget !== null}
        onClose={() => {
          if (!deleting) setDeleteTarget(null)
        }}
        title={t('wealthGoals.confirmDeleteTitle', { defaultValue: 'Confirm Removal' })}
        description={t('wealthGoals.confirmDeleteDesc', {
          defaultValue: 'This removes the planning item without altering any historical ledger entries.'
        })}
        widthClass="max-w-[420px]"
        footer={
          <>
            <button
              type="button"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
              className="fv-btn"
            >
              {t('income:cancel')}
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
              className="fv-btn fv-btn-danger"
            >
              <Trash2 size={13} strokeWidth={1.85} />
              <span>{t('wealthGoals.confirmDeleteBtn', { defaultValue: 'Remove' })}</span>
            </button>
          </>
        }
      >
        {deleteTarget ? (
          <div
            className="rounded-[8px] border px-3.5 py-2.5 text-[12.5px] font-medium"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-primary)'
            }}
          >
            <MaskedValue value={deleteTarget.label} />
          </div>
        ) : null}
      </Dialog>
    </div>
  )
}
