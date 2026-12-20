import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '../i18n/ipcErrorText'
import { formatMoney, formatNumber, formatPercent, formatQuantity } from '@shared/i18n/runtime'
import { getAssetClassLabels } from '@shared/engine/riskExposure'
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ClipboardCopy,
  Play,
  Plus,
  Save,
  Scale,
  ShieldCheck,
  Sparkles,
  X
} from 'lucide-react'
import {
  ALL_GROUP_SCOPE_KEY,
  isNonInvestmentAssetClass,
  type AgentCoachRebalancePlanResult,
  type AssetClass,
  type AssetRecord,
  type CurrencyCode,
  type RebalanceFundingSource,
  type RebalancePlanResult,
  type RebalanceStrategy,
  type RebalanceTargetLevel,
  type TaxonomyRebalanceResult
} from '@shared/types/domain'
import type { GildstepSymbolSearchItem } from '../types/gildstepMarket'
import {
  FX_SCALE,
  MoneyMathError,
  convertMinorCurrency,
  currencyMinorFactor,
  formatMoneyErrorLocalized,
  toMinorUnits
} from '@shared/engine/money'
import {
  getRebalanceTemplates,
  computeRebalancePlan,
  formatRebalanceChecklistMarkdown
} from '@shared/engine/rebalance'
import type { ViewSlotProps } from '../App'
import { Badge } from '../components/common/Badge'
import { EmptyState } from '../components/common/EmptyState'
import { MaskedNumberInput } from '../components/common/MaskedNumberInput'
import { MaskedValue } from '../components/common/MaskedValue'
import { SymbolSearchCombobox } from '../components/common/SymbolSearchCombobox'
import { PortfolioXrayAndCorrelationPanel } from '../components/v19/PortfolioXrayAndCorrelationPanel'
import { useAppStore } from '../stores/useAppStore'

const INVESTABLE_CLASSES: AssetClass[] = [
  'equity_us', 'equity_cn', 'equity_hk', 'equity_global', 'etf', 'mutual_fund',
  'fixed_income', 'gold', 'crypto', 'cash', 'bank_wealth'
]

type RebalanceUiMode = RebalanceTargetLevel | 'taxonomy'
export type RebalanceWorkbenchTab = 'simulator' | 'attribution' | 'xray'

const AnnualAttributionPanel = lazy(() =>
  import('../components/v16/AnnualAttributionPanel').then((mod) => ({
    default: mod.AnnualAttributionPanel
  }))
)

const REBALANCE_NEXT_TAB_STORAGE_KEY = 'gildstep:rebalance-next-tab'

function consumePendingRebalanceTab(fallback: RebalanceWorkbenchTab): RebalanceWorkbenchTab {
  if (fallback !== 'simulator') return fallback
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const pending = window.sessionStorage.getItem(REBALANCE_NEXT_TAB_STORAGE_KEY)
      if (pending === 'attribution' || pending === 'simulator' || pending === 'xray') {
        window.sessionStorage.removeItem(REBALANCE_NEXT_TAB_STORAGE_KEY)
        return pending
      }
    }
  } catch {
    // Ignore storage access restrictions
  }
  return fallback
}

export function RebalanceView({
  viewScope,
  groupScopeKey,
  initialTab = 'simulator'
}: ViewSlotProps & { initialTab?: RebalanceWorkbenchTab }) {
  const { t } = useTranslation('rebalance')
  const pendingViewTab = useAppStore((s) => s.pendingViewTab)
  const consumePendingViewTab = useAppStore((s) => s.consumePendingViewTab)
  const [workbenchTab, setWorkbenchTab] = useState<RebalanceWorkbenchTab>(() => {
    if (pendingViewTab?.view === 'rebalance') {
      if (pendingViewTab.tab === 'xray') return 'xray'
      if (pendingViewTab.tab === 'attribution') return 'attribution'
      if (
        pendingViewTab.tab === 'simulator' ||
        pendingViewTab.tab === 'targets' ||
        pendingViewTab.tab === 'risk'
      ) {
        return 'simulator'
      }
    }
    return consumePendingRebalanceTab(initialTab)
  })

  useEffect(() => {
    if (pendingViewTab?.view !== 'rebalance') return
    if (pendingViewTab.tab === 'xray') setWorkbenchTab('xray')
    else if (pendingViewTab.tab === 'attribution') setWorkbenchTab('attribution')
    else if (
      pendingViewTab.tab === 'simulator' ||
      pendingViewTab.tab === 'targets' ||
      pendingViewTab.tab === 'risk'
    ) {
      setWorkbenchTab('simulator')
    }
    consumePendingViewTab()
  }, [consumePendingViewTab, pendingViewTab])
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const templates = useMemo(() => getRebalanceTemplates(locale), [locale])
  const classLabels = useMemo(() => getAssetClassLabels(locale), [locale])
  const groups = useAppStore((s) => s.groups)
  const accounts = useAppStore((s) => s.accounts)
  const assets = useAppStore((s) => s.assets)
  const positions = useAppStore((s) => s.positions)
  const cashBalances = useAppStore((s) => s.cashBalances)
  const cashMetrics = useAppStore((s) => s.cashMetrics)
  const fxRates = useAppStore((s) => s.fxRates)
  const settings = useAppStore((s) => s.settings)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const taxonomyOverview = useAppStore((s) => s.taxonomyOverview)
  const agentFeatureConfig = useAppStore((s) => s.agentFeatureConfig)
  const loadTaxonomies = useAppStore((s) => s.loadTaxonomies)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const simulateTaxonomyRebalance = useAppStore((s) => s.simulateTaxonomyRebalance)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const setViewScope = useAppStore((s) => s.setViewScope)
  const pushToast = useAppStore((s) => s.pushToast)

  const agentCoachEnabled =
    agentFeatureConfig.enhancementsEnabled && agentFeatureConfig.toggles.rebalanceAndXrayCoach

  const baseCurrency = settings?.baseCurrency ?? 'CNY'
  const investmentGroups = useMemo(() => groups.filter((g) => g.scope === 'investment'), [groups])

  const initialGroupKey = useMemo(() => {
    if (groupScopeKey === ALL_GROUP_SCOPE_KEY) return ALL_GROUP_SCOPE_KEY
    return investmentGroups.some((g) => g.id === groupScopeKey) ? groupScopeKey : ALL_GROUP_SCOPE_KEY
  }, [groupScopeKey, investmentGroups])

  const [selectedGroupKey, setSelectedGroupKey] = useState<string>(initialGroupKey)
  const [mode, setMode] = useState<RebalanceUiMode>('asset_class')
  const [fundingSource, setFundingSource] = useState<RebalanceFundingSource>('portfolio_cash')
  const [strategy, setStrategy] = useState<RebalanceStrategy>('incremental_buy_only')
  const [externalCashStr, setExternalCashStr] = useState('10000')
  const [driftThresholdPct, setDriftThresholdPct] = useState('3')
  const [minTradeStr, setMinTradeStr] = useState('500')
  const [activeTemplateId, setActiveTemplateId] = useState<string | null>('global_balanced')

  const [assetClassWeightsBps, setAssetClassWeightsBps] = useState<Record<string, number>>(
    () => ({ ...templates[0].weightsBps })
  )
  const [holdingWeightsBps, setHoldingWeightsBps] = useState<Record<string, number>>({})
  const [selectedDimensionId, setSelectedDimensionId] = useState<string>('')
  const [taxonomyWeightsBps, setTaxonomyWeightsBps] = useState<Record<string, number>>({})
  const [taxonomySnapshot, setTaxonomySnapshot] = useState<{
    fingerprint: string
    result: TaxonomyRebalanceResult
  } | null>(null)
  const [simulatingTaxonomy, setSimulatingTaxonomy] = useState(false)

  const [plan, setPlan] = useState<RebalancePlanResult | null>(null)
  const [planFingerprint, setPlanFingerprint] = useState<string | null>(null)
  const [simulating, setSimulating] = useState(false)
  const [savingTarget, setSavingTarget] = useState(false)
  const [unheldTargetAssets, setUnheldTargetAssets] = useState<AssetRecord[]>([])
  const [addingUnheld, setAddingUnheld] = useState(false)
  const [agentCoaching, setAgentCoaching] = useState(false)
  const [agentCoachResult, setAgentCoachResult] = useState<AgentCoachRebalancePlanResult | null>(
    null
  )

  useEffect(() => {
    setSelectedGroupKey(initialGroupKey)
  }, [initialGroupKey])

  // Pure financial investment positions within selected investment group
  const investablePositions = useMemo(() => {
    return positions.filter((p) => {
      if (!p.includeInInvestment || isNonInvestmentAssetClass(p.asset.assetClass)) return false
      if (selectedGroupKey !== ALL_GROUP_SCOPE_KEY && p.effectiveGroupId !== selectedGroupKey) {
        return false
      }
      return true
    })
  }, [positions, selectedGroupKey])

  const heldAssetIds = useMemo(
    () => new Set(investablePositions.map((p) => p.assetId)),
    [investablePositions]
  )

  // Include both explicitly added unheld targets AND any persisted target keys matching catalog assets
  const visibleUnheldTargets = useMemo(() => {
    const byId = new Map<string, AssetRecord>()
    for (const ast of unheldTargetAssets) {
      if (!heldAssetIds.has(ast.id)) byId.set(ast.id, ast)
    }
    for (const ast of assets) {
      if (
        !heldAssetIds.has(ast.id) &&
        !ast.archived &&
        ast.includeInInvestment &&
        !isNonInvestmentAssetClass(ast.assetClass) &&
        (holdingWeightsBps[ast.id] ?? 0) > 0
      ) {
        byId.set(ast.id, ast)
      }
    }
    return Array.from(byId.values())
  }, [assets, heldAssetIds, holdingWeightsBps, unheldTargetAssets])

  const zeroShareCatalogAssets = useMemo(
    () =>
      assets.filter(
        (a) =>
          !a.archived &&
          a.includeInInvestment &&
          !isNonInvestmentAssetClass(a.assetClass) &&
          !heldAssetIds.has(a.id) &&
          !visibleUnheldTargets.some((u) => u.id === a.id)
      ),
    [assets, heldAssetIds, visibleUnheldTargets]
  )

  const handleAddUnheldTarget = async (item: GildstepSymbolSearchItem) => {
    const symUpper = item.symbol.trim().toUpperCase()
    const alreadyHeld = investablePositions.find(
      (p) => p.asset.symbol.trim().toUpperCase() === symUpper
    )
    if (alreadyHeld) {
      pushToast({ tone: 'ok', title: t('v1:r7.rebalance.alreadyHeldNotice', { symbol: symUpper }) })
      return
    }
    const existingCatalog = assets.find(
      (a) => a.symbol.trim().toUpperCase() === symUpper && !a.archived
    )
    if (existingCatalog) {
      setUnheldTargetAssets((prev) =>
        prev.some((x) => x.id === existingCatalog.id) ? prev : [...prev, existingCatalog]
      )
      setHoldingWeightsBps((prev) =>
        prev[existingCatalog.id] !== undefined ? prev : { ...prev, [existingCatalog.id]: 0 }
      )
      return
    }
    const defaultAccount = accounts.find((a) => !a.archived && a.includeInInvestment) ?? accounts[0]
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (api && typeof api.upsertAsset === 'function' && defaultAccount) {
      setAddingUnheld(true)
      try {
        const res = await api.upsertAsset({
          symbol: symUpper,
          market: item.market,
          assetClass: item.assetClass,
          name: item.name || symUpper,
          currency: item.currency,
          priceUnit: 'share',
          quoteMode: 'auto',
          trackingMode: 'ledger',
          includeInInvestment: true,
          accountId: defaultAccount.id
        })
        if (res && res.ok) {
          setUnheldTargetAssets((prev) =>
            prev.some((x) => x.id === res.data.id) ? prev : [...prev, res.data]
          )
          setHoldingWeightsBps((prev) => ({ ...prev, [res.data.id]: 0 }))
          void loadWorkbenchData()
          pushToast({
            tone: 'ok',
            title: t('v1:r7.rebalance.unheldAddedToast', { symbol: symUpper })
          })
          return
        }
      } finally {
        setAddingUnheld(false)
      }
    }
    // Local catalog fallback when offline/no-bridge
    const syntheticId = `unheld:${item.market}:${symUpper}`
    const synthetic: AssetRecord = {
      id: syntheticId,
      symbol: symUpper,
      market: item.market,
      assetClass: item.assetClass,
      name: item.name || symUpper,
      currency: item.currency,
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 1_000_000,
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 5,
      includeInInvestment: true,
      accountId: defaultAccount?.id ?? 'default',
      groupId: null,
      archived: false,
      metadataJson: null
    }
    setUnheldTargetAssets((prev) =>
      prev.some((x) => x.id === synthetic.id) ? prev : [...prev, synthetic]
    )
    setHoldingWeightsBps((prev) => ({ ...prev, [synthetic.id]: 0 }))
  }

  const handleRemoveUnheldTarget = (assetId: string) => {
    setUnheldTargetAssets((prev) => prev.filter((x) => x.id !== assetId))
    setHoldingWeightsBps((prev) => {
      const next = { ...prev }
      delete next[assetId]
      return next
    })
  }

  const handleRunAgentCoach = async () => {
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api || typeof api.coachRebalancePlan !== 'function' || agentCoaching) return
    const driftThresholdBps = Math.max(0, Math.round((Number.parseFloat(driftThresholdPct) || 0) * 100))
    const totalVal = investablePositions.reduce(
      (acc, p) => acc + Math.max(0, p.marketValueBaseMinor ?? 0),
      0
    )
    const allocations = Object.entries(activeWeights)
      .filter(([, targetBps]) => targetBps > 0)
      .map(([bucketKey, targetWeightBps]) => {
        const pos = investablePositions.find((p) => p.assetId === bucketKey)
        const unheld = visibleUnheldTargets.find((u) => u.id === bucketKey)
        const currentWeightBps =
          mode === 'holding'
            ? pos && totalVal > 0
              ? Math.round((Math.max(0, pos.marketValueBaseMinor ?? 0) / totalVal) * 10_000)
              : 0
            : totalVal > 0
              ? Math.round(
                  (investablePositions
                    .filter((p) => p.asset.assetClass === bucketKey)
                    .reduce((s, p) => s + Math.max(0, p.marketValueBaseMinor ?? 0), 0) /
                    totalVal) *
                    10_000
                )
              : 0
        const label =
          pos?.asset.symbol ??
          unheld?.symbol ??
          classLabels[bucketKey as AssetClass] ??
          bucketKey
        return {
          bucketKey,
          label,
          currentWeightBps,
          targetWeightBps,
          driftBps: currentWeightBps - targetWeightBps
        }
      })
    if (allocations.length === 0) return
    setAgentCoaching(true)
    try {
      const res = await api.coachRebalancePlan({
        privacyMode: 'privacy_ratio_only',
        driftThresholdBps,
        allocations,
        locale: locale === 'en' ? 'en' : 'zh-CN'
      })
      if (res && res.ok) {
        setAgentCoachResult(res.data)
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({ tone: 'warn', title: res.message })
      }
    } finally {
      setAgentCoaching(false)
    }
  }

  // Initialize equal holding weights when holdings list changes and no weights exist
  useEffect(() => {
    if (investablePositions.length === 0) return
    setHoldingWeightsBps((prev) => {
      const existingValid = investablePositions.some((p) => (prev[p.assetId] ?? 0) > 0)
      if (existingValid) return prev
      const next: Record<string, number> = {}
      const per = Math.floor(10_000 / investablePositions.length)
      let rem = 10_000 - per * investablePositions.length
      for (const pos of investablePositions) {
        next[pos.assetId] = per + (rem > 0 ? 1 : 0)
        if (rem > 0) rem -= 1
      }
      return next
    })
  }, [investablePositions])

  // Load taxonomy dimensions for single-dimension custom rebalance mode
  useEffect(() => {
    if (mode === 'taxonomy' && !taxonomyOverview) {
      void loadTaxonomies()
    }
  }, [loadTaxonomies, mode, taxonomyOverview])

  const allocationDimensions = useMemo(
    () => (taxonomyOverview?.dimensions ?? []).filter((d) => d.kind === 'allocation'),
    [taxonomyOverview]
  )

  useEffect(() => {
    if (allocationDimensions.length === 0) return
    if (!selectedDimensionId || !allocationDimensions.some((d) => d.id === selectedDimensionId)) {
      setSelectedDimensionId(allocationDimensions[0].id)
    }
  }, [allocationDimensions, selectedDimensionId])

  const activeDimLeafNodes = useMemo(() => {
    if (!selectedDimensionId || !taxonomyOverview) return []
    const dimNodes = taxonomyOverview.nodes.filter((n) => n.dimensionId === selectedDimensionId)
    const parentIds = new Set(dimNodes.map((n) => n.parentId).filter((id): id is string => Boolean(id)))
    return dimNodes.filter((n) => !parentIds.has(n.id))
  }, [selectedDimensionId, taxonomyOverview])

  useEffect(() => {
    if (activeDimLeafNodes.length === 0) return
    setTaxonomyWeightsBps((prev) => {
      const hasMatch = activeDimLeafNodes.some((n) => (prev[n.id] ?? 0) > 0)
      if (hasMatch) return prev
      const next: Record<string, number> = {}
      const per = Math.floor(10_000 / activeDimLeafNodes.length)
      let rem = 10_000 - per * activeDimLeafNodes.length
      for (const n of activeDimLeafNodes) {
        next[n.id] = per + (rem > 0 ? 1 : 0)
        if (rem > 0) rem -= 1
      }
      return next
    })
  }, [activeDimLeafNodes])

  // Load saved target from backend when group or mode changes
  useEffect(() => {
    if (mode === 'taxonomy') return
    void runEpochGuarded(
      (api) => api.getRebalanceTarget({ groupScopeKey: selectedGroupKey, targetLevel: mode }),
      (target) => {
        if (!target) return
        try {
          const parsed = JSON.parse(target.targetWeightsJson) as Record<string, number>
          if (mode === 'asset_class') {
            setAssetClassWeightsBps(parsed)
            setActiveTemplateId(target.templateName)
          } else {
            setHoldingWeightsBps(parsed)
          }
          setDriftThresholdPct((target.driftThresholdBps / 100).toFixed(1))
          const factor = currencyMinorFactor(baseCurrency)
          setMinTradeStr((target.minTradeMinor / factor).toFixed(0))
        } catch {
          // Ignore malformed persisted target json
        }
      }
    )
  }, [baseCurrency, mode, runEpochGuarded, selectedGroupKey])

  // Compute portfolio cash total, settled available & reserved bills in base currency
  // Invariant: Union cashBalances AND reservedByAccountCurrency so zero-cash accounts with bills are never dropped!
  const portfolioCashStats = useMemo(() => {
    const fxLookup = new Map<string, number>()
    for (const fx of fxRates) {
      fxLookup.set(fx.pair, fx.manualOverrideMicros ?? fx.rateMicros)
    }
    const toBase = (minor: number, curr: CurrencyCode): number => {
      if (curr === baseCurrency) return minor
      const direct = fxLookup.get(`${curr}/${baseCurrency}`)
      if (direct && direct > 0) return convertMinorCurrency(minor, curr, baseCurrency, direct)
      const inv = fxLookup.get(`${baseCurrency}/${curr}`)
      if (inv && inv > 0) {
        const invRate = Math.round((FX_SCALE * FX_SCALE) / inv)
        return convertMinorCurrency(minor, curr, baseCurrency, invRate)
      }
      return 0
    }

    const accountMap = new Map(accounts.map((a) => [a.id, a]))
    const cashByKey = new Map<string, (typeof cashBalances)[number]>()
    for (const cb of cashBalances) {
      cashByKey.set(`${cb.accountId}:${cb.currency}`, cb)
    }

    const reservedMap = cashMetrics?.reservedByAccountCurrency ?? {}
    const allKeys = new Set<string>([...cashByKey.keys(), ...Object.keys(reservedMap)])

    let totalMinor = 0
    let availableMinor = 0
    let reservedMinor = 0
    let hasNegativeCashAccount = false

    for (const key of allKeys) {
      const cb = cashByKey.get(key)
      const sep = key.indexOf(':')
      const accountId = cb ? cb.accountId : sep > 0 ? key.slice(0, sep) : key
      const currency = (cb ? cb.currency : sep > 0 ? key.slice(sep + 1) : baseCurrency) as CurrencyCode
      const acc = accountMap.get(accountId)

      const inInvestment = cb ? cb.includeInInvestment : Boolean(acc?.includeInInvestment)
      const groupId = cb ? cb.groupId : acc?.groupId
      if (!inInvestment) continue
      if (selectedGroupKey !== ALL_GROUP_SCOPE_KEY && groupId !== selectedGroupKey) continue

      // Hardening: Preserve negative cash balances across accounts (NEVER clamp negative balances to 0!)
      if (cb) {
        if (cb.totalMinor < 0 || cb.availableMinor < 0) {
          hasNegativeCashAccount = true
        }
        totalMinor += toBase(cb.totalMinor, currency)
        availableMinor += toBase(cb.availableMinor, currency)
      }
      const resNative = reservedMap[key] ?? 0
      if (resNative > 0) {
        reservedMinor += toBase(resNative, currency)
      }
    }

    return {
      totalMinor,
      availableMinor,
      reservedMinor,
      hasNegativeCashAccount,
      deployableMinor: Math.max(0, availableMinor - reservedMinor)
    }
  }, [
    accounts,
    baseCurrency,
    cashBalances,
    cashMetrics?.reservedByAccountCurrency,
    fxRates,
    selectedGroupKey
  ])

  const activeWeights =
    mode === 'asset_class'
      ? assetClassWeightsBps
      : mode === 'holding'
        ? holdingWeightsBps
        : taxonomyWeightsBps
  const weightSumBps = useMemo(
    () => Object.values(activeWeights).reduce((acc, v) => acc + (Number.isFinite(v) ? v : 0), 0),
    [activeWeights]
  )
  const weightsValid = weightSumBps === 10_000

  // Hardening: Deterministic fingerprint binding simulated plan to BOTH UI inputs AND underlying ledger data
  const currentInputFingerprint = useMemo(() => {
    const sortedWeights = Object.keys(activeWeights)
      .sort()
      .map((k) => `${k}:${activeWeights[k]}`)
      .join(',')
    const posSig = investablePositions
      .map(
        (p) =>
          `${p.assetId}:${p.quantityScaled}:${p.pendingBuyAmountMinor}:${p.marketValueBaseMinor ?? 'null'}:${p.missingPrice ? 1 : 0}:${p.missingFx ? 1 : 0}`
      )
      .join('|')
    const cashSig = `${portfolioCashStats.totalMinor}:${portfolioCashStats.availableMinor}:${portfolioCashStats.reservedMinor}:${portfolioCashStats.hasNegativeCashAccount ? 1 : 0}`
    const shortfallSig = (cashMetrics?.accountShortfalls ?? [])
      .map((s) => `${s.accountId}:${s.currency}:${s.shortfallMinor}`)
      .join('|')
    return [
      locale,
      selectedGroupKey,
      mode,
      mode === 'taxonomy' ? selectedDimensionId : '',
      fundingSource,
      strategy,
      externalCashStr,
      driftThresholdPct,
      minTradeStr,
      baseCurrency,
      ledgerGeneration,
      snapshotRevision,
      sortedWeights,
      posSig,
      cashSig,
      shortfallSig
    ].join('##')
  }, [
    activeWeights,
    baseCurrency,
    cashMetrics?.accountShortfalls,
    driftThresholdPct,
    externalCashStr,
    fundingSource,
    investablePositions,
    ledgerGeneration,
    locale,
    minTradeStr,
    selectedDimensionId,
    mode,
    portfolioCashStats.availableMinor,
    portfolioCashStats.hasNegativeCashAccount,
    portfolioCashStats.reservedMinor,
    portfolioCashStats.totalMinor,
    selectedGroupKey,
    snapshotRevision,
    strategy
  ])

  // Plan messages are localized in the engine. Discard late responses in the previous language.
  // Translate only known demo names embedded in those messages, including the exported checklist.
  const activePlan = useMemo(() => {
    if (!plan || planFingerprint !== currentInputFingerprint) return null
    if (plan.mode !== 'holding') return plan
    const labels = new Map<string, string>()
    for (const { asset } of investablePositions) {
      const name = ledgerText(asset.name)
      if (name !== asset.name) labels.set(`${asset.symbol} · ${asset.name}`, `${asset.symbol} · ${name}`)
    }
    if (labels.size === 0) return plan
    return {
      ...plan,
      orders: plan.orders.map((order) => ({ ...order, label: labels.get(order.label) ?? order.label })),
      warnings: plan.warnings.map((warning) => {
        for (const [source, target] of labels) warning = warning.replaceAll(source, () => target)
        return warning
      })
    }
  }, [plan, planFingerprint, currentInputFingerprint, investablePositions, ledgerText])

  const taxonomyPlan = useMemo(() => {
    if (!taxonomySnapshot || taxonomySnapshot.fingerprint !== currentInputFingerprint) return null
    const { result } = taxonomySnapshot
    let unreachableReason = result.unreachableReason
    for (const { nodeName } of result.diagnostics) {
      const name = ledgerText(nodeName)
      if (unreachableReason && name !== nodeName) {
        unreachableReason = unreachableReason.replaceAll(nodeName, () => name)
      }
    }
    return {
      ...result,
      unreachableReason,
      suggestedTrades: result.suggestedTrades.map((trade) => ({
        ...trade,
        reason: trade.reason.replaceAll(trade.targetNodeName, () => ledgerText(trade.targetNodeName))
      }))
    }
  }, [taxonomySnapshot, currentInputFingerprint, ledgerText])

  const canCopyPlan = Boolean(
    activePlan && activePlan.billReserveSafe && !activePlan.valuationIncomplete
  )

  // Clear stale plan immediately whenever inputs or ledger data change (Hardening:)
  useEffect(() => {
    if (plan !== null && planFingerprint !== currentInputFingerprint) {
      setPlan(null)
      setPlanFingerprint(null)
    }
  }, [currentInputFingerprint, plan, planFingerprint])

  const setWeightPercent = (key: string, pctStr: string) => {
    const num = Number.parseFloat(pctStr)
    const bps = Number.isFinite(num) ? Math.max(0, Math.min(10_000, Math.round(num * 100))) : 0
    if (mode === 'asset_class') {
      setActiveTemplateId(null)
      setAssetClassWeightsBps((prev) => ({ ...prev, [key]: bps }))
    } else if (mode === 'holding') {
      setHoldingWeightsBps((prev) => ({ ...prev, [key]: bps }))
    } else {
      setTaxonomyWeightsBps((prev) => ({ ...prev, [key]: bps }))
      setTaxonomySnapshot(null)
    }
  }

  const normalizeWeightsTo100 = () => {
    const entries = Object.entries(activeWeights).filter(([, v]) => v > 0)
    if (entries.length === 0) return
    const total = entries.reduce((acc, [, v]) => acc + v, 0)
    const next: Record<string, number> = {}
    let running = 0
    entries.forEach(([k, v], idx) => {
      if (idx === entries.length - 1) {
        next[k] = Math.max(0, 10_000 - running)
      } else {
        const scaled = Math.round((v / total) * 10_000)
        next[k] = scaled
        running += scaled
      }
    })
    if (mode === 'asset_class') {
      setActiveTemplateId(null)
      setAssetClassWeightsBps(next)
    } else if (mode === 'holding') {
      setHoldingWeightsBps(next)
    } else {
      setTaxonomyWeightsBps(next)
      setTaxonomySnapshot(null)
    }
  }

  const handleSaveTarget = async () => {
    if (mode === 'taxonomy' || !weightsValid || savingTarget) return
    const driftThresholdBps = Math.max(0, Math.round((Number.parseFloat(driftThresholdPct) || 0) * 100))
    let minTradeMinor = 0
    try {
      minTradeMinor = minTradeStr.trim() ? toMinorUnits(minTradeStr, baseCurrency) : 0
    } catch {
      minTradeMinor = 0
    }
    setSavingTarget(true)
    const res = await runEpochGuarded(
      (api) =>
        api.saveRebalanceTarget({
          groupScopeKey: selectedGroupKey,
          targetLevel: mode,
          templateName: mode === 'asset_class' ? activeTemplateId : null,
          targetWeightsBps: activeWeights,
          driftThresholdBps,
          minTradeMinor
        }),
      () => {
        pushToast({ tone: 'ok', title: t('toast.saved') })
      }
    )
    setSavingTarget(false)
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('toast.saveError'), description: ipcErrorText(res.error, locale) })
    }
  }

  const handleSimulateTaxonomy = async () => {
    if (!weightsValid || !selectedDimensionId || simulatingTaxonomy) return
    let externalCashBaseMinor: number | undefined
    try {
      if (fundingSource === 'external_cash') {
        externalCashBaseMinor = externalCashStr.trim()
          ? toMinorUnits(externalCashStr, baseCurrency)
          : 0
      }
    } catch {
      pushToast({ tone: 'warn', title: t('toast.externalAmount') })
      return
    }
    setSimulatingTaxonomy(true)
    const res = await simulateTaxonomyRebalance({
      dimensionId: selectedDimensionId,
      scope: 'investment',
      groupScopeKey: selectedGroupKey,
      targetWeightsBps: taxonomyWeightsBps,
      fundingMode: fundingSource,
      externalCashBaseMinor
    })
    setSimulatingTaxonomy(false)
    if (res && res.ok) {
      setTaxonomySnapshot({ fingerprint: currentInputFingerprint, result: res.data })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('toast.dimensionError'), description: ipcErrorText(res.error, locale) })
    }
  }

  const handleSimulate = async () => {
    if (mode === 'taxonomy') {
      await handleSimulateTaxonomy()
      return
    }
    if (!weightsValid || simulating) return
    const driftThresholdBps = Math.max(0, Math.round((Number.parseFloat(driftThresholdPct) || 0) * 100))
    let minTradeMinor = 0
    let deployableCashBaseMinor = portfolioCashStats.deployableMinor
    try {
      minTradeMinor = minTradeStr.trim() ? toMinorUnits(minTradeStr, baseCurrency) : 0
      if (fundingSource === 'external_cash') {
        deployableCashBaseMinor = externalCashStr.trim()
          ? toMinorUnits(externalCashStr, baseCurrency)
          : 0
      }
    } catch {
      pushToast({ tone: 'warn', title: t('toast.invalidAmount') })
      return
    }

    const capturedFingerprint = currentInputFingerprint
    setSimulating(true)
    const res = await runEpochGuarded(
      (api) =>
        api.simulateRebalancePlan({
          groupScopeKey: selectedGroupKey,
          mode,
          fundingSource,
          strategy,
          deployableCashBaseMinor,
          targetWeightsBps: activeWeights,
          driftThresholdBps,
          minTradeMinor
        }),
      (result) => {
        setPlan(result)
        setPlanFingerprint(capturedFingerprint)
      }
    )
    setSimulating(false)

    // Fallback ONLY when IPC bridge is absent (never on null returned by mid-flight lock / profile switch!)
    if (res === null && typeof window?.folioApi?.simulateRebalancePlan !== 'function') {
      try {
        const localPlan = computeRebalancePlan({
          mode,
          fundingSource,
          strategy,
          baseCurrency,
          portfolioCashTotalBaseMinor: portfolioCashStats.totalMinor,
          portfolioCashAvailableBaseMinor: portfolioCashStats.availableMinor,
          reservedBillsBaseMinor: portfolioCashStats.reservedMinor,
          requestedCashBaseMinor: deployableCashBaseMinor,
          positions: investablePositions,
          catalogAssets: visibleUnheldTargets,
          targetWeightsBps: activeWeights,
          driftThresholdBps,
          minTradeMinor
        }, locale)
        setPlan(localPlan)
        setPlanFingerprint(capturedFingerprint)
      } catch (err) {
        pushToast({
          tone: 'danger',
          title: t('toast.simulationError'),
          description:
            err instanceof MoneyMathError
              ? formatMoneyErrorLocalized(err.code, undefined, locale)
              : t('toast.checkInput')
        })
      }
    } else if (res !== null && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('toast.simulationError'), description: ipcErrorText(res.error, locale) })
    }
  }

  const handleCopyMarkdown = async () => {
    if (!activePlan || !activePlan.billReserveSafe || activePlan.valuationIncomplete) return
    const md = formatRebalanceChecklistMarkdown(activePlan, {
      baseCurrency,
      privacyBlur
    }, locale)
    try {
      await navigator.clipboard.writeText(md)
      pushToast({
        tone: 'ok',
        title: privacyBlur
          ? t('toast.copiedMasked')
          : t('toast.copied')
      })
    } catch {
      pushToast({ tone: 'warn', title: t('toast.clipboardError') })
    }
  }

  const isSimulatorEmpty =
    investablePositions.length === 0 && portfolioCashStats.availableMinor === 0

  return (
    <div className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8">
      {/* Strict Pure Financial Investment Scope Header + Workbench Tabs */}
      <section className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <Scale
            size={16}
            strokeWidth={1.85}
            style={{ color: 'var(--accent)' }}
          />
          <h1 className="m-0 text-[14.5px] font-semibold">{t('title')}</h1>
          <Badge tone="accent">{t('scope.portfolio')}</Badge>
          {viewScope === 'net_worth' ? (
            <button
              type="button"
              onClick={() => setViewScope('investment')}
              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
              title={t('scope.hint')}
            >
              <span>{t('scope.switch')}</span>
            </button>
          ) : null}

          <div
            role="tablist"
            className="fv-segmented ml-1 inline-flex items-center rounded-[8px] border p-0.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={workbenchTab === 'simulator'}
              data-testid="rebalance-tab-simulator"
              onClick={() => setWorkbenchTab('simulator')}
              className="fv-segmented-btn inline-flex h-6 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors"
              style={{
                backgroundColor:
                  workbenchTab === 'simulator' ? 'var(--bg-surface)' : 'transparent',
                color:
                  workbenchTab === 'simulator' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                boxShadow: workbenchTab === 'simulator' ? 'var(--shadow-sm)' : 'none'
              }}
            >
              <Scale size={12.5} strokeWidth={1.85} />
              <span>{t('tabs.simulator')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workbenchTab === 'attribution'}
              data-testid="rebalance-tab-attribution"
              onClick={() => setWorkbenchTab('attribution')}
              className="fv-segmented-btn inline-flex h-6 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors"
              style={{
                backgroundColor:
                  workbenchTab === 'attribution' ? 'var(--bg-surface)' : 'transparent',
                color:
                  workbenchTab === 'attribution' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                boxShadow: workbenchTab === 'attribution' ? 'var(--shadow-sm)' : 'none'
              }}
            >
              <BarChart3 size={12.5} strokeWidth={1.85} />
              <span>{t('tabs.attribution')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workbenchTab === 'xray'}
              data-testid="rebalance-tab-xray"
              onClick={() => setWorkbenchTab('xray')}
              className="fv-segmented-btn inline-flex h-6 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors"
              style={{
                backgroundColor:
                  workbenchTab === 'xray' ? 'var(--bg-surface)' : 'transparent',
                color:
                  workbenchTab === 'xray' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                boxShadow: workbenchTab === 'xray' ? 'var(--shadow-sm)' : 'none'
              }}
            >
              <ShieldCheck size={12.5} strokeWidth={1.85} />
              <span>{t('tabs.xray', { defaultValue: 'X-Ray & Correlation' })}</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="rebal-group-select" className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('scope.group')}
          </label>
          <select
            id="rebal-group-select"
            value={selectedGroupKey}
            onChange={(e) => setSelectedGroupKey(e.target.value)}
            className="fv-select !h-7 !text-[12px]"
          >
            <option value={ALL_GROUP_SCOPE_KEY}>{t('scope.all')}</option>
            {investmentGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {ledgerText(g.name)}
              </option>
            ))}
          </select>
        </div>
      </section>

      {workbenchTab === 'xray' ? (
        <PortfolioXrayAndCorrelationPanel
          viewScope={viewScope}
          groupScopeKey={selectedGroupKey}
          onOpenRebalanceSimulator={() => setWorkbenchTab('simulator')}
          onOpenAttribution={() => setWorkbenchTab('attribution')}
        />
      ) : workbenchTab === 'attribution' ? (
        <Suspense
          fallback={
            <div
              data-testid="annual-attribution-panel"
              className="fv-panel flex h-[220px] items-center justify-center text-[12.5px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              {t('attribution.loading')}
            </div>
          }
        >
          <AnnualAttributionPanel
            viewScope={viewScope}
            groupScopeKey={selectedGroupKey}
            onOpenRebalanceSimulator={() => setWorkbenchTab('simulator')}
          />
        </Suspense>
      ) : isSimulatorEmpty ? (
        <div className="mx-auto flex w-full max-w-[920px] flex-col justify-center py-8">
          <EmptyState
            icon={<Scale size={20} strokeWidth={1.75} />}
            title={t('empty.title')}
            description={t('empty.hint')}
          />
        </div>
      ) : (
        /* Configuration Grid */
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Funding Source + Strategy + Mode + Target Weights */}
        <section className="fv-panel flex flex-col gap-3 px-4 py-3 lg:col-span-5">
          {/* Funding Source Switcher (Critical Anti-Double-Count Boundary) */}
          <div className="flex flex-col gap-2">
            <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
              {t('funding.title')}
            </span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setFundingSource('portfolio_cash')}
                className="flex flex-col items-start rounded-[6px] border p-2.5 text-left transition-colors"
                style={{
                  backgroundColor:
                    fundingSource === 'portfolio_cash' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor:
                    fundingSource === 'portfolio_cash'
                      ? 'var(--accent-border)'
                      : 'var(--border-hairline)'
                }}
              >
                <span
                  className="text-[12.5px] font-semibold"
                  style={{
                    color:
                      fundingSource === 'portfolio_cash' ? 'var(--accent)' : 'var(--ink-primary)'
                  }}
                >
                  {t('funding.portfolio')}
                </span>
                <span className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('funding.limit')}{' '}
                  <MaskedValue
                    value={formatMoney(locale, portfolioCashStats.deployableMinor, baseCurrency)}
                  />{' '}
                  {t('funding.unchanged')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setFundingSource('external_cash')}
                className="flex flex-col items-start rounded-[6px] border p-2.5 text-left transition-colors"
                style={{
                  backgroundColor:
                    fundingSource === 'external_cash' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor:
                    fundingSource === 'external_cash'
                      ? 'var(--accent-border)'
                      : 'var(--border-hairline)'
                }}
              >
                <span
                  className="text-[12.5px] font-semibold"
                  style={{
                    color:
                      fundingSource === 'external_cash' ? 'var(--accent)' : 'var(--ink-primary)'
                  }}
                >
                  {t('funding.external')}
                </span>
                <span className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('funding.increase')}
                </span>
              </button>
            </div>

            {fundingSource === 'portfolio_cash' ? (
              <div
                className="rounded-[6px] border px-3 py-2 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-secondary)'
                }}
              >
                {t('funding.available')}{' '}
                <MaskedValue value={formatMoney(locale, portfolioCashStats.availableMinor, baseCurrency)} /> −
                {t('funding.reserved')}{' '}
                <MaskedValue value={formatMoney(locale, portfolioCashStats.reservedMinor, baseCurrency)} /> =
                {t('funding.deployable')}{' '}
                <strong>
                  <MaskedValue value={formatMoney(locale, portfolioCashStats.deployableMinor, baseCurrency)} />
                </strong>{' '}
                {t('funding.hint')}
              </div>
            ) : (
              <MaskedNumberInput
                label={t('funding.amount', { currency: baseCurrency })}
                value={externalCashStr}
                onChange={setExternalCashStr}
                prefix={baseCurrency}
              />
            )}
          </div>

          {/* 3-Mode Pill Switcher: Asset Class | Single Holding | Custom Taxonomy Dimension */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('mode.title')}
            </span>
            <div
              role="tablist"
              aria-label={t('mode.title')}
              className="fv-segmented grid grid-cols-3 rounded-[8px] border p-0.5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              {(
                [
                  { id: 'asset_class', label: t('mode.classes') },
                  { id: 'holding', label: t('mode.holdings') },
                  { id: 'taxonomy', label: t('mode.dimension') }
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === pill.id}
                  onClick={() => setMode(pill.id)}
                  className="fv-segmented-btn rounded-[6px] px-2 py-1 text-[11.5px] font-medium transition-colors"
                  style={{
                    backgroundColor: mode === pill.id ? 'var(--bg-surface)' : 'transparent',
                    color: mode === pill.id ? 'var(--ink-primary)' : 'var(--ink-secondary)'
                  }}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          </div>

          {/* Strategy (Classic modes) OR Single-Dimension Selector (Taxonomy mode) */}
          {mode !== 'taxonomy' ? (
            <div className="flex flex-col gap-1">
              <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('strategy.title')}
              </span>
              <select
                value={strategy}
                onChange={(e) => setStrategy(e.target.value as RebalanceStrategy)}
                className="fv-select !text-[12.5px]"
              >
                <option value="incremental_buy_only">{t('strategy.buyOnly')}</option>
                <option value="full_rebalance">{t('strategy.full')}</option>
              </select>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <label htmlFor="rebal-dim-select" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('strategy.dimension')}
              </label>
              <select
                id="rebal-dim-select"
                value={selectedDimensionId}
                onChange={(e) => {
                  setSelectedDimensionId(e.target.value)
                  setTaxonomyWeightsBps({})
                  setTaxonomySnapshot(null)
                }}
                className="fv-select !text-[12.5px]"
              >
                {allocationDimensions.length === 0 ? (
                  <option value="">{t('strategy.noDimension')}</option>
                ) : (
                  allocationDimensions.map((d) => (
                    <option key={d.id} value={d.id}>
                      {ledgerText(d.name)}
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          {/* Built-in Templates (Asset-Class mode) */}
          {mode === 'asset_class' ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('strategy.templates')}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {templates.map((tpl) => {
                  const active = activeTemplateId === tpl.id
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      title={tpl.description}
                      onClick={() => {
                        setActiveTemplateId(tpl.id)
                        setAssetClassWeightsBps({ ...tpl.weightsBps })
                      }}
                      className="rounded-[5px] border px-2 py-1 text-[11.5px] font-medium transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                        borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)',
                        color: active ? 'var(--accent)' : 'var(--ink-secondary)'
                      }}
                    >
                      {tpl.name}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          {/* Target Weight Sliders / Inputs */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('weights.title')}
              </span>
              <div className="flex items-center gap-1.5">
                <Badge tone={weightsValid ? 'ok' : 'danger'}>
                  {t('weights.sum', { total: formatPercent(locale, weightSumBps / 10_000) })}
                </Badge>
                {!weightsValid ? (
                  <button
                    type="button"
                    onClick={normalizeWeightsTo100}
                    className="fv-btn fv-btn-ghost !h-6 !px-1.5 !text-[11px]"
                  >
                    {t('weights.normalize')}
                  </button>
                ) : null}
              </div>
            </div>

            {mode === 'holding' ? (
              <div
                data-testid="rebalance-add-unheld-panel"
                className="flex flex-col gap-1.5 rounded-[6px] border p-2.5"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('v1:r7.rebalance.addUnheldTitle')}
                  </span>
                  {addingUnheld ? (
                    <Badge tone="neutral">{t('saving')}</Badge>
                  ) : null}
                </div>
                <SymbolSearchCombobox
                  id="rebalance-add-unheld-search"
                  assets={zeroShareCatalogAssets}
                  selectedAssetId=""
                  selectedCandidate={null}
                  privacyBlur={privacyBlur}
                  onSelectExistingAsset={(ast) => {
                    setUnheldTargetAssets((prev) =>
                      prev.some((x) => x.id === ast.id) ? prev : [...prev, ast]
                    )
                    setHoldingWeightsBps((prev) =>
                      prev[ast.id] !== undefined ? prev : { ...prev, [ast.id]: 0 }
                    )
                  }}
                  onSelectCandidate={(item) => void handleAddUnheldTarget(item)}
                />
                {zeroShareCatalogAssets.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {zeroShareCatalogAssets.slice(0, 6).map((ast) => (
                      <button
                        key={ast.id}
                        type="button"
                        data-testid={`rebalance-quick-unheld-${ast.symbol}`}
                        onClick={() => {
                          setUnheldTargetAssets((prev) =>
                            prev.some((x) => x.id === ast.id) ? prev : [...prev, ast]
                          )
                          setHoldingWeightsBps((prev) =>
                            prev[ast.id] !== undefined ? prev : { ...prev, [ast.id]: 0 }
                          )
                        }}
                        className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <Plus size={10} />
                        <span>{ast.symbol}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex max-h-[220px] flex-col gap-1.5 overflow-y-auto overscroll-contain pr-1">
              {mode === 'asset_class'
                ? INVESTABLE_CLASSES.map((key) => {
                    const label = classLabels[key]
                    const bps = assetClassWeightsBps[key] ?? 0
                    const pct = (bps / 100).toFixed(1)
                    return (
                      <div key={key} className="grid grid-cols-12 items-center gap-2 text-[12px]">
                        <span className="col-span-4 truncate" style={{ color: 'var(--ink-secondary)' }}>
                          {label}
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={0.5}
                          value={bps / 100}
                          onChange={(e) => setWeightPercent(key, e.target.value)}
                          className="col-span-5 accent-[var(--chart-primary,var(--accent))]"
                          aria-label={t('weights.slider', { label })}
                        />
                        <div className="col-span-3 flex items-center gap-1">
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={0.5}
                            value={pct}
                            onChange={(e) => setWeightPercent(key, e.target.value)}
                            className="fv-input !h-7 w-full !px-1.5 text-right text-[12px] tabular-nums"
                            aria-label={t('weights.percent', { label })}
                          />
                          <span style={{ color: 'var(--ink-muted)' }}>%</span>
                        </div>
                      </div>
                    )
                  })
                : mode === 'holding'
                  ? [
                      ...investablePositions.map((pos) => {
                        const bps = holdingWeightsBps[pos.assetId] ?? 0
                        const pct = (bps / 100).toFixed(1)
                        return (
                          <div
                            key={pos.assetId}
                            className="grid grid-cols-12 items-center gap-2 text-[12px]"
                          >
                            <div className="col-span-5 min-w-0">
                              <div className="truncate font-medium">{ledgerText(pos.asset.name)}</div>
                              <div className="text-[10.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                                {t('weights.lot', {
                                  size: formatQuantity(locale, pos.asset.lotSizeScaled),
                                  fee: formatNumber(locale, pos.asset.defaultFeeBps)
                                })}
                              </div>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={0.5}
                              value={bps / 100}
                              onChange={(e) => setWeightPercent(pos.assetId, e.target.value)}
                              className="col-span-4 accent-[var(--chart-primary,var(--accent))]"
                              aria-label={t('weights.slider', { label: ledgerText(pos.asset.name) })}
                            />
                            <div className="col-span-3 flex items-center gap-1">
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step={0.5}
                                value={pct}
                                onChange={(e) => setWeightPercent(pos.assetId, e.target.value)}
                                className="fv-input !h-7 w-full !px-1.5 text-right text-[12px] tabular-nums"
                                aria-label={t('weights.percent', { label: ledgerText(pos.asset.name) })}
                              />
                              <span style={{ color: 'var(--ink-muted)' }}>%</span>
                            </div>
                          </div>
                        )
                      }),
                      ...visibleUnheldTargets.map((ast) => {
                        const bps = holdingWeightsBps[ast.id] ?? 0
                        const pct = (bps / 100).toFixed(1)
                        return (
                          <div
                            key={ast.id}
                            data-testid={`rebalance-unheld-row-${ast.symbol}`}
                            className="grid grid-cols-12 items-center gap-2 text-[12px]"
                          >
                            <div className="col-span-5 flex min-w-0 items-center gap-1">
                              <button
                                type="button"
                                data-testid={`rebalance-remove-unheld-${ast.symbol}`}
                                aria-label={t('v1:r7.rebalance.removeUnheldAria', { symbol: ast.symbol })}
                                onClick={() => handleRemoveUnheldTarget(ast.id)}
                                className="fv-icon-btn !h-5 !w-5 shrink-0"
                              >
                                <X size={11} />
                              </button>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1 truncate font-medium">
                                  <span className="truncate">{ledgerText(ast.name)}</span>
                                  <Badge tone="accent">{t('v1:r7.rebalance.unheldBadge')}</Badge>
                                </div>
                                <div className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                                  {ast.symbol} · 0%
                                </div>
                              </div>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={0.5}
                              value={bps / 100}
                              onChange={(e) => setWeightPercent(ast.id, e.target.value)}
                              className="col-span-4 accent-[var(--chart-primary,var(--accent))]"
                              aria-label={t('weights.slider', { label: ast.symbol })}
                            />
                            <div className="col-span-3 flex items-center gap-1">
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step={0.5}
                                value={pct}
                                onChange={(e) => setWeightPercent(ast.id, e.target.value)}
                                className="fv-input !h-7 w-full !px-1.5 text-right text-[12px] tabular-nums"
                                aria-label={t('weights.percent', { label: ast.symbol })}
                              />
                              <span style={{ color: 'var(--ink-muted)' }}>%</span>
                            </div>
                          </div>
                        )
                      })
                    ]
                  : activeDimLeafNodes.map((node) => {
                      const bps = taxonomyWeightsBps[node.id] ?? 0
                      const pct = (bps / 100).toFixed(1)
                      return (
                        <div
                          key={node.id}
                          className="grid grid-cols-12 items-center gap-2 text-[12px]"
                        >
                          <div className="col-span-4 flex min-w-0 items-center gap-1.5">
                            <span
                              className="inline-block h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor:
                                  node.color || 'var(--chart-series-1, var(--accent))'
                              }}
                            />
                            <span className="truncate" style={{ color: 'var(--ink-secondary)' }}>
                              {ledgerText(node.name)}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={0.5}
                            value={bps / 100}
                            onChange={(e) => setWeightPercent(node.id, e.target.value)}
                            className="col-span-5 accent-[var(--chart-primary,var(--accent))]"
                            aria-label={t('weights.slider', { label: ledgerText(node.name) })}
                          />
                          <div className="col-span-3 flex items-center gap-1">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step={0.5}
                              value={pct}
                              onChange={(e) => setWeightPercent(node.id, e.target.value)}
                              className="fv-input !h-7 w-full !px-1.5 text-right text-[12px] tabular-nums"
                              aria-label={t('weights.percent', { label: ledgerText(node.name) })}
                            />
                            <span style={{ color: 'var(--ink-muted)' }}>%</span>
                          </div>
                        </div>
                      )
                    })}
            </div>
          </div>

          {/* Threshold & Min Trade */}
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="drift-pct" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('weights.threshold')}
              </label>
              <input
                id="drift-pct"
                type="number"
                min={0}
                max={50}
                step={0.5}
                value={driftThresholdPct}
                onChange={(e) => setDriftThresholdPct(e.target.value)}
                className="fv-input tabular-nums"
              />
            </div>
            <MaskedNumberInput
              label={t('weights.minimum', { currency: baseCurrency })}
              value={minTradeStr}
              onChange={setMinTradeStr}
              prefix={baseCurrency}
            />
          </div>

          <div className="flex items-center gap-2 pt-1">
            {mode !== 'taxonomy' ? (
              <button
                type="button"
                disabled={!weightsValid || savingTarget}
                onClick={() => void handleSaveTarget()}
                className="fv-btn flex-1"
              >
                <Save size={13.5} strokeWidth={1.75} />
                <span>{savingTarget ? t('saving') : t('save')}</span>
              </button>
            ) : null}
            <button
              type="button"
              disabled={
                !weightsValid ||
                simulating ||
                simulatingTaxonomy ||
                (mode === 'taxonomy' && !selectedDimensionId)
              }
              onClick={() => void handleSimulate()}
              className="fv-btn fv-btn-primary flex-1"
            >
              <Play size={13.5} strokeWidth={1.85} />
              <span>{simulating || simulatingTaxonomy ? t('running') : t('run')}</span>
            </button>
          </div>
        </section>

        {/* Right: Simulation Output & Execution Checklist */}
        <section className="fv-panel flex flex-col overflow-hidden lg:col-span-7">
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div>
              <h2 className="m-0 text-[13.5px] font-semibold">{t('results.title')}</h2>
              <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('results.check')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {agentCoachEnabled ? (
                <button
                  type="button"
                  data-testid="rebalance-agent-coach-btn"
                  disabled={agentCoaching}
                  onClick={() => void handleRunAgentCoach()}
                  className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                  style={{
                    borderColor: 'var(--accent-border)',
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--accent)'
                  }}
                >
                  <Sparkles size={12.5} strokeWidth={1.9} />
                  <span>
                    {agentCoaching
                      ? t('v1:r7.rebalance.agentCoaching')
                      : t('v1:r7.rebalance.agentCoachBtn')}
                  </span>
                </button>
              ) : null}
              {activePlan ? (
                <button
                  type="button"
                  disabled={!canCopyPlan}
                  onClick={() => void handleCopyMarkdown()}
                  className="fv-btn"
                  title={
                    canCopyPlan
                      ? t('export.copy')
                      : activePlan.valuationIncomplete
                        ? t('export.valuationHint')
                        : t('export.reserveHint')
                  }
                >
                  <ClipboardCopy size={13.5} strokeWidth={1.75} />
                  <span>
                    {canCopyPlan
                      ? t('export.copy')
                      : activePlan.valuationIncomplete
                        ? t('export.valuation')
                        : t('export.reserve')}
                  </span>
                </button>
              ) : null}
            </div>
          </div>

          {agentCoachResult ? (
            <div
              data-testid="rebalance-agent-coach-card"
              className="mx-4 mt-3 flex flex-col gap-1.5 rounded-[8px] border px-3.5 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--accent)' }}>
                  <Sparkles size={13} />
                  <span>{t('v1:r7.rebalance.agentCoachTitle')}</span>
                </span>
                <Badge tone="neutral">{t('v1:r7.rebalance.privacyRatioOnlyBadge')}</Badge>
              </div>
              <p className="m-0 leading-relaxed">
                {locale === 'en' ? agentCoachResult.summaryEn : agentCoachResult.summaryZh}
              </p>
              {agentCoachResult.suggestedSteps.length > 0 ? (
                <ul className="m-0 list-disc space-y-0.5 pl-4 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {agentCoachResult.suggestedSteps.slice(0, 6).map((st) => (
                    <li key={st.bucketKey}>
                      <span className="font-mono font-medium">{st.bucketKey}</span>: {st.rationale}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {mode === 'taxonomy' ? (
            !taxonomyPlan ? (
              <div className="flex flex-1 items-center justify-center p-8">
                <EmptyState
                  compact
                  icon={<Scale size={18} strokeWidth={1.75} />}
                  title={t('dimension.empty')}
                  description={t('dimension.hint')}
                />
              </div>
            ) : (
              <div className="flex flex-col gap-3 p-4">
                <div
                  className="grid grid-cols-2 gap-3 rounded-[6px] border p-3 text-[12px] sm:grid-cols-3"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>{t('dimension.name')}</div>
                    <div className="mt-0.5 font-semibold">{ledgerText(taxonomyPlan.dimensionName)}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>{t('dimension.cash')}</div>
                    <div className="mt-0.5 font-semibold font-mono-num">
                      <MaskedValue
                        value={formatMoney(locale, taxonomyPlan.deployableCashBaseMinor, baseCurrency)}
                      />
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ink-muted)' }}>{t('dimension.trades')}</div>
                    <div className="mt-0.5 font-semibold font-mono-num">
                      {formatNumber(locale, taxonomyPlan.suggestedTrades.length)}
                    </div>
                  </div>
                </div>

                {taxonomyPlan.unreachableReason ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                    style={{
                      backgroundColor: 'var(--status-warn-soft)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--status-warn)'
                    }}
                  >
                    <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                    <span>{t('dimension.unreachable', { reason: taxonomyPlan.unreachableReason })}</span>
                  </div>
                ) : null}

                {Object.keys(taxonomyPlan.residualDriftBps).length > 0 ? (
                  <div
                    className="flex flex-wrap items-center gap-1.5 rounded-[6px] border px-3 py-2 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)'
                    }}
                  >
                    <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {t('dimension.afterRounding')}
                    </span>
                    {taxonomyPlan.diagnostics.map((d) => {
                      const resBps = taxonomyPlan.residualDriftBps[d.nodeId] ?? 0
                      return (
                        <Badge
                          key={d.nodeId}
                          tone={Math.abs(resBps) >= 100 ? 'warn' : 'ok'}
                        >
                          {ledgerText(d.nodeName)} {resBps > 0 ? '+' : ''}
                          {formatPercent(locale, resBps / 10_000)}
                        </Badge>
                      )
                    })}
                  </div>
                ) : null}

                {/* Drift Diagnostics Table */}
                <div className="overflow-x-auto rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr
                        className="border-b text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <th className="px-3 py-2">{t('dimension.node')}</th>
                        <th className="px-2.5 py-2 text-right">{t('dimension.current')}</th>
                        <th className="px-2.5 py-2 text-right">{t('dimension.target')}</th>
                        <th className="px-2.5 py-2 text-right">{t('dimension.drift')}</th>
                        <th className="px-2.5 py-2 text-right">{t('dimension.residual')}</th>
                        <th className="px-3 py-2 text-right">{t('dimension.gap', { currency: baseCurrency })}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                      {taxonomyPlan.diagnostics.map((diag) => {
                        const resBps = taxonomyPlan.residualDriftBps[diag.nodeId] ?? 0
                        return (
                          <tr key={diag.nodeId}>
                            <td className="px-3 py-2 font-medium">{ledgerText(diag.nodeName)}</td>
                            <td className="px-2.5 py-2 text-right font-mono-num">
                              {formatPercent(locale, diag.currentBps / 10_000)}
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono-num font-semibold">
                              {formatPercent(locale, diag.targetBps / 10_000)}
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono-num">
                              {diag.driftBps > 0 ? '+' : ''}
                              {formatPercent(locale, diag.driftBps / 10_000)}
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono-num">
                              {resBps > 0 ? '+' : ''}
                              {formatPercent(locale, resBps / 10_000)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-num font-medium">
                              <MaskedValue
                                value={(diag.gapBaseMinor > 0 ? '+' : '') + formatMoney(locale, diag.gapBaseMinor, baseCurrency)}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Constrained Trade Plan Table */}
                <div className="overflow-x-auto rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr
                        className="border-b text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        <th className="px-3 py-2">{t('trades.asset')}</th>
                        <th className="px-2.5 py-2 text-center">{t('trades.side')}</th>
                        <th className="px-2.5 py-2">{t('trades.target')}</th>
                        <th className="px-2.5 py-2 text-right">{t('trades.lots')}</th>
                        <th className="px-2.5 py-2 text-right">{t('trades.amount')}</th>
                        <th className="px-2.5 py-2 text-right">{t('trades.fee')}</th>
                        <th className="px-3 py-2">{t('trades.reason')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                      {taxonomyPlan.suggestedTrades.length === 0 ? (
                        <tr>
                          <td
                            colSpan={7}
                            className="px-3 py-4 text-center text-[12px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {t('trades.empty')}
                          </td>
                        </tr>
                      ) : (
                        taxonomyPlan.suggestedTrades.map((tr) => (
                          <tr key={`${tr.assetId}-${tr.side}-${tr.targetNodeName}`}>
                            <td className="px-3 py-2">
                              <div className="font-medium">{ledgerText(tr.name)}</div>
                              <div className="font-mono-num text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                                {tr.symbol}
                              </div>
                            </td>
                            <td className="px-2.5 py-2 text-center">
                              <Badge tone={tr.side === 'buy' ? 'accent' : 'warn'}>
                                {tr.side === 'buy' ? t('trades.buy') : t('trades.sell')}
                              </Badge>
                            </td>
                            <td className="px-2.5 py-2">{ledgerText(tr.targetNodeName)}</td>
                            <td className="px-2.5 py-2 text-right font-mono-num">
                              <MaskedValue value={formatQuantity(locale, tr.quantityScaled)} />
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono-num font-semibold">
                              <MaskedValue value={formatMoney(locale, tr.amountBaseMinor, baseCurrency)} />
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono-num">
                              <MaskedValue value={formatMoney(locale, tr.estFeeBaseMinor, baseCurrency)} />
                            </td>
                            <td
                              className="max-w-[180px] truncate px-3 py-2 text-[11px]"
                              style={{ color: 'var(--ink-muted)' }}
                              title={tr.reason}
                            >
                              {tr.reason}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          ) : !activePlan ? (
            <div className="flex flex-1 items-center justify-center p-8">
              <EmptyState
                compact
                icon={<Scale size={18} strokeWidth={1.75} />}
                title={t('results.empty')}
                description={t('results.hint')}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-3 p-4">
              {/* Plan Summary Ribbon */}
              <div
                className="grid grid-cols-2 gap-3 rounded-[6px] border p-3 text-[12px] sm:grid-cols-4"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div>
                  <div style={{ color: 'var(--ink-muted)' }}>{t('results.value')}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1 font-semibold">
                    <MaskedValue
                      value={formatMoney(locale, activePlan.preTotalBaseMinor, baseCurrency)}
                      className="whitespace-nowrap"
                    />
                    <span aria-hidden="true" style={{ color: 'var(--ink-muted)' }}>
                      →
                    </span>
                    <MaskedValue
                      value={formatMoney(locale, activePlan.postTotalBaseMinor, baseCurrency)}
                      className="whitespace-nowrap"
                    />
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--ink-muted)' }}>{t('results.cash')}</div>
                  <div className="mt-0.5 font-semibold">
                    <MaskedValue value={formatMoney(locale, activePlan.usedCashBaseMinor, baseCurrency)} /> /{' '}
                    <MaskedValue value={formatMoney(locale, activePlan.leftoverCashBaseMinor, baseCurrency)} />
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--ink-muted)' }}>{t('results.fees')}</div>
                  <div className="mt-0.5 font-semibold">
                    <MaskedValue value={formatMoney(locale, activePlan.estimatedTotalFeeBaseMinor, baseCurrency)} />
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--ink-muted)' }}>{t('results.reserve')}</div>
                  <div className="mt-0.5 flex items-center gap-1 font-semibold">
                    {activePlan.valuationIncomplete ? (
                      <>
                        <AlertTriangle size={14} strokeWidth={1.85} style={{ color: 'var(--status-danger)' }} />
                        <span style={{ color: 'var(--status-danger)' }}>{t('results.incomplete')}</span>
                      </>
                    ) : activePlan.billReserveSafe ? (
                      <>
                        <ShieldCheck size={14} strokeWidth={1.85} style={{ color: 'var(--status-ok)' }} />
                        <span style={{ color: 'var(--status-ok)' }}>{t('results.safe')}</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle size={14} strokeWidth={1.85} style={{ color: 'var(--status-danger)' }} />
                        <span style={{ color: 'var(--status-danger)' }}>{t('results.tight')}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {activePlan.valuationIncomplete ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                  <span>
                    {t('results.missing', {
                      symbols: activePlan.unvaluedAssetSymbols?.length
                        ? ` (${activePlan.unvaluedAssetSymbols.join(', ')})`
                        : ''
                    })}
                  </span>
                </div>
              ) : !activePlan.billReserveSafe ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
                  <span>
                    {t('results.shortfall')}
                  </span>
                </div>
              ) : null}

              {activePlan.warnings.length > 0 ? (
                <div
                  className="flex flex-col gap-1 rounded-[6px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--status-warn-soft)',
                    borderColor: 'var(--status-warn-border)',
                    color: 'var(--status-warn)'
                  }}
                >
                  {activePlan.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <AlertTriangle size={13} strokeWidth={1.85} className="shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* Orders Table */}
              <div className="overflow-x-auto rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead>
                    <tr
                      className="border-b text-[11px] font-medium"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-3 py-2">{t('orders.target')}</th>
                      <th className="px-2.5 py-2 text-center">{t('orders.action')}</th>
                      <th className="px-2.5 py-2 text-right">{t('orders.weights')}</th>
                      <th className="px-2.5 py-2 text-right">{t('orders.drift')}</th>
                      <th className="px-2.5 py-2 text-right">{t('trades.amount')}</th>
                      <th className="px-2.5 py-2 text-right">{t('orders.quantity')}</th>
                      <th className="px-3 py-2">{t('orders.note')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                    {activePlan.orders.map((ord) => (
                      <tr
                        key={ord.targetKey}
                        className="fv-table-row transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <td className="px-3 py-2 font-medium">{ord.label}</td>
                        <td className="px-2.5 py-2 text-center">
                          <Badge
                            tone={
                              ord.action === 'BUY'
                                ? 'accent'
                                : ord.action === 'SELL'
                                  ? 'warn'
                                  : 'neutral'
                            }
                          >
                            {ord.action === 'BUY'
                              ? t('trades.buy')
                              : ord.action === 'SELL'
                                ? t('trades.sell')
                                : t('trades.hold')}
                          </Badge>
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums">
                          {formatPercent(locale, ord.currentWeightBps / 10_000, 1)} →{' '}
                          <strong>{formatPercent(locale, ord.targetWeightBps / 10_000, 1)}</strong>
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums">
                          <span
                            style={{
                              color:
                                ord.driftBps > 0
                                  ? 'var(--status-warn)'
                                  : ord.driftBps < 0
                                    ? 'var(--accent)'
                                    : 'var(--ink-muted)'
                            }}
                          >
                            {ord.driftBps > 0 ? '+' : ''}
                            {formatPercent(locale, ord.driftBps / 10_000)}
                          </span>
                        </td>
                        <td className="px-2.5 py-2 text-right font-semibold">
                          {ord.action === 'HOLD' ? (
                            <span style={{ color: 'var(--ink-muted)' }}>--</span>
                          ) : (
                            <MaskedValue
                              value={formatMoney(locale, ord.suggestedAmountBaseMinor, baseCurrency)}
                            />
                          )}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono-num">
                          {ord.suggestedQtyScaled === null ? (
                            <span style={{ color: 'var(--ink-muted)' }}>--</span>
                          ) : (
                            <MaskedValue value={formatQuantity(locale, ord.suggestedQtyScaled)} />
                          )}
                        </td>
                        <td
                          className="max-w-[180px] truncate px-3 py-2 text-[11px]"
                          style={{ color: 'var(--ink-muted)' }}
                          title={ord.note ?? undefined}
                        >
                          {ord.note ?? (
                            <span className="inline-flex items-center gap-1">
                              <CheckCircle2 size={11.5} style={{ color: 'var(--status-ok)' }} />
                              {t('orders.ok')}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>
      )}
    </div>
  )
}
