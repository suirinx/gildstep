import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Check,
  Cpu,
  Flame,
  Info,
  OctagonAlert,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Wallet,
  WifiOff,
  X
} from 'lucide-react'
import type {
  AutoOrderRuleKind,
  AutoOrderRuleRecord,
  AutoOrderRuleStatus,
  AutoOrderSide,
  CurrencyCode,
  DragonTigerEntry,
  ExecutionAuditLogRecord,
  ExecutionBridgeAdapterId,
  ExecutionOrderRecord,
  ExecutionOrderStatus,
  ExecutionTargetMode,
  LimitUpStockItem,
  Market,
  ShortTermEmotionPhase
} from '@shared/types/domain'
import { toMinorUnits, toScaledPrice } from '@shared/engine/money'
import { formatDate, formatMoney, formatNumber, formatPercent, formatPrice, type AppLocale } from '@shared/i18n/runtime'
import type { ViewSlotProps } from '../App'
import { ipcErrorText } from '../i18n/ipcErrorText'
import { useAppStore } from '../stores/useAppStore'
import { Badge, type BadgeTone } from '../components/common/Badge'
import { MaskedNumberInput } from '../components/common/MaskedNumberInput'
import { MaskedValue, maskAmountText } from '../components/common/MaskedValue'

export type ShortTermSubTabId = 'sentiment' | 'lhb' | 'auto_orders' | 'paper'

export interface ShortTermTradingViewProps extends Partial<ViewSlotProps> {
  initialSubTab?: ShortTermSubTabId
  initialRuleKind?: AutoOrderRuleKind
}

const ADAPTER_OPTIONS: readonly ExecutionBridgeAdapterId[] = [
  'paper_sim',
  'miniqmt_loopback',
  'futu_opend_loopback',
  'ibkr_tws_loopback',
  'custom_local_bridge'
]

const RULE_KIND_OPTIONS: readonly AutoOrderRuleKind[] = [
  'limit_up_breakout',
  'pullback_buy',
  'stop_profit_loss',
  'manual_conditional'
]

function formatSignedPct(locale: AppLocale, pctValue: number | null | undefined): string {
  if (pctValue === null || pctValue === undefined || !Number.isFinite(pctValue)) return '--'
  const formatted = formatPercent(locale, Math.abs(pctValue) / 100, 2)
  if (pctValue > 0) return `+${formatted}`
  if (pctValue < 0) return `-${formatted}`
  return formatted
}

function formatSignedBps(locale: AppLocale, bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const formatted = formatPercent(locale, Math.abs(bps) / 10_000, 2)
  if (bps > 0) return `+${formatted}`
  if (bps < 0) return `-${formatted}`
  return formatted
}

function formatSignedMoney(locale: AppLocale, minor: number, currency: CurrencyCode): string {
  const formatted = formatMoney(locale, Math.abs(minor), currency)
  if (minor > 0) return `+${formatted}`
  if (minor < 0) return `-${formatted}`
  return formatted
}

function formatYuanAmount(locale: AppLocale, yuan: number | null | undefined, signed = false): string {
  if (yuan === null || yuan === undefined || !Number.isFinite(yuan)) return '--'
  const minor = Math.round(yuan * 100)
  return signed ? formatSignedMoney(locale, minor, 'CNY') : formatMoney(locale, minor, 'CNY')
}

function formatSpotPrice(locale: AppLocale, price: number | null | undefined): string {
  if (price === null || price === undefined || !Number.isFinite(price)) return '--'
  return formatNumber(locale, price, {
    minimumFractionDigits: 2,
    maximumFractionDigits: price >= 100 ? 2 : 3
  })
}

function formatTimestampShort(iso: string | null | undefined): string {
  if (!iso) return '--'
  return iso.replace('T', ' ').slice(0, 19)
}

function pnlColor(value: number | null | undefined): string {
  if (value === null || value === undefined || value === 0) return 'var(--ink-muted)'
  return value > 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
}

function phaseTone(phase: ShortTermEmotionPhase): BadgeTone {
  switch (phase) {
    case 'ice_point':
      return 'accent'
    case 'repair':
      return 'ok'
    case 'fermentation':
      return 'pnl-up'
    case 'climax':
      return 'warn'
    case 'divergence_retreat':
      return 'danger'
    default:
      return 'neutral'
  }
}

function ruleStatusTone(status: AutoOrderRuleStatus): BadgeTone {
  switch (status) {
    case 'active':
      return 'ok'
    case 'triggered':
      return 'accent'
    case 'paused':
      return 'warn'
    case 'cancelled':
    case 'expired':
      return 'neutral'
  }
}

function orderStatusTone(status: ExecutionOrderStatus): BadgeTone {
  switch (status) {
    case 'filled':
      return 'ok'
    case 'pending_confirm':
      return 'warn'
    case 'queued':
    case 'partial':
      return 'accent'
    case 'rejected':
    case 'failed':
      return 'danger'
    case 'cancelled':
      return 'neutral'
  }
}

function auditSeverityTone(severity: ExecutionAuditLogRecord['severity']): BadgeTone {
  if (severity === 'danger') return 'danger'
  if (severity === 'warn') return 'warn'
  return 'neutral'
}

function parsePositiveNumber(raw: string): number | null {
  const cleaned = raw.replace(/,/g, '').trim()
  if (!cleaned) return null
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num <= 0) return null
  return num
}

export function formatDailyLossPctMagnitude(maxDailyLossBps: number | null | undefined): string {
  const bps = typeof maxDailyLossBps === 'number' && Number.isFinite(maxDailyLossBps)
    ? Math.abs(maxDailyLossBps)
    : 300
  return (bps / 100).toFixed(1)
}

export function parseDailyLossPctToNegativeBps(raw: string): number | null {
  const parsed = parsePositiveNumber(raw)
  if (parsed === null) return null
  const clamped = Math.min(50, Math.max(0.1, Math.abs(parsed)))
  return -Math.round(clamped * 100)
}

export function ShortTermTradingView({
  initialSubTab = 'sentiment',
  initialRuleKind = 'limit_up_breakout'
}: ShortTermTradingViewProps) {
  const { t } = useTranslation('shortTerm')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const activeProfile = useAppStore((s) => s.activeProfile)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)

  const shortTermSentiment = useAppStore((s) => s.shortTermSentiment)
  const refreshingShortTermSentiment = useAppStore((s) => s.refreshingShortTermSentiment)
  const autoExecutionState = useAppStore((s) => s.autoExecutionState)
  const evaluatingAutoRules = useAppStore((s) => s.evaluatingAutoRules)

  const loadShortTermSentiment = useAppStore((s) => s.loadShortTermSentiment)
  const refreshShortTermSentiment = useAppStore((s) => s.refreshShortTermSentiment)
  const loadAutoExecutionState = useAppStore((s) => s.loadAutoExecutionState)
  const updateExecutionConfig = useAppStore((s) => s.updateExecutionConfig)
  const toggleExecutionKillSwitch = useAppStore((s) => s.toggleExecutionKillSwitch)
  const upsertAutoOrderRule = useAppStore((s) => s.upsertAutoOrderRule)
  const deleteAutoOrderRule = useAppStore((s) => s.deleteAutoOrderRule)
  const evaluateAutoOrderRules = useAppStore((s) => s.evaluateAutoOrderRules)
  const placeExecutionOrder = useAppStore((s) => s.placeExecutionOrder)
  const confirmExecutionOrder = useAppStore((s) => s.confirmExecutionOrder)
  const cancelExecutionOrder = useAppStore((s) => s.cancelExecutionOrder)
  const resetPaperAccount = useAppStore((s) => s.resetPaperAccount)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const pushToast = useAppStore((s) => s.pushToast)

  const [activeTab, setActiveTab] = useState<ShortTermSubTabId>(initialSubTab)

  // Execution guardrails & loopback bridge draft state
  const config = autoExecutionState?.config ?? null
  const riskStatus = autoExecutionState?.riskStatus ?? null
  const paperAccount = autoExecutionState?.paperAccount ?? null
  const paperPositions = autoExecutionState?.paperPositions ?? []
  const rules = autoExecutionState?.rules ?? []
  const orders = autoExecutionState?.orders ?? []
  const auditLogs = autoExecutionState?.auditLogs ?? []

  const [adapterDraft, setAdapterDraft] = useState<ExecutionBridgeAdapterId>(
    () => config?.adapter ?? 'paper_sim'
  )
  const [endpointDraft, setEndpointDraft] = useState<string>(
    () => config?.loopbackEndpointUrl ?? 'http://127.0.0.1:18888/order'
  )
  const [maxSingleOrderDraft, setMaxSingleOrderDraft] = useState<string>(() =>
    privacyBlur || !config ? '' : String(Math.round(config.maxSingleOrderMinor / 100))
  )
  const [maxDailyOrdersDraft, setMaxDailyOrdersDraft] = useState<string>(() =>
    String(config?.maxDailyOrderCount ?? 20)
  )
  const [maxDailyLossPctDraft, setMaxDailyLossPctDraft] = useState<string>(() =>
    formatDailyLossPctMagnitude(config?.maxDailyLossBps)
  )
  const [requireHumanConfirmDraft, setRequireHumanConfirmDraft] = useState<boolean>(
    () => config?.requireHumanConfirmForLive ?? true
  )
  const [enforceTPlus1Draft, setEnforceTPlus1Draft] = useState<boolean>(
    () => config?.enforceCnTPlus1 ?? true
  )
  const [liveBridgeEnabledDraft, setLiveBridgeEnabledDraft] = useState<boolean>(
    () => config?.liveBridgeEnabled ?? false
  )
  const [savingConfig, setSavingConfig] = useState(false)

  // New conditional auto-order rule form state
  const [ruleSymbol, setRuleSymbol] = useState('')
  const [ruleName, setRuleName] = useState('')
  const [ruleMarket, setRuleMarket] = useState<Market>('CN_A')
  const [ruleSide, setRuleSide] = useState<AutoOrderSide>('buy')
  const [ruleKind, setRuleKind] = useState<AutoOrderRuleKind>(initialRuleKind)
  const [ruleTriggerPrice, setRuleTriggerPrice] = useState('')
  const [ruleStopLossPrice, setRuleStopLossPrice] = useState('')
  const [ruleLimitPrice, setRuleLimitPrice] = useState('')
  const [ruleQtyShares, setRuleQtyShares] = useState('100')
  const [ruleMaxAmount, setRuleMaxAmount] = useState('20000')
  const [ruleMode, setRuleMode] = useState<ExecutionTargetMode>('paper')
  const [submittingRule, setSubmittingRule] = useState(false)

  // Quick paper order form state
  const [paperSymbol, setPaperSymbol] = useState('')
  const [paperName, setPaperName] = useState('')
  const [paperSide, setPaperSide] = useState<AutoOrderSide>('buy')
  const [paperLimitPrice, setPaperLimitPrice] = useState('')
  const [paperQtyShares, setPaperQtyShares] = useState('100')
  const [submittingPaperOrder, setSubmittingPaperOrder] = useState(false)
  const [resettingPaper, setResettingPaper] = useState(false)

  // Auto-load short-term sentiment and auto-execution state on mount
  useEffect(() => {
    void loadShortTermSentiment()
    void loadAutoExecutionState()
  }, [loadShortTermSentiment, loadAutoExecutionState])

  // Sync guardrails form drafts when persisted config updates
  useEffect(() => {
    if (!config) return
    setAdapterDraft(config.adapter)
    setEndpointDraft(config.loopbackEndpointUrl)
    setMaxSingleOrderDraft(privacyBlur ? '' : String(Math.round(config.maxSingleOrderMinor / 100)))
    setMaxDailyOrdersDraft(String(config.maxDailyOrderCount))
    setMaxDailyLossPctDraft(formatDailyLossPctMagnitude(config.maxDailyLossBps))
    setRequireHumanConfirmDraft(config.requireHumanConfirmForLive)
    setEnforceTPlus1Draft(config.enforceCnTPlus1)
    setLiveBridgeEnabledDraft(config.liveBridgeEnabled)
  }, [config, privacyBlur])

  const isDemoProfile = activeProfile === 'demo'
  const liveDispatchDisabledReason = riskStatus?.liveDispatchDisabledReason ?? null
  const isLivePreviewOnly = Boolean(liveDispatchDisabledReason)
  const showLivePreviewBanner = isLivePreviewOnly || isDemoProfile

  useEffect(() => {
    if (isDemoProfile && ruleMode === 'live_bridge') {
      setRuleMode('paper')
    }
  }, [isDemoProfile, ruleMode])

  const killSwitchActive = Boolean(
    riskStatus?.killSwitchActive ?? config?.emergencyKillSwitch ?? false
  )
  const savedLiveBridgeEnabled = Boolean(config?.liveBridgeEnabled ?? false)
  const liveBridgeEnabled = savedLiveBridgeEnabled

  const hasUnsavedConfigDraft = useMemo(() => {
    if (!config) return false
    const savedLoss = formatDailyLossPctMagnitude(config.maxDailyLossBps)
    const savedSingle = String(Math.round(config.maxSingleOrderMinor / 100))
    return (
      adapterDraft !== config.adapter ||
      endpointDraft.trim() !== config.loopbackEndpointUrl ||
      (!privacyBlur &&
        maxSingleOrderDraft.trim() !== '' &&
        maxSingleOrderDraft.replace(/,/g, '').trim() !== savedSingle) ||
      maxDailyOrdersDraft.trim() !== String(config.maxDailyOrderCount) ||
      maxDailyLossPctDraft.trim() !== savedLoss ||
      requireHumanConfirmDraft !== config.requireHumanConfirmForLive ||
      enforceTPlus1Draft !== config.enforceCnTPlus1 ||
      (!isDemoProfile && liveBridgeEnabledDraft !== config.liveBridgeEnabled)
    )
  }, [
    adapterDraft,
    config,
    endpointDraft,
    enforceTPlus1Draft,
    isDemoProfile,
    liveBridgeEnabledDraft,
    maxDailyLossPctDraft,
    maxDailyOrdersDraft,
    maxSingleOrderDraft,
    privacyBlur,
    requireHumanConfirmDraft
  ])

  const pendingConfirmOrders = useMemo(
    () =>
      autoExecutionState?.pendingConfirmOrders ??
      orders.filter((o) => o.status === 'pending_confirm'),
    [autoExecutionState?.pendingConfirmOrders, orders]
  )

  const sortedBoardLadder = useMemo(() => {
    if (!shortTermSentiment) return []
    return [...shortTermSentiment.boardLadder].sort((a, b) => b.boards - a.boards)
  }, [shortTermSentiment])

  const phaseLabel = (phase: ShortTermEmotionPhase): string => {
    switch (phase) {
      case 'ice_point':
        return t('phaseIcePoint')
      case 'repair':
        return t('phaseRepair')
      case 'fermentation':
        return t('phaseFermentation')
      case 'climax':
        return t('phaseClimax')
      case 'divergence_retreat':
        return t('phaseRetreat')
      default:
        return t('phaseInsufficient')
    }
  }

  const adapterLabel = (adapter: ExecutionBridgeAdapterId): string => {
    switch (adapter) {
      case 'miniqmt_loopback':
        return t('adapterMiniQmt')
      case 'futu_opend_loopback':
        return t('adapterFutu')
      case 'ibkr_tws_loopback':
        return t('adapterIbkr')
      case 'custom_local_bridge':
        return t('adapterCustom')
      default:
        return t('adapterPaper')
    }
  }

  const ruleKindLabel = (kind: AutoOrderRuleKind): string => {
    switch (kind) {
      case 'limit_up_breakout':
        return t('ruleLimitUpBreakout')
      case 'pullback_buy':
        return t('rulePullbackBuy')
      case 'stop_profit_loss':
        return t('ruleStopProfitLoss')
      default:
        return t('ruleManualConditional')
    }
  }

  const handleOpenDossier = (symbol: string, market: Market) => {
    void openInstrumentDossier({
      assetId: null,
      symbol,
      market,
      currency: market === 'HK' ? 'HKD' : market === 'US' ? 'USD' : 'CNY'
    })
  }

  const handleCreateOrderFromStock = (stock: {
    symbol: string
    name: string
    market: Market
    price: number | null
  }) => {
    setRuleSymbol(stock.symbol)
    setRuleName(stock.name)
    setRuleMarket(stock.market)
    setRuleSide('buy')
    if (stock.price !== null && Number.isFinite(stock.price) && stock.price > 0) {
      const priceText = stock.price.toFixed(2)
      setRuleTriggerPrice(priceText)
      setRuleLimitPrice(priceText)
    }
    setActiveTab('auto_orders')
  }

  const handleToggleKillSwitch = async () => {
    const res = await toggleExecutionKillSwitch({ active: !killSwitchActive })
    if (res && !res.ok) {
      pushToast({ tone: 'danger', title: ipcErrorText(res.error, locale) })
    }
  }

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault()
    setSavingConfig(true)
    try {
      const parsedSingle = parsePositiveNumber(maxSingleOrderDraft)
      const parsedDailyOrders = parsePositiveNumber(maxDailyOrdersDraft)
      const negativeDailyLossBps = parseDailyLossPctToNegativeBps(maxDailyLossPctDraft)
      const maxSingleOrderMinor =
        parsedSingle !== null
          ? toMinorUnits(parsedSingle, 'CNY')
          : config?.maxSingleOrderMinor ?? toMinorUnits(50_000, 'CNY')

      const res = await updateExecutionConfig({
        adapter: adapterDraft,
        loopbackEndpointUrl: endpointDraft.trim(),
        maxSingleOrderMinor,
        maxDailyOrderCount:
          parsedDailyOrders !== null
            ? Math.min(200, Math.max(1, Math.round(parsedDailyOrders)))
            : undefined,
        maxDailyLossBps: negativeDailyLossBps ?? undefined,
        requireHumanConfirmForLive: requireHumanConfirmDraft,
        enforceCnTPlus1: enforceTPlus1Draft,
        liveBridgeEnabled: isDemoProfile ? false : liveBridgeEnabledDraft
      })
      if (res?.ok) {
        pushToast({ tone: 'ok', title: t('configSaved') })
      } else if (res && !res.ok) {
        pushToast({ tone: 'danger', title: ipcErrorText(res.error, locale) })
      }
    } finally {
      setSavingConfig(false)
    }
  }

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanSymbol = ruleSymbol.trim().toUpperCase()
    const qty = parsePositiveNumber(ruleQtyShares)
    const maxAmt = parsePositiveNumber(ruleMaxAmount)
    const triggerPrice = parsePositiveNumber(ruleTriggerPrice)
    const stopLossPrice =
      ruleKind === 'stop_profit_loss' ? parsePositiveNumber(ruleStopLossPrice) : null
    const limitPrice = parsePositiveNumber(ruleLimitPrice)
    if (!cleanSymbol || qty === null || maxAmt === null) return
    const effectiveMode: ExecutionTargetMode = isDemoProfile ? 'paper' : ruleMode

    setSubmittingRule(true)
    try {
      const res = await upsertAutoOrderRule({
        symbol: cleanSymbol,
        market: ruleMarket,
        name: ruleName.trim() || cleanSymbol,
        side: ruleSide,
        ruleKind,
        triggerPriceScaled: triggerPrice !== null ? toScaledPrice(triggerPrice) : null,
        stopLossPriceScaled: stopLossPrice !== null ? toScaledPrice(stopLossPrice) : null,
        limitPriceScaled: limitPrice !== null ? toScaledPrice(limitPrice) : null,
        quantityShares: Math.max(1, Math.round(qty)),
        maxAmountMinor: toMinorUnits(maxAmt, 'CNY'),
        executionMode: effectiveMode,
        requireHumanConfirm: effectiveMode === 'live_bridge' ? true : undefined
      })
      if (res && !res.ok) {
        pushToast({ tone: 'danger', title: ipcErrorText(res.error, locale) })
      }
    } finally {
      setSubmittingRule(false)
    }
  }

  const handleEvaluateRules = async () => {
    const quotesBySymbol: Record<
      string,
      { priceScaled: number; changePctBps?: number; isLimitUp?: boolean }
    > = {}
    if (shortTermSentiment) {
      for (const tier of shortTermSentiment.boardLadder) {
        for (const stock of tier.stocks) {
          if (stock.latestPrice !== null && stock.latestPrice > 0) {
            quotesBySymbol[stock.symbol.toUpperCase()] = {
              priceScaled: toScaledPrice(stock.latestPrice),
              changePctBps: Math.round(stock.changePct * 100),
              isLimitUp: !stock.isBrokenBoard
            }
          }
        }
      }
      for (const stock of shortTermSentiment.brokenBoardList) {
        if (stock.latestPrice !== null && stock.latestPrice > 0) {
          quotesBySymbol[stock.symbol.toUpperCase()] = {
            priceScaled: toScaledPrice(stock.latestPrice),
            changePctBps: Math.round(stock.changePct * 100),
            isLimitUp: false
          }
        }
      }
    }
    const res = await evaluateAutoOrderRules({
      quotesBySymbol,
      tradeDate: shortTermSentiment?.tradeDate
    })
    if (res && !res.ok) {
      pushToast({ tone: 'danger', title: ipcErrorText(res.error, locale) })
    }
  }

  const handleSubmitPaperOrder = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanSymbol = paperSymbol.trim().toUpperCase()
    const limitPrice = parsePositiveNumber(paperLimitPrice)
    const qty = parsePositiveNumber(paperQtyShares)
    if (!cleanSymbol || limitPrice === null || qty === null) return

    setSubmittingPaperOrder(true)
    try {
      const res = await placeExecutionOrder({
        symbol: cleanSymbol,
        market: 'CN_A',
        name: paperName.trim() || cleanSymbol,
        side: paperSide,
        quantityShares: Math.max(1, Math.round(qty)),
        limitPriceScaled: toScaledPrice(limitPrice),
        executionMode: 'paper'
      })
      if (res && !res.ok) {
        pushToast({ tone: 'danger', title: ipcErrorText(res.error, locale) })
      }
    } finally {
      setSubmittingPaperOrder(false)
    }
  }

  const handleResetPaperAccount = async () => {
    setResettingPaper(true)
    try {
      const res = await resetPaperAccount()
      if (res?.ok) {
        pushToast({ tone: 'ok', title: t('paperResetDone') })
      } else if (res && !res.ok) {
        pushToast({ tone: 'danger', title: ipcErrorText(res.error, locale) })
      }
    } finally {
      setResettingPaper(false)
    }
  }

  const tabs: Array<{
    id: ShortTermSubTabId
    label: string
    icon: typeof Flame
    badge?: number
    badgeTone?: BadgeTone
  }> = [
    { id: 'sentiment', label: t('tabSentiment'), icon: Flame },
    {
      id: 'lhb',
      label: t('tabLhb'),
      icon: TrendingUp,
      badge: shortTermSentiment?.dragonTigerList.length || undefined
    },
    {
      id: 'auto_orders',
      label: t('tabAutoOrders'),
      icon: Cpu,
      badge: pendingConfirmOrders.length || rules.length || undefined,
      badgeTone: pendingConfirmOrders.length > 0 ? 'warn' : undefined
    },
    {
      id: 'paper',
      label: t('tabPaper'),
      icon: Wallet,
      badge: paperPositions.length || undefined
    }
  ]

  const activeEmotionPhase: ShortTermEmotionPhase =
    shortTermSentiment?.emotionPhase ?? 'insufficient'
  const paperCurrency: CurrencyCode = paperAccount?.currency ?? 'CNY'

  return (
    <div
      data-testid="short-term-trading-view"
      className="fv-page-container flex flex-col gap-4 px-4 py-5 lg:px-6 2xl:px-8"
    >
      {/* Top Workbench Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Flame size={17} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <h1
              className="m-0 text-[17px] font-semibold tracking-[-0.015em]"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('title')}
            </h1>
            <Badge tone={liveBridgeEnabled ? 'warn' : 'neutral'}>
              {liveBridgeEnabled ? t('liveBridgeOn') : t('liveBridgeOff')}
            </Badge>
          </div>
          <p className="mt-1 mb-0 text-[12.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
            {t('subtitle')}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="header-kill-switch-pill"
            onClick={() => setActiveTab('auto_orders')}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-medium transition-colors"
            style={{
              backgroundColor: killSwitchActive
                ? 'var(--status-danger-soft)'
                : 'var(--status-ok-soft)',
              borderColor: killSwitchActive
                ? 'var(--status-danger-border)'
                : 'var(--status-ok-border)',
              color: killSwitchActive ? 'var(--status-danger)' : 'var(--status-ok)'
            }}
          >
            {killSwitchActive ? (
              <OctagonAlert size={13.5} strokeWidth={1.9} />
            ) : (
              <ShieldCheck size={13.5} strokeWidth={1.9} />
            )}
            <span className="max-w-[260px] truncate">
              {killSwitchActive ? t('killSwitchActive') : t('killSwitchIdle')}
            </span>
          </button>

          <button
            type="button"
            disabled={refreshingShortTermSentiment}
            data-testid="refresh-sentiment-btn"
            onClick={() => void refreshShortTermSentiment()}
            className="fv-btn fv-btn-primary"
          >
            <RefreshCw
              size={13.5}
              strokeWidth={1.85}
              className={refreshingShortTermSentiment ? 'fv-spin' : ''}
            />
            <span>
              {refreshingShortTermSentiment ? t('refreshingSentiment') : t('refreshSentiment')}
            </span>
          </button>
        </div>
      </div>

      {/* Physical Isolation Notice Banner */}
      <div
        data-testid="short-term-isolation-banner"
        className="flex items-start gap-2.5 rounded-[8px] border px-3.5 py-2.5 text-[12px] leading-relaxed"
        style={{
          backgroundColor: 'var(--accent-soft)',
          borderColor: 'var(--accent-border)',
          color: 'var(--ink-primary)'
        }}
      >
        <ShieldAlert
          size={15}
          strokeWidth={1.85}
          className="mt-0.5 shrink-0"
          style={{ color: 'var(--accent)' }}
        />
        <span>{t('isolationBanner')}</span>
      </div>

      {/* Scheme A: Read-Only Live Preview / Demo Live-Block Banner */}
      {showLivePreviewBanner ? (
        <div
          role="status"
          data-testid="live-preview-only-banner"
          className="flex items-start gap-2.5 rounded-[8px] border px-3.5 py-2.5 text-[12px] leading-relaxed"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <AlertTriangle
            size={15}
            strokeWidth={1.9}
            className="mt-0.5 shrink-0"
            style={{ color: 'var(--status-warn)' }}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="warn">{t('livePreviewOnlyBadge')}</Badge>
            </div>
            <span style={{ color: 'var(--ink-primary)' }}>
              {isDemoProfile ? t('demoLiveBlockedNotice') : t('livePreviewOnlyBanner')}
            </span>
            {isDemoProfile && isLivePreviewOnly ? (
              <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {t('livePreviewOnlyBanner')}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Offline Fallback Notice */}
      {shortTermSentiment?.offlineFallback ? (
        <div
          data-testid="short-term-offline-banner"
          className="flex items-center gap-2 rounded-[8px] border px-3.5 py-2 text-[12px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--status-warn)'
          }}
        >
          <WifiOff size={14} strokeWidth={1.85} className="shrink-0" />
          <span>{t('offlineNotice')}</span>
        </div>
      ) : null}

      {/* Partial Upstream Source Failure Warning Banner */}
      {shortTermSentiment?.partialSourceFailure === true ||
      shortTermSentiment?.dataQuality?.status === 'partial' ? (
        <div
          role="status"
          data-testid="shortterm-partial-warning"
          className="flex items-center gap-2 rounded-[8px] border px-3.5 py-2 text-[12px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--status-warn)'
          }}
        >
          <AlertTriangle size={14} strokeWidth={1.9} className="shrink-0" />
          <span>{t('partialDataWarning')}</span>
        </div>
      ) : null}

      {/* 4-Tab N1 Matte Segmented Navigation Bar */}
      <div className="flex items-center overflow-x-auto">
        <div
          role="tablist"
          aria-label={t('title')}
          className="fv-segmented"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-st-tab={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className="fv-segmented-btn !h-7 !px-3"
              >
                <Icon
                  size={13.5}
                  strokeWidth={active ? 2 : 1.75}
                  style={{ color: active ? 'var(--accent)' : 'var(--ink-muted)' }}
                />
                <span>{tab.label}</span>
                {tab.badge ? (
                  <Badge tone={tab.badgeTone ?? (active ? 'accent' : 'neutral')}>
                    {tab.badge}
                  </Badge>
                ) : null}
              </button>
            )
          })}
        </div>
      </div>

      {/* SUB-TAB 1: Emotion Cycle & Limit-Up Ladder */}
      {activeTab === 'sentiment' ? (
        <div className="flex flex-col gap-4" data-testid="st-panel-sentiment">
          {/* 5-Phase Emotion Cycle Header + 5-KPI Strip */}
          <section className="fv-panel overflow-hidden !p-0">
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)'
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Activity size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span data-testid="emotion-phase-badge" data-emotion-phase={activeEmotionPhase}>
                  <Badge tone={phaseTone(activeEmotionPhase)}>
                    {phaseLabel(activeEmotionPhase)}
                  </Badge>
                </span>
                <span
                  className="font-mono text-[12.5px] font-semibold tabular-nums"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('emotionScore', { score: shortTermSentiment?.emotionScore ?? 0 })}
                </span>
              </div>

              {shortTermSentiment ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                  <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    {formatDate(locale, shortTermSentiment.tradeDate)}
                  </span>
                  <Badge tone="neutral">
                    {t('entryDialogs:dossier.quoteSource', { source: shortTermSentiment.source })}
                  </Badge>
                </div>
              ) : null}
            </div>

            <div
              data-testid="sentiment-kpi-strip"
              className="grid grid-cols-2 gap-px sm:grid-cols-3 lg:grid-cols-5"
              style={{ backgroundColor: 'var(--border-hairline)' }}
            >
              <div className="px-4 py-3" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('kpiLimitUp')}
                </div>
                <div
                  className="mt-1 font-mono text-[18px] font-semibold tabular-nums"
                  style={{ color: 'var(--pnl-up)' }}
                >
                  {shortTermSentiment ? formatNumber(locale, shortTermSentiment.limitUpCount) : '--'}
                </div>
              </div>

              <div className="px-4 py-3" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('kpiBroken')}
                </div>
                <div
                  className="mt-1 font-mono text-[18px] font-semibold tabular-nums"
                  style={{ color: 'var(--status-warn)' }}
                >
                  {shortTermSentiment
                    ? formatNumber(locale, shortTermSentiment.brokenBoardCount)
                    : '--'}
                </div>
              </div>

              <div className="px-4 py-3" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('kpiLimitDown')}
                </div>
                <div
                  className="mt-1 font-mono text-[18px] font-semibold tabular-nums"
                  style={{ color: 'var(--pnl-down)' }}
                >
                  {shortTermSentiment
                    ? formatNumber(locale, shortTermSentiment.limitDownCount)
                    : '--'}
                </div>
              </div>

              <div className="px-4 py-3" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('kpiSealRate')}
                </div>
                <div
                  className="mt-1 font-mono text-[18px] font-semibold tabular-nums"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {shortTermSentiment?.sealRatePct !== null &&
                  shortTermSentiment?.sealRatePct !== undefined
                    ? formatPercent(locale, shortTermSentiment.sealRatePct / 100, 1)
                    : '--'}
                </div>
              </div>

              <div className="px-4 py-3" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('kpiMaxBoards')}
                </div>
                <div
                  className="mt-1 font-mono text-[18px] font-semibold tabular-nums"
                  style={{ color: 'var(--accent)' }}
                >
                  {shortTermSentiment
                    ? t('boardsUnit', { n: shortTermSentiment.maxConsecutiveBoards })
                    : '--'}
                </div>
              </div>
            </div>

            {shortTermSentiment?.riskDisciplineNote ? (
              <div
                className="border-t px-4 py-2 text-[12px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)'
                }}
              >
                {shortTermSentiment.riskDisciplineNote}
              </div>
            ) : null}
          </section>

          {/* Space Dragon Leader + Top Themes Row */}
          {(shortTermSentiment?.spaceDragon || (shortTermSentiment?.topThemes.length ?? 0) > 0) ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {shortTermSentiment?.spaceDragon ? (
                <section
                  data-testid="space-dragon-card"
                  className="fv-panel flex flex-col justify-between gap-3 p-4"
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className="text-[11.5px] font-semibold uppercase tracking-[0.03em]"
                        style={{ color: 'var(--accent)' }}
                      >
                        {t('spaceDragonLabel')}
                      </span>
                      <Badge tone="pnl-up">
                        {t('boardsUnit', { n: shortTermSentiment.spaceDragon.consecutiveBoards })}
                      </Badge>
                    </div>

                    <div className="mt-2 flex flex-wrap items-baseline gap-2">
                      <span
                        className="font-mono text-[15px] font-semibold tabular-nums"
                        style={{ color: 'var(--accent)' }}
                      >
                        {shortTermSentiment.spaceDragon.symbol}
                      </span>
                      <span
                        className="text-[15px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {shortTermSentiment.spaceDragon.name}
                      </span>
                      <span
                        className="font-mono text-[13px] font-semibold tabular-nums"
                        style={{ color: pnlColor(shortTermSentiment.spaceDragon.changePct) }}
                      >
                        {formatSignedPct(locale, shortTermSentiment.spaceDragon.changePct)}
                      </span>
                      {shortTermSentiment.spaceDragon.latestPrice !== null ? (
                        <span
                          className="font-mono text-[13px] tabular-nums"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          <MaskedValue
                            value={formatSpotPrice(
                              locale,
                              shortTermSentiment.spaceDragon.latestPrice
                            )}
                          />
                        </span>
                      ) : null}
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {shortTermSentiment.spaceDragon.industryOrTheme ? (
                        <Badge tone="accent">
                          {shortTermSentiment.spaceDragon.industryOrTheme}
                        </Badge>
                      ) : null}
                      {shortTermSentiment.spaceDragon.firstSealTime ? (
                        <Badge tone="neutral">
                          {shortTermSentiment.spaceDragon.firstSealTime}
                        </Badge>
                      ) : null}
                      {shortTermSentiment.spaceDragon.reopenCount > 0 ? (
                        <Badge tone="warn">
                          {t('reopenCount', { n: shortTermSentiment.spaceDragon.reopenCount })}
                        </Badge>
                      ) : null}
                      {shortTermSentiment.spaceDragon.sealedAmountYuan !== null ? (
                        <Badge tone="neutral">
                          <MaskedValue
                            value={formatYuanAmount(
                              locale,
                              shortTermSentiment.spaceDragon.sealedAmountYuan
                            )}
                          />
                        </Badge>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        handleOpenDossier(
                          shortTermSentiment.spaceDragon!.symbol,
                          shortTermSentiment.spaceDragon!.market
                        )
                      }
                      className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                    >
                      <ArrowUpRight size={12.5} strokeWidth={1.85} />
                      <span>{t('openDossier')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleCreateOrderFromStock({
                          symbol: shortTermSentiment.spaceDragon!.symbol,
                          name: shortTermSentiment.spaceDragon!.name,
                          market: shortTermSentiment.spaceDragon!.market,
                          price: shortTermSentiment.spaceDragon!.latestPrice
                        })
                      }
                      className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                    >
                      <Plus size={12.5} strokeWidth={1.9} />
                      <span>{t('createOrderFromStock')}</span>
                    </button>
                  </div>
                </section>
              ) : null}

              {shortTermSentiment && shortTermSentiment.topThemes.length > 0 ? (
                <section data-testid="top-themes-card" className="fv-panel p-4">
                  <div
                    className="mb-2.5 text-[12px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('topThemesTitle')}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {shortTermSentiment.topThemes.map((theme) => (
                      <div
                        key={theme.theme}
                        className="flex items-center gap-2 rounded-[6px] border px-2.5 py-1.5 text-[12px]"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-subtle)'
                        }}
                      >
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {theme.theme}
                        </span>
                        <Badge tone="accent">{theme.limitUpCount}</Badge>
                        <Badge tone="pnl-up">{t('boardsUnit', { n: theme.maxBoards })}</Badge>
                        <span
                          className="font-mono text-[11px] tabular-nums"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {theme.leaderSymbol} {theme.leaderName}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          ) : null}

          {/* Consecutive Board Ladder */}
          <section data-testid="board-ladder-section" className="fv-panel overflow-hidden !p-0">
            <div
              className="flex items-center justify-between border-b px-4 py-2.5"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)'
              }}
            >
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('tabSentiment')}
              </span>
              {shortTermSentiment ? (
                <Badge tone="neutral">{shortTermSentiment.limitUpCount}</Badge>
              ) : null}
            </div>

            {sortedBoardLadder.length === 0 ? (
              <div
                className="px-6 py-10 text-center text-[12.5px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {t('ladderEmpty')}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {sortedBoardLadder.map((tier) => (
                  <div
                    key={`tier-${tier.boards}`}
                    data-board-tier={tier.boards}
                    className="px-4 py-3"
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <Badge tone={tier.boards >= 3 ? 'pnl-up' : 'accent'}>
                        {t('boardTierTitle', { boards: tier.boards, count: tier.count })}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
                      {tier.stocks.map((stock: LimitUpStockItem) => (
                        <div
                          key={`${tier.boards}-${stock.symbol}`}
                          className="flex flex-col justify-between gap-2 rounded-[6px] border px-3 py-2.5"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-canvas)'
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className="font-mono text-[12.5px] font-semibold tabular-nums"
                                  style={{ color: 'var(--accent)' }}
                                >
                                  {stock.symbol}
                                </span>
                                <span
                                  className="truncate text-[12.5px] font-semibold"
                                  style={{ color: 'var(--ink-primary)' }}
                                >
                                  {stock.name}
                                </span>
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                                {stock.industryOrTheme ? (
                                  <Badge tone="neutral">{stock.industryOrTheme}</Badge>
                                ) : null}
                                {stock.firstSealTime ? (
                                  <span
                                    className="font-mono tabular-nums"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    {stock.firstSealTime}
                                  </span>
                                ) : null}
                                {stock.reopenCount > 0 ? (
                                  <Badge tone="warn">
                                    {t('reopenCount', { n: stock.reopenCount })}
                                  </Badge>
                                ) : null}
                              </div>
                            </div>

                            <div className="shrink-0 text-right font-mono tabular-nums">
                              <div
                                className="text-[12.5px] font-semibold"
                                style={{ color: pnlColor(stock.changePct) }}
                              >
                                {formatSignedPct(locale, stock.changePct)}
                              </div>
                              {stock.latestPrice !== null ? (
                                <div className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                                  <MaskedValue value={formatSpotPrice(locale, stock.latestPrice)} />
                                </div>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                            {stock.sealedAmountYuan !== null ? (
                              <span
                                className="font-mono text-[11px] tabular-nums"
                                style={{ color: 'var(--ink-muted)' }}
                              >
                                <MaskedValue
                                  value={formatYuanAmount(locale, stock.sealedAmountYuan)}
                                />
                              </span>
                            ) : (
                              <span />
                            )}

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                data-testid={`ladder-dossier-${stock.symbol}`}
                                onClick={() => handleOpenDossier(stock.symbol, stock.market)}
                                className="fv-btn !h-6 !px-2 !text-[11px]"
                              >
                                <ArrowUpRight size={11.5} strokeWidth={1.85} />
                                <span>{t('openDossier')}</span>
                              </button>
                              <button
                                type="button"
                                data-testid={`ladder-order-${stock.symbol}`}
                                onClick={() =>
                                  handleCreateOrderFromStock({
                                    symbol: stock.symbol,
                                    name: stock.name,
                                    market: stock.market,
                                    price: stock.latestPrice
                                  })
                                }
                                className="fv-btn fv-btn-primary !h-6 !px-2 !text-[11px]"
                              >
                                <Plus size={11.5} strokeWidth={1.9} />
                                <span>{t('createOrderFromStock')}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Broken-Board Watchlist */}
          {shortTermSentiment && shortTermSentiment.brokenBoardList.length > 0 ? (
            <section data-testid="broken-board-section" className="fv-panel overflow-hidden !p-0">
              <div
                className="flex items-center justify-between border-b px-4 py-2.5"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-chrome)'
                }}
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle size={14} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
                  <span
                    className="text-[12.5px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('brokenBoardList', { count: shortTermSentiment.brokenBoardList.length })}
                  </span>
                </div>
              </div>

              <div>
                {shortTermSentiment.brokenBoardList.map((stock) => (
                  <div
                    key={`broken-${stock.symbol}`}
                    className="fv-table-row flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="font-mono font-semibold tabular-nums"
                        style={{ color: 'var(--accent)' }}
                      >
                        {stock.symbol}
                      </span>
                      <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {stock.name}
                      </span>
                      <span
                        className="font-mono font-semibold tabular-nums"
                        style={{ color: pnlColor(stock.changePct) }}
                      >
                        {formatSignedPct(locale, stock.changePct)}
                      </span>
                      {stock.latestPrice !== null ? (
                        <span
                          className="font-mono tabular-nums"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          <MaskedValue value={formatSpotPrice(locale, stock.latestPrice)} />
                        </span>
                      ) : null}
                      {stock.industryOrTheme ? (
                        <Badge tone="neutral">{stock.industryOrTheme}</Badge>
                      ) : null}
                      <Badge tone="warn">{t('reopenCount', { n: stock.reopenCount })}</Badge>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleOpenDossier(stock.symbol, stock.market)}
                        className="fv-btn !h-6 !px-2 !text-[11px]"
                      >
                        <ArrowUpRight size={11.5} strokeWidth={1.85} />
                        <span>{t('openDossier')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleCreateOrderFromStock({
                            symbol: stock.symbol,
                            name: stock.name,
                            market: stock.market,
                            price: stock.latestPrice
                          })
                        }
                        className="fv-btn fv-btn-primary !h-6 !px-2 !text-[11px]"
                      >
                        <Plus size={11.5} strokeWidth={1.9} />
                        <span>{t('createOrderFromStock')}</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {/* SUB-TAB 2: Dragon-Tiger List & Hot Money */}
      {activeTab === 'lhb' ? (
        <section
          data-testid="st-panel-lhb"
          className="fv-panel overflow-hidden !p-0"
        >
          <div
            className="flex items-center justify-between border-b px-4 py-2.5"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-chrome)'
            }}
          >
            <div className="flex items-center gap-2">
              <TrendingUp size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('tabLhb')}
              </span>
            </div>
            {shortTermSentiment ? (
              <Badge tone="neutral">{shortTermSentiment.dragonTigerList.length}</Badge>
            ) : null}
          </div>

          {!shortTermSentiment || shortTermSentiment.dragonTigerList.length === 0 ? (
            <div
              className="px-6 py-10 text-center text-[12.5px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              {t('lhbEmpty')}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table data-testid="lhb-table" className="w-full border-collapse text-left text-[12px] tabular-nums">
                <thead>
                  <tr
                    className="border-b text-[11px] font-medium"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--bg-subtle)',
                      color: 'var(--ink-muted)'
                    }}
                  >
                    <th className="px-3.5 py-2">{t('colSymbol')}</th>
                    <th className="px-3 py-2 text-right">{t('colChange')}</th>
                    <th className="px-3 py-2 text-right">{t('colNetBuy')}</th>
                    <th className="px-3 py-2 text-right">{t('colBuySell')}</th>
                    <th className="px-3 py-2">{t('colReason')}</th>
                    <th className="px-3 py-2">{t('colSeats')}</th>
                    <th className="px-3.5 py-2 text-right">{t('entryDialogs:backup.action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {shortTermSentiment.dragonTigerList.map((entry: DragonTigerEntry, idx: number) => (
                    <tr key={`${entry.tradeDate}-${entry.symbol}-${idx}`} className="fv-table-row">
                      <td className="px-3.5 py-2.5 align-top whitespace-nowrap">
                        <div
                          className="font-mono font-semibold tabular-nums"
                          style={{ color: 'var(--accent)' }}
                        >
                          {entry.symbol}
                        </div>
                        <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {entry.name}
                        </div>
                        <div
                          className="font-mono text-[10.5px] tabular-nums"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {formatDate(locale, entry.tradeDate)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right align-top font-mono tabular-nums whitespace-nowrap">
                        <div
                          className="font-semibold"
                          style={{ color: pnlColor(entry.changePct) }}
                        >
                          {formatSignedPct(locale, entry.changePct)}
                        </div>
                        {entry.closePrice !== null ? (
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            <MaskedValue value={formatSpotPrice(locale, entry.closePrice)} />
                          </div>
                        ) : null}
                      </td>
                      <td
                        className="px-3 py-2.5 text-right align-top font-mono font-semibold tabular-nums whitespace-nowrap"
                        style={{ color: pnlColor(entry.netBuyYuan) }}
                      >
                        <MaskedValue value={formatYuanAmount(locale, entry.netBuyYuan, true)} />
                      </td>
                      <td className="px-3 py-2.5 text-right align-top font-mono text-[11.5px] tabular-nums whitespace-nowrap">
                        <div style={{ color: 'var(--pnl-up)' }}>
                          <MaskedValue value={formatYuanAmount(locale, entry.buyAmountYuan)} />
                        </div>
                        <div style={{ color: 'var(--pnl-down)' }}>
                          <MaskedValue value={formatYuanAmount(locale, entry.sellAmountYuan)} />
                        </div>
                      </td>
                      <td
                        className="max-w-[260px] px-3 py-2.5 align-top leading-snug"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {entry.reason}
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <div className="flex flex-wrap gap-1">
                          {entry.seatTags.map((tag) => (
                            <Badge key={tag} tone="accent">
                              {tag}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 text-right align-top whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            data-testid={`lhb-dossier-${entry.symbol}`}
                            onClick={() => handleOpenDossier(entry.symbol, entry.market)}
                            className="fv-btn !h-6 !px-2 !text-[11px]"
                          >
                            <ArrowUpRight size={11.5} strokeWidth={1.85} />
                            <span>{t('openDossier')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleCreateOrderFromStock({
                                symbol: entry.symbol,
                                name: entry.name,
                                market: entry.market,
                                price: entry.closePrice
                              })
                            }
                            className="fv-btn fv-btn-primary !h-6 !px-2 !text-[11px]"
                          >
                            <Plus size={11.5} strokeWidth={1.9} />
                            <span>{t('createOrderFromStock')}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* SUB-TAB 3: Conditional Auto-Orders & Execution Risk Guardrails */}
      {activeTab === 'auto_orders' ? (
        <div className="flex flex-col gap-4" data-testid="st-panel-auto-orders">
          {/* Prominent Emergency Kill-Switch Banner */}
          <section
            data-testid="kill-switch-banner"
            data-kill-switch={killSwitchActive ? 'active' : 'idle'}
            className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border px-4 py-3"
            style={{
              backgroundColor: killSwitchActive
                ? 'var(--status-danger-soft)'
                : 'var(--status-ok-soft)',
              borderColor: killSwitchActive
                ? 'var(--status-danger-border)'
                : 'var(--status-ok-border)'
            }}
          >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              {killSwitchActive ? (
                <OctagonAlert
                  size={18}
                  strokeWidth={2}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-danger)' }}
                />
              ) : (
                <ShieldCheck
                  size={18}
                  strokeWidth={2}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-ok)' }}
                />
              )}
              <div className="min-w-0">
                <div
                  className="text-[13px] font-semibold"
                  style={{
                    color: killSwitchActive ? 'var(--status-danger)' : 'var(--status-ok)'
                  }}
                >
                  {killSwitchActive ? t('killSwitchActive') : t('killSwitchIdle')}
                </div>
                {riskStatus ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] font-mono tabular-nums">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('dailyUsage', {
                        used: riskStatus.dailyOrderCount,
                        max: riskStatus.maxDailyOrderCount,
                        pnl: maskAmountText(
                          formatSignedBps(locale, riskStatus.dailyLossBps),
                          privacyBlur
                        )
                      })}
                    </span>
                    {riskStatus.dailyLossBreakerTripped ? (
                      <Badge tone="danger">{t('dailyBreakerTripped')}</Badge>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>

            <button
              type="button"
              data-testid="toggle-kill-switch-btn"
              onClick={() => void handleToggleKillSwitch()}
              className={`fv-btn shrink-0 ${killSwitchActive ? 'fv-btn-primary' : 'fv-btn-danger'}`}
            >
              {killSwitchActive ? (
                <ShieldCheck size={14} strokeWidth={1.9} />
              ) : (
                <OctagonAlert size={14} strokeWidth={1.9} />
              )}
              <span>{killSwitchActive ? t('releaseKillSwitch') : t('activateKillSwitch')}</span>
            </button>
          </section>

          {/* Pending Manual Confirmation Queue */}
          <section
            data-testid="pending-confirm-queue"
            className="fv-panel overflow-hidden !p-0"
            style={{
              borderColor:
                pendingConfirmOrders.length > 0
                  ? 'var(--status-warn-border)'
                  : 'var(--border-hairline)'
            }}
          >
            <div
              className="flex items-center justify-between border-b px-4 py-2.5"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor:
                  pendingConfirmOrders.length > 0
                    ? 'var(--status-warn-soft)'
                    : 'var(--bg-chrome)'
              }}
            >
              <div className="flex items-center gap-2">
                <ShieldAlert
                  size={14.5}
                  strokeWidth={1.85}
                  style={{
                    color:
                      pendingConfirmOrders.length > 0
                        ? 'var(--status-warn)'
                        : 'var(--ink-muted)'
                  }}
                />
                <span
                  className="text-[12.5px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('pendingConfirmTitle', { count: pendingConfirmOrders.length })}
                </span>
              </div>
            </div>

            {pendingConfirmOrders.length > 0 ? (
              <>
                {privacyBlur ? (
                  <div
                    role="status"
                    data-testid="pending-confirm-privacy-notice"
                    className="flex items-center gap-2 border-b px-4 py-2 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--status-warn-soft)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--status-warn)'
                    }}
                  >
                    <AlertTriangle size={13.5} strokeWidth={1.9} className="shrink-0" />
                    <span>{t('pendingConfirmPrivacyBlocked')}</span>
                  </div>
                ) : null}
                <div>
                  {pendingConfirmOrders.map((order) => (
                    <div
                      key={order.id}
                      data-pending-order-id={order.id}
                      className="fv-table-row flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[12px]"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={order.side === 'buy' ? 'pnl-up' : 'pnl-down'}>
                          {order.side === 'buy' ? t('sideBuy') : t('sideSell')}
                        </Badge>
                        <span
                          className="font-mono font-semibold tabular-nums"
                          style={{ color: 'var(--accent)' }}
                        >
                          {order.symbol}
                        </span>
                        <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {order.name}
                        </span>
                        <Badge tone={order.executionMode === 'live_bridge' ? 'warn' : 'neutral'}>
                          {order.executionMode === 'live_bridge'
                            ? t('modeLiveBridge')
                            : t('modePaper')}
                        </Badge>
                        <span className="font-mono tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                          <MaskedValue value={formatNumber(locale, order.requestedQtyShares)} />
                          {' @ '}
                          <MaskedValue
                            value={formatPrice(locale, order.limitPriceScaled, 'CNY', 2)}
                          />
                          {' · '}
                          <MaskedValue
                            value={formatMoney(locale, order.grossAmountMinor, 'CNY')}
                          />
                        </span>
                        {order.riskDecisionReason ? (
                          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                            <MaskedValue value={order.riskDecisionReason} />
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={privacyBlur}
                          title={privacyBlur ? t('pendingConfirmPrivacyBlocked') : undefined}
                          data-testid={`approve-order-btn-${order.id}`}
                          onClick={() => {
                            if (privacyBlur) return
                            void confirmExecutionOrder({ orderId: order.id, approve: true })
                          }}
                          className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                        >
                          <Check size={13} strokeWidth={2} />
                          <span>{t('approveOrder')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={privacyBlur}
                          title={privacyBlur ? t('pendingConfirmPrivacyBlocked') : undefined}
                          data-testid={`reject-order-btn-${order.id}`}
                          onClick={() => {
                            if (privacyBlur) return
                            void confirmExecutionOrder({ orderId: order.id, approve: false })
                          }}
                          className="fv-btn fv-btn-danger !h-7 !px-2.5 !text-[11.5px]"
                        >
                          <X size={13} strokeWidth={2} />
                          <span>{t('rejectOrder')}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : null}
          </section>

          {/* Risk Guardrails & Loopback Bridge Config + Create Conditional Rule Form */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {/* Risk Guardrails & Loopback Bridge Config Card */}
            <form
              data-testid="execution-config-card"
              onSubmit={(e) => void handleSaveConfig(e)}
              className="fv-panel flex flex-col gap-3 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <h2
                    className="m-0 text-[13px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('bridgeConfigTitle')}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {hasUnsavedConfigDraft ? (
                    <span data-testid="unsaved-draft-badge">
                      <Badge tone="warn">{t('unsavedDraftBadge')}</Badge>
                    </span>
                  ) : null}
                  {isLivePreviewOnly ? (
                    <Badge tone="warn">{t('livePreviewOnlyBadge')}</Badge>
                  ) : null}
                  <span data-testid="saved-live-bridge-badge">
                    <Badge tone={savedLiveBridgeEnabled ? 'warn' : 'neutral'}>
                      {savedLiveBridgeEnabled ? t('liveBridgeOn') : t('liveBridgeOff')}
                    </Badge>
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('adapterLabel')}
                  </span>
                  <select
                    value={adapterDraft}
                    onChange={(e) => setAdapterDraft(e.target.value as ExecutionBridgeAdapterId)}
                    className="fv-select w-full"
                  >
                    {ADAPTER_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {adapterLabel(opt)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('endpointLabel')}
                  </span>
                  <input
                    type="text"
                    value={endpointDraft}
                    onChange={(e) => setEndpointDraft(e.target.value)}
                    placeholder="http://127.0.0.1:18888/order"
                    className="fv-input w-full font-mono text-[12px]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <MaskedNumberInput
                  label={t('maxSingleOrder')}
                  value={maxSingleOrderDraft}
                  onChange={setMaxSingleOrderDraft}
                  prefix="CNY"
                  placeholder="50000"
                />

                <label className="flex flex-col gap-1">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('maxDailyOrders')}
                  </span>
                  <input
                    type="number"
                    data-testid="config-max-daily-orders-input"
                    min={1}
                    max={200}
                    value={maxDailyOrdersDraft}
                    onChange={(e) => setMaxDailyOrdersDraft(e.target.value)}
                    className="fv-input w-full font-mono tabular-nums"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('maxDailyLoss')}
                  </span>
                  <input
                    type="number"
                    data-testid="config-max-daily-loss-input"
                    min={0.1}
                    max={50}
                    step={0.1}
                    value={maxDailyLossPctDraft}
                    onChange={(e) => setMaxDailyLossPctDraft(e.target.value)}
                    className="fv-input w-full font-mono tabular-nums"
                  />
                </label>
              </div>

              <div className="flex flex-col gap-2 pt-1 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    checked={requireHumanConfirmDraft}
                    onChange={(e) => setRequireHumanConfirmDraft(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>{t('requireHumanConfirm')}</span>
                </label>

                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    checked={enforceTPlus1Draft}
                    onChange={(e) => setEnforceTPlus1Draft(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>{t('enforceTPlus1')}</span>
                </label>

                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    data-testid="config-live-bridge-checkbox"
                    disabled={isDemoProfile}
                    checked={isDemoProfile ? false : liveBridgeEnabledDraft}
                    onChange={(e) => setLiveBridgeEnabledDraft(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>{t('enableLiveBridgeCheck')}</span>
                </label>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={savingConfig}
                  data-testid="save-execution-config-btn"
                  className="fv-btn fv-btn-primary"
                >
                  <Save size={13.5} strokeWidth={1.85} />
                  <span>{savingConfig ? t('savingConfig') : t('saveConfig')}</span>
                </button>
              </div>
            </form>

            {/* Create Conditional Auto-Order Rule Form */}
            <form
              data-testid="new-rule-form"
              onSubmit={(e) => void handleAddRule(e)}
              className="fv-panel flex flex-col gap-3 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cpu size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <h2
                    className="m-0 text-[13px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {t('newRuleTitle')}
                  </h2>
                </div>

                <button
                  type="button"
                  disabled={evaluatingAutoRules || killSwitchActive}
                  data-testid="evaluate-rules-btn"
                  onClick={() => void handleEvaluateRules()}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                >
                  <Play size={12.5} strokeWidth={1.9} />
                  <span>{evaluatingAutoRules ? t('evaluatingRules') : t('evaluateRulesBtn')}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('colSymbol')}
                  </span>
                  <input
                    type="text"
                    required
                    value={ruleSymbol}
                    onChange={(e) => setRuleSymbol(e.target.value)}
                    placeholder="300750"
                    className="fv-input w-full font-mono uppercase"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('csvImport:field.name')}
                  </span>
                  <input
                    type="text"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    className="fv-input w-full"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('sideBuy')} / {t('sideSell')}
                  </span>
                  <select
                    value={ruleSide}
                    onChange={(e) => setRuleSide(e.target.value as AutoOrderSide)}
                    className="fv-select w-full"
                  >
                    <option value="buy">{t('sideBuy')}</option>
                    <option value="sell">{t('sideSell')}</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('ruleKindLabel')}
                  </span>
                  <select
                    value={ruleKind}
                    onChange={(e) => setRuleKind(e.target.value as AutoOrderRuleKind)}
                    className="fv-select w-full"
                  >
                    {RULE_KIND_OPTIONS.map((kind) => (
                      <option key={kind} value={kind}>
                        {ruleKindLabel(kind)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('entryDialogs:backup.type')}
                  </span>
                  <select
                    value={isDemoProfile ? 'paper' : ruleMode}
                    onChange={(e) => setRuleMode(e.target.value as ExecutionTargetMode)}
                    className="fv-select w-full"
                  >
                    <option value="paper">{t('modePaper')}</option>
                    <option value="live_bridge" disabled={isDemoProfile}>
                      {t('modeLiveBridge')}
                    </option>
                  </select>
                </label>
              </div>

              <div
                className={`grid grid-cols-2 gap-3 ${
                  ruleKind === 'stop_profit_loss' ? 'sm:grid-cols-5' : 'sm:grid-cols-4'
                }`}
              >
                <MaskedNumberInput
                  label={
                    ruleKind === 'stop_profit_loss'
                      ? t('takeProfitPriceLabel')
                      : t('triggerPriceLabel')
                  }
                  value={ruleTriggerPrice}
                  onChange={setRuleTriggerPrice}
                  placeholder="0.00"
                />
                {ruleKind === 'stop_profit_loss' ? (
                  <div data-testid="rule-stop-loss-field">
                    <MaskedNumberInput
                      id="rule-stop-loss-price"
                      label={t('stopLossPriceLabel')}
                      value={ruleStopLossPrice}
                      onChange={setRuleStopLossPrice}
                      placeholder="0.00"
                    />
                  </div>
                ) : null}
                <MaskedNumberInput
                  label={t('limitPriceLabel')}
                  value={ruleLimitPrice}
                  onChange={setRuleLimitPrice}
                  placeholder="0.00"
                />
                <MaskedNumberInput
                  label={t('qtySharesLabel')}
                  value={ruleQtyShares}
                  onChange={setRuleQtyShares}
                  placeholder="100"
                />
                <MaskedNumberInput
                  label={t('maxAmountLabel')}
                  value={ruleMaxAmount}
                  onChange={setRuleMaxAmount}
                  placeholder="20000"
                />
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={submittingRule}
                  data-testid="add-rule-btn"
                  className="fv-btn fv-btn-primary"
                >
                  <Plus size={13.5} strokeWidth={1.9} />
                  <span>{t('addRuleBtn')}</span>
                </button>
              </div>
            </form>
          </div>

          {/* Active Rules Table */}
          <section data-testid="auto-rules-table" className="fv-panel overflow-hidden !p-0">
            <div
              className="flex items-center justify-between border-b px-4 py-2.5"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)'
              }}
            >
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('activeRulesTitle', { count: rules.length })}
              </span>
            </div>

            {rules.length === 0 ? (
              <div
                className="px-6 py-8 text-center text-[12.5px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {t('noRules')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[12px] tabular-nums">
                  <thead>
                    <tr
                      className="border-b text-[11px] font-medium"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-3.5 py-2">{t('colSymbol')}</th>
                      <th className="px-3 py-2">{t('ruleKindLabel')}</th>
                      <th className="px-3 py-2 text-right">
                        {t('triggerPriceLabel')} / {t('limitPriceLabel')}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {t('qtySharesLabel')} / {t('maxAmountLabel')}
                      </th>
                      <th className="px-3 py-2">{t('entryDialogs:backup.type')}</th>
                      <th className="px-3 py-2">{t('csvImport:field.status')}</th>
                      <th className="px-3.5 py-2 text-right">{t('entryDialogs:backup.action')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rules.map((rule: AutoOrderRuleRecord) => (
                      <tr key={rule.id} data-rule-id={rule.id} className="fv-table-row">
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <Badge tone={rule.side === 'buy' ? 'pnl-up' : 'pnl-down'}>
                              {rule.side === 'buy' ? t('sideBuy') : t('sideSell')}
                            </Badge>
                            <span
                              className="font-mono font-semibold tabular-nums"
                              style={{ color: 'var(--accent)' }}
                            >
                              {rule.symbol}
                            </span>
                            <span style={{ color: 'var(--ink-primary)' }}>{rule.name}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5" style={{ color: 'var(--ink-secondary)' }}>
                          {ruleKindLabel(rule.ruleKind)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          <div>
                            <MaskedValue
                              value={
                                rule.triggerPriceScaled !== null
                                  ? formatPrice(locale, rule.triggerPriceScaled, 'CNY', 2)
                                  : '--'
                              }
                            />
                            {' / '}
                            <MaskedValue
                              value={
                                rule.limitPriceScaled !== null
                                  ? formatPrice(locale, rule.limitPriceScaled, 'CNY', 2)
                                  : '--'
                              }
                            />
                          </div>
                          {rule.stopLossPriceScaled != null ? (
                            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {t('stopLossPriceLabel')}{' '}
                              <MaskedValue
                                value={formatPrice(locale, rule.stopLossPriceScaled, 'CNY', 2)}
                              />
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          <MaskedValue value={formatNumber(locale, rule.quantityShares)} />
                          {' / '}
                          <MaskedValue value={formatMoney(locale, rule.maxAmountMinor, 'CNY')} />
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <Badge tone={rule.executionMode === 'live_bridge' ? 'warn' : 'neutral'}>
                            {rule.executionMode === 'live_bridge'
                              ? t('modeLiveBridge')
                              : t('modePaper')}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <Badge tone={ruleStatusTone(rule.status)}>
                            <span className="font-mono uppercase">{rule.status}</span>
                          </Badge>
                        </td>
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void deleteAutoOrderRule(rule.id)}
                            className="fv-btn fv-btn-danger !h-6 !px-2 !text-[11px]"
                          >
                            <Trash2 size={11.5} strokeWidth={1.85} />
                            <span>{t('deleteRule')}</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Execution Order Book Table */}
          <section data-testid="execution-orders-table" className="fv-panel overflow-hidden !p-0">
            <div
              className="flex items-center justify-between border-b px-4 py-2.5"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)'
              }}
            >
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('ordersTitle', { count: orders.length })}
              </span>
            </div>

            {orders.length === 0 ? (
              <div
                className="px-6 py-8 text-center text-[12.5px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {t('noOrders')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[12px] tabular-nums">
                  <thead>
                    <tr
                      className="border-b text-[11px] font-medium"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-3.5 py-2">{t('colSymbol')}</th>
                      <th className="px-3 py-2">{t('adapterLabel')}</th>
                      <th className="px-3 py-2 text-right">{t('qtySharesLabel')}</th>
                      <th className="px-3 py-2 text-right">{t('limitPriceLabel')}</th>
                      <th className="px-3 py-2 text-right">{t('csvImport:field.amount')}</th>
                      <th className="px-3 py-2">{t('csvImport:field.status')}</th>
                      <th className="px-3.5 py-2 text-right">{t('entryDialogs:backup.action')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((order: ExecutionOrderRecord) => {
                      const canCancel =
                        order.status === 'pending_confirm' || order.status === 'queued'
                      return (
                        <tr key={order.id} data-order-id={order.id} className="fv-table-row">
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <Badge tone={order.side === 'buy' ? 'pnl-up' : 'pnl-down'}>
                                {order.side === 'buy' ? t('sideBuy') : t('sideSell')}
                              </Badge>
                              <span
                                className="font-mono font-semibold tabular-nums"
                                style={{ color: 'var(--accent)' }}
                              >
                                {order.symbol}
                              </span>
                              <span style={{ color: 'var(--ink-primary)' }}>{order.name}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <Badge tone={order.executionMode === 'live_bridge' ? 'warn' : 'neutral'}>
                              {adapterLabel(order.adapter)}
                            </Badge>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            <MaskedValue value={formatNumber(locale, order.filledQtyShares)} />
                            {' / '}
                            <MaskedValue value={formatNumber(locale, order.requestedQtyShares)} />
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            <MaskedValue
                              value={formatPrice(locale, order.limitPriceScaled, 'CNY', 2)}
                            />
                            {order.fillPriceScaled !== null ? (
                              <>
                                {' -> '}
                                <MaskedValue
                                  value={formatPrice(locale, order.fillPriceScaled, 'CNY', 2)}
                                />
                              </>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            <div>
                              <MaskedValue
                                value={formatMoney(locale, order.grossAmountMinor, 'CNY')}
                              />
                            </div>
                            {order.feeAndTaxMinor > 0 ? (
                              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                <MaskedValue
                                  value={formatMoney(locale, order.feeAndTaxMinor, 'CNY')}
                                />
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-col gap-0.5">
                              <div>
                                <Badge tone={orderStatusTone(order.status)}>
                                  <span className="font-mono uppercase">{order.status}</span>
                                </Badge>
                              </div>
                              {order.riskDecisionReason ? (
                                <span
                                  className="text-[11px]"
                                  style={{ color: 'var(--ink-muted)' }}
                                >
                                  <MaskedValue value={order.riskDecisionReason} />
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                            {canCancel ? (
                              <button
                                type="button"
                                onClick={() => void cancelExecutionOrder(order.id)}
                                className="fv-btn !h-6 !px-2 !text-[11px]"
                              >
                                <X size={11.5} strokeWidth={1.85} />
                                <span>{t('cancelOrder')}</span>
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Immutable Execution Audit Log */}
          <section data-testid="execution-audit-log" className="fv-panel overflow-hidden !p-0">
            <div
              className="flex items-center justify-between border-b px-4 py-2.5"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)'
              }}
            >
              <div className="flex items-center gap-2">
                <ScrollText size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                <span
                  className="text-[12.5px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('auditTitle', { count: auditLogs.length })}
                </span>
              </div>
            </div>

            {auditLogs.length > 0 ? (
              <div>
                {auditLogs.slice(0, 30).map((log) => (
                  <div
                    key={log.id}
                    className="fv-table-row flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[12px]"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Badge tone={auditSeverityTone(log.severity)}>
                        <span className="font-mono uppercase">{log.eventType}</span>
                      </Badge>
                      {log.symbol ? (
                        <span
                          className="font-mono font-semibold tabular-nums"
                          style={{ color: 'var(--accent)' }}
                        >
                          {log.symbol}
                        </span>
                      ) : null}
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        <MaskedValue value={log.summary} />
                      </span>
                    </div>
                    <span
                      className="shrink-0 font-mono text-[11px] tabular-nums"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {formatTimestampShort(log.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        </div>
      ) : null}

      {/* SUB-TAB 4: Isolated Paper Account */}
      {activeTab === 'paper' ? (
        <div className="flex flex-col gap-4" data-testid="st-panel-paper">
          {/* 4-Cell Isolated Paper Account KPI Strip */}
          <section data-testid="paper-account-kpis" className="fv-panel overflow-hidden !p-0">
            <div
              className="grid grid-cols-1 gap-px sm:grid-cols-2 lg:grid-cols-4"
              style={{ backgroundColor: 'var(--border-hairline)' }}
            >
              <div className="px-4 py-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('paperCash')}
                </div>
                <div
                  className="mt-1 font-mono text-[17px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <MaskedValue
                    value={
                      paperAccount
                        ? formatMoney(locale, paperAccount.cashMinor, paperCurrency)
                        : '--'
                    }
                  />
                </div>
              </div>

              <div className="px-4 py-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('paperHoldingsVal')}
                </div>
                <div
                  className="mt-1 font-mono text-[17px] font-semibold tabular-nums whitespace-nowrap"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <MaskedValue
                    value={
                      paperAccount
                        ? formatMoney(locale, paperAccount.holdingsMarketValueMinor, paperCurrency)
                        : '--'
                    }
                  />
                </div>
              </div>

              <div className="px-4 py-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('paperTotalEquity')}
                </div>
                <div className="mt-1 flex flex-wrap items-baseline gap-2 font-mono tabular-nums whitespace-nowrap">
                  <span
                    className="text-[17px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <MaskedValue
                      value={
                        paperAccount
                          ? formatMoney(locale, paperAccount.totalEquityMinor, paperCurrency)
                          : '--'
                      }
                    />
                  </span>
                  {paperAccount ? (
                    <span
                      className="text-[12px] font-semibold"
                      style={{ color: pnlColor(paperAccount.totalReturnBps) }}
                    >
                      {formatSignedBps(locale, paperAccount.totalReturnBps)}
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="px-4 py-3.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('paperTotalPnl')}
                </div>
                <div className="mt-1 flex flex-wrap items-baseline gap-1.5 font-mono text-[14px] font-semibold tabular-nums whitespace-nowrap">
                  <span style={{ color: pnlColor(paperAccount?.realizedPnlMinor) }}>
                    <MaskedValue
                      value={
                        paperAccount
                          ? formatSignedMoney(
                              locale,
                              paperAccount.realizedPnlMinor,
                              paperCurrency
                            )
                          : '--'
                      }
                    />
                  </span>
                  <span style={{ color: 'var(--ink-muted)' }}>/</span>
                  <span style={{ color: pnlColor(paperAccount?.unrealizedPnlMinor) }}>
                    <MaskedValue
                      value={
                        paperAccount
                          ? formatSignedMoney(
                              locale,
                              paperAccount.unrealizedPnlMinor,
                              paperCurrency
                            )
                          : '--'
                      }
                    />
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* Positions Table + Quick Paper Order Ticket */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
            <section
              data-testid="paper-positions-table"
              className="fv-panel overflow-hidden !p-0"
            >
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-chrome)'
                }}
              >
                <span
                  className="text-[12.5px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('paperPositionsTitle', { count: paperPositions.length })}
                </span>

                <button
                  type="button"
                  disabled={resettingPaper}
                  data-testid="reset-paper-btn"
                  onClick={() => void handleResetPaperAccount()}
                  className="fv-btn fv-btn-danger !h-7 !px-2.5 !text-[11.5px]"
                >
                  <RotateCcw size={12.5} strokeWidth={1.85} />
                  <span>{t('resetPaperBtn')}</span>
                </button>
              </div>

              {paperPositions.length === 0 ? (
                <div
                  className="px-6 py-10 text-center text-[12.5px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {t('paperNoPositions')}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[12px] tabular-nums">
                    <thead>
                      <tr
                        className="border-b text-[11px] font-medium"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <th className="px-3.5 py-2">{t('colSymbol')}</th>
                        <th className="px-3 py-2 text-right">{t('colSellable')}</th>
                        <th className="px-3 py-2 text-right">{t('colAvgLast')}</th>
                        <th className="px-3 py-2 text-right">
                          {t('entryDialogs:dossier.marketValue')}
                        </th>
                        <th className="px-3.5 py-2 text-right">{t('colUnrealized')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paperPositions.map((pos) => (
                        <tr key={`${pos.market}-${pos.symbol}`} data-paper-symbol={pos.symbol} className="fv-table-row">
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="font-mono font-semibold tabular-nums"
                                style={{ color: 'var(--accent)' }}
                              >
                                {pos.symbol}
                              </span>
                              <span style={{ color: 'var(--ink-primary)' }}>{pos.name}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleOpenDossier(pos.symbol, pos.market)}
                              className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium"
                              style={{ color: 'var(--accent)' }}
                            >
                              <ArrowUpRight size={11} strokeWidth={1.85} />
                              <span>{t('openDossier')}</span>
                            </button>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            <MaskedValue value={formatNumber(locale, pos.quantityShares)} />
                            {' / '}
                            <MaskedValue value={formatNumber(locale, pos.sellableShares)} />
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            <MaskedValue
                              value={formatPrice(locale, pos.avgCostScaled, pos.currency, 2)}
                            />
                            {' / '}
                            <MaskedValue
                              value={formatPrice(locale, pos.lastPriceScaled, pos.currency, 2)}
                            />
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                            <MaskedValue
                              value={formatMoney(locale, pos.marketValueMinor, pos.currency)}
                            />
                          </td>
                          <td className="px-3.5 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            <div
                              className="font-semibold"
                              style={{ color: pnlColor(pos.unrealizedPnlMinor) }}
                            >
                              <MaskedValue
                                value={formatSignedMoney(
                                  locale,
                                  pos.unrealizedPnlMinor,
                                  pos.currency
                                )}
                              />
                            </div>
                            <div
                              className="text-[11px]"
                              style={{ color: pnlColor(pos.unrealizedPnlBps) }}
                            >
                              {formatSignedBps(locale, pos.unrealizedPnlBps)}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Quick Paper Order Ticket */}
            <form
              data-testid="quick-paper-order-form"
              onSubmit={(e) => void handleSubmitPaperOrder(e)}
              className="fv-panel flex flex-col gap-3 p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('quickPaperOrder')}
                </span>
                <Badge tone="neutral">{t('modePaper')}</Badge>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('colSymbol')}
                </span>
                <input
                  type="text"
                  required
                  value={paperSymbol}
                  onChange={(e) => setPaperSymbol(e.target.value)}
                  placeholder="300750"
                  className="fv-input w-full font-mono uppercase"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('csvImport:field.name')}
                </span>
                <input
                  type="text"
                  value={paperName}
                  onChange={(e) => setPaperName(e.target.value)}
                  className="fv-input w-full"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('sideBuy')} / {t('sideSell')}
                </span>
                <select
                  value={paperSide}
                  onChange={(e) => setPaperSide(e.target.value as AutoOrderSide)}
                  className="fv-select w-full"
                >
                  <option value="buy">{t('sideBuy')}</option>
                  <option value="sell">{t('sideSell')}</option>
                </select>
              </label>

              <MaskedNumberInput
                label={t('limitPriceLabel')}
                value={paperLimitPrice}
                onChange={setPaperLimitPrice}
                placeholder="0.00"
                required
              />

              <MaskedNumberInput
                label={t('qtySharesLabel')}
                value={paperQtyShares}
                onChange={setPaperQtyShares}
                placeholder="100"
                required
              />

              <button
                type="submit"
                disabled={submittingPaperOrder}
                data-testid="submit-paper-order-btn"
                className="fv-btn fv-btn-primary mt-1 w-full"
              >
                <Play size={13} strokeWidth={1.9} />
                <span>{t('submitPaperOrder')}</span>
              </button>
            </form>
          </div>
        </div>
      ) : null}

      {/* Bottom Risk Disclaimer */}
      <footer
        data-testid="short-term-disclaimer"
        className="flex items-start gap-2 rounded-[6px] border px-3.5 py-2.5 text-[11.5px] leading-relaxed"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-subtle)',
          color: 'var(--ink-muted)'
        }}
      >
        <Info size={13.5} strokeWidth={1.8} className="mt-0.5 shrink-0" />
        <span>{t('disclaimer')}</span>
      </footer>
    </div>
  )
}
