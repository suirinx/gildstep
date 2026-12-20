import { useTranslation } from 'react-i18next'
import { formatDate, formatMoney, formatPercent, type AppLocale } from '@shared/i18n/runtime'
import { useLedgerText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  CalendarClock,
  Info,
  Plus,
  ReceiptText,
  RefreshCw,
  SlidersHorizontal,
  Trash2
} from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import {
  CURRENCIES,
  DIVIDEND_TAX_SCOPE_KINDS,
  MARKETS,
  type CurrencyCode,
  type DividendTaxPreset,
  type DividendTaxRuleRecord,
  type DividendTaxScopeKind,
  type IncomeAnnouncementKind,
  type IncomeCalendarStatus,
  type LedgerEventWithEntries
} from '@shared/types/domain'
import { DIVIDEND_TAX_PRESETS, getIncomeForecastDisclaimer } from '@shared/engine/income'
import {
  FX_SCALE,
  FX_SCALE_BIGINT,
  MoneyMathError,
  currencyMinorFactor,
  formatMoneyErrorLocalized,
  fromFxMicros,
  mulDivHalfEven,
  toFxMicros,
  toMinorUnits,
  toScaledPrice
} from '@shared/engine/money'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { EmptyState } from '../common/EmptyState'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue, maskAmountText } from '../common/MaskedValue'
import { useAppStore } from '../../stores/useAppStore'

const statusTones: Record<IncomeCalendarStatus, BadgeTone> = {
  received: 'ok', announced: 'accent', estimated: 'warn'
}

const confidenceTones: Record<'high' | 'medium' | 'low' | 'none', BadgeTone> = {
  high: 'ok', medium: 'accent', low: 'warn', none: 'neutral'
}

function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatBpsPct(locale: AppLocale, bps: number | null): string {
  if (bps === null) return '--'
  return formatPercent(locale, bps / 10_000)
}

interface IncomeChartDatum {
  monthKey: string
  received: number
  announced: number
  estimated: number
  receivedMinor: number
  announcedMinor: number
  estimatedMinor: number
}

interface IncomeTooltipProps {
  active?: boolean
  payload?: Array<{ payload: IncomeChartDatum }>
  label?: string
  baseCurrency: CurrencyCode
  privacyBlur: boolean
}

function IncomeChartTooltip({
  active,
  payload,
  label,
  baseCurrency,
  privacyBlur
}: IncomeTooltipProps) {
  const { t, i18n } = useTranslation('income')
  const locale = i18n.language === 'en' ? 'en' : 'zh-CN'
  if (!active || !payload || payload.length === 0) return null
  const row = payload[0].payload
  return (
    <div
      className="rounded-[6px] border px-3 py-2 text-[12px]"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-strong)',
        boxShadow: 'var(--shadow-popover)',
        color: 'var(--ink-primary)'
      }}
    >
      <div className="mb-1.5 font-mono-num font-semibold">{label}</div>
      <div className="flex flex-col gap-1 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--chart-series-3)' }}
            />
            {t('chart.received')}
          </span>
          <span className="font-mono-num font-medium">
            {maskAmountText(formatMoney(locale, row.receivedMinor, baseCurrency), privacyBlur)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--chart-primary)' }}
            />
            {t('chart.announced')}
          </span>
          <span className="font-mono-num font-medium">
            {maskAmountText(formatMoney(locale, row.announcedMinor, baseCurrency), privacyBlur)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--status-warn)' }}
            />
            {t('status.estimated')}
          </span>
          <span className="font-mono-num font-medium">
            {maskAmountText(formatMoney(locale, row.estimatedMinor, baseCurrency), privacyBlur)}
          </span>
        </div>
      </div>
    </div>
  )
}

interface AfterTaxChartDatum {
  monthLabel: string
  monthKey: string
  net: number
  tax: number
  grossMinor: number
  taxMinor: number
  netMinor: number
}

interface AfterTaxTooltipProps {
  active?: boolean
  payload?: Array<{ payload: AfterTaxChartDatum }>
  baseCurrency: CurrencyCode
  privacyBlur: boolean
}

function AfterTaxForecastTooltip({
  active,
  payload,
  baseCurrency,
  privacyBlur
}: AfterTaxTooltipProps) {
  const { t, i18n } = useTranslation('income')
  const locale = i18n.language === 'en' ? 'en' : 'zh-CN'
  if (!active || !payload || payload.length === 0) return null
  const row = payload[0].payload
  return (
    <div
      className="rounded-[6px] border px-3 py-2 text-[12px]"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-strong)',
        boxShadow: 'var(--shadow-popover)',
        color: 'var(--ink-primary)'
      }}
    >
      <div className="mb-1.5 font-mono-num font-semibold">{row.monthLabel}</div>
      <div className="flex flex-col gap-1 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span style={{ color: 'var(--ink-secondary)' }}>
            {t('afterTax12m.grossLabel', { defaultValue: 'Projected gross' })}
          </span>
          <span className="font-mono-num font-medium">
            {maskAmountText(formatMoney(locale, row.grossMinor, baseCurrency), privacyBlur)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--status-warn)' }}
            />
            {t('afterTax12m.taxLabel', { defaultValue: 'Withholding tax' })}
          </span>
          <span className="font-mono-num font-medium" style={{ color: 'var(--status-warn)' }}>
            {maskAmountText(formatMoney(locale, row.taxMinor, baseCurrency), privacyBlur)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5" style={{ color: 'var(--ink-secondary)' }}>
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--chart-series-3)' }}
            />
            {t('afterTax12m.netLabel', { defaultValue: 'After-tax net' })}
          </span>
          <span className="font-mono-num font-semibold" style={{ color: 'var(--status-ok)' }}>
            {maskAmountText(formatMoney(locale, row.netMinor, baseCurrency), privacyBlur)}
          </span>
        </div>
      </div>
    </div>
  )
}

export function IncomeCalendarPanel() {
  const { t, i18n } = useTranslation('income')
  const locale = i18n.language === 'en' ? 'en' : 'zh-CN'
  const ledgerText = useLedgerText()
  const incomeCalendar = useAppStore((s) => s.incomeCalendar)
  const loadingIncomeCalendar = useAppStore((s) => s.loadingIncomeCalendar)
  const dividendTaxRules = useAppStore((s) => s.dividendTaxRules)
  const afterTaxIncomeForecast = useAppStore((s) => s.afterTaxIncomeForecast)
  const assets = useAppStore((s) => s.assets)
  const accounts = useAppStore((s) => s.accounts)
  const fxRates = useAppStore((s) => s.fxRates)
  const settings = useAppStore((s) => s.settings)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const loadIncomeCalendar = useAppStore((s) => s.loadIncomeCalendar)
  const loadDividendTaxRules = useAppStore((s) => s.loadDividendTaxRules)
  const upsertDividendTaxRule = useAppStore((s) => s.upsertDividendTaxRule)
  const deleteDividendTaxRule = useAppStore((s) => s.deleteDividendTaxRule)
  const loadAfterTaxIncomeForecast = useAppStore((s) => s.loadAfterTaxIncomeForecast)
  const createIncomeAnnouncement = useAppStore((s) => s.createIncomeAnnouncement)
  const deleteIncomeAnnouncement = useAppStore((s) => s.deleteIncomeAnnouncement)
  const recordTaxAdjustment = useAppStore((s) => s.recordTaxAdjustment)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const pushToast = useAppStore((s) => s.pushToast)

  const baseCurrency = settings?.baseCurrency ?? 'CNY'
  const minorFactor = currencyMinorFactor(baseCurrency)

  const [taxPreset, setTaxPreset] = useState<DividendTaxPreset>('us_w8ben_10')
  const [customTaxPctStr, setCustomTaxPctStr] = useState('15')
  const [statusFilter, setStatusFilter] = useState<'all' | IncomeCalendarStatus>('all')
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null)

  // Withholding Tax Rules Dialog state
  const [showTaxRulesDialog, setShowTaxRulesDialog] = useState(false)
  const [ruleScopeKind, setRuleScopeKind] = useState<DividendTaxScopeKind>('market')
  const [ruleScopeKey, setRuleScopeKey] = useState('US')
  const [ruleRatePctStr, setRuleRatePctStr] = useState('10')
  const [savingTaxRule, setSavingTaxRule] = useState(false)
  const [deletingTaxRuleId, setDeletingTaxRuleId] = useState<string | null>(null)

  // Announcement dialog state
  const [showAnnDialog, setShowAnnDialog] = useState(false)
  const [annAssetId, setAnnAssetId] = useState('')
  const [annKind, setAnnKind] = useState<IncomeAnnouncementKind>('dividend')
  const [annExDate, setAnnExDate] = useState('')
  const [annPayDate, setAnnPayDate] = useState(todayIso())
  const [annPerUnitStr, setAnnPerUnitStr] = useState('')
  const [annTotalGrossStr, setAnnTotalGrossStr] = useState('')
  const [annCurrency, setAnnCurrency] = useState<CurrencyCode>(baseCurrency)
  const [annIsSpecial, setAnnIsSpecial] = useState(false)
  const [annNote, setAnnNote] = useState('')
  const [savingAnn, setSavingAnn] = useState(false)

  // Tax adjustment dialog state
  const [showTaxAdjDialog, setShowTaxAdjDialog] = useState(false)
  const [dividendEvents, setDividendEvents] = useState<LedgerEventWithEntries[]>([])
  const [adjOrigEventId, setAdjOrigEventId] = useState('')
  const [adjKind, setAdjKind] = useState<'supplement' | 'refund'>('supplement')
  const [adjDate, setAdjDate] = useState(todayIso())
  const [adjAmountStr, setAdjAmountStr] = useState('')
  const [adjCurrency, setAdjCurrency] = useState<CurrencyCode>(baseCurrency)
  const [adjFxStr, setAdjFxStr] = useState('1.000000')
  const [adjCashAccountId, setAdjCashAccountId] = useState('')
  const [adjNote, setAdjNote] = useState('')
  const [savingTaxAdj, setSavingTaxAdj] = useState(false)

  const customTaxRateBps = useMemo(() => {
    const parsed = Number.parseFloat(customTaxPctStr)
    if (!Number.isFinite(parsed)) return 0
    return Math.max(0, Math.min(10_000, Math.round(parsed * 100)))
  }, [customTaxPctStr])

  const fetchCalendar = useCallback(async () => {
    await Promise.all([
      loadIncomeCalendar({
        scope: viewScope,
        groupScopeKey,
        defaultTaxPreset: taxPreset,
        customTaxRateBps: taxPreset === 'custom' ? customTaxRateBps : undefined
      }),
      loadDividendTaxRules(),
      loadAfterTaxIncomeForecast()
    ])
  }, [
    customTaxRateBps,
    groupScopeKey,
    loadAfterTaxIncomeForecast,
    loadDividendTaxRules,
    loadIncomeCalendar,
    taxPreset,
    viewScope
  ])

  useEffect(() => {
    void fetchCalendar()
  }, [fetchCalendar, ledgerGeneration, locale, snapshotRevision])

  const lookupLiveFxText = useCallback(
    (fromCurrency: CurrencyCode): string => {
      if (fromCurrency === baseCurrency) return '1.000000'
      const direct = fxRates.find((r) => r.pair === `${fromCurrency}/${baseCurrency}`)
      if (direct) {
        const micros = direct.manualOverrideMicros ?? direct.rateMicros
        if (micros > 0) return fromFxMicros(micros)
      }
      const inverse = fxRates.find((r) => r.pair === `${baseCurrency}/${fromCurrency}`)
      if (inverse) {
        const invMicros = inverse.manualOverrideMicros ?? inverse.rateMicros
        if (invMicros > 0) {
          const inverted = Number(mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(invMicros)))
          if (inverted > 0) return fromFxMicros(inverted)
        }
      }
      return ''
    },
    [baseCurrency, fxRates]
  )

  const liquidAccounts = useMemo(() => accounts.filter((a) => a.isLiquidCash), [accounts])

  const openTaxAdjustmentDialog = useCallback(
    async (preselectedEventId?: string) => {
      setShowTaxAdjDialog(true)
      setAdjDate(todayIso())
      setAdjKind('supplement')
      setAdjAmountStr('')
      setAdjNote('')
      setAdjCashAccountId(liquidAccounts[0]?.id ?? accounts[0]?.id ?? '')

      const res = await runEpochGuarded(
        (api) => api.listEvents({ eventTypes: ['DIVIDEND', 'INTEREST'], limit: 100 }),
        (rows) => {
          setDividendEvents(rows)
          const target =
            (preselectedEventId ? rows.find((r) => r.event.id === preselectedEventId) : null) ??
            rows[0] ??
            null
          if (target) {
            setAdjOrigEventId(target.event.id)
            const cur =
              target.positionEntries[0]?.currency ?? target.cashEntries[0]?.currency ?? baseCurrency
            setAdjCurrency(cur)
            setAdjFxStr(lookupLiveFxText(cur))
            const cashAcc =
              target.cashEntries[0]?.accountId ??
              target.positionEntries[0]?.accountId ??
              liquidAccounts[0]?.id ??
              accounts[0]?.id ??
              ''
            setAdjCashAccountId(cashAcc)
          } else {
            setAdjOrigEventId('')
            setAdjCurrency(baseCurrency)
            setAdjFxStr('1.000000')
          }
        }
      )
      if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({ tone: 'warn', title: t('notice.history'), description: ipcErrorText(res.error, locale) })
      }
    },
    [accounts, baseCurrency, liquidAccounts, locale, lookupLiveFxText, pushToast, runEpochGuarded, t]
  )

  const handleOpenAnnDialog = () => {
    const firstAsset = assets[0] ?? null
    setAnnAssetId(firstAsset?.id ?? '')
    setAnnKind('dividend')
    setAnnExDate('')
    setAnnPayDate(todayIso())
    setAnnPerUnitStr('')
    setAnnTotalGrossStr('')
    setAnnCurrency(firstAsset?.currency ?? baseCurrency)
    setAnnIsSpecial(false)
    setAnnNote('')
    setShowAnnDialog(true)
  }

  const handleCreateAnnouncement = async (e: FormEvent) => {
    e.preventDefault()
    if (savingAnn) return
    if (!annAssetId) {
      pushToast({ tone: 'warn', title: t('notice.chooseAsset') })
      return
    }
    let perUnitGrossScaled: number | null = null
    let estimatedTotalGrossMinor = 0
    try {
      if (annPerUnitStr.trim()) {
        perUnitGrossScaled = toScaledPrice(annPerUnitStr)
        if (perUnitGrossScaled <= 0) throw new Error('perUnit')
      }
      if (annTotalGrossStr.trim()) {
        estimatedTotalGrossMinor = toMinorUnits(annTotalGrossStr, annCurrency)
      }
      if ((perUnitGrossScaled ?? 0) <= 0 && estimatedTotalGrossMinor <= 0) {
        pushToast({ tone: 'warn', title: t('notice.amountRequired') })
        return
      }
      if (estimatedTotalGrossMinor <= 0 && perUnitGrossScaled && perUnitGrossScaled > 0) {
        estimatedTotalGrossMinor = 1
      }
    } catch (err) {
      pushToast({
        tone: 'warn',
        title:
          err instanceof MoneyMathError
            ? formatMoneyErrorLocalized(err.code, t('notice.amount'), locale)
            : t('notice.invalidAmount')
      })
      return
    }

    setSavingAnn(true)
    const res = await createIncomeAnnouncement({
      assetId: annAssetId,
      kind: annKind,
      exDate: annExDate.trim() || null,
      payDate: annPayDate,
      perUnitGrossScaled,
      estimatedTotalGrossMinor,
      currency: annCurrency,
      isSpecial: annIsSpecial,
      source: 'manual',
      note: annNote.trim() || null
    })
    setSavingAnn(false)

    if (res && res.ok) {
      setShowAnnDialog(false)
      pushToast({ tone: 'ok', title: t('notice.saved') })
      await fetchCalendar()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('notice.saveFailed'), description: ipcErrorText(res.error, locale) })
    }
  }

  const handleDeleteAnnouncement = async (announcementId: string) => {
    if (busyDeleteId) return
    setBusyDeleteId(announcementId)
    const res = await deleteIncomeAnnouncement(announcementId)
    setBusyDeleteId(null)
    if (res && res.ok && res.data.deleted) {
      pushToast({ tone: 'ok', title: t('notice.deleted') })
      await fetchCalendar()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('notice.deleteFailed'), description: ipcErrorText(res.error, locale) })
    }
  }

  const handleSubmitTaxAdjustment = async (e: FormEvent) => {
    e.preventDefault()
    if (savingTaxAdj) return
    if (!adjOrigEventId) {
      pushToast({ tone: 'warn', title: t('notice.chooseEvent') })
      return
    }
    if (!adjCashAccountId) {
      pushToast({ tone: 'warn', title: t('notice.chooseCash') })
      return
    }
    let amountMinor = 0
    let txFxRateMicros = FX_SCALE
    try {
      amountMinor = toMinorUnits(adjAmountStr, adjCurrency)
      if (amountMinor <= 0) {
        pushToast({ tone: 'warn', title: t('notice.positiveAmount') })
        return
      }
      if (adjCurrency !== baseCurrency) {
        if (!adjFxStr.trim()) {
          pushToast({ tone: 'warn', title: t('notice.rateRequired', { from: adjCurrency, to: baseCurrency }) })
          return
        }
        txFxRateMicros = toFxMicros(adjFxStr)
        if (txFxRateMicros <= 0) {
          pushToast({ tone: 'warn', title: t('notice.positiveRate') })
          return
        }
      }
    } catch (err) {
      pushToast({
        tone: 'warn',
        title:
          err instanceof MoneyMathError
            ? formatMoneyErrorLocalized(err.code, t('notice.adjustment'), locale)
            : t('notice.invalidRate')
      })
      return
    }

    setSavingTaxAdj(true)
    const res = await recordTaxAdjustment({
      originalDividendEventId: adjOrigEventId,
      eventDate: adjDate,
      adjustmentKind: adjKind,
      amountMinor,
      currency: adjCurrency,
      txFxRateMicros,
      linkedCashAccountId: adjCashAccountId,
      note: adjNote.trim() || undefined
    })
    setSavingTaxAdj(false)

    if (res && res.ok) {
      setShowTaxAdjDialog(false)
      pushToast({
        tone: 'ok',
        title: adjKind === 'supplement' ? t('notice.debited') : t('notice.refunded')
      })
      await fetchCalendar()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('notice.taxFailed'), description: ipcErrorText(res.error, locale) })
    }
  }

  const handleSaveTaxRule = async (e: FormEvent) => {
    e.preventDefault()
    if (savingTaxRule) return
    const cleanKey = ruleScopeKey.trim().toUpperCase()
    if (!cleanKey) {
      pushToast({
        tone: 'warn',
        title: t('taxRules.keyRequired', { defaultValue: 'Enter a market or symbol.' })
      })
      return
    }
    const pct = Number.parseFloat(ruleRatePctStr)
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      pushToast({
        tone: 'warn',
        title: t('taxRules.rateInvalid', {
          defaultValue: 'Enter a withholding rate between 0% and 100%.'
        })
      })
      return
    }
    const withholdingBps = Math.round(pct * 100)
    setSavingTaxRule(true)
    try {
      const res = await upsertDividendTaxRule({
        scopeKind: ruleScopeKind,
        scopeKey: cleanKey,
        withholdingBps
      })
      if (res && res.ok) {
        pushToast({
          tone: 'ok',
          title: t('taxRules.savedToast', {
            key: cleanKey,
            rate: (withholdingBps / 100).toFixed(1),
            defaultValue: 'Saved withholding tax rule: {{key}} ({{rate}}%)'
          })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('taxRules.saveFailed', { defaultValue: 'Could not save withholding tax rule' }),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setSavingTaxRule(false)
    }
  }

  const handleDeleteTaxRule = async (rule: DividendTaxRuleRecord) => {
    if (deletingTaxRuleId) return
    setDeletingTaxRuleId(rule.id)
    try {
      const res = await deleteDividendTaxRule(rule.id)
      if (res && res.ok) {
        pushToast({
          tone: 'ok',
          title: t('taxRules.deletedToast', {
            key: rule.scopeKey,
            defaultValue: 'Removed withholding tax rule for {{key}}'
          })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('taxRules.deleteFailed', { defaultValue: 'Could not remove tax rule' }),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setDeletingTaxRuleId(null)
    }
  }

  const afterTaxBaseCurrency = afterTaxIncomeForecast?.baseCurrency ?? baseCurrency
  const afterTaxMinorFactor = currencyMinorFactor(afterTaxBaseCurrency)

  const afterTaxChartData = useMemo<AfterTaxChartDatum[]>(() => {
    if (!afterTaxIncomeForecast) return []
    return afterTaxIncomeForecast.monthly.map((bucket) => ({
      monthKey: bucket.month,
      monthLabel: formatDate(locale, `${bucket.month}-01`, { month: 'short', year: '2-digit' }),
      net: Number((bucket.netMinor / afterTaxMinorFactor).toFixed(2)),
      tax: Number((bucket.taxMinor / afterTaxMinorFactor).toFixed(2)),
      grossMinor: bucket.grossMinor,
      taxMinor: bucket.taxMinor,
      netMinor: bucket.netMinor
    }))
  }, [afterTaxIncomeForecast, afterTaxMinorFactor, locale])

  const uniqueAssetSymbols = useMemo(() => {
    const seen = new Set<string>()
    for (const a of assets) {
      const sym = a.symbol.trim().toUpperCase()
      if (sym) seen.add(sym)
    }
    return Array.from(seen).sort()
  }, [assets])

  const chartData = useMemo<IncomeChartDatum[]>(() => {
    if (!incomeCalendar) return []
    return incomeCalendar.months.map((m) => ({
      monthKey: formatDate(locale, m.monthKey + '-01', { month: 'short', year: '2-digit' }),
      received: Number((m.receivedNetBaseMinor / minorFactor).toFixed(2)),
      announced: Number((m.announcedNetBaseMinor / minorFactor).toFixed(2)),
      estimated: Number((m.estimatedNetBaseMinor / minorFactor).toFixed(2)),
      receivedMinor: m.receivedNetBaseMinor,
      announcedMinor: m.announcedNetBaseMinor,
      estimatedMinor: m.estimatedNetBaseMinor
    }))
  }, [incomeCalendar, minorFactor, locale])

  const filteredEntries = useMemo(() => {
    const list = incomeCalendar?.entries ?? []
    if (statusFilter === 'all') return list
    return list.filter((e) => e.status === statusFilter)
  }, [incomeCalendar?.entries, statusFilter])

  const activePresetInfo = useMemo(
    () => DIVIDEND_TAX_PRESETS.find((p) => p.id === taxPreset) ?? DIVIDEND_TAX_PRESETS[0],
    [taxPreset]
  )

  return (
    <div className="flex flex-col gap-4">
      {/* Forecast Disclaimer & Tax Preset Toolbar */}
      <section className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="warn">{t('forecastOnly')}</Badge>
          <span className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
            {getIncomeForecastDisclaimer(locale)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <label
              htmlFor="income-tax-preset"
              className="text-[12px] font-medium whitespace-nowrap"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('taxPreset')}
            </label>
            <select
              id="income-tax-preset"
              value={taxPreset}
              onChange={(e) => setTaxPreset(e.target.value as DividendTaxPreset)}
              className="fv-select !h-7 !text-[12px]"
              title={activePresetInfo.marketHint}
            >
              {DIVIDEND_TAX_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
            {taxPreset === 'custom' ? (
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  aria-label={t('taxPercent')}
                  min={0}
                  max={100}
                  step={0.5}
                  value={customTaxPctStr}
                  onChange={(e) => setCustomTaxPctStr(e.target.value)}
                  className="fv-input !h-7 w-[68px] !px-1.5 text-right text-[12px] tabular-nums"
                />
                <span className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  %
                </span>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            disabled={loadingIncomeCalendar}
            onClick={() => void fetchCalendar()}
            className="fv-btn !h-7 !text-[12px]"
          >
            <RefreshCw
              size={12.5}
              strokeWidth={1.75}
              className={loadingIncomeCalendar ? 'fv-spin' : ''}
            />
            <span>{t('refresh')}</span>
          </button>

          <button
            type="button"
            data-testid="income-tax-rules-btn"
            onClick={() => setShowTaxRulesDialog(true)}
            className="fv-btn !h-7 !text-[12px]"
          >
            <SlidersHorizontal size={12.5} strokeWidth={1.75} />
            <span>{t('taxRules.openBtn', { defaultValue: 'Withholding Tax Rules' })}</span>
            {dividendTaxRules.length > 0 ? (
              <Badge tone="neutral">{dividendTaxRules.length}</Badge>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => void openTaxAdjustmentDialog()}
            className="fv-btn !h-7 !text-[12px]"
          >
            <ReceiptText size={12.5} strokeWidth={1.75} />
            <span>{t('adjustTax')}</span>
          </button>

          <button
            type="button"
            onClick={handleOpenAnnDialog}
            className="fv-btn fv-btn-primary !h-7 !text-[12px]"
          >
            <Plus size={13} strokeWidth={2} />
            <span>{t('addAnnouncement')}</span>
          </button>
        </div>
      </section>

      {/* 3-KPI Matte Metric Strip */}
      <section
        aria-label={t('metrics.title')}
        className="fv-panel grid grid-cols-1 divide-y lg:grid-cols-3 lg:divide-x lg:divide-y-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="px-5 py-4">
          <div className="text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('metrics.received', { currency: baseCurrency })}
          </div>
          <div
            className="mt-1.5 text-[20px] font-semibold font-mono-num"
            style={{ color: 'var(--status-ok)' }}
          >
            <MaskedValue
              value={formatMoney(locale, incomeCalendar?.totalReceived12mBaseMinor ?? 0, baseCurrency)}
            />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('metrics.receivedHint')}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('metrics.tax', { currency: baseCurrency })}
          </div>
          <div
            className="mt-1.5 text-[20px] font-semibold font-mono-num"
            style={{ color: 'var(--ink-primary)' }}
          >
            <MaskedValue
              value={formatMoney(locale, incomeCalendar?.totalTax12mBaseMinor ?? 0, baseCurrency)}
            />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('metrics.taxHint')}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('metrics.forecast', { currency: baseCurrency })}
            </span>
            <Badge tone="warn">{t('metrics.excluded')}</Badge>
          </div>
          <div
            className="mt-1.5 text-[20px] font-semibold font-mono-num"
            style={{ color: 'var(--accent)' }}
          >
            <MaskedValue
              value={formatMoney(locale, incomeCalendar?.totalForecast12mNetBaseMinor ?? 0, baseCurrency)}
            />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('metrics.forecastHint')}
          </div>
        </div>
      </section>

      {/* 12-Month After-Tax Dividend Forecast & Per-Market/Symbol Tax Rules Breakdown */}
      <section data-testid="after-tax-forecast-panel" className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <CalendarClock size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('afterTax12m.title', {
                defaultValue: '12-Month After-Tax Cashflow Forecast'
              })}
            </h2>
            {afterTaxIncomeForecast ? (
              <Badge tone="neutral">
                {t('afterTax12m.effectiveRateBadge', {
                  rate: (afterTaxIncomeForecast.effectiveWithholdingBps / 100).toFixed(1),
                  defaultValue: 'Eff. tax {{rate}}%'
                })}
              </Badge>
            ) : null}
          </div>

          <button
            type="button"
            onClick={() => setShowTaxRulesDialog(true)}
            className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
            style={{ color: 'var(--accent)' }}
          >
            <SlidersHorizontal size={12} strokeWidth={1.8} />
            <span>{t('taxRules.manageInline', { defaultValue: 'Configure Market & Symbol Rates' })}</span>
          </button>
        </div>

        {/* 4-Metric After-Tax Summary Strip */}
        <div
          className="grid grid-cols-1 divide-y border-b sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="px-4 py-3">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('afterTax12m.gross12m', {
                currency: afterTaxBaseCurrency,
                defaultValue: '12M Projected Gross ({{currency}})'
              })}
            </div>
            <div className="mt-1 font-mono-num text-[17px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <MaskedValue
                value={formatMoney(
                  locale,
                  afterTaxIncomeForecast?.totalGross12mBaseMinor ?? 0,
                  afterTaxBaseCurrency
                )}
              />
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('afterTax12m.tax12m', {
                currency: afterTaxBaseCurrency,
                defaultValue: 'Est. Withholding Tax ({{currency}})'
              })}
            </div>
            <div className="mt-1 font-mono-num text-[17px] font-semibold" style={{ color: 'var(--status-warn)' }}>
              <MaskedValue
                value={formatMoney(
                  locale,
                  afterTaxIncomeForecast?.totalTax12mBaseMinor ?? 0,
                  afterTaxBaseCurrency
                )}
              />
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('afterTax12m.net12m', {
                currency: afterTaxBaseCurrency,
                defaultValue: '12M After-Tax Net ({{currency}})'
              })}
            </div>
            <div className="mt-1 font-mono-num text-[17px] font-semibold" style={{ color: 'var(--status-ok)' }}>
              <MaskedValue
                value={formatMoney(
                  locale,
                  afterTaxIncomeForecast?.totalNet12mBaseMinor ?? 0,
                  afterTaxBaseCurrency
                )}
              />
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('afterTax12m.portfolioNetYoc', { defaultValue: 'Portfolio Net Yield on Cost' })}
            </div>
            <div className="mt-1 font-mono-num text-[17px] font-semibold" style={{ color: 'var(--accent)' }}>
              {afterTaxIncomeForecast?.portfolioNetYieldOnCostPct !== null &&
              afterTaxIncomeForecast?.portfolioNetYieldOnCostPct !== undefined
                ? `${afterTaxIncomeForecast.portfolioNetYieldOnCostPct.toFixed(2)}%`
                : '--'}
            </div>
          </div>
        </div>

        {/* 12-Month Stacked Bar (Net Cashflow + Withholding Tax = Gross) */}
        <div className="p-4">
          {afterTaxChartData.length === 0 ? (
            <EmptyState
              compact
              icon={<CalendarClock size={18} strokeWidth={1.75} />}
              title={t('afterTax12m.emptyTitle', { defaultValue: 'No 12-month after-tax forecast yet' })}
              description={t('afterTax12m.emptyHint', {
                defaultValue:
                  'Record dividend/interest history or upcoming announcements to generate a 12-month after-tax cashflow projection.'
              })}
            />
          ) : (
            <div data-testid="after-tax-forecast-chart" className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={afterTaxChartData} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="var(--border-hairline)"
                  />
                  <XAxis
                    dataKey="monthLabel"
                    tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                    tickLine={false}
                    axisLine={{ stroke: 'var(--border-hairline)' }}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                    tickLine={false}
                    axisLine={false}
                    width={104}
                    tickFormatter={(val: number) =>
                      maskAmountText(
                        formatMoney(locale, Math.round(val * afterTaxMinorFactor), afterTaxBaseCurrency),
                        privacyBlur
                      )
                    }
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--bg-subtle)' }}
                    content={
                      <AfterTaxForecastTooltip
                        baseCurrency={afterTaxBaseCurrency}
                        privacyBlur={privacyBlur}
                      />
                    }
                  />
                  <Legend wrapperStyle={{ fontSize: '12px', color: 'var(--ink-secondary)' }} />
                  <Bar
                    dataKey="net"
                    name={t('afterTax12m.netLabel', { defaultValue: 'After-tax net' })}
                    stackId="afterTax"
                    fill="var(--chart-series-3)"
                    radius={[0, 0, 0, 0]}
                  />
                  <Bar
                    dataKey="tax"
                    name={t('afterTax12m.taxLabel', { defaultValue: 'Withholding tax' })}
                    stackId="afterTax"
                    fill="var(--status-warn)"
                    fillOpacity={0.8}
                    radius={[2, 2, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Per-Holding After-Tax & Net Yield on Cost Table */}
        {(afterTaxIncomeForecast?.holdings.length ?? 0) > 0 ? (
          <div
            className="overflow-x-auto border-t"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <table className="w-full min-w-[780px] border-collapse text-[12px] tabular-nums">
              <thead>
                <tr
                  className="border-b text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="px-4 py-2 text-left font-medium">{t('yoc.asset')}</th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('afterTax12m.colGross', { defaultValue: '12M Gross' })}
                  </th>
                  <th className="px-3 py-2 text-left font-medium">
                    {t('afterTax12m.colTaxRule', { defaultValue: 'Withholding Rate' })}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('afterTax12m.colTax', { defaultValue: 'Est. Tax' })}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('afterTax12m.colNet', { defaultValue: '12M Net' })}
                  </th>
                  <th className="px-4 py-2 text-right font-medium">
                    {t('afterTax12m.colNetYoc', { defaultValue: 'Net Yield on Cost' })}
                  </th>
                </tr>
              </thead>
              <tbody>
                {afterTaxIncomeForecast!.holdings.map((item) => (
                  <tr key={item.assetId} className="fv-table-row">
                    <td className="px-4 py-2">
                      <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {ledgerText(item.name)}
                      </div>
                      <div className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {item.symbol} · {item.market} · {item.currency}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                      <MaskedValue
                        value={formatMoney(locale, item.projectedGrossMinor, item.currency)}
                      />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {(item.withholdingBps / 100).toFixed(1)}%
                        </span>
                        <Badge
                          tone={
                            item.taxRuleSource === 'symbol'
                              ? 'accent'
                              : item.taxRuleSource === 'market'
                                ? 'neutral'
                                : 'ok'
                          }
                        >
                          {item.taxRuleSource === 'symbol'
                            ? t('taxRules.sourceSymbol', { defaultValue: 'Symbol' })
                            : item.taxRuleSource === 'market'
                              ? t('taxRules.sourceMarket', { defaultValue: 'Market' })
                              : t('taxRules.sourceDefault', { defaultValue: '0% Default' })}
                        </Badge>
                      </div>
                    </td>
                    <td
                      className="px-3 py-2 text-right font-mono-num whitespace-nowrap"
                      style={{
                        color: item.taxMinor > 0 ? 'var(--status-warn)' : 'var(--ink-muted)'
                      }}
                    >
                      <MaskedValue value={formatMoney(locale, item.taxMinor, item.currency)} />
                    </td>
                    <td
                      className="px-3 py-2 text-right font-mono-num font-semibold whitespace-nowrap"
                      style={{ color: 'var(--status-ok)' }}
                    >
                      <MaskedValue value={formatMoney(locale, item.netMinor, item.currency)} />
                    </td>
                    <td
                      className="px-4 py-2 text-right font-mono-num font-semibold whitespace-nowrap"
                      style={{
                        color:
                          item.netYieldOnCostPct !== null && item.netYieldOnCostPct > 0
                            ? 'var(--status-ok)'
                            : 'var(--ink-muted)'
                      }}
                    >
                      {item.netYieldOnCostPct !== null
                        ? `${item.netYieldOnCostPct.toFixed(2)}%`
                        : '--'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      {/* 24-Month Stacked Bar Chart */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <CalendarClock size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('chart.title')}
            </h2>
          </div>
          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('chart.taxHint', { preset: activePresetInfo.label })}
          </span>
        </div>

        <div className="p-4">
          {chartData.length === 0 ? (
            <EmptyState
              compact
              icon={<CalendarClock size={18} strokeWidth={1.75} />}
              title={t('chart.empty')}
              description={t('chart.emptyHint')}
            />
          ) : (
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="var(--border-hairline)"
                  />
                  <XAxis
                    dataKey="monthKey"
                    tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                    tickLine={false}
                    axisLine={{ stroke: 'var(--border-hairline)' }}
                    minTickGap={12}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                    tickLine={false}
                    axisLine={false}
                    width={112}
                    tickFormatter={(val: number) =>
                      maskAmountText(
                        formatMoney(locale, Math.round(val * minorFactor), baseCurrency),
                        privacyBlur
                      )
                    }
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--bg-subtle)' }}
                    content={
                      <IncomeChartTooltip baseCurrency={baseCurrency} privacyBlur={privacyBlur} />
                    }
                  />
                  <Legend
                    wrapperStyle={{ fontSize: '12px', color: 'var(--ink-secondary)' }}
                  />
                  <Bar
                    dataKey="received"
                    name={t('status.received')}
                    stackId="income"
                    fill="var(--chart-series-3)"
                    radius={[0, 0, 0, 0]}
                  />
                  <Bar
                    dataKey="announced"
                    name={t('status.announced')}
                    stackId="income"
                    fill="var(--chart-primary)"
                    radius={[0, 0, 0, 0]}
                  />
                  <Bar
                    dataKey="estimated"
                    name={t('status.estimated')}
                    stackId="income"
                    fill="var(--status-warn)"
                    fillOpacity={0.72}
                    radius={[2, 2, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </section>

      {/* Holding YoC Summary Table */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('yoc.title', { total: incomeCalendar?.yocSummaries.length ?? 0 })}
          </h2>
          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('yoc.hint')}
          </span>
        </div>

        {(incomeCalendar?.yocSummaries.length ?? 0) === 0 ? (
          <div className="p-5">
            <EmptyState
              compact
              icon={<Info size={18} strokeWidth={1.75} />}
              title={t('yoc.empty')}
              description={t('yoc.emptyHint')}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px] tabular-nums">
              <thead>
                <tr
                  className="border-b"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  <th className="px-4 py-2 text-left font-medium">{t('yoc.asset')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('yoc.cost')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('yoc.net')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('yoc.grossYield')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('yoc.netYield')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('yoc.forecast')}</th>
                  <th className="px-4 py-2 text-left font-medium">{t('yoc.confidence')}</th>
                </tr>
              </thead>
              <tbody>
                {incomeCalendar!.yocSummaries.map((row) => {
                  return (
                    <tr
                      key={row.assetId}
                      className="fv-table-row"
                    >
                      <td className="px-4 py-2.5">
                        <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {ledgerText(row.assetName)}
                        </div>
                        <div className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {row.symbol} · {row.currency}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                        <MaskedValue value={formatMoney(locale, row.currentCostBasisMinor, row.currency)} />
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                        <MaskedValue value={formatMoney(locale, row.ttmRegularNetMinor, row.currency)} />
                      </td>
                      <td
                        className="px-3 py-2.5 text-right font-mono-num font-medium whitespace-nowrap"
                        style={{
                          color:
                            row.yocGrossBps && row.yocGrossBps > 0
                              ? 'var(--ink-primary)'
                              : 'var(--ink-muted)'
                        }}
                      >
                        {formatBpsPct(locale, row.yocGrossBps)}
                      </td>
                      <td
                        className="px-3 py-2.5 text-right font-mono-num font-semibold whitespace-nowrap"
                        style={{
                          color:
                            row.yocNetBps && row.yocNetBps > 0
                              ? 'var(--status-ok)'
                              : 'var(--ink-muted)'
                        }}
                      >
                        {formatBpsPct(locale, row.yocNetBps)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                        {row.forward12mNetMinor !== null ? (
                          <MaskedValue value={formatMoney(locale, row.forward12mNetMinor, row.currency)} />
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>--</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={confidenceTones[row.confidence]}>{t(`confidence.${row.confidence}`)}</Badge>
                          <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('yoc.coverage', { months: row.coverageMonths })}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {row.confidenceReason}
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

      {/* Income Entries Ledger & Upcoming Announcements */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('entries.title', { total: filteredEntries.length })}
          </h2>

          <div
            role="tablist"
            aria-label={t('entries.filter')}
            className="fv-segmented flex-wrap"
          >
            {(['all', 'received', 'announced', 'estimated'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={statusFilter === tab}
                onClick={() => setStatusFilter(tab)}
                className="fv-segmented-btn"
              >
                {t(`status.${tab}`)}
              </button>
            ))}
          </div>
        </div>

        {filteredEntries.length === 0 ? (
          <div className="px-4 py-6 text-center text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('entries.empty')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px] tabular-nums">
              <thead>
                <tr
                  className="border-b"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  <th className="px-4 py-2 text-left font-medium">{t('entries.date')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('entries.status')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('entries.asset')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('entries.gross')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('entries.tax')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('entries.net')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('entries.converted', { currency: baseCurrency })}</th>
                  <th className="px-4 py-2 text-right font-medium">{t('entries.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredEntries.map((entry) => {
                  const formatNet = (minor: number, currency: CurrencyCode) =>
                    (entry.kind === 'tax_adjustment' && minor > 0 ? '+' : '') + formatMoney(locale, minor, currency)
                  const isAnnouncement = entry.status === 'announced' && entry.id.startsWith('ann:')
                  const announcementId = isAnnouncement ? entry.id.slice(4) : null
                  const canAdjustTax =
                    entry.status === 'received' &&
                    (entry.kind === 'dividend' || entry.kind === 'interest') &&
                    entry.id.includes(':')

                  return (
                    <tr
                      key={entry.id}
                      className="fv-table-row"
                    >
                      <td className="px-4 py-2 font-mono-num whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                        {formatDate(locale, entry.eventDate)}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge tone={statusTones[entry.status]}>{t(`status.${entry.status}`)}</Badge>
                          <Badge tone="neutral">
                            {entry.kind === 'dividend'
                              ? t('entries.dividend')
                              : entry.kind === 'interest'
                                ? t('entries.interest')
                                : t('entries.adjustment')}
                          </Badge>
                          {entry.isSpecial ? <Badge tone="warn">{t('entries.special')}</Badge> : null}
                          {entry.taxUnknown ? <Badge tone="warn">{t('entries.unknown')}</Badge> : null}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {ledgerText(entry.assetName)}
                        </div>
                        {entry.symbol ? (
                          <div className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {entry.symbol}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                        <MaskedValue value={formatMoney(locale, entry.grossMinor, entry.currency)} />
                      </td>
                      <td
                        className="px-3 py-2 text-right font-mono-num whitespace-nowrap"
                        style={{ color: entry.taxMinor !== 0 ? 'var(--status-warn)' : 'var(--ink-muted)' }}
                      >
                        <MaskedValue value={formatMoney(locale, entry.taxMinor, entry.currency)} />
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num font-semibold whitespace-nowrap">
                        <MaskedValue
                          value={formatNet(entry.netMinor, entry.currency)}
                        />
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                        <MaskedValue
                          value={formatNet(entry.baseNetMinor, baseCurrency)}
                        />
                      </td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        {announcementId ? (
                          <button
                            type="button"
                            disabled={busyDeleteId === announcementId}
                            onClick={() => void handleDeleteAnnouncement(announcementId)}
                            className="fv-icon-btn !h-6 !w-6"
                            aria-label={t('entries.delete')}
                            title={t('entries.deleteTitle')}
                          >
                            <Trash2 size={12.5} strokeWidth={1.75} />
                          </button>
                        ) : canAdjustTax ? (
                          <button
                            type="button"
                            onClick={() => void openTaxAdjustmentDialog(entry.id.split(':')[0])}
                            className="fv-btn !h-6 !px-2 !text-[11px]"
                          >
                            {t('entries.adjust')}
                          </button>
                        ) : (
                          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            --
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Dialog 1: Create Income Announcement */}
      <Dialog
        open={showAnnDialog}
        onClose={() => setShowAnnDialog(false)}
        title={t('addAnnouncement')}
        description={t('announcement.hint')}
        widthClass="max-w-[520px]"
        footer={
          <>
            <button type="button" onClick={() => setShowAnnDialog(false)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="create-income-announcement-form"
              disabled={savingAnn}
              className="fv-btn fv-btn-primary"
            >
              {savingAnn ? t('announcement.saving') : t('announcement.save')}
            </button>
          </>
        }
      >
        <form
          id="create-income-announcement-form"
          onSubmit={(e) => void handleCreateAnnouncement(e)}
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="ann-asset" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('announcement.asset')}
              </label>
              <select
                id="ann-asset"
                value={annAssetId}
                onChange={(e) => {
                  setAnnAssetId(e.target.value)
                  const ast = assets.find((a) => a.id === e.target.value)
                  if (ast) setAnnCurrency(ast.currency)
                }}
                className="fv-select"
                required
              >
                <option value="">{t('announcement.select')}</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {ledgerText(a.name)} ({a.symbol})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ann-kind" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('announcement.type')}
              </label>
              <select
                id="ann-kind"
                value={annKind}
                onChange={(e) => setAnnKind(e.target.value as IncomeAnnouncementKind)}
                className="fv-select"
              >
                <option value="dividend">{t('announcement.dividend')}</option>
                <option value="interest">{t('announcement.interest')}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="ann-ex-date" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('announcement.exDate')}
              </label>
              <input
                id="ann-ex-date"
                type="date"
                value={annExDate}
                onChange={(e) => setAnnExDate(e.target.value)}
                className="fv-input tabular-nums"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ann-pay-date" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('announcement.payDate')}
              </label>
              <input
                id="ann-pay-date"
                type="date"
                value={annPayDate}
                onChange={(e) => setAnnPayDate(e.target.value)}
                className="fv-input tabular-nums"
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ann-currency" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('currency')}
              </label>
              <select
                id="ann-currency"
                value={annCurrency}
                onChange={(e) => setAnnCurrency(e.target.value as CurrencyCode)}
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
              label={t('announcement.perUnit', { currency: annCurrency })}
              value={annPerUnitStr}
              onChange={setAnnPerUnitStr}
              prefix={annCurrency}
              placeholder={t('announcement.example')}
            />
            <MaskedNumberInput
              label={t('announcement.total', { currency: annCurrency })}
              value={annTotalGrossStr}
              onChange={setAnnTotalGrossStr}
              prefix={annCurrency}
              placeholder={t('announcement.auto')}
            />
          </div>

          <label className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
            <input
              type="checkbox"
              checked={annIsSpecial}
              onChange={(e) => setAnnIsSpecial(e.target.checked)}
            />
            <span>{t('announcement.special')}</span>
          </label>

          <div className="flex flex-col gap-1">
            <label htmlFor="ann-note" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('note')}
            </label>
            <input
              id="ann-note"
              type="text"
              value={annNote}
              onChange={(e) => setAnnNote(e.target.value)}
              placeholder={t('announcement.note')}
              className="fv-input"
            />
          </div>
        </form>
      </Dialog>

      {/* Dialog 2: Dividend Tax Adjustment (Supplement / Refund) */}
      <Dialog
        open={showTaxAdjDialog}
        onClose={() => setShowTaxAdjDialog(false)}
        title={t('tax.title')}
        description={t('tax.hint')}
        widthClass="max-w-[540px]"
        footer={
          <>
            <button type="button" onClick={() => setShowTaxAdjDialog(false)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="record-tax-adjustment-form"
              disabled={savingTaxAdj}
              className="fv-btn fv-btn-primary"
            >
              {savingTaxAdj ? t('tax.posting') : t('tax.post')}
            </button>
          </>
        }
      >
        <form
          id="record-tax-adjustment-form"
          onSubmit={(e) => void handleSubmitTaxAdjustment(e)}
          className="flex flex-col gap-3"
        >
          {dividendEvents.length === 0 ? (
            <div
              className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--status-warn)'
              }}
            >
              <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
              <span>{t('tax.empty')}</span>
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <label htmlFor="adj-orig-event" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('tax.original')}
            </label>
            <select
              id="adj-orig-event"
              value={adjOrigEventId}
              onChange={(e) => {
                setAdjOrigEventId(e.target.value)
                const ev = dividendEvents.find((row) => row.event.id === e.target.value)
                if (ev) {
                  const cur =
                    ev.positionEntries[0]?.currency ?? ev.cashEntries[0]?.currency ?? baseCurrency
                  setAdjCurrency(cur)
                  setAdjFxStr(lookupLiveFxText(cur))
                }
              }}
              className="fv-select"
              required
            >
              <option value="">{t('tax.select')}</option>
              {dividendEvents.map((row) => {
                const pe = row.positionEntries[0]
                const ast = pe ? assets.find((a) => a.id === pe.assetId) : null
                const labelName = ast ? `${ledgerText(ast.name)} (${ast.symbol})` : t('ledger:incomeInterest')
                return (
                  <option key={row.event.id} value={row.event.id}>
                    {formatDate(locale, row.event.eventDate)} · {labelName} · {row.event.eventType === 'DIVIDEND' ? t('entries.dividend') : t('entries.interest')}
                  </option>
                )
              })}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="adj-kind" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('tax.direction')}
              </label>
              <select
                id="adj-kind"
                value={adjKind}
                onChange={(e) => setAdjKind(e.target.value as 'supplement' | 'refund')}
                className="fv-select"
              >
                <option value="supplement">{t('tax.supplement')}</option>
                <option value="refund">{t('tax.refund')}</option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="adj-date" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('tax.date')}
              </label>
              <input
                id="adj-date"
                type="date"
                value={adjDate}
                onChange={(e) => setAdjDate(e.target.value)}
                className="fv-input tabular-nums"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <MaskedNumberInput
              label={t('tax.amount', { currency: adjCurrency })}
              value={adjAmountStr}
              onChange={setAdjAmountStr}
              prefix={adjCurrency}
              required
            />
            <div className="flex flex-col gap-1">
              <label htmlFor="adj-currency" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('currency')}
              </label>
              <select
                id="adj-currency"
                value={adjCurrency}
                onChange={(e) => {
                  const next = e.target.value as CurrencyCode
                  setAdjCurrency(next)
                  setAdjFxStr(lookupLiveFxText(next))
                }}
                className="fv-select"
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            {adjCurrency !== baseCurrency ? (
              <div className="flex flex-col gap-1">
                <label htmlFor="adj-fx" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('tax.rate', { from: adjCurrency, to: baseCurrency })}
                </label>
                <input
                  id="adj-fx"
                  type="text"
                  inputMode="decimal"
                  value={adjFxStr}
                  onChange={(e) => setAdjFxStr(e.target.value.replace(/[^\d.]/g, ''))}
                  className="fv-input tabular-nums"
                  required
                />
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="adj-cash-account" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('tax.account')}
            </label>
            <select
              id="adj-cash-account"
              value={adjCashAccountId}
              onChange={(e) => setAdjCashAccountId(e.target.value)}
              className="fv-select"
              required
            >
              {(liquidAccounts.length > 0 ? liquidAccounts : accounts).map((a) => (
                <option key={a.id} value={a.id}>
                  {ledgerText(a.name)} ({a.defaultCurrency})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="adj-note" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('note')}
            </label>
            <input
              id="adj-note"
              type="text"
              value={adjNote}
              onChange={(e) => setAdjNote(e.target.value)}
              placeholder={t('tax.note')}
              className="fv-input"
            />
          </div>
        </form>
      </Dialog>

      {/* Dialog 3: Withholding Tax Rate Rules (Market Defaults & Per-Symbol Overrides) */}
      <Dialog
        open={showTaxRulesDialog}
        onClose={() => {
          if (!savingTaxRule) setShowTaxRulesDialog(false)
        }}
        title={t('taxRules.dialogTitle', { defaultValue: 'Dividend Withholding Tax Rules' })}
        description={t('taxRules.dialogDesc', {
          defaultValue:
            'Configure default withholding tax rates per market (e.g. US 10%, HK 20%, CN 0%) or override individual symbols. Symbol rules take precedence over market rules.'
        })}
        widthClass="max-w-[540px]"
        footer={
          <button
            type="button"
            onClick={() => setShowTaxRulesDialog(false)}
            className="fv-btn"
          >
            {t('taxRules.closeBtn', { defaultValue: 'Done' })}
          </button>
        }
      >
        <div data-testid="income-tax-rules-dialog" className="flex flex-col gap-4">
          {/* Quick Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('taxRules.quickPresets', { defaultValue: 'Quick presets:' })}
            </span>
            {(
              [
                { scopeKey: 'US', pct: '10', label: 'US 10%' },
                { scopeKey: 'HK', pct: '20', label: 'HK 20%' },
                { scopeKey: 'CN_A', pct: '0', label: 'CN_A 0%' },
                { scopeKey: 'CN_ETF', pct: '0', label: 'CN_ETF 0%' }
              ] as const
            ).map((preset) => (
              <button
                key={preset.scopeKey}
                type="button"
                onClick={() => {
                  setRuleScopeKind('market')
                  setRuleScopeKey(preset.scopeKey)
                  setRuleRatePctStr(preset.pct)
                }}
                className="rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {/* Add / Update Rule Form */}
          <form
            onSubmit={(e) => void handleSaveTaxRule(e)}
            className="grid grid-cols-1 gap-2.5 rounded-[8px] border p-3 sm:grid-cols-12"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="flex flex-col gap-1 sm:col-span-3">
              <label
                htmlFor="tax-rule-scope-kind"
                className="text-[11px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('taxRules.scopeLabel', { defaultValue: 'Scope' })}
              </label>
              <select
                id="tax-rule-scope-kind"
                value={ruleScopeKind}
                onChange={(e) => {
                  const next = e.target.value as DividendTaxScopeKind
                  setRuleScopeKind(next)
                  setRuleScopeKey(next === 'market' ? 'US' : (uniqueAssetSymbols[0] ?? ''))
                }}
                className="fv-select !h-8 !text-[12px]"
              >
                {DIVIDEND_TAX_SCOPE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kind === 'market'
                      ? t('taxRules.scopeMarket', { defaultValue: 'Market' })
                      : t('taxRules.scopeSymbol', { defaultValue: 'Symbol' })}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1 sm:col-span-4">
              <label
                htmlFor="tax-rule-scope-key"
                className="text-[11px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {ruleScopeKind === 'market'
                  ? t('taxRules.marketKeyLabel', { defaultValue: 'Market' })
                  : t('taxRules.symbolKeyLabel', { defaultValue: 'Symbol' })}
              </label>
              {ruleScopeKind === 'market' ? (
                <select
                  id="tax-rule-scope-key"
                  value={ruleScopeKey}
                  onChange={(e) => setRuleScopeKey(e.target.value)}
                  className="fv-select !h-8 !text-[12px]"
                >
                  {MARKETS.map((mkt) => (
                    <option key={mkt} value={mkt}>
                      {mkt}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <input
                    id="tax-rule-scope-key"
                    type="text"
                    list="tax-rule-symbol-options"
                    value={ruleScopeKey}
                    onChange={(e) => setRuleScopeKey(e.target.value.toUpperCase())}
                    placeholder="AAPL / 00700"
                    className="fv-input !h-8 font-mono !text-[12px]"
                    required
                  />
                  <datalist id="tax-rule-symbol-options">
                    {uniqueAssetSymbols.map((sym) => (
                      <option key={sym} value={sym} />
                    ))}
                  </datalist>
                </>
              )}
            </div>

            <div className="flex flex-col gap-1 sm:col-span-3">
              <label
                htmlFor="tax-rule-rate-pct"
                className="text-[11px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('taxRules.rateLabel', { defaultValue: 'Rate (%)' })}
              </label>
              <input
                id="tax-rule-rate-pct"
                data-testid="tax-rule-rate-input"
                type="number"
                min={0}
                max={100}
                step={0.5}
                value={ruleRatePctStr}
                onChange={(e) => setRuleRatePctStr(e.target.value)}
                className="fv-input !h-8 text-right !text-[12px] tabular-nums"
                required
              />
            </div>

            <div className="flex items-end sm:col-span-2">
              <button
                type="submit"
                data-testid="tax-rule-save-btn"
                disabled={savingTaxRule}
                className="fv-btn fv-btn-primary !h-8 w-full !px-2.5 !text-[12px]"
              >
                {savingTaxRule
                  ? t('announcement.saving')
                  : t('taxRules.saveBtn', { defaultValue: 'Save' })}
              </button>
            </div>
          </form>

          {/* Saved Rules List */}
          <div className="flex flex-col gap-1.5">
            <div className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('taxRules.savedListTitle', {
                total: dividendTaxRules.length,
                defaultValue: 'Active Rules ({{total}})'
              })}
            </div>
            {dividendTaxRules.length === 0 ? (
              <div
                className="rounded-[8px] border px-3 py-4 text-center text-[12px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-muted)'
                }}
              >
                {t('taxRules.emptyRules', {
                  defaultValue: 'No custom rules configured yet (0% default applied).'
                })}
              </div>
            ) : (
              <div
                className="divide-y overflow-hidden rounded-[8px] border"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                {dividendTaxRules.map((rule) => (
                  <div
                    key={rule.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]"
                    style={{ backgroundColor: 'var(--bg-surface)' }}
                  >
                    <div className="flex items-center gap-2">
                      <Badge tone={rule.scopeKind === 'symbol' ? 'accent' : 'neutral'}>
                        {rule.scopeKind === 'symbol'
                          ? t('taxRules.scopeSymbol', { defaultValue: 'Symbol' })
                          : t('taxRules.scopeMarket', { defaultValue: 'Market' })}
                      </Badge>
                      <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {rule.scopeKey}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {(rule.withholdingBps / 100).toFixed(1)}%
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setRuleScopeKind(rule.scopeKind)
                          setRuleScopeKey(rule.scopeKey)
                          setRuleRatePctStr((rule.withholdingBps / 100).toFixed(1))
                        }}
                        className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                      >
                        {t('taxRules.editBtn', { defaultValue: 'Edit' })}
                      </button>
                      <button
                        type="button"
                        disabled={deletingTaxRuleId === rule.id}
                        onClick={() => void handleDeleteTaxRule(rule)}
                        className="fv-icon-btn !h-6 !w-6"
                        aria-label={t('taxRules.deleteAria', { defaultValue: 'Delete tax rule' })}
                        title={t('taxRules.deleteAria', { defaultValue: 'Delete tax rule' })}
                      >
                        <Trash2 size={12} strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Dialog>
    </div>
  )
}
